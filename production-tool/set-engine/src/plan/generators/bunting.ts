// Ported from prototype/engine/plan.js (compileSteps). The body is the prototype's; it reads the compile's state from ctx.
import type { Json } from '../../types'
import type { Ctx } from '../context'
import * as G from '../geom'
import * as K from '../../kit'
import { Q } from '../words'
import { raiseFix } from '../checks/fixes'
import { BUNTING_CLEAR } from '../constants'

/** Bunting: strings of little flags across a path, from the shops on one side to the other, every so many
 *  metres. Each string hangs from the fronts of the two shops it joins (or from posts) and sags in the middle;
 *  the lowest point has to clear the path by 4 m, or it's flagged. */
export function* bunting(ctx: Ctx, it: Json): Generator<void, void, void> {
  const { P, issue, items, boxes, tooMany, pathOf } = ctx
  const p = pathOf(it.along, it.id); if (!p) return; P.sid = it.id
  const L = p.S[p.S.length - 1].s, every = it.every || 8, top = it.h || 5.5, sag = it.sag ?? 0.6, cols = it.colors || [0xE41E2B, 0xffffff, 0xE41E2B, 0x1d1f24]
  if (tooMany(it, Math.floor(L / every), 'bunting strings')) return
  const row = it.from_row ? [...items.values()].filter((r) => r.group === it.from_row && r.along === p.id) : []
  let strings = 0, low = Infinity
  for (let s = (it.from ?? 0) + every / 2; s < (it.to ?? L); s += every) { yield
    const q = G.atLength(p.S, s), nx = -q.tz, nz = q.tx
    // ends: the nearest shop front on each side within 3 m along, else a post at the path edge
    const end = (side: Json) => {
      const r = row.filter((r) => Math.abs(r.slotS - s) < every * 0.6 && ((r.pos.x - q.x) * nx + (r.pos.z - q.z) * nz) * side > 0).sort((a, b) => Math.abs(a.slotS - s) - Math.abs(b.slotS - s))[0]
      const reach = r ? Math.abs((r.pos.x - q.x) * nx + (r.pos.z - q.z) * nz) - (r.it.d || 6) / 2 : p.width / 2 + 0.6
      return { x: q.x + nx * side * reach, z: q.z + nz * side * reach, y: r ? Math.min(top, r.h - 0.3) : top, post: !r }
    }
    const a = end(1), b = end(-1)
    for (const e of [a, b]) if (e.post && !boxes) { P.push(e.x, 0, e.z, 0); K.pole(P, e.y + 0.3, false); P.pop() }
    if (!boxes) K.buntingString(P, [a.x, a.y, a.z], [b.x, b.y, b.z], sag, cols, it.flag || 0.35)
    low = Math.min(low, Math.min(a.y, b.y) - sag - (it.flag || 0.35)); strings++
  }
  if (low < BUNTING_CLEAR) { const fp = raiseFix(ctx, it.id, top, low, BUNTING_CLEAR); issue('low_clearance', it.id, `${Q(it.id)} hangs down to ${low.toFixed(1)} m over path ${Q(p.id)}; ${BUNTING_CLEAR} m is needed for vehicles`, { ids: [it.id, p.id], fix: 'Raise it, or less sag', ...(fp ? { fix_patch: fp } : {}) }) }
  items.set(it.id, { id: it.id, kind: 'bunting', it, strings })
}
