// What a tent holds and what a Fix moves (issues #555, #557, #558): anything wholly inside a marquee and under its
// roof is contained, not overlapping; an open-sided canopy is only its posts on the ground; and the item a fix moves
// is the smaller one, never the marquee to clear a tap.
import { describe, expect, test } from 'vitest'
import { compile } from '../src/plan/compile'
import { applyProposal } from '../src/plan/proposal'
import type { Json } from '../src/types'

const site = { w: 120, d: 80, use: 'outdoor' }
const plan = (items: Json): Json => ({ name: 'T', version: 0, site, items: Object.fromEntries(Object.entries<Json>(items).map(([id, it], i) => [id, { rank: `a${i}`, ...it }])) })
const of = (p: Json, check: string): Json[] => compile(structuredClone(p)).issues.filter((i) => i.check === check)
const fixed = (p: Json, i: Json): Json => applyProposal(structuredClone(p), { base_version: 0, ...i.fix_patch })
const ALL = ['south', 'north', 'east', 'west']
const hall = { kind: 'tent', at: [0, 0], w: 75, d: 30, h: 9, openings: ['south'] }

describe('inside a marquee (#558)', () => {
  test('stands, rows, a grid, furniture and barriers wholly inside raise no overlap', () => {
    const p = plan({
      hall,
      row_a: { kind: 'row', from: [-30, -10], to: [30, -10], n: 12, size: [3, 3], h: 3, yaw: 0 },
      row_b: { kind: 'row', from: [-30, 0], to: [30, 0], n: 12, size: [3, 3], h: 3, yaw: 0 },
      kiosk: { kind: 'stall', at: [0, 10], w: 3, d: 3, h: 3, yaw: 30 },
      bench: { kind: 'prop', at: [10, 10], w: 2, d: 1, h: 0.8 },
      grid: { kind: 'stall_grid', at: [25, 10], stall: [2, 1.5], cols: 3, rows: 2, pitch: 3, aisle: 4, h: 2.6 },
      rail: { kind: 'fence', points: [[-20, 6], [-10, 6]] },
    })
    expect(of(p, 'overlap')).toEqual([])
    expect(of(p, 'blocked_path')).toEqual([])
  })
  test('a turned marquee holds what stands inside it; two things inside it can still overlap each other', () => {
    const p = plan({ hall: { ...hall, yaw: 35 }, a: { kind: 'stall', at: [0, 0], w: 3, d: 3, h: 3 }, b: { kind: 'stall', at: [1, 0], w: 3, d: 3, h: 3 } })
    expect(of(p, 'overlap').map((i) => i.ids)).toEqual([['a', 'b']])
  })
  test('a stand through the wall still warns, and its Fix brings the stand in, not the hall out', () => {
    const p = plan({ hall, kiosk: { kind: 'stall', at: [36.5, 0], w: 3, d: 3, h: 3 } }), [i, ...rest] = of(p, 'overlap')
    expect(rest).toEqual([])
    expect(i.ids).toEqual(['hall', 'kiosk'])
    expect(Object.keys(i.fix_patch!.set)).toEqual(['kiosk'])
    const at = i.fix_patch!.set.kiosk.at
    expect(at[0]).toBeGreaterThan(35); expect(at[0]).toBeLessThanOrEqual(36)
    expect(i.fix).toMatch(/inside/)
    expect(of(fixed(p, i).plan, 'overlap')).toEqual([])
  })
  test('one thing taller than the roof is said, with no one-click move; a tent on or in a tent still overlaps', () => {
    const tall = of(plan({ hall, tower: { kind: 'prop', at: [0, 0], w: 2, d: 2, h: 12 } }), 'overlap')
    expect(tall).toHaveLength(1)
    expect(tall[0].msg).toMatch(/taller than its roof/)
    expect(tall[0].fix_patch).toBeUndefined()
    expect(of(plan({ hall, copy: { ...hall } }), 'overlap')).toHaveLength(1)
    expect(of(plan({ hall, small: { ...hall, w: 6, d: 6, h: 3 } }), 'overlap')).toHaveLength(1)
  })
  test('a fence through the wall still stands across', () => {
    expect(of(plan({ hall, rail: { kind: 'fence', points: [[0, 0], [0, 25]] } }), 'overlap')[0].msg).toMatch(/stands across fence/)
  })
  test('a row of stalls along a path inside a marquee is placed, not skipped', () => {
    const c = compile(plan({ hall, lane: { kind: 'path', points: [[-30, 0], [30, 0]], width: 4 }, stands: { kind: 'stall_row', along: 'lane', n: 10, size: [3, 3], h: 3 } }))
    expect(c.items.get('stands').placed).toBe(10)
    expect(c.issues.filter((i) => i.check === 'overlap' || i.check === 'slot_skipped')).toEqual([])
  })
})

describe('what a Fix moves (#557)', () => {
  const tap = { kind: 'prop', at: [-38, 0], w: 1.2, d: 1.2, h: 1.5 }
  test('the tap moves, not the marquee, whichever id sorts first', () => {
    for (const [big, small] of [['food_hall', 'water_west'], ['z_hall', 'a_tap']]) {
      const p = plan({ [big]: hall, [small]: tap }), [i] = of(p, 'overlap')
      expect(Object.keys(i.fix_patch!.set)).toEqual([small])
      expect(i.fix).toContain(small)
      const r = fixed(p, i)
      expect(r.plan.items[big].at).toEqual([0, 0])
      expect(Math.hypot(r.plan.items[small].at[0] + 38, r.plan.items[small].at[1])).toBeLessThan(1.5)
      expect(of(r.plan, 'overlap')).toEqual([])
    }
  })
  test('a pinned tap is not cleared by moving the marquee: the fix says to unpin it', () => {
    const [i] = of(plan({ hall, tap: { ...tap, pinned: true } }), 'overlap')
    expect(i.fix_patch).toBeUndefined()
    expect(i.fix).toMatch(/Unpin "tap"/)
  })
  test('with things of a like size a pin still holds and the other moves; two alike move the later one', () => {
    const a = { kind: 'stall', at: [0, 0], w: 4, d: 3, h: 3 }, b = { kind: 'stall', at: [3, 0], w: 3, d: 3, h: 3 }
    expect(Object.keys(of(plan({ a, b: { ...b, pinned: true } }), 'overlap')[0].fix_patch!.set)).toEqual(['a'])
    expect(Object.keys(of(plan({ z: { ...b, at: [0, 0] }, a: { ...b, at: [2, 0] } }), 'overlap')[0].fix_patch!.set)).toEqual(['a'])
  })
  test('a row placed from its two ends moves whole', () => {
    const p = plan({ stage: { kind: 'stage', at: [0, 0], w: 26, d: 15, h: 12, towers: false }, taps: { kind: 'row', piece: 'prop', from: [-3, 8.2], to: [3, 8.2], n: 3, size: [1.2, 1.2], h: 1.5, yaw: 0 } }), [i] = of(p, 'overlap')
    const { from, to } = i.fix_patch!.set.taps
    expect([from[0], to[0], from[1]]).toEqual([-3, 3, to[1]])
    expect(of(fixed(p, i).plan, 'overlap')).toEqual([])
  })
  test('a lane too narrow is widened by moving the smaller unit', () => {
    const p = plan({ a_hall: hall, stand: { kind: 'stall', at: [0, 19], w: 12, d: 3, h: 3 } }), [i] = of(p, 'fire_lane')
    expect(Object.keys(i.fix_patch!.set)).toEqual(['stand'])
  })
})

describe('an open-sided canopy (#555)', () => {
  const zone = { at: [0, 0], w: 16, d: 16 }
  const canopy = (openings: Json) => ({ kind: 'tent', at: [0, 0], w: 12, d: 12, h: 4, openings })
  const full = ALL.map((face) => ({ face, from: 0, to: 1 }))
  const tables = (tent: Json) => compile(plan({ ...(tent ? { sail: tent } : {}), t: { kind: 'table_rule', zone, count: 200, keep_clear: 1.5 } })).items.get('t').placed
  test('tables fill the area under it and past its edges, as on open ground', () => {
    const open = tables(null)
    expect(tables(canopy(full))).toBeGreaterThanOrEqual(open - 4)      // its four posts
    expect(tables(canopy(ALL))).toBeGreaterThanOrEqual(open * 0.6)     // cloth left at the corners
    expect(tables(canopy(['south']))).toBeLessThan(open * 0.6)         // a walled tent as before
  })
  test('people stand across its edge', () => {
    const c = compile(plan({ sail: canopy(full), c: { kind: 'crowd_zone', zone: { at: [6, 0], w: 1, d: 8 }, n: 12, density_max: 2 } }))
    expect(c.items.get('c').placed).toBe(12)
  })
  test('a stand half under it, a path through it, a gate behind it and a bar beside it are clear', () => {
    const p = plan({
      sail: canopy(full), bar: { kind: 'stall', at: [6, 0], w: 3, d: 3, h: 3 }, near: { kind: 'stall', at: [0, 9], w: 10, d: 3, h: 3 },
      way: { kind: 'path', points: [[-20, -2], [3, -2]], width: 4 }, rail: { kind: 'fence', points: [[-3, -20], [-3, 5]], on_path_ok: true },
    })
    expect(compile(p).issues.filter((i) => ['overlap', 'blocked_path', 'fire_lane'].includes(i.check) && i.ids?.includes('sail'))).toEqual([])
  })
  test('what stands on a post, or is taller than the roof, still overlaps; so do two canopies', () => {
    expect(of(plan({ sail: canopy(full), bar: { kind: 'stall', at: [6, 6], w: 3, d: 3, h: 3 } }), 'overlap')).toHaveLength(1)
    expect(of(plan({ sail: canopy(full), stage: { kind: 'stage', at: [12, 0], w: 16, d: 10, h: 9, towers: false } }), 'overlap')).toHaveLength(1)
    expect(of(plan({ sail: canopy(full), two: { ...canopy(full), at: [6, 0] } }), 'overlap')).toHaveLength(1)
  })
})
