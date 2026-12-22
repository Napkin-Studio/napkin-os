// The staged build (features/producer-reads-all.clan): the site first, then the ground and services, the structures, what
// stands inside them, the people and dressing, and the cameras. Each stage is given the lines of the list it must satisfy and
// the part of the drawing that covers them, is built and measured here (check.ts), and gets a few rounds to close its gaps.
// A stage that is done is written to the set at once, as one undo step, so Stop, a failure or a closed page loses nothing,
// and Build carries on: a line that is already met is never asked for again.
import { SET_STAGES, type SetNeedLine, type SetPlanInput, type SetPlanResult, type SetRequirement, type SetStage } from '../../contracts/types'
import { applyPatch, changeCount, planDiff, planOf, type DocPlan } from '../agent/diff'
import { issuesToSend, leftOutWords, mustFix, type Refusal } from '../agent/loop'
import type { Built } from '../engine'
import type { Proposal, SetEntity } from '../model'
import { checkAll, checkLine, lineFor, planHash, siteFor, type NeedStates } from './check'
import { inOrder, type Needs } from './list'

export const STAGE_NAMES: Record<SetStage, string> = {
  site: 'Site, access and what is there', ground: 'Ground and services', structures: 'Structures', inside: 'Inside', people: 'People, signs and dressing', cameras: 'Cameras',
}
/** Rounds a part of a stage gets to close its gaps after its first answer. */
export const MAX_FIX = 2
/** How much one call is asked to build: a line is 1, and more when it has many places. */
export const LOAD = 12
/** The most calls of one build, whatever happens: the estimate's own ceiling. */
export const MAX_CALLS = 18
/** Rules that go with every stage (a height limit holds for all of them). */
const RULES_MAX = 20

export interface BuildProgress { stage: SetStage; done: SetStage[]; words: string; calls: number }
export interface BuildDeps {
  send(input: SetPlanInput, signal: AbortSignal): Promise<SetPlanResult>
  accept(plan: DocPlan, patch: Proposal): Promise<{ accepted: Proposal; refused: Refusal[] }>
  build(plan: DocPlan): Promise<Built>
  /** The set as it is in the document now, every write landed. */
  now(): Promise<SetEntity | undefined>
  /** Write what a stage made: one undo step. */
  write(accepted: Proposal, words: string): Promise<boolean>
  /** Keep what the build learned of the list (which items stand for a line, a judgement, a stage done): no undo step. */
  note(fn: (needs: Needs, built: SetStage[]) => void): Promise<void>
  /** The pictures that matter to these lines: the drawing, the cut of it that covers them, and what else shows them. */
  pictures(lines: readonly SetRequirement[], stage: SetStage): Promise<NonNullable<SetPlanInput['refs']>>
}
export interface BuildEnd { stop: 'done' | 'stopped' | 'failed'; error?: string; calls: number; refused: Refusal[]; notes: string[] }

type Line = SetRequirement & { id: string }
/** The set as a plan copy would leave it, for the check. */
const asSet = (set: SetEntity, p: DocPlan, needs: Needs): SetEntity => ({ ...set, site: { ...set.site, ...p.site }, items: p.items, cameras: p.cameras, requirements: needs })
const isTimeout = (e: unknown) => (e as { code?: unknown } | null)?.code === 'timeout'

/** The lines of a stage that are still to do: missing or partly there. */
export function toDo(set: SetEntity, stage: SetStage, states: NeedStates): Line[] {
  return inOrder(set.requirements).filter((r) => r.type === 'need' && r.stage === stage && ['missing', 'partly'].includes(states.get(r.id)?.status ?? 'missing'))
}

/** Lines in calls of a size one answer can build. */
export function loads(lines: readonly Line[]): Line[][] {
  const out: Line[][] = []
  let room = 0
  for (const l of lines) {
    const w = 1 + (l.places?.length ?? 0) / 10
    if (!out.length || room < w) { out.push([]); room = LOAD }
    out.at(-1)!.push(l)
    room -= w
  }
  return out
}

/** Build every stage that has something to do. Never throws: what is done is in the set, and the end says why it ended. */
export async function buildAll(deps: BuildDeps, signal: AbortSignal, onProgress: (p: BuildProgress) => void): Promise<BuildEnd> {
  let calls = 0
  const refused: Refusal[] = [], notes: string[] = [], done: SetStage[] = []
  const stop = () => { if (signal.aborted) throw new DOMException('Stopped', 'AbortError') }
  const send = async (input: SetPlanInput) => { stop(); if (calls >= MAX_CALLS) throw new Error('This build reached the most rounds one build may take. What is done is kept: press Build again to go on.'); calls++; const a = await deps.send(input, signal); stop(); return a }
  try {
    // The ground first, and that is a sum: as big as the list says, with room for every place read off the drawing.
    const first = await deps.now()
    const site = first && siteFor(first)
    if (site) await deps.write({ site }, `Build: make the site ${site.w} × ${site.d} m (the Producer)`)
    for (const stage of SET_STAGES) {
      stop()
      const set = await deps.now()
      if (!set) throw new Error('This set is no longer in the project.')
      const start = planOf(set)
      let needs: Needs = set.requirements ?? {}
      const before = await deps.build(start)
      let lines = toDo(set, stage, checkAll(set, before))
      const shots = stage === 'cameras' && !lines.length && !Object.keys(set.cameras ?? {}).length && !!Object.keys(set.items).length
      if (!lines.length && !shots) { done.push(stage); await markBuilt(deps, set, stage); continue }
      const say = (words: string) => onProgress({ stage, done: [...done], words, calls })
      const rules = inOrder(needs).filter((r) => r.type === 'rule').sort((a, b) => Number(b.stage === stage) - Number(a.stage === stage)).slice(0, RULES_MAX)
      let copy = start, built = before
      const why: Record<string, string> = {}
      const bound: Record<string, string[]> = {}
      const keep = async () => {
        // one undo step for the stage, through the engine's pin check once more, on the set as it is by now
        const patch = planDiff(start, copy, why)
        if (changeCount(patch)) {
          const live = await deps.now()
          if (live) {
            const { accepted, refused: no } = await deps.accept(planOf(live), patch)
            for (const r of no) if (!refused.some((x) => x.id === r.id && x.why === r.why)) refused.push(r)
            if (changeCount(accepted)) await deps.write(accepted, `Build: ${STAGE_NAMES[stage].toLowerCase()} (the Producer)`)
          }
        }
        if (Object.keys(bound).length) await deps.note((n) => { for (const [id, items] of Object.entries(bound)) if (n[id]) n[id]!.items = items })
      }
      try {
        const queue = shots ? [[] as Line[]] : loads(lines)
        const of = queue.length
        let nth = 0
        while (queue.length) {
          const part = queue.shift()!
          nth++
          say(`${part.length ? `${part.length} ${part.length === 1 ? 'line' : 'lines'} of the list` : 'Three views of the site'}${of > 1 ? `, part ${Math.min(nth, of)} of ${of}` : ''}`)
          const refs = shots ? [] : await deps.pictures(part, stage)
          let leftOut: string[] = []
          let gaps = part
          for (let round = 0; round <= MAX_FIX; round++) {
            const states = new Map(gaps.map((l) => [l.id, checkLine({ ...l, ...(needs[l.id]?.items ? { items: needs[l.id]!.items } : {}) }, asSet(set, copy, needs), built)]))
            const send1: SetNeedLine[] = [...gaps.map((l) => lineFor(l, states.get(l.id))), ...rules.map((r) => lineFor(r))].slice(0, 80)
            const issues = round ? issuesToSend(built.issues).slice(0, 20) : []
            const input: SetPlanInput = {
              step: 'change', stage, base_version: copy.version, plan: { name: copy.name, version: copy.version, site: copy.site, items: copy.items, ...(copy.cameras ? { cameras: copy.cameras } : {}), ...(copy.phases ? { phases: copy.phases } : {}) },
              words: words(stage, round, gaps.length, leftOut), requirements: send1,
              // (a round after the first closes gaps with numbers it has: the pictures are not paid for twice)
              ...(refs.length && !round ? { refs } : {}), ...(issues.length ? { issues: issues as unknown as NonNullable<SetPlanInput['issues']> } : {}),
            }
            if (!send1.length) delete input.requirements
            let answer: SetPlanResult
            try { answer = await send(input) } catch (e) {
              if (!isTimeout(e)) throw e
              // too much for one call: the first round goes again in halves, a later one leaves what it has
              if (!round && part.length > 1) { const k = Math.ceil(part.length / 2); queue.unshift(part.slice(0, k), part.slice(k)) }
              else notes.push(`${STAGE_NAMES[stage]}: ran out of time on ${gaps.map((l) => l.what).slice(0, 3).join(', ') || 'the views'}.`)
              break
            }
            leftOut = answer.dropped ?? []
            if (answer.proposal && changeCount(answer.proposal as Proposal) && answer.proposal.base_version === copy.version) {
              const { accepted, refused: no } = await deps.accept(copy, answer.proposal as Proposal)
              for (const r of no) leftOut.push(r.why)
              Object.assign(why, accepted.why ?? {})
              if (changeCount(accepted)) { copy = applyPatch(copy, accepted); built = await deps.build(copy) }
            }
            for (const [id, items] of Object.entries(answer.meets ?? {})) {
              if (!needs[id]) continue
              const real = items.filter((i) => copy.items[i] || copy.cameras?.[i])
              if (!real.length) continue
              bound[id] = real
              needs = { ...needs, [id]: { ...needs[id]!, items: real } }
            }
            stop()
            const after = asSet(set, copy, needs)
            gaps = part.filter((l) => ['missing', 'partly'].includes(checkLine({ ...needs[l.id]! }, after, built).status))
            if (!gaps.length && !newTrouble(before, built) && !leftOut.length) break
            if (!gaps.length && round) break   // only the engine's own warnings are left: the checks list says them
            if (round < MAX_FIX) say(gaps.length ? `Checked: ${gaps.length} to put right` : 'Clearing what the build check found')
          }
        }
      } finally { await keep() }
      lines = []
      done.push(stage)
      await markBuilt(deps, set, stage)
    }
    // What nothing can measure: the rules, and the lines something stands for that has no number to check.
    await judge(deps, send, () => onProgress({ stage: 'cameras', done: [...done], words: 'Checking what cannot be measured', calls }))
    return { stop: 'done', calls, refused, notes }
  } catch (e) {
    if (signal.aborted || (e as { name?: unknown }).name === 'AbortError') return { stop: 'stopped', calls, refused, notes }
    return { stop: 'failed', error: e instanceof Error ? e.message : String(e), calls, refused, notes }
  }
}
const markBuilt = (deps: BuildDeps, set: SetEntity, stage: SetStage) => (set.reading?.built?.includes(stage) ? Promise.resolve() : deps.note((_n, b) => { if (!b.includes(stage)) b.push(stage) }))
/** More must-fix findings than the stage began with. */
const newTrouble = (a: Built, b: Built) => mustFix(b.issues) > mustFix(a.issues)

function words(stage: SetStage, round: number, n: number, leftOut: readonly string[]): string {
  const what = STAGE_NAMES[stage].toLowerCase()
  if (!round) return n ? `Build this stage: ${what}. Build every line in requirements, at the sizes, counts and places they give.` : 'Add three cameras: one that shows the whole site from above at an angle, one at eye level at its main entrance, and one at eye level in its main part.'
  const ask = n ? `Round ${round + 1}: the set was built and measured. Close the gap each line gives, without moving anything pinned.` : `Round ${round + 1}: fix what the checks found, without moving anything pinned and without changing what the lines ask for.`
  return `${ask}${leftOut.length ? ` ${leftOutWords(leftOut)}` : ''}`.slice(0, 2000)
}

/** Ask the model about the lines nothing can measure, and keep each answer for this very plan. */
export async function judge(deps: Pick<BuildDeps, 'now' | 'build' | 'note'>, send: (i: SetPlanInput) => Promise<SetPlanResult>, tell: () => void = () => {}): Promise<number> {
  const set = await deps.now()
  if (!set) return 0
  const plan = planOf(set)
  const states = checkAll(set, await deps.build(plan))
  const ask = inOrder(set.requirements).filter((r) => states.get(r.id)?.ask)
  if (!ask.length) return 0
  tell()
  const hash = planHash(set)
  for (let i = 0; i < ask.length; i += 40) {
    const some = ask.slice(i, i + 40)
    const a = await send({ step: 'check', base_version: set.v, plan: { name: set.name, site: plan.site, items: plan.items }, requirements: some.map((r) => lineFor(r, states.get(r.id))) })
    await deps.note((n) => {
      for (const j of a.judged ?? []) if (n[j.id]) {
        n[j.id]!.judged = { status: j.status, ...(j.why ? { why: j.why.slice(0, 300) } : {}), plan: hash }
        if (j.items?.length && !n[j.id]!.items?.length) n[j.id]!.items = j.items
      }
    })
  }
  return ask.length
}
