// The Image editor's edits (ui-behaviour 3.12; features/image-editor.clan): a non-destructive,
// numbered list kept per frame in this browser (ProjectUi.imageEdits), each with its own undo.
// Nothing here changes the stored version: Apply as new version (apply.ts) composites the list into
// v(n+1). Pure, for the tests.

import type { LayerMaps, StackLayer } from '../../layers/types'

export interface Pt { x: number; y: number }

/** One step of a mask, in 0-1 of the picture. A brush radius is a fraction of the picture's width. */
export type MaskOp =
  | { t: 'brush'; mode: 'add' | 'sub'; r: number; soft: number; pts: Pt[] }
  | { t: 'lasso'; mode: 'add' | 'sub'; pts: Pt[] }

/** A row run as one step of an edit plan (features/claude-layer.clan item 11; imageEditor/editPlan.ts): the plan job it
 *  came from, its step, the model the plan picked (sent as the pick) and the refs it sends, by name. */
export interface PlanStep { jobId: string; step: number; provider: string; model: string; refs?: string[] }

export type Edit =
  /** `words`, `remove`: what this mask is for, kept with it so a multi-mask edit is planned in one call (editPlan.ts).
   *  Session state only, never a contract. */
  | { id: string; kind: 'mask'; name: string; ops: MaskOp[]; words?: string; remove?: true }
  /** x, y: the text's top left, 0-1; size: its height as a fraction of the picture's height. */
  | { id: string; kind: 'text'; text: string; x: number; y: number; size: number }
  /** The kept area, 0-1, the frame's own shape (so w === h in these units). */
  | { id: string; kind: 'crop'; x: number; y: number; w: number; h: number }
  /** Fill area: the mask filled with the words. Remove (`remove`, no words): what the mask covers taken
   *  out and the background continued over it. Either is one result layer, cut by `ops`: the mask exactly
   *  as it was sent. `maskId` names the mask it came from (its label, its undo), but painting, clearing or
   *  undoing that mask afterwards never changes the fill (fix/editor-apply-keeps-edits: the owner cleared
   *  the blue after the result came, and Apply saved v1 unchanged). */
  | { id: string; kind: 'fill'; maskId: string; ops: MaskOp[]; words: string; keepOutside: boolean; jobId: string; remove?: true; unsent?: true
      /** An edit plan's step (editPlan.ts): every mask it covers (`maskId` is the first) and where it came from. */
      maskIds?: string[]; plan?: PlanStep }
  /** `keepOps`: an edit plan's one pass over the whole picture, pasted back only inside its masks' union (soft edge), so
   *  every pixel outside them stays the picture's own (compose.ts). */
  | { id: string; kind: 'whole'; words: string; jobId: string; unsent?: true; keepOps?: MaskOp[]; plan?: PlanStep }
  /** Make N changes (features/claude-layer.clan item 11): one free plan job for two or more worded masks; its steps follow
   *  as fill or whole rows. It is no picture, so it is never applied. */
  | { id: string; kind: 'plan'; jobId: string; maskIds: string[]; unsent?: true }
  | { id: string; kind: 'upscale'; scale: 2 | 4; jobId: string; unsent?: true }
  /** Split into layers (features/delayering.clan): the paid split job; `readJob`, the free read step sent when it lands;
   *  `maps`, the stack ingested from them (layers/model.ts ingestSplit), the picture's working layers until Apply. */
  | { id: string; kind: 'split'; jobId: string; words?: string; max: number; unsent?: true; readJob?: string; maps?: LayerMaps; stackId?: string }
  /** One change to the picture's layers (layerEdits.ts): a gesture's moves, a hide, a rename, a reorder… `patch` sets each
   *  layer's fields (absolute values, so undoing one row leaves the others as they were set); `gone` takes a layer out,
   *  `add` puts new ones in (a merge). Nothing is sent; Apply writes the result as the new version's stack. */
  | { id: string; kind: 'layer'; op: LayerOp; label: string; patch: Record<string, LayerPatch>; add?: StackLayer[]; run?: string
      /** Edits that go with this row on its undo (Set as type's text). */
      with?: string[] }
  /** A job on one layer (layerEdits.ts): Fill behind (region_edit on the background under the layer's place) or
   *  Regenerate this layer (generate from the layer's pixels on white). `made`: the pixels it gave the layer once landed. */
  | { id: string; kind: 'layerjob'; job: 'fill_behind' | 'regenerate'; layerId: string; words: string; jobId: string; unsent?: true; made?: string
      /** Fill behind: the layer whose place is filled (layerId is the background that takes the new pixels). */
      of?: string }

/** What a layer row does, for its words ("Moved Bottle") and for collapsing a run of nudges into one row. */
export type LayerOp = 'move' | 'scale' | 'rotate' | 'box' | 'hide' | 'show' | 'lock' | 'unlock' | 'rename' | 'kind' | 'opacity' | 'reorder'
  | 'type' | 'words' | 'variant' | 'merge' | 'delete' | 'align'

/** The fields a layer row sets on a layer; `gone` takes it out. */
export type LayerPatch = Partial<Pick<StackLayer, 'box' | 'rotation' | 'opacity' | 'visible' | 'locked' | 'name' | 'kind' | 'rank' | 'text' | 'asset' | 'variants' | 'active_variant'>> & { gone?: true }

export type EditKind = Edit['kind']

/** One frame's edits, and what is hidden. `frame` in hidden hides the frame itself. */
export interface EditSession {
  edits: Edit[]
  hidden: string[]
  /** The mask the brush paints now. */
  active?: string
}

export const EMPTY: EditSession = { edits: [], hidden: [] }

/** An edit that runs a job. `unsent`: written down when the person confirmed, and not yet handed to the relay
 *  (rowFirst, sendRow). */
export type JobEdit = Extract<Edit, { jobId: string }>
/** An edit that runs a job, before its job id is known (ImageEditor rowFirst). */
export type UnsentEdit = JobEdit extends infer E ? E extends { jobId: string } ? Omit<E, 'jobId' | 'unsent'> : never : never

let counter = 0
export function editId(): string {
  counter = (counter + 1) % 1_000_000
  return `e_${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

const masks = (s: EditSession) => s.edits.filter((e): e is Extract<Edit, { kind: 'mask' }> => e.kind === 'mask')

/** A mask's name: "Mask 1", "Mask 2"… */
function nextMaskName(s: EditSession): string {
  const used = new Set(masks(s).map((m) => m.name))
  for (let n = 1; ; n++) if (!used.has(`Mask ${n}`)) return `Mask ${n}`
}

/** The mask the brush and lasso add to: the active one, else a new one.
 *  Painting a hidden mask shows it first, so the paint is seen (features/image-editor-masks-layers.clan).
 *  Taking away (any 'sub') with no mask to take from changes nothing: see nothingToTake. */
export function withMaskOp(s: EditSession, op: MaskOp): EditSession {
  const active = masks(s).find((m) => m.id === s.active)
  if (active) {
    return {
      ...s,
      edits: s.edits.map((e) => (e.id === active.id ? { ...active, ops: [...active.ops, op] } : e)),
      hidden: s.hidden.includes(active.id) ? s.hidden.filter((h) => h !== active.id) : s.hidden,
    }
  }
  if (nothingToTake(s, op)) return s
  const m: Edit = { id: editId(), kind: 'mask', name: nextMaskName(s), ops: [op] }
  return { ...s, edits: [...s.edits, m], active: m.id }
}

/** A step that takes paint away with no mask to take it from: it would make an empty mask. */
export function nothingToTake(s: EditSession, op: MaskOp): boolean {
  return !masks(s).some((m) => m.id === s.active) && op.mode === 'sub'
}

/** Whether a mask has a Fill or Remove sent on it (alone, in an edit plan's step, or in a plan on its way). */
export const hasFill = (s: EditSession, maskId: string): boolean => s.edits.some((e) => spends(e, maskId))
const spends = (e: Edit, maskId: string) =>
  (e.kind === 'fill' && (e.maskId === maskId || !!e.maskIds?.includes(maskId))) || (e.kind === 'plan' && e.maskIds.includes(maskId))

/** Once a mask's Fill or Remove is sent, the next stroke starts a new mask (QA 2026-11-17: a second lasso
 *  joined Mask 1 and Fill 2 repainted Fill 1's area). */
export function afterSend(s: EditSession): EditSession {
  return s.active ? { ...s, active: undefined } : s
}

/** "New mask": an empty mask, active, so the next stroke paints it. An empty mask never shows in Layers
 *  or the Edits list unless it is the active one. */
export function newMask(s: EditSession): EditSession {
  const m: Edit = { id: editId(), kind: 'mask', name: nextMaskName(s), ops: [] }
  const dropEmpty = s.edits.filter((e) => !(e.kind === 'mask' && !e.ops.length))
  return { ...s, edits: [...dropEmpty, m], active: m.id }
}

/** What the strip says when there is nothing to take away. */
export const NOTHING_TO_TAKE = 'Nothing to take away yet: paint an area first'

/** One step taken back in the editor (⌘Z), to put back with redo (⇧⌘Z): a mask's stroke, or whole edits. */
export type Undone =
  | { t: 'op'; maskId: string; op: MaskOp }
  | { t: 'edits'; edits: Edit[]; hidden: string[]; active?: string }

/** ⌘Z in the editor: the active mask's last stroke, else (no active mask with strokes) the last edit with what
 *  depends on it. The document's undo is not touched: the edits are this browser's (ProjectUi.imageEdits). */
export function undoLast(s: EditSession): { session: EditSession; undone?: Undone } {
  const active = masks(s).find((m) => m.id === s.active)
  if (active?.ops.length) return { session: undoMaskOp(s), undone: { t: 'op', maskId: active.id, op: active.ops[active.ops.length - 1] } }
  const last = [...s.edits].reverse().find((e) => !(e.kind === 'mask' && !e.ops.length && e.id === s.active))
  if (!last) return { session: s }
  const next = undoEdit(s, last.id)
  const kept = new Set(next.edits.map((e) => e.id))
  const gone = s.edits.filter((e) => !kept.has(e.id))
  return { session: next, undone: { t: 'edits', edits: gone, hidden: s.hidden.filter((h) => !kept.has(h) && gone.some((e) => e.id === h)), ...(s.active ? { active: s.active } : {}) } }
}

/** ⇧⌘Z: the step put back. A stroke goes back on its mask (made active, and shown); edits come back at the end. */
export function redoUndone(s: EditSession, u: Undone): EditSession {
  if (u.t === 'op') {
    if (!masks(s).some((m) => m.id === u.maskId)) return s
    return withMaskOp({ ...s, active: u.maskId }, u.op)
  }
  const have = new Set(s.edits.map((e) => e.id))
  const back = u.edits.filter((e) => !have.has(e.id))
  return { ...s, edits: [...s.edits, ...back], hidden: [...s.hidden, ...u.hidden.filter((h) => !s.hidden.includes(h))], ...(u.active && back.some((e) => e.id === u.active) ? { active: u.active } : {}) }
}

/** The last stroke of the active mask taken back (⌘Z inside a mask). */
export function undoMaskOp(s: EditSession): EditSession {
  const active = masks(s).find((m) => m.id === s.active)
  if (!active || !active.ops.length) return s
  return { ...s, edits: s.edits.map((e) => (e.id === active.id ? { ...active, ops: active.ops.slice(0, -1) } : e)) }
}

/** Clear mask: the active mask emptied (it stays, named, for the next strokes). */
export function clearMask(s: EditSession): EditSession {
  return { ...s, edits: s.edits.map((e) => (e.id === s.active && e.kind === 'mask' ? { ...e, ops: [] } : e)) }
}

export function addEdit(s: EditSession, e: Edit): EditSession {
  return { ...s, edits: [...s.edits, e] }
}

export function updateEdit(s: EditSession, id: string, patch: Partial<Edit>): EditSession {
  return { ...s, edits: s.edits.map((e) => (e.id === id ? ({ ...e, ...patch } as Edit) : e)) }
}

/** Each edit's own undo: it goes, with what depends on it (a fill on a mask that goes). */
export function undoEdit(s: EditSession, id: string): EditSession {
  const gone = new Set([id])
  for (const e of s.edits) if (e.kind === 'fill' && gone.has(e.maskId)) gone.add(e.id)
  // An edit plan goes with its steps (editPlan.ts), and a step's plan row stays (its other steps may be done).
  const plans = new Set(s.edits.flatMap((e) => (gone.has(e.id) && e.kind === 'plan' ? [e.jobId] : [])))
  for (const e of s.edits) if ((e.kind === 'fill' || e.kind === 'whole') && e.plan && plans.has(e.plan.jobId)) gone.add(e.id)
  // A split goes with every change made to its layers (they name layers only it has).
  if (s.edits.some((e) => gone.has(e.id) && e.kind === 'split')) for (const e of s.edits) if (e.kind === 'layer' || e.kind === 'layerjob') gone.add(e.id)
  for (const e of s.edits) if (gone.has(e.id) && e.kind === 'layer') for (const w of e.with ?? []) gone.add(w)
  const edits = s.edits.filter((e) => !gone.has(e.id))
  return { edits, hidden: s.hidden.filter((h) => !gone.has(h)), ...(s.active && !gone.has(s.active) ? { active: s.active } : {}) }
}

export function toggleHidden(s: EditSession, id: string): EditSession {
  return { ...s, hidden: s.hidden.includes(id) ? s.hidden.filter((h) => h !== id) : [...s.hidden, id] }
}

/** An edit that counts: a mask with paint, a text with words, a result that arrived or is on the way. */
const counts = (e: Edit) => !(e.kind === 'mask' && !e.ops.length) && !(e.kind === 'text' && !e.text.trim()) && e.kind !== 'plan'
  // A split counts once its layers are in (Apply keeps them); a layer's job once it gave the layer its pixels.
  && !(e.kind === 'split' && !e.maps) && !(e.kind === 'layerjob' && !e.made)

/** The edits that count and show: what Apply saves (hidden ones are counted apart, by hiddenCount). A mask is
 *  never applied, so it is not an edit here (QA 2026-11-17: "4 edits not applied" when Apply saved 3). */
export function editCount(s: EditSession): number {
  return s.edits.filter((e) => counts(e) && e.kind !== 'mask' && !s.hidden.includes(e.id)).length
}

/** A mask painted and not filled yet: work the leave ask keeps or discards with the edits. */
export function unfilledMasks(s: EditSession): number {
  return masks(s).filter((m) => m.ops.length && !hasFill(s, m.id)).length
}

/** What leaving would keep or discard: the edits and unfilled masks made here, shown or hidden (Apply carries
 *  nothing over, so every one of them was made on this version). */
export function pendingCount(s: EditSession): number {
  return s.edits.filter((e) => counts(e) && e.kind !== 'mask').length + unfilledMasks(s)
}

/** The hidden layers that would otherwise count: hidden edits, and Frame when it is hidden. `ignore`: kinds
 *  that make no difference to the purpose (a send has no text or crop; masks are never applied). */
export function hiddenCount(s: EditSession, ignore: readonly EditKind[] = []): number {
  return s.edits.filter((e) => counts(e) && s.hidden.includes(e.id) && !ignore.includes(e.kind)).length + (s.hidden.includes('frame') ? 1 : 0)
}

/** "1 hidden layer is left out" (the pill, the Apply line, the send tray). */
export function leftOutLine(n: number): string {
  return `${plural(n, 'hidden layer')} ${n === 1 ? 'is' : 'are'} left out`
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** The top bar's pill: "3 edits not applied". */
export function notApplied(n: number): string {
  return `${plural(n, 'edit')} not applied`
}

/** What the versions menu says Apply will make (3.12), and what it lets go: hidden layers stay out of the new
 *  version entirely and are not kept (owner 2026-11-18, replacing IM3's carry-once). */
export function applyLine(n: number, version: number, hidden = 0, newest = version): string {
  const gone = hidden ? ` ${plural(hidden, 'hidden layer')} ${hidden === 1 ? 'is' : 'are'} left out and not kept.` : ''
  return `Apply saves your ${plural(n, 'edit')} as v${newest + 1}. v${version} stays.${gone}`
}

/** "Next: Fill or remove Mask 1": the next Runway step, when a painted mask has no fill yet. */
export function nextStep(s: EditSession): string | undefined {
  const m = masks(s).find((x) => x.ops.length && !hasFill(s, x.id))
  return m ? `Next: Fill or remove ${m.name}` : undefined
}

/** An edit as the list says it. `state` is its job's, when it has one. */
export function editLabel(e: Edit, s: EditSession, state?: 'running' | 'ready' | 'failed' | 'same' | 'unsent' | 'waiting'): string {
  switch (e.kind) {
    // A mask whose Fill or Remove was sent is spent: never "painting" (UAT round 3 R3-3); the next stroke starts a new one.
    case 'mask': return `${e.name}${s.active === e.id && !hasFill(s, e.id) ? ' · painting' : ''}`
    case 'text': return e.text.trim() ? `Text "${e.text}"` : 'Text · typing'
    case 'crop': return 'Crop'
    case 'fill': {
      const m = s.edits.find((x) => x.id === e.maskId)
      const name = m && m.kind === 'mask' ? m.name : 'mask'
      // An edit plan's step names its masks and says the plan's words (editPlan.ts).
      if (e.plan) {
        const names = (e.maskIds ?? [e.maskId]).map((id) => s.edits.find((x) => x.id === id)).flatMap((x) => (x?.kind === 'mask' ? [x.name] : []))
        return `Step ${e.plan.step} · ${names.join(', ') || name}: ${e.remove && !e.words ? 'Remove' : `"${e.words}"`}${state === 'running' ? ' · working' : ''}`
      }
      return `${e.remove ? `Remove ${name}` : `Fill ${name}: "${e.words}"`}${state === 'running' ? ' · working' : ''}`
    }
    case 'whole': return e.plan ? `One pass: "${e.words}"` : `Change whole frame: "${e.words}"`
    case 'upscale': return `Upscale ${e.scale}×`
    case 'plan': return `Plan · ${plural(e.maskIds.length, 'change')}${state === 'running' ? ' · working' : ''}`
    case 'split': return e.maps ? `Split into ${plural(Object.keys(e.maps.stack_layers).length, 'layer')}` : `Split into layers${state === 'running' ? ' · working' : ''}`
    case 'layer': return e.label
    case 'layerjob': return `${e.job === 'fill_behind' ? 'Fill behind' : 'Regenerate'} ${layerName(s, e.of ?? e.layerId)}${e.words && e.job === 'regenerate' ? `: "${e.words}"` : ''}${state === 'running' ? ' · working' : ''}`
  }
}

/** A layer's name as a row says it: the name its last rename gave it, else the split's. */
function layerName(s: EditSession, id: string): string {
  let name: string | undefined
  for (const e of s.edits) {
    if (e.kind === 'split' && e.maps?.stack_layers[id]) name = e.maps.stack_layers[id].name
    if (e.kind === 'layer' && e.patch[id]?.name) name = e.patch[id].name
  }
  return name ?? 'the layer'
}

export interface Layer { id: string; kind: EditKind | 'frame'; label: string; hidden: boolean; locked?: boolean; active?: boolean }

/** A text layer is called by its words, cut to fit the panel (re-test R3: every one was "Text", so hiding one could
 *  not say which); "Text" while it has none. */
export function textLayerName(text: string, max = 24): string {
  const words = text.trim().replace(/\s+/g, ' ')
  if (!words) return 'Text'
  return `"${words.length > max ? `${words.slice(0, max - 1).trimEnd()}…` : words}"`
}

/** The Layers panel, front first: text, masks, results, then the locked Frame (3.12). */
export function layersOf(s: EditSession, version: number): Layer[] {
  const rank: Record<EditKind, number> = { text: 0, mask: 1, fill: 3, whole: 3, upscale: 3, crop: 4, plan: 5, split: 5, layer: 5, layerjob: 5 }
  const out = s.edits
    // An empty mask that is not being painted is nothing (QA 2026-11-17: after Clear mask it stayed for good). A plan is
    // no picture: its steps are the layers.
    // A split and its changes are the picture's layers (LayersPanel), not edit layers.
    .filter((e) => e.kind !== 'crop' && e.kind !== 'plan' && e.kind !== 'split' && e.kind !== 'layer' && e.kind !== 'layerjob' && !(e.kind === 'mask' && !e.ops.length && s.active !== e.id))
    .map((e, i) => ({ e, i }))
    .sort((a, b) => rank[a.e.kind] - rank[b.e.kind] || b.i - a.i)
    .map(({ e }): Layer => ({
      id: e.id, kind: e.kind, hidden: s.hidden.includes(e.id), active: s.active === e.id,
      label: e.kind === 'text' ? textLayerName(e.text) : e.kind === 'mask' ? e.name
        : e.kind === 'fill' ? (e.plan ? `Step ${e.plan.step}` : e.remove ? 'Remove' : 'Fill') : e.kind === 'whole' ? (e.plan ? 'One pass' : 'Whole frame') : e.kind === 'upscale' ? `Upscale ${e.scale}×` : 'Crop',
    }))
  out.push({ id: 'frame', kind: 'frame', label: 'Frame', hidden: s.hidden.includes('frame'), locked: true })
  void version
  return out
}

/** The output size an upscale makes from our w x h frame ("→ 2688 × 1536"). */
/** The Fill box's hint (UAT round 2 R2-15: an example from before the fill stayed after it): what to do now, never
 *  words that read as already typed. A mask whose fill came back asks for a new area or new words. */
export function fillPlaceholder(masked: boolean, filled: boolean, hidden?: string): string {
  if (hidden) return `${hidden} is hidden. Show it to fill.`
  if (!masked) return 'Paint or lasso an area first'
  return filled ? 'Filled. Paint a new area, or say what else goes here' : 'What goes in the blue area, like: a red door'
}

/** The longest side Runway's Magnific reads a picture at (UAT round 2 R2-8): 1638 x 2048 at 2x came back 2458 x 3072,
 *  1365 x 768 came back 2730 x 1536. Both runs fit "read at most 1536 px a side, then scaled". One paid check confirms. */
const UPSCALE_READS_PX = 1536

/** What an upscale gives, as Runway returns it: the picture read at most UPSCALE_READS_PX a side, times the scale. */
function upscaledTo(w: number, h: number, scale: 2 | 4): { w: number; h: number } {
  const k = Math.min(1, UPSCALE_READS_PX / Math.max(w, h))
  return { w: Math.round(w * k) * scale, h: Math.round(h * k) * scale }
}

/** Whether an upscale makes the picture bigger at all (UAT round 3 R3-4: 2x of a 3072 px picture reads 1536 px and
 *  promises 3072 again, and was paid for nothing). */
export function upscaleGrows(w: number, h: number, scale: 2 | 4): boolean {
  const out = upscaledTo(w, h, scale)
  return out.w > w || out.h > h
}

/** Why Upscale is off at this scale: "Already full size: 2x gives 3072 px, as it is now. 4x makes it bigger." */
export function upscaleWhyNot(w: number, h: number, scale: 2 | 4): string | undefined {
  if (upscaleGrows(w, h, scale)) return undefined
  const long = Math.max(w, h)
  const other = scale === 2 && upscaleGrows(w, h, 4) ? ' 4× makes it bigger.' : ''
  return `Already full size: the upscaler reads at most ${UPSCALE_READS_PX} px a side, so ${scale}× gives ${long} px, as it is now.${other}`
}

/** Why Upscale is not offered while an upscale is already in the edits, not applied yet (UAT round 4, R3-4: the editor
 *  offered 2x again on top of a pending upscale), or undefined. A hidden or failed one does not count. */
export function pendingUpscale(s: EditSession, failed: (e: Edit) => boolean = () => false): string | undefined {
  const up = s.edits.find((e) => e.kind === 'upscale' && !s.hidden.includes(e.id) && !failed(e))
  return up ? 'An upscale is already in your edits: Apply it first (or undo it), then upscale the new version.' : undefined
}

/** A result that came back the same as the picture sent, said plainly (UAT round 3 R3-3). */
export function sameLine(e: Edit): string {
  if (e.kind === 'fill') return e.remove ? 'The removal came back unchanged.' : 'The fill came back unchanged.'
  return 'The change came back unchanged.'
}

export function upscaleSize(w: number, h: number, scale: 2 | 4): string {
  const out = upscaledTo(w, h, scale)
  return `→ ${out.w} × ${out.h}`
}

/** The edits as a frame keeps them (document frame.edits, at most 64): the op and its small params. */
export function editsForFrame(s: EditSession): { op: string; params?: Record<string, unknown> }[] {
  // Only what was applied: a hidden layer is left out of the picture, so out of its record too.
  return s.edits.filter((e) => counts(e) && !s.hidden.includes(e.id)).slice(0, 64).map((e) => {
    switch (e.kind) {
      case 'mask': return { op: 'mask', params: { name: e.name, steps: e.ops.length } }
      case 'text': return { op: 'text', params: { text: e.text } }
      case 'crop': return { op: 'crop', params: { x: e.x, y: e.y, w: e.w, h: e.h } }
      case 'fill': return e.remove
        ? { op: 'remove', params: { job: e.jobId, keep_outside: e.keepOutside } }
        : { op: 'fill', params: { words: e.words, job: e.jobId, keep_outside: e.keepOutside } }
      case 'whole': return { op: 'whole', params: { words: e.words, job: e.jobId, ...(e.keepOps ? { keep_outside: true } : {}) } }
      case 'upscale': return { op: 'upscale', params: { scale: e.scale, job: e.jobId } }
      case 'plan': return { op: 'plan', params: { job: e.jobId, masks: e.maskIds.length } } // never reached: counts() leaves a plan out
      case 'split': return { op: 'split', params: { job: e.jobId, layers: Object.keys(e.maps?.stack_layers ?? {}).length } }
      case 'layer': return { op: `layer_${e.op}`, params: { what: e.label.slice(0, 200) } }
      case 'layerjob': return { op: e.job, params: { job: e.jobId } }
    }
  })
}

/** The row of an edit that runs a job, in the session the moment the person confirms, with the job id the
 *  request will carry and `unsent` (re-test N1, 2026-11-18: a reload 0.3 s after Fill came back with no row and
 *  no words, because the row went in only after the picture and the mask were uploaded). `keep` writes the
 *  session down at once. The relay knows a job id once, so sending the row again never makes a second job. */
export function rowFirst(set: (f: (s: EditSession) => EditSession) => void, row: UnsentEdit, jobId: string, keep: () => void): JobEdit {
  const edit = { ...row, jobId, unsent: true } as JobEdit
  set((s) => addEdit(s, edit))
  keep()
  return edit
}

/** The row's job handed to the relay (runner.submit writes the job down before it asks, re-test N1); then the
 *  row is sent. If the send fails, a first send takes the row away (the error says why, the words go back),
 *  a Send again leaves it not sent. */
export async function sendRow(set: (f: (s: EditSession) => EditSession) => void, edit: JobEdit,
  submit: (edit: JobEdit) => Promise<string>, opts: { dropOnFail: boolean }): Promise<void> {
  try {
    const got = await submit(edit)
    set((s) => ({ ...s, edits: s.edits.map((e) => (e.id === edit.id && 'jobId' in e ? sentAs(e, got) : e)) }))
  } catch (e) {
    if (opts.dropOnFail) set((s) => undoEdit(s, edit.id))
    throw e
  }
}

function sentAs(e: JobEdit, jobId: string): JobEdit {
  const { unsent: _u, ...rest } = e
  return { ...rest, jobId } as JobEdit
}
