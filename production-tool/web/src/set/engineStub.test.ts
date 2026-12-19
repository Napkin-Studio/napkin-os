import { describe, expect, it } from 'vitest'
import festival from '../../../contracts/examples/set-plan.festival-v2.json'
import { stubEngine } from './engineStub'
import { toPlan, type SetEntity } from './model'

const entity = (): SetEntity => ({ id: 'set_01', v: 1, field_v: {}, name: festival.name, engine: { plan_form: 1, kit: 1 }, site: festival.site as SetEntity['site'], items: structuredClone(festival.items) as unknown as SetEntity['items'] })

// The stand-in engine (until set-engine lands): enough of the build for the room and its tests.
describe('the stub engine', () => {
  it('builds festival v2: every item, its group and facts', async () => {
    const plan = toPlan(entity())
    const b = await stubEngine.compile(plan)
    expect(b.items.size).toBe(plan.items.length)
    expect(b.items.get('main')).toMatchObject({ group: 'structures', facts: '26×15' })
    expect(b.items.get('main_path')!.group).toBe('paths')
    expect(b.people).toBeGreaterThan(0)
  })
  it('an overlap names a mover and a fix patch that moves only the unpinned one', async () => {
    const e = entity()
    e.items.tent2 = { rank: 'z9', kind: 'tent', at: [0, -88], w: 6, d: 6 }
    const plan = toPlan(e)
    const b = await stubEngine.compile(plan)
    const o = b.issues.find((i) => i.check === 'overlap' && i.ids?.includes('tent2') && i.ids.includes('main'))!
    expect(o).toBeTruthy()
    expect(Object.keys(o.fix_patch!.set!)).toEqual(['tent2'])
    const { accepted, refused } = await stubEngine.accept(plan, o.fix_patch!)
    expect(refused).toEqual([])
    expect(accepted.set!.tent2!.at).toBeTruthy()
  })
  it('refuses changes to a pinned item’s place and to pinned itself', async () => {
    const plan = toPlan(entity())
    const { accepted, refused } = await stubEngine.accept(plan, { set: { main: { at: [1, 1], art: {} , pinned: false } } })
    expect(accepted.set!.main).toEqual({ art: {} })
    expect(refused.length).toBe(2)
  })
  it('a grid aisle under 4 m is a fire lane check with a fix', async () => {
    const e = entity()
    e.items.g = { rank: 'z9', kind: 'stall_grid', at: [100, -60], stall: [3, 3], cols: 4, rows: 2, pitch: 4, aisle: 2 }
    const b = await stubEngine.compile(toPlan(e))
    const f = b.issues.find((i) => i.check === 'fire_lane' && i.id === 'g')!
    expect(f.fix_patch).toEqual({ set: { g: { aisle: 4 } } })
  })
  it('has a schema for every kind it offers in the Kit', () => {
    for (const k of stubEngine.kinds()) expect(stubEngine.schemaOf(k.kind), k.kind).toBeTruthy()
  })
})
