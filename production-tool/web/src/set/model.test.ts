import { describe, expect, it } from 'vitest'
import { emptyDocument, SnapshotDocumentStore } from '../doc/store'
import { MAYA } from '../test/model'
import {
  addItem, deleteItems, duplicateItems, freeItemId, isPinned, itemsInOrder, moveItems, newSet, peopleWords, pinOf, pinPartOf, pinParts, placeItems,
  namedInView, renameItem, setFields, setPinned, setsOf, siteWords, turnItem, withPin, writeAccepted, type SetEntity,
} from './model'

function storeWith(set: SetEntity) {
  const d = emptyDocument(MAYA, 'Fest')
  ;(d as unknown as { sets: Record<string, SetEntity> }).sets = { [set.id]: set }
  return new SnapshotDocumentStore(d, null, 0)
}

function festival(): SetEntity {
  const s = newSet('Main field')
  s.site = { w: 300, d: 220, use: 'outdoor' }
  s.items = {
    main: { rank: 'a0', kind: 'stage', at: [0, -90], w: 26, d: 15, h: 14, pinned: true },
    bar: { rank: 'a1', kind: 'tent', at: [55, 82], w: 18, d: 10, h: 6 },
    main_path: { rank: 'a2', kind: 'path', points: [[0, 110], [0, -12]], width: 12 },
  }
  return s
}

const on = { autoPin: true }
const off = { autoPin: false }

describe('pins (validate.js pinOf; owner O7)', () => {
  it('reads true, false and a list as the room’s three parts', () => {
    expect([...pinParts(true)]).toEqual(['at', 'yaw', 'size'])
    expect(pinParts(false).size).toBe(0)
    expect([...pinParts(['pos', 'rot_deg'])].sort()).toEqual(['at', 'yaw'])
  })
  it('all three parts is true, none is false', () => {
    expect(pinOf(['size', 'at', 'yaw'])).toBe(true)
    expect(pinOf([])).toBe(false)
    expect(pinOf(['size', 'at'])).toEqual(['at', 'size'])
  })
  it('a person’s change adds its part to the pin', () => {
    expect(withPin(undefined, 'at')).toEqual(['at'])
    expect(withPin(['at', 'yaw'], 'size')).toBe(true)
    expect(withPin(true, 'at')).toBe(true)
  })
  it('placement and size fields pin; look fields never do', () => {
    expect(pinPartOf('at')).toBe('at')
    expect(pinPartOf('aisle')).toBe('size')
    expect(pinPartOf('face')).toBe('yaw')
    for (const f of ['art', 'sign', 'color', 'label', 'note', 'mood']) expect(pinPartOf(f)).toBeNull()
  })
})

describe('writes: one person’s action is one write', () => {
  it('a move writes at and pins it, in one write', async () => {
    const s = festival()
    const store = storeWith(s)
    let writes = 0
    store.subscribe(() => writes++)
    await moveItems(store, s.id, { bar: [60.004, 70] }, on)
    const bar = setsOf(store.get())[s.id]!.items.bar!
    expect(bar.at).toEqual([60, 70])
    expect(bar.pinned).toEqual(['at'])
    expect(writes).toBe(1)
  })
  it('auto-pin off leaves the pin alone', async () => {
    const s = festival()
    const store = storeWith(s)
    await moveItems(store, s.id, { bar: [1, 2] }, off)
    expect(isPinned(setsOf(store.get())[s.id]!.items.bar)).toBe(false)
  })
  it('a path moves by its points, pinned at', async () => {
    const s = festival()
    const store = storeWith(s)
    await placeItems(store, s.id, { main_path: { points: [[1, 110], [1, -12]] } }, on)
    expect(setsOf(store.get())[s.id]!.items.main_path!.points).toEqual([[1, 110], [1, -12]])
    expect(setsOf(store.get())[s.id]!.items.main_path!.pinned).toEqual(['at'])
  })
  it('a turn keeps the angle within 0..360 and pins yaw', async () => {
    const s = festival()
    const store = storeWith(s)
    await turnItem(store, s.id, 'bar', -15, on)
    expect(setsOf(store.get())[s.id]!.items.bar).toMatchObject({ yaw: 345, pinned: ['yaw'] })
  })
  it('a size field pins size; a look field pins nothing', async () => {
    const s = festival()
    const store = storeWith(s)
    await setFields(store, s.id, ['bar'], { w: 20 }, on)
    expect(setsOf(store.get())[s.id]!.items.bar!.pinned).toEqual(['size'])
    await setFields(store, s.id, ['bar'], { color: 0xff0000 }, on)
    expect(setsOf(store.get())[s.id]!.items.bar!.pinned).toEqual(['size'])
  })
  it('several items change in one write; undefined takes a field out', async () => {
    const s = festival()
    const store = storeWith(s)
    await setFields(store, s.id, ['main', 'bar'], { h: 9, w: undefined }, off)
    const items = setsOf(store.get())[s.id]!.items
    expect(items.main!.h).toBe(9)
    expect(items.bar!.w).toBeUndefined()
  })
  it('pin and unpin', async () => {
    const s = festival()
    const store = storeWith(s)
    await setPinned(store, s.id, ['main'], false)
    expect(setsOf(store.get())[s.id]!.items.main!.pinned).toBeUndefined()
    await setPinned(store, s.id, ['main'], ['at'])
    expect(setsOf(store.get())[s.id]!.items.main!.pinned).toEqual(['at'])
  })
  it('rename writes the label, never the id', async () => {
    const s = festival()
    const store = storeWith(s)
    await renameItem(store, s.id, 'bar', '  The bar ')
    expect(setsOf(store.get())[s.id]!.items.bar!.label).toBe('The bar')
    expect(Object.keys(setsOf(store.get())[s.id]!.items)).toContain('bar')
  })
  it('adds at the end of the order with an id that fits the patch path', async () => {
    const s = festival()
    const store = storeWith(s)
    const id = await addItem(store, s.id, { kind: 'stall', at: [0, 0] })
    expect(id).toMatch(/^[A-Za-z0-9_]{1,64}$/)
    expect(itemsInOrder(setsOf(store.get())[s.id]!).at(-1)!.id).toBe(id)
    expect(freeItemId({ items: { stall_1: { rank: 'a', kind: 'stall' } } }, 'stall')).toBe('stall_2')
  })
  it('duplicates beside, unpinned; deletes', async () => {
    const s = festival()
    const store = storeWith(s)
    const [copy] = await duplicateItems(store, s.id, ['main'])
    const items = setsOf(store.get())[s.id]!.items
    expect(items[copy!]).toMatchObject({ kind: 'stage', at: [4, -90] })
    expect(items[copy!]!.pinned).toBeUndefined()
    await deleteItems(store, s.id, [copy!])
    expect(setsOf(store.get())[s.id]!.items[copy!]).toBeUndefined()
  })
  it('a delete clears faces, inside, fence gaps and one of several fences; not what an item is placed from (#530)', async () => {
    const s = festival()
    Object.assign(s.items, {
      south: { rank: 'b0', kind: 'arch', at: [0, 100], span: 10 },
      sign: { rank: 'b1', kind: 'sign', at: [5, 5], face: { toward: 'south' } },
      stall: { rank: 'b2', kind: 'stall', at: [9, 9], face: 'south', inside: 'south' },
      f1: { rank: 'b3', kind: 'fence', points: [[-9, 100], [9, 100]], gaps: [{ item: 'south' }, { at: [3, 100], width: 2 }] },
      f2: { rank: 'b4', kind: 'fence', points: [[-9, 100], [9, 100]], gaps: [{ item: 'south' }] },
      wraps: { rank: 'b5', kind: 'banner_row', along: ['f1', 'f2'] },
      top: { rank: 'b6', kind: 'prop', on: 'south' },
    } as unknown as SetEntity['items'])
    const store = storeWith(s)
    await deleteItems(store, s.id, ['south', 'f2'])
    const items = setsOf(store.get())[s.id]!.items
    expect(items.sign).not.toHaveProperty('face')
    expect(items.stall!.face).toBe('south')   // the side, not the item of that name
    expect(items.stall).not.toHaveProperty('inside')
    expect(items.f1!.gaps).toEqual([{ at: [3, 100], width: 2 }])
    expect(items.wraps!.along).toEqual(['f1'])
    expect(items.top!.on).toBe('south')
  })
  it('an accepted removal clears a crowd’s face too, and a changed face is kept (#530)', async () => {
    const s = festival()
    const crowd = { kind: 'crowd_zone', zone: { at: [0, 0], w: 9, d: 9 }, face: 'bar' }
    Object.assign(s.items, { c1: { ...crowd, rank: 'b0' }, c2: { ...crowd, rank: 'b1' } })
    const store = storeWith(s)
    await writeAccepted(store, s.id, { remove: ['bar'], set: { c2: { face: 'main' } } }, 'take the bar out')
    const items = setsOf(store.get())[s.id]!.items
    expect(items.c1).not.toHaveProperty('face')
    expect(items.c2!.face).toBe('main')
  })
  it('an accepted fix writes its fields, never pinned, rank or kind', async () => {
    const s = festival()
    const store = storeWith(s)
    expect(await writeAccepted(store, s.id, { set: { bar: { at: [50, 80], pinned: true, kind: 'stage' } } }, 'fix')).toBe(true)
    expect(setsOf(store.get())[s.id]!.items.bar).toMatchObject({ at: [50, 80], kind: 'tent' })
    expect(setsOf(store.get())[s.id]!.items.bar!.pinned).toBeUndefined()
  })
})

describe('words', () => {
  it('metres only (owner O9), people short', () => {
    expect(siteWords({ w: 300, d: 220 })).toBe('300 × 220 m')
    expect(peopleWords(10877)).toBe('10.9k people')
    expect(peopleWords(950)).toBe('950 people')
  })
})

describe('names in the view (UAT 2026-12-21: a renamed prop had no label in 3D)', () => {
  it('a prop, deck or can somebody named shows its name; an unnamed one, trees and tables do not', () => {
    expect(namedInView('dressing', { kind: 'prop', label: 'AC plant' })).toBe(true)
    expect(namedInView('dressing', { kind: 'prop' })).toBe(false)
    expect(namedInView('dressing', { kind: 'tree_scatter', label: 'Oaks' })).toBe(false)
    expect(namedInView('structures', { kind: 'stage' })).toBe(true)
    expect(namedInView('paths', { kind: 'path', label: 'Main path' })).toBe(false)
  })
})
