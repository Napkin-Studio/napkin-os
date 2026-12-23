// What the Radio card and room read of a radio ad (features/audio-studio.clan). Its cues, what each plays and how they lie in
// time are clan-store's (cuesOf, soundOf, arrangeRadio, outstanding); this adds the ad's jobs and its newest mix. Pure.

import { soundOf, type RadioArrangement } from '../../../clan-store/src'
import type { AudioCue, DocJob, Id, ProductionDocument, Radio, Sha256 } from '../contracts/types'
import { TERMINAL_STATES } from '../contracts/types'
import { audioCuesOf, radiosList } from '../model/selectors'

type Doc = ProductionDocument

/** The radio ad opened on the canvas, else the first one. */
export function openRadio(d: Doc, open: { radio?: string } | undefined): Radio | undefined {
  return (open?.radio ? d.radios?.[open.radio] : undefined) ?? radiosList(d)[0]
}

/** Its cues, in the order they are heard. */
export const radioCues = (d: Doc, id: Id): AudioCue[] => audioCuesOf(d, { kind: 'radio', id })

/** The radio ad's jobs, oldest first: its mixes, and the sounds made for its cues. */
export function radioJobs(d: Doc, radioId: Id): DocJob[] {
  const mine = new Set([radioId, ...radioCues(d, radioId).map((c) => c.id)])
  return Object.values(d.jobs ?? {}).filter((j) => mine.has(j.node?.id)).sort((a, b) => (a.id < b.id ? -1 : 1))
}

export const isMaking = (j: DocJob) => !TERMINAL_STATES.includes(j.state)

export interface RadioMix { jobId: Id; wav: Sha256; mp3?: Sha256 }

/** Its newest finished mix: the WAV, then the MP3 (audio_mix's outputs). */
export function mixOf(d: Doc, radioId: Id): RadioMix | null {
  const j = radioJobs(d, radioId).filter((x) => x.op === 'audio_mix' && x.state === 'completed' && x.outputs?.length).at(-1)
  return j ? { jobId: j.id, wav: j.outputs![0], ...(j.outputs![1] ? { mp3: j.outputs![1] } : {}) } : null
}

/** How many of its spoken lines have a sound: "4 of 5 lines recorded". */
export function linesDone(d: Doc, radioId: Id): { done: number; of: number } {
  const lines = radioCues(d, radioId).filter((c) => c.kind === 'line' && !c.muted)
  return { done: lines.filter((c) => soundOf(d, c)).length, of: lines.length }
}

/** The lengths radio time is sold in, in seconds. */
export const BOOKED = [10, 15, 20, 30, 40, 50, 60] as const

/** Who speaks in the ad, in the order they are first heard, with their lines. A line with no name is the voice-over's (''). */
export function speakers(d: Doc, radioId: Id): { who: string; cues: AudioCue[]; voiceId?: Id }[] {
  const by = new Map<string, AudioCue[]>()
  for (const c of radioCues(d, radioId)) if (c.kind === 'line') by.set(c.who ?? '', [...(by.get(c.who ?? '') ?? []), c])
  return [...by].map(([who, cues]) => {
    const voices = new Set(cues.map((c) => c.voice_id))
    return { who, cues, ...(voices.size === 1 && cues[0].voice_id ? { voiceId: cues[0].voice_id } : {}) }
  })
}

const sec = (s: number) => s.toFixed(1)

/** Whether the ad fits its booked length, and what was done to make it: "19.1 of 20.0 seconds · fits". */
export function fitWords(p: RadioArrangement): { length: string; how: string; over: boolean } {
  const about = p.items.some((i) => i.estimated) ? 'About ' : ''
  const length = `${about}${sec(p.ends_s)} of ${sec(p.length_s)} seconds`
  const how = {
    as_is: 'It fits.',
    gaps: 'It fits, with shorter gaps between the sounds.',
    pauses: 'It fits, with shorter gaps and pauses.',
    speed: `It fits, with the lines played ${Math.max(1, Math.round((p.speed - 1) * 100))}% faster.`,
    over: `${sec(p.over_s)} seconds too long. Cut some words.`,
  }[p.fitted]
  return { length, how, over: p.over_s > 0 }
}

/** A mix as what it plays, to tell whether the ad has changed since: each sound, where, how loud. */
export function mixKey(m: { layers: readonly { id: string; asset: string | { sha256: string }; atS: number }[] }, lengthS: number | undefined): string {
  return JSON.stringify([lengthS ?? null, m.layers.map((l) => ({ ...l, asset: typeof l.asset === 'string' ? l.asset : l.asset.sha256 })).map((l) => Object.entries(l).sort(([a], [b]) => (a < b ? -1 : 1)))])
}
