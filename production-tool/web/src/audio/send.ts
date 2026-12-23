// Making a sound (features/audio-studio.clan): a cue, a listen, a mix or a list of voices as a job, sent like every other
// job (jobs/runner.ts). What comes back lands in land.ts. One read each time; another only when the person asks again.

import type { AssetRef, AudioCue, AudioOwner, Id, JobInput, MixInput, Op, ProductionDocument, Sha256, VoiceOption, VoicesQuery } from '../contracts/types'
import { subscribeDoc } from '../doc/store'
import type { DocumentStore } from '../doc/types'
import type { UiState } from '../doc/ui'
import { mediaRef } from '../jobs/mediaRef'
import type { JobRunner } from '../jobs/runner'
import { isMoving, jobAt } from '../jobs/select'
import { resolveMediaUrl } from '../lib/media'
import type { UiStore } from '../projects/uiStore'
import type { Relay } from '../relay'
import { takesOfCue } from './cues'
import { cuesOf, sameWords, type SoundMix } from './kit'

export interface SoundDeps { doc: DocumentStore; relay: Relay; runner: Pick<JobRunner, 'submit'> }

/** The least and most a sound can be asked for (contracts/capabilities/elevenlabs.json), and what is asked when no length is
 *  set, in seconds. A sound that plays longer than its take repeats. */
const ASKED = { sfx: [0.5, 30, 2], ambience: [4, 30, 20], music: [3, 300, 30] } as const

/** A line as the voice gets it: marked up by hand, else its words with how to say them in front as one [tag]. */
export function performedOf(cue: Pick<AudioCue, 'text' | 'performed' | 'note'>): string {
  if (cue.performed?.trim()) return cue.performed.trim()
  const how = cue.note?.replace(/[[\]]/g, ' ').replace(/\s+/g, ' ').trim()
  return how ? `[${how}] ${cue.text.trim()}` : cue.text.trim()
}

/** The job a sound is made with, from the document alone. Throws in plain words when something is missing.
 *  `lengthS`: the ad's length, for music with none of its own. */
export function cueJob(d: ProductionDocument, cueId: Id, lengthS?: number): { op: Op; input: JobInput } {
  const cue = d.audio_cues?.[cueId]
  if (!cue) throw new Error('This sound is not in the project any more.')
  const text = cue.text.trim()
  if (cue.kind === 'pause') throw new Error('A pause has nothing to make.')
  if (!text) throw new Error(cue.kind === 'line' ? 'Write the line first.' : 'Say what it is first.')
  const made = takesOfCue(d, cueId).filter((t) => t.how === 'made')
  if (cue.kind === 'line') {
    const voice = cue.voice_id ? d.voices?.[cue.voice_id] : undefined
    if (!voice) throw new Error('Pick a voice first.')
    const performed = performedOf(cue)
    if (!sameWords(text, performed)) throw new Error('How it is said has other words than the line. Change one to match.')
    const lines = cuesOf(d as { audio_cues?: Record<string, AudioCue> }, cue.owner).filter((c) => c.kind === 'line' && c.text.trim())
    if (cue.owner.kind === 'video') lines.sort((a, b) => (a.at_s ?? 0) - (b.at_s ?? 0))
    const i = lines.findIndex((c) => c.id === cueId)
    const before = lines[i - 1]?.text.trim().slice(-1000)
    const after = lines[i + 1]?.text.trim().slice(0, 1000)
    return { op: 'vo', input: {
      cueId, text, performed, voice: voice.provider_voice, model: voice.model,
      ...(voice.stability !== undefined ? { stability: voice.stability } : {}),
      ...(before ? { previousText: before } : {}), ...(after ? { nextText: after } : {}),
      ...(made.some((t) => t.performed === performed) ? { again: true } : {}),
    } }
  }
  const [lo, hi, usual] = ASKED[cue.kind]
  const durationS = Math.min(hi, Math.max(lo, cue.length_s ?? (cue.kind === 'music' ? lengthS : undefined) ?? usual))
  return { op: cue.kind === 'music' ? 'music' : 'sfx', input: {
    cueId, prompt: text, durationS, ...(cue.kind === 'ambience' ? { loop: true } : {}), ...(made.some((t) => t.performed === text) ? { again: true } : {}),
  } }
}

type Jobs = Pick<UiState, 'jobs'>
/** The job making a sound now, or the last one when it did not work. */
export const cueJobId = (d: ProductionDocument, ui: Jobs, cueId: Id): string | undefined => jobAt(d, ui, (c) => c.for === 'cue' && c.cueId === cueId)
export const listenJobId = (d: ProductionDocument, ui: Jobs, takeId: Id): string | undefined => jobAt(d, ui, (c) => c.for === 'listen' && c.takeId === takeId)
export const mixJobId = (d: ProductionDocument, ui: Jobs, owner: AudioOwner): string | undefined =>
  jobAt(d, ui, (c) => c.for === 'sound_mix' && c.owner.kind === owner.kind && c.owner.id === owner.id)

/** Make a sound, or make it again. Resolves the job's id; the one already going when it is being made. */
export async function sendCue(deps: SoundDeps, ui: Jobs, cueId: Id, lengthS?: number): Promise<string> {
  const d = deps.doc.get()
  const going = cueJobId(d, ui, cueId)
  if (going && isMoving(d, going)) return going
  const { op, input } = cueJob(d, cueId, lengthS)
  return deps.runner.submit(op, input, [], { for: 'cue', cueId })
}

/** A sound's file named for the relay: one it made, by its own address; one the person brought, uploaded once. */
export async function soundRef(relay: Relay, d: Pick<ProductionDocument, 'assets'>, sha: Sha256): Promise<AssetRef> {
  const a = d.assets[sha]
  if (a && a.origin !== 'uploaded') {
    const url = await resolveMediaUrl(a)
    if (url) return { sha256: sha, url, mime: a.mime }
  }
  return mediaRef(relay, sha, d)
}

/** Have a made line listened to and its words checked. A small job of its own: only when the person asks for it. */
export async function sendListen(deps: SoundDeps, ui: Jobs, takeId: Id): Promise<string> {
  const d = deps.doc.get()
  const t = d.audio_takes?.[takeId]
  if (!t) throw new Error('This take is not in the project any more.')
  const going = listenJobId(d, ui, takeId)
  if (going && isMoving(d, going)) return going
  const input: JobInput = { cueId: t.cue_id, text: t.words, audio: await soundRef(deps.relay, d, t.asset), durationS: Math.max(0.5, t.duration_s) }
  return deps.runner.submit('listen', input, [], { for: 'listen', takeId })
}

/** An ad's sound as the relay takes it: each layer's hash turned into a file it can fetch, each file named once. */
export async function mixInput(relay: Relay, d: Pick<ProductionDocument, 'assets'>, mix: SoundMix): Promise<MixInput> {
  const refs = new Map<string, Promise<AssetRef>>()
  const ref = (sha: Sha256) => { let p = refs.get(sha); if (!p) refs.set(sha, p = soundRef(relay, d, sha)); return p }
  return { ...mix, layers: await Promise.all(mix.layers.map(async (l) => ({ ...l, asset: await ref(l.asset) }))) }
}

/** Mix an ad's sound into its files and measure it. `lengthS`: exactly this long. */
export async function sendMix(deps: SoundDeps, ui: Jobs, owner: AudioOwner, mix: SoundMix, opts: { lengthS?: number; stems?: boolean } = {}): Promise<string> {
  const d = deps.doc.get()
  if (!mix.layers.length) throw new Error('There is no sound to mix yet.')
  const going = mixJobId(d, ui, owner)
  if (going && isMoving(d, going)) return going
  const input: JobInput = { mix: await mixInput(deps.relay, d, mix), ...(opts.lengthS ? { lengthS: opts.lengthS } : {}), ...(opts.stems ? { stems: true } : {}) }
  return deps.runner.submit('audio_mix', input, [], { for: 'sound_mix', owner })
}

/** Ask for voices to pick from, or add one of the library's (free). The list comes back on the job (JobLocal.voices). */
export const sendVoices = (deps: Pick<SoundDeps, 'runner'>, q: VoicesQuery): Promise<string> => deps.runner.submit('voices', { voices: q }, [], { for: 'voices' })

/** The plain list of ready voices this browser already asked for, as its job. */
export const listHere = (jobs: UiState['jobs']): string | null =>
  Object.keys(jobs).reverse().find((id) => { const q = jobs[id].request?.input.voices; return !!jobs[id].voices && q?.from === 'own' && !q.search && !q.page }) ?? null

/** Add one of the library's voices to the agency's, and wait for the id it is given there. */
export async function addFromLibrary(deps: Pick<SoundDeps, 'doc' | 'runner'> & { ui: UiStore }, v: VoiceOption): Promise<VoiceOption> {
  const jobId = await sendVoices(deps, { from: 'add', voiceId: v.id, ...(v.ownerId ? { ownerId: v.ownerId } : {}), name: v.name })
  return new Promise((resolve, reject) => {
    const stops: (() => void)[] = []
    const look = () => {
      const got = deps.ui.get().jobs[jobId]?.voices
      const job = deps.doc.get().jobs[jobId]
      if (!got && !(job && ['failed', 'cancelled', 'uncertain'].includes(job.state))) return false
      for (const s of stops) s()
      if (got?.items[0]) resolve(got.items[0])
      else reject(new Error(job?.error?.message ?? `${v.name} could not be added. Try another voice.`))
      return true
    }
    if (look()) return
    stops.push(deps.ui.subscribe(look), subscribeDoc(deps.doc)(look))
  })
}
