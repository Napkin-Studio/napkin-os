// A check, ported from prototype/engine/plan.js (compileSteps, step 5). The body is the prototype's; it reads the
// compile's state from ctx.
import type { Json } from '../../types'
import type { Ctx } from '../context'
import * as G from '../geom'
import { gapFix } from './fixes'
import { Q } from '../words'
import { FIRE_LANE } from '../constants'

// fences and paths. Where a fence's line crosses a path's centre line, the panels left there (after its gaps) must
// keep out of the path, or the path is blocked; the fix names a gap that really clears it, worked out on the same
// panel layout the fence is built from (geom.fencePanels), so applying it makes the issue go. A fence that runs
// along inside a path, crossing nothing, narrows it: said as narrowing (a warning only if what's left is too narrow).
export function* fencesOnPath(ctx: Ctx, p: Json): Generator<void, void, void> {
  const { issue, fences, ok } = ctx
  const hw = p.width / 2, S = p.S
  // this path's pieces by 8 m cell, for distances from fence panels
  const IX = new Map<string, number[]>(), C8 = 8
  for (let i = 0; i < S.length - 1; i++) { const a = S[i], b = S[i + 1]; for (let x = Math.floor((Math.min(a.x, b.x) - hw) / C8); x <= Math.floor((Math.max(a.x, b.x) + hw) / C8); x++) for (let z = Math.floor((Math.min(a.z, b.z) - hw) / C8); z <= Math.floor((Math.max(a.z, b.z) + hw) / C8); z++) { const k = x + ',' + z; let L = IX.get(k); if (!L) IX.set(k, L = []); L.push(i) } }
  const near = (a: Json, b: Json, m = 0) => { const out = new Set<number>(); for (let x = Math.floor((Math.min(a[0], b[0]) - m) / C8); x <= Math.floor((Math.max(a[0], b[0]) + m) / C8); x++) for (let z = Math.floor((Math.min(a[1], b[1]) - m) / C8); z <= Math.floor((Math.max(a[1], b[1]) + m) / C8); z++) for (const i of IX.get(x + ',' + z) || []) out.add(i); return out }
  const distTo = (a: Json, b: Json) => { let best = Infinity; for (const i of near(a, b)) best = Math.min(best, G.segDist(a, b, [S[i].x, S[i].z], [S[i + 1].x, S[i + 1].z])); return best }
  const ends = (q: Json) => [[q.x - q.ux * q.len / 2, q.z - q.uz * q.len / 2], [q.x + q.ux * q.len / 2, q.z + q.uz * q.len / 2]]
  const blocks = (q: Json) => { const [a, b] = ends(q); return distTo(a, b) < hw - 0.25 }
  for (const fz of fences) {
    yield
    if (ok(fz.id, p.id) || fz.it?.on_path_ok || !Array.isArray(fz.it?.points)) continue
    const fit = fz.it, gaps = fz.gaps || [], layout = G.fencePanels(fit.points, fit.loop, fit.panel || 2.5), pts = fit.loop ? [...fit.points, fit.points[0]] : fit.points
    // where the fence line crosses the centre line (each crossing once)
    const xs: Json[] = []
    for (let i = 0; i < pts.length - 1; i++) for (const j of near(pts[i], pts[i + 1])) {
      const h = G.segHit(pts[i], pts[i + 1], [S[j].x, S[j].z], [S[j + 1].x, S[j + 1].z]); if (!h || xs.some((x) => Math.hypot(x.x - h.x, x.z - h.z) < 0.5)) continue
      const fx = pts[i + 1][0] - pts[i][0], fz2 = pts[i + 1][1] - pts[i][1], L = Math.hypot(fx, fz2) || 1, sin = Math.abs((fx * S[j].tz - fz2 * S[j].tx) / L)
      xs.push({ x: h.x, z: h.z, j, reach: Math.min(hw / Math.max(sin, 0.05), 200) })
    }
    const nearX = (x: Json, q: Json) => Math.hypot(q.x - x.x, q.z - x.z) < x.reach + q.len
    // A crossing is "across" only if, around it, the fence reaches both edges of the path (it parts the two sides):
    // a divider laid nearly along the middle crosses the centre line too, but leaves a lane each side of it, and
    // is judged as running along the path (below), not as a wall across it.
    // (offsets measured from the line of the path where it is crossed)
    const spans = (x: Json) => {
      const a = S[x.j], b = S[x.j + 1], L = Math.hypot(b.x - a.x, b.z - a.z) || 1, tx = (b.x - a.x) / L, tz = (b.z - a.z) / L
      let lo = Infinity, hi = -Infinity
      for (const q of layout) { if (!nearX(x, q) || G.inGap(gaps, q.x, q.z, q)) continue; for (const [px, pz] of ends(q)) { const o = tx * (pz - x.z) - tz * (px - x.x); lo = Math.min(lo, o); hi = Math.max(hi, o) } }
      return lo <= -(hw - 0.3) && hi >= hw - 0.3
    }
    for (let i = xs.length - 1; i >= 0; i--) if (!spans(xs[i])) xs.splice(i, 1)
    // what is left open at each crossing: the panels in the path there, as spans across its width (offsets from
    // its centre line), and the widest clear stretch between them. None at all: blocked. Some, but less than
    // the path: narrowed there (a gap that is too small is a narrowing, not "no gap").
    const openAt = (x: Json) => {
      const a = S[x.j], b = S[x.j + 1], L = Math.hypot(b.x - a.x, b.z - a.z) || 1, tx = (b.x - a.x) / L, tz = (b.z - a.z) / L, iv = []
      for (const q of layout) { if (!nearX(x, q) || G.inGap(gaps, q.x, q.z, q) || !blocks(q)) continue; const os = ends(q).map(([px, pz]) => tx * (pz - x.z) - tz * (px - x.x)); iv.push([Math.max(-hw, Math.min(...os) - (fit.thick || 0.1) / 2), Math.min(hw, Math.max(...os) + (fit.thick || 0.1) / 2)]) }
      if (!iv.length) return hw * 2
      iv.sort((u, v) => u[0] - v[0]); let open = 0, at = -hw
      for (const [lo, hi] of iv) { open = Math.max(open, lo - at); at = Math.max(at, hi) }
      return Math.max(open, hw - at)
    }
    const MIN_OPEN = 0.9   // narrower than a person: no way through
    const opens = new Map<Json, number>(xs.map((x) => [x, openAt(x)]))
    const blockedAt = xs.filter((x) => opens.get(x)! < MIN_OPEN)
    const narrowAt = xs.filter((x) => opens.get(x)! >= MIN_OPEN && opens.get(x)! < p.width - 0.5)
    if (blockedAt.length) {
      // the gap that clears each crossing: grown until no panel near it is left in the path
      const fixes = blockedAt.map((x) => {
        const at = [+x.x.toFixed(1), +x.z.toFixed(1)]; let w = Math.ceil(2 * x.reach + 1)
        while (w < 2 * x.reach + 400 && layout.some((q) => nearX(x, q) && !G.inGap([...gaps, { at, width: w }], q.x, q.z, q) && blocks(q))) w += 0.5
        return { at, width: w }
      })
      const x0 = blockedAt[0]
      const fp = gapFix(ctx, fz.id, fixes, p.id)
        issue('blocked_path', fz.id, `Fence ${Q(fz.id)} runs across path ${Q(p.id)} at (${x0.x.toFixed(1)}, ${x0.z.toFixed(1)})${blockedAt.length > 1 ? ` and ${blockedAt.length - 1} more place${blockedAt.length > 2 ? 's' : ''}` : ''}: there is no gap where the path goes through`, { ids: [fz.id, p.id], path: p.id, at: fixes[0].at, gaps: fixes, ...(fp ? { fix_patch: fp } : {}), fix: `Give ${Q(fz.id)} ${fixes.length > 1 ? 'gaps' : 'a gap'} there (gaps: [${fixes.map((g) => `{ at: [${g.at[0]}, ${g.at[1]}], width: ${g.width} }`).join(', ')}]), or move the path` })
    }
    if (narrowAt.length) {
      const x0 = narrowAt[0], left = Math.min(...narrowAt.map((x) => opens.get(x)!)), need = Math.min(FIRE_LANE, p.width)
      issue('path_narrowed', fz.id, `Fence ${Q(fz.id)} crosses path ${Q(p.id)} at (${x0.x.toFixed(1)}, ${x0.z.toFixed(1)})${narrowAt.length > 1 ? ` and ${narrowAt.length - 1} more place${narrowAt.length > 2 ? 's' : ''}` : ''} through a gap that leaves ${left.toFixed(1)} m of its ${p.width} m clear`, { ids: [fz.id, p.id], path: p.id, at: [+x0.x.toFixed(1), +x0.z.toFixed(1)], clear: +left.toFixed(1), level: left < need ? 'warn' : 'info', fix: `Widen the gap in ${Q(fz.id)} to at least ${Math.ceil(2 * x0.reach + 1)} m` })
    }
    // panels inside the path away from any crossing: the fence runs along inside it
    let along = 0, closest = Infinity
    for (const q of layout) { if (G.inGap(gaps, q.x, q.z, q) || xs.some((x) => nearX(x, q))) continue; const [a, b] = ends(q), d = distTo(a, b); if (d < hw - 0.25) { along += q.len; closest = Math.min(closest, d) } }
    if (along > 0) {
      const left = hw + closest, need = Math.min(FIRE_LANE, p.width)
      issue('path_narrowed', fz.id, `Fence ${Q(fz.id)} runs along inside path ${Q(p.id)} for ${along.toFixed(0)} m: ${left.toFixed(1)} m of its ${p.width} m is left clear beside it`, { ids: [fz.id, p.id], path: p.id, clear: +left.toFixed(1), level: left < need ? 'warn' : 'info', fix: `Move ${Q(fz.id)} ${(hw - closest).toFixed(1)} m out to the path's edge, or mark the path narrower` })
    }
  }
}
