// What a proposal may change besides items (features/set-phases.clan; schema.ts PROPOSAL): the site's sides, a scale of
// everything about a point, the list of phases, and the cameras. Each is worked out and checked here, on the document's
// form, and applyProposal (plan/proposal.ts) applies what passes. Pure data: no three, no build.
//
// A scale is made of ordinary changes: every length and place an item says is found from its kind's own schema (a
// number in metres is a length, a pair of coordinates a place), so a new kind scales with no code here, and the item
// changes go through the same pin-checked path as any other (a pinned item keeps its place and size, and says so).

import { quote } from '../text/clean'
import type { Issue, Json } from '../types'
import { readPhase, spanOf } from './phases'
import type { Phase } from './phases'
import { rankAfter } from './rank'
import { ASPECT_RANGE, CAMERA, CAMERA_ATTACH, ITEM_ID, KEY, LIMITS, MAP_LIMITS, MOVE, PHASE_LIMITS, PROPOSAL, SCALE, SCHEMAS, SITE } from './schema'
import type { Field } from './schema'
import { check, unmet } from './validate'

const isMap = (v: Json): boolean => !!v && typeof v === 'object' && !Array.isArray(v)
const r2 = (n: number): number => Math.round(n * 100) / 100
const ID_RE = new RegExp(ITEM_ID), ATTACH_RE = new RegExp(CAMERA_ATTACH)
const same = (a: Json, b: Json): boolean => JSON.stringify(a) === JSON.stringify(b)
const refused = (id: string, msg: string, check0 = 'proposal_refused'): Issue => ({ check: check0, id, msg, level: 'error' })

// ── scale ──

export interface Scale { by: number; about: [number, number] }

/** A scale as written, in its one form, or why it can't be used. */
export function readScale(v: Json): { scale: Scale } | { why: string } {
  const r = check(v, SCALE, 'scale')
  if (r.e) return { why: r.e.msg }
  const need = unmet(SCALE.needs, r.v); if (need) return { why: `scale ${need}` }
  return { scale: { by: r.v.by, about: Array.isArray(r.v.about) ? [r.v.about[0], r.v.about[1]] : [0, 0] } }
}

const clamp = (v: number, f: { lo?: number; hi?: number; size?: true }): number => {
  const lo = f.size ? Math.max(f.lo ?? 0, 0.01) : f.lo ?? -LIMITS.coord, hi = f.hi ?? LIMITS.coord
  return Math.min(hi, Math.max(lo, v))
}
/** One value scaled, by its schema: a length (a number in metres, or a lone coordinate: an offset) is multiplied, an
 *  area by the square, a place ([x, z], and the first two of a tree ring's four) is moved about the point; an angle, a
 *  count, a fraction, a name and a colour stay. Every result stays in the field's own range. */
function scaled(v: Json, f: Field, s: Scale): Json {
  switch (f.t) {
    case 'num':
      if (typeof v !== 'number') return v
      if (f.unit === 'm²') return r2(clamp(v * s.by * s.by, f))
      if (f.unit === 'm' || f.coord) return r2(clamp(v * s.by, f))
      return v
    case 'tuple': {
      if (!Array.isArray(v) || v.length !== f.ts.length) return v
      const place = (f.ts.length === 2 || f.ts.length === 4) && f.ts[0].t === 'num' && !!f.ts[0].coord && f.ts[1].t === 'num' && !!f.ts[1].coord
      return v.map((x: Json, i: number) => (place && i < 2 && typeof x === 'number' ? r2(clamp(s.about[i] + (x - s.about[i]) * s.by, { lo: -LIMITS.coord, hi: LIMITS.coord })) : scaled(x, f.ts[i], s)))
    }
    case 'list': return Array.isArray(v) ? v.map((x: Json) => scaled(x, f.of, s)) : v
    case 'obj': {
      if (!isMap(v)) return v
      const out: Record<string, Json> = {}
      for (const k of Object.keys(v)) out[k] = k in f.shape ? scaled(v[k], f.shape[k], s) : v[k]
      return out
    }
    case 'any': {
      // the form the value was written in: a list for a list or a pair, an object for the object that has its fields
      const alt = f.alts.find((a) => (Array.isArray(v) ? a.t === 'tuple' || a.t === 'list' : isMap(v) ? a.t === 'obj' && Object.keys(v).some((k) => k in a.shape) : false))
      return alt ? scaled(v, alt, s) : v
    }
    default: return v
  }
}

/** The fields of one item that a scale changes: { field: new value }. */
export function scaleItem(it: Json, s: Scale): Record<string, Json> {
  const sch = SCHEMAS[it?.kind], out: Record<string, Json> = {}
  if (!sch) return out
  for (const k of Object.keys(it)) {
    if (!(k in sch) || it[k] == null) continue
    const v = scaled(it[k], sch[k], s)
    if (!same(v, it[k])) out[k] = v
  }
  return out
}

const v3 = (v: Json): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n))
/** The fields of one camera that a scale changes. A camera riding a wheel says its place from its gondola: those are
 *  lengths. */
export function scaleCamera(c: Json, s: Scale): Record<string, Json> {
  const out: Record<string, Json> = {}
  const pt = (p: [number, number, number], minY: number): [number, number, number] => (c.attach
    ? [r2(p[0] * s.by), r2(p[1] * s.by), r2(p[2] * s.by)]
    : [r2(s.about[0] + (p[0] - s.about[0]) * s.by), r2(Math.max(minY, p[1] * s.by)), r2(s.about[1] + (p[2] - s.about[1]) * s.by)])
  if (v3(c.pos)) out.pos = pt(c.pos, c.attach ? -LIMITS.coord : PROPOSAL.cameraMinY)
  if (v3(c.look)) out.look = pt(c.look, c.attach ? -LIMITS.coord : PROPOSAL.lookMinY)
  if (Array.isArray(c.at) && c.at.length === 2) out.at = [r2(s.about[0] + (c.at[0] - s.about[0]) * s.by), r2(s.about[1] + (c.at[1] - s.about[1]) * s.by)]
  if (typeof c.half === 'number') out.half = r2(Math.min(LIMITS.coord, c.half * s.by))
  for (const k of Object.keys(out)) if (same(out[k], c[k])) delete out[k]
  return out
}

/** The keys of one camera move after a scale (features/set-phases-more.clan): each key's pos and look as a free
 *  camera's (moved about the point, heights scaled, never under the ground). Null when nothing changes. */
export function scaleMove(m: Json, s: Scale): Json[] | null {
  if (!Array.isArray(m?.keys)) return null
  const keys = m.keys.map((k: Json) => (isMap(k) ? { ...k, ...scaleCamera({ pos: k.pos, look: k.look }, s) } : k))
  return same(keys, m.keys) ? null : keys
}

/** Everything a scale changes on a document-form plan: each item's fields, each camera's, each camera move's keys, and
 *  the site's sides. */
export function scaleChanges(plan: Json, s: Scale): { set: Record<string, Record<string, Json>>; cameras: Record<string, Record<string, Json>>; moves: Record<string, Record<string, Json>>; site: { w: number; d: number } } {
  const set: Record<string, Record<string, Json>> = {}, cameras: Record<string, Record<string, Json>> = {}, moves: Record<string, Record<string, Json>> = {}
  for (const [id, it] of Object.entries<Json>(isMap(plan?.items) ? plan.items : {})) { if (!isMap(it)) continue; const ch = scaleItem(it, s); if (Object.keys(ch).length) set[id] = ch }
  for (const [id, c] of Object.entries<Json>(isMap(plan?.cameras) ? plan.cameras : {})) { if (!isMap(c)) continue; const ch = scaleCamera(c, s); if (Object.keys(ch).length) cameras[id] = ch }
  for (const [id, m] of Object.entries<Json>(isMap(plan?.camera_paths) ? plan.camera_paths : {})) { if (!isMap(m)) continue; const keys = scaleMove(m, s); if (keys) moves[id] = { keys } }
  const side = (v: Json): number => r2(Math.min(LIMITS.siteMax, Math.max(1, (typeof v === 'number' && v > 0 ? v : 200) * s.by)))
  return { set, cameras, moves, site: { w: side(plan?.site?.w), d: side(plan?.site?.d) } }
}

/** The drawing under the plan after a scale: the same picture over the same ground, so a pixel is `by` times the
 *  metres and its middle moves about the point. Its turn, its pixels and how it is shown stay. */
export function scaleUnderlay(u: Json, s: Scale): Json {
  const out = { ...u }
  if (typeof u.m_per_px === 'number') out.m_per_px = Math.round(u.m_per_px * s.by * 1e6) / 1e6
  if (Array.isArray(u.at) && u.at.length === 2) out.at = [r2(s.about[0] + (u.at[0] - s.about[0]) * s.by), r2(s.about[1] + (u.at[1] - s.about[1]) * s.by)]
  if (isMap(u.cal) && typeof u.cal.m === 'number') out.cal = { ...u.cal, m: r2(u.cal.m * s.by) }
  return out
}

// ── the site ──

/** A proposal's site as written: the sides it changes, or why it can't be used. */
export function readSite(v: Json): { site: { w?: number; d?: number } } | { why: string } {
  if (!isMap(v)) return { why: 'site must be { w, d } in metres' }
  const out: { w?: number; d?: number } = {}
  for (const k of Object.keys(v)) {
    if (k !== 'w' && k !== 'd') return { why: `a proposal changes the site's w and d only; ${quote(k, 40)} is the person's to set` }
    const r = check(v[k], SITE.shape[k], `site.${k}`); if (r.e) return { why: r.e.msg }
    out[k] = r2(r.v)
  }
  if (out.w == null && out.d == null) return { why: 'site names no side (w, d)' }
  return { site: out }
}

// ── phases ──

/** A proposal's phases as written (the whole list, in order), or why it can't be used. `items`: the plan's items after
 *  the proposal's other changes; a phase one of them still names can't go. */
export function readPhaseList(v: Json, items: Json, cameras: Json = null): { phases: Phase[] } | { why: string } {
  if (!Array.isArray(v) || !v.length) return { why: 'phases must be the whole list of phases, in order, each { id, name }' }
  if (v.length > PHASE_LIMITS.max) return { why: `a set has at most ${PHASE_LIMITS.max} phases; the proposal names ${v.length}` }
  const list: Phase[] = [], seen = new Set<string>()
  for (const p of v) {
    const r = readPhase(p?.id, p); if ('why' in r) return { why: r.why }
    if (seen.has(r.phase.id)) return { why: `two phases have the id ${quote(r.phase.id)}` }
    seen.add(r.phase.id); list.push(r.phase)
  }
  const used = new Map<string, number>()
  for (const it of Object.values<Json>(isMap(items) ? items : {})) for (const f of ['phase_in', 'phase_out']) if (typeof it?.[f] === 'string' && !seen.has(it[f])) used.set(it[f], (used.get(it[f]) ?? 0) + 1)
  if (used.size) { const [id, n] = [...used][0]; return { why: `phase ${quote(id)} is still named by ${n} ${n === 1 ? 'item' : 'items'}: move them to another phase in the same proposal first` } }
  // a phase a shot shows can't go either (features/set-phases-more.clan)
  for (const [cid, c] of Object.entries<Json>(isMap(cameras) ? cameras : {})) if (typeof c?.phase === 'string' && !seen.has(c.phase)) return { why: `phase ${quote(c.phase)} is the phase the shot ${quote(cid)} shows: set that shot to another phase in the same proposal first` }
  return { phases: list }
}

/** The list as the document keeps it: a map keyed by id, ordered by rank. */
export function phaseMap(list: readonly Phase[]): Record<string, Json> {
  const out: Record<string, Json> = {}
  list.forEach(({ id, ...rest }, k) => { out[id] = { rank: rankAfter(null, k), ...rest } })
  return out
}

/** Whether an item's phases would leave it standing in no phase, or name a phase the list does not have. */
export function phaseProblem(it: Json, phases: readonly Phase[]): string | null {
  for (const f of ['phase_in', 'phase_out']) if (it[f] != null && !phases.some((p) => p.id === it[f])) return `the set has no phase ${quote(String(it[f]), 40)} (its phases are ${phases.map((p) => p.id).join(', ')})`
  const [a, b] = spanOf(it, phases)
  return b <= a ? 'it would come out before, or when, it goes in' : null
}

// ── cameras ──

export interface CameraOps { set: Record<string, Record<string, Json>>; add: Json[]; remove: string[]; why: Record<string, string> }

/** A camera as the plan would keep it, or why not: its fields by the schema, its aspect a value in range, its attach a
 *  gondola, pos and look given unless it is the plan view (plan/validate.ts says the same of a stored camera). A camera
 *  that stands free is kept on the site as the web's own are (set/views/shots.ts): never under cameraMinY, and what it
 *  looks at never under the ground. */
export function readCamera(c: Json, phases?: readonly Phase[]): { cam: Json } | { why: string } {
  const r = check(c, CAMERA, ''); if (r.e) return { why: r.e.msg }
  const cc = r.v
  // the phase a shot shows must be one of the set's (features/set-phases-more.clan)
  if (phases && cc.phase != null && !phases.some((p) => p.id === cc.phase)) return { why: `the set has no phase ${quote(String(cc.phase), 40)} (its phases are ${phases.map((p) => p.id).join(', ')})` }
  if (cc.aspect != null) {
    const m = typeof cc.aspect === 'string' ? /^\s*(\d+(?:\.\d+)?)\s*[:/x×]\s*(\d+(?:\.\d+)?)\s*$/.exec(cc.aspect) : null
    const a = typeof cc.aspect === 'number' ? cc.aspect : m ? +m[1] / +m[2] : NaN
    if (!(Number.isFinite(a) && a >= ASPECT_RANGE.lo && a <= ASPECT_RANGE.hi)) return { why: 'its aspect must be like 16/9, 9/16 or "4:5"' }
  }
  if (cc.attach != null && !ATTACH_RE.test(cc.attach)) return { why: 'attach must be like "wheel1.gondola[0]"' }
  if (unmet(CAMERA.needs, cc)) return { why: 'it needs pos and look ([x, y, z] in metres)' }
  if (!cc.attach && !cc.plan) {
    if (v3(cc.pos) && cc.pos[1] < PROPOSAL.cameraMinY) cc.pos = [cc.pos[0], PROPOSAL.cameraMinY, cc.pos[2]]
    if (v3(cc.look) && cc.look[1] < PROPOSAL.lookMinY) cc.look = [cc.look[0], PROPOSAL.lookMinY, cc.look[2]]
    if (v3(cc.pos) && v3(cc.look) && Math.hypot(cc.pos[0] - cc.look[0], cc.pos[1] - cc.look[1], cc.pos[2] - cc.look[2]) < 1e-3) return { why: 'it looks at the very point it stands on' }
  }
  return { cam: cc }
}

/** A proposal's camera changes applied to the document's cameras: each kept change, the cameras after them, and every
 *  refusal. A change is checked on the camera it leaves (readCamera); an added camera gets a rank after the last. */
export function applyCameraOps(cameras0: Json, ops: Json, phases?: readonly Phase[]): { cameras: Record<string, Json>; kept: CameraOps; issues: Issue[] } {
  const cameras: Record<string, Json> = structuredClone(isMap(cameras0) ? cameras0 : {}), issues: Issue[] = []
  const kept: CameraOps = { set: {}, add: [], remove: [], why: {} }
  const none = { cameras, kept, issues }
  if (!isMap(ops)) { issues.push(refused('cameras', 'cameras must be { set, add, remove }: no camera was changed')); return none }
  const bad = ops.set != null && !isMap(ops.set) ? 'set must be { id: { field: value } }' : ops.add != null && !Array.isArray(ops.add) ? 'add must be a list of cameras' : ops.remove != null && !Array.isArray(ops.remove) ? 'remove must be a list of ids' : null
  if (bad) { issues.push(refused('cameras', `The camera changes can't be read: ${bad}. No camera was changed`)); return none }
  const Q = (id: Json): string => quote(String(id), 40)
  for (const id of ops.remove || []) {
    if (typeof id !== 'string' || !cameras[id]) { issues.push(refused(String(id).slice(0, 80), `No camera ${Q(id)}`, 'unknown_ref')); continue }
    delete cameras[id]; kept.remove.push(id)
  }
  for (const [id, ch0] of Object.entries<Json>(ops.set || {})) {
    if (kept.remove.includes(id)) continue
    const was = cameras[id]
    if (!was) { issues.push(refused(id, `No camera ${Q(id)}`, 'unknown_ref')); continue }
    if (!isMap(ch0)) { issues.push(refused(id, `Camera ${Q(id)}: a change must be { field: value }`)); continue }
    const ch: Record<string, Json> = { ...ch0 }
    for (const k of PROPOSAL.cameraNotSettable) if (k in ch) { issues.push(refused(id, `Camera ${Q(id)}: its order is the person's; the change to ${k} was refused`)); delete ch[k] }
    const { rank, ...rest } = was
    const next: Record<string, Json> = { ...rest }
    for (const [k, v] of Object.entries(ch)) { if (v === null) delete next[k]; else next[k] = structuredClone(v) }
    const r = readCamera(next, phases)
    if ('why' in r) { issues.push(refused(id, `Camera ${Q(id)}: the change to ${Object.keys(ch).join(', ')} was refused (${r.why})`, 'invalid_camera')); continue }
    // what was kept is what the camera now says (a look-at brought up to the ground is the value kept)
    const made: Record<string, Json> = {}
    for (const k of Object.keys(ch)) made[k] = k in r.cam ? r.cam[k] : null
    for (const k of Object.keys(made)) if (same(made[k], was[k] ?? null)) delete made[k]
    if (!Object.keys(made).length) continue
    cameras[id] = { ...(rank !== undefined ? { rank } : {}), ...r.cam }
    kept.set[id] = made
  }
  const ranks = (): string | null => { const all = Object.values<Json>(cameras).map((c) => (typeof c?.rank === 'string' ? c.rank : null)).filter((x): x is string => !!x).sort(); return all.length ? all[all.length - 1] : null }
  const last = ranks(); let k = 0
  for (const a0 of ops.add || []) {
    if (!isMap(a0)) { issues.push(refused('cameras', 'An added camera must be an object')); continue }
    const { id, rank: _rank, ...rest } = a0
    if (typeof id !== 'string' || !ID_RE.test(id)) { issues.push(refused(typeof id === 'string' ? id.slice(0, 80) : 'cameras', 'An added camera needs an id of letters, digits and _ (at most 64)')); continue }
    if (cameras[id]) { issues.push(refused(id, `A camera called ${Q(id)} already exists: the new one was refused`, 'dup_id')); continue }
    if (Object.keys(cameras).length >= MAP_LIMITS.cameras) { issues.push(refused(id, `A set has at most ${MAP_LIMITS.cameras} cameras: ${Q(id)} was refused`, 'too_many')); continue }
    const r = readCamera(rest, phases)
    if ('why' in r) { issues.push(refused(id, `Camera ${Q(id)} was refused: ${r.why}`, 'invalid_camera')); continue }
    cameras[id] = { rank: rankAfter(last, k++), ...r.cam }
    kept.add.push({ id, ...r.cam })
  }
  const named = new Set([...Object.keys(kept.set), ...kept.add.map((a) => a.id), ...kept.remove])
  for (const [id, text] of Object.entries<Json>(isMap(ops.why) ? ops.why : {})) if (named.has(id) && typeof text === 'string' && text.trim()) kept.why[id] = text.slice(0, PROPOSAL.whyChars)
  return { cameras, kept, issues }
}

/** How many camera changes were kept. */
export const cameraCount = (c: CameraOps | undefined): number => (c ? Object.keys(c.set).length + c.add.length + c.remove.length : 0)

// ── camera moves (features/set-phases-more.clan) ──

export interface MoveOps { set: Record<string, Record<string, Json>>; add: Json[]; remove: string[]; why: Record<string, string> }

/** A camera move as the plan would keep it, or why not: its fields by the schema, the camera it is for one of
 *  `cameras`, at least two keys, at most `maxKeys`, times going up, at most `maxSeconds` long. A key under the ground
 *  is brought up (pos to cameraMinY, look to lookMinY), as a camera is: what the checks sweep is then the move kept. */
export function readMove(m: Json, cameras: ReadonlySet<string>, lim: { maxKeys: number; maxSeconds: number } = { maxKeys: PROPOSAL.moveKeys, maxSeconds: PROPOSAL.moveSeconds }): { move: Json } | { why: string } {
  const r = check(m, MOVE, ''); if (r.e) return { why: r.e.msg }
  const mm = r.v
  if (typeof mm.camera !== 'string' || !ID_RE.test(mm.camera)) return { why: 'it must name the camera (shot) it is for' }
  if (!cameras.has(mm.camera)) return { why: `the set has no camera ${quote(mm.camera, 40)}` }
  const keys = Array.isArray(mm.keys) ? mm.keys : null
  if (!keys || keys.length < 2) return { why: 'it needs at least two keys' }
  if (keys.length > lim.maxKeys) return { why: `it has ${keys.length} keys; a proposed move has at most ${lim.maxKeys}` }
  const out: Json[] = []
  for (let i = 0; i < keys.length; i++) {
    const k = check(keys[i], KEY, `keys[${i}]`); if (k.e) return { why: k.e.msg }
    if (unmet(KEY.needs, k.v)) return { why: `key ${i + 1} needs a time t and a pos [x, y, z]` }
    if (i && !(k.v.t > out[i - 1].t)) return { why: 'its key times must go up' }
    const key = { ...k.v }
    if (v3(key.pos) && key.pos[1] < PROPOSAL.cameraMinY) key.pos = [key.pos[0], PROPOSAL.cameraMinY, key.pos[2]]
    if (v3(key.look) && key.look[1] < PROPOSAL.lookMinY) key.look = [key.look[0], PROPOSAL.lookMinY, key.look[2]]
    out.push(key)
  }
  const len = out[out.length - 1].t - out[0].t
  if (len > lim.maxSeconds) return { why: `it lasts ${r2(len)} s; a proposed move lasts at most ${lim.maxSeconds} s` }
  return { move: { ...mm, keys: out } }
}

/** A proposal's camera move changes applied to the document's moves: each kept change, the moves after them, and every
 *  refusal. `cameras`: the ids of the cameras the plan has once the proposal's camera changes are made; `gone`: the
 *  cameras the proposal removed, whose moves go too (removed with a why), so a shot taken out never leaves its move
 *  behind. A stored move that names no camera of the set is left as it is. */
export function applyMoveOps(moves0: Json, cameras: ReadonlySet<string>, ops: Json, gone: ReadonlySet<string> = new Set()): { moves: Record<string, Json>; kept: MoveOps; issues: Issue[] } {
  const moves: Record<string, Json> = structuredClone(isMap(moves0) ? moves0 : {}), issues: Issue[] = []
  const kept: MoveOps = { set: {}, add: [], remove: [], why: {} }
  const Q = (id: Json): string => quote(String(id), 40)
  // the moves of a camera that is gone
  for (const [id, m] of Object.entries<Json>(moves)) if (typeof m?.camera === 'string' && gone.has(m.camera)) { delete moves[id]; kept.remove.push(id); kept.why[id] = 'Its shot was taken out, so its move goes with it.' }
  if (ops == null) return { moves, kept, issues }
  if (!isMap(ops)) { issues.push(refused('moves', 'moves must be { set, add, remove }: no camera move was changed')); return { moves, kept, issues } }
  const bad = ops.set != null && !isMap(ops.set) ? 'set must be { id: { field: value } }' : ops.add != null && !Array.isArray(ops.add) ? 'add must be a list of moves' : ops.remove != null && !Array.isArray(ops.remove) ? 'remove must be a list of ids' : null
  if (bad) { issues.push(refused('moves', `The camera move changes can't be read: ${bad}. No move was changed`)); return { moves, kept, issues } }
  for (const id of ops.remove || []) {
    if (kept.remove.includes(id)) continue
    if (typeof id !== 'string' || !moves[id]) { issues.push(refused(String(id).slice(0, 80), `No camera move ${Q(id)}`, 'unknown_ref')); continue }
    delete moves[id]; kept.remove.push(id)
  }
  let changed = 0
  for (const [id, ch0] of Object.entries<Json>(ops.set || {})) {
    if (kept.remove.includes(id)) continue
    const was = moves[id]
    if (!was) { issues.push(refused(id, `No camera move ${Q(id)}`, 'unknown_ref')); continue }
    if (!isMap(ch0)) { issues.push(refused(id, `Camera move ${Q(id)}: a change must be { field: value }`)); continue }
    if (changed >= PROPOSAL.moveAdd) { issues.push(refused(id, `A proposal changes at most ${PROPOSAL.moveAdd} camera moves: ${Q(id)} was refused`, 'too_many')); continue }
    const ch: Record<string, Json> = { ...ch0 }
    for (const k of PROPOSAL.moveNotSettable) if (k in ch) { issues.push(refused(id, `Camera move ${Q(id)}: its order is the person's; the change to ${k} was refused`)); delete ch[k] }
    const { rank, ...rest } = was
    const next: Record<string, Json> = { ...rest }
    for (const [k, v] of Object.entries(ch)) { if (v === null) delete next[k]; else next[k] = structuredClone(v) }
    const r = readMove(next, cameras)
    if ('why' in r) { issues.push(refused(id, `Camera move ${Q(id)}: the change to ${Object.keys(ch).join(', ')} was refused (${r.why})`, 'invalid_camera')); continue }
    const made: Record<string, Json> = {}
    for (const k of Object.keys(ch)) made[k] = k in r.move ? r.move[k] : null
    for (const k of Object.keys(made)) if (same(made[k], was[k] ?? null)) delete made[k]
    if (!Object.keys(made).length) continue
    moves[id] = { ...(rank !== undefined ? { rank } : {}), ...r.move }
    kept.set[id] = made; changed++
  }
  const ranks = Object.values<Json>(moves).map((m) => (typeof m?.rank === 'string' ? m.rank : null)).filter((x): x is string => !!x).sort()
  const last = ranks.length ? ranks[ranks.length - 1] : null; let k = 0
  for (const a0 of ops.add || []) {
    if (!isMap(a0)) { issues.push(refused('moves', 'An added camera move must be an object')); continue }
    const { id, rank: _rank, ...rest } = a0
    if (typeof id !== 'string' || !ID_RE.test(id)) { issues.push(refused(typeof id === 'string' ? id.slice(0, 80) : 'moves', 'An added camera move needs an id of letters, digits and _ (at most 64)')); continue }
    if (moves[id]) { issues.push(refused(id, `A camera move called ${Q(id)} already exists: the new one was refused`, 'dup_id')); continue }
    if (kept.add.length >= PROPOSAL.moveAdd) { issues.push(refused(id, `A proposal adds at most ${PROPOSAL.moveAdd} camera moves: ${Q(id)} was refused`, 'too_many')); continue }
    if (Object.keys(moves).length >= MAP_LIMITS.camera_paths) { issues.push(refused(id, `A set has at most ${MAP_LIMITS.camera_paths} camera moves: ${Q(id)} was refused`, 'too_many')); continue }
    const r = readMove(rest, cameras)
    if ('why' in r) { issues.push(refused(id, `Camera move ${Q(id)} was refused: ${r.why}`, 'invalid_camera')); continue }
    moves[id] = { rank: rankAfter(last, k++), ...r.move }
    kept.add.push({ id, ...r.move })
  }
  const named = new Set([...Object.keys(kept.set), ...kept.add.map((a) => a.id), ...kept.remove])
  for (const [id, text] of Object.entries<Json>(isMap(ops.why) ? ops.why : {})) if (named.has(id) && typeof text === 'string' && text.trim()) kept.why[id] = text.slice(0, PROPOSAL.whyChars)
  return { moves, kept, issues }
}

/** How many move changes were kept. */
export const moveCount = (m: MoveOps | undefined): number => (m ? Object.keys(m.set).length + m.add.length + m.remove.length : 0)
