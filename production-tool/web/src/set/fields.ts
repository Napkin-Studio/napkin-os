// The inspector, generated from the kind table (ui-spec §4.2; rework risk "a hand-written inspector per kind drifts
// from the schema"): every field of SCHEMAS[kind] gets a control by its type, a human label, a hint and a group from
// the label table below. A field with no row falls into Advanced under its raw name, so a new engine field shows on
// day one and is never hidden.
//
// `Field` is the schema language of production-tool/set-engine/src/plan/schema.ts (the single source, PLAN D5).

import { KIND_GROUP, type Field } from '../../../set-engine/src/plan/schema'
import type { SetItem, Vec2 } from './model'

export type { Field, NumField } from '../../../set-engine/src/plan/schema'

/** The controls (ui-spec §4.2's table, one row per schema type). */
export type Control =
  | 'length' // num with a unit m: number field + "m", scrub, arrows step 0.5 m
  | 'angle' // dial + number °, 15° detents
  | 'count' // stepper + number, lo..hi; 0 says "none"
  | 'number' // a plain number (with its unit, if any)
  | 'switch' // bool
  | 'segmented' // enum of 4 values or fewer
  | 'select' // enum of more than 4
  | 'item' // ref: an item picker (search list + eyedropper)
  | 'colour' // color (stored as a number) or css (stored #rrggbb): swatch + hex
  | 'xz' // `at`-like pair of coordinates: x and z side by side
  | 'tuple' // linked fields with a chain toggle
  | 'chips' // list of scalars
  | 'rows' // list of objects or pairs (points: read-only with a count, edited in the viewport)
  | 'group' // obj: a nested group
  | 'surface' // an art slot: the Surface card (Look, set-dressing)
  | 'mode' // anyOf: a mode switch, then that form's control
  | 'pin' // the pin control (in the inspector's head)
  | 'text' // str
  | 'textarea' // str of 2,000 or more (a note)
  | 'raw' // anything else: shown as JSON, read-only

const isPair = (f: Field) => f.t === 'tuple' && f.ts.length === 2 && f.ts.every((x) => x.t === 'num' && x.coord)

/** The control for a field, by its type alone (ui-spec §4.2). */
export function controlOf(f: Field): Control {
  switch (f.t) {
    case 'num':
      if (f.unit === 'degrees') return 'angle'
      if (f.count || f.int) return 'count'
      if (f.unit === 'm') return 'length'
      return 'number'
    case 'bool': return 'switch'
    case 'enum': return f.vals.length <= 4 ? 'segmented' : 'select'
    case 'ref': return 'item'
    case 'color': case 'css': return 'colour'
    case 'tuple': return isPair(f) ? 'xz' : 'tuple'
    case 'list': return f.of.t === 'obj' || f.of.t === 'tuple' || f.of.t === 'any' ? 'rows' : 'chips'
    case 'obj': return f.def === 'artSlot' ? 'surface' : 'group'
    case 'any': return 'mode'
    case 'pin': return 'pin'
    case 'str': return f.max >= 2000 ? 'textarea' : 'text'
    default: return 'raw'
  }
}

/** The inspector's groups, in Figma's order: where, how big, its own, look, people, advanced (ui-spec §4.1). */
export type FieldGroup = 'place' | 'size' | 'own' | 'look' | 'people' | 'advanced'
export const FIELD_GROUPS: readonly { group: FieldGroup; label: string; open: boolean }[] = [
  { group: 'place', label: 'Place', open: true },
  { group: 'size', label: 'Size', open: true },
  { group: 'own', label: 'Its own', open: true },
  { group: 'people', label: 'People', open: true },
  { group: 'look', label: 'Look', open: false },
  { group: 'advanced', label: 'Advanced', open: false },
]

export interface Label { label: string; group: FieldGroup; hint?: string }

/** The label table (ui-spec §4.2, set/panels/labels.ts): a human label, a group and a hint per field name. */
export const LABELS: Record<string, Label> = {
  at: { label: 'Place', group: 'place' },
  yaw: { label: 'Turn', group: 'place' },
  face: { label: 'Faces', group: 'place' },
  on: { label: 'On', group: 'place' },
  attach: { label: 'Attached to', group: 'place' },
  hang: { label: 'Hangs from', group: 'place' },
  rel: { label: 'Beside', group: 'place' },
  x_off: { label: 'Offset along', group: 'place' },
  inside: { label: 'Inside', group: 'place' },
  along: { label: 'Along', group: 'place' },
  from: { label: 'From', group: 'place' },
  to: { label: 'To', group: 'place' },
  side: { label: 'Side', group: 'place' },
  setback: { label: 'Setback', group: 'place', hint: 'from the path’s edge' },
  offset: { label: 'Offset', group: 'place' },
  points: { label: 'Points', group: 'place', hint: 'drag them in the view' },
  outline: { label: 'Outline', group: 'place', hint: 'its corners, drawn on the plan' },
  zone: { label: 'Area', group: 'place' },
  center: { label: 'Centre', group: 'place' },
  shape: { label: 'Shape', group: 'place' },
  loop: { label: 'Closed loop', group: 'place' },
  curve: { label: 'Curved', group: 'place' },
  w: { label: 'Width', group: 'size' },
  d: { label: 'Depth', group: 'size' },
  h: { label: 'Height', group: 'size' },
  r: { label: 'Radius', group: 'size' },
  span: { label: 'Span', group: 'size' },
  size: { label: 'Piece size', group: 'size' },
  stall: { label: 'Stall', group: 'size' },
  cols: { label: 'Columns', group: 'size' },
  rows: { label: 'Rows', group: 'size' },
  pitch: { label: 'Pitch', group: 'size', hint: 'centre to centre' },
  aisle: { label: 'Aisle', group: 'size', hint: 'an emergency lane needs 4 m' },
  width: { label: 'Width', group: 'size' },
  n: { label: 'How many', group: 'own' },
  every: { label: 'Every', group: 'own' },
  deck: { label: 'Deck height', group: 'own' },
  towers: { label: 'Side towers', group: 'own' },
  s: { label: 'Truss', group: 'own', hint: 'a real one is 0.3–0.6 m' },
  gondolas: { label: 'Gondolas', group: 'own' },
  storeys: { label: 'Storeys', group: 'own' },
  afloat: { label: 'Floats', group: 'own', hint: 'may stand on water' },
  seats: { label: 'Seats', group: 'own', hint: 'people a seated crowd puts on it' },
  slats: { label: 'Slatted', group: 'own' },
  glazed: { label: 'Glazed side', group: 'own' },
  openings: { label: 'Openings', group: 'own' },
  lift: { label: 'Lift', group: 'own' },
  panel: { label: 'Panel', group: 'own' },
  gaps: { label: 'Gaps', group: 'own' },
  entrance: { label: 'Entrance', group: 'own' },
  closed: { label: 'Closed', group: 'own' },
  back: { label: 'Back gap', group: 'own' },
  piece: { label: 'Piece', group: 'own' },
  made_of: { label: 'Made of', group: 'own', hint: 'counted in these units' },
  form: { label: 'Form', group: 'own', hint: 'a sail or a stretch tent is open underneath' },
  use: { label: 'For', group: 'own' },
  square: { label: 'Square to its line', group: 'place', hint: 'every piece turned alike' },
  kva: { label: 'Power (kVA)', group: 'own' },
  taps: { label: 'Taps', group: 'own' },
  group: { label: 'Group', group: 'own', hint: 'a heading for Quantities' },
  art: { label: 'Art', group: 'look' },
  sign: { label: 'Sign', group: 'look' },
  names: { label: 'Names', group: 'look' },
  color: { label: 'Colour', group: 'look' },
  colors: { label: 'Colours', group: 'look' },
  tint: { label: 'Tint', group: 'look' },
  flags: { label: 'Flags', group: 'look' },
  awning: { label: 'Awning', group: 'look' },
  awnings: { label: 'Awnings', group: 'look' },
  wrap: { label: 'Wrap', group: 'look' },
  banner: { label: 'Banner', group: 'look' },
  flag: { label: 'Flag', group: 'look' },
  mood: { label: 'Mood', group: 'people' },
  density_max: { label: 'Most per m²', group: 'people' },
  queue: { label: 'Queue', group: 'people' },
  seated: { label: 'Seated', group: 'people' },
  keep_paths_clear: { label: 'Keep paths clear', group: 'people' },
  overlap_ok: { label: 'May overlap', group: 'advanced' },
  on_path_ok: { label: 'May stand on a path', group: 'advanced' },
  note: { label: 'Note', group: 'advanced' },
  title: { label: 'Title', group: 'advanced' },
  name: { label: 'Name', group: 'advanced' },
  owner: { label: 'Made by', group: 'advanced' },
}

/** A hint for one kind's field, where the field's own hint is another kind's ('' says none). */
const KIND_HINTS: Record<string, string> = {
  'furniture.form': '', 'generator.form': 'an AC plant is a generator of form ac', 'row.form': 'the form of every piece',
  'container.w': '6.1 m is 20 ft, 12.2 m is 40 ft',
}

/** The names of the parts of a nested field that LABELS does not have. */
const PART_LABELS: Record<string, string> = { east_of: 'East of', west_of: 'West of', north_of: 'North of', south_of: 'South of', gap_m: 'Gap', poly: 'Outline', at: 'Middle' }
/** What a part of a nested field is called ("Beside" › "East of"). */
export const partLabel = (name: string): string => PART_LABELS[name] ?? LABELS[name]?.label ?? name.replace(/_/g, ' ')

/** Fields the inspector's head shows, not its groups. */
const IN_HEAD = new Set(['pinned', 'label'])

/** The people group belongs to crowds; on any other kind those fields are its own. */
const PEOPLE_KINDS = new Set(['crowd_zone', 'queue', 'walk', 'seated'])

export interface FieldRow { name: string; field: Field; control: Control; label: string; group: FieldGroup; hint?: string }

/** A kind's inspector, generated: its rows by group, in the schema's order within a group. */
export function inspectorRows(kind: string, schema: Record<string, Field>): FieldRow[] {
  const out: FieldRow[] = []
  for (const [name, field] of Object.entries(schema)) {
    if (IN_HEAD.has(name)) continue
    const l = LABELS[name]
    let group: FieldGroup = l?.group ?? 'advanced'
    if (group === 'people' && !PEOPLE_KINDS.has(kind)) group = 'own'
    if (PEOPLE_KINDS.has(kind) && name === 'n') group = 'people'
    const hint = KIND_HINTS[`${kind}.${name}`] ?? l?.hint
    out.push({ name, field, control: controlOf(field), label: l?.label ?? name, group, ...(hint ? { hint } : {}) })
  }
  const order = FIELD_GROUPS.map((g) => g.group)
  return out.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group))
}

/** Rows whose label or field name matches the search (Unreal-style: "aisle", "w"). */
export function searchRows(rows: readonly FieldRow[], q: string): FieldRow[] {
  const s = q.trim().toLowerCase()
  if (!s) return [...rows]
  return rows.filter((r) => r.label.toLowerCase().includes(s) || r.name.toLowerCase() === s || r.name.toLowerCase().includes(s))
}

/** A value typed into a number control, clamped to the field's range; null when it is not a number. */
export function readNumber(text: string, f: Field): number | null {
  const n = Number(String(text).replace(',', '.').replace(/[^0-9.eE+-]/g, ''))
  if (!Number.isFinite(n) || String(text).trim() === '') return null
  if (f.t !== 'num') return n
  let v = n
  if (f.int || f.count) v = Math.round(v)
  if (f.lo !== undefined) v = Math.max(f.lo, v)
  if (f.hi !== undefined) v = Math.min(f.hi, v)
  if (f.size && v <= 0) return null
  return v
}

// ── which items a field may name (#529: every dropdown listed every item, people and paths too) ─────────────────

const HOSTS = ['on', 'attach', 'hang'] as const
const DIRECTIONS_OF = ['east_of', 'west_of', 'north_of', 'south_of'] as const
const structure = (kind: string) => KIND_GROUP[kind] === 'structure'
const oneOf = (...kinds: string[]) => (kind: string) => kinds.includes(kind)

/** The kinds a field that names an item takes, as the engine reads them (plan/compile.ts): it is placed on, from or in
 *  a structure (a row, a grid, a path or a crowd has no one place to stand on); it runs along a path (a banner row
 *  along a fence); a queue is at something with a counter. */
export function refTakes(kind: string, field: string): (other: string) => boolean {
  if (field === 'along') return kind === 'banner_row' ? oneOf('fence') : kind ? oneOf('path') : oneOf('path', 'fence')
  if (field === 'path') return oneOf('path')
  if (field === 'from_row') return oneOf('shop_row', 'stall_row')
  if (field === 'for') return oneOf('stall', 'stall_grid', 'stall_row', 'wheel', 'ride')
  // what a thing can face: anything with one place of its own
  if (field === 'face') return (k) => structure(k) || k === 'stall_grid'
  if ([...HOSTS, ...DIRECTIONS_OF, 'inside'].includes(field as never)) return structure
  return () => true
}

/** The items an item is placed from: on, attached to, hung from or beside. */
function hostsOf(it: SetItem | undefined): string[] {
  const rel = (it?.rel ?? {}) as Record<string, unknown>
  return [...HOSTS.map((k) => it?.[k]), ...DIRECTIONS_OF.map((k) => rel[k])].filter((v): v is string => typeof v === 'string').map(refItem)
}

/** The items a field of `ids` may name, in the set's order: the kinds it takes, never themselves, and for a host never
 *  one that is itself placed from them (neither could be placed). */
export function refChoices(items: Record<string, SetItem>, ids: readonly string[], kind: string, field: string): string[] {
  const takes = refTakes(kind, field)
  const placing = [...HOSTS, ...DIRECTIONS_OF].includes(field as never)
  const from = (id: string, seen = new Set<string>()): boolean => {
    if (ids.includes(id)) return true
    if (seen.has(id)) return false
    seen.add(id)
    return hostsOf(items[id]).some((h) => from(h, seen))
  }
  return Object.keys(items).filter((id) => !ids.includes(id) && takes(items[id]!.kind) && !(placing && from(id)))
}

/** The item a reference names ("main.roof" is on "main"), and the part of it, if it says one. */
export const refItem = (ref: string): string => ref.split(/[.:]/)[0]!
export const refPart = (ref: string): string => ref.slice(refItem(ref).length + 1).replace(/_/g, ' ')

// ── which way an item faces ─────────────────────────────────────────────────────────────────────────────────

/** `face` in one form: a direction, the nearest path, an item, a path, or a spot on the ground. */
export type Facing =
  | { to: 'dir'; dir: string }
  | { to: 'item' | 'path'; id: string }
  | { to: 'spot'; at: Vec2 }

/** The compass words a `face` field takes (a crowd's takes none), or null when the field is not a facing. */
export function facingDirs(name: string, f: Field): readonly string[] | null {
  if (name !== 'face' || f.t !== 'any') return null
  const en = f.alts.find((a) => a.t === 'enum')
  return en?.t === 'enum' ? en.vals : []
}

const isSpot = (v: unknown): v is Vec2 => Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number')

/** A stored `face` read into its one form; null when there is none (or it is not one the picker knows). */
export function readFacing(v: unknown, dirs: readonly string[]): Facing | null {
  if (typeof v === 'string') return dirs.includes(v) ? { to: 'dir', dir: v } : dirs.length ? null : { to: 'item', id: v }
  if (isSpot(v)) return { to: 'spot', at: v }
  if (!v || typeof v !== 'object') return null
  const { toward, path } = v as { toward?: unknown; path?: unknown }
  if (typeof path === 'string') return { to: 'path', id: path }
  if (typeof toward === 'string') return { to: 'item', id: toward }
  return isSpot(toward) ? { to: 'spot', at: toward } : null
}

/** A facing as the field stores it: a structure's `{ toward }` or `{ path }`, a crowd's item or spot as it is. */
export function writeFacing(f: Facing, dirs: readonly string[]): unknown {
  if (f.to === 'dir') return f.dir
  if (f.to === 'path') return { path: f.id }
  const v = f.to === 'spot' ? f.at : f.id
  return dirs.length ? { toward: v } : v
}
