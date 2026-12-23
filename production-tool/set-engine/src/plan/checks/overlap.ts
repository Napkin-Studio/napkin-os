// A check, ported from prototype/engine/plan.js (compileSteps, step 5). The body is the prototype's; it reads the
// compile's state from ctx.
import type { Ctx } from '../context'
import type { Json } from '../../types'
import * as G from '../geom'
import { holds, underRoof, within } from '../shelter'
import { overlapFix } from './fixes'
import { Q } from '../words'

/** How deep two pieces are in each other's way, as tents see it: not at all when one holds the other; only on its
 *  posts and cloth when one is an open canopy the other fits under; else as their footprints overlap. */
function depthOf(a: Json, b: Json, fa: G.Foot, fb: G.Foot): number {
  if (holds(a, b) || holds(b, a)) return 0
  for (const [t, r, f] of [[a, b, fb], [b, a, fa]] as const) if (t.posts && underRoof(t, r)) return Math.max(...t.posts.map((p: G.Foot) => G.overlapDepth(p, f)))
  return G.overlapDepth(fa, fb)
}

export function* overlaps(ctx: Ctx): Generator<void, void, void> {
  const { issue, items, grid, stage, structs, unitOf, ok, mover, outsized, prototype, byId } = ctx
  // overlaps between structures (relations, declared hosts and overlap_ok are fine). One finding per pair of units.
  // candidates come from the footprint grid (not every pair), so a 2,000-stall plan stays fast. Two pieces of one
  // generated group (a grid whose pitch is narrower than its stalls) overlap too, and are reported on the group.
  const pairs = new Map(), inGroup = new Map(), tall = new Map(); let nPair = 0
  yield; stage('checks: overlaps')
  for (const a of structs) for (const fa of a.foots) {
    if ((++nPair & 255) === 0) yield
    for (const e of grid.near(fa.cx, fa.cz, Math.hypot(fa.hw, fa.hd) + 0.5)) {
      const b = items.get(e.tag); if (!b?.foots || b === a || a.id > b.id) continue
      const ua = unitOf(a), ub = unitOf(b), fb = e.f
      if (a.kind === 'existing' && b.kind === 'existing') continue   // two buildings that are already there are as they are
      if (a.it.overlap_ok || b.it.overlap_ok || a.it.inside === b.id || b.it.inside === a.id || ok(a.id, b.id) || ok(ua, ub)) continue
      const dep = prototype ? G.overlapDepth(fa, fb) : depthOf(a, b, fa, fb); if (!(dep > 0.05)) continue
      // wholly inside a tent and not held by it: it is taller than the roof (a tent in a tent is an
      // overlap like any other)
      const [t, r] = within(a, b.foots) ? [a, b] : [b, a]
      if (!prototype && ua !== ub && r.kind !== 'tent' && within(t, r.foots)) { const k = unitOf(r) + '|' + unitOf(t); if (!(tall.get(k)?.r.h >= r.h)) tall.set(k, { t, r }); continue }
      if (ua === ub) { if (!(inGroup.get(ua)?.depth >= dep)) inGroup.set(ua, { a: a.id, b: b.id, depth: dep, n: (inGroup.get(ua)?.n || 0) + 1 }); else inGroup.get(ua).n++; continue }
      const k = ua < ub ? ua + '|' + ub : ub + '|' + ua
      if (!(pairs.get(k)?.depth >= dep)) pairs.set(k, { a: ua < ub ? ua : ub, b: ua < ub ? ub : ua, depth: dep })
    }
  }
  for (const v of pairs.values()) {
    const m = mover(v.a, v.b), o = m === v.a ? v.b : v.a, fx = m ? overlapFix(ctx, m, o) : undefined
    // (the ordinary words are the prototype's; a stand part way through a marquee's wall comes in, not out)
    // (an existing building is nobody's to unpin: a person moves the other, or the building itself, by hand)
    const ex = [v.a, v.b].find((u) => byId.get(u)?.kind === 'existing')
    const fix = !m ? (ex ? `${Q(ex)} is an existing building and ${Q(ex === v.a ? v.b : v.a)} can't be moved by a fix: move one by hand` : `Both are pinned: unpin one to move it`)
      : outsized(m, o) ? (ex === o ? `${Q(o)} is an existing building: move ${Q(m)} by hand` : `Unpin ${Q(o)} to move it: ${Q(m)} is far bigger and stays where it is`)
      : fx?.into ? `Move ${Q(m)} ${fx.d.toFixed(1)} m so it stands inside ${Q(o)}` : `Move ${Q(m)} ${Math.ceil((v.depth + 0.3) * 10) / 10} m`
    issue('overlap', v.a, `${Q(v.a)} and ${Q(v.b)} overlap by ${v.depth.toFixed(2)} m`, { ids: [v.a, v.b], depth: +v.depth.toFixed(2), ...(fx?.patch && !outsized(m, o) ? { fix_patch: fx.patch } : {}), fix })
  }
  for (const { t, r } of tall.values()) issue('overlap', unitOf(r), `${Q(unitOf(r))} stands inside ${Q(unitOf(t))} but is taller than its roof (${(r.y0 + r.h).toFixed(1)} m against ${(t.y0 + t.h).toFixed(1)} m)`, { ids: [unitOf(r), unitOf(t)], fix: `Make ${Q(unitOf(r))} lower or ${Q(unitOf(t))} higher, or move it out` })
  for (const [u, v] of inGroup) issue('overlap', u, `Pieces of ${Q(u)} overlap each other: ${Q(v.a)} and ${Q(v.b)} by ${v.depth.toFixed(2)} m${v.n > 1 ? ` (${v.n} pairs)` : ''}`, { ids: [u, v.a, v.b], depth: +v.depth.toFixed(2), pairs: v.n, fix: `Space ${Q(u)}'s pieces at least ${Math.ceil((v.depth + 0.3) * 10) / 10} m further apart, or make them smaller` })
}
