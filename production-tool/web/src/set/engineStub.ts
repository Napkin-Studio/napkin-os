// The stand-in engine (features/set-node.clan): the SetEngine API without three, so the room, the card and their tests
// run before production-tool/set-engine lands. It works out footprints, a few checks (out_of_site, overlap with its
// fix_patch, fire_lane on a grid's aisle, crowd_density) and draws the plan view on a 2D canvas. Its numbers follow
// the prototype (plan.js) closely enough for the interface; the engine package replaces all of it.

import type { Built, BuiltItem, Foot, ItemGroup, PlanIn, SetEngine, SetIssue, SetView, ViewMode, ViewState, ViewStats } from './engine'
import { SCHEMAS } from '../../../set-engine/src/plan/schema'
import { fmt, itemName, pinParts, type Proposal, type SetItem, type SetSite, type Vec2 } from './model'

// ── the kind table: plan/schema.ts, the single source (PLAN D5) ─────────────────────────────────────────────

const KIT: readonly { kind: string; catalog: string; label: string }[] = [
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

/** Default sizes (w, d, h) by kind, the prototype's kit defaults. */
const DEFAULT: Record<string, [number, number, number]> = {
  stage: [26, 15, 14], arch: [18, 2, 9], tent: [18, 10, 6], stall: [3, 3, 3], shop: [6, 5, 4], toilet_block: [10, 2.5, 2.6],
  led_wall: [8, 0.5, 5], deck: [6, 6, 1], prop: [2, 2, 2], giant_can: [4, 4, 8], wheel: [28, 6, 30],
}

const GROUP_OF = (kind: string): ItemGroup =>
  kind === 'stall_grid' || kind.endsWith('_row') || kind === 'row' ? 'rows'
    : kind === 'path' || kind === 'fence' ? 'paths'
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
  if (it.kind === 'arch') w = n(it.span, dw)
  if (it.kind === 'wheel') { w = 2 * n(it.r, dw / 2); d = 6 }
  if (it.kind === 'giant_can') { w = 2 * n(it.r, 2); d = w }
  if (it.kind === 'toilet_block' && it.w === undefined) w = Math.max(2.4, n(it.n, 8) * 1.25)
  const h = it.kind === 'wheel' ? 2 * n(it.r, 14) + 2 : n(it.h, dh)
  const foot: Foot = { cx: it.at[0], cz: it.at[1], hw: w / 2, hd: d / 2, yaw: yawOf(it) }
  const facts = it.kind === 'wheel' ? `r ${fmt(n(it.r, 14))}` : it.kind === 'arch' ? `span ${fmt(w)}` : `${fmt(w)}×${fmt(d)}`
  return { ...base, foots: [foot], h, facts }
}

// ── checks ─────────────────────────────────────────────────────────────────────────────────────────────────

const Q = (id: string) => `"${id}"`

/** How far two footprints overlap, and the axis that separates them best (axis-aligned bounds: enough for the stub). */
function overlapOf(a: Foot, b: Foot): { depth: number; dx: number; dz: number } | null {
  const A = bounds(corners(a)), B = bounds(corners(b))
  const ox = Math.min(A[2]!, B[2]!) - Math.max(A[0]!, B[0]!)
  const oz = Math.min(A[3]!, B[3]!) - Math.max(A[1]!, B[1]!)
  if (ox <= 0.01 || oz <= 0.01) return null
  return ox < oz ? { depth: ox, dx: b.cx >= a.cx ? 1 : -1, dz: 0 } : { depth: oz, dx: 0, dz: b.cz >= a.cz ? 1 : -1 }
}

const r1 = (v: number) => Math.round(v * 10) / 10
const dirWord = (dx: number, dz: number) => (dx > 0 ? 'east' : dx < 0 ? 'west' : dz > 0 ? 'south' : 'north')

function checks(plan: PlanIn, built: Map<string, BuiltItem>): SetIssue[] {
  const out: SetIssue[] = []
  const { w, d } = plan.site
  const inSite = ([x, z]: Vec2, m = 0.05) => Math.abs(x) <= w / 2 + m && Math.abs(z) <= d / 2 + m
  const byId = new Map(plan.items.map((it) => [it.id, it]))
  for (const b of built.values()) {
    if (b.foots.length && b.foots.some((f) => !corners(f).every((p) => inSite(p)))) {
      const it = byId.get(b.id)!
      const fix: Proposal | undefined = it.at && !pinParts(it.pinned).has('at') ? (() => {
        const B = bounds(b.foots.flatMap(corners))
        const mx = Math.max(0, B[2]! - (w / 2 - 0.5)) - Math.max(0, (-w / 2 + 0.5) - B[0]!)
        const mz = Math.max(0, B[3]! - (d / 2 - 0.5)) - Math.max(0, (-d / 2 + 0.5) - B[1]!)
        return { set: { [b.id]: { at: [r1(it.at![0] - mx), r1(it.at![1] - mz)] } } }
      })() : undefined
      out.push({ check: 'out_of_site', id: b.id, level: 'warn', msg: `${Q(b.id)} is outside the ${fmt(w)} × ${fmt(d)} m site`, fix: 'Move it in', ...(fix ? { fix_patch: fix, fix_words: `Bring ${Q(b.id)} inside` } : {}) })
    }
    if (b.line && b.line.some((p) => !inSite(p))) out.push({ check: 'out_of_site', id: b.id, level: 'warn', msg: `${b.kind === 'path' ? 'Path' : 'Fence'} ${Q(b.id)} leaves the site`, fix: 'Bring its points inside' })
    if (b.kind === 'crowd_zone' && b.density !== undefined && b.density > n(byId.get(b.id)?.density_max, 4)) {
      out.push({ check: 'crowd_density', id: b.id, level: 'warn', msg: `${Q(b.id)} puts ${(b.people ?? 0).toLocaleString('en')} people on ${fmt(b.area ?? 0, 0)} m²: ${b.density.toFixed(1)} /m²`, fix: 'Give the crowd more room, or fewer people' })
    }
    if (b.kind === 'stall_grid') {
      const it = byId.get(b.id)!
      const aisle = n(it.aisle, 4)
      if (aisle < 4 && n(it.rows, 2) > 1) {
        out.push({
          check: 'fire_lane', id: b.id, level: 'warn', field: 'aisle',
          msg: `The aisle of ${Q(b.id)} is ${aisle.toFixed(2)} m wide; an emergency lane needs 4 m`, fix: 'Space the rows out (a wider aisle)',
          ...(pinParts(it.pinned).has('size') ? {} : { fix_patch: { set: { [b.id]: { aisle: 4 } } }, fix_words: `Aisle ${fmt(aisle)} → 4 m` }),
        })
      }
    }
  }
  // overlaps between structures (not paths, zones or a grid's own pieces)
  const solids = [...built.values()].filter((b) => b.foots.length && (b.group === 'structures' || b.group === 'rows' || b.group === 'dressing'))
  for (let i = 0; i < solids.length; i++) {
    for (let j = i + 1; j < solids.length; j++) {
      const a = solids[i]!, c = solids[j]!
      let hit: { depth: number; dx: number; dz: number } | null = null
      for (const fa of a.foots) { for (const fc of c.foots) { const o = overlapOf(fa, fc); if (o && (!hit || o.depth > hit.depth)) hit = o } }
      if (!hit) continue
      const ia = byId.get(a.id)!, ic = byId.get(c.id)!
      if (ia.overlap_ok || ic.overlap_ok) continue
      // the mover: the unpinned one, the later one when both are free (plan.js mover)
      const mover = !pinParts(ic.pinned).has('at') ? ic : !pinParts(ia.pinned).has('at') ? ia : null
      const step = r1(hit.depth + 0.1)
      const sign = mover === ic ? 1 : -1
      const fix: Proposal | undefined = mover?.at ? { set: { [mover.id]: { at: [r1(mover.at[0] + sign * hit.dx * step), r1(mover.at[1] + sign * hit.dz * step)] } } } : undefined
      out.push({
        check: 'overlap', id: a.id, ids: [a.id, c.id], level: 'warn', msg: `${Q(a.id)} and ${Q(c.id)} overlap by ${hit.depth.toFixed(2)} m`,
        fix: mover ? `Move ${Q(mover.id)} ${Math.ceil((hit.depth + 0.3) * 10) / 10} m` : 'Both are pinned: unpin one to move it',
        ...(fix ? { fix_patch: fix, fix_words: `Move ${Q(mover!.id)} ${fmt(step)} m ${dirWord(sign * hit.dx, sign * hit.dz)}` } : {}),
      })
    }
  }
  return out
}

// ── the plan view on a 2D canvas ────────────────────────────────────────────────────────────────────────────

const GROUP_FILL: Record<ItemGroup, string> = { structures: '#8a7a66', rows: '#b39b7a', paths: '#c79a5b', people: '#9a8f86', dressing: '#7f8f6a' }

function cssVar(el: Element, name: string, fallback: string): string {
  const v = typeof getComputedStyle === 'function' ? getComputedStyle(el).getPropertyValue(name).trim() : ''
  return v || fallback
}

class PlanView implements SetView {
  readonly modes: readonly ViewMode[] = ['plan']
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
  constructor(canvas: HTMLCanvasElement) { this.canvas = canvas }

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
    const solid = items.find((b) => b.foots.some((f) => { const [lx, lz] = rot(x - f.cx, z - f.cz, -f.yaw); return Math.abs(lx) <= f.hw && Math.abs(lz) <= f.hd }))
    if (solid) return solid.id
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
    v.draw(this.last.plan, this.last.built, { ...this.last.state, selected: [], hover: null, ghost: null, issue: null })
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
    const ground = state.dark ? '#2b2a26' : '#e9dcc4', grass = state.dark ? '#24261f' : '#dfe2cf'
    const dpr = this.canvas.width / this.w
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, this.w, this.h)
    ctx.fillStyle = grass
    ctx.fillRect(0, 0, this.w, this.h)
    // the site and its grid (10 m; 1 m when close)
    const a = this.screen(-plan.site.w / 2, -plan.site.d / 2), b = this.screen(plan.site.w / 2, plan.site.d / 2)
    ctx.fillStyle = ground
    ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y)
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
          ctx.fillStyle = state.dark ? 'rgba(200,190,180,0.22)' : 'rgba(120,108,96,0.22)'
          ctx.fill()
          ctx.strokeStyle = edge ?? muted
          ctx.lineWidth = edge ? 2 : 1
          ctx.setLineDash(edge ? [] : [4, 3])
          ctx.stroke()
          ctx.setLineDash([])
          calls++
        }
        if (x.line && x.line.length > 1) {
          ctx.beginPath()
          x.line.forEach(([px, pz], i) => { const p = this.screen(px, pz); if (i) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y) })
          ctx.lineCap = 'round'
          ctx.lineJoin = 'round'
          if (x.kind === 'path') {
            ctx.strokeStyle = GROUP_FILL.paths
            ctx.lineWidth = Math.max(2, (x.width ?? 6) * this.scale)
            ctx.stroke()
          }
          if (x.kind === 'fence' || edge) {
            ctx.strokeStyle = edge ?? alert
            ctx.lineWidth = edge && x.kind === 'path' ? 2 : 2
            if (edge && x.kind === 'path') ctx.setLineDash([6, 4])
            ctx.stroke()
            ctx.setLineDash([])
          }
          calls++
        }
        for (const f of x.foots) {
          const cs = corners(f).map(([px, pz]) => this.screen(px, pz))
          ctx.beginPath()
          cs.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
          ctx.closePath()
          ctx.fillStyle = GROUP_FILL[x.group]
          ctx.globalAlpha = ghost?.has(x.id) ? 0.75 : 1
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

function segDist(a: Vec2, b: Vec2, p: Vec2): number {
  const dx = b[0] - a[0], dz = b[1] - a[1]
  const L = dx * dx + dz * dz
  const t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / L)) : 0
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dz))
}
function inPoly(poly: readonly Vec2[], x: number, z: number): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i]!, [xj, zj] = poly[j]!
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}

// ── the engine ─────────────────────────────────────────────────────────────────────────────────────────────

export const stubEngine: SetEngine = {
  name: 'stub',
  kinds: () => KIT,
  schemaOf: (kind) => SCHEMAS[kind] ?? null,
  defaults(kind, at) {
    const [w, d, h] = DEFAULT[kind] ?? [4, 4, 3]
    if (kind === 'path') return { kind, points: [[at[0] - 20, at[1]], [at[0] + 20, at[1]]], width: 6 }
    if (kind === 'fence') return { kind, points: [[at[0] - 20, at[1]], [at[0] + 20, at[1]]] }
    if (kind === 'crowd_zone') return { kind, zone: { at, w: 30, d: 20 }, n: 600 }
    if (kind === 'stall_grid') return { kind, at, stall: [3, 3], cols: 6, rows: 2, pitch: 4, aisle: 4 }
    if (kind === 'wheel') return { kind, at, r: 14, gondolas: 12 }
    if (kind === 'arch') return { kind, at, span: w, h }
    if (kind === 'giant_can') return { kind, at, r: 2, h }
    return { kind, at, w, d, h }
  },
  outline: (item) => buildItem(item),
  async compile(plan) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0
    const items = new Map<string, BuiltItem>()
    for (const it of plan.items) items.set(it.id, buildItem(it))
    const issues = checks(plan, items)
    const people = [...items.values()].reduce((s, b) => s + (b.people ?? 0), 0)
    return { items, issues, people, ms: (typeof performance !== 'undefined' ? performance.now() : 0) - t0 }
  },
  async accept(plan, patch) {
    const byId = new Map(plan.items.map((it) => [it.id, it]))
    const refused: { id: string; why: string }[] = []
    const set: Record<string, Record<string, unknown>> = {}
    for (const [id, fields] of Object.entries(patch.set ?? {})) {
      const it = byId.get(id)
      if (!it) { refused.push({ id, why: `${Q(id)} is not in the set` }); continue }
      const pins = pinParts(it.pinned)
      const keep: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(fields)) {
        if (k === 'pinned' || k === 'id' || k === 'kind' || k === 'rank') { refused.push({ id, why: `${k} is not Claude's to change` }); continue }
        const part = k === 'at' ? 'at' : k === 'yaw' || k === 'face' ? 'yaw' : ['w', 'd', 'h', 'r', 'span', 'size', 'stall', 'cols', 'rows', 'pitch', 'aisle'].includes(k) ? 'size' : null
        if (part && pins.has(part)) { refused.push({ id, why: `${Q(itemName(id, it))} is pinned` }); continue }
        keep[k] = v
      }
      if (Object.keys(keep).length) set[id] = keep
    }
    const remove = (patch.remove ?? []).filter((id) => {
      const it = byId.get(id)
      if (it && pinParts(it.pinned).size) { refused.push({ id, why: `${Q(itemName(id, it))} is pinned` }); return false }
      return !!it
    })
    const add = (patch.add ?? []).filter((a) => !byId.has(a.id))
    return { accepted: { ...(Object.keys(set).length ? { set } : {}), ...(add.length ? { add } : {}), ...(remove.length ? { remove } : {}) }, refused }
  },
  view: (canvas) => new PlanView(canvas),
}
