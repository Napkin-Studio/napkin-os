// What a proposal changes, change by change (features/set-agent.clan; ui-spec §6.2): the plan copy the rounds work on,
// a patch applied to that copy, the difference between two plans as one patch, the card's rows (Added, Changed,
// Removed) with their diffs in units and what each needs, the ticks and their dependencies, and the checks a change
// fixes or adds. Pure: no engine, no React. Every write to the document still goes through the engine's pin check
// (engine.accept) and model.writeAccepted; nothing here writes.

import { rankBetween } from '../../../../clan-store/src/rank'
import { REFS } from '../../../../set-engine/src/plan/refs'
import type { SetIssue, PlanIn } from '../engine'
import { fmt, itemName, itemsInOrder, phaseMap, planSite, siteWords, type Proposal, type SetEntity, type SetItem, type Vec2 } from '../model'
import { dateWords, phasesOf, type Phase } from '../phases'
import { aspectOf, heightWords, lensWords } from '../views/shots'
import type { SetCamera, SetMove } from '../../contracts/types'
import { moveWords as cameraMoveWords } from '../views/moves'

/** A set's plan as the rounds see it: its items keyed by id (with their ranks), and its version (the set's `v`). */
export interface DocPlan {
  name: string
  version: number
  site: SetEntity['site']
  items: Record<string, SetItem>
  cameras?: SetEntity['cameras']
  phases?: SetEntity['phases']
  /** The camera moves, keyed by id (features/set-phases-more.clan). */
  camera_paths?: SetEntity['camera_paths']
}

/** The set as a plan copy (nothing shared with the document). */
export function planOf(set: SetEntity): DocPlan {
  return structuredClone({ name: set.name, version: set.v, site: planSite(set.site), items: set.items, ...(set.cameras ? { cameras: set.cameras } : {}), ...(set.phases ? { phases: set.phases } : {}), ...(set.camera_paths && Object.keys(set.camera_paths).length ? { camera_paths: set.camera_paths } : {}) })
}

// The rows of a proposal that are not items: ids no item can have (an item id is letters, digits and _).
export const SITE_ROW = '@site'
export const SCALE_ROW = '@scale'
export const PHASES_ROW = '@phases'
export const camRow = (id: string): string => `@cam:${id}`
/** The camera a row is about, or null. */
export const camOfRow = (row: string): string | null => (row.startsWith('@cam:') ? row.slice(5) : null)
export const moveRow = (id: string): string => `@move:${id}`

/** The plan in the engine's list form (model.toPlan's shape) for compile and accept. */
export function planIn(p: DocPlan): PlanIn {
  const cameras = Object.entries(p.cameras ?? {})
    .sort((a, b) => ((a[1].rank ?? a[0]) < (b[1].rank ?? b[0]) ? -1 : 1))
    .map(([id, c]) => ({ ...c, id, name: (c.name as string | undefined) ?? id }))
  return { name: p.name, site: p.site, items: itemsInOrder(p), cameras, ...(p.phases ? { phases: p.phases } : {}), ...(p.camera_paths && Object.keys(p.camera_paths).length ? { camera_paths: p.camera_paths } : {}) }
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
  // the site, the phases and the cameras (what the engine accepted of them; a scale has already become these)
  if (patch.site) next.site = { ...next.site, ...patch.site }
  if (patch.phases?.length) next.phases = phaseMap(patch.phases)
  if (patch.cameras) {
    const cams: Record<string, SetCamera> = { ...(next.cameras ?? {}) }
    for (const [id, fields] of Object.entries(patch.cameras.set ?? {})) {
      const c = cams[id]
      if (!c) continue
      const now: Record<string, unknown> = { ...c }
      for (const [k, v] of Object.entries(fields)) { if (k === 'rank') continue; if (v === null || v === undefined) delete now[k]; else now[k] = structuredClone(v) }
      cams[id] = now as SetCamera
    }
    for (const id of patch.cameras.remove ?? []) delete cams[id]
    let lastCam = Object.values(cams).map((c) => c.rank).filter((r): r is string => typeof r === 'string').sort().at(-1) ?? null
    for (const a of patch.cameras.add ?? []) {
      if (cams[a.id]) continue
      const { id, ...rest } = structuredClone(a)
      try { lastCam = rankBetween(lastCam, null) } catch { lastCam = `${lastCam}V`.slice(0, 64) }
      cams[id] = { ...rest, rank: lastCam } as SetCamera
    }
    next.cameras = cams
  }
  if (patch.moves) {
    const moves: Record<string, SetMove> = { ...(next.camera_paths ?? {}) }
    for (const [id, fields] of Object.entries(patch.moves.set ?? {})) {
      const m = moves[id]
      if (!m) continue
      const now: Record<string, unknown> = { ...m }
      for (const [k, v] of Object.entries(fields)) { if (k === 'rank') continue; if (v === null || v === undefined) delete now[k]; else now[k] = structuredClone(v) }
      moves[id] = now as SetMove
    }
    for (const id of patch.moves.remove ?? []) delete moves[id]
    let lastMove = Object.values(moves).map((m) => m.rank).filter((r): r is string => typeof r === 'string').sort().at(-1) ?? null
    for (const a of patch.moves.add ?? []) {
      if (moves[a.id]) continue
      const { id, ...rest } = structuredClone(a)
      try { lastMove = rankBetween(lastMove, null) } catch { lastMove = `${lastMove}V`.slice(0, 64) }
      moves[id] = { ...rest, rank: lastMove } as SetMove
    }
    if (Object.keys(moves).length) next.camera_paths = moves; else delete next.camera_paths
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
  // the site's sides, the list of phases (whole), and each camera
  const site: { w?: number; d?: number } = {}
  for (const k of ['w', 'd'] as const) if (after.site[k] !== before.site[k]) site[k] = after.site[k]
  const phases = same(before.phases ?? null, after.phases ?? null) || !after.phases ? null : phasesOf(after)
  const cams: NonNullable<Proposal['cameras']> = {}
  const was = before.cameras ?? {}, now = after.cameras ?? {}
  for (const [id, c] of Object.entries(now).sort((a, b) => ((a[1].rank ?? a[0]) < (b[1].rank ?? b[0]) ? -1 : 1))) {
    const old = was[id] as Record<string, unknown> | undefined
    if (!old) { const { rank: _rank, ...rest } = structuredClone(c); (cams.add ??= []).push({ id, ...rest }); continue }
    const ch: Record<string, unknown> = {}
    for (const k of new Set([...Object.keys(old), ...Object.keys(c)])) {
      if (k === 'rank') continue
      if (!same(old[k], c[k])) ch[k] = k in c && c[k] !== undefined ? structuredClone(c[k]) : null
    }
    if (Object.keys(ch).length) (cams.set ??= {})[id] = ch
  }
  for (const id of Object.keys(was)) if (!now[id]) (cams.remove ??= []).push(id)
  // each camera move (features/set-phases-more.clan)
  const moves: NonNullable<Proposal['moves']> = {}
  const mWas = before.camera_paths ?? {}, mNow = after.camera_paths ?? {}
  for (const [id, m] of Object.entries(mNow).sort((a, b) => ((a[1].rank ?? a[0]) < (b[1].rank ?? b[0]) ? -1 : 1))) {
    const old = mWas[id] as Record<string, unknown> | undefined
    if (!old) { const { rank: _rank, ...rest } = structuredClone(m); (moves.add ??= []).push({ id, ...rest } as NonNullable<NonNullable<Proposal['moves']>['add']>[number]); continue }
    const ch: Record<string, unknown> = {}
    for (const k of new Set([...Object.keys(old), ...Object.keys(m)])) {
      if (k === 'rank') continue
      if (!same(old[k], (m as Record<string, unknown>)[k])) ch[k] = k in m && (m as Record<string, unknown>)[k] !== undefined ? structuredClone((m as Record<string, unknown>)[k]) : null
    }
    if (Object.keys(ch).length) (moves.set ??= {})[id] = ch
  }
  for (const id of Object.keys(mWas)) if (!mNow[id]) (moves.remove ??= []).push(id)
  const moveWhy = Object.fromEntries(Object.entries(why).filter(([id]) => moves.set?.[id] || moves.add?.some((a) => a.id === id) || moves.remove?.includes(id)))
  if (moveCount(moves) && Object.keys(moveWhy).length) moves.why = moveWhy
  return {
    base_version: before.version,
    ...(Object.keys(set).length ? { set } : {}),
    ...(add.length ? { add } : {}),
    ...(remove.length ? { remove } : {}),
    ...(Object.keys(keep).length ? { why: keep } : {}),
    ...(Object.keys(site).length ? { site } : {}),
    ...(phases ? { phases } : {}),
    ...(Object.keys(cams).length ? { cameras: cams } : {}),
    ...(moveCount(moves) ? { moves } : {}),
  }
}

/** How many camera changes a patch holds. */
const cameraCount = (c: Proposal['cameras']): number => Object.keys(c?.set ?? {}).length + (c?.add?.length ?? 0) + (c?.remove?.length ?? 0)

/** How many camera move changes a patch holds. */
const moveCount = (m: Proposal['moves']): number => Object.keys(m?.set ?? {}).length + (m?.add?.length ?? 0) + (m?.remove?.length ?? 0)

/** How many changes a patch holds (an item, a camera or a camera move added, changed or removed is one; so are a new
 *  site size, a scale and a new list of phases). */
export const changeCount = (p: Proposal): number => Object.keys(p.set ?? {}).length + (p.add?.length ?? 0) + (p.remove?.length ?? 0)
  + (p.site && Object.keys(p.site).length ? 1 : 0) + (p.scale ? 1 : 0) + (p.phases?.length ? 1 : 0) + cameraCount(p.cameras) + moveCount(p.moves)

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
    ...(p.site && ticked.has(SITE_ROW) ? { site: p.site } : {}),
    ...(p.scale && ticked.has(SCALE_ROW) ? { scale: p.scale } : {}),
    ...(p.phases && ticked.has(PHASES_ROW) ? { phases: p.phases } : {}),
    ...pickCameras(p.cameras, ticked),
    ...pickMoves(p.moves, ticked),
  }
}

function pickMoves(m: Proposal['moves'], ticked: ReadonlySet<string>): { moves?: NonNullable<Proposal['moves']> } {
  if (!m) return {}
  const on = (id: string) => ticked.has(moveRow(id))
  const set = Object.fromEntries(Object.entries(m.set ?? {}).filter(([id]) => on(id)))
  const add = (m.add ?? []).filter((a) => on(a.id))
  const remove = (m.remove ?? []).filter(on)
  const why = Object.fromEntries(Object.entries(m.why ?? {}).filter(([id]) => on(id)))
  const out = { ...(Object.keys(set).length ? { set } : {}), ...(add.length ? { add } : {}), ...(remove.length ? { remove } : {}), ...(Object.keys(why).length ? { why } : {}) }
  return moveCount(out) ? { moves: out } : {}
}

function pickCameras(c: Proposal['cameras'], ticked: ReadonlySet<string>): { cameras?: NonNullable<Proposal['cameras']> } {
  if (!c) return {}
  const on = (id: string) => ticked.has(camRow(id))
  const set = Object.fromEntries(Object.entries(c.set ?? {}).filter(([id]) => on(id)))
  const add = (c.add ?? []).filter((a) => on(a.id))
  const remove = (c.remove ?? []).filter(on)
  const why = Object.fromEntries(Object.entries(c.why ?? {}).filter(([id]) => on(id)))
  const out = { ...(Object.keys(set).length ? { set } : {}), ...(add.length ? { add } : {}), ...(remove.length ? { remove } : {}), ...(Object.keys(why).length ? { why } : {}) }
  return cameraCount(out) ? { cameras: out } : {}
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
function addWords(it: Partial<SetItem>, phases: readonly Phase[] = []): string {
  const parts: string[] = []
  const when = phaseWords('phase_in', it.phase_in, phases)
  if (it.phase_in !== undefined && when) parts.push(when)
  if (it.phase_out !== undefined) parts.push(phaseWords('phase_out', it.phase_out, phases))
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

/** When an item stands, in the phases' own names: "goes in Week 1", "comes out in Derig", "stays to the end". */
function phaseWords(k: 'phase_in' | 'phase_out', v: unknown, phases: readonly Phase[]): string {
  const name = phases.find((p) => p.id === v)?.name ?? (typeof v === 'string' ? v : '')
  if (k === 'phase_in') return name ? `goes in ${name}` : `goes in ${phases[0]?.name ?? 'the first phase'}`
  return name ? `comes out in ${name}` : 'stays to the end'
}

/** A camera in a few words: "at 10, 20 · eye level 1.7 m · looks at 0, 0 (1.5 m up) · 24 mm". */
function cameraWords(c: Record<string, unknown>): string {
  if (c.plan) return 'top view'
  const parts: string[] = []
  const v3 = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number')
  if (v3(c.pos)) parts.push(`at ${fmt(c.pos[0])}, ${fmt(c.pos[2])}`, heightWords(c.pos[1]))
  if (v3(c.look)) parts.push(`looks at ${fmt(c.look[0])}, ${fmt(c.look[2])}${c.look[1] ? ` (${fmt(c.look[1])} m up)` : ''}`)
  if (typeof c.fov === 'number') parts.push(lensWords(c.fov, aspectOf(c)))
  if (typeof c.note === 'string' && c.note.trim()) parts.push(`“${c.note.trim().length > 60 ? `${c.note.trim().slice(0, 59)}…` : c.note.trim()}”`)
  return parts.join(' · ')
}
const CAM_FIELD: Record<string, string> = { pos: 'moved', look: 'looks elsewhere', fov: 'lens', aspect: 'shape', note: 'note', name: 'renamed', roof_off: 'roofs' }

/** A changed item's fields in units: "pitch 6 → 8 m · aisle 7 → 4 m", a move with its direction, a turn as the plan
 *  shows it, an area by its size. */
function changeWords(was: SetItem | undefined, ch: Record<string, unknown>, phases: readonly Phase[] = []): string {
  const from = yawOf(was), to = yawOf({ ...was, ...ch } as Partial<SetItem>)
  const turn = typeof ch.yaw === 'number' && from !== undefined && to !== undefined ? turnWords(from, to) : ''
  return Object.entries(ch).map(([k, v]) => {
    const old = was?.[k]
    if (k === 'yaw' && turn) return turn
    if (k === 'face' && v === null && turn) return ''
    if (k === 'phase_in' || k === 'phase_out') return phaseWords(k, v, phases)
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

/** The card's rows for a proposal on a set: the scale, the site and the phases first (they change the whole set), then
 *  Added, Changed, Removed in the plan's order, items before cameras. */
export function rowsOf(p: Proposal, plan: Pick<DocPlan, 'items'> & Partial<Pick<DocPlan, 'site' | 'cameras' | 'phases' | 'camera_paths'>>): ChangeRow[] {
  const added = new Set((p.add ?? []).map((a) => a.id))
  const rows: ChangeRow[] = []
  // the phases as they will be: the proposal's own list, else the set's
  const phases: Phase[] = p.phases?.length ? p.phases : phasesOf(plan)
  if (p.scale) {
    const about = p.scale.about ?? [0, 0]
    rows.push({ id: SCALE_ROW, kind: 'changed', name: 'Everything', what: 'scale', look: false, needs: [],
      words: `scaled × ${fmt(p.scale.by, 3)} about ${fmt(about[0])}, ${fmt(about[1])}${plan.site ? ` · site ${siteWords(plan.site)} → ${siteWords({ ...plan.site, w: plan.site.w * p.scale.by, d: plan.site.d * p.scale.by })}` : ''} · pinned items stay` })
  }
  if (p.site && Object.keys(p.site).length) {
    rows.push({ id: SITE_ROW, kind: 'changed', name: 'Site', what: 'size', look: false, needs: [],
      words: plan.site ? `${siteWords(plan.site)} → ${siteWords({ ...plan.site, ...p.site })}` : siteWords({ w: p.site.w ?? 0, d: p.site.d ?? 0 }) })
  }
  if (p.phases?.length) {
    rows.push({ id: PHASES_ROW, kind: 'changed', name: 'Phases', what: `${p.phases.length} in order`, look: false, needs: [],
      words: p.phases.map((x) => { const d = dateWords(x); return d ? `${x.name} (${d})` : x.name }).join(' → ') })
  }
  // an item moved to a phase only the proposal's list has needs that list
  const have = new Set(phasesOf(plan).map((x) => x.id))
  const needsList = (it: Record<string, unknown>) => (p.phases?.length && ['phase_in', 'phase_out'].some((f) => typeof it[f] === 'string' && !have.has(it[f] as string)) ? [PHASES_ROW] : [])
  for (const a of p.add ?? []) {
    rows.push({
      id: a.id, kind: 'added', name: itemName(a.id, a as Partial<SetItem>), what: kindWords(a.kind), words: addWords(a, phases), look: false,
      ...(p.why?.[a.id] ? { why: p.why[a.id] } : {}), needs: [...refsAmong(a, added, a.id), ...needsList(a)],
    })
  }
  for (const [id, ch] of Object.entries(p.set ?? {})) {
    const was = plan.items[id]
    rows.push({
      id, kind: 'changed', name: itemName(id, was), what: kindWords(was?.kind ?? 'item'), words: changeWords(was, ch, phases),
      look: Object.keys(ch).every((k) => LOOK.has(k)), ...(p.why?.[id] ? { why: p.why[id] } : {}), needs: [...refsAmong({ ...was, ...ch }, added, id), ...needsList(ch)],
    })
  }
  for (const id of p.remove ?? []) {
    const was = plan.items[id]
    rows.push({ id, kind: 'removed', name: itemName(id, was), what: kindWords(was?.kind ?? 'item'), words: 'taken out', look: false, ...(p.why?.[id] ? { why: p.why[id] } : {}), needs: [] })
  }
  const cams = p.cameras, camName = (id: string, c: Record<string, unknown> | undefined) => (typeof c?.name === 'string' && c.name.trim()) || id.replace(/_/g, ' ')
  const camWhy = (id: string) => (cams?.why?.[id] ? { why: cams.why[id] } : {})
  for (const a of cams?.add ?? []) rows.push({ id: camRow(a.id), kind: 'added', name: camName(a.id, a), what: 'shot', words: cameraWords(a), look: false, ...camWhy(a.id), needs: [] })
  for (const [id, ch] of Object.entries(cams?.set ?? {})) {
    const was = plan.cameras?.[id] as Record<string, unknown> | undefined
    const now = { ...was, ...ch }
    rows.push({ id: camRow(id), kind: 'changed', name: camName(id, { ...was, ...(typeof ch.name === 'string' ? { name: ch.name } : {}) }), what: 'shot', look: false, ...camWhy(id), needs: [],
      words: [Object.keys(ch).map((k) => CAM_FIELD[k] ?? k).join(', '), cameraWords(now)].filter(Boolean).join(' → ') })
  }
  // a camera taken out takes its moves: said on its row, not as rows of their own (they go with it, ticked or not)
  const camOfMove = (id: string): string | undefined => (plan.camera_paths?.[id]?.camera as string | undefined)
  const goneCams = new Set(cams?.remove ?? [])
  for (const id of cams?.remove ?? []) {
    const withMove = (p.moves?.remove ?? []).some((m) => camOfMove(m) === id)
    rows.push({ id: camRow(id), kind: 'removed', name: camName(id, plan.cameras?.[id]), what: 'shot', words: withMove ? 'taken out, with its move' : 'taken out', look: false, ...camWhy(id), needs: [] })
  }
  // the camera moves (features/set-phases-more.clan): "Move for Gate · 8 s · 5 keys · rises 3 m to 40 m"
  const mv = p.moves, moveWhy = (id: string) => (mv?.why?.[id] ? { why: mv.why[id] } : {})
  const newCams = new Set((cams?.add ?? []).map((a) => a.id))
  const shotName = (camId: string | undefined) => {
    if (!camId) return 'a shot'
    const c = (cams?.add ?? []).find((a) => a.id === camId) ?? plan.cameras?.[camId]
    return camName(camId, c as Record<string, unknown> | undefined)
  }
  const moveName = (m: Record<string, unknown> | undefined) => `Move for ${shotName(m?.camera as string | undefined)}`
  for (const a of mv?.add ?? []) {
    rows.push({ id: moveRow(a.id), kind: 'added', name: moveName(a), what: 'move', words: cameraMoveWords(a as unknown as SetMove), look: false, ...moveWhy(a.id),
      needs: newCams.has(a.camera) ? [camRow(a.camera)] : [] })
  }
  for (const [id, ch] of Object.entries(mv?.set ?? {})) {
    const was = plan.camera_paths?.[id]
    const now = { ...was, ...ch } as SetMove
    rows.push({ id: moveRow(id), kind: 'changed', name: moveName(now), what: 'move', words: cameraMoveWords(now), look: false, ...moveWhy(id), needs: [] })
  }
  for (const id of mv?.remove ?? []) {
    const cam = camOfMove(id)
    if (cam && goneCams.has(cam)) continue
    rows.push({ id: moveRow(id), kind: 'removed', name: moveName(plan.camera_paths?.[id]), what: 'move', words: 'taken out', look: false, ...moveWhy(id), needs: [] })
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
