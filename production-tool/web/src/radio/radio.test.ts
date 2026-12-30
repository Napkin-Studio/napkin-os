// What the Radio card and room say about an ad (features/audio-studio.clan): how it fits its booked length.
import { describe, expect, it } from 'vitest'
import { fitWords } from './radio'

const plan = (p: object) => ({ items: [], length_s: 20, ends_s: 20, over_s: 0, speed: 1, fitted: 'as_is' as const, ...p })

describe('fitWords', () => {
  it('says how far under, how it was made to fit, and how far over', () => {
    expect(fitWords(plan({ ends_s: 5.6 }))).toEqual({ length: '5.6 of 20.0 seconds', how: 'It fits, with 14.4 seconds to spare.', over: false })
    expect(fitWords(plan({ ends_s: 19.8 })).how).toBe('It fits.')
    expect(fitWords(plan({ fitted: 'gaps' })).how).toBe('It fits, with shorter gaps between the sounds.')
    expect(fitWords(plan({ fitted: 'pauses' })).how).toBe('It fits, with shorter gaps and pauses.')
    expect(fitWords(plan({ fitted: 'speed', speed: 1.04 })).how).toBe('It fits, with the lines played 4% faster.')
    expect(fitWords(plan({ fitted: 'over', ends_s: 22.1, over_s: 2.1 }))).toMatchObject({ how: '2.1 seconds too long. Cut some words.', over: true })
  })
  it('says about while a sound is a guess', () => {
    expect(fitWords(plan({ items: [{ cue_id: 'c', kind: 'line', at_s: 0, length_s: 3, under: false, estimated: true }] })).length).toBe('About 20.0 of 20.0 seconds')
  })
})
