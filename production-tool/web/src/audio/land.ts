// What a sound job brings back (features/audio-studio.clan): a take of its cue, picked; a line's check; or, for a mix and a
// list of voices, facts this browser keeps with the job. Each landing is the crew's, never a step of the person's.

import { newUlidId } from '../../../clan-store/src'
import type { AudioTake, Id, Job, ProductionDocument } from '../contracts/types'
import { landUpdate } from '../doc/store'
import type { DocumentStore } from '../doc/types'
import type { JobLocal } from '../doc/ui'
import { landingWhy } from '../jobs/landing'
import type { UiStore } from '../projects/uiStore'
import { cueName, takesOfCue } from './cues'
import { stripTags } from './words'

/** The words a job was made from, so words changed while it was made still show. The document keeps a job's first 1000
 *  characters; a longer line is read back from what was sent. */
function wordsSent(d: ProductionDocument, job: Job, cueId: Id): string {
  const kept = d.jobs[job.jobId]?.text
  if (kept && kept.length < 1000) return kept
  return (job.sound?.performed ? stripTags(job.sound.performed) : kept ?? d.audio_cues?.[cueId]?.text ?? '').slice(0, 2000)
}

/** A made sound as a new take of its cue, picked. The same file twice is one take. Undefined: nothing to land. */
export function applyCueTake(d: ProductionDocument, job: Job, cueId: Id): AudioTake | undefined {
  const out = job.outputs?.[0]
  const cue = d.audio_cues?.[cueId]
  if (!out || !cue) return undefined
  const have = takesOfCue(d, cueId).find((t) => t.asset === out.sha256)
  const words = wordsSent(d, job, cueId)
  const take: AudioTake = have ?? {
    id: newUlidId('atk'), v: 1, field_v: {}, cue_id: cueId, asset: out.sha256, duration_s: out.durationS ?? d.assets[out.sha256]?.duration_s ?? 0,
    model: job.model ?? '', performed: job.sound?.performed ?? words, words, how: 'made',
    ...(job.sound?.seed !== undefined ? { seed: job.sound.seed } : {}), ...(job.sound?.check ? { check: job.sound.check } : {}),
  }
  if (!have) d.audio_takes = { ...d.audio_takes, [take.id]: take }
  // The person asked for this one, so it plays, in place of any file put there.
  cue.pick = take.id
  delete cue.media_id
  return take
}

export function landCueTake(store: DocumentStore, job: Job, cueId: Id): Promise<unknown> {
  const d = store.get()
  const cue = d.audio_cues?.[cueId]
  if (!cue || !job.outputs?.length) return Promise.resolve()
  return landUpdate(store, (x) => { applyCueTake(x, job, cueId) }, landingWhy(store, job.jobId, `take v${takesOfCue(d, cueId).length + 1} of ${cueName(cue)}`))
}

export function landListen(store: DocumentStore, job: Job, takeId: Id): Promise<unknown> {
  const d = store.get()
  const t = d.audio_takes?.[takeId]
  const check = job.sound?.check
  if (!t || !check) return Promise.resolve()
  const cue = d.audio_cues?.[t.cue_id]
  return landUpdate(store, (x) => { const y = x.audio_takes?.[takeId]; if (y) y.check = { ok: check.ok, missed: [...check.missed], added: [...check.added] } },
    landingWhy(store, job.jobId, `the words of ${cue ? cueName(cue) : 'a line'}`))
}

const KEPT = ['mix', 'voices', 'soundPlan', 'readings', 'soundReview'] as const
/** A mix's report and files, a list of voices, or an answer of the sound help, kept with the job in this browser. */
export function keepSoundFacts(ui: Pick<UiStore, 'update'>, job: Pick<Job, 'jobId' | (typeof KEPT)[number]>) {
  const facts = Object.fromEntries(KEPT.flatMap((k) => (job[k] ? [[k, job[k]]] : []))) as Partial<JobLocal>
  if (!Object.keys(facts).length) return
  ui.update((u) => { u.jobs[job.jobId] = { ...(u.jobs[job.jobId] ?? {}) as JobLocal, ...facts } }, 'sound facts landed')
}
