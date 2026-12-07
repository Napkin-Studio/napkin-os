// Make N changes (features/claude-layer.clan item 11): one call plans a multi-mask edit. With two or more masks that each
// say what they are for (their words, or Remove), the Fill button reads "Make N changes"; Send makes ONE free plan job
// (a region_edit with input.editPlan: every mask, uploaded once each, with its words), which the relay answers with
// Job.editPlan: one pass on a whole-picture model (the edits touch each other: light, mood, a thing moved across masks),
// or ordered steps on mask models. The plan runs straight through (owner: no confirmation): each step is a region_edit
// with `planned` (the relay runs it on the passthrough director: no second Claude call per step), sent when the step
// before it is ready, on the picture as composed so far; a one-pass result is pasted back inside the masks' union only
// (compose.ts). The plan lands one decision in History: "planned 3 changes in 2 steps", with the plan's words as why.
//
// Also here, for every Fill and change (items 6 and 11): the refs a Fill sends (the @names in its words, and the
// product or logo pictures linked into the edited node, offered as optional), and the notes an edit carries (the
// Review agent's flag it came from, a size's plan words), as context items that go first.
//
// Pure where it can be (the tests read it); the editor (ImageEditor.tsx) holds the effects. Kept apart from the
// editor's other tools so the layer tools that come later (feature delayering) rebase cleanly.

import type { Check, EditPlan, Id, JobContext, JobInputRef, ProductionDocument } from '../../contracts/types'
import type { DocumentStore } from '../../doc/types'
import type { JobLocal } from '../../doc/ui'
import type { UiStore } from '../../projects/uiStore'
import type { Relay } from '../../relay'
import { mentions } from '../../lib/names'
import { namedInput } from '../../jobs/select'
import { modelLabel } from '../../capabilities'
import type { EditTarget } from '../../model/purpose'
import { editId, plural, type Edit, type EditSession, type MaskOp, type PlanStep, type UnsentEdit } from './edits'

type MaskEdit = Extract<Edit, { kind: 'mask' }>
type PlanEdit = Extract<Edit, { kind: 'plan' }>
/** A row of a plan's steps, before its job id is known. */
export type StepRow = Extract<UnsentEdit, { kind: 'fill' | 'whole' }> & { plan: PlanStep }

/** The fewest and most masks one plan takes (relay-api JobInput.editPlan masks). */
export const PLAN_MIN = 2
export const PLAN_MAX = 8

/** The masks a plan would take now: painted, shown, nothing sent on them yet, and saying what they are for. */
export function planMasks(s: EditSession): MaskEdit[] {
  const spent = new Set(s.edits.flatMap((e) => (e.kind === 'fill' ? [e.maskId, ...(e.maskIds ?? [])] : e.kind === 'plan' ? e.maskIds : [])))
  return s.edits.filter((e): e is MaskEdit => e.kind === 'mask' && e.ops.length > 0 && !s.hidden.includes(e.id) && !spent.has(e.id)
    && (!!e.words?.trim() || !!e.remove)).slice(0, PLAN_MAX)
}

/** Whether the Fill button reads "Make N changes": two masks or more ready. */
export const planReady = (s: EditSession): boolean => planMasks(s).length >= PLAN_MIN

/** The words a mask is for, as its row and the tray say it: "a red scarf" or "Remove". */
export const maskWords = (m: Pick<MaskEdit, 'words' | 'remove'>): string => (m.remove ? 'Remove' : (m.words ?? '').trim())

/** The tray's rows for a plan: "Mask 1 · a red scarf", "Mask 2 · Remove". */
export function planTrayItems(masks: readonly MaskEdit[]): { what: string; detail?: string }[] {
  return masks.map((m) => ({ what: m.name, detail: maskWords(m) }))
}

/** The masks' union, as one mask's steps in order (a step or a one pass over several masks is cut by all of them). */
export const unionOps = (masks: readonly Pick<MaskEdit, 'ops'>[]): MaskOp[] => masks.flatMap((m) => m.ops)

/**
 * The rows a plan runs as, in order: one `whole` row for a one pass (its masks' union kept, so only they change), or one
 * `fill` row per step with its masks' union (keepOutside) and the step's refs. Each carries where it came from and the
 * model the plan picked, sent as the pick. `providerOf` names the provider of a model id (the routing's).
 */
export function planRows(plan: EditPlan, edit: Pick<PlanEdit, 'jobId' | 'maskIds'>, masksById: (n: number) => MaskEdit | undefined, providerOf: (model: string) => string): StepRow[] {
  const all = edit.maskIds.length
  if (plan.mode === 'one_pass') {
    const ms = Array.from({ length: all }, (_, i) => masksById(i + 1)).filter((m): m is MaskEdit => !!m)
    const model = plan.model ?? ''
    return [{ id: editId(), kind: 'whole', words: (plan.prompt ?? '').trim(), keepOps: unionOps(ms), plan: { jobId: edit.jobId, step: 1, provider: providerOf(model), model } }]
  }
  return (plan.steps ?? []).map((st, i): StepRow => {
    const ms = st.masks.map((n) => masksById(n)).filter((m): m is MaskEdit => !!m)
    const words = st.prompt.trim()
    return {
      id: editId(), kind: 'fill', maskId: ms[0]?.id ?? '', maskIds: ms.map((m) => m.id), ops: unionOps(ms), words, keepOutside: true,
      ...(st.remove ? { remove: true as const } : {}),
      plan: { jobId: edit.jobId, step: i + 1, provider: providerOf(st.model), model: st.model, ...(st.refs?.length ? { refs: st.refs } : {}) },
    }
  })
}

/** A plan's rows already in the session (its steps), in step order. */
export const stepsOf = (s: EditSession, planJobId: string): Extract<Edit, { kind: 'fill' | 'whole' }>[] =>
  s.edits.filter((e): e is Extract<Edit, { kind: 'fill' | 'whole' }> => (e.kind === 'fill' || e.kind === 'whole') && e.plan?.jobId === planJobId)
    .sort((a, b) => a.plan!.step - b.plan!.step)

export type RowState = 'running' | 'ready' | 'failed' | 'same' | 'unsent' | 'waiting' | undefined

/**
 * What a plan does next, straight through: the step to send (the first not sent, once every step before it is ready),
 * or the plain note when one did not work ("Step 2 did not work; steps 3-4 are waiting."). Nothing while a step runs.
 */
export function nextPlanStep(steps: readonly Extract<Edit, { kind: 'fill' | 'whole' }>[], stateOf: (e: Edit) => RowState):
  { send?: Extract<Edit, { kind: 'fill' | 'whole' }>; note?: string } {
  for (const [i, e] of steps.entries()) {
    const st = stateOf(e)
    if (st === 'ready') continue
    if (st === 'failed' || st === 'same') {
      const rest = steps.slice(i + 1).filter((x) => stateOf(x) === 'waiting')
      const which = rest.length === 1 ? `step ${rest[0].plan!.step} is` : rest.length ? `steps ${rest[0].plan!.step}-${rest.at(-1)!.plan!.step} are` : ''
      return { note: `Step ${e.plan!.step} did not work${which ? `; ${which} waiting` : ''}.` }
    }
    if (st === 'waiting') return { send: e }
    return {} // running, or not sent after a reload (its own Send again)
  }
  return {}
}

/** A model's menu name on whichever sheet has it ("Gemini 3 Pro"), else its id. */
const labelOf = (m?: string): string => (m ? (['runway', 'mock'] as const).map((p) => modelLabel(p, m)).find((l) => l && l !== m) ?? m : 'the whole picture')

/** The plan's row as the Edits list says it: "Plan · 3 changes · working", then "Plan · one pass on Gemini 3 Pro" or
 *  "Plan · 2 steps". */
export function planLabel(e: PlanEdit, plan: EditPlan | undefined, running: boolean): string {
  if (!plan) return `Plan · ${plural(e.maskIds.length, 'change')}${running ? ' · working' : ''}`
  if (plan.mode === 'one_pass') return `Plan · one pass on ${labelOf(plan.model)}`
  return `Plan · ${plural(plan.steps?.length ?? 0, 'step')}`
}

/** The History line for a plan (one decision, Dex's): "planned 3 changes: one pass on Gemini 3 Pro" or "planned 3
 *  changes in 2 steps"; its why is the plan's words. */
export function planHistory(plan: EditPlan, changes: number): { action: string; rationale: string } {
  const what = plan.mode === 'one_pass'
    ? `planned ${plural(changes, 'change')}: one pass on ${labelOf(plan.model)}`
    : `planned ${plural(changes, 'change')} in ${plural(plan.steps?.length ?? 0, 'step')}`
  return { action: what, rationale: plan.words || (plan.by === 'rules' ? 'One step per change, as you worded each.' : '') }
}

/**
 * A plan job landed (jobs/wire.ts, the image_edit landing): its plan is kept with the job in this browser (the editor runs
 * it), and its one decision goes into History. Once per job.
 */
export async function landEditPlan(deps: { doc: DocumentStore; ui: UiStore }, job: { jobId: string; editPlan?: EditPlan }): Promise<void> {
  const plan = job.editPlan
  if (!plan) return
  const local = deps.ui.get().jobs[job.jobId] as JobLocal | undefined
  if (local?.editPlan) return
  deps.ui.update((u) => { const c = u.jobs[job.jobId] as JobLocal | undefined; if (c) c.editPlan = plan })
  const masks = (local?.request?.input.editPlan?.masks ?? []).length
  const line = planHistory(plan, masks || (plan.mode === 'one_pass' ? 1 : plan.steps?.reduce((n, s) => n + s.masks.length, 0) ?? 0))
  const docId = deps.doc.documentId?.()
  await deps.doc.record?.(line.action, line.rationale, { agent: 'dex', ...(docId ? { cites: [`${docId}#jobs[${job.jobId}]`] } : {}) })
}

// ── What every Fill and change carries (items 6 and 11) ─────────────────────────────────────────────────────────

/** The nodes an edit's linked pictures come from: the shot, or the canvas picture (and its reference when named). */
function editedNodes(d: ProductionDocument, target: EditTarget): Id[] {
  if (target.kind === 'shot') return [target.shotId]
  if (target.kind === 'picture') return [target.nodeId, ...Object.values(d.refs ?? {}).filter((r) => r.node === target.nodeId).map((r) => r.id)]
  return []
}

/**
 * The refs a Fill (or a change, or a plan) sends: each @name in its words (an unknown one is refused before anything is
 * sent, as canvas Generate does), then the product and logo pictures linked into the edited node, offered as optional
 * (Dex adds one only with a reason: director `added`).
 */
export async function fillRefs(relay: Relay, d: ProductionDocument, words: string, target: EditTarget): Promise<JobInputRef[]> {
  const said = mentions(d, words)
  if (said.unknown.length) throw new Error(`@${said.unknown[0]} is not a name in this project. Name an image first, or check the spelling.`)
  const out: JobInputRef[] = []
  for (const r of said.found) if (r.asset && !out.some((x) => x.id === r.id)) out.push(await namedInput(relay, d, r))
  const nodes = new Set(editedNodes(d, target))
  for (const l of Object.values(d.links ?? {})) {
    if (!nodes.has(l.to.id) || l.from.kind !== 'ref') continue
    const r = d.refs?.[l.from.id]
    if (!r?.asset || (r.role !== 'product' && r.role !== 'logo') || out.some((x) => x.id === r.id)) continue
    out.push({ ...(await namedInput(relay, d, r)), optional: true })
  }
  return out.slice(0, 14)
}

/**
 * The notes an edit carries, first in its context (item 6): the Review agent's flag it came from ("Fix in image editor"),
 * and on a size its plan's words (and scene), cut to fit. The relay keeps `note` first on edits (job_context).
 */
export function editNotes(d: ProductionDocument, target: EditTarget, check?: Pick<Check, 'note'>): JobContext[] {
  const out: JobContext[] = []
  if (check?.note?.trim()) out.push({ kind: 'note', title: 'Review flag', text: check.note.trim().slice(0, 600) })
  if (target.kind === 'size') {
    const plan = d.sizes?.[target.sizeId]?.plan
    const text = [plan?.words?.trim(), plan?.scene?.trim() ? `Scene: ${plan.scene.trim()}` : ''].filter(Boolean).join(' ')
    if (text) out.push({ kind: 'note', title: 'Size plan', text: text.slice(0, 600) })
  }
  return out
}

/** The plan request's masks, numbered 1.. in the order shown (the relay's numbered outlines use the same numbers). */
export const numbered = (masks: readonly MaskEdit[]): { n: number; mask: MaskEdit }[] => masks.map((mask, i) => ({ n: i + 1, mask }))
