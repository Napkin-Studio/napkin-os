// The Orbit view's arithmetic (features/set-node.clan, Orbit): the free camera around the site (orbit, pan, zoom,
// frame), the ray under a pixel, where a point lands on screen, and a drag's preview as a world matrix for the
// engine's pose (set-engine SetView.pose). Plain numbers, no three: the room's main bundle can test it, and the
// heavy view (set/orbitView.ts) only calls it.
//
// The engine's conventions: x east, z south (the plan's "N ↑" is -z), y up; a yaw turns (x, z) by geom.ts's rot,
// which is three's rotation about +y; the plan stores yaw in degrees.

import type { BuiltItem, Foot } from './engine'
import { corners } from './planView'
import type { SetItem, Vec2 } from './model'

export type V3 = [number, number, number]

/** The camera around a target on the ground: distance, azimuth (0 = from the south, looking north) and elevation,
 *  in radians; fov is vertical, in degrees, as the set's cameras store it. */
export interface Rig { target: V3; dist: number; az: number; el: number; fov: number }

export interface Cam { pos: V3; look: V3; fov: number }

export const EL_MIN = 0.06
export const EL_MAX = 1.5
export const DIST_MIN = 2

export const newRig = (): Rig => ({ target: [0, 0, 0], dist: 220, az: -0.5, el: 0.62, fov: 45 })

export function camOf(r: Rig): Cam {
  const c = Math.cos(r.el)
  return {
    pos: [r.target[0] + r.dist * c * Math.sin(r.az), r.target[1] + r.dist * Math.sin(r.el), r.target[2] + r.dist * c * Math.cos(r.az)],
    look: [...r.target] as V3,
    fov: r.fov,
  }
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const norm = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l] }

/** The camera's frame as three's lookAt makes it (up +y): forward, right, up. */
function basis(c: Cam): { f: V3; r: V3; u: V3 } {
  const f = norm(sub(c.look, c.pos))
  const r = norm(cross(f, [0, 1, 0]))
  return { f, r, u: cross(r, f) }
}

/** The ray under a pixel (CSS pixels of a w × h view). */
export function rayAt(c: Cam, px: number, py: number, w: number, h: number): { o: V3; d: V3 } {
  const { f, r, u } = basis(c)
  const t = Math.tan((c.fov * Math.PI) / 360), x = ((px / w) * 2 - 1) * t * (w / h), y = (1 - (py / h) * 2) * t
  return { o: c.pos, d: norm([f[0] + r[0] * x + u[0] * y, f[1] + r[1] * x + u[1] * y, f[2] + r[2] * x + u[2] * y]) }
}

/** Where the ray under a pixel meets the ground, or null (at or above the horizon). */
export function groundAt(c: Cam, px: number, py: number, w: number, h: number): Vec2 | null {
  const { o, d } = rayAt(c, px, py, w, h)
  if (d[1] > -1e-4) return null
  const t = -o[1] / d[1]
  return [o[0] + d[0] * t, o[2] + d[2] * t]
}

/** Where a world point lands in the view (CSS pixels), or null behind the camera. */
export function screenOf(c: Cam, p: V3, w: number, h: number): { x: number; y: number } | null {
  const { f, r, u } = basis(c), v = sub(p, c.pos), z = dot(v, f)
  if (z < 0.05) return null
  const t = Math.tan((c.fov * Math.PI) / 360)
  return { x: ((dot(v, r) / (z * t * (w / h)) + 1) / 2) * w, y: ((1 - dot(v, u) / (z * t)) / 2) * h }
}

/** Turn around the target: a drag of dx, dy CSS pixels. */
export function orbitBy(r: Rig, dx: number, dy: number): Rig {
  return { ...r, az: r.az - dx * 0.006, el: Math.max(EL_MIN, Math.min(EL_MAX, r.el + dy * 0.006)) }
}

/** Slide the target over the ground so the ground follows the pointer (near enough: by the target's distance). */
export function panBy(r: Rig, dx: number, dy: number, h: number): Rig {
  const k = (2 * r.dist * Math.tan((r.fov * Math.PI) / 360)) / h
  const right: V3 = [Math.cos(r.az), 0, -Math.sin(r.az)], fwd: V3 = [-Math.sin(r.az), 0, -Math.cos(r.az)]
  const up = k / Math.max(0.35, Math.sin(r.el))
  return { ...r, target: [r.target[0] - right[0] * dx * k + fwd[0] * dy * up, 0, r.target[2] - right[2] * dx * k + fwd[2] * dy * up] }
}

/** Walk over the ground, metres to the right and forward of where the camera faces: its height, angle and distance stay. */
export function walkBy(r: Rig, right: number, forward: number): Rig {
  const s = Math.sin(r.az), c = Math.cos(r.az)
  return { ...r, target: [r.target[0] + c * right - s * forward, r.target[1], r.target[2] - s * right - c * forward] }
}

/** Zoom by a factor toward a ground point (the one under the pointer stays under it), within [DIST_MIN, far]. */
export function zoomAt(r: Rig, factor: number, at: Vec2 | null, far: number): Rig {
  const dist = Math.max(DIST_MIN, Math.min(far, r.dist / factor)), k = dist / r.dist
  if (!at) return { ...r, dist }
  return { ...r, dist, target: [at[0] + (r.target[0] - at[0]) * k, 0, at[1] + (r.target[2] - at[1]) * k] }
}

/** Frame a box on the ground (x0, z0, x1, z1) up to height top, keeping the angle. */
export function frameBox(r: Rig, b: readonly [number, number, number, number], top: number, aspect: number, far: number): Rig {
  const cx = (b[0] + b[2]) / 2, cz = (b[1] + b[3]) / 2
  const rad = Math.max(3, Math.hypot(b[2] - b[0], b[3] - b[1], top) / 2)
  const half = (r.fov * Math.PI) / 360, fit = Math.min(half, Math.atan(Math.tan(half) * aspect))
  return { ...r, target: [cx, Math.min(top / 3, 4), cz], dist: Math.max(DIST_MIN, Math.min(far, (rad / Math.sin(fit)) * (1.1 + 0.4 * Math.exp(-rad / 20)))) }
}

// ── a drag's preview as a world matrix (column-major, three's Matrix4 order) ──────────────────────────────────────

export type M4 = number[]
const I = (): M4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
export function mul(a: M4, b: M4): M4 {
  const o = new Array<number>(16).fill(0)
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r]! += a[k * 4 + r]! * b[c * 4 + k]!
  return o
}
const T = (x: number, z: number): M4 => { const m = I(); m[12] = x; m[14] = z; return m }
/** Three's makeRotationY: (x, z) → (x cos + z sin, -x sin + z cos), geom.ts's rot. */
const Ry = (a: number): M4 => { const c = Math.cos(a), s = Math.sin(a); return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1] }
const S = (x: number, z: number): M4 => { const m = I(); m[0] = x; m[10] = z; return m }
/** A matrix applied to a point (x, y, z). */
export const apply = (m: M4, p: V3): V3 => [m[0]! * p[0] + m[4]! * p[1] + m[8]! * p[2] + m[12]!, m[1]! * p[0] + m[5]! * p[1] + m[9]! * p[2] + m[13]!, m[2]! * p[0] + m[6]! * p[1] + m[10]! * p[2] + m[14]!]

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

/** What a drag shows (the room's ghost: new at, points, zone, yaw or sizes) as the world matrix that takes the item
 *  as built to where it would be: moved, turned about its place, or stretched in its own frame. `foots` are its
 *  footprints as built (a size with no stored width reads the footprint). Null when the ghost changes nothing. */
export function ghostMatrix(it: SetItem, g: Partial<SetItem>, foots: readonly Foot[]): M4 | null {
  const at = it.at ?? (it.points?.[0] as Vec2 | undefined) ?? (it.zone as { at?: Vec2 } | undefined)?.at
  if (!at) return null
  let m = I(), any = false
  const yaw = ((num(it.yaw) ?? 0) * Math.PI) / 180
  const sizes = (['w', 'd', 'r', 'span'] as const).filter((k) => num(g[k]) !== undefined)
  if (sizes.length) {
    const f = foots.length === 1 ? foots[0] : undefined
    const w0 = num(it.w) ?? (f ? f.hw * 2 : undefined), d0 = num(it.d) ?? (f ? f.hd * 2 : undefined)
    let sx = 1, sz = 1
    if (num(g.w) !== undefined && w0) sx = g.w! / w0
    if (num(g.d) !== undefined && d0) sz = g.d! / d0
    if (num(g.span) !== undefined && num(it.span)) sx = g.span! / it.span!
    if (num(g.r) !== undefined && num(it.r)) sx = sz = g.r! / it.r!
    if (sx !== 1 || sz !== 1) { m = mul(T(at[0], at[1]), mul(Ry(yaw), mul(S(sx, sz), mul(Ry(-yaw), T(-at[0], -at[1]))))); any = true }
  }
  if (num(g.yaw) !== undefined && g.yaw !== (num(it.yaw) ?? 0)) {
    m = mul(T(at[0], at[1]), mul(Ry(((g.yaw! - (num(it.yaw) ?? 0)) * Math.PI) / 180), mul(T(-at[0], -at[1]), m)))
    any = true
  }
  const to = g.at ?? (g.points?.[0] as Vec2 | undefined) ?? (g.zone as { at?: Vec2 } | undefined)?.at
  if (to && (to[0] !== at[0] || to[1] !== at[1])) { m = mul(T(to[0] - at[0], to[1] - at[1]), m); any = true }
  return any ? m : null
}

/** How far a drag's handle reaches past an item (metres): the ring the room draws and a press on it takes. */
export const HANDLE_PAD = 1.5

/** The drag handle of an item: a ring on the ground around its footprints, HANDLE_PAD past them. */
export function handleOf(b: BuiltItem | undefined): { c: Vec2; r: number } | null {
  if (!b?.foots.length) return null
  const pts = b.foots.flatMap(corners)
  const x0 = Math.min(...pts.map((p) => p[0])), x1 = Math.max(...pts.map((p) => p[0]))
  const z0 = Math.min(...pts.map((p) => p[1])), z1 = Math.max(...pts.map((p) => p[1]))
  return { c: [(x0 + x1) / 2, (z0 + z1) / 2], r: Math.hypot(x1 - x0, z1 - z0) / 2 + HANDLE_PAD }
}
