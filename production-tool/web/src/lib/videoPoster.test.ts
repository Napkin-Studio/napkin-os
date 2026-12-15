import { describe, expect, it } from 'vitest'
import { posterAsset, posterSeekTime } from './videoPoster'

describe('video poster frame choice', () => {
  it('uses one second for ordinary clips and their midpoint under two seconds', () => {
    expect(posterSeekTime(18)).toBe(1)
    expect(posterSeekTime(1.2)).toBe(0.6)
    expect(posterSeekTime(0.8)).toBe(0.4)
  })

  it('handles unknown or empty durations without a seek', () => {
    expect(posterSeekTime(0)).toBe(0)
    expect(posterSeekTime(Number.NaN)).toBe(0)
  })
})

describe('poster asset contract', () => {
  it('links poster_of to its source and copies rights and image metadata', () => {
    const video = { sha256: `sha256:${'a'.repeat(64)}`, kind: 'video', mime: 'video/mp4', origin: 'uploaded', rights: 'licensed' } as const
    expect(posterAsset(video as never, `sha256:${'b'.repeat(64)}` as never, 1200, 960, 540)).toMatchObject({
      kind: 'image', mime: 'image/jpeg', poster_of: video.sha256, rights: 'licensed', bytes: 1200, w: 960, h: 540,
    })
  })
})
