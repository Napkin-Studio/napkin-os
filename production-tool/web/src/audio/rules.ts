// The one place the web reads contracts/audio-rules.json (features/audio-studio.clan): the table stitch/mix.py makes the
// mix from, so what the preview plays is what the render makes. Pure arithmetic here: the duck envelope, where someone
// speaks in a line, and how loud a sound is. Times are seconds, levels dB.

import table from '../../../contracts/audio-rules.json'
import type { LayerBus, MixBusName, MixTarget } from '../contracts/types'

interface Rules {
  targets: Record<MixTarget, { i: number; tp: number }>
  defaults: { target: string; musicUnderDb: number; effectsUnderDb: number; nativeUnderDb: number }
  base: Record<MixBusName, number> & { quietest: number; maxLiftDb: number; peakCeiling: number; oneShotS: number }
  speech: {
    frameS: number; belowLoudDb: number; aboveFloorDb: number; alwaysLoudDb: number; silenceDb: number; bridgeS: number; shortestS: number
    padBeforeS: number; padAfterS: number; trimBelowLoudDb: number; trimBeforeS: number; trimAfterS: number
  }
  duck: { mergeGapS: number; fullLiftGapS: number; aheadS: number; holdS: number; liftS: number; shape: number[] }
  clearMinDb: number
  fades: { edgeS: number; voiceEndS: number; effectsEndS: number; musicEndS: number }
}
export const RULES = table as unknown as Rules

export const targetOf = (t: MixTarget | undefined): { i: number; tp: number } => ({ ...RULES.targets[t ?? (RULES.defaults.target as MixTarget)] })
export const musicUnder = (db: number | undefined): number => db ?? RULES.defaults.musicUnderDb
export const effectsUnder = (db: number | undefined): number => db ?? RULES.defaults.effectsUnderDb

export const gainOfDb = (db: number): number => 10 ** (db / 20)

export interface Span { fromS: number; toS: number }
export interface DuckPoint { atS: number; db: number }

const round = (x: number, n: number) => Math.round(x * 10 ** n) / 10 ** n + 0

/** Windows in order, those closer than `gapS` made one. */
export function joinSpans(windows: readonly Span[], gapS = 0): Span[] {
  const out: Span[] = []
  for (const w of windows.filter((x) => x.toS > x.fromS).sort((a, b) => a.fromS - b.fromS || a.toS - b.toS)) {
    const last = out.at(-1)
    if (last && w.fromS - last.toS <= gapS + 1e-9) last.toS = Math.max(last.toS, w.toS)
    else out.push({ ...w })
  }
  return out
}

/**
 * How far a bed goes down over time under speech, as points joined by straight lines in dB (mix.py duck_points; both are
 * tested against contracts/examples/audio-duck.json). It is down as the words start, stays down over a breath, and comes
 * only part of the way back in a short pause. Before the first point the level is the first point's, after the last the
 * last's; no points: 0 dB throughout.
 */
export function duckPoints(windows: readonly Span[], depthDb: number): DuckPoint[] {
  const d = RULES.duck
  const depth = -Math.abs(depthDb)
  const merged = joinSpans(windows, d.mergeGapS)
  const ease = d.shape.map((k, f) => [f / (d.shape.length - 1), k] as const)
  const pts: [number, number][] = []
  let up = 1
  merged.forEach(({ fromS, toS }, i) => {
    if (fromS <= d.aheadS) pts.push([0, 1])
    else for (const [f, k] of ease) pts.push([fromS - d.aheadS * (1 - f), 1 - up * (1 - k)])
    let lift = d.liftS
    up = 1
    const next = merged[i + 1]
    if (next) {
      const gap = next.fromS - toS
      lift = Math.min(lift, gap - d.holdS - d.aheadS)
      up = Math.min(1, (gap - d.mergeGapS) / (d.fullLiftGapS - d.mergeGapS))
    }
    for (const [f, k] of ease) pts.push([toS + d.holdS + lift * f, 1 - up * k])
  })
  return pts.map(([t, k]) => ({ atS: round(t, 4), db: round(round(k, 5) * depth, 3) }))
}

/** The envelope's level at a moment. */
export function levelAt(points: readonly DuckPoint[], atS: number): number {
  if (!points.length) return 0
  if (atS <= points[0].atS) return points[0].db
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]
    const b = points[i]
    if (atS <= b.atS) return b.atS <= a.atS ? b.db : a.db + ((b.db - a.db) * (atS - a.atS)) / (b.atS - a.atS)
  }
  return points.at(-1)!.db
}

/** The level (dBFS, RMS) of each frameS of a sound. */
export function frameLevels(samples: Float32Array, rate: number): number[] {
  const n = Math.max(1, Math.round(RULES.speech.frameS * rate))
  const out: number[] = []
  for (let i = 0; i < samples.length; i += n) {
    const end = Math.min(samples.length, i + n)
    let sum = 0
    for (let j = i; j < end; j++) sum += samples[j] * samples[j]
    out.push(10 * Math.log10(Math.max(sum / (end - i), 1e-12)))
  }
  return out
}

/** Where someone speaks in a line, and the part of it the mix keeps (its quiet start and end left off), in the line's own
 *  time (mix.py find_speech). keep is null when nothing is said. */
export function findSpeech(levels: readonly number[]): { words: Span[]; keep: Span | null } {
  const r = RULES.speech
  const none = { words: [], keep: null }
  if (!levels.length) return none
  const order = [...levels].sort((a, b) => a - b)
  let loud = order[Math.floor(0.95 * (order.length - 1))]
  const floor = order[Math.floor(0.1 * (order.length - 1))]
  if (loud < r.silenceDb) loud = order.at(-1)!
  if (loud < r.silenceDb) return none
  const noisy = Math.min(floor + r.aboveFloorDb, loud - r.alwaysLoudDb)
  const windows = (threshold: number): Span[] => {
    const out: Span[] = []
    let start = -1
    for (let i = 0; i <= levels.length; i++) {
      const on = i < levels.length && levels[i] >= threshold
      if (on && start < 0) start = i
      else if (!on && start >= 0) {
        out.push({ fromS: start * r.frameS, toS: i * r.frameS })
        start = -1
      }
    }
    return joinSpans(out, r.bridgeS).filter((w) => w.toS - w.fromS >= r.shortestS - 1e-9)
  }
  const words = windows(Math.max(loud - r.belowLoudDb, noisy, r.silenceDb))
  if (!words.length) return none
  const near = windows(Math.max(loud - r.trimBelowLoudDb, Math.min(noisy, loud - r.belowLoudDb), r.silenceDb))
  const kept = near.length ? near : words
  const end = levels.length * r.frameS
  return {
    words: joinSpans(words.map((w) => ({ fromS: Math.max(0, w.fromS - r.padBeforeS), toS: Math.min(end, w.toS + r.padAfterS) }))),
    keep: { fromS: Math.max(0, Math.min(kept[0].fromS, words[0].fromS) - r.trimBeforeS), toS: Math.min(end, Math.max(kept.at(-1)!.toS, words.at(-1)!.toS) + r.trimAfterS) },
  }
}

/** One second-order filter over a channel (Direct Form I). */
function biquad(x: Float32Array, b: readonly number[], a: readonly number[]): Float32Array {
  const y = new Float32Array(x.length)
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0
  for (let i = 0; i < x.length; i++) {
    const v = b[0] * x[i] + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v
    y[i] = v
  }
  return y
}

/** The rate the loudness filters are written for (ITU-R BS.1770 gives them at 48 kHz): sounds are decoded at it. */
export const LOUDNESS_RATE = 48000
const SHELF = { b: [1.53512485958697, -2.69169618940638, 1.19839281085285], a: [1, -1.69065929318241, 0.73248077421585] }
const HIGH = { b: [1, -2, 1], a: [1, -1.99004745483398, 0.99007225036621] }

/** Loudness of a 48 kHz sound (ITU-R BS.1770): integrated with its two gates, and its loudest 400 ms. LUFS; -70 for silence. */
export function loudness(channels: readonly Float32Array[]): { i: number; m: number } {
  const SILENT = -70
  const step = LOUDNESS_RATE / 10
  const n = channels[0]?.length ?? 0
  const steps = Math.ceil(n / step)
  // Energy in each 100 ms, the channels summed; a block is four of them.
  const energy = new Float64Array(steps)
  for (const c of channels) {
    const k = biquad(biquad(c, SHELF.b, SHELF.a), HIGH.b, HIGH.a)
    for (let i = 0; i < n; i++) energy[Math.floor(i / step)] += k[i] * k[i]
  }
  const blocks: number[] = []
  for (let s = 0; s < Math.max(1, steps - 3); s++) {
    let sum = 0
    for (let j = s; j < Math.min(steps, s + 4); j++) sum += energy[j]
    blocks.push(sum / (4 * step))
  }
  const lufs = (e: number) => (e > 0 ? Math.max(SILENT, -0.691 + 10 * Math.log10(e)) : SILENT)
  const mean = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
  const heard = blocks.filter((e) => lufs(e) > SILENT)
  if (!heard.length) return { i: SILENT, m: SILENT }
  const gate = lufs(mean(heard)) - 10
  const kept = heard.filter((e) => lufs(e) > gate)
  return { i: lufs(mean(kept.length ? kept : heard)), m: lufs(Math.max(...blocks)) }
}

/** The gain that brings a sound to its bus's base loudness, before its own level applies (mix.py layer_gain): a short
 *  effect by its loudest moment, all else by its integrated loudness; silence is not lifted. */
export function baseGainDb(bus: LayerBus, heard: { i: number; m: number }, peakDb: number, seconds: number): number {
  const b = RULES.base
  const at = (bus === 'effects' && seconds < b.oneShotS) || heard.i <= -70 ? heard.m : heard.i
  if (at <= b.quietest) return 0
  const gain = Math.min(b[bus] - at, b.maxLiftDb)
  return bus === 'effects' ? Math.min(gain, b.peakCeiling - peakDb) : gain
}
