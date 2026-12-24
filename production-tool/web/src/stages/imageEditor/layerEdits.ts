// The picture's layers in the Image editor (features/delayering.clan, phase 2d): what the session holds and how its rows
// change them. Pure, for the tests. The working layers are the split's (an Edits row, `split`, holding the stack its
// read named) or, once applied, the open version's own stack (Frame.stack_id). Every change after that is a `layer` row
// ("Moved Bottle", one per gesture) or a `layerjob` row (Fill behind, Regenerate this layer), each with its undo, so
// "nothing changes until Apply" still holds: Apply writes the layers as these rows leave them (apply.ts).

import { frontFirst, layersOf, moveTo, normaliseAngle } from '../../layers/model'
import type { LayerBox, LayerMaps, LayerStack, StackLayer } from '../../layers/types'
import { addEdit, type Edit, type EditSession, type LayerOp, type LayerPatch } from './edits'
import type { Plan } from './compose'

export interface Working {
  maps: LayerMaps
  stackId: string
  stack: LayerStack
  /** The layers as the rows leave them, bottom first (hidden ones too). */
  layers: StackLayer[]
  /** Where they came from: a split in this session, or the version's own stack. */
  origin: 'split' | 'version'
}

type Maps = { layer_stacks?: Record<string, LayerStack>; stack_layers?: Record<string, StackLayer> }

/** The split that holds the working layers: the last one landed, unless its row was undone. */
export function splitOf(s: EditSession): Extract<Edit, { kind: 'split' }> | undefined {
  return [...s.edits].reverse().find((e): e is Extract<Edit, { kind: 'split' }> => e.kind === 'split' && !!e.maps && !!e.stackId)
}

/** The picture's working layers, or undefined when it has none (before a split, and on a version with no stack). */
export function workingLayers(s: EditSession, doc: Maps, versionStack?: string): Working | undefined {
  const split = splitOf(s)
  let maps: LayerMaps | undefined
  let stackId: string | undefined
  if (split?.maps && split.stackId) {
    maps = split.maps
    stackId = split.stackId
  } else if (versionStack && doc.layer_stacks?.[versionStack]) {
    maps = { layer_stacks: doc.layer_stacks, stack_layers: doc.stack_layers ?? {} }
    stackId = versionStack
  }
  if (!maps || !stackId) return undefined
  return { maps, stackId, stack: maps.layer_stacks[stackId], layers: applyRows(layersOf(maps, stackId), s.edits), origin: split ? 'split' : 'version' }
}

/** At most this many pixels a layer keeps to flip back to (layer-stack.schema.json variants maxItems). */
export const MAX_VARIANTS = 8

/** A layer given new pixels: the old ones kept in `variants` (at most 8, the oldest not shown going first), the new
 *  one active. */
export function withVariant(l: StackLayer, asset: string, jobId?: string): LayerPatch {
  let variants = l.variants?.length ? [...l.variants] : [{ asset: l.asset }]
  variants.push({ asset, ...(jobId ? { job_id: jobId } : {}) })
  while (variants.length > MAX_VARIANTS) {
    const active = l.active_variant ?? 0
    const drop = active === 0 ? 1 : 0
    variants = variants.filter((_, i) => i !== drop)
  }
  return { asset, variants, active_variant: variants.length - 1 }
}

/** Flip a layer back (or on) to one of its variants. */
export function pickVariant(l: StackLayer, i: number): LayerPatch | null {
  const v = l.variants?.[i]
  return v && i !== (l.active_variant ?? 0) ? { asset: v.asset, active_variant: i } : null
}

/** The rows laid on the layers in order: each row's patch, its new layers and the pixels a layer's job gave. */
export function applyRows(base: StackLayer[], edits: readonly Edit[]): StackLayer[] {
  const out = new Map(base.map((l) => [l.id, l]))
  for (const e of edits) {
    if (e.kind === 'layer') {
      for (const a of e.add ?? []) out.set(a.id, a)
      for (const [id, p] of Object.entries(e.patch)) {
        const l = out.get(id)
        if (!l) continue
        if (p.gone) { out.delete(id); continue }
        out.set(id, { ...l, ...p })
      }
    } else if (e.kind === 'layerjob' && e.made) {
      const l = out.get(e.layerId)
      if (l) out.set(l.id, { ...l, ...withVariant(l, e.made, e.jobId) })
    }
  }
  return [...out.values()].sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0))
}

// ── the rows ─────────────────────────────────────────────────────────────────────────────────────

/** Layers named as a row says them: "Bottle", "Bottle and Logo", "3 layers". */
export function namesOf(layers: readonly Pick<StackLayer, 'name'>[]): string {
  if (layers.length === 1) return layers[0].name
  if (layers.length === 2) return `${layers[0].name} and ${layers[1].name}`
  return `${layers.length} layers`
}

const VERB: Record<LayerOp, string> = {
  move: 'Moved', scale: 'Scaled', rotate: 'Turned', box: 'Placed', hide: 'Hid', show: 'Showed', lock: 'Locked', unlock: 'Unlocked',
  rename: 'Renamed', kind: 'Changed the kind of', opacity: 'Changed the opacity of', reorder: 'Reordered', type: 'Set as type',
  words: 'Confirmed the words of', variant: 'Flipped', merge: 'Merged', delete: 'Deleted', align: 'Aligned',
}

/** "Moved Bottle", "Hid Logo and Bottle". */
export function rowLabel(op: LayerOp, layers: readonly Pick<StackLayer, 'name'>[]): string {
  return `${VERB[op]} ${namesOf(layers)}`
}

/** A change to the layers as an Edits row. `run`: a key that joins this change to the row before it when that row has
 *  the same key (a run of arrow-key nudges is one row, "collapsed per gesture"). An empty patch makes no row. */
export function layerRow(s: EditSession, row: { op: LayerOp; label: string; patch: Record<string, LayerPatch>; add?: StackLayer[]; run?: string; with?: string[] }, id: string): EditSession {
  if (!Object.keys(row.patch).length && !row.add?.length) return s
  const last = s.edits.at(-1)
  if (row.run && last?.kind === 'layer' && last.run === row.run) {
    const patch = { ...last.patch }
    for (const [k, p] of Object.entries(row.patch)) patch[k] = { ...(patch[k] ?? {}), ...p }
    return { ...s, edits: [...s.edits.slice(0, -1), { ...last, patch }] }
  }
  return addEdit(s, { id, kind: 'layer', ...row })
}

/** What a stage gesture reports (LayerStage.ts), as a row's patch: only the layers that changed. */
export interface Moved { id: string; box: LayerBox; rotation: number }
export function gesturePatch(layers: readonly StackLayer[], moved: readonly Moved[]): Record<string, LayerPatch> {
  const patch: Record<string, LayerPatch> = {}
  for (const m of moved) {
    const l = layers.find((x) => x.id === m.id)
    if (!l) continue
    const p: LayerPatch = {}
    if (!sameBox(l.box, m.box)) p.box = m.box
    const rotation = normaliseAngle(m.rotation)
    if (Math.abs(rotation - normaliseAngle(l.rotation)) > 0.01) p.rotation = rotation
    if (Object.keys(p).length) patch[m.id] = p
  }
  return patch
}

const sameBox = (a: LayerBox, b: LayerBox) => [a.x - b.x, a.y - b.y, a.w - b.w, a.h - b.h].every((d) => Math.abs(d) < 0.01)

/** Which verb a gesture's patch is: a scale when a size changed, a turn when only the angle did, else a move. */
export function gestureOp(layers: readonly StackLayer[], patch: Record<string, LayerPatch>): LayerOp {
  const ps = Object.entries(patch)
  if (ps.some(([id, p]) => p.box && (Math.abs(p.box.w - (layers.find((l) => l.id === id)?.box.w ?? p.box.w)) > 0.01))) return 'scale'
  if (ps.every(([, p]) => p.rotation !== undefined)) return 'rotate'
  return 'move'
}

/** Drag a panel row (front first) to `toFront` (its place in the front-first list without it): the one rank to write. */
export function reorderPatch(layers: readonly StackLayer[], id: string, toFront: number): Record<string, LayerPatch> {
  const others = layers.length - 1
  const at = moveTo([...layers], id, others - Math.max(0, Math.min(toFront, others)))
  return at ? { [id]: { rank: at.rank } } : {}
}

/** The layers' front-first order, as the panel lists them. */
export const panelOrder = (layers: readonly StackLayer[]) => frontFirst([...layers])

/** Align several layers to the first one's edge or centre, in the stack's pixels (their boxes as drawn, unrotated). */
export function alignPatch(layers: readonly StackLayer[], ids: readonly string[], to: 'left' | 'centre' | 'right' | 'top' | 'middle' | 'bottom'): Record<string, LayerPatch> {
  const picked = layers.filter((l) => ids.includes(l.id) && !l.locked)
  if (picked.length < 2) return {}
  const x0 = Math.min(...picked.map((l) => l.box.x)), x1 = Math.max(...picked.map((l) => l.box.x + l.box.w))
  const y0 = Math.min(...picked.map((l) => l.box.y)), y1 = Math.max(...picked.map((l) => l.box.y + l.box.h))
  const patch: Record<string, LayerPatch> = {}
  for (const l of picked) {
    const b = { ...l.box }
    if (to === 'left') b.x = x0
    else if (to === 'right') b.x = x1 - b.w
    else if (to === 'centre') b.x = (x0 + x1) / 2 - b.w / 2
    else if (to === 'top') b.y = y0
    else if (to === 'bottom') b.y = y1 - b.h
    else b.y = (y0 + y1) / 2 - b.h / 2
    if (!sameBox(b, l.box)) patch[l.id] = { box: { x: r2(b.x), y: r2(b.y), w: b.w, h: b.h } }
  }
  return patch
}

const r2 = (x: number) => Math.round(x * 100) / 100

/** The layer just under `id` (Merge down's partner), or undefined when it is the bottom one. */
export function layerBelow(layers: readonly StackLayer[], id: string): StackLayer | undefined {
  const i = layers.findIndex((l) => l.id === id)
  return i > 0 ? layers[i - 1] : undefined
}

// ── Set as type (design.ux.text_layers; the Canva word-substitution incident) ─────────────────────────────────────

/** The words a text layer would be set with, and who read them: the read step's, or the decomposer's name. */
export function wordsToConfirm(l: StackLayer): { words: string; by: 'claude' | 'model' | 'person'; confirmed: boolean } {
  if (l.text) return { words: l.text.words, by: l.text.read_by, confirmed: l.text.confirmed }
  return { words: l.name, by: 'model', confirmed: false }
}

/** The person confirmed (or corrected) the words against the crop: read_by person, confirmed. */
export function confirmWords(l: StackLayer, words: string): LayerPatch {
  const said = words.trim().slice(0, 2000)
  return { text: { ...(l.text ?? { as_type: false }), words: said, read_by: 'person', confirmed: true } }
}

/** Why Set as type cannot run yet, or undefined: words are never set without a person confirming them. */
export function setAsTypeProblem(l: StackLayer): string | undefined {
  if (l.kind !== 'text') return 'Only a text layer can be set as type.'
  if (!l.text?.words.trim()) return 'Say the words first.'
  if (!(l.text.confirmed && l.text.read_by === 'person')) return 'Check the words against the crop and confirm them first.'
  return undefined
}

/** Set as type: the raster layer hides and is marked as type; the editor adds a text edit at its box with the words. */
export function setAsTypePatch(l: StackLayer): LayerPatch {
  const why = setAsTypeProblem(l)
  if (why) throw new Error(why)
  return { visible: false, text: { ...l.text!, as_type: true } }
}

/** The text edit that sets a layer's words in the house face, at its box (0-1 of the picture; its height the box's
 *  height over its lines). */
export function typeEditFor(l: StackLayer, stack: { w: number; h: number }): { text: string; x: number; y: number; size: number } {
  const words = (l.text?.words ?? '').replace(/\s*\n\s*/g, ' ').trim()
  const lines = Math.max(1, (l.text?.words ?? '').split('\n').filter((x) => x.trim()).length)
  return {
    text: words,
    x: Math.min(0.98, Math.max(0, l.box.x / stack.w)),
    y: Math.min(0.98, Math.max(0, l.box.y / stack.h)),
    size: Math.min(0.3, Math.max(0.02, (l.box.h / stack.h / lines) * 0.8)),
  }
}

/** What Apply does with the picture's layers (UAT 2026-12-07: a picture split into layers, then changed with Make N changes
 *  and applied, came back as v3 with the edits in its picture and v2's 13 layers as its stack, and the next Apply said it
 *  kept them). The layers become the new version's own stack only when the picture saved is the layers alone: layer rows
 *  only (moves, hides, renames, merges, Fill behind, Regenerate this layer). A fill, a plan's change, Change whole picture,
 *  Upscale, text or a crop changes the picture over them, so they no longer match it and stay behind. undefined: no layers. */
export function layersFate(applied: Plan | undefined, working: Working | undefined): 'keep' | 'left' | undefined {
  if (!working || !applied) return undefined
  return applied.steps.length === 1 && applied.steps[0].kind === 'layers' && !applied.crop ? 'keep' : 'left'
}

/** What a version made by Apply whose layers stayed behind says, before "Split again". */
export const LEFT_BEHIND = 'Layers were left behind because the picture changed'

/** "Apply as v3 · the layers stay behind": the Apply line when the edits change the picture over the layers. */
export function leftLine(next: number): string {
  return `Apply as v${next} · the layers stay behind: your edits change the picture over them`
}

/** A version whose layers were left behind by its Apply: an edit with no stack of its own, made from a version that had
 *  one. Its picture is not its parent's layers, so it has none until the person splits it again. */
export function layersLeftBehind(doc: { frames: Record<string, { parent_id?: string; stack_id?: string; kind?: string }> }, frameId?: string): boolean {
  const f = frameId ? doc.frames[frameId] : undefined
  if (!f || f.kind !== 'edited' || f.stack_id || !f.parent_id) return false
  return !!doc.frames[f.parent_id]?.stack_id
}

/** "Apply as v3 · keeps 9 layers". */
export function keepsLine(next: number, layers: number): string {
  return `Apply as v${next} · keeps ${layers} ${layers === 1 ? 'layer' : 'layers'}`
}
