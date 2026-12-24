// The preview player (features/audio-studio.clan): every sound of an ad in time, at its level, with the music and the
// effects lowered where someone speaks, from the same rule table as the render (rules.ts). A film's picture keeps its own
// clock (rooms/Viewer.tsx) and starts and stops this one; a radio ad reads nowS(). Nothing is saved and nothing is sent.
// It plays the balance; the loudness of the finished file is the render's.

import type { LayerBus } from '../contracts/types'
import type { MixLayer, SoundMix } from './kit'
import { baseGainDb, duckPoints, findSpeech, frameLevels, gainOfDb, joinSpans, levelAt, loudness, LOUDNESS_RATE, RULES, type DuckPoint, type Span } from './rules'

/** A sound ready to play: decoded once per file and measured. */
interface Ready { buffer: AudioBuffer; inS: number; outS: number; gainDb: number; speech: Span[] }
export interface Placed { layer: MixLayer; atS: number; endS: number; ready: Ready }

const channelsOf = (b: AudioBuffer) => Array.from({ length: b.numberOfChannels }, (_, i) => b.getChannelData(i))

/** A decoded file as one layer plays it: a voice is trimmed to its words, all are brought to their bus's base loudness. */
export function readyFor(layer: MixLayer, buffer: AudioBuffer): Ready {
  const rate = buffer.sampleRate
  const whole = channelsOf(buffer)
  let inS = Math.min(layer.inS ?? 0, buffer.duration)
  let outS = Math.max(inS, Math.min(layer.outS ?? buffer.duration, buffer.duration))
  const cut = (x: Float32Array) => x.subarray(Math.round(inS * rate), Math.round(outS * rate))
  let speech: Span[] = []
  if (layer.bus === 'voice') {
    const { words, keep } = findSpeech(frameLevels(cut(whole[0]), rate))
    const trim = keep ?? { fromS: 0, toS: outS - inS }
    speech = words.map((w) => ({ fromS: Math.max(0, w.fromS - trim.fromS), toS: w.toS - trim.fromS }))
    outS = inS + trim.toS
    inS += trim.fromS
  }
  const heard = whole.map(cut)
  let peak = 1e-6
  for (const c of heard) for (const v of c) if (Math.abs(v) > peak) peak = Math.abs(v)
  // One channel is heard from both sides, as the mix makes it: 3 dB more than it measures alone.
  const measured = heard.length === 1 ? [heard[0], heard[0]] : heard
  return { buffer, inS, outS, speech, gainDb: baseGainDb(layer.bus, loudness(measured), 20 * Math.log10(peak), outS - inS) }
}

/** Where a layer starts and ends in the ad, cut to the ad's length. */
export function place(layer: MixLayer, ready: Ready, lengthS: number | undefined): Placed {
  const once = (ready.outS - ready.inS) / (layer.speed ?? 1)
  const end = layer.loopToS !== undefined ? layer.loopToS : layer.atS + once
  return { layer, ready, atS: layer.atS, endS: Math.min(end, lengthS ?? Infinity) }
}

/** When someone speaks in the ad: what everything else is lowered under. A muted voice lowers nothing. */
export function speechOf(placed: readonly Placed[], mix: Pick<SoundMix, 'buses'>): Span[] {
  if (mix.buses?.voice?.muted) return []
  return joinSpans(placed.filter((p) => p.layer.bus === 'voice').flatMap((p) => {
    const k = p.layer.speed ?? 1
    return p.ready.speech.map((w) => ({ fromS: p.atS + w.fromS / k, toS: Math.min(p.endS, p.atS + w.toS / k) }))
  }))
}

export type SoloBus = LayerBus | 'native' | null

export interface PlayerDeps {
  /** A file's bytes by hash (this browser's copy, else the relay's); undefined: not found. */
  bytes: (sha: string) => Promise<ArrayBuffer | undefined>
  context?: () => AudioContext
}

export class MixPlayer {
  private readonly deps: PlayerDeps
  private ctx: AudioContext | null = null
  private readonly decoded = new Map<string, Promise<AudioBuffer | null>>()
  private readonly measured = new Map<string, Ready>()
  private mix: SoundMix | null = null
  private placed: Placed[] = []
  private ducks: Record<'music' | 'effects' | 'native', DuckPoint[]> = { music: [], effects: [], native: [] }
  private playing: { fromS: number; atCtx: number; nodes: AudioScheduledSourceNode[]; out: GainNode } | null = null
  private soloed: SoloBus = null
  private silent = false
  private turn = 0

  constructor(deps: PlayerDeps) {
    this.deps = deps
  }

  /** Made on the first use: a browser lets sound start only after the person has pressed something. */
  private context(): AudioContext | null {
    if (!this.ctx) {
      try {
        this.ctx = this.deps.context ? this.deps.context() : new AudioContext({ sampleRate: LOUDNESS_RATE })
      } catch {
        return null
      }
    }
    return this.ctx
  }

  private decode(sha: string): Promise<AudioBuffer | null> {
    let p = this.decoded.get(sha)
    if (!p) {
      p = (async () => {
        const ctx = this.context()
        const bytes = ctx ? await this.deps.bytes(sha) : undefined
        return ctx && bytes ? await ctx.decodeAudioData(bytes.slice(0)) : null
      })().catch(() => null)
      this.decoded.set(sha, p)
      // One that could not be read is tried again the next time it is asked for (its file may arrive later).
      void p.then((b) => { if (!b) this.decoded.delete(sha) })
    }
    return p
  }

  /** What to play. Returns the ids of the layers whose file could not be read; the rest still play. Called again while it
   *  plays (a level moved, a take picked), it carries on from where it is. */
  async set(mix: SoundMix | null, lengthS?: number): Promise<string[]> {
    const mine = ++this.turn
    const failed: string[] = []
    const placed: Placed[] = []
    for (const [layer, buffer] of await Promise.all((mix?.layers ?? []).map(async (l) => [l, await this.decode(l.asset)] as const))) {
      if (!buffer) { failed.push(layer.id); continue }
      const key = [layer.asset, layer.bus, layer.inS ?? 0, layer.outS ?? ''].join('|')
      let ready = this.measured.get(key)
      if (!ready) this.measured.set(key, ready = readyFor(layer, buffer))
      placed.push(place(layer, ready, lengthS))
    }
    if (mine !== this.turn) return failed
    this.mix = mix
    this.placed = placed.filter((p) => p.endS > p.atS)
    const speech = mix ? speechOf(this.placed, mix) : []
    this.ducks = mix ? {
      music: duckPoints(speech, mix.musicUnderDb), effects: duckPoints(speech, mix.effectsUnderDb), native: duckPoints(speech, RULES.defaults.nativeUnderDb),
    } : { music: [], effects: [], native: [] }
    if (this.playing) this.play(this.nowS())
    return failed
  }

  /** Where each sound sits, for drawing (a line without its quiet ends). */
  get layout(): readonly Placed[] { return this.placed }
  /** When someone speaks, in ad time. */
  get speech(): Span[] { return this.mix ? speechOf(this.placed, this.mix) : [] }
  /** Where the bed is lowered, for drawing. */
  duck(bus: 'music' | 'effects' | 'native'): readonly DuckPoint[] { return this.ducks[bus] }
  get isPlaying(): boolean { return !!this.playing }

  /** The ad time being heard. */
  nowS(): number {
    if (!this.playing || !this.ctx) return 0
    return this.playing.fromS + Math.max(0, this.ctx.currentTime - this.playing.atCtx)
  }

  /** Hear one kind of sound alone (never saved, never in the mix). */
  solo(bus: SoloBus) {
    if (this.soloed === bus) return
    this.soloed = bus
    if (this.playing) this.play(this.nowS())
  }

  mute(on: boolean) {
    this.silent = on
    if (this.playing) this.playing.out.gain.value = on ? 0 : 1
  }

  /** The gain of the clips' own sound at a moment, for the picture's player: its bus's level, lowered under a voice. */
  nativeGain(atS: number): number {
    if (!this.mix) return 1
    const bus = this.mix.buses?.native
    if (bus?.muted || (this.soloed && this.soloed !== 'native')) return 0
    return Math.min(1, gainOfDb((bus?.gainDb ?? 0) + levelAt(this.ducks.native, atS)))
  }

  /** The gain of a track under the film at a moment: it is on the music bus. */
  trackGain(atS: number): number {
    if (!this.mix) return 1
    const bus = this.mix.buses?.music
    if (bus?.muted || (this.soloed && this.soloed !== 'music')) return 0
    return Math.min(1, gainOfDb((bus?.gainDb ?? 0) + levelAt(this.ducks.music, atS)))
  }

  play(fromS: number) {
    this.stop()
    const ctx = this.context()
    if (!ctx || !this.mix) return
    void ctx.resume?.()?.catch?.(() => {})
    const start = ctx.currentTime + 0.03
    const out = ctx.createGain()
    out.gain.value = this.silent ? 0 : 1
    // Holds the peaks of the sum, as the render's limiter does.
    const limit = ctx.createDynamicsCompressor()
    limit.threshold.value = -3
    limit.knee.value = 0
    limit.ratio.value = 20
    limit.attack.value = 0.003
    limit.release.value = 0.08
    out.connect(limit).connect(ctx.destination)
    const nodes: AudioScheduledSourceNode[] = []
    for (const bus of ['voice', 'effects', 'music'] as const) {
      const b = this.mix.buses?.[bus]
      if (b?.muted || (this.soloed && this.soloed !== bus)) continue
      const here = this.placed.filter((p) => p.layer.bus === bus && p.endS > fromS)
      if (!here.length) continue
      const busGain = ctx.createGain()
      busGain.gain.value = gainOfDb(b?.gainDb ?? 0)
      const duck = ctx.createGain()
      busGain.connect(duck).connect(out)
      if (bus !== 'voice') ramp(duck.gain, this.ducks[bus], fromS, start)
      for (const p of here) nodes.push(sound(ctx, p, fromS, start, busGain))
    }
    this.playing = { fromS, atCtx: start, nodes, out }
  }

  stop() {
    const p = this.playing
    this.playing = null
    if (!p) return
    for (const n of p.nodes) { try { n.stop() } catch { /* it had ended */ } }
    p.out.disconnect()
  }

  dispose() {
    this.stop()
    this.turn++
    void this.ctx?.close?.()?.catch?.(() => {})
    this.ctx = null
    this.decoded.clear()
    this.measured.clear()
  }
}

/** An envelope in dB laid on a gain from ad time `fromS`, which is heard at `start`: straight lines in dB. */
function ramp(gain: AudioParam, points: readonly DuckPoint[], fromS: number, start: number) {
  gain.setValueAtTime(gainOfDb(levelAt(points, fromS)), start)
  for (const p of points) if (p.atS > fromS) gain.exponentialRampToValueAtTime(gainOfDb(p.db), start + p.atS - fromS)
}

/** One sound, started where the ad is: its own level and fades, looped when it is longer than its file. */
function sound(ctx: AudioContext, p: Placed, fromS: number, start: number, to: AudioNode): AudioScheduledSourceNode {
  const { layer, ready } = p
  const speed = layer.speed ?? 1
  const node = ctx.createBufferSource()
  node.buffer = ready.buffer
  node.playbackRate.value = speed
  const g = ctx.createGain()
  const f = RULES.fades
  const level = gainOfDb(ready.gainDb + layer.gainDb)
  const long = p.endS - p.atS
  const cut = layer.loopToS !== undefined || (ready.outS - ready.inS) / speed > long + 0.01
  const endFade = { voice: f.voiceEndS, effects: f.effectsEndS, music: f.musicEndS }[layer.bus]
  const fadeIn = Math.min(long, layer.fadeInS || f.edgeS)
  const fadeOut = Math.min(long, layer.fadeOutS || (cut ? endFade : f.edgeS))
  const shape = (t: number) => level * Math.min(1, t / fadeIn, (long - t) / fadeOut)
  const into = Math.max(0, fromS - p.atS)
  const at = start + Math.max(0, p.atS - fromS)
  g.gain.setValueAtTime(Math.max(0, shape(into)), at)
  for (const t of [fadeIn, long - fadeOut, long].sort((a, b) => a - b)) if (t > into) g.gain.linearRampToValueAtTime(Math.max(0, shape(t)), at + t - into)
  node.connect(g).connect(to)
  const span = ready.outS - ready.inS
  if (layer.loopToS !== undefined && span / speed < long) {
    node.loop = true
    node.loopStart = ready.inS
    node.loopEnd = ready.outS
    node.start(at, ready.inS + ((into * speed) % span))
    node.stop(at + long - into)
  } else {
    node.start(at, ready.inS + into * speed, (long - into) * speed)
  }
  return node
}
