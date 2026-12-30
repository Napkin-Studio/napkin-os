// A size re-laid from the master's layers (features/delayering.clan, phase 2c; owner Q3 2026-12-06): the Art Director's
// adapter on the shared layer base. Pure. The master's stack (format_set.master.stack_id) is read by every relaid size;
// each size shows it through Size.placed, per layer a box in the size's delivery pixels or hidden there, by plan or by
// person. Precedence, as Edit type's overrides in layout.ts: a person's placement > the plan's > the rule (the stack
// fitted whole and centred, the background covering: layercompose's rule, relay/relayout.py rule_box). A new plan
// (Update sizes) rewrites the plan's placements and keeps the person's; Reset to plan brings the plan's box back from
// Size.plan.relayout. The relay composes the size from it for free (resize method relayout).

import guide from '../../../contracts/format-guide.json'
import type { AssetRef, FormatChannel, FormatSet, LayerBox, LayerStack, Placement, ProductionDocument, RelayoutPlan, Size, StackLayer, WireStack } from '../contracts/types'
import { drawPlan, type DrawStep } from '../layers/compose'
import { layersOf } from '../layers/model'
import type { Moved, StageLayer } from '../layers/LayerStage'

export interface MasterStack { stack: LayerStack; layers: StackLayer[] }

/** The set's master stack and its layers, bottom first; none when the master was never split. */
export function masterStack(d: Pick<ProductionDocument, 'layer_stacks' | 'stack_layers'>, set: Pick<FormatSet, 'master'>): MasterStack | undefined {
  const id = set.master.stack_id
  const stack = id ? d.layer_stacks?.[id] : undefined
  if (!stack) return undefined
  return { stack, layers: layersOf({ stack_layers: d.stack_layers ?? {} }, stack.id) }
}

/** The stack was split from the master the set has now (a new master leaves it behind: split it again). */
export const stackFresh = (set: Pick<FormatSet, 'master'>, ms: MasterStack) => !set.master.asset || ms.stack.source === set.master.asset

/** The stack the sizes are planned and laid from: behind flags.layers, and only while it is the master's own. */
export function layeredStack(d: ProductionDocument, set: FormatSet, on: boolean): MasterStack | undefined {
  if (!on) return undefined
  const ms = masterStack(d, set)
  return ms && stackFresh(set, ms) && ms.layers.length > 1 ? ms : undefined
}

/** The stack as a resize job carries it (relay-api input.resize.stack): the planner's names, kinds, boxes and words; with
 *  `assetOf`, each drawn layer's pixels for the relayout step. */
export function wireStack(ms: MasterStack, assetOf?: (sha: string) => AssetRef): WireStack {
  return {
    stack_id: ms.stack.id, w: ms.stack.w, h: ms.stack.h,
    layers: ms.layers.slice(0, 25).map((l) => ({
      id: l.id, rank: l.rank, kind: l.kind, name: l.name.slice(0, 200), box: { ...l.box },
      ...(l.rotation ? { rotation: l.rotation } : {}), ...(l.opacity !== 1 ? { opacity: l.opacity } : {}),
      ...(l.visible === false ? { visible: false } : {}),
      ...(l.text?.words ? { words: l.text.words.slice(0, 2000) } : {}), ...(l.text?.as_type ? { as_type: true } : {}),
      ...(assetOf ? { asset: assetOf(l.asset) } : {}),
    })),
  }
}

type Sz = { w: number; h: number }
export const sizeSpace = (s: Pick<Size, 'delivery'>): Sz => ({ w: s.delivery.width, h: s.delivery.height })

/** Where the rule puts a layer the size does not place: the background covers; any other keeps its place in the stack,
 *  the stack fitted whole and centred (contain). relay/relayout.py rule_box and layers/compose.ts drawPlan agree. */
export function ruleBox(stack: Sz, l: Pick<StackLayer, 'kind' | 'box'>, size: Sz): LayerBox {
  if (l.kind === 'background') {
    const k = Math.max(size.w / stack.w, size.h / stack.h)
    return { x: (size.w - stack.w * k) / 2, y: (size.h - stack.h * k) / 2, w: stack.w * k, h: stack.h * k }
  }
  const k = Math.min(size.w / stack.w, size.h / stack.h)
  const ox = (size.w - stack.w * k) / 2, oy = (size.h - stack.h * k) / 2
  return { x: ox + l.box.x * k, y: oy + l.box.y * k, w: l.box.w * k, h: l.box.h * k }
}

/** A layer's box on a size (its placement, else the rule's), in the size's pixels; null where the size hides it. */
export function boxOnSize(stack: Sz, l: Pick<StackLayer, 'id' | 'kind' | 'box'>, placed: Pick<Placement, 'layers'> | undefined, size: Sz): LayerBox | null {
  const own = placed?.layers?.[l.id]
  if (own?.hidden) return null
  return own?.box ?? ruleBox(stack, l, size)
}

/** Whose a layer's place on a size is. */
export function placedBy(placed: Placement | undefined, id: string): 'person' | 'plan' | 'rule' {
  return placed?.layers?.[id]?.by ?? 'rule'
}

/** The plan's background is a paid redraw of the background layer at the size's shape (regenerate or extend); cover and
 *  plain are free and made in the relayout step itself. */
export const redrawsBackground = (bg: RelayoutPlan['background'] | undefined): bg is RelayoutPlan['background'] & { method: 'regenerate' | 'extend' } =>
  !!bg && (bg.method === 'regenerate' || bg.method === 'extend')

/** A new plan on a size (Update sizes, Redo with words): the person's placements kept, the plan's rewritten; the size's
 *  redrawn background kept only while the plan asks for the same one. */
export function placementFromPlan(prev: Placement | undefined, plan: RelayoutPlan, stackId: string, prevPlan?: RelayoutPlan): Placement {
  const same = prev?.stack_id === stackId
  const layers: Placement['layers'] = {}
  if (same) for (const [id, v] of Object.entries(prev!.layers)) if (v.by === 'person') layers[id] = v
  for (const [id, v] of Object.entries(plan.layers)) if (!layers[id]) layers[id] = { ...(v.box ? { box: { ...v.box } } : {}), ...(v.hidden ? { hidden: true } : {}), by: 'plan' }
  const bg = plan.background
  const keepBg = same && !!prev!.background && redrawsBackground(bg) && !!prevPlan && prevPlan.background.method === bg.method && (prevPlan.background.scene ?? '') === (bg.scene ?? '')
  // A plain background (UAT 2026-12-07): the plan hides the master's background layer; the size is drawn on its colour.
  const fill = bg.method === 'plain' && bg.colour ? bg.colour : undefined
  return { stack_id: stackId, layers, ...(keepBg ? { background: prev!.background } : {}), ...(fill ? { fill } : {}) }
}

/** A person moved or scaled layers on a size (the layer stage's Moved, the angle is the master's): their boxes. */
export function personPlaced(prev: Placement | undefined, stackId: string, moved: readonly { id: string; box: LayerBox }[]): Placement {
  const base: Placement = prev?.stack_id === stackId ? { ...prev, layers: { ...prev.layers } } : { stack_id: stackId, layers: {} }
  for (const m of moved) base.layers[m.id] = { box: { ...m.box }, by: 'person' }
  return base
}

/** The eye on "Layers on this size": hidden or shown on this size alone, the person's. */
export function personHidden(prev: Placement | undefined, stackId: string, id: string, hidden: boolean, plan?: RelayoutPlan): Placement {
  const base: Placement = prev?.stack_id === stackId ? { ...prev, layers: { ...prev.layers } } : { stack_id: stackId, layers: {} }
  const had = base.layers[id]
  const box = had?.box ?? plan?.layers[id]?.box
  base.layers[id] = { ...(box ? { box } : {}), ...(hidden ? { hidden: true } : {}), by: 'person' }
  return base
}

/** Reset to plan: one layer (or every layer) back to the plan's place, or the rule's where the plan has none. */
export function resetToPlan(prev: Placement | undefined, plan: RelayoutPlan | undefined, stackId: string, id?: string): Placement {
  const base: Placement = prev?.stack_id === stackId ? { ...prev, layers: { ...prev.layers } } : { stack_id: stackId, layers: {} }
  for (const k of id ? [id] : Object.keys(base.layers)) {
    if (base.layers[k]?.by !== 'person') continue
    const p = plan?.layers[k]
    if (p) base.layers[k] = { ...(p.box ? { box: { ...p.box } } : {}), ...(p.hidden ? { hidden: true } : {}), by: 'plan' }
    else delete base.layers[k]
  }
  return base
}

// ── lettering too small to read (relay/relayout.py lettering_cap and small_text: the same rule) ─────────────────────

/** The estimated cap height of lettering filling a w x h box: n characters, each 0.8 cap wide on lines 1.4 caps apart,
 *  fill w x h = 1.12 n cap², whatever the line breaks; never more than one line (0.72 h). No words: 0.6 h. */
export function letteringCap(w: number, h: number, words?: string): number {
  if (w <= 0 || h <= 0) return 0
  const n = (words ?? '').replace(/\s+/g, '').length
  if (!n) return h * 0.6
  return Math.min(h * 0.72, Math.sqrt((w * h) / (1.12 * n)))
}

type GuideEntry = { lineCapMin?: number }
const GUIDE = guide as unknown as { channels: Partial<Record<string, GuideEntry>>; formats?: Record<string, GuideEntry> }

/** The format guide's least cap height for a size (a share of its height): its format's, else its channel's. */
export function lineCapMin(formatId: string, channel: FormatChannel): number {
  return GUIDE.formats?.[formatId]?.lineCapMin ?? GUIDE.channels[channel]?.lineCapMin ?? 0
}

/** The text layers shown as lettering on a size whose cap height there is under the guide's least. */
export function smallOnSize(ms: MasterStack, placed: Placement | undefined, size: Sz, capMin: number): StackLayer[] {
  if (capMin <= 0) return []
  const least = capMin * size.h
  return ms.layers.filter((l) => {
    if (l.kind !== 'text' || !l.visible || l.text?.as_type) return false
    const b = boxOnSize(ms.stack, l, placed, size)
    return !!b && letteringCap(b.w, b.h, l.text?.words) + 0.5 < least
  })
}

// ── what the type engine lays on a relaid size ───────────────────────────────────────────────────────────────────

/** The master's headline lettering: of its text layers shown as lettering, the one with the largest cap height. */
export function headlineLayer(ms: MasterStack): StackLayer | undefined {
  let best: StackLayer | undefined
  let cap = 0
  for (const l of ms.layers) {
    if (l.kind !== 'text' || l.visible === false || l.text?.as_type || !l.text?.words.trim()) continue
    const c = letteringCap(l.box.w, l.box.h, l.text.words)
    if (c > cap) { cap = c; best = l }
  }
  return best
}

/** A relaid size's words for our type engine: the text layers a person set as type (their lettering is not drawn), the
 *  tallest the line, the rest the legal. The poster's own lettering stays pixels (owner Q2), never typed twice. When the
 *  plan hides the master's headline lettering on this size (UAT 2026-12-07: a 728x90 said "the engine sets the line"
 *  and showed none), the engine sets the line instead: the set's line, else the headline's own words. Small print the
 *  plan hides is not set again. */
export function relayoutCopy(ms: MasterStack, placed?: Pick<Placement, 'stack_id' | 'layers'>, setLine?: string): { line?: string; legal?: string } {
  const typed = ms.layers.filter((l) => l.kind === 'text' && l.text?.as_type && l.text.words.trim() && l.visible !== false)
    .sort((a, b) => b.box.h - a.box.h)
  const [first, ...rest] = typed
  const legal = rest.map((l) => l.text!.words.trim()).join(' ')
  let line = first?.text!.words.trim()
  const head = !line && placed?.stack_id === ms.stack.id ? headlineLayer(ms) : undefined
  const own = head ? placed!.layers[head.id] : undefined
  if (head && own?.hidden && own.by === 'plan') line = setLine?.trim() || head.text!.words.trim()
  return { ...(line ? { line: line.slice(0, 300) } : {}), ...(legal ? { legal: legal.slice(0, 600) } : {}) }
}

/** The master's own logo is kept exactly on every relaid size while its layer shows; the Brand logo is laid only when it
 *  has none, or the person chose Use the Brand logo (the logo layer off for every size). */
export const keepsOwnLogo = (ms: MasterStack) => ms.layers.some((l) => l.kind === 'logo' && l.visible !== false)

/** What each kind of layer does on every size, in the Booth's words (features/delayering.clan design.ux.art_director). */
export function doesOnEverySize(l: Pick<StackLayer, 'kind' | 'text' | 'visible'>): string {
  if (l.visible === false) return 'Off on every size'
  switch (l.kind) {
    case 'background': return 'Remade at each shape, no objects, no words'
    case 'product':
    case 'person': return 'Kept exactly, placed by the plan'
    case 'logo': return 'Kept exactly'
    case 'text': return l.text?.as_type ? 'Set as type' : 'Kept as lettering'
    default: return 'Kept exactly, placed by the plan'
  }
}

// ── a relaid size composed in the browser (SizeCompose.tsx; make.browserPreview) ──────────────────────────────────

/** What the relay's relayout step draws for a size, before its type, as compose.ts steps at `out` pixels: the master's
 *  layers as the size places them (a layer set as type or ticked off for every size not drawn: relay/relayout.py
 *  layers_of), on the size's plain colour when it has one (`fill`; else white, the relay's paper). */
export function sizeComposeSteps(ms: MasterStack, size: Pick<Size, 'delivery' | 'placed'>, out: Sz): { steps: DrawStep[]; fill: string } {
  const placed = size.placed?.stack_id === ms.stack.id ? size.placed : undefined
  const layers = ms.layers.map((l) => ({ ...l, visible: l.visible !== false && !l.text?.as_type }))
  const steps = drawPlan(ms.stack, layers, out, { layers: placed?.layers ?? {}, ...(placed?.background ? { background: placed.background } : {}) }, sizeSpace(size))
  const fill = placed?.fill && /^#[0-9a-fA-F]{6}$/.test(placed.fill) ? placed.fill : '#FFFFFF'
  return { steps, fill }
}

// ── the layer stage on a size (SizeLayers.tsx) ──────────────────────────────────────────────────────────────────

/** The stage's view of a size: one layer per visible layer of the master, at its box on the size (size pixels). The
 *  background is the size's own when it has one, and never picked by a click; a locked size moves nothing. */
export function sizeStageLayers(ms: MasterStack, size: Size): StageLayer[] {
  const placed = size.placed?.stack_id === ms.stack.id ? size.placed : undefined
  const space = sizeSpace(size)
  const out: StageLayer[] = []
  for (const l of ms.layers) {
    if (l.visible === false || l.text?.as_type) continue
    const bg = l.kind === 'background'
    const box = bg && placed?.background ? { x: 0, y: 0, w: space.w, h: space.h } : boxOnSize(ms.stack, l, placed, space)
    if (!box) continue
    out.push({ id: l.id, rank: l.rank, asset: bg && placed?.background ? placed.background : l.asset, box,
      rotation: bg ? 0 : l.rotation ?? 0, opacity: l.opacity ?? 1, visible: true, locked: bg || !!size.locked })
  }
  return out
}

/** Moves as the size keeps them: the box only (the angle is the master's layer's). */
export const placedMoves = (moved: readonly Moved[]) => moved.map((m) => ({ id: m.id, box: m.box }))

