// The layer stack model (features/delayering.clan): pure functions every tool's adapter shares (the Image
// editor's Layers, the Art Director's master and sizes). Order is rank, ascending from the bottom (the
// background first); a move is one rank write, so two people reordering different layers never collide.
// Nothing here draws or writes: compose.ts draws, the adapters turn results into patches.

import { rankBetween, ranksBetween } from '../../../clan-store/src/rank'
import { newId as makeId } from '../lib/ulid'
import type { DelayerResult, LayerBox, LayerMaps, LayerStack, StackLayer } from './types'

const byRank = (a: StackLayer, b: StackLayer) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** A stack's layers, bottom first. */
export function layersOf(maps: Pick<LayerMaps, 'stack_layers'>, stackId: string): StackLayer[] {
  return Object.values(maps.stack_layers).filter((l) => l.stack_id === stackId).sort(byRank)
}

/** As the Layers panel lists them: front first. */
export function frontFirst(layers: StackLayer[]): StackLayer[] {
  return [...layers].sort(byRank).reverse()
}

/** The rank for a new layer at `index` of the bottom-first list (0: under everything; length: on top). */
export function rankAt(layers: StackLayer[], index: number): string {
  const sorted = [...layers].sort(byRank)
  const i = Math.max(0, Math.min(index, sorted.length))
  return rankBetween(sorted[i - 1]?.rank ?? null, sorted[i]?.rank ?? null)
}

/** Move one layer to `index` of the bottom-first list of the others: the one rank to write, or null when it
 *  would not move. */
export function moveTo(layers: StackLayer[], id: string, index: number): { id: string; rank: string } | null {
  const sorted = [...layers].sort(byRank)
  const from = sorted.findIndex((l) => l.id === id)
  if (from < 0) return null
  const others = sorted.filter((l) => l.id !== id)
  const i = Math.max(0, Math.min(index, others.length))
  if (i === from) return null
  return { id, rank: rankBetween(others[i - 1]?.rank ?? null, others[i]?.rank ?? null) }
}

// ── transforms (in the stack's pixels) ──────────────────────────────────────────────────────────

const r2 = (x: number) => Math.round(x * 100) / 100

export function moveBy(box: LayerBox, dx: number, dy: number): LayerBox {
  return { x: r2(box.x + dx), y: r2(box.y + dy), w: box.w, h: box.h }
}

/** Scale about a point (default the box's centre); the ratio is kept unless ky is given. */
export function scaleAbout(box: LayerBox, kx: number, ky: number = kx, about?: { x: number; y: number }): LayerBox {
  const cx = about?.x ?? box.x + box.w / 2
  const cy = about?.y ?? box.y + box.h / 2
  const w = Math.max(1, box.w * kx), h = Math.max(1, box.h * ky)
  return { x: r2(cx - (cx - box.x) * (w / box.w)), y: r2(cy - (cy - box.y) * (h / box.h)), w: r2(w), h: r2(h) }
}

/** An angle in degrees within -180..180, snapped to 15 degree steps when asked (Shift). */
export function normaliseAngle(deg: number, snap = false): number {
  let a = ((deg % 360) + 540) % 360 - 180
  if (snap) a = Math.round(a / 15) * 15
  return a === -180 ? 180 : r2(a)
}

/** Whether any of the layer's box shows on the picture (a layer moved wholly off is still kept). */
export function onPicture(box: LayerBox, w: number, h: number): boolean {
  return box.x < w && box.y < h && box.x + box.w > 0 && box.y + box.h > 0
}

// ── a split, as entities ─────────────────────────────────────────────────────────────────────────

export interface IngestOptions {
  of: LayerStack['of']
  jobId?: string
  provider?: string
  now?: string
  newId?: (prefix: string) => string
}

/** A delayer job's result as one stack and its layers: the read step's names, kinds and words where it ran
 *  (else the decomposer's), text words unconfirmed, the background locked (clicks on the picture pass it; the
 *  panel still picks it) and marked guessed. */
export function ingestSplit(result: DelayerResult, opts: IngestOptions): LayerMaps {
  const id = opts.newId ?? makeId
  const stackId = id('lstack')
  const stack: LayerStack = {
    id: stackId, v: 1, field_v: {}, of: opts.of, w: result.w, h: result.h, source: result.source,
    ...(opts.jobId ? { job_id: opts.jobId } : {}), ...(opts.provider ? { provider: opts.provider } : {}),
    ...(result.model ? { model: result.model } : {}), ...(opts.now ? { made_at: opts.now } : {}),
  }
  const read = new Map((result.read ?? []).map((r) => [r.z, r]))
  const split = [...result.layers].sort((a, b) => a.z - b.z)
  const ranks = ranksBetween(null, null, split.length)
  const stack_layers: Record<string, StackLayer> = {}
  split.forEach((s, i) => {
    const r = read.get(s.z)
    const words = r?.words ?? s.words
    const kind = r?.kind ?? s.kind
    const layer: StackLayer = {
      id: id('layer'), v: 1, field_v: {}, stack_id: stackId, rank: ranks[i], kind, name: (r?.name ?? s.name).slice(0, 200),
      asset: s.asset, box: { ...s.box }, rotation: 0, opacity: 1, visible: true, locked: kind === 'background',
      source: {
        op: 'delayer', ...(opts.jobId ? { job_id: opts.jobId } : {}), ...(result.model ? { model: result.model } : {}),
        ...(s.model_name ? { model_name: s.model_name } : {}), ...(s.model_box ? { model_box: s.model_box } : {}), z_index: s.z,
      },
      ...(s.guessed ? { guessed: true } : {}),
      ...(words ? { text: { words, read_by: r?.words && result.read_by === 'claude' ? 'claude' : 'model', confirmed: false, as_type: false } } : {}),
    }
    stack_layers[layer.id] = layer
  })
  return { layer_stacks: { [stackId]: stack }, stack_layers }
}

/** Apply as a new version: a copy of the stack for the new owner, each layer copied (with `from`) and its
 *  changes laid on; pixels are shared by hash. The old version's stack is never changed. */
export function copyStack(maps: LayerMaps, stackId: string, of: LayerStack['of'],
  changes: Record<string, Partial<Pick<StackLayer, 'box' | 'rotation' | 'opacity' | 'visible' | 'locked' | 'name' | 'kind' | 'rank' | 'text'>>> = {},
  newId: (prefix: string) => string = makeId): LayerMaps {
  const old = maps.layer_stacks[stackId]
  if (!old) throw new Error(`no stack ${stackId}`)
  const id = newId('lstack')
  const { composite: _c, composed_from: _f, ...rest } = old
  const stack: LayerStack = { ...rest, id, v: 1, field_v: {}, of }
  const stack_layers: Record<string, StackLayer> = {}
  for (const l of layersOf(maps, stackId)) {
    const copy: StackLayer = { ...l, ...(changes[l.id] ?? {}), id: newId('layer'), v: 1, field_v: {}, stack_id: id, from: l.id }
    stack_layers[copy.id] = copy
  }
  return { layer_stacks: { [id]: stack }, stack_layers }
}

/** Apply as a new version from an editor's working layers (the stack's layers as its rows left them, bottom first):
 *  a new stack for the new owner, each layer a copy with a new id (`from` the one it came from, when the stack had it);
 *  new layers (a merge) keep their pixels and get an id here. Hidden layers are kept. The old stack is never changed. */
export function stackFrom(maps: LayerMaps, stackId: string, of: LayerStack['of'], layers: readonly StackLayer[],
  newId: (prefix: string) => string = makeId): LayerMaps {
  const old = maps.layer_stacks[stackId]
  if (!old) throw new Error(`no stack ${stackId}`)
  const id = newId('lstack')
  const { composite: _c, composed_from: _f, ...rest } = old
  const stack: LayerStack = { ...rest, id, v: 1, field_v: {}, of }
  const stack_layers: Record<string, StackLayer> = {}
  for (const l of layers) {
    const { from: _from, ...own } = l
    const was = maps.stack_layers[l.id]?.stack_id === stackId
    const copy: StackLayer = { ...own, id: newId('layer'), v: 1, field_v: {}, stack_id: id, ...(was ? { from: l.id } : l.from ? { from: l.from } : {}) }
    stack_layers[copy.id] = copy
  }
  return { layer_stacks: { [id]: stack }, stack_layers }
}

/** How many layers a stack keeps, for 'Apply as v3 · keeps 9 layers'. */
export function layerCount(maps: Pick<LayerMaps, 'stack_layers'>, stackId: string): number {
  return layersOf(maps, stackId).length
}
