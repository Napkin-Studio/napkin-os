// The inspector, generated from the kind table (ui-spec §4.2; rework risk "a hand-written inspector per kind drifts
// from the schema"): every field of SCHEMAS[kind] gets a control by its type, a human label, a hint and a group from
// the label table below. A field with no row falls into Advanced under its raw name, so a new engine field shows on
// day one and is never hidden.
//
// `Field` is the schema language of production-tool/set-engine/src/plan/schema.ts (the single source, PLAN D5).

import type { Field } from '../../../set-engine/src/plan/schema'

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
  openings: { label: 'Openings', group: 'own' },
  lift: { label: 'Lift', group: 'own' },
  panel: { label: 'Panel', group: 'own' },
  gaps: { label: 'Gaps', group: 'own' },
  entrance: { label: 'Entrance', group: 'own' },
  closed: { label: 'Closed', group: 'own' },
  back: { label: 'Back gap', group: 'own' },
  piece: { label: 'Piece', group: 'own' },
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
    out.push({ name, field, control: controlOf(field), label: l?.label ?? name, group, ...(l?.hint ? { hint: l.hint } : {}) })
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
