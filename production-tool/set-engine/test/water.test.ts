// Water (features/set-kit-more.clan): a zone (a pond, a lake) or a channel (a river; a loop is a moat ring). Nothing
// stands in it but a bridge or an afloat structure (in_water); a path over water no bridge covers is said for each wet
// stretch, with a one-click bridge (water_crossing); people, tables, walkers and trees keep off it; Quantities count it
// as ground as it is. A plan without water is untouched.
import { describe, expect, test } from 'vitest'
import { compile } from '../src/plan/compile'
import { applyProposal } from '../src/plan/proposal'
import { quantities } from '../src/plan/quantities'
import { waterAt } from '../src/plan/ground'
import type { Json } from '../src/types'

const site = { w: 200, d: 120, use: 'outdoor' }
const plan = (items: Json): Json => ({ name: 'T', version: 0, site, items: Object.fromEntries(Object.entries<Json>(items).map(([id, it], i) => [id, { rank: `a${i}`, ...it }])) })
const built = (p: Json): Json => compile(structuredClone(p))
const of = (p: Json, check: string): Json[] => built(p).issues.filter((i: Json) => i.check === check)
const fixed = (p: Json, i: Json): Json => applyProposal(structuredClone(p), { base_version: 0, ...i.fix_patch })
/** A moat 8 m wide round a 40 × 30 m yard centred at the origin (its middle line 4 m out). */
const moat = { kind: 'water', points: [[-24, -19], [24, -19], [24, 19], [-24, 19]], width: 8, loop: true }

describe('in_water', () => {
  test('a structure, a piece of a row and a fence in water each warn; a bridge and an afloat stage do not', () => {
    const p = plan({
      pond: { kind: 'water', zone: { at: [50, 0], w: 30, d: 20 } },
      kiosk: { kind: 'stall', at: [50, 0], w: 4, d: 3, h: 3 },
      row: { kind: 'row', from: [40, 5], to: [60, 5], n: 4, size: [3, 3], h: 3, yaw: 0 },
      rail: { kind: 'fence', points: [[30, -5], [70, -5]] },
      span: { kind: 'bridge', at: [50, -8], span: 10, w: 2, h: 1.2, yaw: 90 },
      barge: { kind: 'stage', at: [56, -3], w: 8, d: 6, h: 6, afloat: true, towers: false },
      dry: { kind: 'stall', at: [0, 0], w: 4, d: 3, h: 3 },
      beside: { kind: 'stall', at: [67.6, 0], w: 4, d: 3, h: 3 },
    })
    const found = of(p, 'in_water')
    expect(found.map((i) => i.id).sort()).toEqual(['kiosk', 'rail', 'row'])
    expect(found.find((i) => i.id === 'kiosk')).toMatchObject({ level: 'warn', ids: ['kiosk', 'pond'], msg: 'The "kiosk" stands in the water "pond"'.replace('The ', '') })
    expect(found.every((i) => !i.fix_patch)).toBe(true)
  })
  test('a channel: a stall on its middle line warns, one on the bank does not', () => {
    expect(of(plan({ moat, s: { kind: 'stall', at: [0, 19], w: 3, d: 3, h: 3 } }), 'in_water').map((i) => i.id)).toEqual(['s'])
    expect(of(plan({ moat, s: { kind: 'stall', at: [0, 13], w: 3, d: 3, h: 3 } }), 'in_water')).toEqual([])
  })
})

describe('water_crossing and its bridge', () => {
  const path = (width: number): Json => ({ kind: 'path', points: [[0, 0], [0, 50]], width })
  test('a path across a moat with no bridge warns once, with the gap and a bridge fix', () => {
    const p = plan({ moat, gate: path(3) }), [i] = of(p, 'water_crossing')
    expect(i).toMatchObject({ id: 'gate', ids: ['gate', 'moat'], level: 'warn', fix_words: 'add a bridge' })
    expect(i.gap).toBeGreaterThan(7)
    expect(i.gap).toBeLessThanOrEqual(8.5)
    const [b] = i.fix_patch.add
    expect(b).toMatchObject({ kind: 'bridge', use: 'pedestrian', w: 3.6, on_path_ok: true, yaw: 0 })
    expect(b.span).toBeGreaterThanOrEqual(i.gap + 2)
    expect(b.at[0]).toBe(0)
    expect(b.at[1]).toBeCloseTo(19, 0)
    // applied through the pin-checked path, it clears the warning and raises nothing new
    const after = fixed(p, i)
    expect(after.issues).toEqual([])
    const q = after.plan
    expect(Object.values<Json>(q.items).filter((x) => x.kind === 'bridge').length).toBe(1)
    expect(of(q, 'water_crossing')).toEqual([])
    expect(of(q, 'in_water')).toEqual([])
  })
  test('a path 4 m wide or more gets a vehicle bridge', () => {
    const [i] = of(plan({ moat, road: path(6) }), 'water_crossing')
    expect(i.fix_patch.add[0]).toMatchObject({ use: 'vehicle', w: 4 })
    expect(i.fix).toMatch(/vehicle bridge/)
  })
  test('a bridge shorter than the crossing still warns; one long enough clears it', () => {
    expect(of(plan({ moat, gate: path(3), b: { kind: 'bridge', at: [0, 19], span: 4, w: 4, h: 1.2 } }), 'water_crossing').length).toBeGreaterThan(0)
    expect(of(plan({ moat, gate: path(3), b: { kind: 'bridge', at: [0, 19], span: 10, w: 4, h: 1.2, on_path_ok: true } }), 'water_crossing')).toEqual([])
  })
  test('a path that crosses two stretches of a ring warns for each', () => {
    const p = plan({ moat, across: { kind: 'path', points: [[0, -40], [0, 40]], width: 3 } })
    const found = of(p, 'water_crossing')
    expect(found.length).toBe(2)
    expect(new Set(found.flatMap((i) => i.fix_patch.add.map((b: Json) => b.id))).size).toBe(2)
  })
  test('the path\'s ribbon skips the wet stretch (the scene reads waterAt)', () => {
    const C = built(plan({ moat }))
    expect(waterAt(C.waters, 0, 19)).toBeTruthy()
    expect(waterAt(C.waters, 0, 0)).toBeNull()
    expect(waterAt(C.waters, 0, 14.5)).toBeNull()
  })
})

describe('people keep off water', () => {
  test('a crowd half over a pond stands on land; with no water the spots are as they were', () => {
    const zone = { at: [0, 0], w: 40, d: 20 }, pond = { kind: 'water', zone: { at: [10, 0], w: 20, d: 20 } }
    const C = built(plan({ pond, fans: { kind: 'crowd_zone', zone, n: 400 } }))
    expect(C.spots.length).toBeGreaterThan(0)
    for (const s of C.spots) expect(waterAt(C.waters, s.x, s.z)).toBeNull()
    const dry = built(plan({ fans: { kind: 'crowd_zone', zone, n: 400 } }))
    expect(dry.spots.length).toBe(400)
  })
  test('tables, walkers and trees are never placed in water', () => {
    const C = built(plan({
      lake: { kind: 'water', zone: { poly: [[-20, -20], [20, -20], [20, 20], [-20, 20]] } },
      tables: { kind: 'table_rule', zone: { at: [0, 0], w: 80, d: 60 }, count: 60 },
      walkway: { kind: 'path', points: [[-60, 0], [60, 0]], width: 4 },
      strollers: { kind: 'walk', along: 'walkway', n: 80 },
      trees: { kind: 'tree_scatter', zone: { at: [0, 0], w: 80, d: 60 }, n: 30, keep_clear: 1 },
    }))
    for (const s of C.spots) expect(waterAt(C.waters, s.x, s.z)).toBeNull()
    for (const t of C.trees) expect(waterAt(C.waters, t.x, t.z)).toBeNull()
    for (const p of C.parts.list.filter((q: Json) => q.sid === 'tables')) { const e = p.m.elements; expect(waterAt(C.waters, e[12], e[14])).toBeNull() }
  })
})

describe('water as ground', () => {
  test('quantities: a pond in m², a channel in m and m², all measured, the ground as it is', () => {
    const C = built(plan({ pond: { kind: 'water', zone: { at: [50, 0], w: 30, d: 20 }, label: 'Lake' }, moat }))
    const q = quantities(C).filter((l) => l.kind === 'water')
    expect(q).toEqual(expect.arrayContaining([
      expect.objectContaining({ item: 'Water: Lake', unit: 'm²', quantity: 600, basis: 'measured' }),
      expect.objectContaining({ item: 'Water: moat', unit: 'm', quantity: 172, basis: 'measured' }),
      expect.objectContaining({ item: 'Water: moat', unit: 'm²', quantity: 1376, basis: 'measured' }),
    ]))
  })
  test('water needs a zone or points; points all the same is said', () => {
    expect(built(plan({ w: { kind: 'water' } })).issues.map((i: Json) => i.check)).toEqual(['invalid_number'])
    expect(built(plan({ w: { kind: 'water', points: [[0, 0], [0, 0]], width: 5 } })).issues.map((i: Json) => i.check)).toEqual(['invalid_size'])
  })
  test('a plan without water is untouched: no water checks run', () => {
    const C = built(plan({ s: { kind: 'stall', at: [0, 0], w: 4, d: 3, h: 3 }, p: { kind: 'path', points: [[-20, 5], [20, 5]] } }))
    expect(C.issues).toEqual([])
    expect(C.waters).toEqual([])
  })
})
