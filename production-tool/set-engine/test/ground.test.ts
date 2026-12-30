// Ground in 3D and site marks (features/set-kit-more.clan): an area, a keep-out and water are laid on the ground as
// thin parts tagged `ground` or `mark`; they never block a camera; a view can hide the marks alone; a plan without them
// builds as before.
import { Vector3 } from 'three'
import { describe, expect, test } from 'vitest'
import { compile } from '../src/plan/compile'
import { GROUND, triangleMatrix, triangulate } from '../src/plan/ground'
import { build, makeMaterials, poseBatches, PRIMS } from '../src/render/batch'
import type { Json } from '../src/types'

const site = { w: 200, d: 120, use: 'outdoor' }
const plan = (items: Json, cameras?: Json): Json => ({ name: 'T', version: 0, site, items: Object.fromEntries(Object.entries<Json>(items).map(([id, it], i) => [id, { rank: `a${i}`, ...it }])), ...(cameras ? { cameras } : {}) })
const built = (p: Json): Json => compile(structuredClone(p))
const partsOf = (C: Json, id: string): Json[] => C.parts.list.filter((p: Json) => p.sid === id)

describe('a triangle on the ground', () => {
  test('the unit prism maps onto the triangle, its top cap at the given height and facing up, either winding', () => {
    for (const [a, b, c] of [[[0, 0], [4, 0], [0, 3]], [[0, 0], [0, 3], [4, 0]], [[-2, 5], [7, 1], [3, 9]]] as [number, number][][]) {
      const m = triangleMatrix(a, b, c, 0.5, 0.01), g = PRIMS.prism().applyMatrix4(m)
      expect(m.determinant()).toBeGreaterThan(0)
      const pos = g.getAttribute('position'), top: number[][] = []
      for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getY(i) - 0.5) < 1e-9) top.push([+pos.getX(i).toFixed(6), +pos.getZ(i).toFixed(6)])
      for (const p of [a, b, c]) expect(top).toContainEqual([p[0], p[1]])
      // the face whose vertices are all at the top looks up
      const nrm = g.getAttribute('normal'); g.computeVertexNormals()
      let up = false; for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getY(i) - 0.5) < 1e-9 && new Vector3(nrm.getX(i), nrm.getY(i), nrm.getZ(i)).y > 0.99) up = true
      expect(up).toBe(true)
    }
  })
  test('an L-shaped polygon is cut into triangles that cover its area', () => {
    const L: [number, number][] = [[0, 0], [10, 0], [10, 4], [4, 4], [4, 8], [0, 8]], tris = triangulate(L)
    const area = tris.reduce((s, [i, j, k]) => s + Math.abs((L[j][0] - L[i][0]) * (L[k][1] - L[i][1]) - (L[j][1] - L[i][1]) * (L[k][0] - L[i][0])) / 2, 0)
    expect(area).toBeCloseTo(56, 6)
  })
})

describe('areas, keep-outs and water on the ground', () => {
  const p = plan({
    car_park: { kind: 'area', zone: { at: [-60, 0], w: 40, d: 30 }, label: 'Car park' },
    apron: { kind: 'area', zone: { at: [0, -40], w: 30, d: 6 }, made_of: 'trackway' },
    lawn: { kind: 'keep_out', zone: { poly: [[40, 20], [70, 20], [70, 45], [40, 45]] } },
    pond: { kind: 'water', zone: { at: [60, -30], w: 18, d: 12 } },
    moat: { kind: 'water', points: [[-20, 20], [20, 20], [20, 50], [-20, 50]], width: 6, loop: true },
  })
  const C = built(p)
  test('each builds thin parts on the ground with its tag; a plain area and a keep-out are marks', () => {
    expect(C.issues).toEqual([])
    for (const [id, tag, mat] of [['car_park', 'mark', 'mark'], ['lawn', 'mark', 'mark'], ['apron', 'ground', 'ground'], ['pond', 'ground', 'water'], ['moat', 'ground', 'water']]) {
      const ps = partsOf(C, id)
      expect(ps.length, id).toBeGreaterThan(0)
      expect(new Set(ps.map((x) => x.tag)), id).toEqual(new Set([tag]))
      expect(new Set(ps.map((x) => x.mat)), id).toEqual(new Set([mat]))
      for (const q of ps) expect(q.m.elements[13], id).toBeLessThan(0.02)   // under the path ribbon (0.02 m)
    }
    expect(GROUND.water).toBeLessThan(0.02)
    expect(C.waters.map((w: Json) => w.id)).toEqual(['pond', 'moat'])
    expect(C.items.get('moat')).toMatchObject({ kind: 'water', loop: true, half: 3 })
    expect(C.items.get('moat').length).toBeCloseTo(140, 6)
  })
  test('ground is not in a camera\'s way: a camera looking at the middle of a car park or of water raises nothing', () => {
    const cams = [{ name: 'lot', pos: [-60, 1.7, 30], look: [-60, 0.5, 0] }, { name: 'pond', pos: [60, 1.7, -10], look: [60, 0.2, -30] }, { name: 'low', pos: [-60, 0.4, 0], look: [-40, 0.4, 0] }]
    const D = built({ ...p, cameras: cams })
    expect(D.issues.filter((i: Json) => /camera/.test(i.check))).toEqual([])
  })
  test('a crowd zone over a trackway area keeps its people', () => {
    const q = plan({ apron: { kind: 'area', zone: { at: [0, 0], w: 30, d: 20 }, made_of: 'trackway' }, fans: { kind: 'crowd_zone', zone: { at: [0, 0], w: 30, d: 20 }, n: 300 } })
    expect(built(q).spots.length).toBe(300)
  })
  test('a view hides the marks alone (`<id>#mark`), and a drag of an area poses its parts', () => {
    const B = build(C.parts, makeMaterials(null), { shadows: false })
    const marks = new Map<string, null>([['car_park#mark', null], ['lawn#mark', null]])
    const n = poseBatches(B.batches, marks)
    expect(n).toBe(partsOf(C, 'car_park').length + partsOf(C, 'lawn').length)
    const keep = poseBatches(B.batches, new Map([['pond#mark', null]]))
    expect(keep).toBe(0)
    expect(poseBatches(B.batches, new Map([['car_park', null]]))).toBe(partsOf(C, 'car_park').length)
  })
  test('the ground adds at most three draw calls (ground, water, mark materials) over the plan without it', () => {
    const keys = new Set<string>(C.parts.list.filter((x: Json) => x.tag).map((x: Json) => `${x.prim}|${x.mat}`))
    expect([...keys].every((k) => /\|(ground|water|mark)$/.test(k))).toBe(true)
    expect(new Set([...keys].map((k) => k.split('|')[1])).size).toBeLessThanOrEqual(3)
  })
  test('a plan without ground items makes no ground parts', () => {
    const D = built(plan({ s: { kind: 'stall', at: [0, 0], w: 4, d: 3, h: 3 } }))
    expect(D.parts.list.some((x: Json) => x.tag === 'ground' || x.tag === 'mark')).toBe(false)
    expect(D.waters).toEqual([])
  })
})
