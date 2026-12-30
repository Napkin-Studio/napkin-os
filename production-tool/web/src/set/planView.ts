// The room's plan view and the fast outline of one item (features/set-node.clan): the kit the Kit shows, a kind's
// defaults, what one item covers on the ground (for a drag's ghost before the engine has built it), and the top-down
// plan drawn on a 2D canvas from what the engine built. No three: the 3D view (Orbit, Fly, Walk) is set-views'.

import type { Built, BuiltItem, Foot, ItemGroup, PlanIn, SetView, ViewMode, ViewState, ViewStats } from './engine'
import { PRODUCTION_KIT, UNITS } from '../../../set-engine/src/plan/schema'
import { fmt, itemName, type NewItem, type SetItem, type SetSite, type Vec2 } from './model'

// ── the kind table: plan/schema.ts, the single source (PLAN D5) ─────────────────────────────────────────────

/** One tile of the Kit. `key` is what a tile places: a kind, or an entry of the engine's production kit (a kind with
 *  the fields that make it that piece: a path made of trackway, a tent that is a shade sail). */
export interface KitTile { kind: string; catalog: string; label: string; key: string }
const KINDS_KIT: readonly { kind: string; catalog: string; label: string }[] = [
  { kind: 'stage', catalog: 'Stages & screens', label: 'Stage' },
  { kind: 'arch', catalog: 'Stages & screens', label: 'Arch' },
  { kind: 'led_wall', catalog: 'Stages & screens', label: 'LED wall' },
  { kind: 'stall', catalog: 'Stalls & shops', label: 'Stall' },
  { kind: 'shop', catalog: 'Stalls & shops', label: 'Shop' },
  { kind: 'tent', catalog: 'Stalls & shops', label: 'Tent' },
  { kind: 'toilet_block', catalog: 'Stalls & shops', label: 'Toilets' },
  { kind: 'stall_grid', catalog: 'Stalls & shops', label: 'Stall grid' },
  { kind: 'wheel', catalog: 'Rides', label: 'Ferris wheel' },
  { kind: 'path', catalog: 'Barriers & paths', label: 'Path' },
  { kind: 'fence', catalog: 'Barriers & paths', label: 'Fence' },
  { kind: 'crowd_zone', catalog: 'People', label: 'Crowd' },
  { kind: 'deck', catalog: 'Dressing', label: 'Deck' },
  { kind: 'prop', catalog: 'Dressing', label: 'Prop' },
  { kind: 'giant_can', catalog: 'Dressing', label: 'Giant can' },
]
/** The Kit: a tile a kind, then the production kit (plan/schema.ts PRODUCTION_KIT; features/set-production-kit.clan). */
export const KIT: readonly KitTile[] = [
  ...KINDS_KIT.map((k) => ({ ...k, key: k.kind })),
  ...PRODUCTION_KIT.map((e) => ({ kind: e.kind, catalog: e.catalog, label: e.label, key: e.id })),
]
/** What a Kit tile says under its name: the unit a run or a cover is counted in, when it has one. */
export function unitWords(item: object): string {
  const made = (item as { made_of?: unknown }).made_of
  const u = typeof made === 'string' ? UNITS[made] : undefined
  return u ? (u.by === 'area' ? `${u.w} × ${u.l} m each` : `${u.l} m each`) : ''
}

/** Default sizes (w, d, h) by kind, the prototype's kit defaults. */
const DEFAULT: Record<string, [number, number, number]> = {
  stage: [26, 15, 14], arch: [18, 2, 9], tent: [18, 10, 6], stall: [3, 3, 3], shop: [6, 5, 4], toilet_block: [10, 2.5, 2.6],
  led_wall: [8, 0.5, 5], deck: [6, 6, 1], prop: [2, 2, 2], giant_can: [4, 4, 8], wheel: [28, 6, 30],
  existing: [20, 12, 8], generator: [3, 1.2, 1.8], water_point: [1.2, 0.6, 1.2], bridge: [2, 10, 1.2], truss: [12, 0.5, 0.5], portal: [8, 1, 5],
}

/** A new item of a kind with its defaults, at a place (the Kit's tiles). */
export function defaultItem(key: string, at: Vec2): NewItem {
  // a tile of the production kit: its kind where it is placed, with the fields that make it that piece
  const entry = PRODUCTION_KIT.find((e) => e.id === key)
  if (entry) {
    const k = entry.kind, line = { points: [[at[0] - 20, at[1]], [at[0] + 20, at[1]]] }
    // (water: a pond 18 × 12 m, or a channel along a line when the entry gives it a width; features/set-kit-more.clan)
    const channel = k === 'water' && 'width' in entry.fields
    const place = k === 'path' || k === 'fence' || channel ? line : k === 'water' ? { zone: { at, w: 18, d: 12 } } : k === 'area' || k === 'keep_out' ? { zone: { at, w: 30, d: 20 } } : { at }
    return { kind: k, ...place, ...structuredClone(entry.fields) } as NewItem
  }
  const kind = key
  const [w, d, h] = DEFAULT[kind] ?? [4, 4, 3]
  if (kind === 'path') return { kind, points: [[at[0] - 20, at[1]], [at[0] + 20, at[1]]], width: 6 }
  if (kind === 'fence') return { kind, points: [[at[0] - 20, at[1]], [at[0] + 20, at[1]]] }
  if (kind === 'crowd_zone') return { kind, zone: { at, w: 30, d: 20 }, n: 600 }
  if (kind === 'stall_grid') return { kind, at, stall: [3, 3], cols: 6, rows: 2, pitch: 4, aisle: 4 }
  if (kind === 'wheel') return { kind, at, r: 14, gondolas: 12 }
  if (kind === 'arch') return { kind, at, span: w, h }
  if (kind === 'giant_can') return { kind, at, r: 2, h }
  return { kind, at, w, d, h }
}

export const GROUP_OF = (kind: string): ItemGroup =>
  kind === 'stall_grid' || kind.endsWith('_row') || kind === 'row' ? 'rows'
    : kind === 'path' || kind === 'fence' || kind === 'area' || kind === 'keep_out' || kind === 'water' ? 'paths'
      : kind === 'crowd_zone' || kind === 'queue' || kind === 'walk' || kind === 'seated' ? 'people'
        : kind === 'tree_scatter' || kind === 'table_rule' || kind === 'bunting' || kind === 'deck' || kind === 'prop' || kind === 'giant_can' ? 'dressing'
          : 'structures'

const FACE_YAW: Record<string, number> = { south: 0, north: Math.PI, east: Math.PI / 2, west: -Math.PI / 2 }
const n = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d)
const rad = (deg: number) => (deg * Math.PI) / 180

function yawOf(it: SetItem): number {
  if (typeof it.yaw === 'number') return rad(it.yaw)
  if (typeof it.face === 'string' && it.face in FACE_YAW) return FACE_YAW[it.face]!
  const toward = (it.face as { toward?: unknown } | undefined)?.toward
  if (Array.isArray(toward) && it.at) return Math.atan2(n(toward[0], 0) - it.at[0], n(toward[1], 0) - it.at[1])
  return 0
}

const rot = (x: number, z: number, yaw: number): Vec2 => { const c = Math.cos(yaw), s = Math.sin(yaw); return [x * c + z * s, -x * s + z * c] }
export function corners(f: Foot): Vec2[] {
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => { const [x, z] = rot(a! * f.hw, b! * f.hd, f.yaw); return [f.cx + x, f.cz + z] as Vec2 })
}
const bounds = (pts: readonly Vec2[]) => pts.reduce((b, [x, z]) => [Math.min(b[0], x), Math.min(b[1], z), Math.max(b[2], x), Math.max(b[3], z)], [Infinity, Infinity, -Infinity, -Infinity])
const lineLength = (pts: readonly Vec2[]) => pts.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - pts[i - 1]![0], p[1] - pts[i - 1]![1]) : 0), 0)
const polyArea = (poly: readonly Vec2[]) => Math.abs(poly.reduce((a, [x, z], i) => { const [x2, z2] = poly[(i + 1) % poly.length]!; return a + x * z2 - x2 * z }, 0)) / 2

function zonePoly(z: unknown): Vec2[] | undefined {
  const zone = z as { at?: Vec2; w?: number; d?: number; yaw?: number; poly?: Vec2[] } | undefined
  if (!zone) return undefined
  if (Array.isArray(zone.poly) && zone.poly.length >= 3) return zone.poly
  if (!zone.at) return undefined
  return corners({ cx: zone.at[0], cz: zone.at[1], hw: n(zone.w, 10) / 2, hd: n(zone.d, 10) / 2, yaw: rad(n(zone.yaw, 0)) })
}

/** An existing building's outline on the site: its corners from `at`, turned by its yaw; with no `at`, as given. */
export function outlineOnSite(it: SetItem): Vec2[] {
  const pts = (it.outline ?? []) as Vec2[]
  if (!it.at) return pts
  const yaw = rad(n(it.yaw, 0)), at = it.at
  return pts.map(([x, z]) => { const [ox, oz] = rot(x, z, yaw); return [at[0] + ox, at[1] + oz] as Vec2 })
}
/** The stored form of an outline drawn on the site (set-engine validate.ts outlineForm): `at` the middle of its bounds,
 *  each corner in metres from it, turned back by the yaw. */
export function outlineStored(pts: readonly Vec2[], yawDeg = 0): { at: Vec2; outline: Vec2[] } {
  const B = bounds(pts), at: Vec2 = [(B[0]! + B[2]!) / 2, (B[1]! + B[3]!) / 2], yaw = rad(yawDeg)
  const r6 = (v: number) => Math.round(v * 1e6) / 1e6 || 0
  return { at: [r6(at[0]), r6(at[1])], outline: pts.map(([x, z]) => { const [lx, lz] = rot(x - at[0], z - at[1], -yaw); return [r6(lx), r6(lz)] as Vec2 }) }
}

/** What one item builds to (footprints, line, zone, facts). */
export function buildItem(it: SetItem & { id: string }): BuiltItem {
  const group = GROUP_OF(it.kind)
  const base = { id: it.id, kind: it.kind, group, foots: [] as Foot[], h: 0, facts: '' }
  if (it.kind === 'path' || it.kind === 'fence') {
    const line = (it.points ?? []) as Vec2[]
    const width = it.kind === 'path' ? n(it.width, 6) : 0.4
    return { ...base, line, width, h: it.kind === 'fence' ? 2 : 0, facts: `${fmt(lineLength(line), 0)} m` }
  }
  if (it.kind === 'crowd_zone') {
    const poly = zonePoly(it.zone)
    const people = Math.max(0, Math.round(n(it.n, 0)))
    const area = poly ? polyArea(poly) : 0
    return { ...base, ...(poly ? { poly } : {}), people, area, density: area > 0 ? people / area : 0, h: 1.7, facts: people.toLocaleString('en') }
  }
  if (it.kind === 'area' || it.kind === 'keep_out' || (it.kind === 'water' && it.zone)) {
    const poly = zonePoly(it.zone), area = poly ? polyArea(poly) : 0
    return { ...base, ...(poly ? { poly } : {}), area, facts: `${fmt(area, 0)} m²` }
  }
  if (it.kind === 'water') {
    // a channel: its middle line (closed when it rings) and its width
    const pts = (it.points ?? []) as Vec2[], line = it.loop && pts.length > 2 ? [...pts, pts[0]!] : pts
    return { ...base, line, width: n(it.width, 6), facts: `${fmt(lineLength(line), 0)} m` }
  }
  if (it.kind === 'existing' && Array.isArray(it.outline) && it.outline.length >= 3) {
    // an outline: its corners on the site (stored in its own frame, from `at`, turned by yaw; or site corners with no `at`)
    const poly = outlineOnSite(it)
    return { ...base, poly, area: polyArea(poly), h: n(it.h, 8), facts: `${it.outline.length} corners` }
  }
  if (it.kind === 'stall_grid' && it.at) {
    const [sw, sd] = Array.isArray(it.stall) ? [n(it.stall[0], 3), n(it.stall[1], 3)] : [3, 3]
    const cols = Math.max(1, Math.round(n(it.cols, 4))), rows = Math.max(1, Math.round(n(it.rows, 2)))
    const pitch = n(it.pitch, sw + 1), aisle = n(it.aisle, 4), yaw = yawOf(it)
    const foots: Foot[] = []
    const totalD = rows * sd + (rows - 1) * aisle
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const lx = (c - (cols - 1) / 2) * pitch
        const lz = -totalD / 2 + sd / 2 + r * (sd + aisle)
        const [x, z] = rot(lx, lz, yaw)
        foots.push({ cx: it.at[0] + x, cz: it.at[1] + z, hw: sw / 2, hd: sd / 2, yaw })
      }
    }
    return { ...base, foots, h: 3, placed: foots.length, wanted: cols * rows, facts: `${cols * rows} stalls` }
  }
  if (!it.at) return base
  const [dw, dd, dh] = DEFAULT[it.kind] ?? [4, 4, 3]
  let w = n(it.w, dw), d = n(it.d, dd)
  if (it.kind === 'arch' || it.kind === 'truss' || it.kind === 'portal') w = n(it.span, dw)
  // (a bridge's ground is its span and a ramp at each end: 1 in 6 for vehicles, 1 in 8 for people)
  if (it.kind === 'bridge') { w = n(it.w, it.use === 'vehicle' ? 4 : 2); d = n(it.span, dd) + 2 * n(it.h, 1.2) * (it.use === 'vehicle' ? 6 : 8) }
  if (it.kind === 'wheel') { w = 2 * n(it.r, dw / 2); d = 6 }
  if (it.kind === 'giant_can') { w = 2 * n(it.r, 2); d = w }
  if (it.kind === 'toilet_block' && it.w === undefined) w = Math.max(2.4, n(it.n, 8) * 1.25)
  const h = it.kind === 'wheel' ? 2 * n(it.r, 14) + 2 : n(it.h, dh)
  const foot: Foot = { cx: it.at[0], cz: it.at[1], hw: w / 2, hd: d / 2, yaw: yawOf(it) }
  const facts = it.kind === 'wheel' ? `r ${fmt(n(it.r, 14))}` : it.kind === 'arch' || it.kind === 'truss' || it.kind === 'portal' ? `span ${fmt(w)}` : it.kind === 'bridge' ? `span ${fmt(n(it.span, dd))}` : `${fmt(w)}×${fmt(d)}`
  return { ...base, foots: [foot], h, facts }
}

// ── the plan view on a 2D canvas ────────────────────────────────────────────────────────────────────────────

const WATER = '#6f9fc0', WATER_EDGE = '#3f6f8f'
const GROUP_FILL: Record<ItemGroup, string> = { structures: '#8a7a66', rows: '#b39b7a', paths: '#c79a5b', people: '#9a8f86', dressing: '#7f8f6a' }

function cssVar(el: Element, name: string, fallback: string): string {
  const v = typeof getComputedStyle === 'function' ? getComputedStyle(el).getPropertyValue(name).trim() : ''
  return v || fallback
}

export class PlanView implements SetView {
  readonly modes: readonly ViewMode[]
  private cx = 0
  private cz = 0
  private scale = 2 // px per metre
  private w = 300
  private h = 200
  private last: { plan: PlanIn; built: Built; state: ViewState } | null = null
  private frames: number[] = []
  private calls = 0
  private readonly canvas: HTMLCanvasElement
  private v = 0
  private readonly subs = new Set<() => void>()
  /** modes: what the room may offer (Orbit too when the engine can draw in 3D on this page). */
  constructor(canvas: HTMLCanvasElement, modes: readonly ViewMode[] = ['plan']) { this.canvas = canvas; this.modes = modes }

  subscribe = (fn: () => void) => { this.subs.add(fn); return () => { this.subs.delete(fn) } }
  version = () => this.v
  private moved() { this.v++; for (const f of this.subs) f() }

  resize(w: number, h: number) {
    this.w = Math.max(1, w)
    this.h = Math.max(1, h)
    const dpr = typeof devicePixelRatio === 'number' ? Math.min(2, devicePixelRatio) : 1
    this.canvas.width = Math.round(this.w * dpr)
    this.canvas.height = Math.round(this.h * dpr)
    this.redraw()
    this.moved()
  }

  screen(x: number, z: number): { x: number; y: number } {
    return { x: this.w / 2 + (x - this.cx) * this.scale, y: this.h / 2 + (z - this.cz) * this.scale }
  }
  ground(px: number, py: number): Vec2 {
    return [this.cx + (px - this.w / 2) / this.scale, this.cz + (py - this.h / 2) / this.scale]
  }

  pick(px: number, py: number): string | null {
    if (!this.last) return null
    const [x, z] = this.ground(px, py)
    const { built, state } = this.last
    const items = [...built.items.values()].filter((b) => !state.hidden.has(b.id)).reverse()
    const at = items.filter((b) => b.foots.some((f) => { const [lx, lz] = rot(x - f.cx, z - f.cz, -f.yaw); return Math.abs(lx) <= f.hw && Math.abs(lz) <= f.hd }))
    if (at.length) return (at.find((b) => b.kind !== 'tent') ?? at[0]!).id   // (what stands inside a tent, before the tent)
    const tol = 6 / this.scale
    const line = items.find((b) => b.line && b.line.some((p, i) => i > 0 && segDist(b.line![i - 1]!, p, [x, z]) <= (b.width ?? 0) / 2 + tol))
    if (line) return line.id
    const zone = items.find((b) => b.poly && inPoly(b.poly, x, z))
    return zone?.id ?? null
  }

  frame(ids: readonly string[] | null, site: SetSite, built: Built) {
    let pts: Vec2[] = []
    if (ids?.length) {
      for (const id of ids) {
        const b = built.items.get(id)
        if (!b) continue
        pts.push(...b.foots.flatMap(corners), ...(b.line ?? []), ...(b.poly ?? []))
      }
    }
    if (!pts.length) pts = [[-site.w / 2, -site.d / 2], [site.w / 2, site.d / 2]]
    const B = bounds(pts)
    const bw = Math.max(8, B[2]! - B[0]!), bd = Math.max(8, B[3]! - B[1]!)
    this.cx = (B[0]! + B[2]!) / 2
    this.cz = (B[1]! + B[3]!) / 2
    this.scale = Math.max(0.05, Math.min(200, Math.min((this.w * 0.86) / bw, (this.h * 0.86) / bd)))
    this.redraw()
    this.moved()
  }

  orbit() { /* the plan view does not orbit */ }
  pan(dx: number, dy: number) { this.cx -= dx / this.scale; this.cz -= dy / this.scale; this.redraw(); this.moved() }
  /** The same speed on the screen at every zoom. */
  walk(right: number, forward: number) { this.pan(-right * 450, forward * 450) }
  zoom(f: number, px: number, py: number) {
    const [gx, gz] = this.ground(px, py)
    this.scale = Math.max(0.05, Math.min(200, this.scale * f))
    this.cx = gx - (px - this.w / 2) / this.scale
    this.cz = gz - (py - this.h / 2) / this.scale
    this.redraw()
    this.moved()
  }

  stats(): ViewStats {
    const now = typeof performance !== 'undefined' ? performance.now() : 0
    this.frames = this.frames.filter((t) => now - t < 1000)
    return { fps: Math.min(60, this.frames.length || 60), calls: this.calls, tris: 0, mb: 0 }
  }

  async snapshot(w: number, h: number): Promise<Blob | null> {
    if (!this.last || typeof document === 'undefined') return null
    const c = document.createElement('canvas')
    const v = new PlanView(c)
    v.resize(w, h)
    v.frame(null, this.last.plan.site, this.last.built)
    // (never the drawing under the plan: it is the room's, not the set's picture)
    v.draw(this.last.plan, this.last.built, { ...this.last.state, selected: [], hover: null, ghost: null, issue: null, underlay: null })
    return new Promise((res) => (c.toBlob ? c.toBlob((b) => res(b), 'image/png') : res(null)))
  }

  dispose() { this.last = null; this.subs.clear() }

  draw(plan: PlanIn, built: Built, state: ViewState) {
    this.last = { plan, built, state }
    this.redraw()
  }

  private redraw() {
    const ctx = typeof this.canvas.getContext === 'function' ? this.canvas.getContext('2d') : null
    if (!ctx || !this.last) return
    const { plan, built, state } = this.last
    if (typeof performance !== 'undefined') this.frames.push(performance.now())
    let calls = 0
    const el = this.canvas
    const ink = cssVar(el, '--ink', '#141413'), act = cssVar(el, '--ag-act', '#3b5bfd'), alert = cssVar(el, '--alert', '#c8362b')
    const warn = cssVar(el, '--warn', '#b7791f'), muted = cssVar(el, '--muted', '#6b6a66'), ok = cssVar(el, '--ok', '#2f855a')
    // Dark takes the app's own navy (the owner's cleaner room, 2026-12-20: the olive and brown clashed with it): the
    // ground around the site is the desk, the site a step lighter, like a card on it.
    const ground = state.dark ? cssVar(el, '--card', '#2a2b3e') : '#e9dcc4', grass = state.dark ? cssVar(el, '--desk', '#1c1d2e') : '#dfe2cf'
    const dpr = this.canvas.width / this.w
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, this.w, this.h)
    ctx.fillStyle = grass
    ctx.fillRect(0, 0, this.w, this.h)
    // the site and its grid (10 m; 1 m when close)
    const a = this.screen(-plan.site.w / 2, -plan.site.d / 2), b = this.screen(plan.site.w / 2, plan.site.d / 2)
    ctx.fillStyle = ground
    ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y)
    // the drawing under the plan: over the ground, under the grid and every item, turned as an item turns
    const under = state.underlay
    if (under) {
      const { u, image } = under, c = this.screen(u.at[0], u.at[1]), k = u.m_per_px * this.scale
      ctx.save()
      ctx.translate(c.x, c.y)
      ctx.rotate((-(u.yaw ?? 0) * Math.PI) / 180)
      ctx.globalAlpha = Math.min(1, Math.max(0, u.opacity ?? 1))
      try { ctx.drawImage(image, (-u.px[0] / 2) * k, (-u.px[1] / 2) * k, u.px[0] * k, u.px[1] * k) } catch { /* a picture that did not decode: the plan without it */ }
      ctx.restore()
      calls++
    }
    const stepM = this.scale > 12 ? 1 : this.scale > 1.2 ? 10 : 50
    ctx.strokeStyle = state.dark ? 'rgba(255,255,255,0.07)' : 'rgba(20,20,19,0.07)'
    ctx.lineWidth = 1
    ctx.beginPath()
    for (let x = Math.ceil(-plan.site.w / 2 / stepM) * stepM; x <= plan.site.w / 2; x += stepM) { const p = this.screen(x, 0); ctx.moveTo(p.x, a.y); ctx.lineTo(p.x, b.y) }
    for (let z = Math.ceil(-plan.site.d / 2 / stepM) * stepM; z <= plan.site.d / 2; z += stepM) { const p = this.screen(0, z); ctx.moveTo(a.x, p.y); ctx.lineTo(b.x, p.y) }
    ctx.stroke()
    calls += 2
    ctx.strokeStyle = muted
    ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y)
    // what is drawn: the built items, with the ghost (a drag in progress) in place of the dragged ones
    const ghost = state.ghost
    const shown = [...built.items.values()].filter((x) => !state.hidden.has(x.id)).map((x) => {
      const g = ghost?.get(x.id)
      if (!g) return x
      const it = plan.items.find((i) => i.id === x.id)
      return it ? buildItem({ ...it, ...g } as SetItem & { id: string }) : x
    })
    const selected = new Set(state.selected)
    const issueIds = new Set(state.issue ? [state.issue.id, ...(state.issue.ids ?? [])] : [])
    const order: ItemGroup[] = ['people', 'paths', 'rows', 'dressing', 'structures']
    for (const g of order) {
      for (const x of shown.filter((s) => s.group === g)) {
        const on = selected.has(x.id), hover = state.hover === x.id, marked = issueIds.has(x.id)
        const edge = marked ? (state.issue?.level === 'error' ? alert : warn) : on || hover ? act : null
        if (x.poly) {
          ctx.beginPath()
          x.poly.forEach(([px, pz], i) => { const p = this.screen(px, pz); if (i) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y) })
          ctx.closePath()
          // a crowd is grey; a labelled area takes its own colour (else a ground green) and its name; a keep-out is red;
          // water is blue; an existing building on its outline is stone
          const named = x.kind === 'area' || x.kind === 'keep_out' || x.kind === 'water' || x.kind === 'existing'
          const it = named ? plan.items.find((i) => i.id === x.id) : undefined
          const tint = typeof it?.color === 'number' ? `#${(it.color & 0xffffff).toString(16).padStart(6, '0')}` : typeof it?.color === 'string' ? it.color : '#5f7f45'
          ctx.fillStyle = x.kind === 'keep_out' ? alert : x.kind === 'area' ? tint : x.kind === 'water' ? WATER : x.kind === 'existing' ? (state.dark ? '#8d8b86' : '#6f6d68') : state.dark ? 'rgba(200,190,180,0.22)' : 'rgba(120,108,96,0.22)'
          if (x.kind === 'keep_out' || x.kind === 'area' || x.kind === 'water') ctx.globalAlpha = x.kind === 'keep_out' ? 0.14 : x.kind === 'water' ? 0.7 : 0.25
          ctx.fill()
          ctx.globalAlpha = 1
          ctx.strokeStyle = edge ?? (x.kind === 'keep_out' ? alert : x.kind === 'water' ? WATER_EDGE : x.kind === 'existing' ? (state.dark ? 'rgba(0,0,0,0.5)' : 'rgba(20,20,19,0.35)') : muted)
          ctx.lineWidth = edge ? 2 : 1
          ctx.setLineDash(edge || x.kind === 'area' || x.kind === 'water' || x.kind === 'existing' ? [] : x.kind === 'keep_out' ? [8, 4] : [4, 3])
          ctx.stroke()
          ctx.setLineDash([])
          if (it && x.kind !== 'existing') {
            const B = bounds(x.poly), a0 = this.screen(B[0]!, B[1]!), b0 = this.screen(B[2]!, B[3]!)
            if (b0.x - a0.x > 56 && b0.y - a0.y > 16) {
              ctx.fillStyle = x.kind === 'keep_out' ? alert : ink
              ctx.font = '500 11px system-ui, sans-serif'
              ctx.textAlign = 'center'
              ctx.fillText(x.kind === 'keep_out' && !it.label && !it.name ? 'Keep out' : itemName(x.id, it), (a0.x + b0.x) / 2, (a0.y + b0.y) / 2 + 4)
              ctx.textAlign = 'left'
            }
          }
          calls++
        }
        if (x.line && x.line.length > 1) {
          ctx.beginPath()
          x.line.forEach(([px, pz], i) => { const p = this.screen(px, pz); if (i) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y) })
          // (a ring channel is closed: no seam where it starts)
          const L0 = x.line[0]!, L1 = x.line.at(-1)!
          if (x.kind === 'water' && x.line.length > 3 && L0[0] === L1[0] && L0[1] === L1[1]) ctx.closePath()
          ctx.lineCap = 'round'
          ctx.lineJoin = 'round'
          if (x.kind === 'path' || x.kind === 'water') {
            ctx.strokeStyle = x.kind === 'water' ? WATER : GROUP_FILL.paths
            ctx.lineWidth = Math.max(2, (x.width ?? 6) * this.scale)
            ctx.lineCap = x.kind === 'water' ? 'butt' : 'round'
            ctx.stroke()
          }
          if (x.kind === 'fence' || edge) {
            ctx.strokeStyle = edge ?? alert
            ctx.lineWidth = edge && x.kind === 'path' ? 2 : 2
            if (edge && (x.kind === 'path' || x.kind === 'water')) ctx.setLineDash([6, 4])
            ctx.stroke()
            ctx.setLineDash([])
          }
          calls++
        }
        // (an outlined building is drawn as its outline above, not as the strips the checks read)
        for (const f of x.kind === 'existing' && x.poly ? [] : x.foots) {
          const cs = corners(f).map(([px, pz]) => this.screen(px, pz))
          ctx.beginPath()
          cs.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
          ctx.closePath()
          ctx.fillStyle = x.kind === 'existing' ? (state.dark ? '#8d8b86' : '#6f6d68') : GROUP_FILL[x.group]   // (what is already there is drawn in stone, not in the build's colours)
          // (a tent is drawn roof off: what stands inside it shows through; issue #558)
          ctx.globalAlpha = x.kind === 'tent' ? 0.35 : ghost?.has(x.id) ? 0.75 : 1
          ctx.fill()
          ctx.globalAlpha = 1
          ctx.strokeStyle = edge ?? (state.dark ? 'rgba(0,0,0,0.5)' : 'rgba(20,20,19,0.35)')
          ctx.lineWidth = edge ? 2 : 1
          ctx.stroke()
          calls++
        }
        // where a dragged item was: its old place outlined, muted
        if (ghost?.has(x.id)) {
          const was = built.items.get(x.id)
          for (const f of was?.foots ?? []) {
            const cs = corners(f).map(([px, pz]) => this.screen(px, pz))
            ctx.beginPath()
            cs.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
            ctx.closePath()
            ctx.setLineDash([3, 3])
            ctx.strokeStyle = muted
            ctx.lineWidth = 1
            ctx.stroke()
            ctx.setLineDash([])
          }
        }
      }
    }
    // north arrow
    ctx.fillStyle = ink
    ctx.font = '600 11px system-ui, sans-serif'
    ctx.fillText('N ↑', this.w - 34, this.h - 14)
    void ok
    this.calls = calls
  }
}

export function segDist(a: Vec2, b: Vec2, p: Vec2): number {
  const dx = b[0] - a[0], dz = b[1] - a[1]
  const L = dx * dx + dz * dz
  const t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / L)) : 0
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dz))
}
export function inPoly(poly: readonly Vec2[], x: number, z: number): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i]!, [xj, zj] = poly[j]!
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}
