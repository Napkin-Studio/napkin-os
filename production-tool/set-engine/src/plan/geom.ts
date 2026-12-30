// Flat (x, z) geometry for the plan compiler: footprints, paths, distances. Metres; x east, z south, y up.
// A footprint is an oriented box { cx, cz, hw, hd, yaw }: local +z is the front, yaw turns +z toward (sin yaw, cos yaw).
// Ported from prototype/engine/geom.js as is, with types.

export type Pt = [number, number]
export interface Foot { cx: number; cz: number; hw: number; hd: number; yaw: number }
/** A footprint with a height band: what a camera can't be inside or see through. */
export interface Solid extends Foot { y0: number; y1: number }
/** One sample of a path's centre line: where, arc length s, unit tangent. */
export interface Sample { x: number; z: number; s: number; tx: number; tz: number }
export interface Near extends Sample { d: number }
export interface Panel { x: number; z: number; len: number; yaw: number; seg: number; ux: number; uz: number }
export interface Gap { at: Pt; width: number }

export const TAU = Math.PI * 2
export const yawToward = (dx: number, dz: number): number => Math.atan2(dx, dz)
export const rot = (x: number, z: number, yaw: number): Pt => { const c = Math.cos(yaw), s = Math.sin(yaw); return [x * c + z * s, -x * s + z * c] }

/** The four corners of a footprint, in world space. */
export function corners(f: Foot): Pt[] {
  const out: Pt[] = []
  for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { const [x, z] = rot(sx * f.hw, sz * f.hd, f.yaw); out.push([f.cx + x, f.cz + z]) }
  return out
}
/** A point in the footprint's own frame. */
export function toLocal(f: Foot, x: number, z: number): Pt { return rot(x - f.cx, z - f.cz, -f.yaw) }
/** Distance from a point to a footprint (0 inside). */
export function distToBox(f: Foot, x: number, z: number): number {
  const [lx, lz] = toLocal(f, x, z); const dx = Math.max(Math.abs(lx) - f.hw, 0), dz = Math.max(Math.abs(lz) - f.hd, 0)
  return Math.hypot(dx, dz)
}
export const inBox = (f: Foot, x: number, z: number, margin = 0): boolean => { const [lx, lz] = toLocal(f, x, z); return Math.abs(lx) <= f.hw + margin && Math.abs(lz) <= f.hd + margin }
/** How deep two footprints overlap (separating-axis test): 0 when they don't touch. */
export function overlapDepth(a: Foot, b: Foot): number {
  const pa = corners(a), pb = corners(b); let depth = Infinity
  for (const poly of [pa, pb]) for (let i = 0; i < 4; i++) {
    const [x1, z1] = poly[i], [x2, z2] = poly[(i + 1) % 4]; const nx = -(z2 - z1), nz = x2 - x1, L = Math.hypot(nx, nz); if (!L) continue
    const proj = (p: Pt) => (p[0] * nx + p[1] * nz) / L
    const a0 = Math.min(...pa.map(proj)), a1 = Math.max(...pa.map(proj)), b0 = Math.min(...pb.map(proj)), b1 = Math.max(...pb.map(proj))
    const o = Math.min(a1, b1) - Math.max(a0, b0); if (o <= 0) return 0; depth = Math.min(depth, o)
  }
  return depth
}
/** Whether footprint a lies wholly inside b. */
export const contains = (b: Foot, a: Foot, slack = 0.01): boolean => corners(a).every(([x, z]) => inBox(b, x, z, slack))

// ── paths ──
/** Sample a path's centre line: straight segments, or a Catmull-Rom curve through the points when curve is set.
 *  At most MAX_SAMPLES samples: a long path is sampled more coarsely (a 150 km line is 20,000 samples, not 150,000),
 *  and nothing is spread onto the stack, so no length can overflow it. */
export const MAX_SAMPLES = 20000
export function samplePath(points: Pt[], { curve = false, loop = false, step = 1 }: { curve?: boolean; loop?: boolean; step?: number } = {}): Sample[] {
  const P = loop ? [...points, points[0]] : points
  let total = 0; for (let i = 0; i < P.length - 1; i++) total += Math.hypot(P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1])
  step = Math.max(step, total / MAX_SAMPLES, 1e-6)
  const raw: Pt[] = []
  if (!curve || P.length < 3) for (let i = 0; i < P.length - 1; i++) lerpSeg(raw, P[i], P[i + 1], step, i === P.length - 2)
  else {
    const get = (i: number) => loop ? P[(i + P.length - 1) % (P.length - 1)] : P[Math.max(0, Math.min(P.length - 1, i))]
    for (let i = 0; i < P.length - 1; i++) {
      const p0 = get(i - 1), p1 = P[i], p2 = P[i + 1], p3 = get(i + 2)
      const n = Math.max(2, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / step))
      for (let k = 0; k < n + (i === P.length - 2 ? 1 : 0); k++) { const t = k / n; raw.push(cr(p0, p1, p2, p3, t)) }
    }
  }
  // arc length and tangents
  const out: Sample[] = []; let s = 0
  for (let i = 0; i < raw.length; i++) {
    if (i) s += Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1])
    const a = raw[Math.max(0, i - 1)], b = raw[Math.min(raw.length - 1, i + 1)]; const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
    out.push({ x: raw[i][0], z: raw[i][1], s, tx: (b[0] - a[0]) / L, tz: (b[1] - a[1]) / L })
  }
  return out
}
function lerpSeg(out: Pt[], a: Pt, b: Pt, step: number, last: boolean): void {
  const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step))
  for (let k = 0; k < n + (last ? 1 : 0); k++) { const t = k / n; out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]) }
}
/** Where a fence's panels go: points (closed if loop), one panel per ~panel metres of each side. The fence builder
 *  and the checks both use this, so a check can work out exactly which panels a gap removes. */
export function fencePanels(points: Pt[], loop: boolean | undefined, panel = 2.5): Panel[] {
  const pts = loop ? [...points, points[0]] : points, out: Panel[] = []
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1], L = Math.hypot(bx - ax, bz - az), k = Math.max(1, Math.round(L / panel)), yaw = Math.atan2(bx - ax, bz - az) - Math.PI / 2
    for (let j = 0; j < k; j++) { const t = (j + 0.5) / k; out.push({ x: ax + (bx - ax) * t, z: az + (bz - az) * t, len: L / k, yaw, seg: i, ux: (bx - ax) / (L || 1), uz: (bz - az) / (L || 1) }) }
  }
  return out
}
/** A gap { at, width } takes out every panel that comes within width / 2 of at. */
export const inGap = (gaps: Gap[], x: number, z: number, q?: Panel): boolean => gaps.some((g) => gapDist(g.at, x, z, q) < g.width / 2)
/** How far a gap's centre is from a panel: from its nearest point when the panel (centre, len, ux, uz) is given, so a
 *  panel that reaches into the gap is taken out even when its centre is outside. */
function gapDist([gx, gz]: Pt, x: number, z: number, q?: Panel): number {
  if (!q || !(q.len > 0) || !Number.isFinite(q.ux)) return Math.hypot(x - gx, z - gz)
  const t = Math.max(-q.len / 2, Math.min(q.len / 2, (gx - x) * q.ux + (gz - z) * q.uz))
  return Math.hypot(x + q.ux * t - gx, z + q.uz * t - gz)
}
/** Where two segments meet (or null), with the parameter along each. */
export function segHit(a: Pt, b: Pt, c: Pt, d: Pt): { x: number; z: number; t: number; u: number } | null {
  const rx = b[0] - a[0], rz = b[1] - a[1], sx = d[0] - c[0], sz = d[1] - c[1], den = rx * sz - rz * sx
  if (Math.abs(den) < 1e-12) return null
  const t = ((c[0] - a[0]) * sz - (c[1] - a[1]) * sx) / den, u = ((c[0] - a[0]) * rz - (c[1] - a[1]) * rx) / den
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? { x: a[0] + rx * t, z: a[1] + rz * t, t, u } : null
}
/** Distance between segments ab and cd (0 if they cross). */
export function segDist(a: Pt, b: Pt, c: Pt, d: Pt): number {
  if (segHit(a, b, c, d)) return 0
  const pd = (p: Pt, q: Pt, r: Pt) => { const vx = r[0] - q[0], vz = r[1] - q[1], L2 = vx * vx + vz * vz || 1, t = Math.max(0, Math.min(1, ((p[0] - q[0]) * vx + (p[1] - q[1]) * vz) / L2)); return Math.hypot(p[0] - q[0] - vx * t, p[1] - q[1] - vz * t) }
  return Math.min(pd(a, c, d), pd(b, c, d), pd(c, a, b), pd(d, a, b))
}
function cr(p0: Pt, p1: Pt, p2: Pt, p3: Pt, t: number): Pt {
  const t2 = t * t, t3 = t2 * t
  const f = (a: number, b: number, c: number, d: number) => 0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3)
  return [f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]
}
/** The point at arc length s along sampled path S. */
export function atLength(S: Sample[], s: number): Sample {
  if (s <= 0) return S[0]; const last = S[S.length - 1]; if (s >= last.s) return last
  let lo = 0, hi = S.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (S[m].s < s) lo = m; else hi = m }
  const a = S[lo], b = S[hi], t = (s - a.s) / ((b.s - a.s) || 1)
  return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, s, tx: a.tx, tz: a.tz }
}
/** Nearest point on a sampled path to (x, z). */
export function nearestOnPath(S: Sample[], x: number, z: number): Near {
  let bi = 0, bd = Infinity
  for (let i = 0; i < S.length; i++) { const d = (S[i].x - x) ** 2 + (S[i].z - z) ** 2; if (d < bd) { bd = d; bi = i } }
  // refine: project onto the two segments either side of the nearest sample
  let best: Near = { ...S[bi], d: Math.sqrt(bd) }
  for (const j of [bi - 1, bi]) {
    const a = S[j], b = S[j + 1]; if (!a || !b) continue
    const vx = b.x - a.x, vz = b.z - a.z, L2 = vx * vx + vz * vz || 1, t = Math.max(0, Math.min(1, ((x - a.x) * vx + (z - a.z) * vz) / L2))
    const px = a.x + vx * t, pz = a.z + vz * t, d = Math.hypot(x - px, z - pz)
    if (d < best.d) best = { x: px, z: pz, s: a.s + (b.s - a.s) * t, tx: a.tx, tz: a.tz, d }
  }
  return best
}
/** Point in polygon (even-odd). */
export function inPoly(poly: Pt[], x: number, z: number): boolean {
  let c = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j]
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) c = !c
  }
  return c
}
export const polyArea = (poly: Pt[]): number => Math.abs(poly.reduce((a, [x, z], i) => { const [x2, z2] = poly[(i + 1) % poly.length]; return a + x * z2 - x2 * z }, 0)) / 2
export const polyBounds = (poly: Pt[]): [number, number, number, number] => poly.reduce<[number, number, number, number]>((b, [x, z]) => [Math.min(b[0], x), Math.min(b[1], z), Math.max(b[2], x), Math.max(b[3], z)], [Infinity, Infinity, -Infinity, -Infinity])
/** A zone given as a rect {at:[x,z], w, d, yaw (degrees, like every yaw in a plan)} or a polygon {poly:[[x,z]…]}. */
export function zonePoly(z: { poly?: Pt[]; at?: Pt; w?: number; d?: number; yaw?: number }): Pt[] {
  if (z.poly) return z.poly
  const at = z.at as Pt
  return corners({ cx: at[0], cz: at[1], hw: (z.w as number) / 2, hd: (z.d as number) / 2, yaw: (z.yaw || 0) * Math.PI / 180 })
}

/** A spatial hash of footprints for fast "is this point free" questions. */
export interface GridEntry<T = string> { f: Foot; tag: T }
export class FootGrid<T = string> {
  cell: number
  map: Map<string, GridEntry<T>[]>
  constructor(cell = 8) { this.cell = cell; this.map = new Map() }
  add(f: Foot, tag: T): void {
    const pts = corners(f); const xs = pts.map((p) => p[0]), zs = pts.map((p) => p[1]); const c = this.cell
    for (let i = Math.floor(Math.min(...xs) / c); i <= Math.floor(Math.max(...xs) / c); i++)
      for (let j = Math.floor(Math.min(...zs) / c); j <= Math.floor(Math.max(...zs) / c); j++) { const k = i + ',' + j; let L = this.map.get(k); if (!L) this.map.set(k, L = []); L.push({ f, tag }) }
  }
  /** Every footprint within margin of (x, z), once each. */
  near(x: number, z: number, margin = 0): GridEntry<T>[] {
    const c = this.cell, out = new Set<GridEntry<T>>()
    for (let i = Math.floor((x - margin) / c); i <= Math.floor((x + margin) / c); i++) for (let j = Math.floor((z - margin) / c); j <= Math.floor((z + margin) / c); j++) {
      const L = this.map.get(i + ',' + j); if (L) for (const e of L) if (inBox(e.f, x, z, margin)) out.add(e)
    }
    return [...out]
  }
  hit(x: number, z: number, margin = 0): T | null {
    const c = this.cell
    for (let i = Math.floor((x - margin) / c); i <= Math.floor((x + margin) / c); i++) for (let j = Math.floor((z - margin) / c); j <= Math.floor((z + margin) / c); j++) {
      const L = this.map.get(i + ',' + j); if (L) for (const e of L) if (inBox(e.f, x, z, margin)) return e.tag
    }
    return null
  }
}

/** A small seeded random generator (mulberry32). */
export function rng(seed = 1): () => number { let a = seed >>> 0; return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }

/** Do segments ab and cd cross (proper crossing, not touching at shared ends)? */
export function segsCross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const o = (p: Pt, q: Pt, r: Pt) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]))
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0
}
/** A polygon whose edges don't cross each other. */
export function simplePoly(poly: Pt[]): boolean {
  const n = poly.length
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) { if (i === 0 && j === n - 1) continue; if (segsCross(poly[i], poly[(i + 1) % n], poly[j], poly[(j + 1) % n])) return false }
  return true
}
/** World-axis bounds of a footprint: [x0, z0, x1, z1]. */
export const footBounds = (f: Foot): [number, number, number, number] => polyBounds(corners(f))
/** Distance from a point to a polyline (array of [x, z]). */
export function distToPolyline(pts: Pt[], x: number, z: number): number {
  let best = Infinity
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1], vx = bx - ax, vz = bz - az, L2 = vx * vx + vz * vz || 1
    const t = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / L2)); best = Math.min(best, Math.hypot(x - ax - vx * t, z - az - vz * t))
  }
  return best
}
/** Named path shapes: a figure-eight (lemniscate of Bernoulli) and a circle. */
export function shapePoints(it: { center?: Pt; samples?: number; shape?: string; r?: number; a?: number }): Pt[] {
  const [cx, cz] = it.center || [0, 0], n = it.samples || 96, out: Pt[] = []
  if (it.shape === 'circle') for (let i = 0; i < n; i++) { const t = i / n * TAU; out.push([cx + Math.cos(t) * (it.r as number), cz + Math.sin(t) * (it.r as number)]) }
  if (it.shape === 'lemniscate') for (let i = 0; i < n; i++) { const t = i / n * TAU, s = Math.sin(t), c = Math.cos(t), k = 1 + s * s; out.push([cx + (it.a as number) * c / k, cz + (it.a as number) * s * c / k]) }
  return out
}
