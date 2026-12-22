// The compiler's numbers (prototype/engine/plan.js). Lengths in metres.
export { GEN_KINDS, RULE_KINDS } from './schema'

/** Which way a structure faces, as a yaw in radians. */
export const DIR: Record<string, number> = { south: 0, north: Math.PI, east: Math.PI / 2, west: -Math.PI / 2 }
/** An emergency lane on an outdoor site, and an aisle on a stand. */
export const FIRE_LANE = 4, STAND_AISLE = 1.2
/** How far either side of a tent's wall its opening must be clear, and the least clear width a doorway keeps. */
export const DOOR_CLEAR = 1, DOOR_MIN = 1.2
/** A gap is a lane only when it runs at least this far. */
export const LANE_RUN = 6
/** The clear circle round an eye-level camera. */
export const CAM_CLEAR = 1.6
/** How far people keep from a ride's sweep. */
export const SWEEP_MARGIN = 0.5
/** Bunting clears a path by this much (vehicles). */
export const BUNTING_CLEAR = 4
/** Pieces one item may make; parts the whole set may have (more for pinned items); parts one item or generator may make. */
export const MAX_PIECES = 20000, MAX_PARTS = 400000, MAX_PARTS_PINNED = 520000, ITEM_PARTS = 100000, GEN_PARTS = 250000
export const REL_DIRS = ['east_of', 'west_of', 'north_of', 'south_of'] as const
/** Builds one proposal check may use (each about one compile of the plan). */
export const MAX_PROPOSAL_BUILDS = 160
/** Sizes that must be above 0 (a count the kind lets be 0 may be 0). */
export const SIZE_KEYS = ['w', 'd', 'h', 'span', 'r', 'n', 'rows', 'cols', 'width', 'storeys', 'gondolas', 'a', 'thick', 'hub_h', 'arm', 'pivot_h', 'per_m2', 'count', 'every', 'panel']
