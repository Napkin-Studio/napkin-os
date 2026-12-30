// Production kinds and kit (features/set-production-kit.clan; issues #563, #553, #531, #555, #579, #580): an area, an
// existing building and a keep-out are their own kinds; the kit's pieces build; a shade sail is an open canopy; a
// tent's own opening stays clear; a row can be square to its line. Plans that say none of this compile as before.
import { describe, expect, test } from 'vitest'
import { compile } from '../src/plan/compile'
import { applyProposal } from '../src/plan/proposal'
import { KINDS, MADE_OF, PRODUCTION_KIT, SCHEMAS, UNITS } from '../src/plan/schema'
import { squareInTent } from '../src/plan/shelter'
import type { Json } from '../src/types'
import festival from './fixtures/festival-v2.json'

const site = { w: 200, d: 120, use: 'outdoor' }
const plan = (items: Json): Json => ({ name: 'T', version: 0, site, items: Object.fromEntries(Object.entries<Json>(items).map(([id, it], i) => [id, { rank: `a${i}`, ...it }])) })
const built = (p: Json): Json => compile(structuredClone(p))
const of = (p: Json, check: string): Json[] => built(p).issues.filter((i: Json) => i.check === check)
const errors = (p: Json): Json[] => built(p).issues.filter((i: Json) => i.level === 'error')
const fixed = (p: Json, i: Json): Json => applyProposal(structuredClone(p), { base_version: 0, ...i.fix_patch })
const hall = { kind: 'tent', at: [0, 0], w: 75, d: 30, h: 9, openings: [{ face: 'south', w: 6 }] }

describe('area, existing and keep_out (#563)', () => {
  test('each is a kind of its own, and an area holds nobody', () => {
    const p = plan({
      car_park: { kind: 'area', zone: { at: [-60, 0], w: 40, d: 60 }, label: 'Car park' },
      garden: { kind: 'area', zone: { poly: [[20, 20], [50, 20], [50, 50], [20, 50]] }, color: '#5f7f45' },
      lodge: { kind: 'existing', at: [60, -30], w: 20, d: 12, h: 8 },
      lawn: { kind: 'keep_out', zone: { at: [60, 30], w: 20, d: 20 } },
    })
    const C = built(p)
    expect(C.issues).toEqual([])
    expect(C.spots).toEqual([])
    expect(C.items.get('car_park')).toMatchObject({ kind: 'area', area: 2400 })
    expect(C.items.get('lodge')).toMatchObject({ kind: 'existing', h: 8 })
    expect(C.items.get('lodge').foots).toEqual([{ cx: 60, cz: -30, hw: 10, hd: 6, yaw: 0 }])
  })
  test('an area or a keep-out needs its zone', () => {
    expect(errors(plan({ a: { kind: 'area' } })).map((i) => i.check)).toEqual(['invalid_number'])
    expect(errors(plan({ k: { kind: 'keep_out' } })).map((i) => i.check)).toEqual(['invalid_number'])
  })
  test('a plan that still fakes an area as a crowd of nobody is valid and unchanged', () => {
    const p = plan({ car_park: { kind: 'crowd_zone', zone: { at: [0, 0], w: 40, d: 60 }, n: 0 } }), C = built(p)
    expect(C.issues).toEqual([])
    expect(C.plan.items[0]).toMatchObject({ id: 'car_park', kind: 'crowd_zone', n: 0 })
  })
  test('a structure, a piece of a row, a path, a fence and a crowd area in a keep-out each warn; an existing building does not', () => {
    const p = plan({
      lawn: { kind: 'keep_out', zone: { at: [0, 0], w: 40, d: 30 } },
      bar: { kind: 'stall', at: [0, 0], w: 4, d: 3, h: 3 },
      row: { kind: 'row', from: [-30, 10], to: [-10, 10], n: 4, size: [3, 3], h: 3, yaw: 0 },
      rail: { kind: 'fence', points: [[-40, -5], [40, -5]] },
      road: { kind: 'path', points: [[-60, 13], [60, 13]], width: 4, made_of: 'trackway' },   // its edge is 2 m inside the lawn
      lane: { kind: 'path', points: [[-60, 20], [60, 20]], width: 4 },                         // 3 m clear of it
      fans: { kind: 'crowd_zone', zone: { at: [15, 10], w: 10, d: 10 }, n: 20 },
      empty: { kind: 'crowd_zone', zone: { at: [15, -10], w: 5, d: 5 }, n: 0 },
      oak: { kind: 'existing', at: [-10, -8], w: 6, d: 6, h: 10 },
      far: { kind: 'stall', at: [80, 40], w: 4, d: 3, h: 3 },
      beside: { kind: 'stall', at: [22, 0], w: 4, d: 3, h: 3 },
    })
    const found = of(p, 'keep_out')
    expect(found.map((i) => i.id).sort()).toEqual(['bar', 'fans', 'rail', 'road', 'row'])
    expect(found.find((i) => i.id === 'road').msg).toBe('The path "road" runs through the keep-out "lawn"')
    expect(found.every((i) => i.level === 'warn' && i.ids.includes('lawn'))).toBe(true)
    expect(found.find((i) => i.id === 'bar').msg).toBe('"bar" stands in the keep-out "lawn"')
  })
  test('its Fix moves the item out, never the keep-out, and never a pinned item', () => {
    const p = plan({ lawn: { kind: 'keep_out', zone: { at: [0, 0], w: 40, d: 30 } }, bar: { kind: 'stall', at: [18, 0], w: 4, d: 3, h: 3 } }), [i] = of(p, 'keep_out')
    expect(Object.keys(i.fix_patch.set)).toEqual(['bar'])
    const after = fixed(p, i)
    expect(after.issues).toEqual([])
    expect(of(after.plan, 'keep_out')).toEqual([])
    const pinned = plan({ lawn: { kind: 'keep_out', zone: { at: [0, 0], w: 40, d: 30 } }, bar: { kind: 'stall', at: [18, 0], w: 4, d: 3, h: 3, pinned: true } }), [j] = of(pinned, 'keep_out')
    expect(j.fix_patch).toBeUndefined()
    expect(j.fix).toContain('pinned')
  })
  test('many items in one keep-out are one finding that counts them', () => {
    const p = plan({ lawn: { kind: 'keep_out', zone: { at: [0, 0], w: 100, d: 30 } }, row: { kind: 'row', from: [-45, -8], to: [45, -8], n: 1, size: [3, 3], h: 3, yaw: 0 }, ...Object.fromEntries(Array.from({ length: 14 }, (_, k) => [`s${k}`, { kind: 'prop', at: [-40 + k * 6, 5], w: 1, d: 1, h: 1 }])) })
    const found = of(p, 'keep_out')
    expect(found.length).toBe(1)
    expect(found[0]).toMatchObject({ id: 'lawn', count: 15 })
  })
  test('no fix moves an existing building: the other item moves, or the fix says so', () => {
    const p = plan({ lodge: { kind: 'existing', at: [0, 0], w: 4, d: 4, h: 6 }, tap: { kind: 'prop', at: [2.5, 0], w: 2, d: 2, h: 1 } }), [i] = of(p, 'overlap')
    expect(Object.keys(i.fix_patch.set)).toEqual(['tap'])
    // (were it not existing, the smaller of the two would move: here the lodge is the smaller and still stays)
    const big = plan({ lodge: { kind: 'existing', at: [0, 0], w: 2, d: 2, h: 6 }, deck: { kind: 'deck', at: [2, 0], w: 4, d: 4, h: 0.5 } }), [j] = of(big, 'overlap')
    expect(Object.keys(j.fix_patch.set)).toEqual(['deck'])
    const held = plan({ lodge: { kind: 'existing', at: [0, 0], w: 4, d: 4, h: 6 }, tap: { kind: 'prop', at: [2.5, 0], w: 2, d: 2, h: 1, pinned: true } }), [k] = of(held, 'overlap')
    expect(k.fix_patch).toBeUndefined()
    expect(k.fix).toBe('"lodge" is an existing building and "tap" can\'t be moved by a fix: move one by hand')
  })
  test('a narrow lane beside an existing building moves the other item, never the building', () => {
    const p = plan({ lodge: { kind: 'existing', at: [0, 0], w: 6, d: 20, h: 6 }, hut: { kind: 'stall', at: [6, 0], w: 4, d: 20, h: 3 } }), lanes = of(p, 'fire_lane')
    expect(lanes.length).toBe(1)
    expect(Object.keys(lanes[0].fix_patch.set)).toEqual(['hut'])
    const held = plan({ lodge: { kind: 'existing', at: [0, 0], w: 6, d: 20, h: 6 }, hut: { kind: 'stall', at: [6, 0], w: 4, d: 20, h: 3, pinned: true } }), [l] = of(held, 'fire_lane')
    expect(l.fix_patch).toBeUndefined()
    expect(l.fix).toContain('"lodge" is an existing building')
  })
  test('two existing buildings that touch are as they are', () => {
    expect(of(plan({ a: { kind: 'existing', at: [0, 0], w: 10, d: 10, h: 6 }, b: { kind: 'existing', at: [8, 0], w: 10, d: 10, h: 9 } }), 'overlap')).toEqual([])
  })
  test('a person may still move an existing building through the same path a proposal takes', () => {
    const p = plan({ lodge: { kind: 'existing', at: [0, 0], w: 4, d: 4, h: 6 } })
    const r = applyProposal(structuredClone(p), { base_version: 0, set: { lodge: { at: [10, 0] } } })
    expect(r.issues.filter((i: Json) => i.level === 'error')).toEqual([])
  })
})

describe('the production kit (#553, #531, #555)', () => {
  test('every Kit entry is a kind of the kit with fields that kind takes, and builds', () => {
    for (const e of PRODUCTION_KIT) {
      expect(KINDS, e.id).toContain(e.kind)
      for (const f of Object.keys(e.fields)) expect(Object.keys(SCHEMAS[e.kind]), `${e.id}.${f}`).toContain(f)
      const place = e.kind === 'path' || e.kind === 'fence' || (e.kind === 'water' && 'width' in e.fields) ? { points: [[-20, 0], [20, 0]] } : e.kind === 'area' || e.kind === 'keep_out' || e.kind === 'water' ? { zone: { at: [0, 0], w: 20, d: 10 } } : { at: [0, 0] }
      const C = built(plan({ it: { kind: e.kind, ...place, ...e.fields } }))
      expect(C.issues, e.id).toEqual([])
      expect(C.items.has('it') || C.paths.has('it'), e.id).toBe(true)
    }
    expect(PRODUCTION_KIT.map((e) => e.id)).toEqual(expect.arrayContaining(['trackway', 'ground_mat', 'fence_panel', 'crowd_barrier', 'vehicle_bridge', 'pedestrian_bridge', 'stage_deck', 'truss', 'portal', 'generator', 'shade_sail', 'stretch_tent', 'pagoda', 'water_point', 'area', 'existing', 'keep_out']))
  })
  test('the units have their real sizes, and each kind says only what it can be made of', () => {
    expect(UNITS.trackway).toMatchObject({ w: 2.5, l: 3, by: 'area' })
    expect(UNITS.ground_mat).toMatchObject({ w: 2.4, l: 1.2, by: 'area' })
    expect(UNITS.fence_panel).toMatchObject({ l: 3.5, by: 'run' })
    expect(UNITS.crowd_barrier).toMatchObject({ l: 2.3, by: 'run' })
    for (const vals of Object.values(MADE_OF)) for (const v of vals) expect(UNITS[v]).toBeDefined()
    expect(errors(plan({ p: { kind: 'path', points: [[0, 0], [10, 0]], made_of: 'fence_panel' } })).map((i) => i.check)).toEqual(['invalid_number'])
  })
  test('the new structures build in full and as boxes, each within its own footprint', () => {
    const items = {
      bridge: { kind: 'bridge', at: [-60, 0], span: 12, w: 4, h: 1.2, use: 'vehicle' }, foot: { kind: 'bridge', at: [-40, 0], use: 'pedestrian' },
      flown: { kind: 'truss', at: [-20, 0], span: 12, lift: 6 }, laid: { kind: 'truss', at: [-20, 20], span: 9 },
      gate: { kind: 'portal', at: [10, 0], span: 8, h: 5, art: { banner: { text: 'WELCOME' } } },
      genny: { kind: 'generator', at: [30, 0], kva: 100 }, water: { kind: 'water_point', at: [40, 0], taps: 4 },
      lodge: { kind: 'existing', at: [70, 0], w: 20, d: 12, h: 8 },
    }
    for (const mode of ['full', 'boxes']) {
      const C = compile(plan(items), { mode })
      expect(C.issues, mode).toEqual([])
      for (const id of Object.keys(items)) expect(C.items.get(id).foots.length, id).toBeGreaterThan(0)
    }
    const C = built(plan(items))
    expect(C.items.get('bridge').foots[0]).toMatchObject({ hw: 2, hd: 6 + 1.2 * 6 })
    expect(C.items.get('flown').info.over).toBe(true)
    expect(C.items.get('gate').opening.width).toBe(7)
    expect(C.items.get('lodge').h).toBe(8)
  })
  test('a shade sail and a stretch tent are open canopies: tables and people go under them (#555, #573)', () => {
    for (const form of ['sail', 'stretch']) {
      const p = plan({ cover: { kind: 'tent', form, at: [0, 0], w: 16, d: 16, h: 4 }, tables: { kind: 'table_rule', zone: { at: [0, 0], w: 16, d: 16 }, count: 12 }, diners: { kind: 'crowd_zone', zone: { at: [0, 0], w: 16, d: 16 }, n: 40 } }), C = built(p)
      expect(C.items.get('cover').posts?.length, form).toBe(4)
      expect(C.items.get('cover').doors, form).toBeUndefined()
      expect(C.items.get('tables').placed, form).toBe(12)
      expect(C.spotsOf.get('diners'), form).toEqual([0, 40])
      expect(C.issues.filter((i: Json) => i.level !== 'info'), form).toEqual([])
    }
    // the same tent as a marquee is walled: no posts, and what it says about its sides is kept
    expect(built(plan({ cover: { kind: 'tent', at: [0, 0], w: 16, d: 16, h: 4 } })).items.get('cover').posts).toBeUndefined()
    expect(built(plan({ cover: { kind: 'tent', form: 'sail', at: [0, 0], w: 16, d: 16, h: 4, openings: ['south'] } })).items.get('cover').posts).toBeUndefined()
  })
})

describe("a tent's own opening (#579)", () => {
  test('a stand across the opening warns and names it', () => {
    const p = plan({ hall, bar: { kind: 'stall', at: [0, 13.4], w: 5, d: 3, h: 3 } }), [i, ...rest] = of(p, 'opening_blocked')
    expect(rest).toEqual([])
    expect(i).toMatchObject({ id: 'hall', ids: ['hall', 'bar'], level: 'warn', opening: 'south', width: 6 })
    expect(i.msg).toBe('"bar" stands in the south opening of "hall": 0.5 m of its 6.0 m is left clear')
    expect(of(p, 'overlap')).toEqual([])
  })
  test('something outside the doorway blocks it too', () => {
    expect(of(plan({ hall, van: { kind: 'prop', at: [0, 15.6], w: 6, d: 1, h: 2 } }), 'opening_blocked').map((i) => i.ids)).toEqual([['hall', 'van']])
  })
  test('a clear opening, a stand beside it, and a small thing in a wide one raise nothing', () => {
    expect(of(plan({ hall }), 'opening_blocked')).toEqual([])
    expect(of(plan({ hall, bar: { kind: 'stall', at: [8, 13.4], w: 5, d: 3, h: 3 } }), 'opening_blocked')).toEqual([])
    expect(of(plan({ hall, bar: { kind: 'stall', at: [0, 10], w: 5, d: 3, h: 3 } }), 'opening_blocked')).toEqual([])
    expect(of(plan({ hall, bin: { kind: 'prop', at: [2, 14.5], w: 0.6, d: 0.6, h: 1 } }), 'opening_blocked')).toEqual([])
  })
  test('more than half of a wide opening taken warns even when a door\'s width is left', () => {
    const wide = { ...hall, openings: [{ face: 'south', w: 20 }] }
    expect(of(plan({ hall: wide, bar: { kind: 'stall', at: [-3, 13.4], w: 12, d: 3, h: 3 } }), 'opening_blocked').length).toBe(1)
    expect(of(plan({ hall: wide, bar: { kind: 'stall', at: [-6, 13.4], w: 6, d: 3, h: 3 } }), 'opening_blocked')).toEqual([])
  })
  test('the opening is found on a turned tent, by its own wall', () => {
    const turned = { ...hall, yaw: 90, openings: [{ face: 'front', w: 6 }] }   // its front now faces east
    expect(of(plan({ hall: turned, bar: { kind: 'stall', at: [13.4, 0], w: 3, d: 5, h: 3 } }), 'opening_blocked').map((i) => i.opening)).toEqual(['front'])
    expect(of(plan({ hall: turned, bar: { kind: 'stall', at: [0, 13.4], w: 5, d: 3, h: 3 } }), 'opening_blocked')).toEqual([])
  })
  test('an open canopy has no doorway, and another tent or a deck is not in the way', () => {
    expect(of(plan({ cover: { kind: 'tent', form: 'sail', at: [0, 0], w: 16, d: 16, h: 4 }, bar: { kind: 'stall', at: [0, 7], w: 5, d: 2, h: 3 } }), 'opening_blocked')).toEqual([])
    expect(of(plan({ hall, porch: { kind: 'tent', at: [0, 18], w: 8, d: 6, h: 4, openings: ['north', 'south'], overlap_ok: true } }), 'opening_blocked')).toEqual([])
  })
})

describe('a row square to its own line (#580)', () => {
  const yaws = (p: Json): number[] => [...built(p).items.values()].filter((r: Json) => r.group === 'row').map((r: Json) => +(((r.pos.yaw * 180 / Math.PI) % 360 + 360) % 360).toFixed(1))
  const wall = { from: [-20, 10], to: [18.3, -22.14] }   // a line at about -40°
  test('square turns every piece alike, square to the line, on the side it faces', () => {
    const p = plan({ row: { kind: 'row', ...wall, n: 6, size: [3, 3], h: 3, face: { toward: [0, 0] }, square: true } }), ys = yaws(p)
    expect(new Set(ys).size).toBe(1)
    const line = Math.atan2(wall.to[0] - wall.from[0], wall.to[1] - wall.from[1]) * 180 / Math.PI
    expect(Math.abs(Math.cos((ys[0] - line) * Math.PI / 180))).toBeLessThan(1e-3)   // square to the line
    expect(of(p, 'overlap')).toEqual([])
    // facing the other way puts them on the other side of the line
    const away = yaws(plan({ row: { kind: 'row', ...wall, n: 6, size: [3, 3], h: 3, face: { toward: [100, -100] }, square: true } }))
    expect(Math.abs(((away[0] - ys[0]) % 360 + 360) % 360 - 180)).toBeLessThan(0.2)
  })
  test('with no face it faces the left of from to to; a row along x faces north', () => {
    expect(yaws(plan({ row: { kind: 'row', from: [-10, 0], to: [10, 0], n: 3, size: [3, 3], h: 3, square: true } }))).toEqual([180, 180, 180])
  })
  test('a row that does not say square draws as it always has', () => {
    const old = { kind: 'row', ...wall, n: 6, size: [3, 3], h: 3, face: { toward: [0, 0] } }
    const a = built(plan({ row: old })), b = built(plan({ row: { ...old, square: false } }))
    const pos = (C: Json) => [...C.items.values()].filter((r: Json) => r.group === 'row').map((r: Json) => r.pos)
    expect(pos(a)).toEqual(pos(b))
    expect(new Set(pos(a).map((q: Json) => q.yaw)).size).toBe(1)
    expect(Math.abs(Math.cos(pos(a)[0].yaw - Math.atan2(wall.to[0] - wall.from[0], wall.to[1] - wall.from[1])))).toBeGreaterThan(0.05)   // skewed, as before
  })
  test('a row being added inside a tent is square by default; one that says, or stands outside, is left alone', () => {
    const items = [{ id: 'hall', kind: 'tent', at: [0, 0], w: 75, d: 30, h: 9, yaw: 40 }, { id: 'far', kind: 'tent', at: [80, 40], w: 10, d: 10, face: { toward: [0, 0] } }]
    const row = { kind: 'row', from: [-10, 0], to: [10, 0], n: 4 }
    expect(squareInTent(row, items)).toBe(true)
    expect(squareInTent({ ...row, square: false }, items)).toBe(false)
    expect(squareInTent({ ...row, yaw: 10 }, items)).toBe(false)
    expect(squareInTent({ ...row, from: [-60, 0] }, items)).toBe(false)
    expect(squareInTent({ ...row, from: [78, 40], to: [82, 40] }, items)).toBe(false)
    expect(squareInTent({ kind: 'stall_row', from: 0, to: 10 }, items)).toBe(false)
  })
})

describe('plans from before', () => {
  test('the festival compiles with the same findings as it did, and none of the new checks', () => {
    const C = compile(structuredClone(festival as Json))
    expect(C.issues.filter((i: Json) => i.check === 'keep_out' || i.check === 'opening_blocked')).toEqual([])
    expect(C.issues.filter((i: Json) => i.level === 'error')).toEqual([])
  })
})
