// Ported from prototype/engine/plan.js (compileSteps). The body is the prototype's; it reads the compile's state from ctx.
import type { Json } from '../../types'
import type { Ctx } from '../context'
import { Q } from '../words'

/** n pieces on a straight line from → to, facing one way (a row of stalls, a shop terrace). */
// eslint-disable-next-line require-yield -- a generator like the others, so compile runs every generator the same way
export function* lineRow(ctx: Ctx, it: Json): Generator<void, void, void> {
  const { issue, items, tooMany, resolveYaw, placeStructure } = ctx
  if (!Array.isArray(it.from) || !Array.isArray(it.to)) { issue('invalid_number', it.id, `${Q(it.id)}: a row needs from: [x, z] and to: [x, z]`); return }
  const [ax, az] = it.from, [bx, bz] = it.to, n = it.n || 2, [w, d] = it.size || [4, 3], yaw = resolveYaw(it, (ax + bx) / 2, (az + bz) / 2)
  if (tooMany(it, n, 'pieces')) return
  for (let k = 0; k < n; k++) { const t = (k + 0.5) / n; placeStructure({ kind: it.piece || 'stall', id: `${it.id}/${k}`, w, d, h: it.h, storeys: it.storeys }, ax + (bx - ax) * t, az + (bz - az) * t, yaw, { group: it.id }) }
  items.set(it.id, { id: it.id, kind: 'row', group: true, it })
}
