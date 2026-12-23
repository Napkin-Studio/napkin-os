import { describe, expect, it } from 'vitest'
import festival from '../../../contracts/examples/set-plan.festival-v2.json'
import { setEngine } from './engineSet'
import { toPlan, type SetEntity } from './model'

const entity = (): SetEntity => ({ id: 'set_01', v: 1, field_v: {}, name: festival.name, engine: { plan_form: 1, kit: 1 }, site: festival.site as SetEntity['site'], items: structuredClone(festival.items) as unknown as SetEntity['items'] })

// The room's API over production-tool/set-engine: what the panels and the plan view read, and the pin-checked accept.
describe('the Set engine behind the room', () => {
  it('builds festival v2: every item, its group, footprints and facts', async () => {
    const plan = toPlan(entity())
    const b = await setEngine.compile(plan)
    expect(b.items.size).toBe(plan.items.length)
    expect(b.items.get('main')).toMatchObject({ group: 'structures', facts: '26×15' })
    expect(b.items.get('main')!.foots).toHaveLength(1)
    expect(b.items.get('food')).toMatchObject({ group: 'rows', facts: '24 stalls' })
    expect(b.items.get('food')!.foots).toHaveLength(24)
    expect(b.items.get('main_path')!.group).toBe('paths')
    expect(b.items.get('main_path')!.line!.length).toBeGreaterThan(2)
    expect(b.items.get('crowd_main')).toMatchObject({ people: 7000, facts: '7,000' })
    expect(b.items.get('crowd_main')!.density).toBeGreaterThan(0)
    expect(b.people).toBeGreaterThan(9000)
  })

  it('gives the engine’s issues, a fire lane with a fix patch and the Fix button’s words', async () => {
    const b = await setEngine.compile(toPlan(entity()))
    const lane = b.issues.find((i) => i.check === 'fire_lane' && i.id === 'food' && i.fix_patch)!
    expect(lane.level).toBe('warn')
    expect(Object.keys(lane.fix_patch!.set!)).toEqual(['food'])
    expect(lane.fix_words).toMatch(/lane/)
  })

  it('a fix patch passes the pin check and widens the grid', async () => {
    const plan = toPlan(entity())
    const lane = (await setEngine.compile(plan)).issues.find((i) => i.check === 'fire_lane' && i.id === 'food' && i.fix_patch)!
    const { accepted, refused } = await setEngine.accept(plan, lane.fix_patch!)
    expect(refused).toEqual([])
    expect(accepted.set!.food).toEqual(lane.fix_patch!.set!.food)
  })

  it('refuses a change to a pinned item’s place and to pinned itself, and keeps the rest', async () => {
    const plan = toPlan(entity())
    const { accepted, refused } = await setEngine.accept(plan, { set: { main: { at: [1, 1], h: 15, pinned: false }, bar: { at: [55, 84] } } })
    expect(accepted.set?.main).toBeUndefined()
    expect(accepted.set!.bar).toEqual({ at: [55, 84] })
    expect(refused.map((r) => r.id)).toEqual(expect.arrayContaining(['main']))
  })

  it('keeps a change that takes a field out (null), as the Set agent sends it (UAT 2026-12-21 R35)', async () => {
    const plan = toPlan(entity())
    const { accepted, refused } = await setEngine.accept(plan, { set: { crowd_main: { face: null, mood: 'chatting' } } })
    expect(refused).toEqual([])
    expect(accepted.set!.crowd_main).toEqual({ face: null, mood: 'chatting' })
  })

  it('an overlap names the new item', async () => {
    const e = entity()
    e.items.tent2 = { rank: 'z9', kind: 'tent', at: [55, 82], w: 6, d: 6, h: 4 }
    const b = await setEngine.compile(toPlan(e))
    expect(b.issues.some((i) => i.check === 'overlap' && [i.id, ...(i.ids ?? [])].includes('tent2'))).toBe(true)
  })

  it('has a schema for every kind it offers in the Kit', () => {
    for (const k of setEngine.kinds()) expect(setEngine.schemaOf(k.kind), k.kind).toBeTruthy()
  })
})
