// features/make-together-continuous.clan: how alike two frames look, for the Make room's far-apart warning.
import { describe, expect, it } from 'vitest'
import { bridgesFor, FAR_BELOW, likeness } from './frameLikeness'

const ramp = (n: number, f: (i: number) => number) => Float32Array.from({ length: n }, (_, i) => f(i))

describe('likeness', () => {
  it('is 1 for the same picture and for one only brighter, about -1 for its negative', () => {
    const a = ramp(576, (i) => (i * 7) % 255)
    expect(likeness(a, a)).toBeCloseTo(1, 5)
    expect(likeness(a, a.map((x) => x * 0.5 + 40))).toBeCloseTo(1, 5)
    expect(likeness(a, a.map((x) => 255 - x))).toBeCloseTo(-1, 5)
  })

  it('calls two unrelated pictures far apart, and a small shift of one picture close', () => {
    const a = ramp(576, (i) => 128 + 100 * Math.sin(i / 9))
    const shifted = ramp(576, (i) => 128 + 100 * Math.sin((i + 2) / 9))
    const other = ramp(576, (i) => ((i * 2654435761) >>> 0) % 255) // noise
    expect(likeness(a, shifted)).toBeGreaterThan(0.9)
    expect(Math.abs(likeness(a, other))).toBeLessThan(FAR_BELOW)
  })

  it('reads flat pictures by their level', () => {
    const grey = ramp(576, () => 128)
    expect(likeness(grey, grey)).toBe(1)
    expect(likeness(grey, ramp(576, (i) => i % 255))).toBe(0)
  })
})

describe('bridgesFor', () => {
  it('makes a join through frames partway when its frames look far apart (live check 2026-12-23)', () => {
    expect(bridgesFor(0.96)).toBe(0) // a wide and its medium: one part
    expect(bridgesFor(0.38)).toBe(1) // a medium and its close-up: through a frame partway
    expect(bridgesFor(0.05)).toBe(2) // kept joined though far apart
    expect(bridgesFor(undefined)).toBe(0) // unread: as before
  })
})
