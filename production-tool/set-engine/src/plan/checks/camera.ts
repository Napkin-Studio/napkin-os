// A check, ported from prototype/engine/plan.js (compileSteps, step 5). The body is the prototype's; it reads the
// compile's state from ctx.
import type { Json } from '../../types'
import type { Ctx } from '../context'
import { Q, QL } from '../words'
import { poseMove, motionPeriod } from '../../kit/parts'
import { occlusion } from '../cameras'

export function* cameraShots(ctx: Ctx): Generator<void, void, void> {
  const { issue, siteMax, cams, treeList, stage, insideOf, movers, boxOf, Wm, partsNear, solids } = ctx
  for (const c of cams) {
    if (c.plan || c.attached) continue
    yield; stage('camera ' + c.name)
    const [x, y, z] = c.pos
    if (Math.hypot(x, z) > 3 * siteMax) { issue('out_of_site', c.name, `Camera ${Q(c.name)} is ${Math.round(Math.hypot(x, z))} m from the site`, { fix: 'Bring it closer' }); continue }
    if (y < 0) { issue('camera_inside', c.name, `Camera ${Q(c.name)} is under the ground (y ${y})`, { fix: 'Raise it' }); continue }
    const inside = insideOf(x, y, z)
    if (inside) { issue('camera_inside', c.name, `Camera ${Q(c.name)} is inside ${Q(inside.r.id)}`, { ids: [c.name, inside.r.id], fix: 'Move it out' }); continue }
    const lookD = Math.hypot(c.look[0] - x, c.look[1] - y, c.look[2] - z), withinC = Math.max(1, Math.min(12, lookD * 0.5))
    const occ = occlusion(c, [...solids, ...partsNear(x, z, withinC + 1)], treeList)
    if (y < 0.3 || occ.nearest < 0.3) issue('near_clip', c.name, y < 0.3 ? `Camera ${Q(c.name)} is at ground level (y ${y}): the ground clips` : `Camera ${Q(c.name)} is ${occ.nearest.toFixed(2)} m from ${Q(occ.nearestBy)}: it will clip`, { fix: 'Move it back' })
    if (occ.frac > 0.3) issue('camera_occluded', c.name, `${Math.round(occ.frac * 100)} % of camera ${Q(c.name)}'s view is blocked within ${occ.within} m (${QL(occ.by, 2)})${c.aspect ? '' : ', judged on a 16:9 frame because the camera names no aspect'}`, { ids: [c.name, ...occ.by], fix: c.aspect ? 'Move the camera or the obstruction' : 'Move the camera or the obstruction, or give the camera its aspect (9/16 for Reels)' })
    if (movers.length && occ.frac <= 0.3) {
      const look = Math.hypot(c.look[0] - x, c.look[1] - y, c.look[2] - z), within = Math.max(1, look * 0.5)
      const near = movers.filter((g: Json) => Math.hypot(g.piv[0] - x, g.piv[1] - y, g.piv[2] - z) - g.reach < within)
      if (near.length) {
        const TT = Math.min(240, Math.max(...near.map((g: Json) => motionPeriod(g.mv.motion)))), minP = Math.min(...near.map((g: Json) => motionPeriod(g.mv.motion)))
        const NS = Math.min(480, Math.max(24, Math.ceil(TT / (minP / 12)))), dt = TT / NS, fr = []; const who = new Set()
        for (let k = 0; k < NS; k++) {
          yield
          const posed = []; for (const g of near) for (const p of g.ps) { const b = boxOf(poseMove(g.mv, p.m, k * dt, Wm), g.r, p.prim === 'plane'); if (Math.hypot(b.cx - x, b.cz - z) - Math.hypot(b.hw, b.hd) < within) posed.push(b) }
          const o = occlusion(c, posed, [], { within }); fr.push(o.frac); if (o.frac > 0.3) o.by.forEach((b) => who.add(b))
        }
        const hit = fr.map((f) => f > 0.3), n = hit.filter(Boolean).length
        if (n) {
          const wins = []; for (let k = 0; k < NS; k++) if (hit[k]) { if (wins.length && wins[wins.length - 1][1] === +(k * dt).toFixed(2)) wins[wins.length - 1][1] = +((k + 1) * dt).toFixed(2); else wins.push([+(k * dt).toFixed(2), +((k + 1) * dt).toFixed(2)]) }
          const worst = Math.round(Math.max(...fr) * 100), whoL = QL([...who], 2)
          issue('camera_occluded', c.name, n === NS ? `${worst} % of camera ${Q(c.name)}'s view is blocked by ${whoL} as it moves, the whole time` : `Camera ${Q(c.name)}'s view is blocked by ${whoL} (up to ${worst} %) part of the time: t = ${wins.slice(0, 4).map(([a2, b2]) => `${a2}–${b2} s`).join(', ')}${wins.length > 4 ? ` and ${wins.length - 4} more` : ''} of every ${+TT.toFixed(1)} s`, { ids: [c.name, ...who], windows: wins, period: +TT.toFixed(2), share: +(n / NS).toFixed(2), fix: 'Move the camera, or time the shot outside those moments' })
        }
      }
    }
  }
}
