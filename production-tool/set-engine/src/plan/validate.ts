// The gate in front of the compiler. Everything Claude (or a person, or a pasted file) writes passes through here
// first. Each kind has a schema (plan/schema.ts): every field it may have, the type and range of each, and what it
// needs. A field the kind doesn't have, a value of the wrong type or out of range refuses its own item, never the
// scene: the item is left out with an error that names the field, and its siblings still build. Values are put in
// one form (colours as numbers, a sign's colours as #rrggbb, keys in a fixed order), so the same document always
// compiles to the same scene, however its JSON was written.
// Ported from prototype/engine/validate.js. The tables now live in schema.ts (the single source the JSON Schema is
// generated from); the messages, the order of the checks and what is left out are the prototype's. Two forms come
// in (plan/form.ts): the document's (items, cameras and moves as maps keyed by id, ordered by rank) and the
// prototype's build list (arrays, each entry naming its own id). Both leave here as the build list.

import { quote } from '../text/clean'
import type { Issue, Json } from '../types'
import { isDocForm, toBuildList } from './form'
import { polyArea, polyBounds, rot, simplePoly, type Pt } from './geom'
import { phaseIssues, readPhases } from './phases'
import {
  ASPECT_RANGE, CAMERA, CSS_NAMES, GENERATORS, ITEM_RULES, KEY, LIMITS, META, MOVE, MOVE_RULES, NEEDS, PIN_PARTS, PLACE,
  READ_LIMITS, SCHEMAS, SITE, STAND_MAX_SIDE, STRUCTURES, TOP as TOP_FIELDS,
} from './schema'
import type { Field, Need, ObjField } from './schema'

const C = LIMITS.coord

/** Deep-sort object keys (arrays keep their order: item order is the author's). A copy, field by field: a key
 *  like __proto__ stays a plain field (so the schema sees it and refuses it), nothing nested deeper than 40 levels
 *  is copied (it becomes TOO_DEEP, which every schema refuses), and a document of more than 8 M values stops there
 *  (TOO_BIG): no input can overflow the stack or hold the page. */
export const TOO_DEEP: Json = Object.freeze({ tooDeep: true })
export const TOO_BIG: Json = Object.freeze({ tooBig: true })
const { maxDepth: MAX_DEPTH, maxNodes: MAX_NODES, maxTotal: MAX_TOTAL, maxList: MAX_LIST } = READ_LIMITS
// the plan's lists (or maps) whose entries are each counted on their own: an item of 4 M values is refused alone,
// and the site, the cameras and the items after it are read as they are (the whole read still stops at MAX_TOTAL)
const OWN_BUDGET = new Set(['items', 'cameras', 'camera_paths'])
const plainObject = (v: unknown): v is Record<string, Json> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v))
const put = (o: Record<string, Json>, k: string, v: Json): void => { Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true }) }
const byKey = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

export function canon(v0: Json): Json { return drain(canonSteps(v0)) }
export function* canonSteps(v0: Json): Generator<void, Json, void> {
  let nodes = 0, total = 0, since = 0
  const top = plainObject(v0)
  const go = (v: Json, d: number): Json => {
    if (++nodes > MAX_NODES || ++total > MAX_TOTAL) return TOO_BIG
    if (v === null || typeof v !== 'object') return v
    if (d > MAX_DEPTH) return TOO_DEEP
    if (Array.isArray(v)) { if (v.length > MAX_LIST) return TOO_BIG; const a = new Array(v.length); for (let i = 0; i < v.length; i++) a[i] = go(v[i], d + 1); return a }
    const proto = Object.getPrototypeOf(v); if (proto !== Object.prototype && proto !== null) return v // a canvas, an image: as it is
    // plain values (an id, a kind, a number) are read before lists and objects, so when the budget runs out it is
    // on the big field, and the entry's id and kind are still read to name it
    const ks = Object.keys(v).sort(), small = ks.filter((k) => v[k] === null || typeof v[k] !== 'object'), rest = ks.filter((k) => v[k] !== null && typeof v[k] === 'object')
    const t: Record<string, Json> = {}; for (const k of small) put(t, k, go(v[k], d + 1)); for (const k of rest) put(t, k, go(v[k], d + 1))
    const o: Record<string, Json> = {}; for (const k of ks) put(o, k, t[k]); return o
  }
  if (!top) return go(v0, 0)
  // the document: the site and small fields first, then each list (or map) entry with a budget of its own
  const o: Record<string, Json> = {}
  const keys = Object.keys(v0).sort((a, b) => (Number(OWN_BUDGET.has(a)) - Number(OWN_BUDGET.has(b))) || byKey(a, b))
  for (const k of keys) {
    const v = v0[k]; nodes = 0
    if (OWN_BUDGET.has(k) && Array.isArray(v)) {
      total++; const a = new Array(v.length)
      for (let i = 0; i < v.length; i++) { const t0 = total; nodes = 1; a[i] = go(v[i], 2); if ((since += total - t0) > 150000) { since = 0; yield } }
      put(o, k, a)
    } else if (OWN_BUDGET.has(k) && plainObject(v)) {
      // the document's form: a map keyed by id; each entry still has a budget of its own
      total++; const m: Record<string, Json> = {}, ks = Object.keys(v).sort()
      if (ks.length > MAX_LIST) { put(o, k, TOO_BIG); continue }
      for (const id of ks) { const t0 = total; nodes = 1; put(m, id, go(v[id], 2)); if ((since += total - t0) > 150000) { since = 0; yield } }
      put(o, k, m)
    } else put(o, k, go(v, 1))
  }
  const out: Record<string, Json> = {}; for (const k of Object.keys(o).sort()) put(out, k, o[k]); return out
}
const own = (o: unknown, k: string): boolean => o != null && Object.prototype.hasOwnProperty.call(o, k)

// plan text in a message is always quoted (text/clean.ts quote): a value, a field name, an id, a camera's name
const safeJSON = (v: Json): string => { try { return JSON.stringify(v) ?? String(v) } catch { return '(unreadable)' } }
export const fmt = (v: Json): string => typeof v === 'string' ? quote(v, 40) : v === TOO_DEEP ? 'nested too deeply' : Array.isArray(v) || (v && typeof v === 'object') ? quote(safeJSON(v), 60) : String(v)
// a plain field path (w, art.face.text, points[2]) is shown as it is; anything else is quoted as plan text
// (only names the schema itself knows: a field the plan made up is the plan's own text, so it is quoted)
let KNOWN: Set<string> | null = null
const knownKeys = (): Set<string> => {
  if (KNOWN) return KNOWN
  const known = new Set<string>(['id', 'kind']), seen = new Set<object>()
  const walk = (o: Json, d: number): void => {
    if (!o || typeof o !== 'object' || seen.has(o) || d > 10) return
    seen.add(o)
    for (const [k, v] of Object.entries(o)) { if (v && typeof v === 'object' && 't' in (v as object)) known.add(k); walk(v, d + 1) }
  }
  // (as the prototype: the item tables, the camera and the move; not a move key's fields)
  walk([META, PLACE, STRUCTURES, GENERATORS, CAMERA, MOVE], 0)
  KNOWN = known; return known
}
export const P = (path: string | undefined): string => {
  const p = String(path || ''), m = /^[A-Za-z_][A-Za-z0-9_]{0,30}(\.[A-Za-z_][A-Za-z0-9_]{0,30}|\[\d{1,6}\]){0,8}$/.test(p)
  return m && p.split(/[.[\]]+/).filter((x) => x && !/^\d+$/.test(x)).every((x) => knownKeys().has(x)) ? p : quote(p || 'it', 80)
}
const nice = (n: number): string => (Math.abs(n) >= 1e4 ? n.toLocaleString('en') : String(n))

// the prototype's ids: any letter, mark or digit and _ - : [ ] (no . / #: they join an id to a slot or a piece).
// The document's keys are narrower (schema ITEM_ID, plan/form.ts); a build list keeps the prototype's.
const ID = /^[\p{L}\p{M}\p{N}_\-[\]:]{1,80}$/u
const REF = /^[\p{L}\p{M}\p{N}_\-[\]:]{1,80}(\.[\p{L}\p{M}\p{N}_\-[\]]{1,40})?$/u
const ATTACH = /^[\p{L}\p{M}\p{N}_\-[\]:]{1,80}\.gondola\[\d{1,3}\]$/u

/** What `pinned` means: false (or absent), true (everything but its look), or a list of what is locked. A value
 *  that is none of these ("true", 1, "yes") is read as true: an unclear pin locks, it never unlocks. */
export type Pin = boolean | string[]
export function pinOf(it: Json): Pin {
  const p = it?.pinned
  if (p == null || p === false) return false
  if (p === true) return true
  if (Array.isArray(p) && p.length && p.every((x) => (PIN_PARTS as readonly Json[]).includes(x))) return p as string[]
  return true
}

// ── needs (schema.ts Need) ──
const given = (o: Record<string, Json>, k: string): boolean => o[k] != null
const holds = (o: Record<string, Json>, c: { field: string; is?: string | boolean }): boolean => (c.is === undefined ? given(o, c.field) : o[c.field] === c.is)
/** The first need o fails, or null. */
export function unmet(needs: readonly Need[] | undefined, o: Record<string, Json>): string | null {
  for (const n of needs ?? []) {
    if ('all' in n) {
      if (n.when && !holds(o, n.when)) continue
      if (n.unless && holds(o, n.unless)) continue
      if (n.all.some((k) => !given(o, k))) return n.msg
    } else if ('any' in n) {
      if (!n.any.some((g) => g.every((k) => given(o, k)))) return n.msg
    } else if (given(o, n.notBoth[0]) && given(o, n.notBoth[1])) return n.msg
  }
  return null
}
// shapes whose needs are checked where the prototype checked them, with its own words: a rel at the item (after its
// kind's needs), a camera, a move and its keys, and the site, each in prepare
const OWN_NEEDS = new Set(['rel', 'camera', 'moveKey', 'move', 'site'])

let REFS_SEEN: [string, string][] | null = null // while one item is checked: every reference it makes ([field, id])
const unitHint = (u: string | undefined): string => (u === 'degrees' ? 'degrees' : u === 's' ? 'seconds' : 'metres')

export interface FieldError { check: string; msg: string; field: string; huge?: number }
export type Checked = { v: Json; e?: undefined } | { e: FieldError; v?: undefined }

/** Check v against sch. Returns { v } (the value in its one form) or { e: { check, msg, huge? } }. */
export function check(v: Json, sch: Field, path: string): Checked {
  const bad = (msg: string, ck = 'invalid_number', extra?: { huge: number }): Checked => ({ e: { check: ck, msg, field: path, ...extra } })
  if (v === TOO_DEEP || v === TOO_BIG) return bad(`${P(path)} is ${v === TOO_DEEP ? 'nested too deeply' : 'too big to read'}`, 'invalid_field')
  const Pp = P(path)
  switch (sch.t) {
    case 'num': {
      if (typeof v !== 'number') {
        const m = typeof v === 'string' && /^\s*(-?[\d.]+(?:e-?\d+)?)\s*(m|mm|cm|metres?|meters?|s|secs?|seconds?|°|deg|degrees)?\s*$/i.exec(v)
        return bad(`${Pp} = ${fmt(v)} must be a plain number${m ? ` (write ${m[1]}, in ${unitHint(sch.unit)})` : ''}`)
      }
      if (!Number.isFinite(v)) return bad(`${Pp} is ${v} (not a finite number)`, sch.size ? 'invalid_size' : 'invalid_number')
      if (sch.size) {
        const hi = sch.hi ?? C
        if (v <= 0) return bad(`${Pp} = ${v} must be a number above 0`, 'invalid_size')
        if (v > hi) return hi >= C ? bad(`${Pp} = ${v.toExponential(1)} m is beyond ${C / 1000} km: check the units`, 'invalid_size', { huge: v }) : bad(`${Pp} = ${nice(v)} m is more than ${nice(hi)} m`, 'invalid_size')
        if (sch.lo != null && v < sch.lo) return bad(`${Pp} = ${v} m is less than ${sch.lo} m`, 'invalid_size')
        return { v }
      }
      if (sch.count && !(Number.isInteger(v) && v >= (sch.lo as number) && v <= (sch.hi as number))) return bad(`${Pp} = ${nice(v)} must be a whole number from ${nice(sch.lo as number)} to ${nice(sch.hi as number)}`)
      if (sch.spacing && v < (sch.lo as number)) return bad(`${Pp} = ${v} m is closer than ${sch.lo} m: check the units`)
      if (sch.coord && Math.abs(v) > C) return bad(`${Pp} = ${v.toExponential(1)} is beyond ${C / 1000} km: check the units`)
      if ((sch.lo != null && v < sch.lo) || (sch.hi != null && v > sch.hi)) return bad(`${Pp} = ${nice(v)} must be from ${nice(sch.lo as number)} to ${nice(sch.hi as number)}${sch.unit ? ' ' + sch.unit : ''}`)
      return { v }
    }
    case 'bool': return typeof v === 'boolean' ? { v } : bad(`${Pp} = ${fmt(v)} must be true or false`)
    case 'null': return v === null ? { v } : bad(`${Pp} must be null`)
    // (a pattern is said to the JSON Schema; here the later checks of an attach or an aspect give the words)
    case 'str': return typeof v !== 'string' ? bad(`${Pp} = ${fmt(v)} must be text`) : v.length > sch.max ? bad(`${Pp} is ${v.length.toLocaleString('en')} characters (most is ${sch.max.toLocaleString('en')})`) : { v }
    case 'enum': return sch.vals.includes(v) ? { v } : bad(`${Pp} = ${fmt(v)} must be one of ${sch.vals.join(', ')}`)
    case 'ref': if (typeof v === 'string' && REF.test(v)) { REFS_SEEN?.push([path, v]); return { v } } return bad(`${Pp} = ${fmt(v)} must be an item id`)
    case 'color': case 'css': {
      let n: number | null = null
      if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xffffff) n = v
      else if (typeof v === 'string') {
        const m = /^\s*(?:#|0x)?([0-9a-f]{3}|[0-9a-f]{6})\s*$/i.exec(v)
        if (m) { const h = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1]; n = parseInt(h, 16) } else if (own(CSS_NAMES, v.trim().toLowerCase())) n = CSS_NAMES[v.trim().toLowerCase()]
      }
      if (n == null) return bad(`${Pp} = ${fmt(v)} must be a colour: "#E41E2B", 0xE41E2B or a colour name like "white"`)
      return { v: sch.t === 'color' ? n : '#' + n.toString(16).padStart(6, '0') }
    }
    case 'tuple': {
      const t0 = sch.ts[0] as Field & { coord?: true }
      if (!Array.isArray(v) || v.length !== sch.ts.length) return bad(`${Pp} must be ${sch.ts.length === 2 && t0.coord ? '[x, z] in metres' : sch.ts.length === 3 && t0.coord ? '[x, y, z] in metres' : `a list of ${sch.ts.length} numbers`}, got ${fmt(v)}`)
      const out: Json[] = []; for (let i = 0; i < v.length; i++) { const r = check(v[i], sch.ts[i], `${path}[${i}]`); if (r.e) return r; out.push(r.v) } return { v: out }
    }
    case 'list': {
      if (!Array.isArray(v)) return bad(`${Pp} must be a list, got ${fmt(v)}`)
      if (v.length < sch.min) return bad(`${Pp} needs at least ${sch.min} ${sch.of.t === 'tuple' && sch.of.ts.length === 2 ? 'points' : 'entries'}`)
      if (v.length > sch.max) return bad(`${Pp} has ${v.length.toLocaleString('en')} entries (most is ${sch.max.toLocaleString('en')})`)
      const out: Json[] = []; for (let i = 0; i < v.length; i++) { const r = check(v[i], sch.of, `${path}[${i}]`); if (r.e) return r; out.push(r.v) } return { v: out }
    }
    case 'obj': {
      const ks = Object.keys(sch.shape)
      if (!v || typeof v !== 'object' || Array.isArray(v)) return bad(`${Pp} must be { ${ks.slice(0, 4).join(', ')}${ks.length > 4 ? ', …' : ''} }, got ${fmt(v)}`)
      const out: Record<string, Json> = {}
      for (const k of Object.keys(v)) {
        if (!own(sch.shape, k)) return bad(`${P(path ? path + '.' + k : k)} is not a field here${didYouMean(k, ks)}`, 'invalid_field')
        if (v[k] === undefined) continue
        const r = check(v[k], sch.shape[k], path ? `${path}.${k}` : k); if (r.e) return r
        put(out, k, r.v)
      }
      if (!OWN_NEEDS.has(sch.def ?? '')) { const need = unmet(sch.needs, out); if (need) return bad(`${Pp} ${need}`) }
      return { v: out }
    }
    case 'keys': return { v }
    case 'pin': return { v: pinOf({ pinned: v }) }
    case 'any': {
      for (const a of sch.alts) { const r = check(v, a, path); if (!r.e) return r; if (sameShape(v, a)) return r }
      return bad(`${Pp} = ${fmt(v)} must be ${sch.what}`)
    }
  }
  return bad(`${Pp}: unknown type`)
}
// the alternative a value was clearly meant as (an object for an object): its own error is the useful one
const sameShape = (v: Json, a: Field): boolean => (a.t === 'obj' && v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).some((k) => own(a.shape, k))) ||
  (a.t === 'list' && Array.isArray(v) && v.length > 0 && Array.isArray(v[0]) === (a.of?.t === 'tuple'))
export function didYouMean(k: string, keys: readonly string[]): string {
  if (k.length > 40) return ''
  const d = (a: string, b: string): number => {
    const m = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)])
    for (let j = 1; j <= b.length; j++) m[0][j] = j
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    return m[a.length][b.length]
  }
  const best = keys.map((x) => [x, d(k, x)] as const).sort((a, b) => a[1] - b[1])[0]
  return best && best[1] <= Math.max(1, Math.floor(k.length / 3)) ? ` (did you mean ${best[0]}?)` : ''
}

// a build-list item names its own id and kind (in the document, the id is the key); the prototype's META held both
const LIST_META: Record<string, Field> = { id: { t: 'str', max: 80 }, kind: { t: 'str', max: 40 } }
const ITEM_SCHEMAS = new Map<string, Record<string, Field>>()
const itemSchema = (kind: string): Record<string, Field> | null => {
  if (!own(SCHEMAS, kind)) return null
  let s = ITEM_SCHEMAS.get(kind)
  if (!s) { s = { ...LIST_META, ...SCHEMAS[kind] }; ITEM_SCHEMAS.set(kind, s) }
  return s
}

export interface ItemProblem { check: string; msg: string; field?: string; huge?: number }
export type ItemResult = { item: Json; warn: string[]; refs: [string, string][]; problem?: undefined } | { problem: ItemProblem; item?: undefined; warn?: undefined; refs?: undefined }

/** Check one item against its kind's schema. Returns { item, warn } (its fields in one form) or { problem }.
 *  An unknown kind passes through untouched: the compiler says it has no such kit piece. */
export function checkItem(it: Json): ItemResult {
  const sch = itemSchema(it.kind); if (!sch) return { item: it, warn: [], refs: [] }
  const refs: [string, string][] = []
  REFS_SEEN = refs
  try { return checkItem0(it, sch, refs) } finally { REFS_SEEN = null }
}
const DIRS = ['east_of', 'west_of', 'north_of', 'south_of']
function checkItem0(it: Json, sch: Record<string, Field>, refs: [string, string][]): ItemResult {
  const out: Record<string, Json> = {}, warn: string[] = []
  for (const k of Object.keys(it)) {
    if (it[k] === undefined) continue
    if (!own(sch, k)) return { problem: { check: 'invalid_field', field: k, msg: `${P(k)} is not something a ${String(it.kind).replace(/_/g, ' ')} has${didYouMean(k, Object.keys(sch))}` } }
    if (sch[k].t === 'pin') {
      const p = pinOf(it); if (it[k] !== false && JSON.stringify(it[k]) !== JSON.stringify(p)) warn.push(`pinned = ${fmt(it[k])} should be true, false or a list like ["pos"]; it is read as true (locked)`)
      put(out, k, p); continue
    }
    const r = check(it[k], sch[k], k); if (r.e) return { problem: r.e }
    put(out, k, r.v)
  }
  if (out.id != null && !ID.test(out.id)) return { problem: { check: 'invalid_field', msg: `id ${fmt(out.id)} may use letters, digits, _ - : [ ] only (no spaces, dots or slashes)` } }
  const missing = unmet(NEEDS[it.kind], out)
  if (missing) return { problem: { check: 'invalid_number', msg: missing } }
  const { fields: [fr, fc], max } = ITEM_RULES.maxCells
  if ((out[fr] || 1) * (out[fc] || 1) > max) return { problem: { check: 'invalid_number', msg: `${out[fr]} × ${out[fc]} is more than ${max} cells` } }
  if (out.rel) {
    const dirs = Object.keys(out.rel).filter((k) => DIRS.includes(k))
    if (!dirs.length) return { problem: { check: 'invalid_number', msg: 'rel names no direction (east_of, west_of, north_of, south_of)' } }
    const need = unmet((SCHEMAS[it.kind].rel as ObjField).needs, out.rel)
    if (need) return { problem: { check: 'invalid_number', msg: need } }
  }
  if (it.kind === 'path' && out.closed != null) { if (out.loop == null) out.loop = out.closed; delete out.closed }
  if (it.kind === 'existing' && out.outline) {
    const o = outlineForm(out.outline, out.at, out.yaw); if ('msg' in o) return { problem: { check: 'invalid_size', field: 'outline', msg: o.msg } }
    put(out, 'outline', o.outline); if (!out.at) put(out, 'at', o.at)
  }
  return { item: out, warn, refs: refs.filter(([f]) => f !== 'id' && f !== 'kind') }
}

/** An existing building's outline in its stored form (schema.ts CANON outlineWithoutAt): its own frame, metres from
 *  `at`, turned by `yaw`. With no `at` the corners are site coordinates: `at` becomes the middle of their bounds and
 *  each corner is taken back by the yaw. Refused when it is not a simple polygon with some area. */
export function outlineForm(pts: Pt[], at: Pt | undefined, yawDeg: number | undefined): { outline: Pt[]; at: Pt } | { msg: string } {
  const P = pts.filter((p, i) => Math.hypot(p[0] - pts[(i + pts.length - 1) % pts.length][0], p[1] - pts[(i + pts.length - 1) % pts.length][1]) > 1e-6)
  if (P.length < 3) return { msg: 'outline needs at least 3 different corners' }
  if (!simplePoly(P)) return { msg: "outline's edges cross each other: give its corners in order round the building" }
  if (polyArea(P) < 0.01) return { msg: 'outline has no area: its corners are in a line' }
  if (at) return { outline: P, at }
  const b = polyBounds(P), mid: Pt = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], yaw = ((yawDeg ?? 0) * Math.PI) / 180
  const r6 = (v: number): number => Math.round(v * 1e6) / 1e6 || 0
  return { at: [r6(mid[0]), r6(mid[1])], outline: P.map(([x, z]) => { const [lx, lz] = rot(x - mid[0], z - mid[1], -yaw); return [r6(lx), r6(lz)] as Pt }) }
}

function aspectOf(a: Json): number | undefined {
  if (a == null) return undefined // no aspect: drawn at the output's own shape; checks assume 16:9 and say so
  if (typeof a === 'number') return a
  const m = typeof a === 'string' && /^\s*(\d+(?:\.\d+)?)\s*[:/x×]\s*(\d+(?:\.\d+)?)\s*$/.exec(a); return m ? +m[1] / +m[2] : NaN
}
/** The plan's own fields: the schema's TOP, the site and the three lists. */
const TOP = new Set(['name', 'version', 'site', 'items', 'cameras', 'camera_paths', 'phases', ...Object.keys(TOP_FIELDS)])
/** Fields of the document's set entity that a plan may carry along (the engine reads none of them; no warning). */
const SET_ENTITY = new Set(['engine', 'id', 'v', 'field_v', 'views', 'made_by'])

/** ids of the form unnamed[k] are the engine's own names for unnamed pinned items while pins are checked: a plan or
 *  a proposal can't use one, so nothing can pose as such a pin. (the engine's own copy is prepared with
 *  internal: true, which lets them through.) */
export const RESERVED_ID = /^unnamed\[\d+\]$/
export const drain = <T>(g: Generator<void, T, void>): T => { let r; while (!(r = g.next()).done); return r.value }

export interface Prepared {
  /** The build list: a canonical copy with bad items, cameras and moves left out. */
  plan: Json
  issues: Issue[]
  /** Every reference each item makes ([field, id]), by item. */
  refs: Map<Json, [string, string][]>
  /** Which form came in. */
  form: 'list' | 'document'
}
export function prepareInternal(raw: Json): Prepared { return drain(prepareSteps(raw, { internal: true })) }
export function prepare(raw: Json): Prepared { return drain(prepareSteps(raw)) }
/** prepare a step at a time (compile runs it so: no task holds the page however big the plan) */
export function* prepareSteps(raw: Json, { internal = false }: { internal?: boolean } = {}): Generator<void, Prepared, void> {
  const issues: Issue[] = []
  const err = (check: string, id: string, msg: string, fix?: string): void => { issues.push({ check, id, msg, level: 'error', ...(fix ? { fix } : {}) }) }
  const isObj = raw && typeof raw === 'object' && !Array.isArray(raw)
  const plan = yield* canonSteps(isObj ? raw : {})
  if (!isObj) err('invalid_site', 'site', `The plan must be an object with a site and items; got ${fmt(raw)}`, 'Send a plan')
  const form = isDocForm(plan) ? 'document' : 'list'
  for (const k of Object.keys(plan)) if (!TOP.has(k) && !(form === 'document' && SET_ENTITY.has(k))) issues.push({ check: 'invalid_field', id: k, level: 'warn', msg: `The plan has a field ${P(k)} that nothing reads${didYouMean(k, [...TOP])}: it is ignored` })
  if (plan.version != null && !(Number.isInteger(plan.version) && plan.version >= 0)) { err('invalid_number', 'version', `version = ${fmt(plan.version)} must be a whole number`); delete plan.version }
  // the site: both sides finite and sane, else a fallback that says so
  const s = plan.site && typeof plan.site === 'object' ? plan.site : {}, ok = (v: Json): boolean => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= LIMITS.siteMax
  const site = SITE.shape
  if (!ok(s.w) || !ok(s.d)) {
    const good = ok(s.w) ? s.w : ok(s.d) ? s.d : 200
    if (isObj) err('invalid_site', 'site', `The site ${unmet(SITE.needs, {})}; got w ${fmt(s.w)}, d ${fmt(s.d)}. Using ${good} × ${good} m until it's fixed`, 'Give the site both sides')
    plan.site = { w: good, d: good }
  } else plan.site = { w: s.w, d: s.d }
  // what the site is: an outdoor site (emergency lanes 4 m) or a stand at a show (aisles 1.2 m). Unsaid, a site 30 m
  // or less across is a stand. Any other field on the site is said and ignored.
  const uses = (site.use as { vals: readonly string[] }).vals
  if (s.use != null && !uses.includes(s.use)) err('invalid_field', 'site', `site.use = ${fmt(s.use)} must be "outdoor" or "stand"`, 'Fix site.use')
  plan.site.use = uses.includes(s.use) ? s.use : Math.max(plan.site.w, plan.site.d) <= STAND_MAX_SIDE ? 'stand' : 'outdoor'
  for (const k of Object.keys(s)) if (!own(site, k)) issues.push({ check: 'invalid_field', id: 'site', level: 'warn', msg: `The site has a field ${P(k)} that nothing reads: it is ignored` })
  // the document's maps become the build list, in rank order
  if (form === 'document') toBuildList(plan, issues)
  // items
  const items: Json[] = [], refsOf = new Map<Json, [string, string][]>(); let nItem = 0
  if (plan.items != null && !Array.isArray(plan.items)) err('invalid_number', 'items', 'items must be a list')
  for (const it of Array.isArray(plan.items) ? plan.items : []) {
    if (!it || typeof it !== 'object' || Array.isArray(it)) { err('invalid_number', 'item', `An item must be an object; got ${fmt(it)}`); continue }
    if (it.id != null && typeof it.id !== 'string') { err('invalid_number', 'item', `id ${fmt(it.id)} must be text`); continue }
    if ((++nItem & 63) === 0) yield
    const r = checkItem(it), id: string = it.id || String(it.kind).slice(0, 40)
    if (!internal && typeof it.id === 'string' && RESERVED_ID.test(it.id)) { err('invalid_field', id, `${quote(id)}: this id is kept for the engine (it names unnamed pinned items while pins are checked). It is left out`, 'Choose another id'); continue }
    if (r.problem) {
      const p = r.problem
      err(p.check, id, `${quote(id)}: ${p.msg}. It is left out`, p.check === 'invalid_field' ? 'Remove or rename that field' : 'Fix that field')
      if (p.huge && p.huge > Math.max(plan.site.w, plan.site.d)) issues.push({ check: 'out_of_site', id, level: 'warn', msg: `${quote(id)} would be ${Math.round(p.huge / 1000).toLocaleString('en')} km across: it can't stand on the ${plan.site.w} × ${plan.site.d} m site` })
      continue
    }
    for (const w of r.warn) issues.push({ check: 'invalid_field', id, level: 'warn', msg: `${quote(id)}: ${w}` })
    if (r.refs.length) refsOf.set(r.item, r.refs)
    items.push(r.item)
  }
  plan.items = items
  // build phases (plan/phases.ts): the list in order, in one form; what is wrong with it, or with an item's phases, is
  // a warning and never takes an item out. A plan that names none keeps none (the defaults are read, not written).
  {
    const ph = readPhases(plan.phases)
    for (const i of ph.issues) issues.push(i)
    if (ph.own) plan.phases = ph.list; else delete plan.phases
    if (ph.own || items.some((x) => x.phase_in != null || x.phase_out != null)) for (const i of phaseIssues(items, ph.list)) issues.push(i)
  }
  // cameras: each checked as a whole; a camera with a bad field is left out (the others still render)
  const cams: Json[] = [], names = new Set<string>()
  for (const c of Array.isArray(plan.cameras) ? plan.cameras : []) {
    const name = typeof c?.name === 'string' ? c.name.slice(0, 80) : c?.name == null ? 'camera' : String(c.name).slice(0, 80), Q = quote(name)
    const r = check(c, CAMERA, '')
    if (r.e) { const why = r.e.field === 'fov' ? `its field of view (${fmt(c.fov)}°) must be between 0 and 170°` : r.e.msg; err('invalid_camera', name, `Camera ${Q}: ${why}`, 'Fix the camera'); continue }
    const cc = r.v, asp = aspectOf(cc.aspect)
    if (asp !== undefined && !(Number.isFinite(asp) && asp >= ASPECT_RANGE.lo && asp <= ASPECT_RANGE.hi)) { err('invalid_camera', name, `Camera ${Q}: aspect ${fmt(c.aspect)} must be like 16/9, 9/16 or "4:5"`, 'Fix the aspect'); continue }
    if (cc.attach != null && !ATTACH.test(cc.attach)) { err('invalid_camera', name, `Camera ${Q}: attach = ${fmt(cc.attach)} must be like "wheel1.gondola[0]"`, 'Fix the camera'); continue }
    if (unmet(CAMERA.needs, cc)) { err('invalid_camera', name, `Camera ${Q} needs pos and look ([x, y, z] in metres${cc.attach ? ', relative to its gondola' : ''})`, 'Fix the camera'); continue }
    if (names.has(name)) { err('dup_id', name, `Two cameras are called ${Q}: the second is left out`, 'Rename one'); continue }
    names.add(name)
    if (asp === undefined) { delete cc.aspect; cams.push(cc) } else cams.push({ ...cc, aspect: asp })
  }
  plan.cameras = cams
  // camera moves: { name, keys } and nothing else; keys with finite, increasing times (seconds), positions in range,
  // and a sane length
  const paths: Json[] = [], moveNames = new Set<string>()
  for (const cp of Array.isArray(plan.camera_paths) ? plan.camera_paths : []) {
    const name = typeof cp?.name === 'string' ? cp.name.slice(0, 80) : cp?.name == null ? 'move' : String(cp.name).slice(0, 80), Q = quote(name)
    const shape = check(cp, MOVE, '')
    if (shape.e) { err('invalid_camera', name, `Camera move ${Q} can't be used: ${shape.e.msg}`, 'Fix the move'); continue }
    const keys = cp?.keys
    const kc = Array.isArray(keys) ? keys.map((k: Json, i: number) => check(k, KEY, `keys[${i}]`)) : []
    const ke = kc.find((r: Checked) => r.e)?.e
    const bad = !Array.isArray(keys) || keys.length < MOVE_RULES.minKeys ? 'needs at least two keys'
      : keys.length > MOVE_RULES.maxKeys ? `has ${keys.length} keys (most is ${MOVE_RULES.maxKeys})`
        : ke && /^keys\[\d+\]\.t$/.test(ke.field) ? `a key's time ${fmt(keys.find((k: Json) => !(typeof k?.t === 'number' && Number.isFinite(k.t) && k.t >= 0))?.t)} is not a time in seconds`
          : ke ? ke.msg
            : keys.some((k: Json) => !Array.isArray(k.pos)) ? 'a key has no [x, y, z] pos'
              : keys.some((k: Json) => typeof k.t !== 'number') ? 'a key has no time t'
                : keys.some((k: Json, i: number) => i && !(k.t > keys[i - 1].t)) ? 'its key times must go up'
                  : keys[keys.length - 1].t - keys[0].t > MOVE_RULES.maxSeconds ? `it lasts ${(keys[keys.length - 1].t - keys[0].t).toExponential(2)} s; a move is at most ${MOVE_RULES.maxSeconds} s (are the times in ms?)` : null
    if (bad) { err('invalid_camera', name, `Camera move ${Q} can't be used: ${bad}`, 'Fix the move'); continue }
    if (moveNames.has(name)) { err('dup_id', name, `Two camera moves are called ${Q}: the second is left out`, 'Rename one'); continue }
    moveNames.add(name)
    paths.push({ ...shape.v, name, keys: kc.map((r: Checked) => r.v) })
  }
  plan.camera_paths = paths
  return { plan, issues, refs: refsOf, form }
}
