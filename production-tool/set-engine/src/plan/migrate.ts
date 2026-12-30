// Moving a plan to the engine's current form, once, on open (schema.ts FORMS). Form 0 is the prototype's build list
// (items, cameras and moves as arrays, each naming its own id or name); form 1 is the document's (maps keyed by id,
// ordered by rank). migrate() takes either and returns form 1, with the map of every id it had to change: a key must
// match the document's pattern (ITEM_ID), so other characters become _, it is cut to 64, an item with no id is named
// after its kind, and a clash gets _2, _3… Every reference to a changed id is rewritten (placement, rows, gaps,
// faces, a camera riding a wheel, a move's camera).
import type { Json } from '../types'
import { isDocForm } from './form'
import { FORMS, ITEM_ID } from './schema'

const ID_RE = new RegExp(ITEM_ID)
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
/** The i-th rank, in byte order: a0…az, then b00…bzz, then c000… (the fractional-index keys the web makes). */
export function rankAt(i: number): string {
  for (let len = 1, head = 97; len <= 8; len++, head++) {
    const n = DIGITS.length ** len
    if (i < n) { let s = ''; for (let k = 0; k < len; k++) { s = DIGITS[i % 62] + s; i = Math.floor(i / 62) } return String.fromCharCode(head) + s }
    i -= n
  }
  throw new Error('too many entries to rank')
}
const safe = (s: string): string => s.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 64) || '_'
function namer(taken: Iterable<string> = []): (want: string) => string {
  // ids that already fit keep their names; the others are fitted round them
  const reserved = new Set<string>(taken), used = new Set<string>(taken), mine = new Set<string>()
  return (want) => {
    if (ID_RE.test(want) && reserved.has(want) && !mine.has(want)) { mine.add(want); return want }
    let id = ID_RE.test(want) ? want : safe(want), k = 1
    while (used.has(id)) { k++; const tail = `_${k}`; id = safe(want).slice(0, 64 - tail.length) + tail }
    used.add(id); return id
  }
}
const isObj = (v: Json): boolean => !!v && typeof v === 'object' && !Array.isArray(v)

export interface Migrated {
  plan: Json
  /** Every id (or camera or move name) that changed: old → new, by list. */
  ids: { items: Record<string, string>; cameras: Record<string, string>; camera_paths: Record<string, string> }
  /** The form the plan is now in, for the set to store (`engine: { plan_form, kit }`). */
  engine: { plan_form: number; kit: number }
}
/** Any plan in the document's form. A plan already in it is returned as it is. */
export function migrate(plan0: Json): Migrated {
  const ids: Migrated['ids'] = { items: {}, cameras: {}, camera_paths: {} }
  if (!isObj(plan0) || isDocForm(plan0)) return { plan: plan0, ids, engine: { ...FORMS } }
  const plan = structuredClone(plan0)
  // items: their new keys first, so every reference can be rewritten
  const list: Json[] = Array.isArray(plan.items) ? plan.items : [], keys: (string | null)[] = []
  const name = namer(list.filter((it) => isObj(it) && typeof it.id === 'string' && ID_RE.test(it.id)).map((it) => it.id))
  let unnamed = 0
  for (const it of list) {
    if (!isObj(it)) { keys.push(null); continue }
    const want = typeof it.id === 'string' && it.id ? it.id : `${typeof it.kind === 'string' ? it.kind : 'item'}_${++unnamed}`
    const key = name(want); keys.push(key)
    if (typeof it.id === 'string' && it.id && key !== it.id && !(it.id in ids.items)) ids.items[it.id] = key
  }
  // (a reference is an id, then a part, :aisle0, or a slot, .top; the prototype's ids could hold : themselves, so the
  //  longest root that names an item wins)
  const re = (v: Json): Json => {
    if (typeof v !== 'string') return v
    const dot = v.indexOf('.'), a = dot < 0 ? v : v.slice(0, dot)
    if (a in ids.items) return ids.items[a] + v.slice(a.length)
    const m = /^([^.:]+)/.exec(v)
    return m && m[1] in ids.items ? ids.items[m[1]] + v.slice(m[1].length) : v
  }
  const items: Record<string, Json> = {}
  list.forEach((it, i) => {
    const key = keys[i]; if (key == null) return
    const { id: _id, ...rest } = it
    for (const f of ['on', 'attach', 'hang', 'from_row', 'for', 'inside']) if (f in rest) rest[f] = re(rest[f])
    if ('along' in rest) rest.along = Array.isArray(rest.along) ? rest.along.map(re) : re(rest.along)
    if (isObj(rest.rel)) for (const d of Object.keys(rest.rel)) rest.rel[d] = re(rest.rel[d])
    if (isObj(rest.face)) { if (typeof rest.face.toward === 'string') rest.face.toward = re(rest.face.toward); if ('path' in rest.face) rest.face.path = re(rest.face.path) }
    else if (rest.kind === 'crowd_zone' && typeof rest.face === 'string') rest.face = re(rest.face)
    if (Array.isArray(rest.gaps)) rest.gaps = rest.gaps.map((g: Json) => (isObj(g) && typeof g.item === 'string' ? { ...g, item: re(g.item) } : g))
    items[key] = { rank: rankAt(i), ...rest }
  })
  plan.items = items
  // cameras and moves: keyed by their names
  const byName = (what: 'cameras' | 'camera_paths', fallback: string, fix: (o: Json) => void): void => {
    const L: Json[] = Array.isArray(plan[what]) ? plan[what] : [], nm = namer(L.filter((c) => isObj(c) && typeof c.name === 'string' && ID_RE.test(c.name)).map((c) => c.name)), out: Record<string, Json> = {}
    L.forEach((c, i) => {
      if (!isObj(c)) return
      const want = typeof c.name === 'string' && c.name ? c.name : `${fallback}_${i + 1}`, key = nm(want)
      if (key !== c.name && typeof c.name === 'string' && !(c.name in ids[what])) ids[what][c.name] = key
      const o = { rank: rankAt(i), ...c, name: key }; fix(o); out[key] = o
    })
    if (plan[what] != null) plan[what] = out
  }
  byName('cameras', 'camera', (c) => { if (typeof c.attach === 'string') c.attach = re(c.attach) })
  byName('camera_paths', 'move', (m) => { if (typeof m.camera === 'string' && m.camera in ids.cameras) m.camera = ids.cameras[m.camera] })
  plan.version ??= 0
  return { plan, ids, engine: { ...FORMS } }
}
