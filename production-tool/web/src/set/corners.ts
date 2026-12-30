// Draw corners, water kinds and the moat ring (features/set-kit-more.clan): the pure logic behind the Draw tool (K),
// the corner knobs and the water inspector. Clicking corners on the plan gives a building's outline, an area, a
// keep-out or water; the room writes what finish() returns as one step. No three, no React.

import type { Built, BuiltItem } from './engine'
import { outlineOnSite, outlineStored } from './planView'
import type { NewItem, SetItem, Vec2 } from './model'

export type DrawKind = 'outline' | 'area' | 'keep_out' | 'water'
/** The Draw menu ("Click the corners of…"): what each row draws, and the kind of thing it is for. */
export const DRAW_KINDS: readonly { kind: DrawKind; label: string; hint: string; name: string }[] = [
  { kind: 'outline', label: 'A building outline', hint: 'existing building', name: 'Building outline' },
  { kind: 'area', label: 'An area', hint: 'car park, apron', name: 'Area' },
  { kind: 'keep_out', label: 'A keep-out', hint: 'protected ground', name: 'Keep-out' },
  { kind: 'water', label: 'Water', hint: 'pond or lake', name: 'Water' },
]

export interface Drawing { kind: DrawKind; pts: Vec2[]; target: string | null }

/** A snapped ground point (0.5 m; free with Ctrl/Cmd). */
export const snapPt = (g: Vec2, free = false): Vec2 => (free ? [Math.round(g[0] * 100) / 100, Math.round(g[1] * 100) / 100] : [Math.round(g[0] * 2) / 2, Math.round(g[1] * 2) / 2])

/** The corners without repeats (a double-click gives the same corner twice). */
export function distinct(pts: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = []
  for (const p of pts) if (!out.length || Math.hypot(p[0] - out.at(-1)![0], p[1] - out.at(-1)![1]) > 0.25) out.push(p)
  while (out.length > 1 && Math.hypot(out[0]![0] - out.at(-1)![0], out[0]![1] - out.at(-1)![1]) <= 0.25) out.pop()
  return out
}

const cross = (a: Vec2, b: Vec2, c: Vec2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
function segsCross(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const d1 = cross(c, d, a), d2 = cross(c, d, b), d3 = cross(a, b, c), d4 = cross(a, b, d)
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
}
/** Whether no two edges of the polygon cross. */
export function simple(P: readonly Vec2[]): boolean {
  const n = P.length
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
    if (i === 0 && j === n - 1) continue
    if (segsCross(P[i]!, P[(i + 1) % n]!, P[j]!, P[(j + 1) % n]!)) return false
  }
  return true
}
export const area = (P: readonly Vec2[]) => Math.abs(P.reduce((a, [x, z], i) => { const [x2, z2] = P[(i + 1) % P.length]!; return a + x * z2 - x2 * z }, 0)) / 2

/** A click while drawing: a new corner, or (on the first corner, with three or more) the shape closed. `near` says
 *  whether the click is on the first corner (the room measures it on the screen). */
export function click(d: Drawing, g: Vec2, near: boolean): { d: Drawing; close: boolean } {
  if (near && distinct(d.pts).length >= 3) return { d, close: true }
  return { d: { ...d, pts: [...d.pts, g] }, close: false }
}

/** Water bigger than this is a lake; smaller, a pond (m², a name only). */
export const LAKE_M2 = 1000

export type Finish = { error: string } | { add: NewItem; words: string } | { set: { id: string; fields: Record<string, unknown> }; words: string }

/** What the drawn corners make: an outline on the chosen existing building (or a new one), else a new item. */
export function finish(d: Drawing, items: Record<string, SetItem>): Finish {
  const P = distinct(d.pts)
  if (P.length < 3) return { error: 'An outline needs three corners or more.' }
  if (!simple(P)) return { error: 'Its edges cross: click the corners in order round the shape.' }
  if (area(P) < 0.01) return { error: 'Its corners are in a line: it has no area.' }
  if (d.kind === 'outline') {
    const t = d.target ? items[d.target] : undefined
    if (t?.kind === 'existing') {
      const s = outlineStored(P, typeof t.yaw === 'number' ? t.yaw : 0)
      return { set: { id: d.target!, fields: { at: s.at, outline: s.outline } }, words: `draw the outline of "${t.label ?? t.name ?? d.target}"` }
    }
    const s = outlineStored(P)
    return { add: { kind: 'existing', at: s.at, outline: s.outline, h: 8 }, words: 'draw an existing building' }
  }
  const zone = { poly: P }
  if (d.kind === 'water') {
    const lake = area(P) > LAKE_M2
    return { add: { kind: 'water', zone, label: lake ? 'Lake' : 'Pond' }, words: `draw ${lake ? 'a lake' : 'a pond'}` }
  }
  return { add: { kind: d.kind, zone }, words: `draw ${d.kind === 'area' ? 'an area' : 'a keep-out'}` }
}

/** The corners a selected item's knobs drag (Plan): an outline's on the site, or a drawn zone's. */
export function cornersOf(it: SetItem | undefined): Vec2[] | null {
  if (!it) return null
  if (it.kind === 'existing' && Array.isArray(it.outline) && it.outline.length >= 3) return outlineOnSite(it)
  const poly = (it.zone as { poly?: Vec2[] } | undefined)?.poly
  return Array.isArray(poly) && poly.length >= 3 ? poly : null
}
/** The write for one corner moved: the item's outline (back in its own frame) or its zone's polygon. */
export function moveCorner(it: SetItem, k: number, g: Vec2): Partial<SetItem> | null {
  const P = cornersOf(it)
  if (!P || k < 0 || k >= P.length) return null
  const next = P.map((p, i) => (i === k ? g : p))
  if (it.kind === 'existing') {
    if (!it.at) return { outline: next }
    // the building stays where it is: only the corner moves (in its own frame, from its `at`)
    const yaw = ((typeof it.yaw === 'number' ? it.yaw : 0) * Math.PI) / 180, c = Math.cos(yaw), s = Math.sin(yaw)
    return { outline: next.map(([x, z]) => { const dx = x - it.at![0], dz = z - it.at![1]; return [r6(dx * c - dz * s), r6(dx * s + dz * c)] as Vec2 }) }
  }
  return { zone: { ...(it.zone as object), poly: next } }
}
const r6 = (v: number) => Math.round(v * 1e6) / 1e6 || 0

// ── water: Pond · Lake · Channel, and the ring (a moat) ──

export type WaterKind = 'pond' | 'lake' | 'channel'
/** Which of the inspector's three a water item is (a name for the web only: the engine knows a zone or a channel). */
export function waterKind(it: SetItem): WaterKind {
  if (Array.isArray(it.points) && !it.zone) return 'channel'
  const z = it.zone as { w?: number; d?: number; poly?: Vec2[] } | undefined
  const a = z?.poly ? area(z.poly) : (z?.w ?? 0) * (z?.d ?? 0)
  return a > LAKE_M2 ? 'lake' : 'pond'
}
const middleOf = (it: SetItem): Vec2 => {
  const z = it.zone as { at?: Vec2; poly?: Vec2[] } | undefined
  if (z?.at) return z.at
  const P = z?.poly ?? (it.points as Vec2[] | undefined) ?? []
  if (!P.length) return [0, 0]
  return [P.reduce((s, p) => s + p[0], 0) / P.length, P.reduce((s, p) => s + p[1], 0) / P.length]
}
/** The fields that make a water item that kind, around where it is now (`undefined` takes a field out). */
export function toWaterKind(it: SetItem, kind: WaterKind): Record<string, unknown> {
  const c = middleOf(it)
  if (kind === 'channel') return { zone: undefined, points: [[c[0] - 20, c[1]], [c[0] + 20, c[1]]], width: typeof it.width === 'number' ? it.width : 8, loop: undefined }
  const [w, d] = kind === 'lake' ? [40, 30] : [18, 12]
  return { points: undefined, width: undefined, loop: undefined, curve: undefined, zone: { at: c, w, d }, label: it.label === 'Pond' || it.label === 'Lake' || !it.label ? (kind === 'lake' ? 'Lake' : 'Pond') : it.label }
}

/** The structures a ring may go round, nearest the water first. */
export function ringChoices(built: Built | null, it: SetItem, self: string): BuiltItem[] {
  if (!built) return []
  const c = middleOf(it)
  const dist = (b: BuiltItem) => Math.min(...b.foots.map((f) => Math.hypot(f.cx - c[0], f.cz - c[1])))
  return [...built.items.values()].filter((b) => b.id !== self && b.group === 'structures' && b.foots.length > 0).sort((a, b) => dist(a) - dist(b)).slice(0, 30)
}
/** A ring channel round a structure: its middle line a rectangle half the channel's width plus 2 m out from the
 *  structure's footprints, turned with it when it is one piece. */
export function ringRound(b: BuiltItem, width: number): Vec2[] {
  const pad = width / 2 + 2
  if (b.foots.length === 1) {
    const f = b.foots[0]!, c = Math.cos(f.yaw), s = Math.sin(f.yaw), hw = f.hw + pad, hd = f.hd + pad
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, k]) => [r2(f.cx + a! * hw * c + k! * hd * s), r2(f.cz - a! * hw * s + k! * hd * c)] as Vec2)
  }
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity
  for (const f of b.foots) { const r = Math.hypot(f.hw, f.hd); x0 = Math.min(x0, f.cx - r); z0 = Math.min(z0, f.cz - r); x1 = Math.max(x1, f.cx + r); z1 = Math.max(z1, f.cz + r) }
  return [[x0 - pad, z0 - pad], [x1 + pad, z0 - pad], [x1 + pad, z1 + pad], [x0 - pad, z1 + pad]].map(([x, z]) => [r2(x!), r2(z!)] as Vec2)
}
const r2 = (v: number) => Math.round(v * 100) / 100 || 0
/** The structure a ring goes round (the one its middle line holds), or null. */
export function ringedBy(built: Built | null, it: SetItem, self: string): BuiltItem | null {
  if (!it.loop || !Array.isArray(it.points) || it.points.length < 3) return null
  const P = it.points as Vec2[]
  const inside = (x: number, z: number) => { let o = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const [xi, zi] = P[i]!, [xj, zj] = P[j]!; if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) o = !o } return o }
  return ringChoices(built, it, self).find((b) => b.foots.every((f) => inside(f.cx, f.cz))) ?? null
}
