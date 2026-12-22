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
