// Cameras riding a wheel and the cheap occlusion test. Ported from prototype/engine/plan.js.
import type { Json } from '../types'
import * as G from './geom'

/** A camera riding a wheel's gondola, at time t: pos and look are relative to the gondola (wheel.gondola[i]). The
 *  one place this is worked out: the checks (compile) and the renders and budgets (run.js) both use it. */
export function gondolaPeriod(it: Json) { const spin = it.spin ?? (it.turn_s_per_rev ? 2 * Math.PI / it.turn_s_per_rev : 0.06); return Math.abs(2 * Math.PI / (spin || 0.06)) }
export function gondolaCam(c: Json, t: Json, rec: Json) {
  const m = /^(.+)\.gondola\[(\d+)\]$/.exec(c.attach || ''); if (!m || !rec) return null
  const it = rec.it, R0 = (it.r ?? 14) - 1.2, cy = it.hub_h ?? (it.r ?? 14) + 2.5, n = it.gondolas ?? 12, spin = it.spin ?? (it.turn_s_per_rev ? 2 * Math.PI / it.turn_s_per_rev : 0.06)
  const a = 2 * Math.PI * (+m[2]) / n + t * spin, ly = cy + Math.sin(a) * R0, lz = Math.cos(a) * R0
  const toW = (px: Json, py: Json, pz: Json) => { const [ox, oz] = G.rot(px, lz + pz, rec.pos.yaw); return [rec.pos.x + ox, ly + py, rec.pos.z + oz] }
  return { ...c, pos: toW(c.pos[0], c.pos[1], c.pos[2]), look: toW(c.look[0], c.look[1], c.look[2]) }
}

/** A cheap occlusion test: a 9 × 5 fan of rays from the camera against solids and tree crowns. A ray is blocked
 *  when it hits something within 12 m (or half the way to the target). Also returns the nearest surface straight
 *  ahead (for near_clip). A solid the camera stands in (an open tent) is skipped. */
export function occlusion(c: Json, solids: Json[], trees: Json[], opts: { within?: number } = {}) {
  const [px, py, pz] = c.pos, [lx, ly, lz] = c.look, fwd = norm([lx - px, ly - py, lz - pz])
  const upRef = Math.abs(fwd[1]) > 0.999 ? [0, 0, -1] : [0, 1, 0]
  const right = norm(cross(fwd, upRef)), up = cross(right, fwd)
  const look = Math.hypot(lx - px, ly - py, lz - pz), within = opts.within ?? Math.max(1, Math.min(12, look * 0.5)), fov = (c.fov || 45) * Math.PI / 180, asp = c.aspect || 16 / 9
  // skip only what surrounds the camera rather than stands between it and the view: any box right over or under
  // the spot it stands on (the box it is in, the floor or deck under it, the roof or canopy over it: the inside of
  // where it stands). What stands beside it is judged like anything else, the structure it shoots from included: a
  // tent's walls and a wheel's legs a step away block a view as surely as another structure's
  const reach = (s: Json) => G.distToBox(s, px, pz) < within
  const live = solids.filter((s: Json) => reach(s) && !G.inBox(s, px, pz))
  trees = trees.filter((tr: Json) => Math.hypot(tr.x - px, tr.z - pz) - tr.r < within)
  let hit = 0, tot = 0, nearest = Infinity, nearestBy = null; const by = new Set()
  for (let i = 0; i < 9; i++) for (let j = 0; j < 5; j++) {
    const sx = Math.tan(fov / 2) * asp * (i / 4 - 1), sy = Math.tan(fov / 2) * (j / 2 - 1)
    const d = norm([fwd[0] + right[0] * sx + up[0] * sy, fwd[1] + right[1] * sx + up[1] * sy, fwd[2] + right[2] * sx + up[2] * sy]); tot++
    let best = Infinity, who = null
    for (const s of live) { const t = rayBox(c.pos, d, s); if (t < best) { best = t; who = s.r.group || s.r.id } }
    for (const tr of trees) { const t = raySphere(c.pos, d, [tr.x, tr.cy, tr.z], tr.r); if (t < best) { best = t; who = tr.id || 'trees' } }
    if (best < within) { hit++; by.add(who) }
    if (Math.abs(i - 4) <= 1 && Math.abs(j - 2) <= 1 && best < nearest) { nearest = best; nearestBy = who }
  }
  return { frac: hit / tot, within: Math.round(within), by: [...by], nearest, nearestBy }
}
const norm = (v: Json) => { const L = Math.hypot(...v) || 1; return v.map((x: Json) => x / L) }
const cross = (a: Json, b: Json) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
export function rayBox(o: Json, d: Json, f: Json) {
  const [ox, oz] = G.toLocal(f, o[0], o[2]), [dx, dz] = G.rot(d[0], d[2], -f.yaw)
  let t0 = 0, t1 = Infinity
  for (const [p, v, lo, hi] of [[ox, dx, -f.hw, f.hw], [o[1], d[1], f.y0, f.y1], [oz, dz, -f.hd, f.hd]]) {
    if (Math.abs(v) < 1e-9) { if (p < lo || p > hi) return Infinity; continue }
    let a = (lo - p) / v, b = (hi - p) / v; if (a > b) [a, b] = [b, a]; t0 = Math.max(t0, a); t1 = Math.min(t1, b); if (t0 > t1) return Infinity
  }
  return t0
}
export function raySphere(o: Json, d: Json, c: Json, r: Json) {
  const L = [c[0] - o[0], c[1] - o[1], c[2] - o[2]], tc = L[0] * d[0] + L[1] * d[1] + L[2] * d[2]; if (tc < 0) return Infinity
  const d2 = L[0] ** 2 + L[1] ** 2 + L[2] ** 2 - tc * tc; return d2 > r * r ? Infinity : tc - Math.sqrt(r * r - d2)
}
