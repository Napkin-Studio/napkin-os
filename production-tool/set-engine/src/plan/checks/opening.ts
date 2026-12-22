// A check (features/set-production-kit.clan, issue #579): a tent's own openings stay open. What stands inside a
// marquee is held by it (plan/shelter.ts), so a stand across its doorway raised nothing. Each opening of a walled
// tent is a strip DOOR_CLEAR either side of the wall; what stands in the strip takes its width from the doorway,
// and the opening is said when under DOOR_MIN of it is left in one piece, or more than half of it is taken.
// An open canopy has no doorway (its sides are open ground), and another tent or a deck is walked into or onto.
import type { Json } from '../../types'
import type { Ctx } from '../context'
import * as G from '../geom'
import { DOOR_MIN } from '../constants'
import { groundFeet } from '../shelter'
import { Q, QL } from '../words'

/** The most columns one opening is cut into (a 75 m side is read every 0.25 m). */
const COLUMNS = 300

export function* openings(ctx: Ctx): Generator<void, void, void> {
  const { issue, items, grid, stage, structs, unitOf, ok } = ctx
  const tents = structs.filter((r: Json) => r.doors?.length)
  if (!tents.length) return
  yield; stage('checks: openings')
  for (const t of tents) for (const door of t.doors as (G.Foot & { name: string; width: number })[]) {
    yield
    const by = new Map<string, G.Foot[]>()
    for (const e of grid.near(door.cx, door.cz, Math.hypot(door.hw, door.hd) + 0.5)) {
      const r = items.get(e.tag)
      if (!r?.foots || r === t || r.kind === 'tent' || r.info?.platform || r.info?.hung || (r.y0 ?? 0) >= 2.1 || ok(r.id, t.id) || ok(unitOf(r), t.id)) continue
      const feet = groundFeet(r, e.f).filter((g) => G.overlapDepth(g, door) > 0.05)
      if (feet.length) by.set(unitOf(r), [...(by.get(unitOf(r)) ?? []), ...feet])
    }
    if (!by.size) continue
    // read the doorway in columns across its width: a column is taken when anything stands in it at any depth
    const n = Math.min(COLUMNS, Math.max(1, Math.round(door.width / 0.1))), step = door.width / n, feet = [...by.values()].flat()
    let taken = 0, run = 0, clear = 0
    for (let i = 0; i < n; i++) {
      const lx = -door.hw + step * (i + 0.5); let hit = false
      for (let j = 0; j <= 4 && !hit; j++) { const [ox, oz] = G.rot(lx, -door.hd + (door.hd / 2) * j, door.yaw); hit = feet.some((g) => G.inBox(g, door.cx + ox, door.cz + oz)) }
      if (hit) { taken++; run = 0 } else { run++; clear = Math.max(clear, run) }
    }
    const left = clear * step
    if (!(left < Math.min(DOOR_MIN, door.width) - 0.01 || taken * step > door.width / 2)) continue
    const who = [...by.keys()]
    issue('opening_blocked', t.id, `${QL(who)} ${who.length > 1 ? 'stand' : 'stands'} in the ${door.name} opening of ${Q(t.id)}: ${left.toFixed(1)} m of its ${door.width.toFixed(1)} m is left clear`, { ids: [t.id, ...who], opening: door.name, clear: +left.toFixed(2), width: +door.width.toFixed(2), fix: `Move ${QL(who)} clear of the opening, or put the opening somewhere else` })
  }
}
