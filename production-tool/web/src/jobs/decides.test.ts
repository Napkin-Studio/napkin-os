// "Claude decides" on each step's node (features/pt-step-controls.clan): stored only as false, absent is on; a frame reads
// its storyboard's, a clip its Film's, a Generate its sketch area's; one write each, and on takes the field away.

import { describe, expect, it } from 'vitest'
import type { ProductionDocument } from '../contracts/types'
import { decidesOn, nodeDecides, setDecides, shotStep, stepNodeOf } from './decides'

const SB = 'storyboard_01K7A000000000000000000003'
const V = 'video_01K7A000000000000000000004'
const SK = 'sketch_01K7A000000000000000000005'

function doc(): ProductionDocument {
  return {
    storyboards: { [SB]: { id: SB, v: 1, field_v: {}, title: 'Storyboard', ratio: '16:9', target_s: 15 } },
    videos: { [V]: { id: V, v: 1, field_v: {}, title: 'Film', ratio: '16:9' } },
    sketches: { [SK]: { id: SK, v: 1, field_v: {}, aspect: { w: 16, h: 9 }, drawn_by: { id: 'p', handle: 'p', tenant_id: 't' } } },
    links: { l1: { id: 'l1', v: 1, field_v: {}, from: { kind: 'storyboard', id: SB }, to: { kind: 'video', id: V }, role: 'renders' } },
  } as unknown as ProductionDocument
}

describe('The Producer decides, per step, on its node', () => {
  it('is on unless stored false; on takes the field away', () => {
    const d = doc()
    expect(decidesOn(d, 'storyboard', SB) && decidesOn(d, 'video', V) && decidesOn(d, 'sketch', SK)).toBe(true)
    setDecides(d, 'video', V, false)
    expect(d.videos[V].claude_decides).toBe(false)
    expect(decidesOn(d, 'video', V)).toBe(false)
    setDecides(d, 'video', V, true)
    expect('claude_decides' in d.videos[V]).toBe(false)
  })

  it('a frame reads its storyboard\'s switch, a clip its Film\'s, a Generate its node\'s', () => {
    const d = doc()
    expect(shotStep(d, SB, 'frame')).toEqual({ kind: 'storyboard', id: SB })
    expect(shotStep(d, SB, 'clip')).toEqual({ kind: 'video', id: V })
    setDecides(d, 'sketch', SK, false)
    expect(nodeDecides(d, SK)).toBe(false)
    expect(nodeDecides(d, SB)).toBe(true)
    expect(nodeDecides(d, 'pic_x')).toBe(true)
    expect(stepNodeOf(d, V)).toBe('video')
  })
})
