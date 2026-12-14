// Shot-list arithmetic: the seconds of the shots must add up to the target.

import type { Shot } from '../contracts/types'
import { SHOT_FIT } from '../contracts/load'

const MIN_TARGET = 1
const MAX_TARGET = 600

/** The common ad lengths, in seconds, offered wherever the target is set (Script editor, Storyboard). */
export const TARGETS = [6, 10, 15, 20, 30, 45, 60] as const
const MIN_SHOTS = 2
/** The most drawn shots (the end card is typeset, not drawn, so it does not count) that + Add shot allows. Drawing
 *  itself has no limit: Draw the rest works in batches (jobs/frames.ts PARALLEL_FRAMES). */
export const MAX_SHOTS = 12

export function totalSeconds(shots: Pick<Shot, 'duration_s'>[]): number {
  return Math.round(shots.reduce((s, x) => s + (Number.isFinite(x.duration_s) ? x.duration_s : 0), 0) * 100) / 100
}

export type DurationCheck =
  | { ok: true; total: number }
  | { ok: false; total: number; reason: string }

/** The shots that are drawn: everything but the end card. */
export const drawnCount = (shots: readonly object[]): number => shots.filter((s) => (s as Partial<Pick<Shot, 'kind'>>).kind !== 'end_card').length

export function checkDurations(shots: (Pick<Shot, 'duration_s'> & Partial<Pick<Shot, 'kind'>>)[], targetS: number): DurationCheck {
  const total = totalSeconds(shots)
  if (drawnCount(shots) < MIN_SHOTS) return { ok: false, total, reason: `Add at least ${MIN_SHOTS} shots.` }
  const bad = shots.find((s) => !(s.duration_s >= 1 && s.duration_s <= 10))
  if (bad) return { ok: false, total, reason: 'Each shot lasts 1 to 10 seconds.' }
  if (total !== targetS) {
    const diff = Math.round((targetS - total) * 100) / 100
    return { ok: false, total, reason: diff > 0 ? `Add ${diff} s to reach ${targetS} s.` : `Cut ${-diff} s to reach ${targetS} s.` }
  }
  return { ok: true, total }
}

/** Split a target into even shots (used by the mock director and as a starting point). */
export function splitTarget(targetS: number): number[] {
  if (targetS <= 10) return [5, 5]
  if (targetS <= 15) return [5, 5, 5]
  return [5, 5, 5, 5]
}

// ── An exact number of shots (features/pt-step-controls.clan) ─────────────────────────────────────────

/** The counts the Shots picker offers besides Auto and Other… (up to SHOT_FIT.maxCount). */
export const SHOT_COUNTS = [2, 3, 4, 6, 8, 10, 12] as const

/** The clip model a plan is sized to, as the count's warning reads it: its shortest and longest clip. */
export interface ClipRange { label?: string; shortestS?: number; longestS?: number }

export type CountFit =
  | { ok: true; each: number; words: string; warn?: { kind: 'short' | 'long'; tag: string; words: string } }
  | { ok: false; why: 'short' | 'long'; fixes: { targetS?: number; count?: number }; each: number; tag: string; head: string; words: string }

const seconds = (n: number) => `${Math.round(n * 10) / 10} s`

/** Whether `count` drawn shots fit `targetS` seconds (common shotFit, the relay's relay/shotfit.py rule): refused with
 *  the two fixes when a shot would be under 1 s or over 10 s; allowed with a warning when under the clip model's shortest
 *  clip (each clip is made at its shortest and cut) or over its longest (the shot holds its last frame). */
export function countFits(count: number, targetS: number, clip: ClipRange = {}): CountFit {
  const { minShotS: lo, maxShotS: hi, minCount, maxCount } = SHOT_FIT
  const each = targetS / count
  const said = `${count} shots in ${targetS} s`
  if (count * lo > targetS || count * hi < targetS) {
    const why = count * lo > targetS ? 'short' : 'long'
    const length = count * (why === 'short' ? lo : hi)
    const fit = why === 'short' ? Math.floor(targetS / lo) : Math.ceil(targetS / hi)
    const fixes = { ...(length >= MIN_TARGET && length <= MAX_TARGET ? { targetS: length } : {}), ...(fit >= minCount && fit <= maxCount ? { count: fit } : {}) }
    const head = `${said} is ${why === 'short' ? 'under a second each' : `over ${hi} s each`}.`
    return { ok: false, why, fixes, each, tag: "Can't fit", head, words: `${head} A shot runs ${lo} to ${hi} s.` }
  }
  const model = clip.label ?? 'The clip model'
  if (clip.shortestS && each < clip.shortestS) {
    return { ok: true, each, words: `${said} is ${seconds(each)} each.`, warn: { kind: 'short', tag: `Under ${clip.shortestS} s a shot`,
      words: `${said} is ${seconds(each)} each. ${model} makes clips of ${clip.shortestS} s at least, so each clip is made ${clip.shortestS} s long and cut to fit.` } }
  }
  if (clip.longestS && each > clip.longestS) {
    return { ok: true, each, words: `${said} is ${seconds(each)} each.`, warn: { kind: 'long', tag: `Over ${clip.longestS} s a shot`,
      words: `${said} is ${seconds(each)} each. ${model} makes clips of ${clip.longestS} s at most, so a shot over ${clip.longestS} s holds its last frame.` } }
  }
  return { ok: true, each, words: `${count} shots in ${targetS} s, ${seconds(each)} each.` }
}

/** A count that cannot fit, as one sentence with its fixes: the relay's own words (relay/shotfit.py refusal). */
export function countRefusal(fit: Extract<CountFit, { ok: false }>): string {
  const ways = [fit.fixes.targetS !== undefined && `make it ${fit.fixes.targetS} s`, fit.fixes.count !== undefined && `${fit.fixes.count} shots`].filter(Boolean)
  return ways.length ? `${fit.head.replace(/\.$/, '')}: ${ways.join(', or ')}.` : fit.words
}
