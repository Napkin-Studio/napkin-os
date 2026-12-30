import { describe, expect, it } from 'vitest'
import { controlsFor, effectiveConfig, routedProvider, type Controls } from './capabilities'
import { CONFIGS, withDefaults } from './contracts/load'
import type { ConfigFile } from './contracts/types'

const every = (c: Controls) => Object.entries(c).filter(([, v]) => !v).map(([k]) => k)

describe('capability gating', () => {
  it('Mock with every flag on shows every control', () => {
    const c = controlsFor(effectiveConfig('allon', 'mock'))
    expect(every(c)).toEqual([])
  })

  it('Runway hides the strength control', () => {
    const c = controlsFor(effectiveConfig('allon', 'runway'))
    expect(c.upscale).toBe(true)
    expect(c.feelStrength).toBe(false)
    // …but keeps the basics
    expect(c.generate && c.views && c.storyboard && c.regionEditFrames && c.video).toBe(true)
    expect(c.videoRegionEdit).toBe(true) // aleph2 keyframe edit
    expect(c.feelEdit).toBe(true) // feelEdit: prompt
  })

  it('the dev switch routes every op to Mock or Runway, or keeps the config\'s routing', () => {
    expect(routedProvider('clip', effectiveConfig('allon', 'runway'))).toBe('runway')
    expect(routedProvider('generate', effectiveConfig('allon', 'mock'))).toBe('mock')
    expect(effectiveConfig('live', 'config').routing).toEqual(CONFIGS.live.routing)
  })

  it('a failed GET /config keeps the live defaults, not the testing sheet (connected video stays on)', () => {
    const cfg = effectiveConfig('remote', 'config', undefined, null)
    expect(cfg.flags).toEqual(CONFIGS.live.flags)
    expect(cfg.routing).toEqual(CONFIGS.live.routing)
    expect(cfg.flags.connectedVideo).not.toBe(false)
    expect(CONFIGS.testing.flags.connectedVideo).toBe(false)
    const remote = { ...CONFIGS.live, flags: { ...CONFIGS.live.flags, feelEdit: false } }
    expect(effectiveConfig('remote', 'config', undefined, remote).flags.feelEdit).toBe(false)
  })

  it('a flag that is off hides the control even when the provider can do it', () => {
    const cfg = effectiveConfig('testing', 'mock')
    expect(cfg.flags.feelEdit).toBe(false)
    const c = controlsFor(cfg)
    expect(c.feelEdit).toBe(false)
    expect(c.videoRegionEdit).toBe(false)
  })

  it('an empty routing list turns the op off', () => {
    const cfg = { ...CONFIGS.live, routing: { ...CONFIGS.live.routing, clip: [] } }
    expect(controlsFor(cfg).video).toBe(false)
    expect(controlsFor(CONFIGS.live).generate).toBe(true) // Runway, the only provider routed (features/runway-fallback.clan)
  })

  it('the Wednesday cuts (D9) do not render with the live flags', () => {
    const c = controlsFor(effectiveConfig('live', 'mock'))
    expect(c.videoRegionEdit).toBe(false)
    expect(c.feelEdit).toBe(false)
    expect(c.feelStrength).toBe(false)
    expect(c.moreOptions).toBe(false)
    expect(c.generate && c.views && c.storyboard && c.video).toBe(true)
  })

  it('Fix it in the shot shows with the live flags on every provider, whatever its video region support', () => {
    // Decided 2026-10-07: the box on the paused clip edits the storyboard frame, not the video,
    // so it is gated on frame region edits (regionEditFrames), not on videoRegionEdit.
    for (const p of ['mock', 'runway'] as const) {
      const c = controlsFor(effectiveConfig('live', p))
      expect(c.videoRegionEdit).toBe(false)
      expect(c.fixInShot, p).toBe(true)
    }
    const off = { ...CONFIGS.live, routing: { ...CONFIGS.live.routing, region_edit: [] } }
    expect(controlsFor(off).fixInShot).toBe(false)
  })

  it('reads only the first routed provider', () => {
    // Mock takes a feel strength, Runway does not.
    const cfg = effectiveConfig('allon', 'runway')
    expect(controlsFor({ ...cfg, routing: { ...cfg.routing, clip_edit: ['runway' as const, 'mock' as const] } }).feelStrength).toBe(false)
    expect(controlsFor({ ...cfg, routing: { ...cfg.routing, clip_edit: ['mock' as const, 'runway' as const] } }).feelStrength).toBe(true)
  })
  it('a config.json with none of routing, director or flags reads as the defaults (features/config-defaults.clan)', () => {
    const file: ConfigFile = {
      contractVersion: '3', quotas: { image: 40, video: 6, render: 3 }, inFlightPerParticipant: 2,
      jobTimeoutS: { image: 180, video: 600 }, spend: { capUsd: 1300, warnUsd: 1000 }, banner: '',
    }
    const cfg = withDefaults(file)
    expect(cfg.routing.clip).toEqual(['runway'])
    expect(cfg.routing.shot_list).toEqual([])
    expect(cfg.routing.stitch).toEqual([])
    expect(cfg.routing.cutout).toEqual([])
    for (const op of ['vo', 'sfx', 'music', 'listen', 'revoice', 'voices'] as const) expect(cfg.routing[op]).toEqual(['elevenlabs']) // sound never goes to Runway
    for (const op of ['audio_mix', 'sound_plan', 'readings', 'sound_review'] as const) expect(cfg.routing[op]).toEqual([])
    expect(cfg.routing.write).toEqual(['runway']) // an op the default does not name
    expect(cfg.flags).toEqual({ video: true, videoRegionEdit: false, feelEdit: false, moreOptions: false, dogfood: false, clipPatch: false, connectedVideo: true, artDirectorPlan: true, autoModel: true, layers: false, producer: false, mediaInputs: false, sound: false, stepControls: false, set: false })
    expect(withDefaults({ ...file, routing: { clip: [] }, flags: { video: false } }).routing.clip).toEqual([])
    expect(withDefaults(cfg)).toEqual(cfg) // idempotent: the relay's GET /config has them filled
    const c = controlsFor(cfg)
    expect(c.generate && c.storyboard && c.regionEditFrames && c.video && c.fixInShot).toBe(true)
    expect(c.fixMoment || c.feelEdit || c.moreOptions).toBe(false)
    expect(controlsFor(withDefaults({ ...file, flags: { video: false } })).video).toBe(false)
  })
})
