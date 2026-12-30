// The layer stage (features/delayering.clan design.base.stage): picking and moving a picture's layers, shared by the
// Image editor and (later) the Art Director. DOM-free: a local, unsynced canvas-engine SceneStore with one image record
// per visible layer (x, y, w, h, rotation, z from rank, locked, opacity), the engine's SelectTool for picking, Shift to
// add, the marquee, moves and nudges, and its Renderer to draw the layers live while they move. Two gestures are the
// stage's own, built on the engine's frame and handles: a corner scales with the ratio kept (Shift frees it; the
// engine's scale is uniform only) and the knob above the frame turns the picked layers (Shift snaps to 15 degrees).
//
// A click picks the topmost visible, unlocked layer whose pixels are under the pointer (its alpha, not its box); a
// locked layer is passed by clicks on the picture and still picks from the panel. Layers may go partly off the
// picture. Nothing is written anywhere but this local scene: pointer-up reports what changed (Moved[]) to the adapter,
// which makes its Edits row (the editor) or its Size.placed patch (the Art Director).

import * as Y from 'yjs'
import {
  element, HANDLE_PAD, HANDLE_PX, Renderer, SceneStore, SelectTool, TOUCH_HANDLE_PX,
  type Bitmap, type DrawContext, type ElementRecord, type PathLike, type PointerKind,
} from '../../../canvas-engine/src'
import { normaliseAngle } from './model'
import type { LayerBox, StackLayer } from './types'

export interface Pt { x: number; y: number }

/** What the stage needs of a layer. */
export type StageLayer = Pick<StackLayer, 'id' | 'asset' | 'box' | 'rotation' | 'opacity' | 'visible' | 'locked' | 'rank'>

/** A layer's alpha, sampled small (at most ALPHA_SIDE a side): 0-255, row major. */
export interface AlphaGrid { w: number; h: number; a: Uint8Array }
export const ALPHA_SIDE = 256
/** A pixel this opaque or more is the layer's (a soft edge's faint fringe is not). */
export const ALPHA_MIN = 24

/** What a gesture changed, per layer: its new box and angle (degrees). */
export interface Moved { id: string; box: LayerBox; rotation: number }

/** The knob that turns the picked layers sits this far (screen pixels) above the frame's handles. */
export const KNOB_PX = 22
/** The smallest a layer is scaled to, on its long side, in the picture's pixels. */
export const MIN_SIDE = 8

const rad = (deg: number) => (deg * Math.PI) / 180
const deg = (r: number) => (r * 180) / Math.PI
const r2 = (x: number) => Math.round(x * 100) / 100

// ── the maths (pure) ─────────────────────────────────────────────────────────────────────────────

/** p in the layer's own unrotated box, 0-1 (outside the box: outside 0-1). */
export function localOf(l: Pick<StageLayer, 'box' | 'rotation'>, p: Pt): Pt {
  const { x, y, w, h } = l.box
  const cx = x + w / 2, cy = y + h / 2
  const a = -rad(l.rotation ?? 0)
  const dx = p.x - cx, dy = p.y - cy
  const ux = dx * Math.cos(a) - dy * Math.sin(a)
  const uy = dx * Math.sin(a) + dy * Math.cos(a)
  return { x: (ux + w / 2) / w, y: (uy + h / 2) / h }
}

/** Is p on the layer's own pixels? Its alpha there when it is known, else inside its turned box. */
export function onLayer(l: Pick<StageLayer, 'box' | 'rotation'>, p: Pt, grid?: AlphaGrid): boolean {
  const u = localOf(l, p)
  if (u.x < 0 || u.y < 0 || u.x > 1 || u.y > 1) return false
  if (!grid) return true
  const gx = Math.min(grid.w - 1, Math.floor(u.x * grid.w))
  const gy = Math.min(grid.h - 1, Math.floor(u.y * grid.h))
  return grid.a[gy * grid.w + gx] >= ALPHA_MIN
}

/** The topmost visible, unlocked layer whose pixels are under p (layers in any order; rank decides). */
export function hitLayer<L extends StageLayer>(layers: readonly L[], p: Pt, alphaOf: (asset: string) => AlphaGrid | undefined): L | undefined {
  const top = [...layers].sort((a, b) => (a.rank < b.rank ? 1 : a.rank > b.rank ? -1 : 0))
  return top.find((l) => l.visible !== false && !l.locked && (l.opacity ?? 1) > 0 && onLayer(l, p, alphaOf(l.asset)))
}

/** A layer's four corners as drawn (turned about its centre), clockwise from the top left. */
export function cornersOf(l: Pick<StageLayer, 'box' | 'rotation'>): Pt[] {
  const { x, y, w, h } = l.box
  const cx = x + w / 2, cy = y + h / 2
  const a = rad(l.rotation ?? 0)
  return [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]].map(([dx, dy]) => ({
    x: cx + dx * Math.cos(a) - dy * Math.sin(a), y: cy + dx * Math.sin(a) + dy * Math.cos(a),
  }))
}

/** The box round layers as drawn (their turned corners). */
export function frameOf(ls: readonly Pick<StageLayer, 'box' | 'rotation'>[]): LayerBox | null {
  if (!ls.length) return null
  const pts = ls.flatMap(cornersOf)
  const x0 = Math.min(...pts.map((p) => p.x)), x1 = Math.max(...pts.map((p) => p.x))
  const y0 = Math.min(...pts.map((p) => p.y)), y1 = Math.max(...pts.map((p) => p.y))
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

/** Where the knob is: above the frame's top middle, past the handles (screen pixels at this zoom). Kept on the picture
 *  (`bounds`): a layer at the top edge has its knob below it instead. */
export function knobOf(frame: LayerBox, zoom: number, bounds?: { w: number; h: number }): Pt {
  const off = (HANDLE_PAD + KNOB_PX) / zoom
  const x = frame.x + frame.w / 2
  if (!bounds) return { x, y: frame.y - off }
  const m = HANDLE_PX / zoom
  const y = frame.y - off >= m ? frame.y - off : frame.y + frame.h + off
  return { x: Math.min(bounds.w - m, Math.max(m, x)), y: Math.min(bounds.h - m, Math.max(m, y)) }
}

export type Corner = 'nw' | 'ne' | 'sw' | 'se'

/** The corner handles, HANDLE_PAD outside the frame (the engine's place for them), kept on the picture (`bounds`):
 *  the stage shows only the picture, so a layer at its edge still has all four in reach. */
export function handlesOf(frame: LayerBox, zoom: number, bounds?: { w: number; h: number }): { corner: Corner; x: number; y: number }[] {
  const d = HANDLE_PAD / zoom
  const { x, y, w, h } = frame
  const m = HANDLE_PX / zoom
  const keep = (v: number, max: number) => (bounds ? Math.min(max - m, Math.max(m, v)) : v)
  return ([['nw', x - d, y - d], ['ne', x + w + d, y - d], ['sw', x - d, y + h + d], ['se', x + w + d, y + h + d]] as [Corner, number, number][])
    .map(([corner, cx, cy]) => ({ corner, x: keep(cx, bounds?.w ?? 0), y: keep(cy, bounds?.h ?? 0) }))
}

/** A layer turned by `by` degrees about c: its centre goes round c, its angle grows by the same. */
export function turnedAbout(l: Pick<StageLayer, 'box' | 'rotation'>, c: Pt, by: number): { box: LayerBox; rotation: number } {
  const { x, y, w, h } = l.box
  const a = rad(by)
  const dx = x + w / 2 - c.x, dy = y + h / 2 - c.y
  const nx = c.x + dx * Math.cos(a) - dy * Math.sin(a), ny = c.y + dx * Math.sin(a) + dy * Math.cos(a)
  return { box: { x: r2(nx - w / 2), y: r2(ny - h / 2), w, h }, rotation: normaliseAngle((l.rotation ?? 0) + by) }
}

/** A layer scaled about a point by kx, ky in the picture's axes. A turned layer keeps its angle; its own sides scale by
 *  how much of each axis they lie along (equal when kx = ky, so a uniform scale is exact). */
export function scaledAbout(l: Pick<StageLayer, 'box' | 'rotation'>, o: Pt, kx: number, ky: number): LayerBox {
  const { x, y, w, h } = l.box
  const a = rad(l.rotation ?? 0)
  const c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a))
  const sw = Math.hypot(kx * c, ky * s), sh = Math.hypot(kx * s, ky * c)
  let nw = w * sw, nh = h * sh
  const long = Math.max(nw, nh)
  if (long < MIN_SIDE) { nw *= MIN_SIDE / long; nh *= MIN_SIDE / long }
  const cx = o.x + (x + w / 2 - o.x) * kx, cy = o.y + (y + h / 2 - o.y) * ky
  return { x: r2(cx - nw / 2), y: r2(cy - nh / 2), w: r2(nw), h: r2(nh) }
}

/** The angle a turn has gone through, in degrees, from where it was pressed to p, about c; Shift snaps it to 15. */
export function turnOf(c: Pt, from: Pt, p: Pt, snap: boolean): number {
  const by = deg(Math.atan2(p.y - c.y, p.x - c.x) - Math.atan2(from.y - c.y, from.x - c.x))
  return normaliseAngle(by, snap)
}

/** The scale a corner drag asks for: kx, ky from the anchor (the opposite corner); equal unless free (Shift). */
export function cornerScale(frame: LayerBox, anchor: Pt, p: Pt, free: boolean): { kx: number; ky: number } {
  const kx = Math.abs(p.x - anchor.x) / Math.max(1e-9, frame.w)
  const ky = Math.abs(p.y - anchor.y) / Math.max(1e-9, frame.h)
  if (free) return { kx: Math.max(kx, 1e-3), ky: Math.max(ky, 1e-3) }
  const k = Math.max(kx, ky, 1e-3)
  return { kx: k, ky: k }
}

// ── the scene ────────────────────────────────────────────────────────────────────────────────────

/** A layer as an engine record: degrees become radians, the rank the z. */
export function recordOf(l: StageLayer): ElementRecord {
  return element({
    id: l.id, kind: 'image', z: l.rank, x: l.box.x, y: l.box.y, w: l.box.w, h: l.box.h, rotation: rad(l.rotation ?? 0),
    opacity: Math.min(1, Math.max(0, l.opacity ?? 1)), locked: !!l.locked, props: { assetSha: l.asset },
  })
}

const same = (a: ElementRecord, b: ElementRecord) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h && a.rotation === b.rotation
  && a.z === b.z && a.opacity === b.opacity && a.locked === b.locked && a.props.assetSha === b.props.assetSha

export interface StageHost {
  /** A layer's pixels, if decoded (the host loads them when not, then calls redraw). */
  bitmap(sha: string): Bitmap | undefined
  /** A layer's alpha, if known (else clicks use its box). */
  alphaOf(sha: string): AlphaGrid | undefined
  newPath(): PathLike
}

type Own =
  | { kind: 'scale'; frame: LayerBox; anchor: Pt; ids: string[] }
  | { kind: 'turn'; c: Pt; from: Pt; ids: string[]; one: boolean }

export class LayerScene {
  readonly scene = new SceneStore(new Y.Doc())
  /** The picture's size: handles and the knob stay on it (keepOn). */
  private bounds: { w: number; h: number } | undefined

  keepOn(size: { w: number; h: number }) {
    this.bounds = size
  }
  readonly tool: SelectTool
  readonly renderer: Renderer
  private layers: StageLayer[] = []
  private own: Own | null = null
  /** Every record's place at the press, to tell what the gesture changed. */
  private at: Map<string, ElementRecord> | null = null
  private readonly cbs = new Set<() => void>()
  private readonly host: StageHost

  constructor(host: StageHost) {
    this.host = host
    this.tool = new SelectTool(this.scene, (x, y) => {
      const l = hitLayer(this.layers, { x, y }, (a) => this.host.alphaOf(a))
      return l ? this.scene.get(l.id) : undefined
    })
    this.renderer = new Renderer(this.scene, { newPath: () => host.newPath(), bitmap: (sha) => host.bitmap(sha) })
    this.tool.onChange(() => this.changed())
  }

  onChange(cb: () => void): () => void {
    this.cbs.add(cb)
    return () => void this.cbs.delete(cb)
  }

  private changed() {
    for (const cb of this.cbs) cb()
  }

  /** Draw again (a layer's pixels arrived). */
  redraw() {
    this.changed()
  }

  /** The layers as they are now (the adapter's rows laid on): one record per visible layer. Never during a gesture. */
  sync(layers: readonly StageLayer[]) {
    this.layers = [...layers]
    if (this.busy()) return
    const want = new Map(layers.filter((l) => l.visible !== false).map((l) => [l.id, recordOf(l)]))
    const put = [...want.values()].filter((r) => { const was = this.scene.get(r.id); return !was || !same(was, r) })
    const gone = this.scene.all().filter((r) => !want.has(r.id)).map((r) => r.id)
    if (put.length || gone.length) this.scene.change((tx) => { if (gone.length) tx.remove(gone); if (put.length) tx.put(put) }, { undoable: false })
    this.changed()
  }

  /** A gesture is under way (a press not released, or nudges not flushed). */
  busy(): boolean {
    return !!this.own || !!this.at || this.tool.busy()
  }

  picked(): string[] {
    return [...this.tool.selected]
  }

  /** Pick from the panel (any layer, locked or hidden ones too). */
  pick(ids: Iterable<string>) {
    this.tool.set(ids)
  }

  /** Esc: nothing picked, and any gesture dropped. */
  clear() {
    this.own = null
    this.at = null
    this.tool.cancel()
    this.tool.set([])
  }

  /** The picked layers that are on the stage (visible), as layers. */
  private shown(): StageLayer[] {
    const ids = this.tool.selected
    return this.layers.filter((l) => ids.has(l.id) && l.visible !== false && this.scene.get(l.id))
  }

  /** The frame round the picked layers as drawn now, and whether its handles act (something in it is unlocked). */
  frame(): { box: LayerBox; handles: boolean } | null {
    const rs = this.shown().map((l) => this.scene.get(l.id)!).map((r) => {
      const pv = this.tool.preview
      return pv?.ids.has(r.id) ? { ...r, x: r.x + pv.dx, y: r.y + pv.dy } : r
    })
    const box = frameOf(rs.map((r) => ({ box: { x: r.x, y: r.y, w: r.w, h: r.h }, rotation: deg(r.rotation) })))
    return box ? { box, handles: rs.some((r) => !r.locked) } : null
  }

  /** Each picked layer's outline as drawn now (turned corners), for the overlay. */
  outlines(): Pt[][] {
    const pv = this.tool.preview
    return this.shown().map((l) => {
      const r = this.scene.get(l.id)!
      const dx = pv?.ids.has(r.id) ? pv.dx : 0, dy = pv?.ids.has(r.id) ? pv.dy : 0
      return cornersOf({ box: { x: r.x + dx, y: r.y + dy, w: r.w, h: r.h }, rotation: deg(r.rotation) })
    })
  }

  marquee(): LayerBox | null {
    const m = this.tool.marquee
    return m ? { x: Math.min(m.x0, m.x1), y: Math.min(m.y0, m.y1), w: Math.abs(m.x1 - m.x0), h: Math.abs(m.y1 - m.y0) } : null
  }

  /** Is p on the knob (screen reach at this zoom)? */
  knobAt(p: Pt, zoom: number, by: PointerKind = 'mouse'): boolean {
    const f = this.frame()
    if (!f?.handles) return false
    const k = knobOf(f.box, zoom, this.bounds)
    const reach = (by === 'touch' ? TOUCH_HANDLE_PX / 2 : HANDLE_PX) / zoom
    return Math.abs(p.x - k.x) <= reach && Math.abs(p.y - k.y) <= reach
  }

  /** The corner handle at p (screen reach at this zoom), when the picked layers can be scaled. */
  handleAt(p: Pt, zoom: number, by: PointerKind = 'mouse'): Corner | null {
    const f = this.frame()
    if (!f?.handles) return null
    const reach = (by === 'touch' ? TOUCH_HANDLE_PX / 2 : HANDLE_PX) / zoom
    return handlesOf(f.box, zoom, this.bounds).find((h) => Math.abs(p.x - h.x) <= reach && Math.abs(p.y - h.y) <= reach)?.corner ?? null
  }

  /** The ids a scale or a turn moves: picked, on the stage, unlocked. */
  private movable(): string[] {
    return this.shown().filter((l) => !l.locked).map((l) => l.id)
  }

  press(p: Pt, opts: { shift?: boolean; zoom?: number; by?: PointerKind } = {}) {
    const zoom = opts.zoom ?? 1
    this.at = new Map(this.scene.all().map((r) => [r.id, r]))
    const f = this.frame()
    if (f?.handles && this.knobAt(p, zoom, opts.by)) {
      const ids = this.movable()
      this.own = { kind: 'turn', c: { x: f.box.x + f.box.w / 2, y: f.box.y + f.box.h / 2 }, from: p, ids, one: ids.length === 1 }
    } else {
      const corner = f?.handles && !opts.shift ? this.handleAt(p, zoom, opts.by) : null
      if (f && corner) {
        const { x, y, w, h } = f.box
        const anchor = { x: corner === 'nw' || corner === 'sw' ? x + w : x, y: corner === 'nw' || corner === 'ne' ? y + h : y }
        this.own = { kind: 'scale', frame: f.box, anchor, ids: this.movable() }
      } else {
        this.tool.press(p, { shift: !!opts.shift, zoom, by: opts.by })
      }
    }
    this.changed()
  }

  drag(p: Pt, opts: { shift?: boolean } = {}) {
    const o = this.own
    if (!o) {
      this.tool.drag(p)
      this.renderer.moving = this.tool.preview
      return
    }
    const from = this.at!
    const out: ElementRecord[] = []
    if (o.kind === 'scale') {
      const { kx, ky } = cornerScale(o.frame, o.anchor, p, !!opts.shift)
      for (const id of o.ids) {
        const r = from.get(id)
        if (!r) continue
        const box = scaledAbout({ box: { x: r.x, y: r.y, w: r.w, h: r.h }, rotation: deg(r.rotation) }, o.anchor, kx, ky)
        out.push({ ...r, ...box })
      }
    } else {
      let by = turnOf(o.c, o.from, p, false)
      // One layer snaps its own angle; several snap the turn (Shift).
      if (opts.shift && o.one) {
        const r = from.get(o.ids[0])
        if (r) by = normaliseAngle(normaliseAngle(deg(r.rotation) + by, true) - deg(r.rotation))
      } else if (opts.shift) by = normaliseAngle(by, true)
      for (const id of o.ids) {
        const r = from.get(id)
        if (!r) continue
        const t = turnedAbout({ box: { x: r.x, y: r.y, w: r.w, h: r.h }, rotation: deg(r.rotation) }, o.c, by)
        out.push({ ...r, ...t.box, rotation: rad(t.rotation) })
      }
    }
    if (out.length) this.scene.change((tx) => tx.put(out), { undoable: false })
    this.changed()
  }

  /** The gesture ends: what it changed, per layer (nothing for a click that only picked). */
  release(p: Pt, opts: { shift?: boolean } = {}): Moved[] {
    if (this.own) {
      this.drag(p, opts)
      this.own = null
    } else {
      this.tool.release(p)
      this.renderer.moving = null
    }
    const moved = this.movedSince(this.at)
    this.at = null
    this.changed()
    return moved
  }

  /** Arrow keys: 1 px, Shift 10 px (the caller says which), shown at once and reported when flushed. */
  nudge(dx: number, dy: number): boolean {
    if (!this.at) this.at = new Map(this.scene.all().map((r) => [r.id, r]))
    const ok = this.tool.nudge(dx, dy)
    this.renderer.moving = this.tool.preview
    return ok
  }

  /** A run of nudges written: what it moved. */
  flushNudge(): Moved[] {
    if (!this.tool.nudgePending) return []
    this.tool.flushNudge()
    this.renderer.moving = null
    const moved = this.movedSince(this.at)
    this.at = null
    this.changed()
    return moved
  }

  private movedSince(at: Map<string, ElementRecord> | null): Moved[] {
    if (!at) return []
    const out: Moved[] = []
    for (const r of this.scene.all()) {
      const was = at.get(r.id)
      if (!was || same(was, r)) continue
      out.push({ id: r.id, box: { x: r2(r.x), y: r2(r.y), w: r2(r.w), h: r2(r.h) }, rotation: normaliseAngle(deg(r.rotation)) })
    }
    return out
  }

  /** Draw the layers (the picture's pixels, live while they move) on a context `px` wide for a stack `w` wide. */
  draw(ctx: DrawContext, size: { w: number; h: number }, px: { w: number; h: number }) {
    this.renderer.moving = this.tool.preview
    this.renderer.draw(ctx, { scrollX: 0, scrollY: 0, zoom: px.w / size.w }, { width: px.w, height: px.h }, 1, 'transparent')
  }

  destroy() {
    this.renderer.destroy()
    this.scene.destroy()
  }
}

/** A layer's alpha from its decoded pixels, sampled at most ALPHA_SIDE a side (browser only: a 2D canvas). */
export function alphaFrom(src: CanvasImageSource & { width: number; height: number }): AlphaGrid | undefined {
  const k = Math.min(1, ALPHA_SIDE / Math.max(src.width, src.height))
  const w = Math.max(1, Math.round(src.width * k)), h = Math.max(1, Math.round(src.height * k))
  const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h })
  const ctx = c.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
  if (!ctx) return undefined
  ctx.drawImage(src, 0, 0, w, h)
  const data = ctx.getImageData(0, 0, w, h).data
  const a = new Uint8Array(w * h)
  for (let i = 0; i < a.length; i++) a[i] = data[i * 4 + 3]
  return { w, h, a }
}
