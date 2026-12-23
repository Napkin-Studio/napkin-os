// Every item an item refers to (by id), and the hash the rules seed their random streams with. Ported from
// prototype/engine/plan.js.
import type { Json } from '../types'

/** The root id of every item an item names: what it is placed on, from or by, faces, queues for, or opens a gap for. */
export const REFS = (it: Json): string[] => [it.on, it.attach, it.hang, it.along, it.from_row, it.for, it.inside, it.face?.toward, it.face?.path, ...(it.rel ? Object.values(it.rel) : []), ...[].concat(it.along || []), ...(Array.isArray(it.gaps) ? it.gaps : []).map((g: Json) => g?.item)].filter((v): v is string => typeof v === 'string').map((v) => v.split(/[.:]/)[0])

/** FNV-1a of a string, as hex. */
export const fnv = (str: string): string => { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) } return (h >>> 0).toString(16) }

/** The engine's own copies of a plan (with unnamed pins named), which may use the reserved ids. */
export const OWN_COPIES = new WeakSet<object>()
