// A check, ported from prototype/engine/plan.js (compileSteps, step 5). The body is the prototype's; it reads the
// compile's state from ctx.
import type { Json } from '../../types'
import type { Ctx } from '../context'
import * as G from '../geom'
import { groundFeet, within } from '../shelter'
import { Q } from '../words'

export function* fences(ctx: Ctx): Generator<void, void, void> {
  const { issue, items, grid, stage, structs, fences, unitOf, ok, prototype } = ctx
  yield; stage('checks: fences')
  // structures across a fence line (a gate gap is the way through)
  // each fence piece asks the footprint grid what stands near it (not every structure against every fence)
  for (const fz of fences) {
    yield
    const across = new Set()
    let nP = 0
    for (const pf of fz.line) for (const e of ((++nP & 63) === 0 ? (yield, grid.near(pf.cx, pf.cz, Math.hypot(pf.hw, pf.hd) + 0.5)) : grid.near(pf.cx, pf.cz, Math.hypot(pf.hw, pf.hd) + 0.5))) {
      const r = items.get(e.tag); if (!r?.foots || r === fz || across.has(r) || ok(r.id, fz.id) || ok(unitOf(r), fz.id)) continue
      if (groundFeet(r, e.f).some((f) => G.overlapDepth(pf, f) > 0.02)) across.add(r)
    }
    for (const r of structs) if (across.has(r) && (prototype || !within(r, fz.line))) issue('overlap', r.id, `${Q(unitOf(r))} stands across fence ${Q(fz.id)}`, { ids: [unitOf(r), fz.id], fix: `Move ${Q(unitOf(r))} to one side of the fence` })
  }
  // declared containment must really contain
  for (const r of structs) { const h = r.it.inside || r.it.on; if (h) { const host = items.get(h); if (host?.foots && !r.foots.every((f: Json) => host.foots.some((hf: Json) => G.contains(hf, f)))) issue('overlap', r.id, `${Q(r.id)} is meant to be ${r.it.on ? 'on' : 'inside'} ${Q(h)} but sticks out`, { ids: [r.id, h] }) } }
}
