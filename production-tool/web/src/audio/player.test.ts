// The preview player on a stand-in for Web Audio: what starts when, how loud, and what lowers what.

import { describe, expect, it, vi } from 'vitest'
import type { SoundMix } from './kit'
import { MixPlayer } from './player'

const RATE = 48000
const buffer = (seconds: number, peak = 0.2) => {
  const x = Float32Array.from({ length: seconds * RATE }, (_, i) => peak * Math.sin((2 * Math.PI * 440 * i) / RATE))
  return { duration: seconds, sampleRate: RATE, numberOfChannels: 1, length: x.length, getChannelData: () => x }
}

function fakeContext(files: Record<string, number>) {
  const started: { file: number; when: number; offset: number; duration?: number; loop: boolean }[] = []
  const param = () => ({ value: 1, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() })
  const gains: ReturnType<typeof param>[] = []
  const node = <T extends object>(x: T) => ({ connect: (to: unknown) => to, disconnect: () => {}, ...x })
  const ctx = {
    currentTime: 0, destination: {}, resume: async () => {},
    decodeAudioData: async (b: ArrayBuffer) => buffer(files[new TextDecoder().decode(b)]),
    createGain: () => { const gain = param(); gains.push(gain); return node({ gain }) },
    createDynamicsCompressor: () => node({ threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() }),
    createBufferSource: () => {
      const n = node({ buffer: null as { duration: number } | null, playbackRate: param(), loop: false, loopStart: 0, loopEnd: 0, stop: vi.fn(),
        start: (when: number, offset: number, duration?: number) => { started.push({ file: n.buffer!.duration, when, offset, duration, loop: n.loop }) } })
      return n
    },
  }
  return { ctx, started, gains }
}

const mix = (over: Partial<SoundMix> = {}): SoundMix => ({
  target: { i: -14, tp: -1 }, musicUnderDb: -12, effectsUnderDb: -8,
  layers: [{ id: 'v', bus: 'voice', asset: 'voice', atS: 2, gainDb: 0 }, { id: 'm', bus: 'music', asset: 'music', atS: 0, loopToS: 12, gainDb: 0 }],
  ...over,
})
const make = (files: Record<string, number> = { voice: 2, music: 5 }) => {
  const f = fakeContext(files)
  const player = new MixPlayer({ context: () => f.ctx as never, bytes: async (sha) => (sha in files ? new TextEncoder().encode(sha).buffer as ArrayBuffer : undefined) })
  return { ...f, player }
}

describe('the preview player', () => {
  it('lowers the music and the shots’ own sound while the voice speaks, and nothing when the voice is muted', async () => {
    const { player } = make()
    await player.set(mix(), 12)
    expect(player.speech).toHaveLength(1)
    expect(player.speech[0].fromS).toBeCloseTo(2, 1)
    expect(player.nativeGain(3)).toBeCloseTo(10 ** (-10 / 20), 2)
    expect(player.nativeGain(0)).toBe(1)
    expect(player.trackGain(3)).toBeCloseTo(10 ** (-12 / 20), 2)
    await player.set(mix({ buses: { voice: { muted: true } } }), 12)
    expect(player.nativeGain(3)).toBe(1)
  })

  it('starts each sound at its place, part way in when the ad is, and loops a bed longer than its file', async () => {
    const { player, started, ctx } = make()
    await player.set(mix(), 12)
    player.play(0)
    const voice = started.find((s) => s.file === 2)!
    const music = started.find((s) => s.file === 5)!
    expect(voice.when).toBeCloseTo(2.03, 2)
    expect(music).toMatchObject({ loop: true })
    started.length = 0
    player.play(3)
    expect(started.find((s) => s.file === 2)!.offset).toBeCloseTo(1, 1)
    ctx.currentTime = 1.03
    expect(player.nowS()).toBeCloseTo(4, 1)
    player.stop()
    expect(player.isPlaying).toBe(false)
  })

  it('plays one kind alone, and leaves a muted kind out', async () => {
    const { player, started } = make()
    await player.set(mix({ buses: { music: { muted: true } } }), 12)
    player.play(0)
    expect(started.map((s) => s.file)).toEqual([2])
    started.length = 0
    player.solo('effects')
    expect(started).toEqual([])
    expect(player.nativeGain(0)).toBe(0)
  })

  it('names what it could not read and plays the rest', async () => {
    const { player, started } = make({ voice: 2 })
    expect(await player.set(mix(), 12)).toEqual(['m'])
    player.play(0)
    expect(started).toHaveLength(1)
  })
})
