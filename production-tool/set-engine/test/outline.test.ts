// An existing building on its own outline (features/set-kit-more.clan): validated and put in its stored form; built
// as walls and a flat roof; read by the checks as footprint strips (exact for square corners, within 0.25 m on a
// slant); never moved by a fix; an existing building without an outline is exactly as before.
import { describe, expect, test } from 'vitest'
import { compile } from '../src/plan/compile'
import * as G from '../src/plan/geom'
import { outlineStrips, STRIP_TOL } from '../src/plan/outline'
import { quantities } from '../src/plan/quantities'
import type { Json } from '../src/types'
import { digest } from './oracle/digest'

const site = { w: 200, d: 120, use: 'outdoor' }
const plan = (items: Json): Json => ({ name: 'T', version: 0, site, items: Object.fromEntries(Object.entries<Json>(items).map(([id, it], i) => [id, { rank: `a${i}`, ...it }])) })
const built = (p: Json): Json => compile(structuredClone(p))
const of = (p: Json, check: string): Json[] => built(p).issues.filter((i: Json) => i.check === check)
/** An L: 22 × 14 with a 12 × 9 notch out of its south-east corner (own frame, metres from its middle). */
const L: G.Pt[] = [[-11, -7], [11, -7], [11, -2], [-1, -2], [-1, 7], [-11, 7]]
const area = (fs: Json[]): number => fs.reduce((s, f) => s + 4 * f.hw * f.hd, 0)

describe('outline strips', () => {
  test('square corners: exact, a few strips, covering the area once', () => {
    const s = outlineStrips(L)
    expect(s.length).toBeLessThanOrEqual(3)
    expect(area(s)).toBeCloseTo(G.polyArea(L), 6)
  })
  test('a U shape and a slanted wall: never more than 0.25 m past the wall, never short of it', () => {
    const U: G.Pt[] = [[0, 0], [30, 0], [30, 20], [20, 20], [20, 8], [10, 8], [10, 20], [0, 20]]
    expect(area(outlineStrips(U))).toBeCloseTo(G.polyArea(U), 6)
    const slant: G.Pt[] = [[0, 0], [20, 0], [12, 15], [0, 15]]
    const s = outlineStrips(slant)
    expect(s.length).toBeLessThanOrEqual(400)
    const over = area(s) - G.polyArea(slant), wall = Math.hypot(8, 15)
    expect(over).toBeGreaterThanOrEqual(-1e-6)
    expect(over).toBeLessThanOrEqual(wall * STRIP_TOL)
    // every point of the polygon is in a strip; no strip reaches more than tol past the slanted wall
    for (let x = 0.1; x < 20; x += 0.7) for (let z = 0.1; z < 15; z += 0.7) {
      const inside = G.inPoly(slant, x, z), inStrip = s.some((f) => Math.abs(x - f.x) <= f.hw + 1e-9 && Math.abs(z - f.z) <= f.hd + 1e-9)
      if (inside) expect(inStrip).toBe(true)
      if (inStrip && !inside) expect(G.distToPolyline([...slant, slant[0]], x, z)).toBeLessThanOrEqual(STRIP_TOL + 1e-6)
    }
  })
  test('500 corners stay within 400 strips', () => {
    const ring: G.Pt[] = Array.from({ length: 500 }, (_, i) => [Math.cos(i / 500 * G.TAU) * 40, Math.sin(i / 500 * G.TAU) * 30] as G.Pt)
    expect(outlineStrips(ring).length).toBeLessThanOrEqual(400)
  })
})

describe('an existing building with an outline', () => {
  test('builds walls, posts and a roof; its footprints are the strips, turned and placed', () => {
    const C = built(plan({ hall: { kind: 'existing', at: [10, 5], yaw: 90, outline: L, h: 7 } }))
    expect(C.issues).toEqual([])
    const r = C.items.get('hall')
    expect(r.foots.length).toBeLessThanOrEqual(3)
    expect(r.foots.reduce((s: number, f: Json) => s + 4 * f.hw * f.hd, 0)).toBeCloseTo(G.polyArea(L), 6)
    expect(r.solids.length).toBe(r.foots.length)
    expect(C.parts.list.filter((p: Json) => p.sid === 'hall' && p.prim === 'prism').length).toBe(4)   // an L of six corners is four triangles
    expect(C.parts.list.filter((p: Json) => p.sid === 'hall' && p.prim === 'box').length).toBe(12)    // a wall and a post at each corner
  })
  test('a stall in the notch raises no overlap; one across the wall does', () => {
    const hall = { kind: 'existing', at: [0, 0], outline: L, h: 7 }
    expect(of(plan({ hall, kiosk: { kind: 'stall', at: [5, 3], w: 4, d: 3, h: 3 } }), 'overlap')).toEqual([])
    const [o] = of(plan({ hall, kiosk: { kind: 'stall', at: [-1, 3], w: 4, d: 3, h: 3 } }), 'overlap')
    expect(o.ids).toEqual(expect.arrayContaining(['hall', 'kiosk']))
    // the fix moves the stall, never the building
    expect(Object.keys(o.fix_patch?.set ?? {})).toEqual(['kiosk'])
  })
  test('a stall against a slanted wall overlaps only when within 0.25 m of crossing it', () => {
    const hall = { kind: 'existing', at: [0, 0], outline: [[-10, -10], [10, -10], [0, 10], [-10, 10]], h: 6 }
    // the slanted wall runs from (10, -10) to (0, 10): its outward normal is (2, 1) / √5
    const n = [2 / Math.sqrt(5), 1 / Math.sqrt(5)], mid = [5, 0]
    const at = (gap: number): number[] => [mid[0] + n[0] * (gap + 0.5), mid[1] + n[1] * (gap + 0.5)]
    expect(of(plan({ hall, kiosk: { kind: 'prop', at: at(0.6), w: 1, d: 1, h: 1, yaw: (Math.atan2(n[0], n[1]) * 180) / Math.PI } }), 'overlap')).toEqual([])
    expect(of(plan({ hall, kiosk: { kind: 'prop', at: at(-0.3), w: 1, d: 1, h: 1, yaw: (Math.atan2(n[0], n[1]) * 180) / Math.PI } }), 'overlap').length).toBe(1)
  })
  test('an outline in site coordinates with no `at` is put in its stored form', () => {
    const C = built(plan({ hall: { kind: 'existing', outline: [[20, 10], [42, 10], [42, 15], [30, 15], [30, 24], [20, 24]], h: 6 } }))
    expect(C.issues).toEqual([])
    const it = C.plan.items[0]
    expect(it.at).toEqual([31, 17])
    expect(it.outline).toEqual(L)
    const turned = built(plan({ hall: { kind: 'existing', yaw: 90, outline: [[0, 0], [10, 0], [10, 4], [0, 4]], h: 6 } })).plan.items[0]
    expect(turned.at).toEqual([5, 2])
    // corners taken back by the yaw: in its own frame the 10 m side runs along z
    expect(G.polyBounds(turned.outline).map((v: number) => Math.round(v * 1e6) / 1e6)).toEqual([-2, -5, 2, 5])
  })
  test('an outline that crosses itself, has fewer than 3 corners or no area is refused on that item only', () => {
    for (const outline of [[[0, 0], [10, 10], [10, 0], [0, 10]], [[0, 0], [5, 5]], [[0, 0], [5, 5], [10, 10]]]) {
      const C = built(plan({ hall: { kind: 'existing', at: [0, 0], outline, h: 6 }, s: { kind: 'stall', at: [50, 0] } }))
      expect(C.issues.filter((i: Json) => i.level === 'error').map((i: Json) => i.id)).toEqual(['hall'])
      expect(C.items.has('s')).toBe(true)
    }
  })
  test('quantities count the outline\'s own area', () => {
    const C = built(plan({ hall: { kind: 'existing', at: [0, 0], outline: L, h: 6 } }))
    expect(quantities(C).find((l) => l.item === 'Existing building, footprint')).toMatchObject({ quantity: G.polyArea(L), unit: 'm²' })
  })
  test('an existing building without an outline builds exactly as before', () => {
    const a = digest(built(plan({ lodge: { kind: 'existing', at: [60, -30], w: 20, d: 12, h: 8 } })))
    expect(a.parts).toBe(2)
    expect(a.partsHash).toBe('4fffde0e')   // as built before outlines existed
    expect(built(plan({ lodge: { kind: 'existing', at: [60, -30], w: 20, d: 12, h: 8 } })).items.get('lodge').foots).toEqual([{ cx: 60, cz: -30, hw: 10, hd: 6, yaw: 0 }])
  })
})
