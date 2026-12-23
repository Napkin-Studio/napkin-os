import { describe, expect, it } from 'vitest'
import duck from '../../../contracts/examples/audio-duck.json'
import { baseGainDb, duckPoints, findSpeech, frameLevels, levelAt, loudness, LOUDNESS_RATE } from './rules'

const tone = (seconds: number, peak: number, hz = 997, rate = LOUDNESS_RATE) => Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => peak * Math.sin((2 * Math.PI * hz * i) / rate))

describe('the duck the preview plays is the one the render makes', () => {
  it.each(duck.cases)('$name', (c) => {
    expect(duckPoints(c.windows, c.depthDb)).toEqual(c.points)
  })
  it('is flat before its first point and after its last, and straight between', () => {
    const p = [{ atS: 1, db: 0 }, { atS: 2, db: -12 }]
    expect([levelAt([], 3), levelAt(p, 0), levelAt(p, 1.5), levelAt(p, 9)]).toEqual([0, 0, -6, -12])
  })
})

describe('how loud a sound is', () => {
  it('measures the standard reference: a full-scale 997 Hz tone in one channel is -3.01 LUFS', () => {
    const { i, m } = loudness([tone(2, 1)])
    expect(i).toBeCloseTo(-3.01, 1)
    expect(m).toBeCloseTo(-3.01, 1)
  })
  it('leaves the quiet parts out of the whole, and says -70 for silence', () => {
    const half = new Float32Array(LOUDNESS_RATE * 4)
    half.set(tone(2, 0.5))
    expect(loudness([half]).i).toBeCloseTo(loudness([tone(2, 0.5)]).i, 0)
    expect(loudness([new Float32Array(LOUDNESS_RATE)])).toEqual({ i: -70, m: -70 })
  })
  it('brings a sound to its bus, a short effect by its loudest moment and never past the ceiling; silence stays silent', () => {
    expect(baseGainDb('voice', { i: -24, m: -20 }, -6, 3)).toBe(6)
    expect(baseGainDb('effects', { i: -40, m: -26 }, -20, 1)).toBe(6)
    expect(baseGainDb('effects', { i: -40, m: -26 }, -3, 1)).toBe(1.5)
    expect(baseGainDb('music', { i: -70, m: -70 }, -90, 10)).toBe(0)
  })
})

describe('where someone speaks', () => {
  it('finds the words and leaves the quiet ends off', () => {
    const rate = 16000
    const x = new Float32Array(rate * 3)
    x.set(tone(0.6, 0.3, 200, rate), rate * 0.5)
    x.set(tone(0.6, 0.3, 200, rate), rate * 1.8)
    const { words, keep } = findSpeech(frameLevels(x, rate))
    expect(words).toHaveLength(2)
    // The words, with the table's 0.02 s before and 0.05 s after.
    for (const [i, [from, to]] of [[0.48, 1.15], [1.78, 2.45]].entries()) {
      expect(words[i].fromS).toBeCloseTo(from, 1)
      expect(words[i].toS).toBeCloseTo(to, 1)
    }
    expect(keep!.fromS).toBeCloseTo(0.45, 1)
    expect(keep!.toS).toBeCloseTo(2.55, 1)
    expect(findSpeech(frameLevels(new Float32Array(rate), rate))).toEqual({ words: [], keep: null })
  })
})
