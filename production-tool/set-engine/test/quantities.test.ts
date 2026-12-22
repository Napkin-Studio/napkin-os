// Quantities (features/set-production-kit.clan, issue #553): counted from the plan itself. Areas in m², runs in
// metres, units by the unit's real size, totalled by group and kind, measured lines apart from assumed ones, and a CSV.
import { describe, expect, test } from 'vitest'
import { compile } from '../src/plan/compile'
import { quantities, quantitiesCsv, unitsFor, QUANTITY_COLUMNS, type QuantityLine } from '../src/plan/quantities'
import { UNITS } from '../src/plan/schema'
import type { Json } from '../src/types'
import festival from './fixtures/festival-v2.json'

const site = { w: 500, d: 400, use: 'outdoor' }
const plan = (items: Json): Json => ({ name: 'T', version: 0, site, items: Object.fromEntries(Object.entries<Json>(items).map(([id, it], i) => [id, { rank: `a${i}`, ...it }])) })
const q = (items: Json): QuantityLine[] => quantities(compile(plan(items)))
const line = (ls: QuantityLine[], item: string, unit: string): QuantityLine => { const f = ls.filter((l) => l.item === item && l.unit === unit); expect(f.length, `${item} in ${unit}`).toBe(1); return f[0] }

describe('units by their real size', () => {
  test('1,094 m² of trackway is 146 panels of 2.5 × 3 m', () => {
    expect(unitsFor(UNITS.trackway, 1094)).toBe(146)
    // a 364.67 m road laid 3 m wide
    const ls = q({ road: { kind: 'path', points: [[-182.335, 0], [182.335, 0]], width: 3, made_of: 'trackway' } })
    expect(line(ls, 'Trackway', 'm')).toMatchObject({ quantity: 364.7, basis: 'measured', kind: 'path', ids: ['road'] })
    expect(line(ls, 'Trackway', 'm²')).toMatchObject({ quantity: 1094, basis: 'measured' })
    const panels = line(ls, 'Trackway panel (2.5 × 3 m)', 'each')
    expect(panels).toMatchObject({ quantity: 146, basis: 'assumed' })
    expect(panels.how).toBe('Area ÷ 7.5 m² a unit, rounded up for each item; no allowance for cuts, overlaps, gates or spares')
  })
  test('an exact fit is not one more, and each run is rounded up on its own', () => {
    expect(unitsFor(UNITS.fence_panel, 35)).toBe(10)
    expect(unitsFor(UNITS.fence_panel, 35.01)).toBe(11)
    expect(unitsFor(UNITS.crowd_barrier, 23)).toBe(10)
    expect(unitsFor(UNITS.ground_mat, 2.88 * 10)).toBe(10)
    const ls = q({ a: { kind: 'path', points: [[0, 0], [10, 0]], width: 3, made_of: 'trackway' }, b: { kind: 'path', points: [[0, 50], [10, 50]], width: 3, made_of: 'trackway' } })
    expect(line(ls, 'Trackway', 'm²').quantity).toBe(60)
    expect(line(ls, 'Trackway panel (2.5 × 3 m)', 'each')).toMatchObject({ quantity: 8, ids: ['a', 'b'] })
  })
  test('a fence is its drawn run less its gaps, in panels of 3.5 m or barriers of 2.3 m', () => {
    const ls = q({
      perimeter: { kind: 'fence', points: [[-70, -50], [70, -50]], panel: 3.5, made_of: 'fence_panel', gaps: [{ at: [0, -50], width: 7 }] },
      pit: { kind: 'fence', points: [[0, 0], [23, 0]], panel: 2.3, made_of: 'crowd_barrier' },
      plain: { kind: 'fence', points: [[0, 20], [25, 20]] },
    })
    expect(line(ls, 'Temporary fence', 'm')).toMatchObject({ quantity: 133, basis: 'measured' })
    expect(line(ls, 'Temporary fence panel (3.5 m)', 'each')).toMatchObject({ quantity: 38, basis: 'assumed' })
    expect(line(ls, 'Crowd barrier (2.3 m)', 'each').quantity).toBe(10)
    expect(line(ls, 'Fence', 'm').quantity).toBe(25)
    expect(ls.filter((l) => l.ids.includes('plain')).length).toBe(1)   // no unit, no unit count
  })
  test('a path that gives no width is measured in metres and assumed in m²', () => {
    const ls = q({ way: { kind: 'path', points: [[0, 0], [100, 0]] } })
    expect(line(ls, 'Path', 'm')).toMatchObject({ quantity: 100, basis: 'measured' })
    const a = line(ls, 'Path', 'm²')
    expect(a).toMatchObject({ quantity: 600, basis: 'assumed' })
    expect(a.how).toContain('6 m')
  })
})

describe('areas, counts and groups', () => {
  const items = {
    car_park: { kind: 'area', zone: { at: [-150, 0], w: 60, d: 40 }, label: 'Car park', group: 'Arrival' },
    mats: { kind: 'area', zone: { poly: [[0, 0], [24, 0], [24, 12], [0, 12]] }, made_of: 'ground_mat', group: 'Arrival' },
    lawn: { kind: 'keep_out', zone: { at: [150, 150], w: 20, d: 10 } },
    lodge: { kind: 'existing', at: [150, -150], w: 20, d: 12, h: 8 },
    hall: { kind: 'tent', at: [0, -100], w: 75, d: 30, h: 9, group: 'Food village' },
    sail_a: { kind: 'tent', form: 'sail', at: [-60, 100], w: 8, d: 8, h: 4, group: 'Food village' },
    sail_b: { kind: 'tent', form: 'sail', at: [-40, 100], w: 8, d: 8, h: 4, group: 'Food village' },
    stands: { kind: 'row', from: [-30, -105], to: [30, -105], n: 10, size: [3, 3], h: 3, yaw: 0, group: 'Food village' },
    kiosk: { kind: 'stall', at: [100, 100], w: 3, d: 3, h: 3, group: 'Food village' },
    stage: { kind: 'deck', at: [100, 0], w: 8, d: 6, h: 1, made_of: 'stage_deck' },
    crossing: { kind: 'bridge', at: [-100, -150], span: 12, w: 4, h: 1.2, use: 'vehicle', on_path_ok: true },
    rig: { kind: 'truss', at: [100, -60], span: 12, lift: 6 },
    power: { kind: 'generator', at: [200, 0] },
    loos: { kind: 'toilet_block', at: [200, 50], n: 8 },
    fans: { kind: 'crowd_zone', zone: { at: [0, 150], w: 40, d: 20 }, n: 50 },
  }
  const ls = q(items)
  test('areas are in m² from their outline; a named area is its own line', () => {
    expect(line(ls, 'Area: Car park', 'm²')).toMatchObject({ quantity: 2400, basis: 'measured', group: 'Arrival', kind: 'area' })
    expect(line(ls, 'Ground mats', 'm²')).toMatchObject({ quantity: 288, group: 'Arrival' })
    expect(line(ls, 'Ground mat (2.4 × 1.2 m)', 'each')).toMatchObject({ quantity: 100, basis: 'assumed' })
    expect(line(ls, 'Keep-out', 'm²').quantity).toBe(200)
    expect(line(ls, 'Existing building, footprint', 'm²').quantity).toBe(240)
    expect(line(ls, 'Stage deck (2 × 1 m)', 'each').quantity).toBe(24)
  })
  test('things are counted by what they are, and a row\'s pieces with the single ones of their kind and group', () => {
    expect(line(ls, 'Shade sail', 'each')).toMatchObject({ quantity: 2, ids: ['sail_a', 'sail_b'], group: 'Food village' })
    expect(line(ls, 'Shade sail, covered', 'm²').quantity).toBe(128)
    expect(line(ls, 'Tent, covered', 'm²').quantity).toBe(2250)
    expect(line(ls, 'Stall', 'each')).toMatchObject({ quantity: 11, ids: ['stands', 'kiosk'], basis: 'measured' })
    expect(line(ls, 'Vehicle bridge', 'each').quantity).toBe(1)
    expect(line(ls, 'Vehicle bridge, span', 'm')).toMatchObject({ quantity: 12, basis: 'measured' })
    expect(line(ls, 'Truss, run', 'm').quantity).toBe(24)
    expect(line(ls, 'Generator', 'each').quantity).toBe(1)
    expect(line(ls, 'Toilet cubicle', 'each')).toMatchObject({ quantity: 8, basis: 'measured' })
  })
  test('people are not a quantity, and every line is positive', () => {
    expect(ls.some((l) => l.ids.includes('fans'))).toBe(false)
    expect(ls.every((l) => l.quantity > 0 && l.how.length > 0 && l.ids.length > 0)).toBe(true)
  })
  test('lines come by group (the ungrouped last), and every line is measured or assumed', () => {
    const groups = [...new Set(ls.map((l) => l.group))]
    expect(groups).toEqual(['Arrival', 'Food village', ''])
    expect(new Set(ls.map((l) => l.basis))).toEqual(new Set(['measured', 'assumed']))
    // a unit count is never measured
    expect(ls.filter((l) => / m\)$/.test(l.item)).every((l) => l.basis === 'assumed' && l.unit === 'each')).toBe(true)
  })
  test('the same plan gives the same lines, whatever order its items were written in', () => {
    const again = quantities(compile(plan(Object.fromEntries(Object.entries(items)))))
    expect(again).toEqual(ls)
  })
})

describe('the CSV', () => {
  test('a header, one row a line, CRLF, numbers plain', () => {
    const ls = q({ road: { kind: 'path', points: [[-182.335, 0], [182.335, 0]], width: 3, made_of: 'trackway', group: 'Access' } })
    const rows = quantitiesCsv(ls).split('\r\n')
    expect(rows[0]).toBe(QUANTITY_COLUMNS.join(','))
    expect(rows.length).toBe(ls.length + 2)
    expect(rows[rows.length - 1]).toBe('')
    expect(rows[1]).toBe('Access,Trackway,path,364.7,m,Measured,"Length of the drawn line, along its middle",road')
    expect(rows[3]).toContain(',146,each,Assumed,')
  })
  test('a comma or a quote is quoted, and a label that reads as a formula is made plain text', () => {
    const csv = quantitiesCsv([{ group: '=SUM(A1)', kind: 'area', item: 'Area: "North", lawn', quantity: 12.5, unit: 'm²', basis: 'measured', how: 'x', ids: ['a', 'b'] }])
    expect(csv.split('\r\n')[1]).toBe('\'=SUM(A1),"Area: ""North"", lawn",area,12.5,m²,Measured,x,a b')
  })
  test('no lines is the header alone', () => {
    expect(quantitiesCsv([])).toBe(QUANTITY_COLUMNS.join(',') + '\r\n')
  })
})

describe('a plan from before', () => {
  test('the festival counts its stage, its stalls and its fence with no group and no unit', () => {
    const ls = quantities(compile(structuredClone(festival as Json)))
    expect(ls.length).toBeGreaterThan(5)
    expect(ls.every((l) => l.group === '')).toBe(true)
    expect(ls.some((l) => / m\)$/.test(l.item))).toBe(false)
    expect(ls.find((l) => l.item === 'Stage' && l.unit === 'each')?.quantity).toBeGreaterThan(0)
  })
})
