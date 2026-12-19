// The Shots workspace's model (features/set-views.clan test plan, unit): shots in rank order, the lens in mm on a
// 36 mm filmback and back, still sizes per aspect, the look-through moves, and the shot writes as one undo step each.

import { describe, expect, it } from 'vitest'
import { MAYA, modelStore } from '../../test/model'
import { addSetEntity, newSet, setOf, type SetEntity } from '../model'
import {
  addShot, aspectId, aspectOf, cameraFromPlan, changeShot, deleteShot, dolly, fovOf, freeShot, heightWords, mmOf, moveShot, orbit, shotFacts,
  shotsOf, stillSize, truck, turn,
} from './shots'

const cams: SetEntity['cameras'] = {
  gate: { rank: 'a1', name: 'gate', pos: [0, 1.7, 135], look: [0, 5, 60], fov: 48 },
  aerial: { rank: 'a0', name: 'aerial', pos: [-210, 150, 230], look: [0, 0, -5], fov: 34, aspect: '9:16' },
  plan: { rank: 'a7', plan: true },
}

describe('shots', () => {
  it('one shot per camera, in rank order, with its aspect and facts', () => {
    const s = shotsOf({ cameras: cams, views: {} })
    expect(s.map((x) => x.id)).toEqual(['aerial', 'gate', 'plan'])
    expect(s.map((x) => x.kind)).toEqual(['eye', 'eye', 'plan'])
    expect(s[0]!.aspect).toBeCloseTo(9 / 16)
    expect(s[1]!.aspect).toBeCloseTo(16 / 9)
    expect(shotFacts(s[1]!)).toBe('23 mm · 16:9 · eye level 1.7 m')
    expect(shotFacts(s[2]!)).toBe('Top view · 1:1')
  })

  it('reads an aspect however it is written', () => {
    expect(aspectOf({ aspect: '4:5' })).toBeCloseTo(0.8)
    expect(aspectOf({ aspect: 1 })).toBe(1)
    expect(aspectOf({ aspect: '9 x 16' })).toBeCloseTo(9 / 16)
    expect(aspectOf({})).toBeCloseTo(16 / 9)
    expect(aspectOf({ aspect: 'wide' })).toBeCloseTo(16 / 9)
    expect(aspectOf({ plan: true, aspect: '16:9' })).toBe(1)
    expect(aspectId(1.78)).toBe('16:9')
    expect(aspectId(0.8)).toBe('4:5')
  })

  it('stills: the long side 1600 px at every aspect (set-views decision)', () => {
    expect(stillSize(16 / 9)).toEqual({ w: 1600, h: 900 })
    expect(stillSize(9 / 16)).toEqual({ w: 900, h: 1600 })
    expect(stillSize(4 / 5)).toEqual({ w: 1280, h: 1600 })
    expect(stillSize(1)).toEqual({ w: 1600, h: 1600 })
    expect(stillSize(2.39)).toEqual({ w: 1600, h: 670 })
  })

  it('the lens: mm on a 36 mm filmback and the plan’s vertical fov, there and back', () => {
    for (const mm of [14, 24, 35, 50, 85]) for (const a of [16 / 9, 9 / 16, 1]) expect(mmOf(fovOf(mm, a), a)).toBeCloseTo(mm, 1)
    // 50 mm on full frame at 3:2 is about 27° vertical
    expect(fovOf(50, 1.5)).toBeCloseTo(27, 0)
  })

  it('heights in words and metres', () => {
    expect(heightWords(1.7)).toBe('eye level 1.7 m')
    expect(heightWords(4)).toBe('raised 4 m')
    expect(heightWords(12)).toBe('crane 12 m')
    expect(heightWords(60)).toBe('drone 60 m')
  })

  it('a camera from the plan view looks at its centre from the south, framing its width', () => {
    const c = cameraFromPlan([10, -20], 40)
    expect(c.look).toEqual([10, 0, -20])
    expect(c.pos![0]).toBe(10)
    expect(c.pos![2]).toBeGreaterThan(-20)
    expect(c.pos![1]).toBeGreaterThan(10)
    expect(c.aspect).toBe('16:9')
    expect(mmOf(c.fov as number, 16 / 9)).toBeCloseTo(35, 1)
  })
})

describe('look-through moves', () => {
  const c = { pos: [0, 1.7, 10] as [number, number, number], look: [0, 1.7, 0] as [number, number, number] }
  it('turn keeps the camera where it stands', () => {
    const t = turn(c, Math.PI / 2, 0)
    expect(t.pos).toEqual(c.pos)
    expect(t.look[0]).toBeCloseTo(10, 1)
    expect(t.look[2]).toBeCloseTo(10, 1)
  })
  it('orbit keeps what it looks at and the distance; never under the ground', () => {
    const o = orbit(c, Math.PI, 0)
    expect(o.look).toEqual(c.look)
    expect(o.pos[2]).toBeCloseTo(-10, 1)
    expect(orbit(c, 0, -3).pos[1]).toBeGreaterThanOrEqual(0.3)
  })
  it('truck and dolly move both ends together', () => {
    const t = truck(c, 2, 1)
    expect(t.pos[1]).toBeCloseTo(2.7)
    expect(Math.abs(t.pos[0])).toBeCloseTo(2)
    expect(t.look[0] - t.pos[0]).toBeCloseTo(0)
    const d = dolly(c, 3)
    expect(d.pos[2]).toBeCloseTo(7)
    expect(d.look[2]).toBeCloseTo(-3)
  })
})

describe('shot writes on the store', { timeout: 30_000 }, () => {
  async function withSet() {
    const s = modelStore()
    await s.create(MAYA, 'Festival')
    const set: SetEntity = { ...newSet('Festival'), cameras: structuredClone(cams) }
    await addSetEntity(s, set)
    await s.flush()
    return { s, id: set.id }
  }

  it('+ Shot from this view is one undo step, named Shot n, last in the order', async () => {
    const { s, id } = await withSet()
    expect(freeShot(setOf(s.get(), id)!)).toEqual({ id: 'shot_1', name: 'Shot 1' })
    const cam = await addShot(s, id, cameraFromPlan([0, 0], 30))
    await s.flush()
    expect(cam).toBe('shot_1')
    const set = setOf(s.get(), id)!
    expect(shotsOf(set).at(-1)!.id).toBe('shot_1')
    expect(set.cameras!.shot_1!.name).toBe('Shot 1')
    expect(s.undoer.serialize().undo).toHaveLength(1)
    await s.undo()
    expect(setOf(s.get(), id)!.cameras!.shot_1).toBeUndefined()
  })

  it('change, reorder and delete, each one step; delete takes its views entry', async () => {
    const { s, id } = await withSet()
    await changeShot(s, id, 'gate', { fov: fovOf(35, 16 / 9), aspect: '4:5' }, 'lens')
    expect(setOf(s.get(), id)!.cameras!.gate!.aspect).toBe('4:5')
    await moveShot(s, id, 'gate', -1)
    expect(shotsOf(setOf(s.get(), id)!).map((x) => x.id)).toEqual(['gate', 'aerial', 'plan'])
    await moveShot(s, id, 'gate', 1)
    expect(shotsOf(setOf(s.get(), id)!).map((x) => x.id)).toEqual(['aerial', 'gate', 'plan'])
    expect(await moveShot(s, id, 'plan', 1)).toBe(false)
    await deleteShot(s, id, 'aerial')
    await s.flush()
    expect(setOf(s.get(), id)!.cameras!.aerial).toBeUndefined()
    expect(s.undoer.serialize().undo).toHaveLength(4)
  })
})
