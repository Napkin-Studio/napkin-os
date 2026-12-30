// What the sound screens say, apart from the components so it can be tested.

import type { MixTarget, SoundCheck, SoundReport } from '../contracts/types'
import { spokenWords, type OutstandingWhy } from './kit'
import { RULES } from './rules'

/** A marked-up line without its [tags]. */
export const stripTags = (t: string): string => t.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim()

/** How to say a line, as the short tags the voice takes: one for each part between commas and full stops. A long tag can be
 *  read out loud (eleven_v4, tried on real lines 2026-12-23), so parts are never joined. */
export const noteTags = (note: string | undefined): string[] =>
  (note ?? '').replace(/[[\]]/g, ' ').split(/[,.;\n]+/).map((p) => p.replace(/\s+/g, ' ').trim()).filter((p) => /[\p{L}\p{N}]/u.test(p))
    .map((p) => p.replace(/^\p{Lu}(?=\p{Ll}|\s|$)/u, (c) => c.toLowerCase()))

export const LONG_NOTE = 'Keep it to two or three words. Longer directions can be read out loud.'
/** Whether a part of a direction is long enough to be read out loud. */
export const longNote = (note: string | undefined): boolean => noteTags(note).some((t) => t.split(' ').length > 3)

export const READ_OUT = 'It read the direction out loud. Shorten it and make it again.'
const SMALL = new Set(['a', 'an', 'the', 'and', 'or', 'but', 'of', 'to', 'in', 'on', 'at', 'it', 'is', 'as', 'if', 'i', 'so', 'oh', 'with'])
/** Whether the words a voice added are its direction's: most of them are in the [tags] it was given, and not only small ones. */
export function readDirection(c: SoundCheck, performed: string | undefined): boolean {
  const tags = new Set((performed?.match(/\[[^\]]*\]/g) ?? []).flatMap((t) => spokenWords(t.slice(1, -1))))
  const added = c.added.flatMap((w) => spokenWords(w))
  const from = added.filter((w) => tags.has(w))
  return from.some((w) => !SMALL.has(w)) && from.length * 2 >= added.length
}

/** What a sound still needs, short (on its bar) and whole (in its panel). */
export const TODO: Readonly<Record<OutstandingWhy, { short: string; line: string }>> = {
  words: { short: 'No words yet', line: 'Write what it says or what it is.' },
  voice: { short: 'Pick a voice', line: 'Pick a voice, then make it.' },
  take: { short: 'Not made yet', line: 'Nothing is made yet.' },
  pick: { short: 'Pick a take', line: 'Pick the take to use.' },
  stale: { short: 'Words changed', line: 'The words changed since this was made. Make it again.' },
  check: { short: 'Words missed', line: 'The voice did not say every word. Make it again.' },
}

const list = (xs: readonly string[]) => xs.map((x) => `“${x}”`).join(', ')

/** What listening to a line found, in plain words. `performed`: the line as the voice got it. */
export function checkWords(c: SoundCheck, performed?: string): string {
  if (readDirection(c, performed)) return c.missed.length ? `The voice missed ${list(c.missed)}. ${READ_OUT}` : READ_OUT
  if (c.ok) return 'Every word is there.'
  const parts = [c.missed.length && `missed ${list(c.missed)}`, c.added.length && `added ${list(c.added)}`].filter(Boolean)
  return parts.length ? `The voice ${parts.join(' and ')}.` : 'The voice did not say every word.'
}

const minus = (n: number, digits = 1) => n.toFixed(digits).replace('-', '−')
const secs = (s: number) => `${(Math.round(s * 10) / 10).toFixed(1)} s`

export interface CheckRow { name: string; ok: boolean; line: string }

/** A mix's report in plain words: length, loudness, peaks, and the voice over the music. */
export function reportRows(r: SoundReport, target: MixTarget = 'online', lengthS?: number): CheckRow[] {
  const want = RULES.targets[target].i
  const { length, loudness, peak, clear } = r.checks
  return [
    { name: 'Length', ok: length, line: r.overS ? `${secs(r.overS)} too long. Cut some words.` : length ? `${secs(r.seconds)}, right on time` : `${secs(r.seconds)}${lengthS ? `, not ${secs(lengthS)}` : ''}` },
    { name: 'Loudness', ok: loudness, line: r.lufs === null ? 'It is silent' : loudness ? 'Right for where it plays' : `Too ${r.lufs < want ? 'quiet' : 'loud'} for where it plays (${minus(r.lufs)}, not ${minus(want, 0)})` },
    { name: 'Peaks', ok: peak, line: peak ? 'Nothing will crackle' : 'Some moments are too loud and may crackle' },
    { name: 'Voice over music', ok: clear, line: r.voiceOverMusicDb === null ? 'No voice and music together' : clear ? 'The voice is easy to hear' : 'The music is close to the voice. Turn it down.' },
  ]
}
