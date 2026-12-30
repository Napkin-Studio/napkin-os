// The two forms a plan comes in.
//   - The document's (plan_form 1, contracts/set-plan.schema.json): items, cameras and camera_paths are maps keyed by
//     id (schema ITEM_ID), each entry with a rank that orders it. This is what the web stores and patches.
//   - The build list (the prototype's form, and the red-team rows'): arrays in order, each item naming its own id,
//     each camera and move its own name.
// The engine builds from the build list. prepare (plan/validate.ts) turns the document's maps into it here, after
// canon: entries sorted by rank (then by key), the key becoming the item's id or the camera's and move's name, the
// rank dropped. A key the document's pattern refuses is left out with an error; an entry with no rank, or one that
// is not a rank, is warned about and put last (by key), so a slip in order never loses an item.

import { quote } from '../text/clean'
import type { Issue, Json } from '../types'
import { ITEM_ID, MAP_LIMITS, RANK } from './schema'

const LISTS = ['items', 'cameras', 'camera_paths'] as const
type ListKey = (typeof LISTS)[number]
const ID_RE = new RegExp(ITEM_ID), RANK_RE = new RegExp(RANK)
const isMap = (v: Json): boolean => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype && !Object.isFrozen(v)

/** Whether a plan (after canon) is in the document's form: any of its three lists is a map. */
export function isDocForm(plan: Json): boolean {
  return !!plan && typeof plan === 'object' && LISTS.some((k) => isMap(plan[k]))
}

const WHAT: Record<ListKey, { one: string; field: 'id' | 'name' }> = {
  items: { one: 'item', field: 'id' }, cameras: { one: 'camera', field: 'name' }, camera_paths: { one: 'camera move', field: 'name' },
}
/** Byte order, the order fractional ranks are made for (never the locale's). */
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const sortedCopy = (o: Record<string, Json>): Record<string, Json> => {
  const out: Record<string, Json> = {}
  for (const k of Object.keys(o).sort()) Object.defineProperty(out, k, { value: o[k], enumerable: true, writable: true, configurable: true })
  return out
}

/** One map as the build list, in rank order. Issues are pushed onto issues. */
export function mapToList(map: Record<string, Json>, what: ListKey, issues: Issue[]): Json[] {
  const { one, field } = WHAT[what], limit = MAP_LIMITS[what]
  const rows: { key: string; rank: string | null; v: Json }[] = []
  for (const key of Object.keys(map)) {
    const v = map[key]
    if (!ID_RE.test(key)) {
      issues.push({ check: 'invalid_field', id: key, level: 'error', msg: `${quote(key)}: an ${one === 'item' ? 'item' : one} id may use letters, digits and _ only (at most 64). It is left out`, fix: 'Rename it' })
      continue
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) { rows.push({ key, rank: null, v }); continue }
    const r = v.rank, rank = typeof r === 'string' && RANK_RE.test(r) ? r : null
    if (rank === null) issues.push({ check: 'invalid_field', id: key, level: 'warn', msg: `${quote(key)}: ${r == null ? 'has no rank' : `rank ${quote(typeof r === 'string' ? r : JSON.stringify(r) ?? String(r), 40)} is not a rank`}; it is put last` })
    rows.push({ key, rank, v })
  }
  rows.sort((a, b) => (a.rank === null ? 1 : 0) - (b.rank === null ? 1 : 0) || cmp(a.rank ?? '', b.rank ?? '') || cmp(a.key, b.key))
  if (rows.length > limit) {
    const over = rows.splice(limit)
    issues.push({ check: 'too_many', id: what, level: 'error', msg: `The plan has ${(rows.length + over.length).toLocaleString('en')} ${one}s; the most is ${limit.toLocaleString('en')}. The last ${over.length.toLocaleString('en')} are left out`, ids: over.slice(0, 200).map((x) => x.key), count: over.length })
  }
  return rows.map(({ key, v }) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v
    const o: Record<string, Json> = {}
    for (const k of Object.keys(v)) if (k !== 'rank' && k !== field) Object.defineProperty(o, k, { value: v[k], enumerable: true, writable: true, configurable: true })
    if (what === 'items' && v.id !== undefined && v.id !== key) issues.push({ check: 'invalid_field', id: key, level: 'warn', msg: `${quote(key)}: id ${quote(String(v.id), 40)} is not its key; an item's id is its key, so it is ignored` })
    o[field] = key
    return sortedCopy(o)
  })
}

/** Turn a document-form plan (after canon) into the build list, in place. */
export function toBuildList(plan: Record<string, Json>, issues: Issue[]): void {
  for (const k of LISTS) if (isMap(plan[k])) plan[k] = mapToList(plan[k], k, issues)
}
