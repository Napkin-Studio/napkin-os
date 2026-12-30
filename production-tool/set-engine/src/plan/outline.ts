// An existing building's outline as footprint strips (features/set-kit-more.clan): every check reads footprints as
// oriented boxes, so a polygon is cut across into strips, each a box. Between two corners' x the outline's cross
// section is a set of z intervals whose ends move straight; each interval becomes one box over that slab, covering the
// edges' whole run in it. A slab with a slanted edge is cut finer until no box reaches more than `tol` past the wall,
// so a box is exact where the walls are square and at most `tol` too big where they slant. Neighbouring boxes that
// say the same z interval are joined. Pure numbers in the building's own frame (no three).
import type { Pt } from './geom'
import type { LocalFoot } from '../kit/prefabs'

/** How far a strip may reach past a slanted wall (m), and the most strips one outline makes. */
export const STRIP_TOL = 0.25, STRIP_MAX = 400

/** The strips of a simple polygon, in its own frame. When `max` would be passed at `tol`, tol grows until it fits. */
export function outlineStrips(poly: readonly Pt[], tol = STRIP_TOL, max = STRIP_MAX): LocalFoot[] {
  for (let t = tol, k = 0; k < 12; k++, t *= 2) { const s = strips(poly, t, max); if (s) return s }
  return strips(poly, Infinity, Infinity) as LocalFoot[]
}

function strips(poly: readonly Pt[], tol: number, max: number): LocalFoot[] | null {
  const n = poly.length, xs = [...new Set(poly.map((p) => p[0]))].sort((a, b) => a - b)
  const edges: [Pt, Pt][] = []; for (let i = 0; i < n; i++) { const a = poly[i], b = poly[(i + 1) % n]; if (a[0] !== b[0]) edges.push(a[0] < b[0] ? [a, b] : [b, a]) }
  const zAt = (e: [Pt, Pt], x: number): number => e[0][1] + (e[1][1] - e[0][1]) * (x - e[0][0]) / (e[1][0] - e[0][0])
  const out: LocalFoot[] = []
  // the boxes of the slab before, by interval, to join a box onto when it says the same interval
  let prev: Map<string, LocalFoot> = new Map()
  for (let i = 0; i < xs.length - 1; i++) {
    const x0 = xs[i], x1 = xs[i + 1]; if (x1 - x0 < 1e-9) continue
    const mid = (x0 + x1) / 2, cross = edges.filter((e) => e[0][0] <= mid && e[1][0] >= mid).sort((p, q) => zAt(p, mid) - zAt(q, mid))
    // how steep the steepest edge here is: the slab is cut so each piece's run along it stays within tol
    const slope = Math.max(0, ...cross.map((e) => Math.abs((e[1][1] - e[0][1]) / (e[1][0] - e[0][0]))))
    const parts = slope * (x1 - x0) <= tol ? 1 : Math.ceil(slope * (x1 - x0) / tol)
    for (let k = 0; k < parts; k++) {
      const a = x0 + (x1 - x0) * k / parts, b = x0 + (x1 - x0) * (k + 1) / parts, now = new Map<string, LocalFoot>()
      for (let j = 0; j + 1 < cross.length; j += 2) {
        const lo = Math.min(zAt(cross[j], a), zAt(cross[j], b)), hi = Math.max(zAt(cross[j + 1], a), zAt(cross[j + 1], b))
        if (hi - lo < 1e-9) continue
        const key = `${lo.toFixed(6)},${hi.toFixed(6)}`, was = prev.get(key)
        if (was && Math.abs(was.x + was.hw - a) < 1e-9) { const left = was.x - was.hw; was.x = (left + b) / 2; was.hw = (b - left) / 2; now.set(key, was); continue }
        const f = { x: (a + b) / 2, z: (lo + hi) / 2, hw: (b - a) / 2, hd: (hi - lo) / 2 }
        out.push(f); now.set(key, f)
        if (out.length > max) return null
      }
      prev = now
    }
  }
  return out
}
