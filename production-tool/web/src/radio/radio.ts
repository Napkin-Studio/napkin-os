// What the Radio card and room read of a radio ad (features/audio-studio.clan). Its cues, what each plays and how they lie in
// time are clan-store's (cuesOf, soundOf, arrangeRadio, outstanding); this adds the ad's jobs and its newest mix. Pure.

import { cuesOf, soundOf } from '../../../clan-store/src'
import type { AudioCue, DocJob, Id, ProductionDocument, Radio, Sha256 } from '../contracts/types'
import { TERMINAL_STATES } from '../contracts/types'

type Doc = ProductionDocument

/** The radio ad opened on the canvas, else the first one. */
export function openRadio(d: Doc, open: { radio?: string } | undefined): Radio | undefined {
  return (open?.radio ? d.radios?.[open.radio] : undefined) ?? Object.values(d.radios ?? {}).sort((a, b) => (a.id < b.id ? -1 : 1))[0]
}

/** Its cues, in the order they are heard. */
export const radioCues = (d: Doc, id: Id): AudioCue[] => cuesOf(d, { kind: 'radio', id })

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
