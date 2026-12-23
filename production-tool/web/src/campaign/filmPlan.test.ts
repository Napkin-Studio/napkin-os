import { describe, expect, it } from 'vitest'
import { planBy } from './filmJobs'

// UAT round 4, R4-F4: the cut plan failed (Dex timed out) and the sheet still said "Director agent: how I would cut it".
describe('who made a film plan', () => {
  it('a simple cut after Dex failed says so; with the Producer off it is a simple cut; Dex own plan is his', () => {
    const block = (model: string, rationale: string) => ({ director: { model, promptVersion: 'cutter.v2', output: {}, rationale } })
    expect(planBy(block('passthrough', 'Dex could not plan this (ModelError), so this is a simple cut: the opening and the payoff, fitted to each length.'))).toBe('failed')
    expect(planBy(block('passthrough', 'passthrough: no model; the opening and the payoff first, the middle of each frame kept.'))).toBe('off')
    expect(planBy(block('eu.anthropic.claude-sonnet-5-5', 'The reveal, then the sip.'))).toBeUndefined()
  })
})

describe("a film size's tile says the file's real length (R4-F8)", () => {
  it('"Film 9:16 · 4.5 s" for the 4.52 s file of a 6 s size; the asked length until it is made', async () => {
    const { sizeSeconds } = await import('./make')
    const sha = `sha256:${'c'.repeat(64)}`
    expect(sizeSeconds({ assets: {} }, { length_s: 6 })).toBe(6)
    expect(sizeSeconds({ assets: { [sha]: { duration_s: 4.52 } } } as never, { asset: sha, length_s: 6 })).toBe(4.5)
  })
})

// features/claude-layer.clan item 6: the cut planner gets each shot's timed beats and the film's on-screen words, so a cut
// never lands inside a line and a kept super keeps its whole span.
describe('the cut plan reads the beats and the supers', () => {
  it('a shot\'s lines, VO and sound go in shot time, a camera note does not; the end card gives the line and the legal', async () => {
    const { cutBeats, cutSupers } = await import('./filmJobs')
    const { loadJson } = await import('../test/schemas')
    const d = structuredClone(loadJson<import('../contracts/types').ProductionDocument>('examples/document.ad.json'))
    const shot = Object.values(d.shots).find((s) => s.kind === 'shot')!
    const rank = (n: number) => `a${n}`
    d.beats = {
      beat_a: { id: 'beat_a', v: 1, field_v: {}, shot_id: shot.id, rank: rank(1), at_s: 0.4, kind: 'line', speaker: 'MAYA', text: 'Good boy.' },
      beat_b: { id: 'beat_b', v: 1, field_v: {}, shot_id: shot.id, rank: rank(2), at_s: 1.5, kind: 'camera', text: 'Push in.' },
      beat_c: { id: 'beat_c', v: 1, field_v: {}, shot_id: shot.id, rank: rank(3), at_s: 2, kind: 'sound', text: 'Kettle clicks.' },
    } as never
    expect(cutBeats(d, shot.id)).toEqual([
      { kind: 'line', at_s: 0.4, text: 'Good boy.', speaker: 'MAYA' },
      { kind: 'sound', at_s: 2, text: 'Kettle clicks.' },
    ])
    const video = Object.keys(d.videos)[0]
    const supers = cutSupers(d, video)
    expect(supers.map((s) => [s.role, s.text])).toEqual(expect.arrayContaining([['super', 'First light, every day.'], ['end_line', 'Wake up with it.']]))
    for (const s of supers) {
      expect(s.toS).toBeGreaterThan(s.fromS)
      expect(['line', 'legal', 'super', 'end_line']).toContain(s.role)
    }
  })
})
