// Hospitality (features/set-kit-more.clan; issue #531): one furniture kind whose form says the piece, a container
// unit, an AC plant; seated people on sofas; a counter a queue starts at; a row of a form; Quantities by what each is.
import { Box3, Vector3 } from 'three'
import { describe, expect, test } from 'vitest'
import { compile } from '../src/plan/compile'
import { quantities } from '../src/plan/quantities'
import { CONTAINER, FURNITURE, PRODUCTION_KIT } from '../src/plan/schema'
import type { Json } from '../src/types'

const site = { w: 200, d: 120, use: 'outdoor' }
const plan = (items: Json): Json => ({ name: 'T', version: 0, site, items: Object.fromEntries(Object.entries<Json>(items).map(([id, it], i) => [id, { rank: `a${i}`, ...it }])) })
const built = (p: Json): Json => compile(structuredClone(p))
/** The world box of every part an item made (each part a unit primitive under its matrix). */
function extent(C: Json, id: string): Box3 {
  const b = new Box3()
  for (const p of C.parts.list) if (p.sid === id) for (const x of [-0.5, 0.5]) for (const y of [-0.5, 0.5]) for (const z of [-0.5, 0.5]) b.expandByPoint(new Vector3(x, y, z).applyMatrix4(p.m))
  return b
}

describe('furniture', () => {
  test('every form builds within its own w × d × h (as the Kit places it), with no issue', () => {
    for (const [form, f] of Object.entries(FURNITURE)) {
      const C = built(plan({ it: { kind: 'furniture', form, at: [0, 0], w: f.w, d: f.d, h: f.h, ...(form === 'screen' ? { slats: true } : {}) } }))
      expect(C.issues, form).toEqual([])
      const b = extent(C, 'it')
      expect(b.max.y, form).toBeLessThanOrEqual(f.h + 0.02)
      expect(b.min.y, form).toBeGreaterThanOrEqual(-0.02)
      expect(b.max.x - b.min.x, form).toBeLessThanOrEqual(f.w + 0.11)
      expect(b.max.z - b.min.z, form).toBeLessThanOrEqual(f.d + 0.11)
      expect(C.items.get('it').foots).toEqual([{ cx: 0, cz: 0, hw: f.w / 2, hd: f.d / 2, yaw: 0 }])
    }
  })
  test('the Kit has a Hospitality tile for each form and the container, and AC plant and water in their catalogs', () => {
    const hosp = PRODUCTION_KIT.filter((e) => e.catalog === 'Hospitality')
    expect(hosp.map((e) => e.id)).toEqual([...Object.keys(FURNITURE), 'container'])
    expect(PRODUCTION_KIT.find((e) => e.id === 'ac_plant')).toMatchObject({ kind: 'generator', catalog: 'Structures & power', fields: { form: 'ac' } })
    expect(PRODUCTION_KIT.filter((e) => e.kind === 'water').map((e) => [e.id, e.catalog])).toEqual([['water', 'Site'], ['moat', 'Site']])
  })
  test('a seated crowd sits on the sofas, armchairs and lounge sets inside it, a seat a person', () => {
    const C = built(plan({
      s1: { kind: 'furniture', form: 'sofa', at: [0, 0] },
      s2: { kind: 'furniture', form: 'armchair', at: [3, 0], yaw: 90 },
      s3: { kind: 'furniture', form: 'lounge_set', at: [0, 6] },
      far: { kind: 'furniture', form: 'sofa', at: [60, 0] },
      guests: { kind: 'crowd_zone', zone: { at: [0, 3], w: 12, d: 12 }, n: 10, seated: true },
    }))
    const seated = C.spots.filter((s: Json) => s.kind === 'seated')
    expect(seated.length).toBe(FURNITURE.sofa.seats + FURNITURE.armchair.seats + FURNITURE.lounge_set.seats)
    expect(C.spots.length).toBe(10)
    // the armchair turned 90° faces east: its sitter too
    const chair = seated.find((s: Json) => Math.abs(s.x - 3) < 0.5 && Math.abs(s.z) < 0.5)
    expect(chair.face).toBeCloseTo(Math.PI / 2, 6)
    for (const s of seated) expect(Math.abs(s.x - 60)).toBeGreaterThan(5)
  })
  test('a counter is where a queue starts, and carries a printed front; a pod is closed', () => {
    const C = built(plan({ desk: { kind: 'furniture', form: 'counter', at: [0, 0] }, line: { kind: 'queue', for: 'desk', n: 6 } }))
    expect(C.items.get('desk').counters).toHaveLength(1)
    expect(C.spots.filter((s: Json) => s.kind === 'queue').length).toBe(6)
    expect(built(plan({ desk: { kind: 'furniture', form: 'counter', at: [0, 0], art: { face: { text: 'Welcome' } } } })).items.get('desk').info.surfaces.face).toBeTruthy()
    const A = compile(plan({ desk: { kind: 'furniture', form: 'counter', at: [0, 0], art: { face: { text: 'Welcome' } } } }), { art: true })
    expect(A.art.map((a: Json) => a.id)).toEqual(['desk.face'])
    expect(built(plan({ pod: { kind: 'furniture', form: 'pod', at: [0, 0] } })).items.get('pod').info.closed).toBe(true)
  })
  test('a row says the form of its pieces; a row without it is unchanged', () => {
    const C = built(plan({ lounge: { kind: 'row', from: [0, 0], to: [12, 0], n: 4, size: [2, 0.9], piece: 'furniture', form: 'sofa', h: 0.85 } }))
    expect(C.issues).toEqual([])
    expect(C.items.get('lounge/0').it.form).toBe('sofa')
    expect(C.items.get('lounge/0').seats).toHaveLength(3)
    expect(built(plan({ r: { kind: 'row', from: [0, 0], to: [12, 0], n: 4 } })).items.get('r/0').it).not.toHaveProperty('form')
  })
})

describe('container and AC plant', () => {
  test('a container is a storey a box, 20 ft by default; 3 storeys stand 7.8 m', () => {
    const one = built(plan({ c: { kind: 'container', at: [0, 0] } })).items.get('c')
    expect(one.h).toBeCloseTo(CONTAINER.storeyH, 6)
    expect(one.foots[0]).toMatchObject({ hw: CONTAINER.w / 2, hd: CONTAINER.d / 2 })
    const three = built(plan({ c: { kind: 'container', at: [0, 0], storeys: 3, glazed: true, w: 12.2 } })).items.get('c')
    expect(three.h).toBeCloseTo(7.8, 6)
    expect(built(plan({ c: { kind: 'container', at: [0, 0], storeys: 4 } })).issues[0].check).toBe('invalid_number')
  })
  test('a generator of form ac builds, and a generator without a form is as before', () => {
    expect(built(plan({ ac: { kind: 'generator', form: 'ac', at: [0, 0], w: 2, d: 1.2, h: 1.8 } })).issues).toEqual([])
    const g = built(plan({ g: { kind: 'generator', at: [0, 0] } }))
    expect(g.parts.list.filter((p: Json) => p.sid === 'g').length).toBe(3)
  })
})

describe('quantities by what each piece is', () => {
  test('forms, containers and AC plant are named; a row of sofas counts with the other sofas', () => {
    const C = built(plan({
      s1: { kind: 'furniture', form: 'sofa', at: [0, 0] }, s2: { kind: 'furniture', form: 'sofa', at: [4, 0] },
      bar: { kind: 'furniture', form: 'counter', at: [10, 0] },
      c20: { kind: 'container', at: [20, 0] }, c40: { kind: 'container', at: [20, 10], w: 12.2, storeys: 2 },
      ac: { kind: 'generator', form: 'ac', at: [40, 0] },
      lounge: { kind: 'row', from: [0, 20], to: [12, 20], n: 3, size: [2, 0.9], piece: 'furniture', form: 'sofa' },
    }))
    const q = quantities(C).map((l) => [l.item, l.quantity])
    expect(q).toEqual(expect.arrayContaining([['Lounge sofa', 5], ['Reception counter', 1], ['Container unit 20 ft', 1], ['Container unit 40 ft, 2 storeys', 1], ['AC plant', 1]]))
  })
})
