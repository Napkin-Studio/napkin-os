// A check, ported from prototype/engine/plan.js (compileSteps, step 5). The body is the prototype's; it reads the
// compile's state from ctx.
import type { Ctx } from '../context'
import * as G from '../geom'
import { overlapFix } from './fixes'
import { Q } from '../words'

export function* overlaps(ctx: Ctx): Generator<void, void, void> {
  const { issue, items, grid, stage, structs, unitOf, ok, mover } = ctx
  // overlaps between structures (relations, declared hosts and overlap_ok are fine). One finding per pair of units.
  // candidates come from the footprint grid (not every pair), so a 2,000-stall plan stays fast. Two pieces of one
  // generated group (a grid whose pitch is narrower than its stalls) overlap too, and are reported on the group.
  const pairs = new Map(), inGroup = new Map(); let nPair = 0
  yield; stage('checks: overlaps')
  for (const a of structs) for (const fa of a.foots) {
    if ((++nPair & 255) === 0) yield
    for (const e of grid.near(fa.cx, fa.cz, Math.hypot(fa.hw, fa.hd) + 0.5)) {
      const b = items.get(e.tag); if (!b?.foots || b === a || a.id > b.id) continue
      const ua = unitOf(a), ub = unitOf(b), fb = e.f
      if (a.it.overlap_ok || b.it.overlap_ok || a.it.inside === b.id || b.it.inside === a.id || ok(a.id, b.id) || ok(ua, ub)) continue
      const dep = G.overlapDepth(fa, fb); if (!(dep > 0.05)) continue
      if (ua === ub) { if (!(inGroup.get(ua)?.depth >= dep)) inGroup.set(ua, { a: a.id, b: b.id, depth: dep, n: (inGroup.get(ua)?.n || 0) + 1 }); else inGroup.get(ua).n++; continue }
      const k = ua < ub ? ua + '|' + ub : ub + '|' + ua
      if (!(pairs.get(k)?.depth >= dep)) pairs.set(k, { a: ua < ub ? ua : ub, b: ua < ub ? ub : ua, depth: dep })
    }
  }
  for (const v of pairs.values()) { const m = mover(v.a, v.b), fp = m && overlapFix(ctx, m, m === v.a ? v.b : v.a); issue('overlap', v.a, `${Q(v.a)} and ${Q(v.b)} overlap by ${v.depth.toFixed(2)} m`, { ids: [v.a, v.b], depth: +v.depth.toFixed(2), ...(fp ? { fix_patch: fp } : {}), fix: m ? `Move ${Q(m)} ${Math.ceil((v.depth + 0.3) * 10) / 10} m` : `Both are pinned: unpin one to move it` }) }
  for (const [u, v] of inGroup) issue('overlap', u, `Pieces of ${Q(u)} overlap each other: ${Q(v.a)} and ${Q(v.b)} by ${v.depth.toFixed(2)} m${v.n > 1 ? ` (${v.n} pairs)` : ''}`, { ids: [u, v.a, v.b], depth: +v.depth.toFixed(2), pairs: v.n, fix: `Space ${Q(u)}'s pieces at least ${Math.ceil((v.depth + 0.3) * 10) / 10} m further apart, or make them smaller` })
}
