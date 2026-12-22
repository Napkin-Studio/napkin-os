import { describe, expect, it } from 'vitest'
import { KINDS, SCHEMAS } from '../../../set-engine/src/plan/schema'
import { controlOf, facingDirs, inspectorRows, readFacing, readNumber, refChoices, searchRows, writeFacing, type Field } from './fields'
import type { SetItem } from './model'

// The inspector is generated from the kind table (ui-spec §4.2): every field of every kind gets a control, and a field
// with no label row still shows (in Advanced, under its raw name).

describe('the inspector’s field-type → control table', () => {
  it('maps each schema type to the spec’s control', () => {
    const num = (o: object): Field => ({ t: 'num', ...o }) as Field
    expect(controlOf(num({ size: true, unit: 'm' }))).toBe('length')
    expect(controlOf(num({ unit: 'degrees' }))).toBe('angle')
    expect(controlOf(num({ count: true, int: true }))).toBe('count')
    expect(controlOf({ t: 'bool' })).toBe('switch')
    expect(controlOf({ t: 'enum', vals: ['a', 'b', 'c', 'd'] })).toBe('segmented')
    expect(controlOf({ t: 'enum', vals: ['a', 'b', 'c', 'd', 'e'] })).toBe('select')
    expect(controlOf({ t: 'ref' })).toBe('item')
    expect(controlOf({ t: 'color' })).toBe('colour')
    expect(controlOf({ t: 'css' })).toBe('colour')
    expect(controlOf({ t: 'pin' })).toBe('pin')
    expect(controlOf({ t: 'str', max: 200 })).toBe('text')
    expect(controlOf({ t: 'str', max: 2000 })).toBe('textarea')
    expect(controlOf(SCHEMAS.stage!.at!)).toBe('xz')
    expect(controlOf(SCHEMAS.stage!.face!)).toBe('mode')
    expect(controlOf(SCHEMAS.stage!.art!)).toBe('group')
    expect(controlOf(SCHEMAS.stall_grid!.sign!)).toBe('surface')
    expect(controlOf(SCHEMAS.path!.points!)).toBe('rows')
    expect(controlOf(SCHEMAS.stall_grid!.names!)).toBe('chips')
  })

  it('every field of every kind is in the inspector (head fields aside), none left as raw', () => {
    for (const kind of KINDS) {
      const schema = SCHEMAS[kind]!
      const rows = inspectorRows(kind, schema)
      const names = new Set(rows.map((r) => r.name))
      for (const f of Object.keys(schema)) if (f !== 'pinned' && f !== 'label') expect(names.has(f), `${kind}.${f}`).toBe(true)
      for (const r of rows) expect(r.control, `${kind}.${r.name}`).not.toBe('raw')
    }
  })

  it('groups in Figma’s order; a field with no label row is Advanced under its raw name', () => {
    const rows = inspectorRows('stage', { ...SCHEMAS.stage!, brand_new: { t: 'bool' } })
    expect(rows.find((r) => r.name === 'brand_new')).toMatchObject({ group: 'advanced', label: 'brand_new' })
    const order = rows.map((r) => r.group)
    expect(order.indexOf('place')).toBeLessThan(order.indexOf('size'))
    expect(order.lastIndexOf('size')).toBeLessThan(order.indexOf('advanced'))
    expect(rows.find((r) => r.name === 'w')!.group).toBe('size')
    expect(rows.find((r) => r.name === 'art')!.group).toBe('look')
  })

  it('a crowd’s people fields are People; elsewhere they are its own', () => {
    expect(inspectorRows('crowd_zone', SCHEMAS.crowd_zone!).find((r) => r.name === 'n')!.group).toBe('people')
    expect(inspectorRows('toilet_block', SCHEMAS.toilet_block!).find((r) => r.name === 'n')!.group).toBe('own')
  })

  it('search matches labels and field names', () => {
    const rows = inspectorRows('stall_grid', SCHEMAS.stall_grid!)
    expect(searchRows(rows, 'aisle').map((r) => r.name)).toEqual(['aisle'])
    expect(searchRows(rows, 'pitch').map((r) => r.name)).toContain('pitch')
  })

  it('reads typed numbers within the field’s range', () => {
    const count: Field = { t: 'num', int: true, count: true, lo: 1, hi: 10 }
    expect(readNumber('3.6', count)).toBe(4)
    expect(readNumber('40', count)).toBe(10)
    expect(readNumber('12,5 m', { t: 'num', unit: 'm' })).toBe(12.5)
    expect(readNumber('-2', { t: 'num', size: true, unit: 'm' })).toBeNull()
    expect(readNumber('', count)).toBeNull()
  })
})

describe('what a field may name (#529)', () => {
  const items = {
    main: { kind: 'stage', at: [0, 0] }, deck: { kind: 'deck', at: [40, 0] }, screen: { kind: 'led_wall', attach: 'main' }, sign: { kind: 'sign', on: 'screen' },
    food: { kind: 'stall_grid', at: [80, 0] }, walk: { kind: 'path' }, fence: { kind: 'fence' }, people: { kind: 'crowd_zone' }, bar: { kind: 'stall', at: [9, 9] },
  } as unknown as Record<string, SetItem>

  it('hosts are structures: never a path, a fence, a crowd, a grid, or the item itself', () => {
    for (const f of ['on', 'attach', 'hang', 'inside', 'east_of']) expect(refChoices(items, ['bar'], 'stall', f), f).toEqual(['main', 'deck', 'screen', 'sign'])
  })
  it('never offers a host that is itself placed from the item', () => {
    expect(refChoices(items, ['main'], 'stage', 'on')).toEqual(['deck', 'bar'])
    expect(refChoices(items, ['main'], 'stage', 'inside')).toEqual(['deck', 'screen', 'sign', 'bar'])
  })
  it('paths for along, fences for a banner row, things with a counter for a queue, things with one place to face', () => {
    expect(refChoices(items, ['p'], 'pole_row', 'along')).toEqual(['walk'])
    expect(refChoices(items, ['p'], 'banner_row', 'along')).toEqual(['fence'])
    expect(refChoices(items, ['p'], 'queue', 'for')).toEqual(['food', 'bar'])
    expect(refChoices(items, ['people'], 'crowd_zone', 'face')).toEqual(['main', 'deck', 'screen', 'sign', 'food', 'bar'])
  })
})

describe('which way it faces (#529)', () => {
  const stage = facingDirs('face', SCHEMAS.stage!.face!)!, crowd = facingDirs('face', SCHEMAS.crowd_zone!.face!)!
  it('reads every form a plan writes and writes it back the same', () => {
    expect(stage).toContain('south')
    expect(crowd).toEqual([])
    for (const v of ['south', 'path', { toward: [15, 1] }, { toward: 'main' }, { path: 'walk' }]) expect(writeFacing(readFacing(v, stage)!, stage)).toEqual(v)
    for (const v of [[15, 1], 'main']) expect(writeFacing(readFacing(v, crowd)!, crowd)).toEqual(v)
    expect(readFacing({ toward: [15, 1] }, stage)).toEqual({ to: 'spot', at: [15, 1] })
    expect(readFacing(undefined, stage)).toBeNull()
  })
})
