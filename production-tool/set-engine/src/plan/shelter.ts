// Tents as shelter: what a marquee holds, and what of an open canopy is really on the ground. A tent's footprint is
// its roof. What is wholly inside it (and lower than it) is in it, not in its way; an open-sided one (three or four
// sides at least half open) stands on its posts and any cloth left at its sides, and the rest of its edge is open.
// The prototype knew neither, so under the compile option `prototype` nothing here is asked.
import type { Json } from '../types'
import * as G from './geom'

/** How far through a tent's edge still counts as inside (m): the depth under which two footprints don't overlap. */
const SLACK = 0.05
const top = (r: Json): number => (r.y0 ?? 0) + r.h

/** Whether these footprints are all wholly inside tent t's. */
export const within = (t: Json, foots: readonly G.Foot[]): boolean =>
  t.kind === 'tent' && foots.length > 0 && foots.every((f) => t.foots.some((h: G.Foot) => G.contains(h, f, SLACK)))
/** Whether r fits under t's roof. A tent never does: a tent on a tent is two roofs in one place (say `inside` if it is meant). */
export const underRoof = (t: Json, r: Json): boolean => t.kind === 'tent' && r.kind !== 'tent' && top(r) <= top(t) + SLACK
/** Whether t holds r: r wholly inside it and under its roof. */
export const holds = (t: Json, r: Json): boolean => t !== r && within(t, r.foots) && underRoof(t, r)
/** What of a structure stands on the ground: an open canopy's posts, else its footprint. */
export const groundFeet = (r: Json, foot: G.Foot): readonly G.Foot[] => r.posts ?? [foot]

const COMPASS: Record<string, number> = { south: 0, north: Math.PI, east: Math.PI / 2, west: -Math.PI / 2 }
/** Whether a row being added should be square to its own line (issue #580: a row inside a tent is square to its line
 *  unless it says otherwise). True when it says neither `square` nor a `yaw` and both its ends are inside one tent
 *  that stands at its own `at`, turned by a `yaw` or a compass `face` (a tent placed from another item, or facing a
 *  point, is not read here). The engine never applies this to a row a plan already has: whoever adds the row asks. */
export function squareInTent(row: Json, items: Iterable<Json>): boolean {
  if (row?.kind !== 'row' || row.square != null || row.yaw != null || !Array.isArray(row.from) || !Array.isArray(row.to)) return false
  for (const t of items) {
    if (t?.kind !== 'tent' || !Array.isArray(t.at)) continue
    const yaw = Number.isFinite(t.yaw) ? t.yaw * Math.PI / 180 : t.face == null ? 0 : typeof t.face === 'string' && t.face in COMPASS ? COMPASS[t.face] : null
    if (yaw == null) continue
    const foot: G.Foot = { cx: t.at[0], cz: t.at[1], hw: (t.w ?? 12) / 2, hd: (t.d ?? 8) / 2, yaw }
    if (G.inBox(foot, row.from[0], row.from[1]) && G.inBox(foot, row.to[0], row.to[1])) return true
  }
  return false
}
