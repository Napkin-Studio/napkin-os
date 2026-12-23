// Ported from prototype/engine/plan.js (compileSteps). The body is the prototype's; it reads the compile's state from ctx.
import type { Json } from '../../types'
import type { Ctx } from '../context'
import * as G from '../geom'
import { Q } from '../words'

/** A fence's gaps, each as { at, width }: a gate's gap ({ item }) is centred on its opening and reaches past the
 *  whole structure (an arch's legs stand outside its opening) by 0.3 m, and at least a metre past the opening. */
export function fenceGaps(ctx: Ctx, it: Json): Json {
  const { issue, items, byId } = ctx
  return (it.gaps || []).map((g: Json) => g.item ? (() => { const r = items.get(g.item)
  if (!r) { issue('unknown_ref', it.id, `${Q(it.id)}: the gap for ${Q(g.item)} is not made: ${byId.has(g.item) ? 'it was left out' : 'it is not in the plan'}`, { ids: [it.id, g.item], fix: 'Fix that item, or give the gap as { at, width }' }); return null }
  if (!r.opening) { issue('invalid_field', it.id, `${Q(it.id)}: the gap for ${Q(g.item)} is not made: a ${r.kind ?? 'thing'} has no opening to line up with (gates and arches do)`, { ids: [it.id, g.item], level: 'warn', fix: 'Give the gap as { at, width }' }); return null }
  const o = r.opening, ext = Math.max(0, ...(r.foots || []).flatMap((f: Json) => G.corners(f).map(([cx, cz]) => Math.hypot(cx - o.x, cz - o.z))))
  // the gate must stand on the fence's line: a gap cut where the fence isn't would be a gap in nothing
  const pts = Array.isArray(it.points) ? it.points : [], segs = pts.length < 2 ? [] : pts.slice(1).map((b: Json, i: Json) => [pts[i], b]).concat(it.loop && pts.length > 2 ? [[pts[pts.length - 1], pts[0]]] : [])
  const off = Math.min(Infinity, ...segs.map(([a, b]: Json) => { const ax = a[0], az = a[1], dx = b[0] - ax, dz = b[1] - az, L2 = dx * dx + dz * dz || 1, u = Math.max(0, Math.min(1, ((o.x - ax) * dx + (o.z - az) * dz) / L2)); return Math.hypot(o.x - ax - u * dx, o.z - az - u * dz) }))
  if (off > Math.max(1, o.width / 2)) { issue('invalid_field', it.id, `${Q(it.id)}: the gap for ${Q(g.item)} is not made: ${Q(g.item)} stands ${off.toFixed(1)} m off the fence's line`, { ids: [it.id, g.item], field: 'gaps', level: 'warn', fix: `Move ${Q(g.item)} onto the fence's line, or give the gap as { at, width }` }); return null }
  return { at: [o.x, o.z], width: Math.max(o.width + 2, 2 * (ext + 0.3)) } })() : g).filter(Boolean)
}
