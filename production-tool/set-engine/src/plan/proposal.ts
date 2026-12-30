// Claude's proposals against pins. Ported from prototype/engine/plan.js (pinView, pinPrints, proposalSteps).
import { Matrix4 as THREE_M4 } from 'three'
import { cleanText } from '../text/clean'
import type { Json } from '../types'
import { compileSteps, yieldToMain } from './compile'
import { MAX_PARTS, RULE_KINDS } from './constants'
import * as G from './geom'
import { mapToList } from './form'
import { applyCameraOps, applyMoveOps, cameraCount, moveCount, phaseMap, phaseProblem, readPhaseList, readScale, readSite, scaleChanges, scaleUnderlay } from './ops'
import type { CameraOps, MoveOps, Scale } from './ops'
import { phasesOf, readPhases } from './phases'
import type { Phase } from './phases'
import { rankAfter } from './rank'
import { fnv, OWN_COPIES, REFS } from './refs'
import { LOOK_FIELDS as LOOK_LIST, PIN_FIELDS as PIN_TABLE } from './schema'
import { pinOf, prepare, prepareInternal, RESERVED_ID } from './validate'
import { Q, QL } from './words'

// what a pin leaves free: how a thing looks, never where it is or how big (schema.ts LOOK_FIELDS, PIN_FIELDS)
const LOOK_FIELDS = new Set<string>(LOOK_LIST)
const PIN_FIELDS = PIN_TABLE as Record<string, readonly string[]>
/** Apply Claude's proposal to a plan: { base_version, set: { id: {…changes} }, add: [items], remove: [ids] }.
 *  The rules (a pin is a person's; Claude never undoes it):
 *   - A proposal must name the version it was made against (a plan with no version is version 0); an older, newer
 *     or missing version is refused whole. A proposal that isn't { base_version, set, add, remove } is refused whole.
 *   - `pinned` and `id` are never changed by a proposal (only a person pins, unpins or renames), and an added item
 *     can't reuse an id or arrive pinned.
 *   - A pinned item's fields are refused: `pinned: true` locks everything but its look (art, sign, colours);
 *     `pinned: ['pos', 'size', 'rot']` locks those fields and everything that places them (on, rel, along…).
 *     A pin that is neither true nor a list ("true", 1) is read as true.
 *   - Then the result is built, and every part each pinned item makes (each pole of a pinned row, each panel of a
 *     pinned fence, each flag of pinned bunting) is compared with before. A change that alters any of them, by any
 *     route (the riser it stands on, the path its row follows, the gate its fence opens for, the grid whose aisle
 *     its bunting hangs over, something new in a slot it fills) is found and refused.
 *   - Removing something another item is placed from is refused (it would orphan it).
 *  Everything else applies; each refusal is an issue. The input plan is never modified (undo = keep it). */
/** The plan as the pin check sees it: first every unnamed pinned item is named by its place among the unnamed items
 *  (a proposal can't reorder, remove or rename those: set and remove need an id, add appends); then the plan is
 *  validated exactly as a build would (an item a change makes invalid is gone, and so is what's placed from it);
 *  then the look fields of what's left are dropped (a sign, a colour, flags: a pinned item's look stays editable,
 *  and a valid look can't move anything). */
const UNNAMED = (k: Json) => `unnamed[${k}]`
function pinView(plan: Json) {
  let u = 0
  const named = (Array.isArray(plan?.items) ? plan.items : []).map((x: Json) => {
    if (!x || typeof x !== 'object' || Array.isArray(x)) return x
    if (typeof x.id === 'string' && RESERVED_ID.test(x.id)) return null   // (refused in the real build too: it can't pose as an unnamed pin here)
    if (typeof x.id !== 'string' || !x.id) { const k = u++; if (pinOf(x)) return { ...x, id: UNNAMED(k) } }
    return x
  })
  // (a pinned item keeps its look here: a look change that moves or removes one of its built parts, a wrap that
  // raises the posts, a banner that takes the lamps off, is seen and refused; one that only adds dressing is not)
  const V = prepareInternal({ ...plan, items: named }).plan; OWN_COPIES.add(V); return V
}
/** What every pinned item is, as built, from one full build without art: for `pinned: true` (and any pinned item
 *  whose kind has no placed record: a path, an area, a generator) every part it makes (its matrix to the millimetre),
 *  the line of a path, the outline of an area and how many it placed; for a list of locks, those parts of its
 *  placement. A generator: compile steps (pinPrints runs it in one go; the async version a slice at a time). */
function* pinPrintsSteps(plan: Json): Generator<void, Json, void> {
  const V = pinView(plan)
  const its = V.items.filter((x: Json) => x && typeof x === 'object' && typeof x.id === 'string')
  const pins = new Map<string, Json>(its.filter((x: Json) => pinOf(x)).map((x: Json) => [x.id, { how: pinOf(x), kind: x.kind }]))
  if (!pins.size) return new Map()
  const C = yield* compileSteps(V, { rules: [...pins.values()].some((p) => RULE_KINDS.includes(p.kind)), checks: false })
  // each part is hashed from its id and its matrix to the millimetre (numbers hashed as integers, not printed:
  // printing them was most of the cost); a pin's parts are compared as a sorted list of those hashes
  const parts = new Map<string, number[]>([...pins.keys()].map((id) => [id, []])), W = new THREE_M4()
  const hashPart = (sid: Json, e: Json) => { let h = 2166136261; for (let i = 0; i < sid.length; i++) { h ^= sid.charCodeAt(i); h = Math.imul(h, 16777619) } for (let i = 0; i < 16; i++) { const q = Math.round(e[i] * 1000) | 0; h ^= q & 0xffff; h = Math.imul(h, 16777619); h ^= q >>> 16; h = Math.imul(h, 16777619) } return h >>> 0 }
  let k = 0
  for (const p of C.parts.list) {
    if ((++k & 8191) === 0) yield
    const sid = String(p.sid ?? ''), cut = sid.indexOf('/'), root = cut < 0 ? sid : sid.slice(0, cut), L = parts.get(root); if (!L) continue
    const m = p.move != null ? W.copy(C.parts.moves.get(p.move)!.pivot).multiply(p.m) : p.m
    L.push(hashPart(sid, m.elements))
  }
  const out: Json = new Map(), f = (v: Json) => (+(v || 0)).toFixed(3); out.parts = C.parts.list.length
  for (const [id, { how }] of pins) {
    yield
    const recs = [...C.items.values()].filter((r) => (r.id === id || r.group === id) && r.pos).sort((a, b) => (a.id < b.id ? -1 : 1))
    if (how === true || !recs.length) {
      const L = parts.get(id)!.sort((x, y) => x - y), rec = C.items.get(id), extra: string[] = []
      const path = C.paths.get(id); if (path) extra.push('path ' + path.width + ' ' + path.S.map((q: Json) => `${f(q.x)},${f(q.z)}`).join(';'))
      const zone = rec?.it?.zone; if (zone) extra.push('zone ' + G.zonePoly(zone).map(([x, z]) => `${f(x)},${f(z)}`).join(';') + ` placed ${rec.placed ?? ''}`)
      // a crowd's people: where each stands and which way it faces, not its mood (a stall added inside a pinned crowd moves them)
      const sr = C.spotsOf?.get(id); if (sr) { const q = []; for (let i = sr[0]; i < sr[1]; i++) { const p = C.spots[i]; q.push(`${f(p.x)},${f(p.z)},${f(p.face)}`) } extra.push('people ' + fnv(q.join(';'))) }
      out.set(id, { parts: L, extra: fnv(extra.join('|')), absent: !L.length && !extra.length && !C.items.has(id) })
      continue
    }
    const what = how.map((k2: Json) => (({ at: 'pos', rot_deg: 'rot', yaw: 'rot' } as Record<string, string>)[k2] || k2))
    out.set(id, recs.map((r) => [what.includes('pos') ? `${f(r.pos.x)},${f(r.pos.z)},${f(r.y0)},${f(r.it?.lift)}` : '', what.includes('rot') ? f(r.pos.yaw) : '', what.includes('size') ? r.foots.map((q: Json) => `${f(q.hw)}x${f(q.hd)}`).join('+') + `h${f(r.h)}` : ''].join('|')).join(';'))
  }
  return out
}
export function pinPrints(plan: Json) { const g = pinPrintsSteps(plan); let r; while (!(r = g.next()).done); return r.value }
// A pin moved if its placement changed (a list of locks), or, for a whole pin, if any part it had is gone or moved
// (parts compared by id and matrix to the millimetre), or its line, area or count changed. Parts it gains (flags, a
// banner face) are its look and are allowed.
const keptAll = (a: Json, b: Json) => { let j = 0; for (const h of a) { while (j < b.length && b[j] < h) j++; if (j >= b.length || b[j] !== h) return false; j++ } return true }
// Only a pin whose own look the proposal changes may gain parts; any other pin must come out exactly as it was
// (two moves that free a pinned row's slot add a shop to it: that is a change to the pin, and refused).
const samePrint = (a: Json, b: Json) => a.absent === b.absent && a.extra === b.extra && a.parts.length === b.parts.length && a.parts.every((h: Json, i: Json) => h === b.parts[i])
const movedPins = (A: Json, B: Json, dressed = new Set()) => [...A.keys()].filter((id) => {
  const a = A.get(id), b = B.get(id)
  if (typeof a === 'string' || typeof b === 'string' || !a || !b) return a !== b
  if (!dressed.has(id)) return !samePrint(a, b)
  if (a.absent) return false
  return b.absent || a.extra !== b.extra || !keptAll(a.parts, b.parts)
})
const nameOfPin = (id: Json) => (/^unnamed\[\d+\]$/.test(id) ? `an unnamed pinned ${id.replace(/\D/g, '') === '0' ? 'item' : 'item'}` : Q(id))

/** The whole proposal check as steps (applyProposal runs them in one go; applyProposalAsync a slice at a time, so
 *  the page is never blocked for more than a few milliseconds however big the plan). */
const MAX_PROPOSAL_BUILDS = 160   // builds one proposal check may use (each ≈ one compile of the plan)
function* proposalSteps(plan: Json, patch: Json): Generator<void, Json, void> {
  const refuse = (msg: Json, check = 'stale_proposal') => ({ plan, stale: check === 'stale_proposal', applied: 0, issues: [{ check, id: 'proposal', msg, level: 'error' }] })
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return refuse('There is no plan to apply the proposal to: nothing was applied', 'proposal_refused')
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return refuse('A proposal must be { base_version, set, add, remove }: nothing was applied', 'proposal_refused')
  if (patch.base_version == null) return refuse('The proposal says no version: nothing was applied. Ask again, naming the version it was made against')
  const version = plan.version ?? 0
  if (patch.base_version !== version) return refuse(`The proposal was made against version ${Q(JSON.stringify(patch.base_version) ?? String(patch.base_version), 20)}; the plan is version ${version}${plan.version == null ? ' (it has no version yet)' : ''}. Nothing was applied: ask again`)
  const shapeBad = patch.set != null && (typeof patch.set !== 'object' || Array.isArray(patch.set)) ? 'set must be { id: { field: value } }'
    : patch.add != null && !Array.isArray(patch.add) ? 'add must be a list of items' : patch.remove != null && !Array.isArray(patch.remove) ? 'remove must be a list of ids' : null
  if (shapeBad) return refuse(`The proposal can't be read: ${shapeBad}. Nothing was applied`, 'proposal_refused')
  const issues: Json[] = [], err = (check: Json, id: Json, msg: Json) => issues.push({ check, id, msg, level: 'error' })
  const items0 = Array.isArray(plan.items) ? plan.items : []
  const byId0 = new Map<string, Json>(items0.filter((x: Json) => x && typeof x.id === 'string').map((x: Json) => [x.id, x]))
  const locked = (it: Json) => { const p = pinOf(it); return p === true ? null : Array.isArray(p) ? new Set(p.flatMap((k) => PIN_FIELDS[k] || [k])) : new Set() }
  // 1. the static rules, change by change
  let changes: Json[] = []
  for (const [id, ch0] of Object.entries(patch.set || {})) {
    const it = byId0.get(id); if (!it) { err('unknown_ref', id, `No item ${Q(id)}`); continue }
    if (!ch0 || typeof ch0 !== 'object' || Array.isArray(ch0)) { err('proposal_refused', id, `${Q(id)}: a change must be { field: value }`); continue }
    const ch: Json = { ...ch0 }
    if ('id' in ch) { err('proposal_refused', id, `${Q(id)}: an item's id can't be changed by a proposal (to replace it, remove it and add a new one)`); delete ch.id }
    if ('kind' in ch) { err('proposal_refused', id, `${Q(id)}: an item's kind can't be changed by a proposal (remove it and add a new one)`); delete ch.kind }
    if ('pinned' in ch) { err('pinned_moved', id, `${Q(id)}: only a person can pin or unpin; the change to pinned was refused`); delete ch.pinned }
    const L = locked(it), bad = Object.keys(ch).filter((k) => L === null ? !LOOK_FIELDS.has(k) : L.has(k))
    if (bad.length) { err('pinned_moved', id, `${Q(id)} is pinned: the change to ${QL(bad, 6)} was refused`); for (const k of bad) delete ch[k] }
    if (Object.keys(ch).length) changes.push({ kind: 'set', id, ch })
  }
  const removing = new Set<string>()
  for (const id of patch.remove || []) {
    const it = typeof id === 'string' && byId0.get(id); if (!it) { err('unknown_ref', String(id).slice(0, 80), `No item ${Q(String(id))}`); continue }
    if (pinOf(it)) { err('pinned_moved', id, `${Q(id)} is pinned: removal refused`); continue }
    removing.add(id)
  }
  for (const id of removing) {
    const users = items0.filter((x: Json) => x && x.id !== id && !removing.has(x.id) && REFS(x).includes(id)).map((x: Json) => x.id)
    if (users.length) { err('proposal_refused', id, `${Q(id)} can't be removed: ${QL(users)} ${users.length > 1 ? 'are' : 'is'} placed from it`); continue }
    changes.push({ kind: 'remove', id })
  }
  const newIds = new Set<string>()
  for (const a0 of patch.add || []) {
    if (!a0 || typeof a0 !== 'object' || Array.isArray(a0)) { err('proposal_refused', 'add', 'An added item must be an object'); continue }
    let a; try { a = structuredClone(a0) } catch { err('proposal_refused', 'add', 'An added item must be plain data'); continue }
    if (typeof a.id !== 'string' || !a.id || byId0.has(a.id) || newIds.has(a.id)) { err('dup_id', typeof a.id === 'string' && a.id ? a.id : 'add', typeof a.id === 'string' && a.id ? `An item called ${Q(a.id)} already exists: the new one was refused` : 'An added item needs an id'); continue }
    if (RESERVED_ID.test(a.id)) { err('proposal_refused', a.id, `${Q(a.id)} is a name the engine keeps for unnamed pinned items: the new item was refused; give it another id`); continue }
    if ('pinned' in a) { err('pinned_moved', a.id, `${Q(a.id)}: only a person can pin; it was added unpinned`); delete a.pinned }
    newIds.add(a.id); changes.push({ kind: 'add', item: a })
  }
  const applyAll = (list: Json) => {
    const next = structuredClone(plan); if (!Array.isArray(next.items)) next.items = []
    const byId = new Map<string, Json>(next.items.filter((x: Json) => x && typeof x.id === 'string').map((x: Json) => [x.id, x]))
    for (const c of list) { if (c.kind === 'set') setFields(byId.get(c.id), c.ch); if (c.kind === 'remove') next.items = next.items.filter((x: Json) => x?.id !== c.id); if (c.kind === 'add') next.items.push(structuredClone(c.item)) }
    next.version = version + 1; return next
  }
  // 2. the result is built and every pinned item compared with before. A change of look only (signs, colours,
  //    flags) can't move anything and needs no build. Each other change that moves a pin on its own is refused and
  //    names the pin; if what's left still moves one together, changes are kept one at a time, in order, while
  //    nothing moves. So a big proposal is never refused whole for one bad change.
  // a look change must still leave the item valid (a colour it can't take, flags on a kind without them): such a
  // change is refused, not passed through as harmless, since a refused item takes with it what's placed from it
  {
    const errs = (p: Json) => new Map<string, string>(prepare(p).issues.filter((i: Json) => i.level === 'error').map((i: Json) => [String(i.id), i.msg]))
    const looks0 = changes.filter((c) => c.kind === 'set' && Object.keys(c.ch).every((k) => LOOK_FIELDS.has(k)))
    if (looks0.length) {
      // only the changed items are validated (before and after), not the whole plan: a look field is checked by
      // the item's own schema, so the rest of the plan can't change the answer
      const mini = (after: Json) => ({ ...plan, items: looks0.map((c) => (after ? setFields({ ...byId0.get(c.id) }, c.ch) : byId0.get(c.id))) })
      const was = errs(mini(false)), now = errs(mini(true))
      for (const c of looks0) {
        const m = now.get(c.id); if (m == null || was.has(c.id)) continue
        err('proposal_refused', c.id, `${Q(c.id)}: the change to ${QL(Object.keys(c.ch), 6)} was refused, as it would make the item invalid (${m})`)
        changes.splice(changes.indexOf(c), 1)
      }
    }
  }
  const before = yield* pinPrintsSteps(plan)
  let keep: Json[]
  // (a look change on an unpinned item is light only while the plan is well under the part cap: near it, flags or
  //  awnings could push a pin out, so it is built and tested like any other change)
  const nearCap = (before.parts || 0) > 0.85 * MAX_PARTS
  // (a look change on a pinned item is built and tested too: a wrap that raises a fence's posts, a banner that takes a
  //  pole_row's lamps, moves or removes its parts, and is refused; flags and art it only adds are allowed)
  //  It is tested last, on its own, once the other changes are settled: it touches only its own item, so the other
  //  changes are checked as before, and a proposal costs one build more, not a bisection more.
  const isLook = (c: Json) => c.kind === 'set' && Object.keys(c.ch).every((k) => LOOK_FIELDS.has(k))
  const pinLooks = changes.filter((c) => isLook(c) && pinOf(byId0.get(c.id)))
  const lookOnly = (c: Json) => isLook(c) && !nearCap && !pinOf(byId0.get(c.id))
  const heavy = changes.filter((c) => !lookOnly(c) && !pinLooks.includes(c))
  changes = changes.filter((c) => !pinLooks.includes(c)); keep = changes
  const moves = function* (list: Json) { return movedPins(before, yield* pinPrintsSteps(applyAll(list)), new Set(list.filter((c: Json) => c.kind === 'set' && pinOf(byId0.get(c.id)) && Object.keys(c.ch).some((k) => LOOK_FIELDS.has(k))).map((c: Json) => c.id))) }
  // (looks can't move a pin, so a test of the whole proposal is a test of its heavy changes: with only one, its
  //  culprit is known without another build; and once every heavy change is refused, nothing is left to test)
  const all = before.size && heavy.length ? yield* moves(changes) : []
  if (all.length) {
    const looks = changes.filter(lookOnly), name = (c: Json) => Q(c.id || c.item?.id), verb = (c: Json) => (c.kind === 'add' ? 'Adding' : c.kind === 'remove' ? 'Removing' : 'Changing')
    // 1. the changes that move a pin on their own, found by halving (a group that moves nothing is cleared whole):
    //    one bad change among n costs about 2·log2(n) builds, so a big proposal is never refused whole for one bad change
    let builds = 0
    const test = function* (list: Json) { builds++; return yield* moves(list) }
    const bad = new Set()
    const find = function* (list: Json, w0?: Json): Generator<void, void, void> {
      if (!list.length) return
      const w = w0 ?? (yield* test(list)); if (!w.length) return
      if (list.length === 1) { bad.add(list[0]); err('pinned_moved', list[0].id || list[0].item?.id, `${verb(list[0])} ${name(list[0])} would move, change or remove pinned ${w.map(nameOfPin).join(', ')}: refused`); return }
      if (builds > MAX_PROPOSAL_BUILDS) return
      const m = list.length >> 1; yield* find(list.slice(0, m)); yield* find(list.slice(m))
    }
    yield* find(heavy, all)
    // 2. what's left moves nothing alone but may together: keep the longest run, in order, that moves nothing; refuse
    //    the change that breaks it; go on from there (each step a binary search: about log2(n) builds)
    const kept = [...looks]; let rest = heavy.filter((c) => !bad.has(c))
    while (rest.length && builds <= MAX_PROPOSAL_BUILDS) {
      if (!(yield* test([...kept, ...rest])).length) { kept.push(...rest); rest = []; break }
      let lo = 0, hi = rest.length - 1   // the longest clean prefix is lo..hi long (the whole of rest is not clean)
      while (lo < hi && builds <= MAX_PROPOSAL_BUILDS) { const mid = (lo + hi + 1) >> 1; if ((yield* test([...kept, ...rest.slice(0, mid)])).length) hi = mid - 1; else lo = mid }
      const c = rest[lo], w = yield* test([...kept, ...rest.slice(0, lo + 1)])
      kept.push(...rest.slice(0, lo))
      err('pinned_moved', c.id || c.item?.id, `${verb(c)} ${name(c)}, together with the changes before it, would move pinned ${(w.length ? w : ['a pin']).map(nameOfPin).join(', ')}: refused`)
      rest = rest.slice(lo + 1)
    }
    // past the build limit (a proposal of thousands of interacting changes): what wasn't cleared is refused, and said
    for (const c of rest) err('pinned_moved', c.id || c.item?.id, `${verb(c)} ${name(c)} was not applied: the proposal is too big to check against the pins in one go (${heavy.length} changes to where or how big things are); send it in parts`)
    keep = kept
  }
  // 3. the look changes of pinned items, on what was kept: each may dress its own item (add flags, a banner, art) but
  //    not move or remove a part of it. Tested together; if that moves something, one at a time.
  if (pinLooks.length) {
    if (!before.size || !(yield* moves([...keep, ...pinLooks])).length) keep = [...keep, ...pinLooks]
    else for (const c of pinLooks) {
      const w = yield* moves([...keep, c])
      if (w.length) err('pinned_moved', c.id, `Changing ${Q(c.id)}'s ${QL(Object.keys(c.ch), 6)} would move or remove parts of pinned ${w.map(nameOfPin).join(', ')}: refused (a look change may add to a pinned item, not move it)`)
      else keep = [...keep, c]
    }
  }
  const next = applyAll(keep)
  return { plan: next, issues: issues.map((i) => ({ ...i, id: String(i.id), msg: cleanText(i.msg) })), applied: keep.length, kept: keep }
}
/** A change's fields written onto an item: a field set to null is taken out (the item's own default again), as the
 *  web's applyPatch and planDiff write it (UAT 2026-12-21 R35: the Set agent could not take out a crowd's `face` once
 *  the stage it faced was removed). A field the item's kind needs, taken out, is refused by the item's own check. */
export function setFields(it: Json, ch: Json): Json {
  for (const [k, v] of Object.entries<Json>(ch)) { if (v === null) delete it[k]; else it[k] = structuredClone(v) }
  return it
}

/** Apply Claude's proposal (see the rules above), in one go. For tools and tests; the page uses applyProposalAsync. */
export function applyProposal(plan: Json, patch: Json): Proposed { const g = anyFormSteps(plan, patch); let r; while (!(r = g.next()).done); return r.value }
/** The same, a slice at a time (no task over sliceMs + one step). */
export async function applyProposalAsync(plan: Json, patch: Json, sliceMs = 8): Promise<Proposed> {
  const g = anyFormSteps(plan, patch); let r, t = performance.now()
  for (;;) { r = g.next(); if (r.done) return r.value; if (performance.now() - t > sliceMs) { await yieldToMain(); t = performance.now() } }
}

// ── the document's form (contracts/set-plan.schema.json) ──
// A plan whose items are a map keyed by id is checked as its build list (plan/form.ts), by the same steps; the changes
// kept are then made to the document itself: a set writes its fields, a remove deletes the key, an add gets a key
// and a rank after the last item. `why` (owner, O6) builds nothing; it is passed on for the changes kept. The result
// also says the kept changes as one patch (`changes`), which is what the web writes and undoes.
export interface Proposed {
  plan: Json
  issues: Json[]
  applied: number
  stale?: boolean
  /** The changes kept, as a patch: { set, add, remove, why } and, when the proposal changed them and they were kept
   *  (features/set-phases.clan), the site's new sides, the new list of phases and the camera changes. A scale is said
   *  here as what it came to: the item fields in `set`, the cameras in `cameras.set`, the sides in `site`. */
  changes: { set: Record<string, Json>; add: Json[]; remove: string[]; why: Record<string, string>; site?: { w?: number; d?: number }; phases?: Phase[]; cameras?: CameraOps; /** Camera move changes (features/set-phases-more.clan), a removed camera's moves among the removes. */ moves?: MoveOps; /** The scale that was applied, for what the plan the engine saw does not hold (the web's drawing under the plan). */ scaled?: Scale }
}
const isMap = (v: Json): boolean => !!v && typeof v === 'object' && !Array.isArray(v)
export { rankAfter }
/** The cameras a plan will have once a proposal's camera changes are made, as far as their phase goes: for the phases
 *  list's check that no phase a shot shows is dropped (features/set-phases-more.clan). */
function camsAfter(cams: Json, ops: Json): Record<string, Json> {
  const out: Record<string, Json> = { ...(isMap(cams) ? cams : {}) }
  if (!isMap(ops)) return out
  for (const id of Array.isArray(ops.remove) ? ops.remove : []) delete out[id]
  for (const [id, ch] of Object.entries<Json>(isMap(ops.set) ? ops.set : {})) if (out[id] && isMap(ch) && 'phase' in ch) out[id] = { ...out[id], phase: ch.phase }
  for (const a of Array.isArray(ops.add) ? ops.add : []) if (isMap(a) && typeof a.id === 'string') out[a.id] = a
  return out
}
const PHASE_FIELDS = ['phase_in', 'phase_out'] as const
function* anyFormSteps(plan: Json, patch0: Json): Generator<void, Proposed, void> {
  const doc = isMap(plan) && isMap(plan.items), errs: Json[] = []
  const refuse = (id: string, msg: string, check = 'proposal_refused'): void => { errs.push({ check, id, msg: cleanText(msg), level: 'error' }) }
  let patch = patch0
  // the other things a proposal may change (schema.ts PROPOSAL; plan/ops.ts), read before the items are checked
  let site: { w?: number; d?: number } | undefined, scaleCams: Record<string, Record<string, Json>> = {}, scaleMoves: Record<string, Record<string, Json>> = {}
  let scaled: Scale | undefined
  let wanted: Phase[] | null = null   // the proposal's own list of phases, when it reads
  if (doc && isMap(patch0)) {
    // a proposal can't change an item's order (rank): only a person moves items in the outliner
    patch = { ...patch0 }
    if (isMap(patch0.set)) patch.set = Object.fromEntries(Object.entries<Json>(patch0.set).map(([id, ch]) => {
      if (!isMap(ch) || !('rank' in ch)) return [id, ch]
      refuse(id, `${Q(id)}: an item's order can't be changed by a proposal; the change to rank was refused`)
      const { rank: _rank, ...rest } = ch; return [id, rest]
    }))
    if (Array.isArray(patch0.add)) patch.add = patch0.add.map((a: Json) => (isMap(a) && 'rank' in a ? (({ rank: _rank, ...rest }) => rest)(a) : a))
    // a scale is every item's own changes, made first: what the proposal says of an item besides wins over it
    if (patch0.scale != null) {
      const r = readScale(patch0.scale)
      if ('why' in r) refuse('scale', `The scale was refused: ${r.why}`)
      else {
        const sc = scaleChanges(plan, r.scale), set0 = isMap(patch.set) ? patch.set : {}
        patch.set = { ...set0 }
        for (const [id, ch] of Object.entries(sc.set)) patch.set[id] = { ...ch, ...(isMap(set0[id]) ? set0[id] : {}) }
        site = sc.site; scaleCams = sc.cameras; scaleMoves = sc.moves; scaled = r.scale
      }
    }
    if (patch0.site != null) {
      const r = readSite(patch0.site)
      if ('why' in r) refuse('site', `The change to the site was refused: ${r.why}`)
      else site = { ...site, ...r.site }
    }
    // an item's phases must be phases the set will have, and leave it standing in one
    if (patch0.phases != null) { const r = readPhaseList(patch0.phases, null); if (!('why' in r)) wanted = r.phases }
    const list = wanted ?? phasesOf(plan)
    const says = (o: Json): boolean => isMap(o) && PHASE_FIELDS.some((f) => f in o)
    if (isMap(patch.set)) patch.set = Object.fromEntries(Object.entries<Json>(patch.set).map(([id, ch]) => {
      if (!says(ch) || !isMap(plan.items[id])) return [id, ch]
      const after = setFields({ ...plan.items[id] }, Object.fromEntries(PHASE_FIELDS.filter((f) => f in ch).map((f) => [f, ch[f]])))
      const why = phaseProblem(after, list); if (!why) return [id, ch]
      refuse(id, `${Q(id)}: the change to its phases was refused: ${why}`)
      const rest = { ...ch }; for (const f of PHASE_FIELDS) delete rest[f]; return [id, rest]
    }).filter(([, ch]) => !isMap(ch) || Object.keys(ch).length))
    if (Array.isArray(patch.add)) patch.add = patch.add.map((a: Json) => {
      const why = says(a) ? phaseProblem(a, list) : null; if (!why) return a
      refuse(String(a.id ?? 'add'), `${Q(String(a.id ?? 'the new item'))}: its phases were left out: ${why}`)
      const rest = { ...a }; for (const f of PHASE_FIELDS) delete rest[f]; return rest
    })
  }
  const list = doc ? { ...plan, items: mapToList(plan.items, 'items', []) } : plan
  const r = yield* proposalSteps(list, patch)
  const kept: Json[] = r.kept ?? []
  const why0 = isMap(patch0?.why) ? patch0.why : {}
  const changes: Proposed['changes'] = { set: {}, add: [], remove: [], why: {} }
  for (const c of kept) {
    const id = c.kind === 'add' ? c.item.id : c.id
    if (c.kind === 'set') changes.set[id] = { ...(changes.set[id] || {}), ...structuredClone(c.ch) }
    if (c.kind === 'remove') changes.remove.push(id)
    if (c.kind === 'add') changes.add.push(structuredClone(c.item))
    if (typeof why0[id] === 'string') changes.why[id] = why0[id]
  }
  const issues = [...errs, ...r.issues]
  if (!doc || !r.kept) return { plan: doc && !r.kept ? plan : r.plan, issues, applied: r.applied, ...(r.stale != null ? { stale: r.stale } : {}), changes }
  const next = structuredClone(plan)
  const ranks = Object.values<Json>(next.items).map((x) => (isMap(x) && typeof x.rank === 'string' ? x.rank : null)).filter((x): x is string => !!x).sort()
  const last = ranks.length ? ranks[ranks.length - 1] : null; let k = 0
  for (const c of kept) {
    if (c.kind === 'set') setFields(next.items[c.id], c.ch)
    if (c.kind === 'remove') delete next.items[c.id]
    if (c.kind === 'add') { const { id, ...rest } = structuredClone(c.item); const rank = rankAfter(last, k++); next.items[id] = { rank, ...rest } }
  }
  let applied = r.applied
  // the site's sides (a scale's, then the proposal's own)
  if (site) {
    const now: Record<string, number> = {}
    for (const s of ['w', 'd'] as const) if (site[s] != null && site[s] !== next.site?.[s]) now[s] = site[s]!
    if (Object.keys(now).length) { next.site = { ...(isMap(next.site) ? next.site : {}), ...now }; changes.site = now; applied++ }
  }
  // a scale takes the drawing under the plan with it (features/set-underlay.clan): the same ground, so each pixel is
  // more metres and its middle moves about the same point. A new site size alone leaves the drawing as it is.
  if (scaled) {
    changes.scaled = scaled
    if (isMap(next.site?.underlay)) next.site = { ...next.site, underlay: scaleUnderlay(next.site.underlay, scaled) }
  }
  // the list of phases: whole, or not at all (a phase the items still name can't go)
  if (patch0.phases != null) {
    const p = readPhaseList(patch0.phases, next.items, camsAfter(next.cameras, patch0.cameras))
    if ('why' in p) {
      issues.push({ check: 'proposal_refused', id: 'phases', msg: cleanText(`The new list of phases was refused: ${p.why}`), level: 'error' })
      // an item this proposal moved to a phase only the refused list has goes back to where it was
      const have = phasesOf(plan)
      for (const [id, ch] of Object.entries<Json>(changes.set)) for (const f of PHASE_FIELDS) {
        if (!(f in ch) || ch[f] === null || have.some((x) => x.id === ch[f])) continue
        if (plan.items[id]?.[f] === undefined) delete next.items[id][f]; else next.items[id][f] = plan.items[id][f]
        delete ch[f]; if (!Object.keys(ch).length) { delete changes.set[id]; delete changes.why[id]; applied-- }
      }
      for (const a of changes.add) for (const f of PHASE_FIELDS) if (a[f] != null && !have.some((x) => x.id === a[f])) { delete a[f]; delete next.items[a.id][f] }
    } else if (JSON.stringify(p.phases) !== JSON.stringify(readPhases(plan.phases).own ? phasesOf(plan) : null)) { next.phases = phaseMap(p.phases); changes.phases = p.phases; applied++ }
  }
  // the cameras: a scale's first, then the proposal's own changes
  if (Object.keys(scaleCams).length || patch0.cameras != null) {
    const ops: CameraOps = { set: {}, add: [], remove: [], why: {} }
    if (Object.keys(scaleCams).length) {
      const s = applyCameraOps(next.cameras, { set: scaleCams })
      next.cameras = s.cameras; Object.assign(ops.set, s.kept.set)
    }
    if (patch0.cameras != null) {
      const c = applyCameraOps(next.cameras, patch0.cameras, phasesOf(next))
      for (const i of c.issues) issues.push({ ...i, msg: cleanText(i.msg) })
      next.cameras = c.cameras
      for (const [id, ch] of Object.entries(c.kept.set)) ops.set[id] = { ...(ops.set[id] ?? {}), ...ch }
      for (const id of c.kept.remove) delete ops.set[id]
      ops.add = c.kept.add; ops.remove = c.kept.remove; ops.why = c.kept.why
    }
    if (cameraCount(ops)) { changes.cameras = ops; applied += cameraCount(ops) } else if (!Object.keys(next.cameras ?? {}).length && plan.cameras === undefined) delete next.cameras
  }
  // the camera moves (features/set-phases-more.clan): a scale's keys first, then the proposal's own changes, on the
  // cameras as they now are (a move may be for a camera this proposal adds; one whose camera went goes with it)
  const goneCams = new Set<string>(changes.cameras?.remove ?? [])
  if (Object.keys(scaleMoves).length || patch0.moves != null || goneCams.size) {
    const ops: MoveOps = { set: {}, add: [], remove: [], why: {} }
    const paths: Record<string, Json> = structuredClone(isMap(next.camera_paths) ? next.camera_paths : {})
    for (const [id, ch] of Object.entries(scaleMoves)) if (paths[id]) { paths[id] = { ...paths[id], ...ch }; ops.set[id] = { ...ch } }
    const m = applyMoveOps(paths, new Set(Object.keys(isMap(next.cameras) ? next.cameras : {})), patch0.moves ?? null, goneCams)
    for (const i of m.issues) issues.push({ ...i, msg: cleanText(i.msg) })
    for (const [id, ch] of Object.entries(m.kept.set)) ops.set[id] = { ...(ops.set[id] ?? {}), ...ch }
    for (const id of m.kept.remove) delete ops.set[id]
    ops.add = m.kept.add; ops.remove = m.kept.remove; ops.why = m.kept.why
    if (moveCount(ops)) { next.camera_paths = m.moves; changes.moves = ops; applied += moveCount(ops) }
  }
  next.version = (plan.version ?? 0) + 1
  return { plan: next, issues, applied, changes }
}
