// The Set plan's kind table: every kind an item may be, every field each kind may say, the type, range and unit
// of each, what each kind needs, the limits, and how a value is put in its one form. Plain data and types, no
// runtime dependencies. It is the single source (PLAN D5) for:
//   - the validator (plan/validate.ts, ported from the prototype's engine/validate.js), and
//   - production-tool/contracts/set-plan.schema.json and set-kit.json, which scripts/schema.mjs generates from
//     this file. CI fails when the committed files differ from what it generates (node scripts/schema.mjs --check).
// Ported from docs/production-tool/set/prototype/engine/validate.js (cycle 9, CONTRACT-c9.md) with the changes
// set-contracts records (features/set-contracts.clan): items are a map keyed by item id and ordered by rank, ids
// and the item part of a reference use the patch path's characters, and a proposal carries a `why` per item and an
// issue an optional `fix_patch` (owner, O6).

// ── limits ──

export const LIMITS = {
  coord: 100000, // |any coordinate or length| in metres (100 km): past this, floats stop being exact
  siteMax: 20000, // a site side, metres
  minSpacing: 0.5, // every / pitch / panel, metres: closer than this is a unit slip, not a design
  maxCount: 200000, // n of any one crowd, walk or tree scatter
  maxPieces: 20000, // n of one generator (stalls, poles, panels)
  maxCells: 5000, // rows × cols of a grid
  pathSeconds: 600, // one camera move, seconds
  pathKeys: 500,
  maxPoints: 5000, // points of one path, fence or area
  textChars: 100000, // a sign's text as written (the sign itself shows at most Atlas.MAX_GRAPHEMES)
} as const

/** How much of a plan is read (canon): a list longer than maxList is refused unread; each item, camera and camera
 *  move is read with a budget of maxNodes values, the whole plan maxTotal; nothing deeper than maxDepth is copied. */
export const READ_LIMITS = { maxDepth: 40, maxNodes: 1e6, maxTotal: 8e6, maxList: 200000 } as const

/** How many entries a set's maps may hold. Not in the prototype (its items were a list). 1,000 items keeps 64 full
 *  sets (document.schema.json `sets` maxProperties) of dressed items (≈400 B each) near 26 MB, under the 32 MiB
 *  save; festival v2 is 29 items (4.2 KB) and a generator says hundreds of pieces in one item. */
export const MAP_LIMITS = { items: 1000, cameras: 100, camera_paths: 100 } as const
/** How many build phases a set may name (features/set-phases.clan): a build method is a handful of steps, not a calendar. */
export const PHASE_LIMITS = { max: 12 } as const

/** The engine's own form numbers, stored on the set (`engine: { plan_form, kit }`); a change of form is moved once,
 *  on open, by plan/migrate.ts. */
export const FORMS = { plan_form: 1, kit: 1 } as const

// ── ids, references and order ──

/** An item id, a camera id or a move id: the key of its map. The patch path's characters
 *  (patch.schema.json `path`: items/<id>/<field>), so a key never needs escaping. (The prototype allowed any letter,
 *  digit, _ - : [ ], up to 80.) */
export const ITEM_ID = '^[A-Za-z0-9_]{1,64}$'
/** A reference to an item: its id, then optionally a part the item makes (`food:aisle0`, a grid's aisle path) and a
 *  slot on it (`deck.top`). The engine reads the item as everything before the first `.` or `:`. */
export const REF = '^[A-Za-z0-9_]{1,64}(:[A-Za-z0-9_]{1,40})?(\\.[A-Za-z0-9_\\-\\[\\]]{1,40})?$'
/** A camera riding a wheel: `<wheel id>.gondola[<k>]`. */
export const CAMERA_ATTACH = '^[A-Za-z0-9_]{1,64}\\.gondola\\[[0-9]{1,3}\\]$'
/** The engine's own names for unnamed pinned items while pins are checked; no plan or proposal may use one. (The
 *  item id pattern can't make one; the validator still refuses it, as the prototype did.) */
export const RESERVED_ID = '^unnamed\\[[0-9]+\\]$'
/** The order of items, cameras and moves: a fractional key, the same as common.schema.json `$defs.rank`
 *  (scripts/schema.mjs --check fails if the two differ). */
export const RANK = '^[a-zA-Z][0-9A-Za-z]{0,63}$'
/** A camera's aspect written as text ("16:9", "4/5", "9x16"); its value must come to 0.2..5. */
export const ASPECT_TEXT = '^\\s*[0-9]+(\\.[0-9]+)?\\s*[:/x×]\\s*[0-9]+(\\.[0-9]+)?\\s*$'
/** A colour written as hex: #rgb, #rrggbb, 0x…, or bare; any case; spaces around are ignored. */
export const HEX_COLOUR = '^\\s*(#|0[xX])?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})\\s*$'

// ── the schema language ──

export type Unit = 'm' | 'degrees' | 's' | 'm²'
/** num: a number. size: above 0 (zero or negative is invalid_size); count: a whole number from lo to hi; spacing:
 *  lo is the closest spacing (a closer one is a unit slip); coord: a coordinate within ±LIMITS.coord. */
export interface NumField {
  readonly t: 'num'
  readonly lo?: number
  readonly hi?: number
  readonly unit?: Unit
  readonly size?: true
  readonly count?: true
  readonly int?: true
  readonly spacing?: true
  readonly coord?: true
}
export interface BoolField { readonly t: 'bool' }
export interface NullField { readonly t: 'null' }
/** Text of at most max characters; with pattern, it must match it. */
export interface StrField { readonly t: 'str'; readonly max: number; readonly pattern?: string }
export interface EnumField { readonly t: 'enum'; readonly vals: readonly string[] }
/** An item id (REF): what the item is placed on, from or by. */
export interface RefField { readonly t: 'ref' }
/** A structure's colour: 0xE41E2B, "#E41E2B", "0xE41E2B" or a CSS name; stored as a number. */
export interface ColorField { readonly t: 'color' }
/** A sign's colour: the same forms; stored as "#e41e2b". */
export interface CssField { readonly t: 'css' }
export interface TupleField { readonly t: 'tuple'; readonly ts: readonly Field[] }
export interface ListField { readonly t: 'list'; readonly of: Field; readonly max: number; readonly min: number }
export interface ObjField {
  readonly t: 'obj'
  readonly shape: Record<string, Field>
  readonly needs?: readonly Need[]
  /** A shared shape's name: the JSON Schema refers to it as #/$defs/<def> and set-kit.json lists it once. */
  readonly def?: string
}
/** One of several forms; `what` says the forms in words. The first that fits is taken; when a value was clearly
 *  meant as one form (an object with a field of that form), that form's own error is the one reported. */
export interface AnyField { readonly t: 'any'; readonly what: string; readonly alts: readonly Field[] }
/** `pinned`: false, true (everything but its look), or a list of PIN_PARTS. */
export interface PinField { readonly t: 'pin' }
/** A camera move's keys: checked as a whole (KEY, MOVE_RULES). */
export interface KeysField { readonly t: 'keys' }
export type Field =
  | NumField | BoolField | NullField | StrField | EnumField | RefField | ColorField | CssField
  | TupleField | ListField | ObjField | AnyField | PinField | KeysField

/** What an object or an item needs beyond its fields' own types. JSON Schema says each of these.
 *  - all: each field is given; with `when`, only when that field has that value; with `unless`, not when that field
 *    is given (or has that value).
 *  - any: at least one group of fields is given whole.
 *  - notBoth: the two fields are not both given. */
export interface Cond { readonly field: string; readonly is?: string | boolean }
export type Need =
  | { readonly all: readonly string[]; readonly when?: Cond; readonly unless?: Cond; readonly msg: string }
  | { readonly any: readonly (readonly string[])[]; readonly msg: string }
  | { readonly notBoth: readonly [string, string]; readonly msg: string }

const C = LIMITS.coord
const num = (o: Omit<NumField, 't'> = {}): NumField => ({ t: 'num', ...o })
const size = (hi: number = C, o: Omit<NumField, 't'> = {}): NumField => num({ size: true, hi, unit: 'm', ...o })
const coord = (): NumField => num({ lo: -C, hi: C, unit: 'm', coord: true })
const angle = (): NumField => num({ lo: -1e9, hi: 1e9, unit: 'degrees' })
const count = (hi: number = LIMITS.maxCount, lo = 0): NumField => num({ int: true, lo, hi, count: true })
const spacing = (hi: number = C): NumField => num({ lo: LIMITS.minSpacing, hi, unit: 'm', spacing: true })
const bool = (): BoolField => ({ t: 'bool' })
const NULL: NullField = { t: 'null' }
const str = (max = 200, pattern?: string): StrField => (pattern ? { t: 'str', max, pattern } : { t: 'str', max })
const en = (...vals: string[]): EnumField => ({ t: 'enum', vals })
const ref = (): RefField => ({ t: 'ref' })
const color = (): ColorField => ({ t: 'color' })
const css = (): CssField => ({ t: 'css' })
const tuple = (...ts: Field[]): TupleField => ({ t: 'tuple', ts })
const list = (of: Field, max = 1000, min = 0): ListField => ({ t: 'list', of, max, min })
const obj = (shape: Record<string, Field>, o: { needs?: readonly Need[]; def?: string } = {}): ObjField => ({ t: 'obj', shape, ...o })
const anyOf = (what: string, ...alts: Field[]): AnyField => ({ t: 'any', what, alts })
const pair = (): TupleField => tuple(coord(), coord())
const vec3 = (): TupleField => tuple(coord(), coord(), coord())
const points = (min = 2): ListField => list(pair(), LIMITS.maxPoints, min)

// ── shared shapes ──

const FIT = ['cover', 'fill', 'contain', 'stretch', 'tile']
const SIDES = ['south', 'north', 'east', 'west', 'front', 'back', 'left', 'right']

/** A sign or a picture on a surface. `image` names a picture (in the document, a ref: `ref_…`). */
export const ART_SLOT: ObjField = obj({
  text: str(LIMITS.textChars), sub: str(2000), bg: css(), fg: css(), align: en('left', 'center', 'right'), min_px: num({ lo: 4, hi: 400 }), blank_ok: bool(),
  copies: count(8, 1), lang: str(20), image: str(200), fit: en(...FIT), safe: num({ lo: 0, hi: 1 }), owner: str(200),
}, { def: 'artSlot' })
ART_SLOT.shape.tiles = list(anyOf('a picture or null', NULL, ART_SLOT), 64)
const artOf = (...slots: string[]): ObjField => obj(Object.fromEntries(slots.map((s) => [s, ART_SLOT])))

/** An area: at + w + d (turned by yaw), or poly. */
export const ZONE: ObjField = obj({ at: pair(), w: size(), d: size(), yaw: angle(), poly: points(3) }, {
  def: 'zone',
  needs: [
    { any: [['poly'], ['at']], msg: 'needs at: [x, z] and w, d (or poly)' },
    { any: [['poly'], ['w', 'd']], msg: 'needs both w and d (or poly)' },
  ],
})
/** Which way a structure faces. */
export const FACE: AnyField = anyOf('south, north, east, west, "path", { toward: [x, z] or an id } or { path: id }',
  en('south', 'north', 'east', 'west', 'path'),
  obj({ toward: anyOf('[x, z] or an item id', pair(), ref()), path: ref() }, { def: 'faceToward' }))
/** Placed beside another item. */
export const REL: ObjField = obj({ east_of: ref(), west_of: ref(), north_of: ref(), south_of: ref(), gap_m: num({ lo: 0, hi: 1000, unit: 'm' }) }, {
  def: 'rel',
  needs: [
    { any: [['east_of'], ['west_of'], ['north_of'], ['south_of']], msg: 'rel names no direction (east_of, west_of, north_of, south_of)' },
    { notBoth: ['east_of', 'west_of'], msg: 'rel says both east_of and west_of: pick one' },
    { notBoth: ['north_of', 'south_of'], msg: 'rel says both north_of and south_of: pick one' },
  ],
})

// ── items ──

/** Every item may say these. name, label, title, note, owner: a person's words about the item, for the outliner;
 *  nothing builds from them and none reaches the prompt (CONTRACT-c9 cycle 9). (In the prototype META also held
 *  id and kind; an item's id is now its key in `items`, and kind is checked against KINDS.) */
export const META: Record<string, Field> = {
  pinned: { t: 'pin' }, name: str(200), note: str(2000), label: str(200), title: str(200), owner: str(200), group: str(80),
  // (group: a person's own heading for the item, "Food village" or "Back of house": Quantities are totalled by it.)
  // when it stands (features/set-phases.clan): the id of the phase it goes in and of the phase it comes out. Unsaid, it
  // stands from the first phase and never comes out. Nothing builds from them: plan/phases.ts says what stands when.
  phase_in: str(64, ITEM_ID), phase_out: str(64, ITEM_ID),
}
/** A structure is placed by at (or on, attach, hang, rel) and turned by yaw or face. */
export const PLACE: Record<string, Field> = {
  at: pair(), yaw: angle(), face: FACE, on: ref(), attach: ref(), hang: ref(), rel: REL, x_off: coord(), inside: ref(), overlap_ok: bool(), on_path_ok: bool(),
  tint: color(), closed: bool(), boarding: pair(), entrance: bool(), inward: num({ lo: -1, hi: 1 }),
  // it floats (a stage on a pontoon): it may stand in water (checks/water.ts)
  afloat: bool(),
}
const truss = (): NumField => num({ lo: 0.2, hi: 2, unit: 'm' }) // a truss section: a real one is 0.3–0.6 m
const opening = obj({ face: en(...SIDES), side: en(...SIDES), from: num({ lo: -1000, hi: 1000 }), to: num({ lo: -1000, hi: 1000 }), w: size(), at: coord() }, {
  def: 'tentOpening',
  needs: [{ any: [['face'], ['side']], msg: 'needs face (which wall it is in)' }],
})
const banner = { w: size(), h: size(), lift: num({ lo: 0, hi: 200, unit: 'm' }), d: size(), art: artOf('face') }

// ── what an item is made of, and the production kit (features/set-production-kit.clan) ──

/** A hired unit with a real size, so a run or an area can be counted in units. by: 'area' (w × l, laid edge to
 *  edge) or 'run' (l, end to end). Metres. */
export interface KitUnit { readonly label: string; readonly by: 'area' | 'run'; readonly l: number; readonly w?: number }
export const UNITS: Record<string, KitUnit> = {
  trackway: { label: 'Trackway panel', by: 'area', w: 2.5, l: 3 },
  ground_mat: { label: 'Ground mat', by: 'area', w: 2.4, l: 1.2 },
  fence_panel: { label: 'Temporary fence panel', by: 'run', l: 3.5 },
  crowd_barrier: { label: 'Crowd barrier', by: 'run', l: 2.3 },
  stage_deck: { label: 'Stage deck', by: 'area', w: 2, l: 1 },
}
/** Which units each kind may say it is made of (`made_of`). */
export const MADE_OF: Record<string, readonly string[]> = {
  path: ['trackway', 'ground_mat'], area: ['trackway', 'ground_mat'], fence: ['fence_panel', 'crowd_barrier'], deck: ['stage_deck'],
}
const madeOf = (kind: string): EnumField => en(...MADE_OF[kind])
/** How a tent is made: a marquee (the default), a shade sail or a stretch tent (both open on every side unless
 *  `openings` says otherwise, so people and tables go under them: plan/shelter.ts), or a pagoda. */
export const TENT_FORMS = ['marquee', 'sail', 'stretch', 'pagoda'] as const
/** Hospitality furniture (features/set-kit-more.clan; issue #531): one `furniture` kind whose `form` says the piece.
 *  label: what Quantities and the Kit call it; w, d, h: its size when the plan gives none (metres); seats: how many
 *  people a seated crowd zone puts on it. The Kit, the relay's kit text and Quantities read this one table. */
export interface FurnitureForm { readonly label: string; readonly w: number; readonly d: number; readonly h: number; readonly seats: number }
export const FURNITURE: Record<string, FurnitureForm> = {
  sofa: { label: 'Lounge sofa', w: 2, d: 0.9, h: 0.85, seats: 3 },
  armchair: { label: 'Armchair', w: 0.9, d: 0.9, h: 0.85, seats: 1 },
  lounge_set: { label: 'Lounge set', w: 3.6, d: 3, h: 0.85, seats: 6 },
  coffee_table: { label: 'Coffee table', w: 1.2, d: 0.6, h: 0.45, seats: 0 },
  poseur: { label: 'Poseur table', w: 0.7, d: 0.7, h: 1.1, seats: 0 },
  counter: { label: 'Reception counter', w: 3, d: 0.8, h: 1.1, seats: 0 },
  planter: { label: 'Planter', w: 1.2, d: 0.5, h: 0.95, seats: 0 },
  screen: { label: 'Partition screen', w: 2, d: 0.12, h: 2, seats: 0 },
  pod: { label: 'Meeting pod', w: 2.4, d: 2.4, h: 2.4, seats: 0 },
}
export const FURNITURE_FORMS = Object.keys(FURNITURE)
/** A generator set's forms: a generator (the default) or an AC plant. */
export const GENERATOR_FORMS = ['generator', 'ac'] as const
/** A modular container unit: one storey's size (a 20 ft unit; a 40 ft unit is 12.2 m long). */
export const CONTAINER = { w: 6.1, d: 2.44, storeyH: 2.6, longW: 12.2 } as const
/** An existing building's outline: at most this many corners. */
export const OUTLINE_MAX = 500

/** The structures: one kit piece each (kit/prefabs.ts STRUCTURES). Each also takes META and PLACE. */
export const STRUCTURES: Record<string, Record<string, Field>> = {
  stage: { w: size(), d: size(), h: size(), deck: size(6), towers: bool(), s: truss(), art: artOf('led', 'tower') },
  arch: { span: size(), h: size(), s: truss(), art: artOf('banner') },
  wheel: { r: size(200, { lo: 2 }), n: count(96, 6), gondolas: count(96), s: truss(), spin: num({ lo: -10, hi: 10 }), turn_s_per_rev: num({ lo: 1, hi: 3600, unit: 's' }), hub_h: size() },
  stall: { w: size(), d: size(), h: size(), color: color(), flags: bool(), art: artOf('fascia') },
  shop: { w: size(), d: size(), h: size(), storeys: count(8, 1), color: color(), awning: color(), flags: bool(), art: artOf('fascia') },
  toilet_block: { n: count(500, 1), w: size(), d: size(), h: size() },
  tent: { w: size(), d: size(), h: size(), color: color(), form: en(...TENT_FORMS), openings: list(anyOf('a side name (south, north, east, west, front, back, left or right) or { face, from, to }', en(...SIDES), opening), 16) },
  led_wall: { w: size(), h: size(), lift: num({ lo: 0, hi: 200, unit: 'm' }), thick: size(5), art: artOf('face') },
  banner,
  deck: { w: size(), d: size(), h: size(20), made_of: madeOf('deck') },
  prop: { w: size(), d: size(), h: size(), color: color() },
  ride: { pivot_h: size(200, { lo: 1 }), arm: size(200), swing_deg: num({ lo: 0, hi: 180, unit: 'degrees' }), period_s: num({ lo: 0.5, hi: 600, unit: 's' }), hull: tuple(size(), size(), size()) },
  line_array: { boxes: count(32, 1) },
  giant_can: { r: size(), h: size(), color: color(), art: artOf('label') },
  sign: banner,
  // An existing building: a footprint and a height that are already there. No fix moves it and the Producer leaves
  // it where it is unless the person asks (checks/index.ts, relay/setplan.py).
  // outline (features/set-kit-more.clan): its own shape, corners in metres from `at`, turned by `yaw`.
  existing: { w: size(), d: size(), h: size(), color: color(), outline: list(pair(), OUTLINE_MAX, 3) },
  // Production kit. A bridge: span long, w wide, its deck h above the ground, a ramp at each end.
  bridge: { span: size(), w: size(), h: size(20), use: en('vehicle', 'pedestrian') },
  truss: { span: size(), lift: num({ lo: 0, hi: 200, unit: 'm' }), s: truss() },
  portal: { span: size(), h: size(), s: truss(), art: artOf('banner') },
  generator: { w: size(), d: size(), h: size(), kva: num({ lo: 1, hi: 5000 }), form: en(...GENERATOR_FORMS) },
  water_point: { w: size(), d: size(), h: size(), taps: count(50, 1) },
  // Hospitality (features/set-kit-more.clan): a piece of furniture (FURNITURE), and a modular container unit.
  furniture: { form: en(...FURNITURE_FORMS), w: size(), d: size(), h: size(), color: color(), seats: count(12), slats: bool(), art: artOf('face') },
  container: { w: size(), d: size(), h: size(), storeys: count(3, 1), glazed: bool(), color: color(), art: artOf('side') },
}
const STRUCT_KINDS = Object.keys(STRUCTURES)

const ROWS: Record<string, Field> = { names: list(str(400), LIMITS.maxPieces), sign: ART_SLOT, flags: bool(), h: size(), storeys: count(8, 1) }
const shopRow: Record<string, Field> = {
  ...ROWS, along: ref(), size: tuple(size(), size()), from: coord(), to: coord(), side: en('left', 'right', 'both'), gap: num({ lo: 0, hi: 1000, unit: 'm' }),
  n: count(LIMITS.maxPieces), setback: num({ lo: -100, hi: 1000, unit: 'm' }), avoid_paths: bool(), colors: list(color(), 1000), awnings: list(color(), 1000),
}
const fenceGap = anyOf('{ item: id } or { at: [x, z], width }',
  obj({ item: ref() }, { def: 'fenceGapItem', needs: [{ all: ['item'], msg: 'needs item' }] }),
  obj({ at: pair(), width: size() }, { def: 'fenceGapAt', needs: [{ all: ['at', 'width'], msg: 'needs at and width' }] }))

/** The generators (many pieces from one item) and the rules (paths, people, tables, trees). Each also takes META. */
export const GENERATORS: Record<string, Record<string, Field>> = {
  stall_grid: { ...ROWS, at: pair(), yaw: angle(), face: FACE, stall: tuple(size(), size()), cols: count(500, 1), rows: count(500, 1), pitch: spacing(), aisle: size(), back: num({ lo: 0, hi: 1000, unit: 'm' }), color: color() },
  shop_row: shopRow,
  stall_row: shopRow,
  row: { at: pair(), from: pair(), to: pair(), n: count(LIMITS.maxPieces, 1), size: tuple(size(), size()), piece: en(...STRUCT_KINDS), h: size(), storeys: count(8, 1), yaw: angle(), face: FACE, square: bool(),
    // each piece's form (a row of sofas, of pagodas): passed as a tent's, a furniture's or a generator's form
    form: en(...new Set<string>([...TENT_FORMS, ...FURNITURE_FORMS, ...GENERATOR_FORMS])) },
  pole_row: {
    along: ref(), points: points(), n: count(LIMITS.maxPieces, 1), every: spacing(), side: en('left', 'right', 'both', 'outer'), offset: num({ lo: -1000, hi: 1000, unit: 'm' }), h: size(200), yaw: angle(), face: FACE,
    banner: obj({ w: size(), h: size(), fit: en(...FIT) }, { def: 'poleBanner', needs: [{ all: ['w', 'h'], msg: 'needs both w and h' }] }),
    art: list(anyOf('a sign or null', NULL, ART_SLOT), LIMITS.maxPieces), flag: obj({ w: size(20), h: size(20), colors: list(color(), 64, 1) }, { def: 'poleFlag' }),
  },
  fence: {
    points: points(), loop: bool(), on_path_ok: bool(), panel: spacing(), thick: size(5), gaps: list(fenceGap, 500), made_of: madeOf('fence'),
    wrap: obj({ ...ART_SLOT.shape, h: size(20), images: list(ART_SLOT, 1000) }, { def: 'fenceWrap' }),
  },
  banner_row: { along: anyOf('a fence id or a list of them', ref(), list(ref(), 100, 1)), every: spacing(), w: size(), h: size(), art: ART_SLOT },
  bunting: { along: ref(), every: spacing(), h: size(200), sag: num({ lo: 0, hi: 50, unit: 'm' }), colors: list(color(), 64, 1), from_row: ref(), from: coord(), to: coord(), flag: size(5) },
  path: { points: points(), shape: en('circle', 'lemniscate'), center: pair(), r: size(), a: size(), samples: count(2000, 8), width: size(1000), curve: bool(), loop: bool(), closed: bool(), made_of: madeOf('path') },
  crowd_zone: { zone: ZONE, n: count(), density_max: num({ lo: 0.05, hi: 10 }), face: anyOf('[x, z] or an item id', pair(), ref()), mood: str(24), queue: bool(), seated: bool(), keep_paths_clear: bool() },
  queue: { for: ref(), n: count(), len: tuple(count(1000), count(1000)) },
  walk: { along: ref(), n: count() },
  seated: {},
  table_rule: { zone: ZONE, per_m2: num({ lo: 0.5, hi: 1e6, unit: 'm²' }), count: count(), max: count(), keep_clear: num({ lo: 0, hi: 100, unit: 'm' }), seats: count(16) },
  tree_scatter: {
    points: points(1), n: count(), ring: tuple(coord(), coord(), num({ lo: 0, hi: C, unit: 'm' }), size()), band: tuple(num({ lo: 0, hi: C, unit: 'm' }), size()),
    squash: num({ lo: 0.05, hi: 20 }), zone: ZONE, keep_clear: num({ lo: 0, hi: 100, unit: 'm' }), crown_y: size(100), crown_r: size(100),
  },
  // Ground that is not a crowd: a labelled area (a car park, a garden, a truck bay), and ground nothing may stand on.
  area: { zone: ZONE, color: color(), made_of: madeOf('area') },
  keep_out: { zone: ZONE },
  // Ground covered by water, as it is (features/set-kit-more.clan): a zone (a pond, a lake) or a channel along points
  // with a width (a river; loop: a ring, a moat). People are never placed in it; only a bridge or an afloat structure stands in it.
  water: { zone: ZONE, points: points(), width: size(1000), loop: bool(), curve: bool(), color: color() },
}

/** What each kind is: a structure (one kit piece), a generator (many pieces) or a rule (paths, people, tables,
 *  trees). plan.js RULE_KINDS and GEN_KINDS. */
export type KindGroup = 'structure' | 'generator' | 'rule'
export const RULE_KINDS = ['path', 'crowd_zone', 'queue', 'walk', 'seated', 'table_rule', 'tree_scatter', 'area', 'keep_out', 'water'] as const
export const GEN_KINDS = ['stall_grid', 'shop_row', 'stall_row', 'row', 'pole_row', 'fence', 'banner_row', 'bunting'] as const
export const KIND_GROUP: Record<string, KindGroup> = Object.fromEntries([
  ...STRUCT_KINDS.map((k) => [k, 'structure'] as const),
  ...GEN_KINDS.map((k) => [k, 'generator'] as const),
  ...RULE_KINDS.map((k) => [k, 'rule'] as const),
])
/** Two names for one kind's fields: a sign is a banner, a stall_row a shop_row (the engine builds each its own way). */
export const SAME_FIELDS_AS: Record<string, string> = { sign: 'banner', stall_row: 'shop_row' }
/** Every kind, in table order. */
export const KINDS: readonly string[] = [...STRUCT_KINDS, ...Object.keys(GENERATORS)]
/** Each kind's whole field table: META + PLACE + its own for a structure, META + its own for the rest. */
export const SCHEMAS: Record<string, Record<string, Field>> = Object.fromEntries([
  ...Object.entries(STRUCTURES).map(([k, v]) => [k, { ...META, ...PLACE, ...v }] as const),
  ...Object.entries(GENERATORS).map(([k, v]) => [k, { ...META, ...v }] as const),
])

/** The production kit: what the Kit offers beyond one tile a kind, each a kind with the fields that make it that
 *  piece. `at`, `points` or `zone` are given where it is placed. The web's Kit and the Producer's kit text read this. */
export interface KitEntry { readonly id: string; readonly label: string; readonly catalog: string; readonly kind: string; readonly fields: Readonly<Record<string, unknown>> }
export const PRODUCTION_KIT: readonly KitEntry[] = [
  { id: 'area', label: 'Area', catalog: 'Site', kind: 'area', fields: {} },
  { id: 'existing', label: 'Existing building', catalog: 'Site', kind: 'existing', fields: { w: 20, d: 12, h: 8 } },
  { id: 'keep_out', label: 'Keep-out', catalog: 'Site', kind: 'keep_out', fields: {} },
  { id: 'trackway', label: 'Trackway', catalog: 'Ground & fencing', kind: 'path', fields: { made_of: 'trackway', width: 3 } },
  { id: 'ground_mat', label: 'Ground mats', catalog: 'Ground & fencing', kind: 'area', fields: { made_of: 'ground_mat' } },
  { id: 'fence_panel', label: 'Fence panels', catalog: 'Ground & fencing', kind: 'fence', fields: { made_of: 'fence_panel', panel: 3.5 } },
  { id: 'crowd_barrier', label: 'Crowd barrier', catalog: 'Ground & fencing', kind: 'fence', fields: { made_of: 'crowd_barrier', panel: 2.3 } },
  { id: 'vehicle_bridge', label: 'Vehicle bridge', catalog: 'Ground & fencing', kind: 'bridge', fields: { use: 'vehicle', span: 12, w: 4, h: 1.2 } },
  { id: 'pedestrian_bridge', label: 'Pedestrian bridge', catalog: 'Ground & fencing', kind: 'bridge', fields: { use: 'pedestrian', span: 10, w: 2, h: 1.2 } },
  { id: 'stage_deck', label: 'Stage deck', catalog: 'Structures & power', kind: 'deck', fields: { made_of: 'stage_deck', w: 8, d: 6, h: 1 } },
  { id: 'truss', label: 'Truss', catalog: 'Structures & power', kind: 'truss', fields: { span: 12, lift: 6 } },
  { id: 'portal', label: 'Signage portal', catalog: 'Structures & power', kind: 'portal', fields: { span: 8, h: 5 } },
  { id: 'generator', label: 'Generator', catalog: 'Structures & power', kind: 'generator', fields: { w: 3, d: 1.2, h: 1.8 } },
  { id: 'water_point', label: 'Water point', catalog: 'Structures & power', kind: 'water_point', fields: { w: 1.2, d: 0.6, h: 1.2 } },
  { id: 'shade_sail', label: 'Shade sail', catalog: 'Tents & cover', kind: 'tent', fields: { form: 'sail', w: 8, d: 8, h: 4 } },
  { id: 'stretch_tent', label: 'Stretch tent', catalog: 'Tents & cover', kind: 'tent', fields: { form: 'stretch', w: 15, d: 10, h: 5 } },
  { id: 'pagoda', label: 'Pagoda kiosk', catalog: 'Tents & cover', kind: 'tent', fields: { form: 'pagoda', w: 5, d: 5, h: 5, openings: ['front'] } },
  // features/set-kit-more.clan: water (a pond by its zone, a moat or a river by its points and width), AC plant, hospitality
  { id: 'water', label: 'Water', catalog: 'Site', kind: 'water', fields: {} },
  { id: 'moat', label: 'Moat or channel', catalog: 'Site', kind: 'water', fields: { width: 8 } },
  { id: 'ac_plant', label: 'AC plant', catalog: 'Structures & power', kind: 'generator', fields: { form: 'ac', w: 2, d: 1.2, h: 1.8 } },
  ...Object.entries(FURNITURE).map(([form, f]) => ({ id: form, label: f.label, catalog: 'Hospitality', kind: 'furniture', fields: { form, w: f.w, d: f.d, h: f.h } })),
  { id: 'container', label: 'Container unit', catalog: 'Hospitality', kind: 'container', fields: { w: CONTAINER.w, d: CONTAINER.d, h: CONTAINER.storeyH, storeys: 1 } },
]

/** What each kind needs beyond its fields' types (validate.js NEEDS). */
export const NEEDS: Record<string, readonly Need[]> = {
  stall_grid: [{ all: ['at'], msg: 'needs at' }],
  shop_row: [{ all: ['along'], msg: 'needs along' }],
  stall_row: [{ all: ['along'], msg: 'needs along' }],
  row: [{ all: ['from'], msg: 'needs from' }, { all: ['to'], msg: 'needs to' }],
  fence: [{ all: ['points'], msg: 'needs points' }],
  banner_row: [{ all: ['along'], msg: 'needs along' }],
  bunting: [{ all: ['along'], msg: 'needs along' }],
  walk: [{ all: ['along'], msg: 'needs along' }],
  crowd_zone: [{ all: ['zone'], msg: 'needs zone' }],
  table_rule: [{ all: ['zone'], msg: 'needs zone' }],
  area: [{ all: ['zone'], msg: 'needs zone' }],
  keep_out: [{ all: ['zone'], msg: 'needs zone' }],
  water: [{ any: [['zone'], ['points']], msg: 'needs zone (a pond or a lake) or points and a width (a channel)' }],
  pole_row: [{ any: [['along'], ['points']], msg: 'needs along (a path id) or points' }],
  path: [
    { any: [['points'], ['shape']], msg: 'needs points (or a shape)' },
    { all: ['r'], when: { field: 'shape', is: 'circle' }, unless: { field: 'points' }, msg: 'a circle needs r' },
    { all: ['a'], when: { field: 'shape', is: 'lemniscate' }, unless: { field: 'points' }, msg: 'a figure-eight needs a' },
  ],
  tree_scatter: [{ any: [['points'], ['ring'], ['band'], ['zone']], msg: 'needs points, ring, band or zone' }],
}

/** Rules across fields that JSON Schema cannot say; the validator checks them on every item. */
export const ITEM_RULES = {
  /** rows × cols of any item is at most this (a missing one counts as 1). */
  maxCells: { fields: ['rows', 'cols'], max: LIMITS.maxCells },
} as const

// ── pins and look (plan.js) ──

/** `pinned` is false (or absent), true (everything but its look), or a list of these. A value that is none of
 *  these ("true", 1, "yes") is read as true, with a warning: an unclear pin locks, it never unlocks. */
export const PIN_PARTS = ['pos', 'at', 'rot', 'rot_deg', 'yaw', 'size'] as const
/** The fields that place an item: what pinning pos or at locks. */
export const PLACE_FIELDS = ['at', 'on', 'attach', 'hang', 'rel', 'along', 'from', 'to', 'points', 'zone', 'side', 'setback', 'offset', 'lift', 'x_off', 'gap', 'from_row', 'shape', 'loop', 'curve', 'inside', 'center', 'gaps'] as const
/** What each pin part locks. */
export const PIN_FIELDS: Record<(typeof PIN_PARTS)[number], readonly string[]> = {
  pos: PLACE_FIELDS, at: PLACE_FIELDS, rot: ['yaw', 'face'], rot_deg: ['yaw', 'face'], yaw: ['yaw', 'face'],
  size: ['w', 'd', 'h', 'span', 'r', 'size', 'stall', 'n', 'rows', 'cols', 'pitch', 'aisle', 'back', 'storeys', 'width', 'panel', 'every', 'deck', 'hull', 'arm', 'pivot_h', 'thick', 'outline'],
}
/** What a pin leaves free: how a thing looks, never where it is or how big (CONTRACT-c9 cycle 7). */
export const LOOK_FIELDS = ['art', 'sign', 'names', 'color', 'colors', 'tint', 'flags', 'awning', 'awnings', 'wrap', 'banner', 'flag', 'label', 'note', 'title', 'mood', 'group', 'phase_in', 'phase_out'] as const
/** The fields that say when an item stands, not how it looks: a pin leaves them free too (they are in LOOK_FIELDS, the
 *  one list of what a pin leaves free), and nothing is built from them. */
export const PHASE_FIELDS = ['phase_in', 'phase_out'] as const

// ── the site, cameras and camera moves ──

/** A reference picture's id in the document (`ref_…`). */
export const REF_ID = '^ref_[0-9A-HJKMNP-TV-Z]{26}$'
/** A drawing under the plan (features/set-underlay.clan): one of the set's reference pictures laid on the ground in
 *  the room's Plan view, for tracing. ref: the picture; px: its size in pixels when it was picked; m_per_px: metres of
 *  ground per pixel; at: where its middle is on the site; yaw: its turn (as an item's: a bigger yaw is anticlockwise
 *  on the plan). cal: the two points clicked (in the picture's pixels) and the real length between them, when a
 *  person set the scale so. opacity, hidden and locked are how the room shows it. The engine reads none of it: it is
 *  never built, never in a still, and no proposal changes it. */
export const UNDERLAY: ObjField = obj({
  ref: str(40, REF_ID), px: tuple(count(100000, 1), count(100000, 1)), m_per_px: num({ size: true, hi: 1000, unit: 'm' }), at: pair(), yaw: angle(),
  opacity: num({ lo: 0, hi: 1 }), hidden: bool(), locked: bool(),
  cal: obj({ a: tuple(num({ lo: -1e6, hi: 1e6 }), num({ lo: -1e6, hi: 1e6 })), b: tuple(num({ lo: -1e6, hi: 1e6 }), num({ lo: -1e6, hi: 1e6 })), m: size() }, { needs: [{ all: ['a', 'b', 'm'], msg: 'needs both points and the length between them' }] }),
}, { needs: [{ all: ['ref', 'px', 'm_per_px', 'at'], msg: 'needs ref, px, m_per_px and at' }] })

/** The site: both sides in metres. use: an outdoor site (lanes 4 m) or a stand at a show (aisles 1.2 m). underlay: a
 *  drawing under the plan, for the room only. */
export const SITE: ObjField = obj({
  w: size(LIMITS.siteMax), d: size(LIMITS.siteMax), use: en('outdoor', 'stand'), underlay: UNDERLAY,
}, { def: 'site', needs: [{ all: ['w', 'd'], msg: `must be { w, d } in metres up to ${LIMITS.siteMax / 1000} km` }] })
/** A site whose use is not said is a stand when its longer side is at most this, else outdoor. */
export const STAND_MAX_SIDE = 30

/** A camera: a still from pos looking at look, or the plan view (plan: true), or riding a gondola (attach, with pos
 *  and look relative to it). Its id is its key in `cameras`; name is a person's label. */
export const CAMERA: ObjField = obj({
  name: str(80), pos: vec3(), look: vec3(), fov: num({ lo: 0.1, hi: 169.9, unit: 'degrees' }), aspect: anyOf('a number or "16:9"', num({ lo: 0.2, hi: 5 }), str(20, ASPECT_TEXT)),
  plan: bool(), at: pair(), half: size(), attach: str(80, CAMERA_ATTACH), note: str(2000), mode: str(40),
  // this shot is sent with the tents' roofs off (features/set-phases.clan; #558): the person's choice, per shot
  roof_off: bool(),
}, { def: 'camera', needs: [{ all: ['pos', 'look'], unless: { field: 'plan', is: true }, msg: 'needs pos and look ([x, y, z] in metres)' }] })
/** The value a camera's aspect must come to, however it is written. */
export const ASPECT_RANGE = { lo: 0.2, hi: 5 } as const
/** One key of a camera move. */
export const KEY: ObjField = obj({ t: num({ lo: 0, hi: 1e6, unit: 's' }), pos: vec3(), look: vec3(), fov: num({ lo: 0.1, hi: 169.9 }) }, {
  def: 'moveKey', needs: [{ all: ['pos'], msg: 'a key has no [x, y, z] pos' }, { all: ['t'], msg: 'a key has no time t' }],
})
/** A camera move. Its id is its key in `camera_paths`. */
export const MOVE: ObjField = obj({ name: str(80), keys: { t: 'keys' }, note: str(2000), camera: str(80), loop: bool() }, {
  def: 'move', needs: [{ all: ['keys'], msg: 'needs at least two keys' }],
})
/** What a move's keys must be: at least two, at most LIMITS.pathKeys, times going up (validator only), lasting at
 *  most LIMITS.pathSeconds (validator only). */
export const MOVE_RULES = { minKeys: 2, maxKeys: LIMITS.pathKeys, maxSeconds: LIMITS.pathSeconds } as const

/** The plan's own fields. items, cameras and camera_paths are maps keyed by id (ITEM_ID), each entry with a rank. */
export const TOP: Record<string, Field> = {
  name: str(200), version: count(Number.MAX_SAFE_INTEGER), title: str(200), note: str(2000), style: str(200),
}

// ── build phases (features/set-phases.clan) ──

/** A date as a phase says it: 2027-06-14. */
export const ISO_DATE = '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'
/** One phase of the build: its name (the person's), and optionally the days it starts and ends. Its id is its key in
 *  `phases` (the document's map, ordered by rank) and what an item's phase_in and phase_out name. */
export const PHASE: ObjField = obj({ name: str(80), start: str(10, ISO_DATE), end: str(10, ISO_DATE), note: str(2000) }, {
  def: 'phase', needs: [{ all: ['name'], msg: 'needs a name' }],
})
/** The phases of a set that names none (every set made before phases): build, show, dismantle. */
export const PHASE_DEFAULTS: readonly { id: string; name: string }[] = [
  { id: 'build', name: 'Build' }, { id: 'show', name: 'Show' }, { id: 'dismantle', name: 'Dismantle' },
]

// ── proposals and issues ──

/** Claude's (or a fix's) proposal: { base_version, set, add, remove } (plan.js proposalSteps), plus `why`.
 *  - set: { <item id>: { <field>: value } }, each field a leaf write items/<id>/<field>. A proposal can't change an
 *    item's id, kind, rank or pin (only a person pins); the engine refuses each such change if one comes anyway.
 *  - add: whole new items, each with its id (the key it will have); the web gives each a rank after the last item.
 *  - remove: item ids. Removing a pinned item, or one another item is placed from, is refused.
 *  - why: one short reason per item the proposal changes, adds or removes (owner, O6), shown on the review card. */
export const PROPOSAL = {
  maxSet: MAP_LIMITS.items, maxAdd: MAP_LIMITS.items, maxRemove: MAP_LIMITS.items,
  whyChars: 280,
  /** Fields a proposal's set may not name. */
  notSettable: ['id', 'kind', 'rank', 'pinned'],
  /** Fields of a camera a proposal's cameras.set may not name (its order is the person's). */
  cameraNotSettable: ['rank'],
  /** The lowest a proposed camera stands and the lowest it looks at, metres (the web's shots.ts ground and aimed: a
   *  look-at is never under the ground; #570, #574). */
  cameraMinY: 0.3, lookMinY: 0,
} as const
/** The other things a proposal may change (features/set-phases.clan), each optional, in the document's form only:
 *  - site: the site's new sides { w, d } (either or both). Its use is the person's.
 *  - scale: everything (items, cameras, the site's sides) scaled by `by` about the point `about` ([x, z], the site's
 *    middle when unsaid), as one change. The engine works out each field (plan/ops.ts); a pinned item keeps its place.
 *  - phases: the whole ordered list of phases, each { id, name, start?, end?, note? }. A phase items still name can't go.
 *  - cameras: { set: { id: { field: value } }, add: [{ id, …camera }], remove: [ids], why: { id: reason } }. */
export const SCALE: ObjField = obj({ by: num({ lo: 0.01, hi: 100 }), about: pair() }, { def: 'scale', needs: [{ all: ['by'], msg: 'needs by (the factor)' }] })

/** Every check an issue can be, and its level (plan.js LEVEL). */
export const ISSUE_LEVEL: Record<string, 'error' | 'warn' | 'info'> = {
  invalid_size: 'error', invalid_number: 'error', invalid_field: 'error', invalid_site: 'error', build_failed: 'error', too_many: 'error', relation_conflict: 'error', proposal_refused: 'error', unknown_kind: 'error', dup_id: 'error', unknown_ref: 'error', relation_cycle: 'error', invalid_camera: 'error', pinned_moved: 'error', stale_proposal: 'error',
  overlap: 'warn', out_of_site: 'warn', blocked_path: 'warn', path_narrowed: 'info', entrance_blocked: 'warn', fire_lane: 'warn', crowd_density: 'warn', motion_envelope: 'warn', low_clearance: 'warn',
  camera_inside: 'warn', camera_occluded: 'warn', near_clip: 'warn', camera_path_collides: 'warn', rule_unsatisfiable: 'warn',
  unknown_phase: 'warn', phase_order: 'warn',
  artwork_cut: 'warn', text_overflow: 'warn', font_missing: 'warn', artwork_distorted: 'warn', artwork_lowres: 'warn', artwork_empty: 'warn', artwork_unreadable: 'error', sign_empty: 'warn',
  keep_out: 'warn', opening_blocked: 'warn', in_water: 'warn', water_crossing: 'warn',
  artwork_small: 'info', slot_skipped: 'info', text_hyphenated: 'info', budget_calls: 'warn', budget_texture: 'warn', budget_tris: 'warn', artwork_soft: 'warn', font_fallback: 'warn', crowd_hidden: 'warn',
}
/** An issue: { check, id, msg, level } and, when the check has them, ids, field, count, fix (words) and fix_patch (a
 *  proposal without base_version, applied through the same pin-checked path; owner, O6). id and ids are the plan's
 *  own keys exactly as written: data, never put in a prompt. Other fields are the check's numbers (depth, gap,
 *  need, placed, wanted, …) for the interface. */
export const ISSUE = { idChars: 200, maxIds: 200, msgChars: 4000, fixChars: 2000, fieldChars: 200 } as const

// ── one form (canon) ──

/** How a plan is put in its one form, so the same document always compiles to the same scene however its JSON was
 *  written. The validator does each; the JSON Schema accepts every written form and says the stored one. */
export const CANON = {
  /** Object keys are deep-sorted; arrays keep their order. */
  sortKeys: true,
  /** A structure's colour (t: color) is stored as a number 0..0xffffff. */
  color: 'number',
  /** A sign's colour (t: css) is stored as "#rrggbb", lower case. */
  css: '#rrggbb',
  /** Colour names are matched without case and spaces around. */
  colourNames: 'case-insensitive, trimmed',
  /** A path's closed is its loop: loop takes closed's value when loop is unset, and closed is dropped. */
  pathClosedIsLoop: true,
  /** An unclear pinned value becomes true (locked), with a warning. */
  unclearPinIsTrue: true,
  /** site.use, when unsaid: stand when the longer side is at most STAND_MAX_SIDE m, else outdoor. */
  siteUseDefault: 'by size',
  /** A camera's aspect written as text becomes its number; absent stays absent (the checks assume 16:9). */
  aspectAsNumber: true,
  /** A field whose value is undefined is dropped. */
  dropUndefined: true,
  /** An existing building's outline with no `at` is in site coordinates: `at` becomes the middle of its bounds and the
   *  corners metres from it, turned back by its yaw (features/set-kit-more.clan). */
  outlineWithoutAt: 'site coordinates',
} as const

/** The CSS colour names (a sign's "white" / "black" / "gold" is how people write it). */
export const CSS_NAMES: Record<string, number> = {
  aliceblue: 0xf0f8ff, antiquewhite: 0xfaebd7, aqua: 0x00ffff, aquamarine: 0x7fffd4, azure: 0xf0ffff,
  beige: 0xf5f5dc, bisque: 0xffe4c4, black: 0x000000, blanchedalmond: 0xffebcd, blue: 0x0000ff, blueviolet: 0x8a2be2,
  brown: 0xa52a2a, burlywood: 0xdeb887, cadetblue: 0x5f9ea0, chartreuse: 0x7fff00, chocolate: 0xd2691e,
  coral: 0xff7f50, cornflowerblue: 0x6495ed, cornsilk: 0xfff8dc, crimson: 0xdc143c, cyan: 0x00ffff,
  darkblue: 0x00008b, darkcyan: 0x008b8b, darkgoldenrod: 0xb8860b, darkgray: 0xa9a9a9, darkgreen: 0x006400,
  darkgrey: 0xa9a9a9, darkkhaki: 0xbdb76b, darkmagenta: 0x8b008b, darkolivegreen: 0x556b2f, darkorange: 0xff8c00,
  darkorchid: 0x9932cc, darkred: 0x8b0000, darksalmon: 0xe9967a, darkseagreen: 0x8fbc8f, darkslateblue: 0x483d8b,
  darkslategray: 0x2f4f4f, darkslategrey: 0x2f4f4f, darkturquoise: 0x00ced1, darkviolet: 0x9400d3,
  deeppink: 0xff1493, deepskyblue: 0x00bfff, dimgray: 0x696969, dimgrey: 0x696969, dodgerblue: 0x1e90ff,
  firebrick: 0xb22222, floralwhite: 0xfffaf0, forestgreen: 0x228b22, fuchsia: 0xff00ff, gainsboro: 0xdcdcdc,
  ghostwhite: 0xf8f8ff, gold: 0xffd700, goldenrod: 0xdaa520, gray: 0x808080, green: 0x008000, greenyellow: 0xadff2f,
  grey: 0x808080, honeydew: 0xf0fff0, hotpink: 0xff69b4, indianred: 0xcd5c5c, indigo: 0x4b0082, ivory: 0xfffff0,
  khaki: 0xf0e68c, lavender: 0xe6e6fa, lavenderblush: 0xfff0f5, lawngreen: 0x7cfc00, lemonchiffon: 0xfffacd,
  lightblue: 0xadd8e6, lightcoral: 0xf08080, lightcyan: 0xe0ffff, lightgoldenrodyellow: 0xfafad2,
  lightgray: 0xd3d3d3, lightgreen: 0x90ee90, lightgrey: 0xd3d3d3, lightpink: 0xffb6c1, lightsalmon: 0xffa07a,
  lightseagreen: 0x20b2aa, lightskyblue: 0x87cefa, lightslategray: 0x778899, lightslategrey: 0x778899,
  lightsteelblue: 0xb0c4de, lightyellow: 0xffffe0, lime: 0x00ff00, limegreen: 0x32cd32, linen: 0xfaf0e6,
  magenta: 0xff00ff, maroon: 0x800000, mediumaquamarine: 0x66cdaa, mediumblue: 0x0000cd, mediumorchid: 0xba55d3,
  mediumpurple: 0x9370db, mediumseagreen: 0x3cb371, mediumslateblue: 0x7b68ee, mediumspringgreen: 0x00fa9a,
  mediumturquoise: 0x48d1cc, mediumvioletred: 0xc71585, midnightblue: 0x191970, mintcream: 0xf5fffa,
  mistyrose: 0xffe4e1, moccasin: 0xffe4b5, navajowhite: 0xffdead, navy: 0x000080, oldlace: 0xfdf5e6, olive: 0x808000,
  olivedrab: 0x6b8e23, orange: 0xffa500, orangered: 0xff4500, orchid: 0xda70d6, palegoldenrod: 0xeee8aa,
  palegreen: 0x98fb98, paleturquoise: 0xafeeee, palevioletred: 0xdb7093, papayawhip: 0xffefd5, peachpuff: 0xffdab9,
  peru: 0xcd853f, pink: 0xffc0cb, plum: 0xdda0dd, powderblue: 0xb0e0e6, purple: 0x800080, rebeccapurple: 0x663399,
  red: 0xff0000, rosybrown: 0xbc8f8f, royalblue: 0x4169e1, saddlebrown: 0x8b4513, salmon: 0xfa8072,
  sandybrown: 0xf4a460, seagreen: 0x2e8b57, seashell: 0xfff5ee, sienna: 0xa0522d, silver: 0xc0c0c0,
  skyblue: 0x87ceeb, slateblue: 0x6a5acd, slategray: 0x708090, slategrey: 0x708090, snow: 0xfffafa,
  springgreen: 0x00ff7f, steelblue: 0x4682b4, tan: 0xd2b48c, teal: 0x008080, thistle: 0xd8bfd8, tomato: 0xff6347,
  turquoise: 0x40e0d0, violet: 0xee82ee, wheat: 0xf5deb3, white: 0xffffff, whitesmoke: 0xf5f5f5, yellow: 0xffff00,
  yellowgreen: 0x9acd32,
}
