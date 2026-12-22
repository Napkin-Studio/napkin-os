// What a proposal changes, change by change (features/set-agent.clan; ui-spec §6.2): the plan copy the rounds work on,
// a patch applied to that copy, the difference between two plans as one patch, the card's rows (Added, Changed,
// Removed) with their diffs in units and what each needs, the ticks and their dependencies, and the checks a change
// fixes or adds. Pure: no engine, no React. Every write to the document still goes through the engine's pin check
// (engine.accept) and model.writeAccepted; nothing here writes.

import { rankBetween } from '../../../../clan-store/src/rank'
import { REFS } from '../../../../set-engine/src/plan/refs'
import type { SetIssue, PlanIn } from '../engine'
import { fmt, itemName, itemsInOrder, planSite, type Proposal, type SetEntity, type SetItem, type Vec2 } from '../model'

/** A set's plan as the rounds see it: its items keyed by id (with their ranks), and its version (the set's `v`). */
export interface DocPlan {
  name: string
  version: number
  site: SetEntity['site']
  items: Record<string, SetItem>
  cameras?: SetEntity['cameras']
}

/** The set as a plan copy (nothing shared with the document). */
export function planOf(set: SetEntity): DocPlan {
  return structuredClone({ name: set.name, version: set.v, site: planSite(set.site), items: set.items, ...(set.cameras ? { cameras: set.cameras } : {}) })
}

/** The plan in the engine's list form (model.toPlan's shape) for compile and accept. */
export function planIn(p: DocPlan): PlanIn {
  const cameras = Object.entries(p.cameras ?? {})
    .sort((a, b) => ((a[1].rank ?? a[0]) < (b[1].rank ?? b[0]) ? -1 : 1))
    .map(([id, c]) => ({ ...c, id, name: (c.name as string | undefined) ?? id }))
  return { name: p.name, site: p.site, items: itemsInOrder(p), cameras }
}

const NEVER = new Set(['pinned', 'rank', 'kind', 'id'])

/** A patch the engine accepted, made to a copy: fields set (a null takes one out), items removed, items added after
 *  the last in order. The version moves on by one, as the document's would. */
export function applyPatch(plan: DocPlan, patch: Proposal): DocPlan {
  const next = structuredClone(plan)
  for (const [id, fields] of Object.entries(patch.set ?? {})) {
    const it = next.items[id]
    if (!it) continue
    for (const [k, v] of Object.entries(fields)) {
      if (NEVER.has(k)) continue
      if (v === null || v === undefined) delete it[k]
      else it[k] = structuredClone(v)
    }
  }
  for (const id of patch.remove ?? []) delete next.items[id]
  let last = itemsInOrder(next).at(-1)?.rank ?? null
  for (const a of patch.add ?? []) {
    if (next.items[a.id]) continue
    const { id, ...rest } = structuredClone(a)
    delete (rest as Partial<SetItem>).pinned
    last = rankBetween(last, null)
    next.items[id] = { ...rest, rank: last } as SetItem
  }
  next.version = plan.version + 1
  return next
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** What changed from one plan to another, as one patch made against `before`'s version: items added (whole, without
 *  rank), fields changed (their new values; a field taken out is null), items removed. `why` keeps the reasons of the
 *  changes that are in it, the latest round's last. */
export function planDiff(before: DocPlan, after: DocPlan, why: Record<string, string> = {}): Proposal & { base_version: number } {
  const set: Record<string, Record<string, unknown>> = {}
  const add: NonNullable<Proposal['add']> = []
  const remove: string[] = []
  for (const it of itemsInOrder(after)) {
    const was = before.items[it.id]
    if (!was) {
      const { id, rank: _rank, pinned: _pinned, ...rest } = structuredClone(it)
      add.push({ id, ...rest } as NonNullable<Proposal['add']>[number])
      continue
    }
    const ch: Record<string, unknown> = {}
    for (const k of new Set([...Object.keys(was), ...Object.keys(it)])) {
      if (NEVER.has(k)) continue
      if (!same(was[k], it[k])) ch[k] = k in it && it[k] !== undefined ? structuredClone(it[k]) : null
    }
    if (Object.keys(ch).length) set[it.id] = ch
  }
  for (const id of Object.keys(before.items)) if (!after.items[id]) remove.push(id)
  const named = new Set([...Object.keys(set), ...add.map((a) => a.id), ...remove])
  const keep = Object.fromEntries(Object.entries(why).filter(([id]) => named.has(id)))
  return {
    base_version: before.version,
    ...(Object.keys(set).length ? { set } : {}),
    ...(add.length ? { add } : {}),
    ...(remove.length ? { remove } : {}),
    ...(Object.keys(keep).length ? { why: keep } : {}),
  }
}

/** How many changes a patch holds (an item added, changed or removed is one). */
export const changeCount = (p: Proposal): number => Object.keys(p.set ?? {}).length + (p.add?.length ?? 0) + (p.remove?.length ?? 0)

/** The part of a proposal whose items are ticked. */
export function pick(p: Proposal, ticked: ReadonlySet<string>): Proposal {
  const set = Object.fromEntries(Object.entries(p.set ?? {}).filter(([id]) => ticked.has(id)))
  const add = (p.add ?? []).filter((a) => ticked.has(a.id))
  const remove = (p.remove ?? []).filter((id) => ticked.has(id))
  const why = Object.fromEntries(Object.entries(p.why ?? {}).filter(([id]) => ticked.has(id)))
  return {
    ...(p.base_version !== undefined ? { base_version: p.base_version } : {}),
    ...(Object.keys(set).length ? { set } : {}),
    ...(add.length ? { add } : {}),
    ...(remove.length ? { remove } : {}),
    ...(Object.keys(why).length ? { why } : {}),
  }
}

// ── the card's rows ──────────────────────────────────────────────────────────────────────────────────

export type RowKind = 'added' | 'changed' | 'removed'

export interface ChangeRow {
  id: string
  kind: RowKind
  /** The item as the person reads it: its label, else its name, else its id. */
  name: string
  /** Its kind in words: "stall row". */
  what: string
  /** The change in units: "46 m · 6 m wide", "pitch 6 → 8 m · aisle 7 → 4 m", "at 55, 82 → 60, 82 (5 m east)". */
  words: string
  /** Only how it looks changes (a colour, a sign): a pin leaves it free. */
  look: boolean
  /** Claude's reason for it (proposal.why). */
  why?: string
  /** The added items this change refers to (along, on, for…): unticking one unticks this. */
  needs: string[]
}

/** The fields that change only how a thing looks (set-engine schema.ts LOOK_FIELDS; a pin leaves them free). */
const LOOK = new Set(['art', 'sign', 'names', 'color', 'colors', 'tint', 'flags', 'awning', 'awnings', 'wrap', 'banner', 'flag', 'label', 'note', 'title', 'mood'])
/** Fields in metres. */
const METRES = new Set(['w', 'd', 'h', 'r', 'span', 'width', 'pitch', 'aisle', 'back', 'stall', 'panel', 'every', 'thick', 'deck', 'arm', 'pivot_h', 'lift', 'gap'])
const DEGREES = new Set(['yaw', 'rot', 'rot_deg'])

const kindWords = (kind: string) => kind.replace(/_/g, ' ')
const pt = (p: unknown): p is Vec2 => Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === 'number')

function value(k: string, v: unknown): string {
  if (v === null || v === undefined) return 'none'
  if (typeof v === 'number') return METRES.has(k) ? `${fmt(v)} m` : DEGREES.has(k) ? `${fmt(v, 0)}°` : fmt(v)
  if (pt(v)) return `${fmt(v[0])}, ${fmt(v[1])}`
  if (typeof v === 'string') return v.length > 40 ? `${v.slice(0, 39)}…` : v
  if (typeof v === 'boolean') return v ? 'yes' : 'no'
  if (Array.isArray(v)) return `${v.length} ${v.length === 1 ? 'entry' : 'entries'}`
  return 'changed'
}

/** A path's length along its points. */
function lengthOf(points: readonly Vec2[]): number {
  let n = 0
  for (let i = 1; i < points.length; i++) n += Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1])
  return n
}

/** Which way a move went, in words: "5 m east", "3 m north-west" (north is −z, as the plan view's arrow says). */
export function moveWords(from: Vec2, to: Vec2): string {
  const dx = to[0] - from[0], dz = to[1] - from[1]
  const d = Math.hypot(dx, dz)
  if (d < 0.005) return ''
  const ns = Math.abs(dz) >= d * 0.38 ? (dz < 0 ? 'north' : 'south') : ''
  const ew = Math.abs(dx) >= d * 0.38 ? (dx > 0 ? 'east' : 'west') : ''
  return `${fmt(d)} m ${[ns, ew].filter(Boolean).join('-')}`
}

const FACE_YAW: Record<string, number> = { south: 0, east: 90, north: 180, west: 270 }
/** An item's angle in degrees as the engine reads it (set-engine resolveYaw: yaw, else its side; 0 faces south), or
 *  undefined when it faces a path or a thing. */
function yawOf(it: Partial<SetItem> | undefined): number | undefined {
  if (typeof it?.yaw === 'number') return it.yaw
  if (it?.face === undefined || it.face === null) return 0
  return typeof it.face === 'string' ? FACE_YAW[it.face] : undefined
}

/** A turn as the plan shows it: "turned 40° clockwise". A bigger yaw is anticlockwise on the plan (geom.ts: yaw turns
 *  the front from south toward east, and north is up), so the raw numbers read the wrong way (UAT 2026-12-21). */
export function turnWords(from: number, to: number): string {
  const d = ((((to - from) % 360) + 540) % 360) - 180
  if (Math.abs(d) < 0.05) return ''
  if (Math.abs(d) > 179.95) return 'turned 180°'
  return `turned ${fmt(Math.abs(d))}° ${d < 0 ? 'clockwise' : 'anticlockwise'}`
}

const PEOPLE = new Set(['crowd_zone', 'queue', 'walk'])

interface ZoneShape { at: Vec2; w: number; d: number; area: number; yaw: number; poly?: Vec2[] }
/** An area's middle, sides and size, from its rect or its corners (set-engine ZONE). */
export function zoneShape(z: unknown): ZoneShape | null {
  if (!z || typeof z !== 'object') return null
  const r = z as { at?: unknown; w?: unknown; d?: unknown; yaw?: unknown; poly?: unknown }
  if (Array.isArray(r.poly) && r.poly.length > 2 && r.poly.every(pt)) {
    const p = r.poly as Vec2[], xs = p.map((q) => q[0]), zs = p.map((q) => q[1])
    const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs)
    const twice = p.reduce((s, [x, y], i) => { const [x2, y2] = p[(i + 1) % p.length]!; return s + x * y2 - x2 * y }, 0)
    return { at: [(x0 + x1) / 2, (z0 + z1) / 2], w: x1 - x0, d: z1 - z0, area: Math.abs(twice) / 2, yaw: 0, poly: p }
  }
  if (!pt(r.at) || typeof r.w !== 'number' || typeof r.d !== 'number') return null
  return { at: r.at, w: r.w, d: r.d, area: r.w * r.d, yaw: typeof r.yaw === 'number' ? r.yaw : 0 }
}
const sides = (z: ZoneShape) => `${fmt(z.w)} × ${fmt(z.d)} m`
const sizeOfZone = (z: ZoneShape) => (z.poly ? `${fmt(z.area, 0)} m²` : `${sides(z)} (${fmt(z.area, 0)} m²)`)

/** A changed area in words: "moved 6 m north · 9 × 4.8 → 10 × 6 m (43 → 60 m²)" (UAT 2026-12-21 R32: it read "zone
 *  changed → changed"). */
function zoneWords(old: unknown, now: unknown): string {
  const a = zoneShape(old), b = zoneShape(now)
  if (!b) return 'its area changed'
  if (!a) return `its area is ${sizeOfZone(b)}`
  const parts: string[] = []
  const way = moveWords(a.at, b.at)
  if (way) parts.push(`moved ${way}`)
  const grew = `${fmt(a.area, 0)} → ${fmt(b.area, 0)} m²`
  if (!a.poly && !b.poly && (a.w !== b.w || a.d !== b.d)) parts.push(`${fmt(a.w)} × ${fmt(a.d)} → ${sides(b)} (${grew})`)
  else if (Math.abs(a.area - b.area) >= 0.5) parts.push(grew)
  const turn = !a.poly && !b.poly ? turnWords(a.yaw, b.yaw) : ''
  if (turn) parts.push(turn)
  return parts.join(' · ') || 'its outline redrawn'
}

/** A changed line in words: "moved 3 m north (126 m long)", "its line 126 → 130 m". */
function lineWords(old: unknown, now: Vec2[]): string {
  const long = fmt(lengthOf(now), 0)
  if (!Array.isArray(old) || !old.every(pt)) return `its line (${long} m)`
  const was = old as Vec2[]
  const dx = now[0]![0] - was[0]![0], dz = now[0]![1] - was[0]![1]
  if (was.length === now.length && now.every((p, i) => Math.abs(p[0] - was[i]![0] - dx) < 0.02 && Math.abs(p[1] - was[i]![1] - dz) < 0.02)) return `moved ${moveWords(was[0]!, now[0]!) || '0 m'} (${long} m long)`
  const before = fmt(lengthOf(was), 0)
  return before === long ? `its line redrawn (${long} m)` : `its line ${before} → ${long} m`
}

/** An added item in a few words: its length and width, its size, where it is, what it follows. */
function addWords(it: Partial<SetItem>): string {
  const parts: string[] = []
  if (Array.isArray(it.points) && it.points.length > 1) parts.push(`${fmt(lengthOf(it.points as Vec2[]), 0)} m`)
  if (typeof it.width === 'number') parts.push(`${fmt(it.width)} m wide`)
  if (typeof it.w === 'number' && typeof it.d === 'number') parts.push(`${fmt(it.w)} × ${fmt(it.d)} m`)
  if (typeof it.n === 'number') parts.push(`${fmt(it.n, 0)} ${PEOPLE.has(it.kind ?? '') ? 'people' : 'of them'}`)
  if (typeof it.along === 'string') parts.push(`along "${it.along}"`)
  if (typeof it.for === 'string') parts.push(`for "${it.for}"`)
  if (pt(it.at)) parts.push(`at ${value('at', it.at)}`)
  const zone = zoneShape(it.zone)
  if (zone) parts.push(`over ${sizeOfZone(zone)}`)
  if (typeof it.people === 'number') parts.push(`${fmt(it.people, 0)} people`)
  return parts.join(' · ')
}

/** A changed item's fields in units: "pitch 6 → 8 m · aisle 7 → 4 m", a move with its direction, a turn as the plan
 *  shows it, an area by its size. */
function changeWords(was: SetItem | undefined, ch: Record<string, unknown>): string {
  const from = yawOf(was), to = yawOf({ ...was, ...ch } as Partial<SetItem>)
  const turn = typeof ch.yaw === 'number' && from !== undefined && to !== undefined ? turnWords(from, to) : ''
  return Object.entries(ch).map(([k, v]) => {
    const old = was?.[k]
    if (k === 'yaw' && turn) return turn
    if (k === 'face' && v === null && turn) return ''
    if (k === 'at' && pt(old) && pt(v)) {
      const way = moveWords(old, v)
      return `at ${value(k, old)} → ${value(k, v)}${way ? ` (${way})` : ''}`
    }
    if (k === 'zone' && v !== null) return zoneWords(old, v)
    if (k === 'points' && Array.isArray(v) && v.length && v.every(pt)) return lineWords(old, v as Vec2[])
    if (LOOK.has(k) && old === undefined) return `${k} → ${value(k, v)}`
    if (typeof old === 'number' && typeof v === 'number' && (METRES.has(k) || DEGREES.has(k))) {
      const unit = METRES.has(k) ? ' m' : '°'
      return `${k} ${fmt(old)} → ${fmt(v)}${unit}`
    }
    if (old === undefined) return `${k} ${value(k, v)}`
    // Two values that read the same ("changed", "3 entries") say nothing as a from and a to.
    const a = value(k, old), b = value(k, v)
    return a === b ? `${k} changed` : `${k} ${a} → ${b}`
  }).filter(Boolean).join(' · ')
}

/** The ids an item refers to that are in `among` (REFS: what it is placed on, from or by, faces, queues for…). */
function refsAmong(it: Record<string, unknown>, among: ReadonlySet<string>, self: string): string[] {
  return [...new Set(REFS(it).filter((r) => r !== self && among.has(r)))]
}

/** The card's rows for a proposal on a set: Added, Changed, Removed, in the plan's order. */
export function rowsOf(p: Proposal, plan: Pick<DocPlan, 'items'>): ChangeRow[] {
  const added = new Set((p.add ?? []).map((a) => a.id))
  const rows: ChangeRow[] = []
  for (const a of p.add ?? []) {
    rows.push({
      id: a.id, kind: 'added', name: itemName(a.id, a as Partial<SetItem>), what: kindWords(a.kind), words: addWords(a), look: false,
      ...(p.why?.[a.id] ? { why: p.why[a.id] } : {}), needs: refsAmong(a, added, a.id),
    })
  }
  for (const [id, ch] of Object.entries(p.set ?? {})) {
    const was = plan.items[id]
    rows.push({
      id, kind: 'changed', name: itemName(id, was), what: kindWords(was?.kind ?? 'item'), words: changeWords(was, ch),
      look: Object.keys(ch).every((k) => LOOK.has(k)), ...(p.why?.[id] ? { why: p.why[id] } : {}), needs: refsAmong({ ...was, ...ch }, added, id),
    })
  }
  for (const id of p.remove ?? []) {
    const was = plan.items[id]
    rows.push({ id, kind: 'removed', name: itemName(id, was), what: kindWords(was?.kind ?? 'item'), words: 'taken out', look: false, ...(p.why?.[id] ? { why: p.why[id] } : {}), needs: [] })
  }
  return rows
}

/** The ticks after the person ticks or unticks one row: unticking a change unticks what needs it (and what needs
 *  those); ticking one ticks what it needs. */
export function tick(rows: readonly ChangeRow[], ticked: ReadonlySet<string>, id: string, on: boolean): Set<string> {
  const next = new Set(ticked)
  const walk = (x: string) => {
    if (on) {
      if (next.has(x)) return
      next.add(x)
      for (const n of rows.find((r) => r.id === x)?.needs ?? []) walk(n)
    } else {
      if (!next.has(x)) return
      next.delete(x)
      for (const r of rows) if (r.needs.includes(x)) walk(r.id)
    }
  }
  walk(id)
  return next
}

/** The first need of a row that is not ticked (the row shows "needs food_link" and is greyed). */
export const missingNeed = (row: ChangeRow, ticked: ReadonlySet<string>): string | undefined => row.needs.find((n) => !ticked.has(n))

// ── the checks if applied ───────────────────────────────────────────────────────────────────────────

const key = (i: Pick<SetIssue, 'check' | 'id'>) => `${i.check}|${i.id}`
const counted = (i: SetIssue) => i.level !== 'info'

/** The checks a change fixes and the ones it adds, compared by check and item (ui-spec §6.2). */
export function checkDelta(before: readonly SetIssue[], after: readonly SetIssue[]): { fixed: SetIssue[]; added: SetIssue[] } {
  const was = new Set(before.filter(counted).map(key)), now = new Set(after.filter(counted).map(key))
  return { fixed: before.filter((i) => counted(i) && !now.has(key(i))), added: after.filter((i) => counted(i) && !was.has(key(i))) }
}

/** A check's things, for "fixes 6 lanes": the noun when there is one, else the check's words. */
const NOUNS: Record<string, [string, string]> = {
  fire_lane: ['lane', 'lanes'], overlap: ['overlap', 'overlaps'], out_of_site: ['item outside the site', 'items outside the site'],
  blocked_path: ['blocked path', 'blocked paths'], entrance_blocked: ['blocked entrance', 'blocked entrances'], path_narrowed: ['narrow path', 'narrow paths'],
  crowd_density: ['crowded area', 'crowded areas'], low_clearance: ['low clearance', 'low clearances'],
}
function noun(check: string, n: number): string {
  const w = NOUNS[check]
  if (w) return n === 1 ? w[0] : w[1]
  const words = check.replace(/_/g, ' ')
  return n === 1 ? `${words} check` : `${words} checks`
}
function groups(list: readonly SetIssue[]): [string, number, SetIssue['level']][] {
  const m = new Map<string, [number, SetIssue['level']]>()
  for (const i of list) {
    const [n, lvl] = m.get(i.check) ?? [0, i.level]
    m.set(i.check, [n + (i.count ?? 1), lvl === 'error' || i.level === 'error' ? 'error' : lvl])
  }
  return [...m.entries()].map(([c, [n, l]]) => [c, n, l])
}

/** "fixes 6 lanes · adds 1 overlap warning"; "changes no checks". */
export function deltaWords(d: { fixed: readonly SetIssue[]; added: readonly SetIssue[] }): string {
  const fixes = groups(d.fixed).map(([c, n]) => `${fmt(n, 0)} ${noun(c, n)}`)
  const adds = groups(d.added).map(([c, n, l]) => `${fmt(n, 0)} ${NOUNS[c]?.[0] ?? c.replace(/_/g, ' ')} ${l === 'error' ? (n === 1 ? 'error' : 'errors') : n === 1 ? 'warning' : 'warnings'}`)
  const out = [fixes.length ? `fixes ${fixes.join(', ')}` : '', adds.length ? `adds ${adds.join(', ')}` : ''].filter(Boolean)
  return out.length ? out.join('  ·  ') : 'changes no checks'
}

/** The ids a check is about, down to the plan's items ("food/3" is a piece of "food"). */
const idsOf = (i: SetIssue): string[] => [...new Set([i.id, ...(i.ids ?? [])].map((x) => String(x).split('/')[0]!))]
/** The most changes the cause of the added checks names. */
const CAUSES = 3

/** Which of the ticked changes the added checks are about (UAT 2026-12-21: a hall turned the wrong way added five
 *  warnings, and nothing tied them to the turn): "“Food hall” (turned 40° anticlockwise)". Empty when none is. */
export function causesOf(added: readonly SetIssue[], rows: readonly ChangeRow[]): string {
  const hit = new Map<string, number>()
  for (const i of added) for (const id of idsOf(i)) hit.set(id, (hit.get(id) ?? 0) + 1)
  const found = rows.filter((r) => hit.has(r.id)).sort((a, b) => hit.get(b.id)! - hit.get(a.id)!)
  const named = found.slice(0, CAUSES).map((r) => `“${r.name}” (${r.kind === 'changed' ? r.words : r.kind})`)
  return named.join(', ') + (found.length > CAUSES ? ` and ${found.length - CAUSES} more` : '')
}
