// Where people and tables may stand (UAT 2026-12-21 R36, R36b): a tent's inside is open ground for crowds, seats and
// tables (only its walls are kept clear), every other structure stays solid, and a small area beside a tent and a path
// is searched finely enough to seat what fits.
import { expect, test } from 'vitest'
import { compile } from '../src/plan/compile'
import type { Json } from '../src/types'

const site = { w: 40, d: 25, use: 'outdoor' }
const issuesOf = (c: Json, id: string) => c.issues.filter((i: Json) => i.id === id).map((i: Json) => i.msg)

test('a terrace tent seats its own tables and diners; its walls and what stands inside it stay clear', () => {
  const c = compile({ name: 'T', version: 0, site, items: {
    terrace: { kind: 'tent', at: [-10, 0], w: 9.5, d: 9, h: 3.2, openings: [{ face: 'south', at: 0, w: 6 }], rank: 'a0' },
    lounge: { kind: 'tent', at: [10, 0], w: 8, d: 8, h: 3.2, rank: 'a1' },
    bar: { kind: 'stall', inside: 'lounge', at: [10, -2.5], w: 3, d: 2, h: 2.6, rank: 'a2' },
    tables: { kind: 'table_rule', zone: { at: [-10, 0], w: 8.5, d: 7 }, count: 3, seats: 8, keep_clear: 1, rank: 'a3' },
    diners: { kind: 'crowd_zone', zone: { at: [-10, 0], w: 8.5, d: 7 }, n: 24, seated: true, density_max: 1, rank: 'a4' },
    guests: { kind: 'crowd_zone', zone: { at: [10, 0], w: 7, d: 7 }, n: 20, density_max: 2, rank: 'a5' },
  } } as Json)
  expect(issuesOf(c, 'tables')).toEqual([])
  expect(issuesOf(c, 'diners')).toEqual([])
  expect(issuesOf(c, 'guests')).toEqual([])
  expect(c.items.get('tables').placed).toBe(3)
  expect(c.items.get('diners').placed).toBe(24)
  const [s0, s1] = c.spotsOf.get('guests')!
  const guests = c.spots.slice(s0, s1)
  expect(guests).toHaveLength(20)
  for (const p of guests) {
    // inside the lounge, clear of its walls, and never on the bar
    expect(Math.abs(p.x - 10)).toBeLessThan(4 - 0.5)
    expect(Math.abs(p.z)).toBeLessThan(4 - 0.5)
    expect(Math.abs(p.x - 10) < 1.5 + 0.3 && Math.abs(p.z + 2.5) < 1 + 0.3).toBe(false)
  }
})

test('any other structure is still solid: a crowd zone over a stall has nowhere to stand', () => {
  const c = compile({ name: 'T', version: 0, site, items: {
    kiosk: { kind: 'stall', at: [0, 0], w: 6, d: 6, h: 2.6, rank: 'a0' },
    crowd: { kind: 'crowd_zone', zone: { at: [0, 0], w: 5, d: 5 }, n: 10, rank: 'a1' },
  } } as Json)
  expect(issuesOf(c, 'crowd').join(' ')).toMatch(/no area to stand in/)
})

test('43 m² of open ground between a tent and a path seats the 3 tables that fit (R36b)', () => {
  const zone = { at: [-13.75, 1], w: 8.6, d: 5 }
  const c = compile({ name: 'T', version: 0, site, items: {
    path: { kind: 'path', points: [[-4, 6], [-19, 6]], width: 4, rank: 'a0' },
    terrace: { kind: 'tent', at: [-13.75, -6], w: 9.5, d: 9, h: 3.2, openings: [{ face: 'south', at: 0, w: 6 }], rank: 'a1' },
    tables: { kind: 'table_rule', zone, count: 3, seats: 8, per_m2: 6, keep_clear: 0.5, rank: 'a2' },
    diners: { kind: 'crowd_zone', zone, n: 20, seated: true, rank: 'a3' },
  } } as Json)
  expect(issuesOf(c, 'tables')).toEqual([])
  expect(c.items.get('tables').placed).toBe(3)
  // the diners sit at those tables (3 × 8 seats for 20), they don't compete with them for ground
  expect(issuesOf(c, 'diners')).toEqual([])
  const [s0, s1] = c.spotsOf.get('diners')!
  expect(c.spots.slice(s0, s1).every((p: Json) => p.kind === 'seated')).toBe(true)
})

test('an area that cannot take them says how much clear ground it has', () => {
  const zone = { at: [-13.75, 0.5], w: 7.2, d: 6 }
  const c = compile({ name: 'T', version: 0, site, items: {
    path: { kind: 'path', points: [[-4, 6], [-19, 6]], width: 4, rank: 'a0' },
    terrace: { kind: 'tent', at: [-13.75, -6], w: 9.5, d: 9, h: 3.2, rank: 'a1' },
    tables: { kind: 'table_rule', zone, count: 3, seats: 8, per_m2: 6, keep_clear: 0.5, rank: 'a2' },
  } } as Json)
  const [msg] = issuesOf(c, 'tables')
  expect(msg).toMatch(/placed 2 of 3 tables/)
  expect(msg).not.toMatch(/ 0 m² of it/)
})

test('a crowded area says its own size and how much of it is free, not the free part as its size (UAT 2026-12-21)', () => {
  const zone = { at: [0, 0], w: 14, d: 8 }
  const c = compile({ name: 'T', version: 0, site, items: {
    bar: { kind: 'stall', at: [0, 0], w: 13, d: 6.5, h: 2.6, rank: 'a0' },
    benches: { kind: 'crowd_zone', zone, n: 110, rank: 'a1' },
  } } as Json)
  const i = c.issues.find((x: Json) => x.id === 'benches' && x.check === 'crowd_density') as Json
  expect(i.msg).toMatch(/110 people on the \d+ m² left free in its area \(14 × 8 m, 112 m²; the rest is taken by what stands in it, paths or cameras' views\)/)
  expect(i.area_m2).toBe(112)
  expect(i.clear_m2).toBeLessThan(50)
  expect(i.placed + i.left_out).toBe(110)
  // an area with nothing in it is only too small: said as before
  const open = compile({ name: 'T', version: 0, site, items: { crowd: { kind: 'crowd_zone', zone: { at: [0, 0], w: 5, d: 4 }, n: 200, rank: 'a0' } } } as Json)
  expect(issuesOf(open, 'crowd')[0]).toMatch(/^"crowd": 200 people on 20 m² is 10\.0 per m² \(limit 4\): placed 80, left out 120$/)
})
