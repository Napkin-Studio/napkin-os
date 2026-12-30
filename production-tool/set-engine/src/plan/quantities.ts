// Quantities (features/set-production-kit.clan, issue #553): what a plan needs hired or built, counted from the plan
// itself. Areas in m², runs in metres, pieces by count, and units by a unit's real size (schema.ts UNITS: 1,094 m² of
// trackway is 146 panels of 2.5 × 3 m). Pure functions over a compiled plan: no drawing, no three, no model.
//
// Every line says whether it is measured (read off the drawn geometry) or assumed (a unit count, or a size the plan
// left to a default), and how it was worked out, so nobody prices a guess as a measurement. Lines are totalled by the
// item's own `group` label, then by what the thing is.
import type { Json } from '../types'
import { CONTAINER, FURNITURE, KINDS, UNITS, type KitUnit } from './schema'

export type QuantityUnit = 'm²' | 'm' | 'each'
export type QuantityBasis = 'measured' | 'assumed'
export interface QuantityLine {
  /** The items' own `group` label ('' when they have none). */
  group: string
  /** The plan kind the line counts (a stall of a row is a `stall`). */
  kind: string
  /** What is counted, in words: "Trackway", "Trackway panel (2.5 × 3 m)", "Shade sail". */
  item: string
  quantity: number
  unit: QuantityUnit
  basis: QuantityBasis
  /** How the number was worked out and, for an assumed line, what it assumes. */
  how: string
  /** The plan items it counts. */
  ids: string[]
}
/** What Quantities reads of a compiled plan (plan/compile.ts Compiled). */
export interface QuantitySource { plan: Json; items: Map<string, Json>; paths: Map<string, Json>; trees: Json[] }

const LABEL: Record<string, string> = {
  stage: 'Stage', arch: 'Arch', wheel: 'Ferris wheel', stall: 'Stall', shop: 'Shop', toilet_block: 'Toilet block', tent: 'Tent', led_wall: 'LED wall',
  banner: 'Banner', sign: 'Sign', deck: 'Deck', prop: 'Prop', ride: 'Ride', line_array: 'Line array', giant_can: 'Giant can',
  existing: 'Existing building', bridge: 'Bridge', truss: 'Truss', portal: 'Signage portal', generator: 'Generator', water_point: 'Water point',
  path: 'Path', fence: 'Fence', area: 'Area', keep_out: 'Keep-out', pole_row: 'Pole', table_rule: 'Table', tree_scatter: 'Tree',
  furniture: 'Furniture', container: 'Container unit', water: 'Water',
}
const MADE: Record<string, string> = { trackway: 'Trackway', ground_mat: 'Ground mats', fence_panel: 'Temporary fence', crowd_barrier: 'Crowd barrier', stage_deck: 'Stage deck' }
const FORM: Record<string, string> = { sail: 'Shade sail', stretch: 'Stretch tent', pagoda: 'Pagoda kiosk' }

/** What a kind is called in a quantities line. */
export function quantityLabel(it: Json): string {
  if (it.made_of && MADE[it.made_of]) return MADE[it.made_of]
  if (it.kind === 'tent' && FORM[it.form]) return FORM[it.form]
  if (it.kind === 'bridge' && it.use) return it.use === 'vehicle' ? 'Vehicle bridge' : 'Pedestrian bridge'
  // features/set-kit-more.clan: each piece of furniture by its form, a container by its length and storeys, an AC plant
  if (it.kind === 'furniture') return FURNITURE[it.form]?.label ?? FURNITURE.sofa.label
  if (it.kind === 'container') { const st = it.storeys ?? 1; return `Container unit ${(it.w ?? CONTAINER.w) >= 9 ? 40 : 20} ft${st > 1 ? `, ${st} storeys` : ''}` }
  if (it.kind === 'generator' && it.form === 'ac') return 'AC plant'
  return LABEL[it.kind] ?? String(it.kind).replace(/_/g, ' ')
}
const polyArea = (P: [number, number][]): number => Math.abs(P.reduce((a, [x, z], i) => { const [x2, z2] = P[(i + 1) % P.length]; return a + x * z2 - x2 * z }, 0)) / 2
/** A count: single pieces and the pieces a row or a grid placed are one line. */
const COUNTED = 'Counted from the plan, the pieces of rows and grids included'
const n2 = (v: number): string => String(Math.round(v * 100) / 100)
/** A unit's size in words: "2.5 × 3 m", "3.5 m". */
export const unitSize = (u: KitUnit): string => (u.by === 'area' ? `${n2(u.w ?? 1)} × ${n2(u.l)} m` : `${n2(u.l)} m`)
/** How many whole units cover an area or a run (a hair under a whole unit is that unit, not one more). */
export const unitsFor = (u: KitUnit, amount: number): number => Math.max(0, Math.ceil(amount / (u.by === 'area' ? (u.w ?? 1) * u.l : u.l) - 1e-9))

/** The quantities of a compiled plan, totalled by group and by what each thing is; measured lines before assumed. */
export function quantities(C: QuantitySource): QuantityLine[] {
  const acc = new Map<string, QuantityLine>(), order: string[] = []
  const add = (it: Json, kind: string, item: string, unit: QuantityUnit, basis: QuantityBasis, how: string, q: number): void => {
    if (!(q > 0) || !Number.isFinite(q)) return
    const group = typeof it.group === 'string' ? it.group.trim() : '', key = [group, kind, item, unit, basis, how].join('\u0001')
    let line = acc.get(key); if (!line) { acc.set(key, line = { group, kind, item, quantity: 0, unit, basis, how, ids: [] }); order.push(key) }
    line.quantity += q; if (typeof it.id === 'string' && !line.ids.includes(it.id)) line.ids.push(it.id)
  }
  const units = (it: Json, amount: number, of: string): void => {
    const u = UNITS[it.made_of]; if (!u || !(amount > 0)) return
    const per = u.by === 'area' ? `${n2((u.w ?? 1) * u.l)} m²` : `${n2(u.l)} m`
    add(it, it.kind, `${u.label} (${unitSize(u)})`, 'each', 'assumed', `${of} ÷ ${per} a unit, rounded up for each item; no allowance for cuts, overlaps, gates or spares`, unitsFor(u, amount))
  }
  const list: Json[] = Array.isArray(C.plan?.items) ? C.plan.items : Object.entries(C.plan?.items ?? {}).map(([id, it]) => ({ ...(it as Json), id }))
  // what each row, grid or scatter made
  const pieces = new Map<string, Json[]>(); for (const r of C.items.values()) if (typeof r.group === 'string') pieces.set(r.group, [...(pieces.get(r.group) ?? []), r])
  const trees = new Map<string, number>(); for (const t of C.trees ?? []) trees.set(t.id, (trees.get(t.id) ?? 0) + 1)

  for (const it of list) {
    const id = it.id; if (typeof id !== 'string') continue
    const r = C.items.get(id), name = quantityLabel(it)
    if (it.kind === 'path') {
      const p = C.paths.get(id); if (!p?.S?.length) continue
      const L = p.S[p.S.length - 1].s, said = it.width != null, A = L * p.width
      add(it, 'path', name, 'm', 'measured', 'Length of the drawn line, along its middle', L)
      add(it, 'path', name, 'm²', said ? 'measured' : 'assumed', said ? 'Length × its width; ground where two paths cross is counted for both' : `Length × ${n2(p.width)} m, the width a path takes when the plan gives none`, A)
      units(it, A, 'Area')
    } else if (it.kind === 'fence') {
      if (!r?.line) continue
      const run = r.line.reduce((s: number, f: Json) => s + 2 * f.hw, 0)
      add(it, 'fence', name, 'm', 'measured', 'Length of the drawn line, less its gaps', run)
      units(it, run, 'Run')
    } else if (it.kind === 'area' || it.kind === 'keep_out') {
      if (!r?.area) continue
      // a named area is its own line (the car park, the display garden); ground cover is totalled by what it is made of
      const own = it.kind === 'area' && !it.made_of ? String(it.label ?? it.name ?? id) : null
      add(it, it.kind, own ? `Area: ${own}` : name, 'm²', 'measured', 'Area of the drawn outline', r.area)
      units(it, r.area, 'Area')
    } else if (it.kind === 'water') {
      // water as it is: ground, never priced as built water (a channel by its length and the ground it covers)
      if (!r?.area) continue
      const own = String(it.label ?? it.name ?? id)
      if (r.line) add(it, 'water', `Water: ${own}`, 'm', 'measured', 'Length of the drawn line, along its middle; the ground as it is', r.length)
      add(it, 'water', `Water: ${own}`, 'm²', 'measured', r.line ? 'Length × its width; the ground as it is' : 'Area of the drawn outline; the ground as it is', r.area)
    } else if (it.kind === 'table_rule') add(it, 'table_rule', 'Table', 'each', 'measured', 'Tables the plan placed in the area', r?.placed ?? 0)
    else if (it.kind === 'tree_scatter') add(it, 'tree_scatter', 'Tree', 'each', 'measured', 'Trees the plan placed', trees.get(id) ?? 0)
    else if (it.kind === 'pole_row') add(it, 'pole_row', 'Pole', 'each', 'measured', 'Poles the row placed', r?.poles?.length ?? 0)
    else if (pieces.has(id)) {
      // a row or a grid: its pieces, each as the kind it is
      // (by what each piece is: a row of sofas counts Lounge sofas; a piece with no form is its kind, as before)
      const what = new Map<string, [string, string, number]>(); for (const k of pieces.get(id)!) { const label = k.it?.form != null ? quantityLabel(k.it) : LABEL[k.kind] ?? k.kind, key = `${k.kind}\u0001${label}`; const e = what.get(key); if (e) e[2]++; else what.set(key, [k.kind, label, 1]) }
      for (const [kind, label, q] of what.values()) add(it, kind, label, 'each', 'measured', COUNTED, q)
    } else if (r?.foots) {
      add(it, it.kind, name, 'each', 'measured', COUNTED, 1)
      const f = r.foots[0], foot = f ? 4 * f.hw * f.hd : 0
      if (it.kind === 'tent') add(it, 'tent', `${name}, covered`, 'm²', 'measured', 'Its footprint: width × depth', foot)
      if (it.kind === 'existing') add(it, 'existing', `${name}, footprint`, 'm²', 'measured', Array.isArray(it.outline) ? 'Its footprint: the area of its outline' : 'Its footprint: width × depth', Array.isArray(it.outline) ? polyArea(it.outline) : foot)
      if (it.kind === 'deck') { add(it, 'deck', `${name}, area`, 'm²', it.w != null && it.d != null ? 'measured' : 'assumed', it.w != null && it.d != null ? 'Width × depth' : 'Width × depth, at the size a deck takes when the plan gives none', foot); units(it, foot, 'Area') }
      if (it.kind === 'bridge') add(it, 'bridge', `${name}, span`, 'm', it.span != null ? 'measured' : 'assumed', it.span != null ? 'Its span, ramps not counted' : 'The span a bridge takes when the plan gives none', it.span ?? 10)
      if (it.kind === 'truss') { const lift = it.lift ?? 0, span = it.span ?? 12; add(it, 'truss', 'Truss, run', 'm', it.span != null ? 'measured' : 'assumed', lift > 0.3 ? 'Its span and its two legs' : 'Its span', span + (lift > 0.3 ? 2 * lift : 0)) }
      if (it.kind === 'led_wall') add(it, 'led_wall', 'LED wall, screen', 'm²', it.w != null && it.h != null ? 'measured' : 'assumed', it.w != null && it.h != null ? 'Width × height of the screen' : 'Width × height, at the size a wall takes when the plan gives none', (it.w ?? 8) * (it.h ?? 4.5))
      if (it.kind === 'toilet_block') add(it, 'toilet_block', 'Toilet cubicle', 'each', it.n != null ? 'measured' : 'assumed', it.n != null ? 'The cubicles the block says' : 'One cubicle for each 1.45 m of the block', it.n ?? Math.max(1, Math.round((it.w || 14.5) / 1.45)))
    }
  }
  const rank = (k: string): number => { const i = KINDS.indexOf(k); return i < 0 ? KINDS.length : i }
  const lines = order.map((k) => acc.get(k)!).map((l) => ({ ...l, quantity: l.unit === 'each' ? Math.round(l.quantity) : Math.round(l.quantity * 10) / 10 }))
  // grouped lines first by their label, the ungrouped last; then the kit's own order; measured before assumed
  return lines.sort((a, b) => (a.group === b.group ? 0 : !a.group ? 1 : !b.group ? -1 : a.group.localeCompare(b.group, 'en')) || rank(a.kind) - rank(b.kind) || a.item.localeCompare(b.item, 'en') || (a.basis === b.basis ? 0 : a.basis === 'measured' ? -1 : 1))
}

/** One CSV cell: quoted when it must be, and a cell a spreadsheet would run as a formula is made plain text. */
const cell = (v: string | number): string => {
  if (typeof v === 'number') return String(v)
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}
export const QUANTITY_COLUMNS = ['Group', 'Item', 'Kind', 'Quantity', 'Unit', 'Measured or assumed', 'How it was worked out', 'Plan items'] as const
/** The lines as CSV (RFC 4180, CRLF), one row a line, in the order given. */
export function quantitiesCsv(lines: readonly QuantityLine[]): string {
  const rows = lines.map((l) => [l.group, l.item, l.kind, l.quantity, l.unit, l.basis === 'measured' ? 'Measured' : 'Assumed', l.how, l.ids.join(' ')])
  return [[...QUANTITY_COLUMNS], ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n'
}
