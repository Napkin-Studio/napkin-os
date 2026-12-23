// What the sound screens say, apart from the components so it can be tested.

import type { MixTarget, SoundCheck, SoundReport } from '../contracts/types'
import type { OutstandingWhy } from './kit'
import { RULES } from './rules'

/** A marked-up line without its [tags]. */
export const stripTags = (t: string): string => t.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim()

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

/** What listening to a line found, in one sentence. */
export function checkWords(c: SoundCheck): string {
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
