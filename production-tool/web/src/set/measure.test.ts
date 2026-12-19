import { describe, expect, it } from 'vitest'
import type { BuiltItem } from './engine'
import { dragOffset, gapWords, laneOf, moveWords, nearestGaps, snapAngle } from './measure'

const box = (id: string, cx: number, cz: number, w: number, d: number): BuiltItem =>
  ({ id, kind: 'tent', group: 'structures', foots: [{ cx, cz, hw: w / 2, hd: d / 2, yaw: 0 }], h: 3, facts: '' })

describe('snapping and measuring a drag (ui-spec §2.3-2.4)', () => {
  it('snaps to 0.5 m unless held off, and locks the larger axis', () => {
    expect(dragOffset(1.26, -0.7, { snap: true, lock: false })).toEqual([1.5, -0.5])
    expect(dragOffset(1.26, -0.7, { snap: false, lock: false })).toEqual([1.26, -0.7])
    expect(dragOffset(3.1, 0.4, { snap: true, lock: true })).toEqual([3, 0])
  })
  it('turns in 15° steps, 5° with Shift', () => {
    expect(snapAngle(22, false)).toBe(15)
    expect(snapAngle(22, true)).toBe(20)
    expect(snapAngle(-10, false)).toBe(345)
  })
  it('the lane rule: 4 m outdoors, 1.2 m on a stand', () => {
    expect(laneOf({ use: 'outdoor' })).toBe(4)
    expect(laneOf({ use: 'stand' })).toBe(1.2)
  })
  it('finds the two nearest neighbours edge to edge, and marks a gap under the lane', () => {
    const me = box('me', 0, 0, 10, 10).foots
    const gaps = nearestGaps(me, [box('a', 8.4, 0, 3, 3), box('b', 0, 20, 4, 4), box('c', 100, 0, 2, 2)], 4)
    expect(gaps.map((g) => g.to)).toEqual(['a', 'b'])
    expect(gaps[0]!.m).toBeCloseTo(1.9)
    expect(gaps[0]!.short).toBe(true)
    expect(gapWords(gaps[0]!, 4)).toBe('1.9 m · lane needs 4 m')
    expect(gapWords(gaps[1]!, 4)).toBe('13 m')
  })
  it('says a move in compass words (north is up)', () => {
    expect(moveWords(0, -20)).toBe('Move 20 m north')
    expect(moveWords(3, 1.5)).toBe('Move 1.5 m south, 3 m east')
  })
})
