// A track under the film (features/pt-media-inputs.clan, part 3; mock 08): an Audio file linked into a Film as a track
// plays under it in the Edit room's preview and in the rendered ad, from its start (link.start_s) at one level
// (link.gain_db), mixed with the clips' own sound. No ducking yet: audio-mix adds it with the same names. The link is
// the one record: unlinking takes the track out of the film. A script, storyboard or film with a track is timed to it
// (timingTrack): its length is the target the shot plan and the cut aim for.

import type { TrackSource } from '../../../clan-store/src'
import type { Id, Link, MediaFile, ProductionDocument } from '../contracts/types'
import { currentRender, rendersOf, scriptOfStoryboard, storyboardOfVideo, videoOfStoryboard } from '../model/selectors'
import { isMoving, jobAt } from '../jobs/select'
import type { UiState } from '../doc/ui'
import { updateDoc } from '../doc/store'
import type { DocumentStore } from '../doc/types'

/** The level slider's range (mock 08: −30 to +6 dB); the contract takes −40 to +12. */
export const LEVEL_MIN = -30
export const LEVEL_MAX = 6
/** The start's step, in seconds (the Booth's − and +). */
export const START_STEP = 0.5

export interface FilmTrack {
  linkId: Id
  mediaId: Id
  /** 1 for the first linked: Track 1, Track 2… */
  n: number
  title: string
  fileName: string
  sha: string
  durationS: number
  startS: number
  gainDb: number
  levels?: number[]
  words?: string
}

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

const audioOf = (d: ProductionDocument, l: Link): MediaFile | undefined => {
  const m = l.from.kind === 'media' ? d.media?.[l.from.id] : undefined
  return m?.kind === 'audio' ? m : undefined
}

/** The track links into a node, oldest first (link ids are time-ordered). One the person said something of (its `about`,
 *  features/audio-inputs.clan) is a sound to place in the ad, not one that plays under all of it: the Sound tab has it. */
function trackLinks(d: ProductionDocument, kind: Link['to']['kind'], id: Id | undefined): Link[] {
  if (!id) return []
  return Object.values(d.links ?? {}).filter((l) => l.role === 'track' && l.to.kind === kind && l.to.id === id && !l.about && !!audioOf(d, l)).sort(byId)
}

/** The audio files linked into a Film as tracks, in lane order (the first linked is Track 1). */
export function filmTracks(d: ProductionDocument, videoId: Id | undefined): FilmTrack[] {
  return trackLinks(d, 'video', videoId).map((l, i) => {
    const m = audioOf(d, l)!
    return {
      linkId: l.id, mediaId: m.id, n: i + 1, title: m.title, fileName: m.file_name, sha: m.asset, durationS: m.duration_s,
      startS: l.start_s ?? 0, gainDb: l.gain_db ?? 0,
      ...(m.levels?.length ? { levels: m.levels } : {}), ...(m.words?.text ? { words: m.words.text } : {}),
    }
  })
}

/** The film's tracks as clan-store compileTimeline reads them. */
export function trackSources(d: ProductionDocument, videoId: Id | undefined): TrackSource[] {
  return filmTracks(d, videoId).map((t) => ({ link_id: t.linkId, media_id: t.mediaId, sha256: t.sha, duration_s: t.durationS, start_s: t.startS, gain_db: t.gainDb }))
}

/** The track a film is timed to: one linked into its script, else its storyboard, else the film's Track 1. */
export function timingTrack(d: ProductionDocument, at: { storyboardId?: Id; videoId?: Id }): { mediaId: Id; title: string; fileName: string; durationS: number; on: 'script' | 'storyboard' | 'video' } | undefined {
  const sb = at.storyboardId ? d.storyboards[at.storyboardId] : storyboardOfVideo(d, at.videoId)
  const script = sb ? scriptOfStoryboard(d, sb.id) : undefined
  const videoId = at.videoId ?? (sb ? videoOfStoryboard(d, sb.id)?.id : undefined)
  for (const [kind, id] of [['script', script?.id], ['storyboard', sb?.id], ['video', videoId]] as const) {
    const l = trackLinks(d, kind, id)[0]
    const m = l && audioOf(d, l)
    if (m && m.duration_s > 0) return { mediaId: m.id, title: m.title, fileName: m.file_name, durationS: m.duration_s, on: kind }
  }
  return undefined
}

/** A track's length as a film's target: whole seconds, never shorter than the track (20.3 s is 21 s), 1 to 600. */
export const targetOfTrack = (durationS: number) => Math.min(600, Math.max(1, Math.ceil(durationS - 0.05)))

/** The target a film aims for when a track times it, else undefined (the person's own target stands). */
export function trackTarget(d: ProductionDocument, at: { storyboardId?: Id; videoId?: Id }): number | undefined {
  const t = timingTrack(d, at)
  return t ? targetOfTrack(t.durationS) : undefined
}

/** A level in words: "−6 dB", "0 dB", "+3 dB". */
export function dbWords(db: number): string {
  const v = Math.round(db)
  return v === 0 ? '0 dB' : v < 0 ? `−${-v} dB` : `+${v} dB`
}

/** A start in seconds, in words: "0.5 s". */
export const secWords = (s: number) => `${(Math.round(s * 10) / 10).toFixed(1)} s`

/** A level as a linear gain for the preview (an audio element plays at most 1). */
export const gainOf = (db: number) => Math.min(1, 10 ** (db / 20))

/** What a lane says of its track: "vo-take.mp3 · from 0:00.5" or "music-bed.mp3 · first 16 s of 48". */
export function laneWords(t: Pick<FilmTrack, 'fileName' | 'startS' | 'durationS'>, playsS: number): string {
  const from = t.startS > 0 ? ` · from 0:${t.startS.toFixed(1).padStart(4, '0')}` : ''
  const cut = playsS < t.durationS - 0.05 ? ` · first ${Math.round(playsS * 10) / 10} s of ${Math.round(t.durationS * 10) / 10}` : ''
  return `${t.fileName}${from}${cut}`
}

const clampLevel = (db: number) => Math.min(LEVEL_MAX, Math.max(LEVEL_MIN, Math.round(db)))
const clampStart = (s: number) => Math.min(600, Math.max(0, Math.round(s * 10) / 10))

/** Set a track's level (one undo step; History: "set vo-take.mp3 under the film to −6 dB"). */
export function setTrackLevel(store: DocumentStore, linkId: Id, db: number): Promise<unknown> {
  const v = clampLevel(db)
  const name = fileOf(store.get(), linkId)
  return updateDoc(store, (d) => {
    const l = d.links[linkId]
    if (!l || l.role !== 'track') return
    if (v === 0) delete l.gain_db
    else l.gain_db = v
  }, `set ${name} under the film to ${dbWords(v)}`)
}

/** Move where a track starts under the film (one undo step; History: "start vo-take.mp3 at 0.5 s under the film"). */
export function setTrackStart(store: DocumentStore, linkId: Id, s: number): Promise<unknown> {
  const v = clampStart(s)
  const name = fileOf(store.get(), linkId)
  return updateDoc(store, (d) => {
    const l = d.links[linkId]
    if (!l || l.role !== 'track') return
    if (v === 0) delete l.start_s
    else l.start_s = v
  }, `start ${name} at ${secWords(v)} under the film`)
}

/** Take a track out of the film: its link goes, so it no longer plays under it or times it (one undo step). */
export function removeTrack(store: DocumentStore, linkId: Id): Promise<unknown> {
  const name = fileOf(store.get(), linkId)
  return updateDoc(store, (d) => { delete d.links[linkId] }, `take ${name} out of the film`)
}

function fileOf(d: ProductionDocument, linkId: Id): string {
  const l = d.links[linkId]
  const m = l ? audioOf(d, l) : undefined
  return m ? `“${m.file_name}”` : 'a track'
}

/** Where a track stands against the renders (mock 10, Track level): mixing now, in the current render, the last mix
 *  failed, or not in a render yet. "done" needs the current render's inputs to hold its file, and, where this browser
 *  kept the request, the same start and level. */
export type TrackRender = { state: 'busy' } | { state: 'done'; version: number } | { state: 'failed' } | { state: 'none' }

export function trackRender(d: ProductionDocument, ui: Pick<UiState, 'jobs'>, videoId: Id, t: { sha256: string; startS: number; gainDb: number }): TrackRender {
  const last = jobAt(d, ui, (c) => c.for === 'stitch' && (c.videoId ?? videoId) === videoId)
  if (last && isMoving(d, last)) return { state: 'busy' }
  if (last && d.jobs[last]?.state === 'failed') return { state: 'failed' }
  const r = currentRender(d, videoId)
  const job = r ? d.jobs[r.job_id] : undefined
  if (!r || !job?.input_hashes?.includes(t.sha256)) return { state: 'none' }
  const sent = (ui.jobs[r.job_id]?.request?.input as { timeline?: { tracks?: { asset: { sha256: string }; startS: number; gainDb: number }[] } } | undefined)?.timeline?.tracks
  if (sent && !sent.some((x) => x.asset.sha256 === t.sha256 && Math.abs(x.startS - t.startS) < 0.01 && Math.abs(x.gainDb - t.gainDb) < 0.5)) return { state: 'none' }
  return { state: 'done', version: r.version ?? rendersOf(d, videoId).length }
}
