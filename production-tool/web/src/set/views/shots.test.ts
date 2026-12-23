// The Shots workspace's model (features/set-views.clan test plan, unit): shots in rank order, the lens in mm on a
// 36 mm filmback and back, still sizes per aspect, the look-through moves, and the shot writes as one undo step each.

import { describe, expect, it } from 'vitest'
import { MAYA, modelStore } from '../../test/model'
import { addSetEntity, newSet, setOf, type SetEntity } from '../model'
import { studioPlan } from './plan'
import {
  aimed, AIM_Y, addShot, aspectId, aspectOf, atHeight, cameraFromPlan, changeShot, deleteShot, dolly, drawnCamera, fovOf, freeShot, heightWords,
  mmOf, moveBy, moveShot, orbit, sentCount, settled, shotFacts, shotsOf, stillSize, stride, truck, turn, type CamPose, type Vec3,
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

  it('counts the shots that have been sent, not views of shots since deleted', () => {
    expect(sentCount({ cameras: cams, views: {} })).toBe(0)
    expect(sentCount({ cameras: cams, views: { gate: { ref: 'r1', at: '2026-12-21T10:00:00Z' }, gone: { ref: 'r2', at: '2026-12-21T10:00:00Z' } } })).toBe(1)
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
    expect(c.look).toEqual([10, AIM_Y, -20])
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
  it('a walk keeps the camera’s height and its aim, the way it faces, tilted or not', () => {
    // facing east and down: forward is east over the ground, right is south
    const east: CamPose = { pos: [0, 1.7, 0], look: [10, 0, 0] }
    expect(settled(moveBy(east, stride(east, 0, 3)))).toEqual({ pos: [3, 1.7, 0], look: [13, 0, 0] })
    expect(settled(moveBy(east, stride(east, 3, 0)))).toEqual({ pos: [0, 1.7, 3], look: [10, 0, 3] })
    // straight down still walks
    expect(settled(moveBy({ pos: [0, 9, 0], look: [0, 0, 0] }, stride({ pos: [0, 9, 0], look: [0, 0, 0] }, 0, 2)))).toEqual({ pos: [0, 9, -2], look: [0, 0, -2] })
    // many small steps come to the same as one
    let c1 = east
    for (let i = 0; i < 144; i++) c1 = moveBy(c1, stride(c1, 0, 3 / 144))
    expect(settled(c1)).toEqual({ pos: [3, 1.7, 0], look: [13, 0, 0] })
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

/** The camera's pitch in degrees (0 level, negative down). */
const pitch = (c: CamPose) => (Math.atan2(c.look[1] - c.pos[1], Math.hypot(c.look[0] - c.pos[0], c.look[2] - c.pos[2])) * 180) / Math.PI
/** Whether the horizon is in the frame: the level line of sight is within half the vertical field of view. */
const seesHorizon = (c: CamPose, fov: number) => Math.abs(pitch(c)) < fov / 2

describe('where a shot aims (UAT 2026-12-21: every eye-level view was the ground colour)', () => {
  const lens35 = fovOf(35, 16 / 9)

  it('eye level: the camera stands at its height and looks out level enough to show the horizon', () => {
    // made from the plan (hundreds of metres up, looking at the ground), then set to eye level 1.7 m
    const made = cameraFromPlan([82, 116], 280)
    expect(made.pos![1]).toBeGreaterThan(100)
    const eye = atHeight({ pos: made.pos as Vec3, look: made.look as Vec3 }, 1.7)
    expect(eye.pos[1]).toBe(1.7)
    expect(eye.look[1]).toBe(AIM_Y)
    expect(eye.look[1]).toBeGreaterThanOrEqual(0)
    expect(Math.abs(pitch(eye))).toBeLessThan(2)
    expect(seesHorizon(eye, lens35)).toBe(true)
  })

  it('a stage 18 m away: the stored look point under the ground (the old height edit) is aimed again', () => {
    // the old height edit moved the look point with the camera: 1.7 - 300 m
    const was: CamPose = { pos: [68, 1.7, 104], look: [82, 1.7 - 300, 116] }
    expect(seesHorizon(was, lens35)).toBe(false)
    const a = aimed(was)
    expect(a.pos).toEqual(was.pos)
    expect(a.look).toEqual([82, AIM_Y, 116])
    expect(seesHorizon(a, lens35)).toBe(true)
    // a second eye-level shot, 81 m from what it looks at
    expect(seesHorizon(aimed({ pos: [-4, 1.7, 188], look: [40, -58.3, 120] }), lens35)).toBe(true)
  })

  it('a camera lower than AIM_Y aims at its own height; straight down it aims at the ground, never at itself', () => {
    expect(aimed({ pos: [0, 0.5, 0], look: [10, -3, 0] }).look).toEqual([10, 0.5, 0])
    expect(aimed({ pos: [0, 1, 0], look: [0, -3, 0] }).look).toEqual([0, 0, 0])
  })

  it('a drone still looks down at the point; a look point on or above the ground is drawn as it is', () => {
    const drone: CamPose = { pos: [-40, 45, 150], look: [55, 0, 75] }
    expect(aimed(drone)).toBe(drone)
    const up = atHeight({ pos: [-40, 1.7, 150], look: [55, 1.5, 75] }, 45)
    expect(up.pos[1]).toBe(45)
    expect(up.look[1]).toBe(AIM_Y)
    expect(pitch(up)).toBeLessThan(-15)
  })

  it('the aim has a height of its own: changing the camera’s height never writes over it (#561)', () => {
    // up at a stage roof, on the ground, and at the usual height: each stays as typed at every camera height
    for (const aim of [12, 0, AIM_Y]) for (const y of [0.5, 1.7, 60]) {
      expect(atHeight({ pos: [0, 4, 40], look: [0, aim, 0] }, y)).toEqual({ pos: [0, y, 40], look: [0, aim, 0] })
    }
    expect(pitch(atHeight({ pos: [0, 60, 40], look: [0, 12, 0] }, 1.7))).toBeGreaterThan(10)
    // only an aim under the ground is put right
    expect(atHeight({ pos: [0, 300, 40], look: [0, -298, 0] }, 1.7).look).toEqual([0, AIM_Y, 0])
    // a camera lowered onto the very point it looks at still has something to look at
    expect(atHeight({ pos: [5, 40, 5], look: [5, 1.5, 5] }, 1.5).look).toEqual([5, 0, 5])
  })

  it('the stills a send makes draw the camera as look-through does; rides and the top view are left alone', () => {
    const set = { ...newSet('Site'), cameras: {
      eye: { rank: 'a0', pos: [68, 1.7, 104], look: [82, -298.3, 116], fov: lens35 },
      top: { rank: 'a1', plan: true },
      ride: { rank: 'a2', attach: 'wheel.gondola[3]', pos: [0, -1, 0], look: [0, -2, 5] },
    } } as SetEntity
    const cams = studioPlan(set).cameras as Record<string, { pos?: Vec3; look?: Vec3 }>
    expect(cams.eye!.look).toEqual(aimed({ pos: [68, 1.7, 104], look: [82, -298.3, 116] }).look)
    expect(cams.ride!.look).toEqual([0, -2, 5])
    expect(drawnCamera(set.cameras!.top!)).toBe(set.cameras!.top)
  })

  it('look-through moves keep the look point on the ground, along the same line of sight', () => {
    const c: CamPose = { pos: [0, 1.7, 10], look: [0, 1.7, 0] }
    const down = turn(c, 0, -0.5)
    expect(down.look[1]).toBeGreaterThanOrEqual(0)
    expect(pitch(down)).toBeCloseTo((-0.5 * 180) / Math.PI, 0)
    // a drone brought down 44 m keeps looking where it looked, its look point on the ground
    const low = truck({ pos: [0, 45, 50], look: [0, 0, 0] }, 0, -44)
    expect(low.pos[1]).toBeCloseTo(1)
    expect(low.look[1]).toBeGreaterThanOrEqual(0)
    expect(pitch(low)).toBeCloseTo(pitch({ pos: [0, 45, 50], look: [0, 0, 0] }), 0)
    expect(aimed(low)).toBe(low)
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
