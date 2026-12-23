// A check, ported from prototype/engine/plan.js (compileSteps, step 5). The body is the prototype's; it reads the
// compile's state from ctx.
import type { Json } from '../../types'
import type { Ctx } from '../context'
import * as G from '../geom'
import { groundFeet } from '../shelter'
import { Q, QL } from '../words'

export function* entrances(ctx: Ctx): Generator<void, void, void> {
  const { issue, stage, structs, unitOf, paths } = ctx
  yield; stage('checks: entrances')
  // entrances: the way in must be clear for 25 m and must meet a path
  for (const r of structs) if (r.it.entrance && r.opening) {
    const o = r.opening, inward = r.it.inward ?? -1, dx = Math.sin(o.yaw) * inward, dz = Math.cos(o.yaw) * inward
    const lane = { cx: o.x + dx * 13, cz: o.z + dz * 13, hw: o.width * 0.35, hd: 12, yaw: o.yaw }
    const blockers = [...new Set(structs.filter((s: Json) => s !== r && s.foots.some((f: Json) => groundFeet(s, f).some((g) => G.overlapDepth(g, lane) > 0.1))).map(unitOf))]
    if (blockers.length) issue('entrance_blocked', r.id, `The way in through ${Q(r.id)} runs into ${QL(blockers)} within 25 m`, { ids: [r.id, ...blockers], fix: 'Leave a clear lane from the gate to a path' })
    const near = [...paths.values()].some((p) => G.nearestOnPath(p.S, o.x + dx * 4, o.z + dz * 4).d < p.width / 2 + 2)
    if (!near) issue('entrance_blocked', r.id, `No path starts at ${Q(r.id)}`, { ids: [r.id], fix: 'Start a path at the gate' })
  }
}
