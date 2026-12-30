// Build phases (features/set-phases.clan; issue #559): the short ordered list of phases a set names (Build, Show,
// Dismantle when it names none), which items stand in each, and the plan of one phase. An item says the phase it goes
// in (phase_in) and, optionally, the phase it comes out (phase_out): it stands from the one up to, but not in, the
// other. An item that says neither stands in every phase, so a set made before phases reads exactly as it did.
// Pure data: no three, no build. The room builds and checks planAtPhase(plan, id); the validator says phaseIssues.

import { quote } from '../text/clean'
import type { Issue, Json } from '../types'
import { REFS } from './refs'
import { ISO_DATE, ITEM_ID, PHASE, PHASE_DEFAULTS, PHASE_LIMITS, RANK } from './schema'

export interface Phase { id: string; name: string; start?: string; end?: string; note?: string }

const ID_RE = new RegExp(ITEM_ID), RANK_RE = new RegExp(RANK), DATE_RE = new RegExp(ISO_DATE)
const isObj = (v: Json): boolean => !!v && typeof v === 'object' && !Array.isArray(v)
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** The default phases, as a new list. */
export const defaultPhases = (): Phase[] => PHASE_DEFAULTS.map((p) => ({ ...p }))

/** One phase as written, in its one form, or why it can't be read. */
export function readPhase(id: Json, v: Json): { phase: Phase } | { why: string } {
  if (typeof id !== 'string' || !ID_RE.test(id)) return { why: `a phase's id may use letters, digits and _ only (at most 64); got ${quote(String(id), 40)}` }
  if (!isObj(v)) return { why: `phase ${quote(id)} must be { name, start, end }` }
  for (const k of Object.keys(v)) if (!(k in PHASE.shape) && k !== 'rank' && k !== 'id') return { why: `phase ${quote(id)} has a field ${quote(k, 40)} that a phase does not have` }
  const name = typeof v.name === 'string' ? v.name.trim() : ''
  if (!name) return { why: `phase ${quote(id)} needs a name` }
  if (name.length > 80) return { why: `phase ${quote(id)}: its name is longer than 80 characters` }
  const out: Phase = { id, name }
  for (const k of ['start', 'end'] as const) {
    if (v[k] == null || v[k] === '') continue
    if (typeof v[k] !== 'string' || !DATE_RE.test(v[k])) return { why: `phase ${quote(id)}: ${k} must be a date like 2027-06-14` }
    out[k] = v[k]
  }
  if (out.start && out.end && out.end < out.start) return { why: `phase ${quote(id)} ends before it starts` }
  if (typeof v.note === 'string' && v.note) out.note = v.note.slice(0, 2000)
  return { phase: out }
}

/** A plan's phases in order, with what was wrong with them. `phases` is the document's map (keyed by id, ordered by
 *  rank, then id), a list of { id, name, … } in order, or absent (the defaults). A phase that can't be read is left
 *  out with a warning; a set with none left has the defaults. */
export function readPhases(phases: Json): { list: Phase[]; issues: Issue[]; own: boolean } {
  const issues: Issue[] = [], warn = (msg: string): void => { issues.push({ check: 'unknown_phase', id: 'phases', level: 'warn', msg }) }
  if (phases == null) return { list: defaultPhases(), issues, own: false }
  let rows: [Json, Json][]
  if (Array.isArray(phases)) rows = phases.map((p) => [p?.id, p])
  else if (isObj(phases)) {
    rows = Object.keys(phases).map((k) => [k, phases[k]] as [string, Json])
    const rank = (v: Json): string | null => (isObj(v) && typeof v.rank === 'string' && RANK_RE.test(v.rank) ? v.rank : null)
    rows.sort((a, b) => (rank(a[1]) === null ? 1 : 0) - (rank(b[1]) === null ? 1 : 0) || cmp(rank(a[1]) ?? '', rank(b[1]) ?? '') || cmp(a[0], b[0]))
  } else { warn('phases must be a list of phases: the default phases are used'); return { list: defaultPhases(), issues, own: false } }
  const list: Phase[] = [], seen = new Set<string>()
  for (const [id, v] of rows) {
    const r = readPhase(id, v)
    if ('why' in r) { warn(`${r.why}: it is left out`); continue }
    if (seen.has(r.phase.id)) { warn(`Two phases have the id ${quote(r.phase.id)}: the second is left out`); continue }
    if (list.length >= PHASE_LIMITS.max) { warn(`A set has at most ${PHASE_LIMITS.max} phases: ${quote(r.phase.name)} is left out`); continue }
    seen.add(r.phase.id); list.push(r.phase)
  }
  if (!list.length) return { list: defaultPhases(), issues, own: false }
  return { list, issues, own: true }
}

/** A plan's phases in order (the defaults when it names none). */
export const phasesOf = (plan: Json): Phase[] => readPhases(plan?.phases).list

/** The first and one-past-the-last phase (by place in the list) an item stands in. A phase it names that the set does
 *  not have is read as unsaid (the validator warns): it never hides an item. */
export function spanOf(it: Json, phases: readonly Phase[]): [number, number] {
  const at = (id: Json): number => (typeof id === 'string' ? phases.findIndex((p) => p.id === id) : -1)
  const a = at(it?.phase_in), b = at(it?.phase_out)
  return [a < 0 ? 0 : a, b < 0 ? Infinity : b]
}

/** Whether an item stands in the phase at place `k` of the list. */
export const standsAt = (it: Json, phases: readonly Phase[], k: number): boolean => { const [a, b] = spanOf(it, phases); return a <= k && k < b }

const itemRows = (items: Json): [string, Json][] => (Array.isArray(items)
  ? items.filter((x: Json) => isObj(x) && typeof x.id === 'string').map((x: Json) => [x.id, x] as [string, Json])
  : isObj(items) ? Object.entries<Json>(items).filter(([, x]) => isObj(x)) : [])

/** The ids of the items that stand in a phase, and of those that do not stand in it but are kept because something
 *  standing is placed on, along or from them (`carried`: the validator's phase_order warning says each). An unknown
 *  phase id (or null: All) is every item. */
export function standing(plan: Json, phaseId: string | null): { stands: Set<string>; carried: Set<string> } {
  const rows = itemRows(plan?.items), phases = phasesOf(plan)
  const k = phaseId == null ? -1 : phases.findIndex((p) => p.id === phaseId)
  const stands = new Set<string>(), carried = new Set<string>()
  if (k < 0) { for (const [id] of rows) stands.add(id); return { stands, carried } }
  const by = new Map(rows)
  for (const [id, it] of rows) if (standsAt(it, phases, k)) stands.add(id)
  const todo = [...stands]
  while (todo.length) {
    const it = by.get(todo.pop()!)
    for (const r of REFS(it)) if (by.has(r) && !stands.has(r) && !carried.has(r)) { carried.add(r); todo.push(r) }
  }
  return { stands, carried }
}

/** The plan of one phase: the same plan with only the items that stand in it (and those they are placed from), and
 *  only the shots of that phase or of none, with their moves (features/set-phases-more.clan). Either form (items,
 *  cameras and moves as maps or lists). null (All) keeps every item but leaves out the shots that show a phase the set
 *  has (they are checked in their phase; the owner's answer, 2026-12-30). A phase the set does not have gives the plan
 *  itself. Nothing to leave out gives the same object. */
export function planAtPhase<P extends object>(plan0: P, phaseId: string | null): P {
  const plan: Json = plan0
  const ids = new Set(phasesOf(plan).map((p) => p.id))
  if (phaseId != null && !ids.has(phaseId)) return plan0
  // the shots kept: those of this phase or of none (a phase the set does not have reads as none, as an item's does)
  const keepCam = (c: Json): boolean => !isObj(c) || typeof c.phase !== 'string' || !ids.has(c.phase) || c.phase === phaseId
  const camRows = rowsOf(plan.cameras, 'name')
  const goneCams = new Set(camRows.filter(([, c]) => !keepCam(c)).map(([id]) => id))
  const moveRows = rowsOf(plan.camera_paths, 'name')
  const goneMoves = new Set(moveRows.filter(([, m]) => isObj(m) && typeof m.camera === 'string' && goneCams.has(m.camera)).map(([id]) => id))
  let out: Json = plan
  if (goneCams.size) out = { ...out, cameras: drop(plan.cameras, 'name', goneCams) }
  if (goneMoves.size) out = { ...out, camera_paths: drop(plan.camera_paths, 'name', goneMoves) }
  if (phaseId == null) return out
  const { stands, carried } = standing(plan, phaseId), keep = (id: string): boolean => stands.has(id) || carried.has(id)
  const items = Array.isArray(plan.items) ? plan.items.filter((x: Json) => !isObj(x) || typeof x.id !== 'string' || keep(x.id))
    : Object.fromEntries(Object.entries<Json>(plan.items ?? {}).filter(([id]) => keep(id)))
  return { ...out, items }
}

/** A list's or a map's entries as [key, value]: a list entry is keyed by its own `field` (a camera's and a move's is its
 *  name in the build list). */
function rowsOf(v: Json, field: string): [string, Json][] {
  if (Array.isArray(v)) return v.map((x: Json) => [isObj(x) ? String(x[field] ?? x.id ?? '') : '', x] as [string, Json])
  return isObj(v) ? Object.entries<Json>(v) : []
}
function drop(v: Json, field: string, gone: ReadonlySet<string>): Json {
  if (Array.isArray(v)) return v.filter((x: Json) => !(isObj(x) && gone.has(String(x[field] ?? x.id ?? ''))))
  return Object.fromEntries(Object.entries<Json>(v).filter(([k]) => !gone.has(k)))
}

/** The phase standing on a day (YYYY-MM-DD), by the phases' dates (features/set-phases-more.clan; the date scrubber):
 *  the phase whose start to end holds the day (where two do, the later in the list wins); on a day between phases, the
 *  phase that ended last before it, `after: true` (the site as that phase left it); before every phase, null. A phase
 *  with no dates is skipped; one with a start or an end only is that one day. */
export function phaseOnDay(phases: readonly Phase[], day: string): { id: string; after: boolean } | null {
  let on: string | null = null, before: { id: string; end: string } | null = null
  for (const p of phases) {
    const a = p.start ?? p.end, b = p.end ?? p.start
    if (!a || !b) continue
    if (a <= day && day <= b) on = p.id
    else if (b < day && (!before || b >= before.end)) before = { id: p.id, end: b }
  }
  if (on) return { id: on, after: false }
  return before ? { id: before.id, after: true } : null
}

/** The first and last days the phases' dates cover, or null when fewer than two phases have dates. */
export function datedSpan(phases: readonly Phase[]): { from: string; to: string } | null {
  const dated = phases.filter((p) => p.start || p.end)
  if (dated.length < 2) return null
  const days = dated.flatMap((p) => [p.start, p.end].filter((d): d is string => !!d)).sort()
  return { from: days[0]!, to: days[days.length - 1]! }
}

/** How many items go in at each phase and how many stand in it, for the legend. */
export function phaseCounts(plan: Json): { id: string; goesIn: number; stands: number }[] {
  const rows = itemRows(plan?.items), phases = phasesOf(plan)
  return phases.map((p, k) => ({ id: p.id, goesIn: rows.filter(([, it]) => spanOf(it, phases)[0] === k).length, stands: rows.filter(([, it]) => standsAt(it, phases, k)).length }))
}

/** What is wrong with the items' phases, as warnings (never an error: a slip in a phase never takes an item out of the
 *  build): a phase the set does not have, an item that comes out before or when it goes in, and an item that stands
 *  while what it is placed on, along or from does not. */
export function phaseIssues(items: Json, phases: readonly Phase[]): Issue[] {
  const out: Issue[] = [], rows = itemRows(items), by = new Map(rows), has = (id: Json): boolean => phases.some((p) => p.id === id)
  const name = (k: number): string => quote(phases[Math.min(k, phases.length - 1)]?.name ?? '')
  for (const [id, it] of rows) {
    for (const f of ['phase_in', 'phase_out'] as const) {
      if (it[f] != null && !has(it[f])) out.push({ check: 'unknown_phase', id, level: 'warn', field: f, msg: `${quote(id)}: the set has no phase ${quote(String(it[f]), 40)}, so its ${f === 'phase_in' ? 'going in' : 'coming out'} is not read`, fix: 'Pick one of the set\'s phases' })
    }
    const [a, b] = spanOf(it, phases)
    if (has(it.phase_out) && b <= a) { out.push({ check: 'phase_order', id, level: 'warn', field: 'phase_out', msg: `${quote(id)} comes out in ${name(b)}, which is not after ${name(a)}, where it goes in: it stands in no phase`, fix: 'Make it come out in a later phase' }); continue }
    for (const r of new Set(REFS(it))) {
      const host = by.get(r); if (!host || r === id) continue
      const [ha, hb] = spanOf(host, phases)
      if (hb <= ha) continue   // (the host's own warning says it)
      if (ha > a) out.push({ check: 'phase_order', id, ids: [id, r], level: 'warn', field: 'phase_in', msg: `${quote(id)} goes in in ${name(a)}, before ${quote(r)}, which it is placed from and which goes in in ${name(ha)}`, fix: `Put ${quote(r)} in first` })
      else if (hb < b) out.push({ check: 'phase_order', id, ids: [id, r], level: 'warn', field: 'phase_out', msg: `${quote(r)} comes out in ${name(hb)} while ${quote(id)}, which is placed from it, still stands`, fix: `Take ${quote(id)} out first` })
    }
  }
  return out
}
