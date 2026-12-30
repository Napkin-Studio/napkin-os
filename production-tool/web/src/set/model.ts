// The Set node's document side (features/set-node.clan): a set in `sets[id]`, its items keyed by id and ordered by
// rank, and every person's change to it as ONE document write (one LocalUndo step, doc/undo.ts), so a move and the
// auto-pin it brings are one step (ui-spec §2.2, §5, §13.2). The writes are field patches to
// sets[id].items/<item>/<field> through the document store (PatchBus), never a whole-plan write (PLAN D4).
//
// Pins (validate.js pinOf; owner O7): `pinned` is false, true, or a list of parts. A person's move pins `at`, a turn
// pins `yaw`, a resize pins `size`, on by default, with a per-person setting to turn it off. Only a person pins.

import { rankBetween } from '../../../clan-store/src/rank'
import type { ProductionDocument, SetCamera, SetCameraOps, SetMove, SetMoveOps, SetPhase, SetPhaseRow, SetReading, SetRequirement, SetSite } from '../contracts/types'
import { systemUpdate, updateDoc } from '../doc/store'
import type { DocumentStore } from '../doc/types'
import { newId } from '../lib/ulid'

type Doc = ProductionDocument

export type Vec2 = [number, number]
/** The parts of an item a pin can hold (validate.js PIN_PARTS). The room shows three: Place (at), Turn (yaw), Size. */
export type PinPart = 'pos' | 'at' | 'rot' | 'rot_deg' | 'yaw' | 'size'
export type Pinned = boolean | PinPart[]

/** One item of a set's plan (set-plan.schema.json: one shape per kind). The room reads the fields it draws and leaves
 *  the rest to the engine and the generated inspector. */
export interface SetItem {
  rank: string
  kind: string
  at?: Vec2
  w?: number
  d?: number
  h?: number
  yaw?: number
  r?: number
  span?: number
  points?: Vec2[]
  width?: number
  pinned?: Pinned
  label?: string
  name?: string
  owner?: string
  [field: string]: unknown
}

/** An item not in a set yet (no rank). */
export type NewItem = Partial<SetItem> & { kind: string }

export type { SetSite }

export interface SetEntity {
  id: string
  v: number
  field_v: Record<string, number>
  name: string
  engine: { plan_form: number; kit: number }
  site: SetSite
  items: Record<string, SetItem>
  cameras?: Record<string, SetCamera>
  camera_paths?: Record<string, SetMove>
  /** The build phases, keyed by id and ordered by rank; absent: the defaults (set/phases.ts). */
  phases?: Record<string, SetPhase>
  views?: Record<string, { ref: string; at: string }>
  made_by?: { job: string }
  /** What the job needs, line by line, and what it was read from (features/producer-reads-all.clan). */
  requirements?: Record<string, SetRequirement>
  reading?: SetReading
}

/** The parts the room offers, in the pin control's order (ui-spec §5). */
export const PIN_CONTROL: readonly { part: 'at' | 'yaw' | 'size'; label: string }[] = [
  { part: 'at', label: 'Place' },
  { part: 'yaw', label: 'Turn' },
  { part: 'size', label: 'Size' },
]

/** Which pin part a field's change takes (a placement or size field pins; a look field never does). */
export function pinPartOf(field: string): 'at' | 'yaw' | 'size' | null {
  if (field === 'at' || field === 'points' || field === 'zone' || field === 'from' || field === 'to') return 'at'
  if (field === 'yaw' || field === 'face') return 'yaw'
  if (['w', 'd', 'h', 'r', 'span', 'width', 'size', 'cols', 'rows', 'pitch', 'aisle'].includes(field)) return 'size'
  return null
}

/** The parts an item's pin holds now, in the room's three. */
export function pinParts(p: Pinned | undefined): Set<'at' | 'yaw' | 'size'> {
  if (p === true) return new Set(['at', 'yaw', 'size'])
  if (!p) return new Set()
  const out = new Set<'at' | 'yaw' | 'size'>()
  for (const x of p) {
    if (x === 'at' || x === 'pos') out.add('at')
    else if (x === 'yaw' || x === 'rot' || x === 'rot_deg') out.add('yaw')
    else if (x === 'size') out.add('size')
  }
  return out
}

/** A pin from the room's parts: none is false, all three is true (ui-spec §5), else the list in a stable order. */
export function pinOf(parts: Iterable<'at' | 'yaw' | 'size'>): Pinned {
  const s = new Set(parts)
  if (s.size === 0) return false
  if (s.size === 3) return true
  return PIN_CONTROL.map((c) => c.part).filter((p) => s.has(p))
}

/** The pin after a person changed `part` (auto-pin): the part joins what was pinned. */
export function withPin(p: Pinned | undefined, part: 'at' | 'yaw' | 'size'): Pinned {
  const s = pinParts(p)
  s.add(part)
  return pinOf(s)
}

export const isPinned = (it: Pick<SetItem, 'pinned'> | undefined): boolean => !!it && pinParts(it.pinned).size > 0

// ── reading ─────────────────────────────────────────────────────────────────────────────────────────────

/** The project's sets (the optional `sets` map, README item 33). */
export function setsOf(d: Doc): Record<string, SetEntity> {
  // The room's own reading of an item's fields (contracts' SetItem leaves them unknown: the kind's schema says them).
  return (d.sets ?? {}) as unknown as Record<string, SetEntity>
}

export const setOf = (d: Doc, id: string): SetEntity | undefined => setsOf(d)[id]

/** A set's items in plan order (rank, then id), each with its id. */
export function itemsInOrder(set: Pick<SetEntity, 'items'>): (SetItem & { id: string })[] {
  return Object.entries(set.items ?? {})
    .map(([id, it]) => ({ ...it, id }))
    .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id < b.id ? -1 : 1))
}

/** What the person reads for an item: its label, else its name, else its id with the underscores as spaces. */
export function itemName(id: string, it: Pick<SetItem, 'label' | 'name'> | undefined): string {
  const s = (it?.label ?? it?.name ?? '').trim()
  return s || id.replace(/_/g, ' ')
}

/** The dressing a person places one by one (a plant, a plinth, a giant can), not trees or bunting. */
const ONE_THING: ReadonlySet<string> = new Set(['prop', 'deck', 'giant_can'])

/** Whether the view names an item without it being selected: every structure, row and crowd; of the dressing only a
 *  single thing somebody named, since a grey box that is the generator says so nowhere else (UAT 2026-12-21). Trees,
 *  tables and bunting stay unnamed: their labels would bury the structures'. */
export function namedInView(group: string, it: Pick<SetItem, 'kind' | 'label' | 'name'> | undefined): boolean {
  if (group === 'paths') return false
  return group !== 'dressing' || (!!it && ONE_THING.has(it.kind) && !!(it.label ?? it.name ?? '').trim())
}

/** The plan the engine compiles (the prototype's form: items as a list with their ids, in rank order). */
export function toPlan(set: SetEntity): { name: string; site: SetSite; items: (SetItem & { id: string })[]; cameras: (Record<string, unknown> & { id: string; name: string })[]; phases?: Record<string, SetPhase>; camera_paths?: Record<string, SetMove> } {
  const cameras = Object.entries(set.cameras ?? {})
    .sort((a, b) => ((a[1].rank ?? a[0]) < (b[1].rank ?? b[0]) ? -1 : 1))
    .map(([id, c]) => ({ ...c, id, name: (c.name as string | undefined) ?? id }))
  const moves = movesOf(set)
  return { name: set.name, site: planSite(set.site), items: itemsInOrder(set), cameras, ...(set.phases ? { phases: set.phases } : {}), ...(moves ? { camera_paths: moves } : {}) }
}

/** The set's camera moves (features/set-phases-more.clan), or undefined when it has none: what goes to the engine's
 *  checks (camera_path_collides), the Producer and a send. */
export function movesOf(set: Pick<SetEntity, 'camera_paths'>): Record<string, SetMove> | undefined {
  return set.camera_paths && Object.keys(set.camera_paths).length ? set.camera_paths : undefined
}

/** The site as a plan carries it out of the room (to the engine, a still, the Producer): never the drawing under the
 *  plan (features/set-underlay.clan), which only the room's Plan view draws. */
export function planSite(site: SetSite): SetSite {
  const { underlay: _room, ...rest } = site
  return rest
}

/** The set's size in words, metres only (owner O9): "300 × 220 m". */
export const siteWords = (site: SetSite): string => `${fmt(site.w)} × ${fmt(site.d)} m`

/** A number for the screen: whole when whole, else one decimal; thousands with a comma. */
export function fmt(n: number, digits = 1): string {
  const r = Math.round(n * 10 ** digits) / 10 ** digits
  return r.toLocaleString('en', { maximumFractionDigits: digits })
}

/** People in words for the card: 950, 10.9k. */
export function peopleWords(n: number): string {
  if (n < 1000) return `${Math.round(n)} people`
  return `${(Math.round(n / 100) / 10).toLocaleString('en', { maximumFractionDigits: 1 })}k people`
}

/** The planning figures for crowd density (owner O10), shown with the wording below, never as a safety verdict. */
export const DENSITY_MARKS = [{ at: 2, label: '2 /m² planning figure' }, { at: 4, label: '4 /m² unstable' }] as const
export const SAFETY_WORDS = 'For the picture, not a safety assessment.'

// ── writing ─────────────────────────────────────────────────────────────────────────────────────────────

/** A new, empty set: a 120 × 80 m outdoor site and no items (ui-spec §12.2: the empty room offers the next steps). */
export function newSet(name = 'Set'): SetEntity {
  return { id: newId('set'), v: 1, field_v: {}, name, engine: { plan_form: 1, kit: 1 }, site: { w: 120, d: 80, use: 'outdoor' }, items: {} }
}

/** Put a new set in the document (a system write: the person's undo step is its card on the canvas). */
export async function addSetEntity(store: DocumentStore, set: SetEntity): Promise<SetEntity> {
  await systemUpdate(store, (d) => {
    d.sets ??= {}
    d.sets[set.id] = set
  }, `add a set sets[${set.id}]`)
  return set
}

export interface WriteOpts {
  /** Auto-pin on (owner O7: on by default; the person's own setting turns it off). */
  autoPin: boolean
}

type ItemFn = (it: SetItem, id: string) => void

/** One person's change to items of one set: one write, one undo step, named for the button ("Undo: move \"Bar\""). */
async function changeItems(store: DocumentStore, setId: string, ids: readonly string[], fn: ItemFn, words: string): Promise<boolean> {
  const set = setOf(store.get(), setId)
  if (!set || !ids.some((id) => set.items[id])) return false
  await updateDoc(store, (d) => {
    const s = setsOf(d)[setId]
    if (!s) return
    for (const id of ids) {
      const it = s.items[id]
      if (it) fn(it, id)
    }
  }, words)
  return true
}

const quoted = (set: SetEntity, ids: readonly string[]) =>
  ids.length === 1 ? `"${itemName(ids[0]!, set.items[ids[0]!])}"` : `${ids.length} items`

const round = (n: number, step = 0.01) => Math.round(n / step) * step
const r2 = (n: number) => Math.round(n * 100) / 100

/** Move items to new places (a drag, a nudge, typed x and z): `at` and, with auto-pin, the `at` pin. One step. */
export function moveItems(store: DocumentStore, setId: string, moves: Record<string, Vec2>, opts: WriteOpts): Promise<boolean> {
  const ids = Object.keys(moves)
  const set = setOf(store.get(), setId)
  if (!set) return Promise.resolve(false)
  return changeItems(store, setId, ids, (it, id) => {
    const at = moves[id]!
    it.at = [r2(round(at[0])), r2(round(at[1]))]
    if (opts.autoPin) it.pinned = withPin(it.pinned, 'at')
  }, `move ${quoted(set, ids)}`)
}

/** A drag's result per item (at, points or zone; ui-spec §2.2): one step, the `at` pin under auto-pin. */
export function placeItems(store: DocumentStore, setId: string, per: Record<string, Partial<SetItem>>, opts: WriteOpts): Promise<boolean> {
  const ids = Object.keys(per)
  const set = setOf(store.get(), setId)
  if (!set) return Promise.resolve(false)
  const r2v = (p: Vec2): Vec2 => [r2(p[0]), r2(p[1])]
  return changeItems(store, setId, ids, (it, id) => {
    const x = per[id]!
    if (x.at) it.at = r2v(x.at)
    if (x.points) it.points = x.points.map(r2v)
    if (x.zone && typeof x.zone === 'object') {
      const z = structuredClone(x.zone) as { at?: Vec2 }
      if (z.at) z.at = r2v(z.at)
      it.zone = z
    }
    if (opts.autoPin) it.pinned = withPin(it.pinned, 'at')
  }, `move ${quoted(set, ids)}`)
}

/** Turn an item (yaw, degrees, kept to 0..360). One step, with the `yaw` pin under auto-pin. */
export function turnItem(store: DocumentStore, setId: string, id: string, yaw: number, opts: WriteOpts): Promise<boolean> {
  const set = setOf(store.get(), setId)
  if (!set) return Promise.resolve(false)
  const deg = r2(((yaw % 360) + 360) % 360)
  return changeItems(store, setId, [id], (it) => {
    it.yaw = deg
    if (opts.autoPin) it.pinned = withPin(it.pinned, 'yaw')
  }, `turn ${quoted(set, [id])}`)
}

/** Change fields of items (the inspector, a resize handle, a typed value): one step; a placement or size field pins
 *  its part under auto-pin. `undefined` takes a field out. */
export function setFields(store: DocumentStore, setId: string, ids: readonly string[], fields: Record<string, unknown>, opts: WriteOpts, words?: string): Promise<boolean> {
  const set = setOf(store.get(), setId)
  if (!set) return Promise.resolve(false)
  const names = Object.keys(fields)
  const parts = new Set(names.map(pinPartOf).filter((p): p is 'at' | 'yaw' | 'size' => !!p))
  return changeItems(store, setId, ids, (it) => {
    for (const [k, v] of Object.entries(fields)) {
      if (v === undefined) delete it[k]
      else it[k] = structuredClone(v)
    }
    if (opts.autoPin) for (const p of parts) it.pinned = withPin(it.pinned, p)
  }, words ?? `change ${names.join(', ')} of ${quoted(set, ids)}`)
}

/** The person's pin (the pin control, P). Only a person pins; Claude's changes to `pinned` are refused upstream. */
export function setPinned(store: DocumentStore, setId: string, ids: readonly string[], pinned: Pinned): Promise<boolean> {
  const set = setOf(store.get(), setId)
  if (!set) return Promise.resolve(false)
  return changeItems(store, setId, ids, (it) => {
    if (pinned === false) delete it.pinned
    else it.pinned = Array.isArray(pinned) ? [...pinned] : pinned
  }, `${pinned === false ? 'unpin' : 'pin'} ${quoted(set, ids)}`)
}

/** Rename an item: writes `label`, never the id (ids stay stable for Claude and links; ui-spec §3.1). */
export function renameItem(store: DocumentStore, setId: string, id: string, label: string): Promise<boolean> {
  const set = setOf(store.get(), setId)
  if (!set) return Promise.resolve(false)
  const text = label.trim().slice(0, 200)
  return changeItems(store, setId, [id], (it) => {
    if (text) it.label = text
    else delete it.label
  }, `rename ${quoted(set, [id])}`)
}

/** Take every mention of items that are gone out of the ones left, where the item stands without it: what a crowd or
 *  a structure faces, what it is said to be inside, a fence's gap for a gate, one of several fences a banner row is on
 *  (issue #530). What an item is placed from (on, attach, hang, rel, the path a row is along, the counter a queue is
 *  for) stays: without it the item has no place, so the check that names it is the person's to answer. Returns how
 *  many mentions were taken out. */
function clearMentions(items: Record<string, SetItem>, ids: readonly string[]): number {
  const gone = new Set(ids), is = (v: unknown): boolean => typeof v === 'string' && gone.has(v.split(/[.:]/)[0]!)
  let n = 0
  for (const it of Object.values(items)) {
    // (a crowd's face is an item's id or a point; a structure's is a side's name, or { toward } or { path })
    const face = it.face as { toward?: unknown; path?: unknown } | string | undefined
    if (typeof face === 'string' ? it.kind === 'crowd_zone' && is(face) : is(face?.toward) || is(face?.path)) { delete it.face; n++ }
    if (is(it.inside)) { delete it.inside; n++ }
    if (Array.isArray(it.gaps)) {
      const keep = it.gaps.filter((g: { item?: unknown } | null) => !is(g?.item)), out = it.gaps.length - keep.length
      if (out) { n += out; if (keep.length) it.gaps = keep; else delete it.gaps }
    }
    if (Array.isArray(it.along)) {
      const keep = it.along.filter((a: unknown) => !is(a)), out = it.along.length - keep.length
      if (out && keep.length) { n += out; it.along = keep }
    }
  }
  return n
}

/** Take items out of the set, with the mentions of them the others can do without. One step, so one undo puts both
 *  back; its words say how many mentions went. */
export async function deleteItems(store: DocumentStore, setId: string, ids: readonly string[]): Promise<boolean> {
  const set = setOf(store.get(), setId)
  const there = ids.filter((id) => set?.items[id])
  if (!set || !there.length) return false
  const take = (items: Record<string, SetItem>) => { for (const id of there) delete items[id]; return clearMentions(items, there) }
  const n = take(structuredClone(set.items))
  await updateDoc(store, (d) => {
    const s = setsOf(d)[setId]
    if (s) take(s.items)
  }, `delete ${quoted(set, there)}${n ? ` and clear ${n} reference${n === 1 ? '' : 's'} to ${there.length === 1 ? 'it' : 'them'}` : ''}`)
  return true
}

/** An id for a new item of `kind`: the kind and the next free number (fits ITEM_ID: letters, digits, _). */
export function freeItemId(set: Pick<SetEntity, 'items'>, kind: string): string {
  const base = kind.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 56) || 'item'
  for (let n = 1; ; n++) {
    const id = `${base}_${n}`
    if (!set.items[id]) return id
  }
}

/** Add an item (the Kit, Duplicate): at the end of the plan's order, written as a person's step. */
export async function addItem(store: DocumentStore, setId: string, item: NewItem, opts: { id?: string; words?: string } = {}): Promise<string | null> {
  const set = setOf(store.get(), setId)
  if (!set) return null
  const id = opts.id && !set.items[opts.id] ? opts.id : freeItemId(set, item.kind)
  const last = itemsInOrder(set).at(-1)?.rank ?? null
  const rank = rankBetween(last, null)
  await updateDoc(store, (d) => {
    const s = setsOf(d)[setId]
    if (s) s.items[id] = { ...structuredClone(item), rank } as SetItem
  }, opts.words ?? `add ${item.kind.replace(/_/g, ' ')} "${itemName(id, item)}"`)
  return id
}

/** Duplicate items beside themselves (Ctrl+D): 4 m east, unpinned, Claude's mark gone. One step. */
export async function duplicateItems(store: DocumentStore, setId: string, ids: readonly string[]): Promise<string[]> {
  const set = setOf(store.get(), setId)
  if (!set) return []
  const made: string[] = []
  const shadow = { items: { ...set.items } }
  let last = itemsInOrder(set).at(-1)?.rank ?? null
  const add: Record<string, SetItem> = {}
  for (const id of ids) {
    const it = set.items[id]
    if (!it) continue
    const nid = freeItemId(shadow, it.kind)
    const copy: SetItem = structuredClone(it)
    delete copy.pinned
    delete copy.owner
    if (copy.at) copy.at = [r2(copy.at[0] + 4), copy.at[1]]
    if (copy.points) copy.points = copy.points.map(([x, z]) => [r2(x + 4), z] as Vec2)
    last = rankBetween(last, null)
    copy.rank = last
    shadow.items[nid] = copy
    add[nid] = copy
    made.push(nid)
  }
  if (!made.length) return []
  await updateDoc(store, (d) => {
    const s = setsOf(d)[setId]
    if (s) Object.assign(s.items, add)
  }, `duplicate ${quoted(set, ids)}`)
  return made
}

/** Change the set's own fields (name, site) as the person's step. */
export async function changeSet(store: DocumentStore, setId: string, fn: (s: SetEntity) => void, words: string): Promise<boolean> {
  if (!setOf(store.get(), setId)) return false
  await updateDoc(store, (d) => {
    const s = setsOf(d)[setId]
    if (s) fn(s)
  }, words)
  return true
}

/** A proposal-shaped patch (set-plan.schema.json PROPOSAL; an issue's fix_patch, owner O6): `set` changes fields,
 *  `add` adds whole items, `remove` takes items out. */
export interface Proposal {
  base_version?: number
  set?: Record<string, Record<string, unknown>>
  add?: (Partial<SetItem> & { id: string; kind: string })[]
  remove?: string[]
  /** Claude's reason per item, one map {itemId: text} (owner O6). */
  why?: Record<string, string>
  /** The site's new sides, a scale of everything about a point (the engine works it out: what it accepts says the
   *  item, camera and site changes it came to, and no scale), the whole list of phases, and the camera changes
   *  (features/set-phases.clan). */
  site?: { w?: number; d?: number }
  scale?: { by: number; about?: [number, number] }
  phases?: SetPhaseRow[]
  cameras?: SetCameraOps
  /** Camera move changes (features/set-phases-more.clan): a removed camera's moves are among the removes. */
  moves?: SetMoveOps
  /** In what the engine accepted of a scale: the scale it applied, for the drawing under the plan (which the engine
   *  never sees: planSite). */
  scaled?: { by: number; about: [number, number] }
}

/** Write the changes the engine accepted from a proposal (pins already respected by it) as ONE step: the Fix button
 *  and, later, a reviewed proposal (set-agent) both land here, so there is one path that could touch a pin. */
export async function writeAccepted(store: DocumentStore, setId: string, accepted: Proposal, words: string): Promise<boolean> {
  const set = setOf(store.get(), setId)
  if (!set) return false
  const sets = Object.entries(accepted.set ?? {}).filter(([id]) => set.items[id])
  const removes = (accepted.remove ?? []).filter((id) => set.items[id])
  const adds = accepted.add ?? []
  const site = accepted.site && Object.keys(accepted.site).length ? accepted.site : null
  const phases = accepted.phases?.length ? accepted.phases : null
  const cams = accepted.cameras
  const camSets = Object.entries(cams?.set ?? {}).filter(([id]) => set.cameras?.[id])
  const camRemoves = (cams?.remove ?? []).filter((id) => set.cameras?.[id])
  const camAdds = (cams?.add ?? []).filter((a) => !set.cameras?.[a.id])
  const mv = accepted.moves
  const moveSets = Object.entries(mv?.set ?? {}).filter(([id]) => set.camera_paths?.[id])
  const moveRemoves = (mv?.remove ?? []).filter((id) => set.camera_paths?.[id])
  const moveAdds = (mv?.add ?? []).filter((a) => !set.camera_paths?.[a.id])
  if (!sets.length && !removes.length && !adds.length && !site && !phases && !camSets.length && !camRemoves.length && !camAdds.length && !moveSets.length && !moveRemoves.length && !moveAdds.length) return false
  let lastMove = Object.values(set.camera_paths ?? {}).map((m) => m.rank).filter((r): r is string => typeof r === 'string').sort().at(-1) ?? null
  const moveRanks = moveAdds.map(() => { try { lastMove = rankBetween(lastMove, null) } catch { lastMove = `${lastMove}V`.slice(0, 64) } return lastMove! })
  let lastCam = Object.values(set.cameras ?? {}).map((c) => c.rank).filter((r): r is string => typeof r === 'string').sort().at(-1) ?? null
  const camRanks = camAdds.map(() => { try { lastCam = rankBetween(lastCam, null) } catch { lastCam = `${lastCam}V`.slice(0, 64) } return lastCam! })
  let last = itemsInOrder(set).at(-1)?.rank ?? null
  const ranks = adds.map(() => (last = rankBetween(last, null)))
  await updateDoc(store, (d) => {
    const s = setsOf(d)[setId]
    if (!s) return
    for (const [id, fields] of sets) {
      const it = s.items[id]
      if (!it) continue
      for (const [k, v] of Object.entries(fields)) {
        if (k === 'pinned' || k === 'rank' || k === 'kind') continue
        if (v === null || v === undefined) delete it[k]
        else it[k] = structuredClone(v)
      }
    }
    for (const id of removes) delete s.items[id]
    if (removes.length) clearMentions(s.items, removes)
    adds.forEach((a, i) => {
      if (s.items[a.id]) return
      const { id, ...rest } = a
      s.items[id] = { ...structuredClone(rest), rank: ranks[i]! } as SetItem
    })
    // a new size keeps the drawing under the plan as it is; a scale takes it along (the same ground, more metres)
    if (site) s.site = { ...s.site, ...site }
    if (accepted.scaled && s.site.underlay) {
      const u = s.site.underlay, { by, about } = accepted.scaled
      s.site.underlay = {
        ...u, m_per_px: Math.round(u.m_per_px * by * 1e6) / 1e6, at: [r2(about[0] + (u.at[0] - about[0]) * by), r2(about[1] + (u.at[1] - about[1]) * by)],
        ...(u.cal ? { cal: { ...u.cal, m: r2(u.cal.m * by) } } : {}),
      }
    }
    if (phases) s.phases = phaseMap(phases)
    for (const [id, fields] of camSets) {
      const c = s.cameras?.[id] as Record<string, unknown> | undefined
      if (!c) continue
      for (const [k, v] of Object.entries(fields)) {
        if (k === 'rank') continue
        if (v === null || v === undefined) delete c[k]
        else c[k] = structuredClone(v)
      }
    }
    for (const id of camRemoves) { delete s.cameras?.[id]; if (s.views) delete s.views[id] }
    camAdds.forEach((a, i) => {
      const { id, ...rest } = a
      s.cameras ??= {}
      s.cameras[id] = { ...structuredClone(rest), rank: camRanks[i]! } as SetCamera
    })
    // the camera moves, after the cameras they are for
    for (const [id, fields] of moveSets) {
      const m = s.camera_paths?.[id] as Record<string, unknown> | undefined
      if (!m) continue
      for (const [k, v] of Object.entries(fields)) {
        if (k === 'rank') continue
        if (v === null || v === undefined) delete m[k]
        else m[k] = structuredClone(v)
      }
    }
    for (const id of moveRemoves) delete s.camera_paths?.[id]
    moveAdds.forEach((a, i) => {
      const { id, ...rest } = a
      s.camera_paths ??= {}
      s.camera_paths[id] = { ...structuredClone(rest), rank: moveRanks[i]! } as SetMove
    })
    if (s.camera_paths && !Object.keys(s.camera_paths).length) delete s.camera_paths
  }, words)
  return true
}

// ── build phases (features/set-phases.clan) ──────────────────────────────────────────────────────────────

/** A list of phases as the set keeps it: a map keyed by id, ordered by rank. */
export function phaseMap(list: readonly SetPhaseRow[]): Record<string, SetPhase> {
  const out: Record<string, SetPhase> = {}
  let last: string | null = null
  for (const { id, ...rest } of list) { last = rankBetween(last, null); out[id] = { ...rest, rank: last } }
  return out
}

/** Write the set's phases (the person's rename, date, add, remove or reorder), as one step. Items that named a phase
 *  now gone stop naming it in the same step, so one undo puts both back. */
export async function setPhases(store: DocumentStore, setId: string, list: readonly SetPhaseRow[], words: string): Promise<boolean> {
  const set = setOf(store.get(), setId)
  if (!set || !list.length) return false
  const ids = new Set(list.map((p) => p.id))
  await updateDoc(store, (d) => {
    const s = setsOf(d)[setId]
    if (!s) return
    s.phases = phaseMap(list.map((p) => { const o: SetPhaseRow = { id: p.id, name: p.name.trim().slice(0, 80) || 'Phase' }; if (p.start) o.start = p.start; if (p.end) o.end = p.end; if (p.note) o.note = p.note; return o }))
    for (const it of Object.values(s.items)) for (const f of ['phase_in', 'phase_out'] as const) if (typeof it[f] === 'string' && !ids.has(it[f] as string)) delete it[f]
    // a shot that showed a phase now gone shows All (features/set-phases-more.clan)
    for (const c of Object.values(s.cameras ?? {})) if (typeof c.phase === 'string' && !ids.has(c.phase)) delete c.phase
  }, words)
  return true
}
