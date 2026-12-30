// @vitest-environment happy-dom
// Water, outlines and hospitality in the room (features/set-kit-more.clan; issue #531): the Kit's new tiles, water and
// outlines in the plan view, the Draw tool's corners, the water inspector's kinds and ring, the bridge fix's words,
// and site marks never in a still.

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setEngine } from './engineSet'
import { inspectorRows } from './fields'
import { Inspector, type InspectorActions } from './Inspector'
import { pinPartOf, toPlan, type SetEntity, type SetItem } from './model'
import { buildItem, defaultItem, GROUP_OF, KIT, outlineOnSite, outlineStored } from './planView'
import { click, cornersOf, distinct, finish, moveCorner, ringedBy, ringRound, simple, toWaterKind, waterKind, type Drawing } from './corners'
import { isGround } from './quantityWords'
import { FURNITURE } from '../../../set-engine/src/plan/schema'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const entity = (items: Record<string, Record<string, unknown>>): SetEntity => ({
  id: 'set_01', v: 1, field_v: {}, name: 'Show site', engine: { plan_form: 1, kit: 1 }, site: { w: 300, d: 200, use: 'outdoor' },
  items: Object.fromEntries(Object.entries(items).map(([id, it], k) => [id, { rank: `a${k}`, ...it }])) as unknown as SetEntity['items'],
})
const L: [number, number][] = [[20, 10], [42, 10], [42, 15], [30, 15], [30, 24], [20, 24]]

let root: Root | null = null
let host: HTMLDivElement | null = null
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; host = null })
const mount = (el: ReturnType<typeof createElement>) => {
  host = document.createElement('div'); document.body.appendChild(host)
  root = createRoot(host)
  act(() => root!.render(el))
  return host
}

describe('the Kit', () => {
  it('has water, a moat, the AC plant and a Hospitality tile for each form and the container', () => {
    const keys = KIT.map((k) => k.key)
    for (const k of ['water', 'moat', 'ac_plant', 'container', ...Object.keys(FURNITURE)]) expect(keys, k).toContain(k)
    expect(KIT.filter((k) => k.catalog === 'Hospitality').map((k) => k.label)).toEqual([...Object.values(FURNITURE).map((f) => f.label), 'Container unit'])
    expect(new Set(keys).size).toBe(keys.length)
  })
  it('a pond is a zone 18 × 12 m, a moat a channel 8 m wide, a sofa its form\'s size', () => {
    expect(defaultItem('water', [5, 5])).toEqual({ kind: 'water', zone: { at: [5, 5], w: 18, d: 12 } })
    expect(defaultItem('moat', [0, 0])).toEqual({ kind: 'water', points: [[-20, 0], [20, 0]], width: 8 })
    expect(defaultItem('sofa', [1, 2])).toEqual({ kind: 'furniture', at: [1, 2], form: 'sofa', w: 2, d: 0.9, h: 0.85 })
    expect(defaultItem('container', [0, 0])).toMatchObject({ kind: 'container', w: 6.1, d: 2.44, h: 2.6, storeys: 1 })
    expect(defaultItem('ac_plant', [0, 0])).toMatchObject({ kind: 'generator', form: 'ac' })
  })
  it('every new tile builds with no finding', async () => {
    for (const k of ['water', 'moat', 'ac_plant', 'container', ...Object.keys(FURNITURE)]) {
      const b = await setEngine.compile(toPlan(entity({ it: defaultItem(k, [0, 0]) as Record<string, unknown> })))
      expect(b.issues, k).toEqual([])
    }
  })
})

describe('water and outlines in the plan view', () => {
  it('a pond is ground with its m²; a channel a line with its width, closed when it rings', () => {
    expect(GROUP_OF('water')).toBe('paths')
    expect(buildItem({ id: 'p', kind: 'water', rank: 'a', zone: { at: [0, 0], w: 18, d: 12 } })).toMatchObject({ area: 216, facts: '216 m²' })
    const ring = buildItem({ id: 'm', kind: 'water', rank: 'a', points: [[0, 0], [10, 0], [10, 10], [0, 10]], width: 8, loop: true })
    expect(ring).toMatchObject({ width: 8, facts: '40 m' })
    expect(ring.line).toHaveLength(5)
  })
  it('an outline is drawn on its own corners, from its `at` and turned by its yaw; the stored form goes back', () => {
    const s = outlineStored(L)
    expect(s.at).toEqual([31, 17])
    expect(outlineOnSite({ kind: 'existing', rank: 'a', ...s } as SetItem)).toEqual(L)
    const turned = outlineStored(L, 90)
    const back = outlineOnSite({ kind: 'existing', rank: 'a', yaw: 90, ...turned } as SetItem).map(([x, z]) => [Math.round(x * 1e6) / 1e6, Math.round(z * 1e6) / 1e6])
    expect(back).toEqual(L)
    const b = buildItem({ id: 'hall', kind: 'existing', rank: 'a', ...s, h: 7 })
    expect(b).toMatchObject({ group: 'structures', facts: '6 corners', area: 200, h: 7 })
  })
  it('the engine draws an outline as its strips and the room keeps its polygon', async () => {
    const b = await setEngine.compile(toPlan(entity({ hall: { kind: 'existing', ...outlineStored(L), h: 7 } })))
    expect(b.items.get('hall')!.poly).toHaveLength(6)
    expect(b.items.get('hall')!.foots.length).toBeGreaterThan(1)
  })
  it('water is ground as it is in Quantities; an outline is a size field (it pins Size)', () => {
    expect(isGround({ kind: 'water', item: 'Water: Lake' })).toBe(true)
    expect(pinPartOf('outline')).toBe('size')
  })
})

describe('draw corners', () => {
  const d0: Drawing = { kind: 'area', pts: [], target: null }
  it('clicks add corners; a click on the first closes once there are three', () => {
    let d = d0
    for (const p of [[0, 0], [10, 0], [10, 8]] as [number, number][]) d = click(d, p, false).d
    expect(click(d0, [0, 0], true).close).toBe(false)
    expect(click(d, [0, 0], true)).toMatchObject({ close: true })
    expect(distinct([[0, 0], [0, 0.1], [5, 0], [5, 5], [0.1, 0]])).toEqual([[0, 0], [5, 0], [5, 5]])
  })
  it('finishes as a new area, keep-out or water (a big one a lake), or refuses a shape that crosses or is short', () => {
    const sq: [number, number][] = [[0, 0], [10, 0], [10, 8], [0, 8]]
    expect(finish({ ...d0, pts: sq }, {})).toEqual({ add: { kind: 'area', zone: { poly: sq } }, words: 'draw an area' })
    expect(finish({ kind: 'water', pts: sq, target: null }, {})).toMatchObject({ add: { kind: 'water', label: 'Pond' } })
    expect(finish({ kind: 'water', pts: [[0, 0], [50, 0], [50, 40], [0, 40]], target: null }, {})).toMatchObject({ add: { label: 'Lake' } })
    expect(finish({ ...d0, pts: [[0, 0], [10, 10], [10, 0], [0, 10]] }, {})).toEqual({ error: expect.stringMatching(/cross/) })
    expect(finish({ ...d0, pts: [[0, 0], [10, 0]] }, {})).toEqual({ error: 'An outline needs three corners or more.' })
    expect(simple(sq)).toBe(true)
  })
  it('an outline goes on the selected existing building, in its stored form and turned back by its yaw; else a new one', () => {
    const items = { lodge: { kind: 'existing', rank: 'a', at: [0, 0], w: 20, d: 12, h: 8, yaw: 0 } as SetItem }
    expect(finish({ kind: 'outline', pts: L, target: 'lodge' }, items)).toEqual({ set: { id: 'lodge', fields: outlineStored(L) }, words: 'draw the outline of "lodge"' })
    expect(finish({ kind: 'outline', pts: L, target: null }, items)).toMatchObject({ add: { kind: 'existing', h: 8, ...outlineStored(L) } })
  })
  it('a corner knob moves one corner of an outline (the building stays put) or of a drawn zone', () => {
    const it = { kind: 'existing', rank: 'a', ...outlineStored(L) } as SetItem
    expect(cornersOf(it)).toEqual(L)
    const m = moveCorner(it, 0, [18, 8])!
    expect(outlineOnSite({ ...it, ...m } as SetItem)[0]).toEqual([18, 8])
    expect(outlineOnSite({ ...it, ...m } as SetItem)[1]).toEqual(L[1])
    const zone = { kind: 'keep_out', rank: 'a', zone: { poly: [[0, 0], [5, 0], [5, 5]] } } as SetItem
    expect(moveCorner(zone, 2, [6, 6])).toEqual({ zone: { poly: [[0, 0], [5, 0], [6, 6]] } })
    expect(cornersOf({ kind: 'stall', rank: 'a', at: [0, 0] } as SetItem)).toBeNull()
  })
})

describe('water kinds and the ring', () => {
  const pond = { kind: 'water', rank: 'a', zone: { at: [10, 5], w: 18, d: 12 } } as SetItem
  it('Pond, Lake and Channel are a zone or a line round where it is', () => {
    expect(waterKind(pond)).toBe('pond')
    expect(toWaterKind(pond, 'lake')).toMatchObject({ zone: { at: [10, 5], w: 40, d: 30 }, label: 'Lake', points: undefined })
    expect(toWaterKind(pond, 'channel')).toMatchObject({ zone: undefined, points: [[-10, 5], [30, 5]], width: 8 })
    expect(waterKind({ ...pond, zone: undefined, points: [[0, 0], [1, 1]] } as SetItem)).toBe('channel')
  })
  it('a ring goes round a structure, half its width and 2 m out, and the room says which', async () => {
    const b = await setEngine.compile(toPlan(entity({ office: { kind: 'stall', at: [0, 0], w: 10, d: 6, h: 3, label: 'Production office' }, moat: { kind: 'water', points: [[0, 30], [20, 30]], width: 8 } })))
    const ring = ringRound(b.items.get('office')!, 8)
    expect(ring).toEqual([[-11, -9], [11, -9], [11, 9], [-11, 9]])
    expect(ringedBy(b, { kind: 'water', rank: 'a', points: ring, width: 8, loop: true } as SetItem, 'moat')?.id).toBe('office')
  })
  it('the inspector shows Kind, the Ring switch and its words; the switch writes a ring round the nearest structure', async () => {
    const set = entity({ office: { kind: 'stall', at: [0, 0], w: 10, d: 6, h: 3, label: 'Production office' }, moat: { kind: 'water', points: [[0, 30], [20, 30]], width: 8 } })
    const built = await setEngine.compile(toPlan(set))
    const actions = { setFields: vi.fn(), setPinned: vi.fn(), rename: vi.fn(), setName: vi.fn(), setSite: vi.fn(), setPhase: vi.fn(), showIssue: vi.fn(), deselect: vi.fn() } satisfies InspectorActions
    const el = mount(createElement(Inspector, { set, ids: ['moat'], built, schemaOf: (k: string) => setEngine.schemaOf(k), actions }))
    expect([...el.querySelectorAll('[aria-label="Kind"] button')].map((b) => [b.textContent, b.getAttribute('aria-checked')])).toEqual([['Pond', 'false'], ['Lake', 'false'], ['Channel', 'true']])
    expect(el.textContent).toContain('Off: a channel with two ends')
    expect(el.textContent).toContain('No fix moves water.')
    act(() => (el.querySelector('[aria-label="Ring (a moat)"]') as HTMLButtonElement).click())
    expect(actions.setFields).toHaveBeenCalledWith({ loop: true, points: [[-11, -9], [11, -9], [11, 9], [-11, 9]] })
    // ringed: the words name the structure
    act(() => root!.render(createElement(Inspector, { set: entity({ ...Object.fromEntries(Object.entries(set.items)), moat: { kind: 'water', points: [[-11, -9], [11, -9], [11, 9], [-11, 9]], width: 8, loop: true } }), ids: ['moat'], built, schemaOf: (k: string) => setEngine.schemaOf(k), actions })))
    expect(el.textContent).toContain('A ring channel round the Production office')
  })
  it('an existing building\'s Outline group starts the Draw tool; a container says its length in feet', () => {
    const drawCorners = vi.fn()
    const actions = { setFields: vi.fn(), setPinned: vi.fn(), rename: vi.fn(), setName: vi.fn(), setSite: vi.fn(), setPhase: vi.fn(), showIssue: vi.fn(), deselect: vi.fn(), drawCorners }
    const el = mount(createElement(Inspector, { set: entity({ lodge: { kind: 'existing', at: [0, 0], w: 20, d: 12, h: 8 }, box: { kind: 'container', at: [20, 0], w: 12.2 } }), ids: ['lodge'], built: null, schemaOf: (k: string) => setEngine.schemaOf(k), actions }))
    expect(el.querySelector('[data-si-own="outline"]')!.textContent).toContain('a rectangle')
    act(() => ([...el.querySelectorAll('button')].find((b) => b.textContent === 'Draw its corners') as HTMLButtonElement).click())
    expect(drawCorners).toHaveBeenCalledWith('outline')
    act(() => root!.render(createElement(Inspector, { set: entity({ box: { kind: 'container', at: [20, 0], w: 12.2 } }), ids: ['box'], built: null, schemaOf: (k: string) => setEngine.schemaOf(k), actions })))
    expect(el.querySelector('[aria-label="Length"] [aria-checked="true"]')!.textContent).toBe('40 ft')
  })
  it('furniture\'s Form is a list of names, and its fields have labels', () => {
    const rows = inspectorRows('furniture', setEngine.schemaOf('furniture')!)
    expect(rows.find((r) => r.name === 'afloat')).toMatchObject({ label: 'Floats', control: 'switch' })
    expect(rows.find((r) => r.name === 'form')!.hint).toBeUndefined()
    expect(inspectorRows('container', setEngine.schemaOf('container')!).find((r) => r.name === 'glazed')).toMatchObject({ label: 'Glazed side' })
  })
})

describe('the bridge fix', () => {
  it('a path across a moat warns, and its Fix says "add a bridge" and adds one through the pin-checked path', async () => {
    const set = entity({ moat: { kind: 'water', points: [[-24, -19], [24, -19], [24, 19], [-24, 19]], width: 8, loop: true }, gate: { kind: 'path', points: [[0, 0], [0, 50]], width: 3 } })
    const b = await setEngine.compile(toPlan(set))
    const i = b.issues.find((x) => x.check === 'water_crossing')!
    expect(i.fix_words).toBe('add a bridge')
    const { accepted, refused } = await setEngine.accept(toPlan(set), i.fix_patch!)
    expect(refused).toEqual([])
    expect(accepted.add![0]).toMatchObject({ kind: 'bridge', on_path_ok: true })
  })
})
