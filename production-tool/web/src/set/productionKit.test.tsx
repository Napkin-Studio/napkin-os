// @vitest-environment happy-dom
// Production kinds, kit and quantities in the room (features/set-production-kit.clan; issues #563, #553, #531, #579,
// #580): the Kit's new tiles place what they say, an area and a keep-out draw as ground, the checks reach the dock, a
// row added inside a tent is square, and the Quantities panel shows the engine's count with a CSV.

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { groupOfCheck } from './checks'
import { setEngine } from './engineSet'
import { inspectorRows } from './fields'
import { Kit } from './LeftPanel'
import { toPlan, type SetEntity } from './model'
import { buildItem, defaultItem, GROUP_OF, KIT } from './planView'
import { Quantities } from './Quantities'
import { byGroup, quantitiesFile, quantityRows, quantityWords } from './quantityWords'
import type { QuantityLine } from './engine'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const entity = (items: Record<string, Record<string, unknown>>): SetEntity => ({
  id: 'set_01', v: 1, field_v: {}, name: 'Show site', engine: { plan_form: 1, kit: 1 }, site: { w: 500, d: 400, use: 'outdoor' },
  items: Object.fromEntries(Object.entries(items).map(([id, it], k) => [id, { rank: `a${k}`, ...it }])) as unknown as SetEntity['items'],
})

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
  it('offers the production kit, each tile a kind the engine has', () => {
    const keys = KIT.map((k) => k.key)
    for (const k of ['trackway', 'ground_mat', 'fence_panel', 'crowd_barrier', 'vehicle_bridge', 'pedestrian_bridge', 'stage_deck', 'truss', 'portal', 'generator', 'shade_sail', 'stretch_tent', 'pagoda', 'toilet_block', 'water_point', 'area', 'existing', 'keep_out']) expect(keys, k).toContain(k)
    expect(new Set(keys).size).toBe(keys.length)
    for (const k of setEngine.kinds()) expect(setEngine.schemaOf(k.kind), k.key).toBeTruthy()
    // the tiles that were there are there still, placed by their kind
    expect(KIT.find((k) => k.key === 'stage')).toMatchObject({ kind: 'stage', label: 'Stage' })
    expect(defaultItem('stage', [0, 0])).toEqual({ kind: 'stage', at: [0, 0], w: 26, d: 15, h: 14 })
  })
  it('a tile places its kind with what makes it that piece', () => {
    expect(defaultItem('trackway', [10, 5])).toEqual({ kind: 'path', points: [[-10, 5], [30, 5]], made_of: 'trackway', width: 3 })
    expect(defaultItem('fence_panel', [0, 0])).toMatchObject({ kind: 'fence', made_of: 'fence_panel', panel: 3.5 })
    expect(defaultItem('crowd_barrier', [0, 0])).toMatchObject({ kind: 'fence', made_of: 'crowd_barrier', panel: 2.3 })
    expect(defaultItem('shade_sail', [1, 2])).toEqual({ kind: 'tent', at: [1, 2], form: 'sail', w: 8, d: 8, h: 4 })
    expect(defaultItem('keep_out', [1, 2])).toEqual({ kind: 'keep_out', zone: { at: [1, 2], w: 30, d: 20 } })
    expect(defaultItem('existing', [0, 0])).toEqual({ kind: 'existing', at: [0, 0], w: 20, d: 12, h: 8 })
    expect(defaultItem('ground_mat', [0, 0])).toMatchObject({ kind: 'area', made_of: 'ground_mat' })
    // one tile's item is never another's (the entry's fields are copied)
    const a = defaultItem('pagoda', [0, 0]) as unknown as { openings: string[] }
    a.openings.push('back')
    expect((defaultItem('pagoda', [0, 0]) as unknown as { openings: string[] }).openings).toEqual(['front'])
  })
  it('every tile builds with no finding, and says its unit size where it has one', async () => {
    for (const k of KIT.filter((t) => t.key !== t.kind || ['area', 'existing', 'keep_out', 'truss', 'portal', 'generator', 'water_point'].includes(t.key))) {
      const b = await setEngine.compile(toPlan(entity({ it: defaultItem(k.key, [0, 0]) as Record<string, unknown> })))
      expect(b.issues, k.key).toEqual([])
    }
    const place = vi.fn()
    const el = mount(createElement(Kit, { engine: setEngine, onPlace: place }))
    expect(el.querySelector('[data-kit="trackway"]')!.textContent).toBe('Trackway2.5 × 3 m each')
    expect(el.querySelector('[data-kit="fence_panel"]')!.textContent).toBe('Fence panels3.5 m each')
    expect(el.querySelector('[data-kit="crowd_barrier"]')!.textContent).toBe('Crowd barrier2.3 m each')
    expect(el.querySelector('[data-kit="stage"]')!.textContent).toBe('Stage26×15×14 m')
    act(() => (el.querySelector('[data-kit="shade_sail"]') as HTMLButtonElement).click())
    expect(place).toHaveBeenCalledWith('shade_sail')
  })
})

describe('an area, an existing building and a keep-out in the room', () => {
  it('an area and a keep-out are ground with an outline and their m²; an existing building is a structure', () => {
    expect(GROUP_OF('area')).toBe('paths'); expect(GROUP_OF('keep_out')).toBe('paths'); expect(GROUP_OF('existing')).toBe('structures')
    const a = buildItem({ id: 'car_park', kind: 'area', rank: 'a0', zone: { at: [0, 0], w: 40, d: 60 } })
    expect(a).toMatchObject({ group: 'paths', area: 2400, facts: '2,400 m²', foots: [] })
    expect(a.poly).toHaveLength(4)
    expect(a.people).toBeUndefined()
    expect(buildItem({ id: 'lodge', kind: 'existing', rank: 'a1', at: [0, 0], w: 20, d: 12, h: 8 })).toMatchObject({ group: 'structures', h: 8, facts: '20×12' })
  })
  it('the engine builds them, holds nobody in an area, and warns for what stands in the keep-out', async () => {
    const b = await setEngine.compile(toPlan(entity({
      car_park: { kind: 'area', zone: { at: [-100, 0], w: 40, d: 60 }, label: 'Car park' },
      lodge: { kind: 'existing', at: [100, 0], w: 20, d: 12, h: 8 },
      lawn: { kind: 'keep_out', zone: { at: [0, 100], w: 40, d: 30 } },
      bar: { kind: 'stall', at: [0, 100], w: 4, d: 3, h: 3 },
    })))
    expect(b.people).toBe(0)
    expect(b.items.get('car_park')).toMatchObject({ kind: 'area', area: 2400 })
    expect(b.items.get('lodge')!.foots).toHaveLength(1)
    const found = b.issues.filter((i) => i.check === 'keep_out')
    expect(found.map((i) => [i.id, i.level])).toEqual([['bar', 'warn']])
    expect(found[0]!.fix_words).toMatch(/out of the keep-out lawn/)
    expect(groupOfCheck('keep_out').id).toBe('safety'); expect(groupOfCheck('opening_blocked').id).toBe('safety')
  })
  it('the new fields have a person\'s label in the Inspector', () => {
    const label = (kind: string, name: string) => inspectorRows(kind, setEngine.schemaOf(kind)!).find((r) => r.name === name)
    expect(label('path', 'made_of')).toMatchObject({ label: 'Made of', group: 'own', control: 'segmented' })
    expect(label('tent', 'form')).toMatchObject({ label: 'Form', control: 'segmented' })
    expect(label('row', 'square')).toMatchObject({ label: 'Square to its line', control: 'switch' })
    expect(label('stall', 'group')).toMatchObject({ label: 'Group', control: 'text' })
  })
})

describe('a row added inside a tent (#580)', () => {
  const hall = { kind: 'tent', at: [0, 0], w: 75, d: 30, h: 9, yaw: 40 }
  it('is made square to its line; a row the set has, or one that says, is left as it is', async () => {
    const plan = toPlan(entity({ hall, old: { kind: 'row', from: [-5, -5], to: [5, -5], n: 3, size: [3, 3], h: 3, face: { toward: [0, 0] } } }))
    const row = { id: 'stands', kind: 'row', from: [-10, 0], to: [10, 0], n: 4, size: [3, 3], h: 3, face: { toward: [0, 5] } }
    const said = { ...row, id: 'said', from: [-10, 4], to: [10, 4], square: false }
    const outside = { ...row, id: 'outside', from: [150, 150], to: [170, 150] }
    const { accepted, refused } = await setEngine.accept(plan, { add: [row, said, outside] as never, set: { old: { n: 4 } } })
    expect(refused).toEqual([])
    expect(accepted.add!.map((a) => [a.id, a.square])).toEqual([['stands', true], ['said', false], ['outside', undefined]])
    expect(accepted.set).toEqual({ old: { n: 4 } })
  })
})

describe('the Quantities panel', () => {
  it('shows one row for one thing, what is built before the ground, and says how when it is wide', async () => {
    const ls = await lines(), wide = vi.fn()
    expect(quantityRows(ls).find((r) => r.item === 'Trackway' && r.basis === 'measured')!.amounts).toHaveLength(2)
    const el = mount(createElement(Quantities, { lines: ls, setName: 'S', selected: [], onSelect: () => {}, onWide: wide }))
    expect(el.querySelectorAll('[data-quantity="Trackway"]')).toHaveLength(1)
    const heads = [...el.querySelectorAll('.sq-sub')].map((h) => h.textContent)
    expect(heads).toEqual(['To hire or build', 'The ground as it is'])
    expect(el.querySelector('[aria-label="The ground as it is"] [data-quantity="Area: Car park"]')).toBeTruthy()
    act(() => ([...el.querySelectorAll('button')].find((b) => b.textContent === 'Wider') as HTMLButtonElement).click())
    expect(wide).toHaveBeenCalledWith(true)
  })
  const lines = async (): Promise<QuantityLine[]> => (await setEngine.compile(toPlan(entity({
    road: { kind: 'path', points: [[-182.335, 0], [182.335, 0]], width: 3, made_of: 'trackway', group: 'Access' },
    ring: { kind: 'fence', points: [[-70, -100], [70, -100]], panel: 3.5, made_of: 'fence_panel', group: 'Access' },
    car_park: { kind: 'area', zone: { at: [-150, 100], w: 60, d: 40 }, label: 'Car park' },
    sail: { kind: 'tent', form: 'sail', at: [100, 100], w: 8, d: 8, h: 4 },
  })))).quantities!
  it('the build carries the engine\'s count: 1,094 m² of trackway is 146 panels', async () => {
    const ls = await lines()
    expect(ls.find((l) => l.item === 'Trackway' && l.unit === 'm²')).toMatchObject({ quantity: 1094, basis: 'measured', group: 'Access' })
    expect(ls.find((l) => l.item === 'Trackway panel (2.5 × 3 m)')).toMatchObject({ quantity: 146, basis: 'assumed' })
    expect(ls.find((l) => l.item === 'Temporary fence panel (3.5 m)')).toMatchObject({ quantity: 40 })
    expect(quantityWords(ls.find((l) => l.item === 'Trackway' && l.unit === 'm²')!)).toBe('1,094 m²')
    expect(quantityWords(ls.find((l) => l.item === 'Trackway panel (2.5 × 3 m)')!)).toBe('146')
  })
  it('shows measured lines apart from assumptions, by group, and selects what a line counts', async () => {
    const ls = await lines(), select = vi.fn()
    const el = mount(createElement(Quantities, { lines: ls, setName: 'Show site', selected: ['sail'], onSelect: select }))
    const parts = [...el.querySelectorAll('.sq-part')]
    expect(parts.map((p) => p.getAttribute('aria-label'))).toEqual(['Measured', 'Assumptions'])
    const [measured, assumed] = parts as [Element, Element]
    expect([...measured.querySelectorAll('.sq-gname')].map((g) => g.textContent)).toEqual(['Access', 'No group'])
    expect(measured.querySelectorAll('[data-basis="assumed"]').length).toBe(0)
    expect(assumed.querySelectorAll('[data-basis="measured"]').length).toBe(0)
    const panels = assumed.querySelector('[data-quantity="Trackway panel (2.5 × 3 m)"]')!
    expect(panels.querySelector('.sq-qty')!.textContent).toBe('146')
    expect(panels.querySelector('.sq-how')!.textContent).toContain('Area ÷ 7.5 m² a unit')
    expect(measured.querySelector('[data-quantity="Area: Car park"] .sq-qty')!.textContent).toBe('2,400 m²')
    expect(measured.querySelector('[data-quantity="Shade sail"]')!.className).toContain('on')
    act(() => (measured.querySelector('[data-quantity="Trackway"]') as HTMLButtonElement).click())
    expect(select).toHaveBeenCalledWith(['road'])
  })
  it('says so while it counts and when there is nothing to count', () => {
    expect(mount(createElement(Quantities, { lines: null, setName: 'S', selected: [], onSelect: () => {} })).textContent).toBe('Counting…')
    act(() => root!.render(createElement(Quantities, { lines: [], setName: 'S', selected: [], onSelect: () => {} })))
    expect(host!.textContent).toContain('Nothing to count yet')
    expect(host!.querySelector('button')).toBeNull()
  })
  it('downloads every line as a CSV named for the set', async () => {
    const ls = await lines(), f = quantitiesFile(ls, ' Show site: v2 / final ')
    expect(f.name).toBe('Show-site-v2-final-quantities.csv')
    expect(f.text.charCodeAt(0)).toBe(0xfeff)
    const rows = f.text.slice(1).trimEnd().split('\r\n')
    expect(rows[0]).toBe('Group,Item,Kind,Quantity,Unit,Measured or assumed,How it was worked out,Plan items')
    expect(rows.length).toBe(ls.length + 1)
    expect(rows.some((r) => r.startsWith('Access,Trackway panel (2.5 × 3 m),path,146,each,Assumed,'))).toBe(true)
    expect(quantitiesFile([], '').name).toBe('set-quantities.csv')
    expect(byGroup(ls).map((g) => g.group)).toEqual(['Access', ''])
    // the button saves that file
    const made: Blob[] = [], click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const url = vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => { made.push(b as Blob); return 'blob:x' })
    const el = mount(createElement(Quantities, { lines: ls, setName: 'Show site', selected: [], onSelect: () => {} }))
    act(() => ([...el.querySelectorAll('button')].find((b) => b.textContent === 'Download CSV') as HTMLButtonElement).click())
    expect(click).toHaveBeenCalledTimes(1)
    expect(made[0]!.type).toBe('text/csv;charset=utf-8')
    click.mockRestore(); url.mockRestore()
  })
})
