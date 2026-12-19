// Ported from prototype/engine/plan.js (compileSteps). The body is the prototype's; it reads the compile's state from ctx.
import type { Json } from '../../types'
import type { Ctx } from '../context'
import * as G from '../geom'
import { Q } from '../words'

/** Banners hung along fences, every so many metres. */
export function* bannerRow(ctx: Ctx, it: Json): Generator<void, void, void> {
  const { P, issue, items, boxes, byId, tooMany, imageArt, arts } = ctx
  const cell = !boxes && arts && it.art ? (it.art.image ? imageArt(it.art, it.w || 3, it.h || 1.2, `${it.id}.art`) : arts.text(`${it.id}.art`, it.w || 3, it.h || 1.2, it.art)) : null
  P.sid = it.id; let n = 0
  for (const fid of [].concat(it.along)) { yield
    const f = byId.get(fid); if (!f) { issue('unknown_ref', it.id, `${Q(it.id)} hangs on ${Q(fid)}, which is not in the plan`); continue }
    if (!Array.isArray(f.points) || f.points.length < 2) continue
    const S = G.samplePath(f.loop ? [...f.points, f.points[0]] : f.points), L = S[S.length - 1].s
    if (tooMany(it, Math.floor(L / (it.every || 20)), 'banners')) return
    for (let s = (it.every || 20) / 2; s < L; s += it.every || 20) { const q = G.atLength(S, s); P.push(q.x, 0, q.z, Math.atan2(q.tx, q.tz) - Math.PI / 2); P.plane(it.w || 3, it.h || 1.2, 0, 0.6 + (it.h || 1.2) / 2, 0.06, 'surface', 0xffffff, cell); P.pop(); n++ }
  }
  items.set(it.id, { id: it.id, kind: 'banner_row', it, banners: n })
}
