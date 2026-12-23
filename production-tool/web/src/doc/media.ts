// Video and audio files as inputs on the canvas (features/pt-media-inputs.clan, part 1; behind config flags.mediaInputs).
// An .mp4 (H.264), .mp3, .wav or .m4a dropped on the canvas or picked in the Upload tab becomes a media[media_…] entity and
// a Video file or Audio file node. Its length (and a video's size and poster, an audio file's waveform) is measured here in
// the browser as it is added; then one `read` job (Nell, relay mediaread.py) reads it once: a video gets 6 stills and a
// card from one Claude look, an audio file only its length. An audio file linked to be read or copied is sent to ElevenLabs
// once, the person's own choice, to be written down (features/audio-inputs.clan; heard.ts); words the person types always win.
// Linked, a media file goes to jobs as its card and words (jobs/context.ts), a video's stills as pictures Claude may add
// (jobs/select.ts offeredFrames). Sending the file itself to a model that takes it is part 2.

import type { DocAsset, Heard, Id, InputMime, Job, MediaFile, MediaHeard, MediaKind, Mime, ProductionDocument, Sha256 } from '../contracts/types'
import { namesOf } from './heard'
import { landUpdate, systemUpdate, updateDoc } from './store'
import type { DocumentStore, WriteWhy } from './types'
import type { CanvasAdapter, CanvasElement, Pt } from '../canvas/core/canvasAdapter'
import { getBlob, putBlob, putBlobAs } from '../lib/blobs'
import { newId } from '../lib/ulid'
import type { Relay } from '../relay'
import type { JobRunner } from '../jobs/runner'
import { HEARD_BY } from '../model/purpose'
import { posterAsset, videoPoster } from '../lib/videoPoster'

/** The largest file the relay takes (relay-api UploadRequest.bytes: 32 MiB). */
export const MEDIA_MAX_BYTES = 32 * 1024 * 1024
/** What the Upload tab takes besides pictures and documents, with flags.mediaInputs on. */
export const MEDIA_ACCEPT = 'video/mp4,.mp4,audio/mpeg,.mp3,audio/wav,.wav,audio/mp4,.m4a'
/** The cards on the canvas (mock pt-media-inputs-v1 02). */
export const VIDEO_CARD = { w: 340, h: 262 } as const
export const AUDIO_CARD = { w: 340, h: 210 } as const
/** The waveform's steps (document.schema media.levels maxItems). */
export const LEVELS = 96
/** What the card keeps (document.schema media.card, media.words). */
export const CARD_MAX = 600
export const WORDS_MAX = 4000

const VIDEO_MIME: Record<string, Mime> = { mp4: 'video/mp4' }
const AUDIO_MIME: Record<string, Mime> = { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4' }
const AUDIO_TYPES: Record<string, Mime> = { 'audio/mpeg': 'audio/mpeg', 'audio/mp3': 'audio/mpeg', 'audio/wav': 'audio/wav', 'audio/x-wav': 'audio/wav', 'audio/wave': 'audio/wav', 'audio/mp4': 'audio/mp4', 'audio/x-m4a': 'audio/mp4', 'audio/m4a': 'audio/mp4' }
/** Video and audio the tool refuses with words (a .mov, a webm; flac, ogg). */
const OTHER_VIDEO = /\.(mov|m4v|webm|mkv|avi|wmv|hevc|3gp)$/i
const OTHER_AUDIO = /\.(flac|ogg|oga|opus|aac|aiff?|wma|amr)$/i

const ext = (name: string) => (/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] ?? '').toLowerCase()

/** A video or audio file the tool takes, by its name or type: its kind and the mime it is kept as. Null: not one it takes. */
export function mediaFileKind(f: Pick<File, 'name' | 'type'>): { kind: MediaKind; mime: Mime } | null {
  const e = ext(f.name ?? '')
  if (VIDEO_MIME[e] || (f.type === 'video/mp4' && !OTHER_VIDEO.test(f.name ?? ''))) return { kind: 'video', mime: 'video/mp4' }
  if (AUDIO_MIME[e]) return { kind: 'audio', mime: AUDIO_MIME[e] }
  if (AUDIO_TYPES[f.type] && !OTHER_AUDIO.test(f.name ?? '')) return { kind: 'audio', mime: AUDIO_TYPES[f.type] }
  return null
}

/** Is it a video or audio file at all (taken, or refused with words)? */
export const isMediaLike = (f: Pick<File, 'name' | 'type'>) =>
  !!mediaFileKind(f) || /^(video|audio)\//.test(f.type ?? '') || OTHER_VIDEO.test(f.name ?? '') || OTHER_AUDIO.test(f.name ?? '')

/** The video and audio files among dropped or picked ones, those to be refused included (they are told why). */
export const mediaFiles = (files: Iterable<File> | null | undefined): File[] => [...(files ?? [])].filter(isMediaLike)

/** Why a file is not added, as the drop sheet says it (mock 09): a short tag and the words. */
export interface MediaRefusal { name: string; tag: string; why: string; size?: string }

/** Why a file cannot be added before it is opened; undefined: it can be tried. */
export function mediaRefusal(f: Pick<File, 'name' | 'type' | 'size'>): MediaRefusal | undefined {
  const name = f.name || 'This file'
  const taken = mediaFileKind(f)
  if (!taken) {
    if (OTHER_AUDIO.test(name) || /^audio\//.test(f.type ?? '')) return { name, tag: (ext(name) || 'audio').toUpperCase().slice(0, 4), why: 'Audio goes in as MP3, WAV or M4A. Export it as one of those.' }
    return { name, tag: (ext(name) || 'video').toUpperCase().slice(0, 4), why: 'Production takes MP4 (H.264). Export it as an MP4 under 32 MB.' }
  }
  if (f.size > MEDIA_MAX_BYTES) {
    return { name, tag: 'MB', size: `${(f.size / 1024 / 1024).toFixed(1)} MB`, why: taken.kind === 'video' ? 'Over 32 MB. Trim it, or export it smaller.' : 'Over 32 MB. Export it smaller (an MP3 is much smaller than a WAV).' }
  }
  return undefined
}

/** Refused after it was opened: this browser could not play it. */
export const unplayable = (name: string, kind: MediaKind): MediaRefusal => (kind === 'video'
  ? { name, tag: '?', why: "This browser can't play it (likely HEVC). Export it as an H.264 MP4." }
  : { name, tag: '?', why: "This browser can't play it. Export it as an MP3, WAV or M4A." })

/** "run-ref" from "run-ref.mp4". */
export function mediaTitle(fileName: string): string {
  const t = fileName.replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim()
  return (t || 'Media file').slice(0, 120)
}

/** What a file measures as it is added: its length, a video's size and poster, an audio file's waveform. */
export interface MediaProbe { durationS: number; w?: number; h?: number; poster?: { blob: Blob; w: number; h: number }; levels?: number[] }

/** Loudness in `n` even steps (0-100, the loudest 100) from decoded samples. */
export function levelsOf(samples: Float32Array, n = LEVELS): number[] {
  if (!samples.length) return []
  const step = Math.max(1, Math.floor(samples.length / n))
  const rms: number[] = []
  for (let i = 0; i < n && i * step < samples.length; i++) {
    let sum = 0
    const end = Math.min(samples.length, (i + 1) * step)
    for (let j = i * step; j < end; j++) sum += samples[j] * samples[j]
    rms.push(Math.sqrt(sum / Math.max(1, end - i * step)))
  }
  const top = Math.max(...rms, 1e-6)
  return rms.map((r) => Math.max(0, Math.min(100, Math.round((r / top) * 100))))
}

/** Where the sound is: the first and last steps above a whisper, as times, and the quiet gaps between ("two pauses"). */
export function soundSpan(levels: readonly number[], durationS: number): { fromS: number; toS: number; pauses: number } | undefined {
  if (!levels.length || !durationS) return undefined
  const loud = (v: number) => v >= 8
  const first = levels.findIndex(loud)
  if (first < 0) return undefined
  let last = levels.length - 1
  while (last > first && !loud(levels[last])) last--
  const at = (i: number) => Math.round(((i / levels.length) * durationS) * 10) / 10
  let pauses = 0
  let quiet = 0
  for (let i = first; i <= last; i++) {
    if (!loud(levels[i])) quiet++
    else { if (quiet >= 2) pauses++; quiet = 0 }
  }
  return { fromS: at(first), toS: at(last + 1), pauses }
}

const withTimeout = <T,>(p: Promise<T>, ms: number, why: string) => Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(why)), ms))])

/** Open the file in this browser: its length and size, a video's poster, an audio file's waveform. Throws when it cannot
 *  be played here (a video in HEVC, a broken file). */
export async function probeMedia(file: Blob, kind: MediaKind): Promise<MediaProbe> {
  const url = URL.createObjectURL(file)
  const el = document.createElement(kind === 'video' ? 'video' : 'audio') as HTMLVideoElement
  el.preload = 'metadata'
  el.muted = true
  el.src = url
  try {
    await withTimeout(new Promise<void>((resolve, reject) => {
      el.onloadedmetadata = () => resolve()
      el.onerror = () => reject(new Error('it could not be opened'))
    }), 15_000, 'it took too long to open')
    const durationS = Number.isFinite(el.duration) ? Math.round(el.duration * 1000) / 1000 : 0
    if (!durationS) throw new Error('it has no length')
    if (kind === 'video') {
      if (!el.videoWidth || !el.videoHeight) throw new Error('its picture could not be decoded')
      const poster = await videoPoster(file).catch(() => undefined)
      return { durationS, w: el.videoWidth, h: el.videoHeight, ...(poster ? { poster } : {}) }
    }
    const levels = await decodeLevels(file).catch(() => undefined)
    return { durationS, ...(levels?.length ? { levels } : {}) }
  } finally {
    URL.revokeObjectURL(url)
    el.removeAttribute('src')
  }
}

async function decodeLevels(file: Blob): Promise<number[]> {
  const Ctx = (window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
    ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctx) return []
  const ctx = new Ctx()
  try {
    const buf = await ctx.decodeAudioData(await file.arrayBuffer())
    return levelsOf(buf.getChannelData(0))
  } finally {
    void ctx.close?.()
  }
}

/** The canvas element that stands for a media node, if `e` is one. */
export function mediaOfElement(e: CanvasElement | undefined): Id | null {
  const c = e?.customData as { kind?: unknown; id?: unknown } | undefined
  return !e?.isDeleted && c?.kind === 'media' && typeof c.id === 'string' ? c.id : null
}

/** The latest read job of a media file. */
export function readJobOf(d: Pick<ProductionDocument, 'jobs'>, id: Id) {
  return Object.values(d.jobs ?? {}).filter((j) => j.op === 'read' && j.node?.kind === 'media' && j.node.id === id).sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0]
}

/** How a file's read stands, as its card says it (mock 02, 03, 04): "Reading…", "Read · 6 stills", "Not read: <why>";
 *  an audio file: "Being written down…", "Written down · 2 people speak", "No words yet · Claude can't hear it", "Words typed · 21 words", "No words: music or sound". */
export function mediaLine(d: Pick<ProductionDocument, 'media' | 'jobs'>, id: Id): { text: string; tone: 'busy' | 'ok' | 'warn' | 'failed' } {
  const m = d.media?.[id]
  if (!m) return { text: '', tone: 'ok' }
  if (m.read.state === 'failed') {
    const job = readJobOf(d, id)
    if (hearingOf(d, id)) return { text: `Not written down · ${job?.error?.message ?? NOT_WRITTEN}`, tone: 'failed' }
    return { text: `Not read · ${job?.error?.message ?? 'Nell could not read it.'}`, tone: 'failed' }
  }
  if (m.kind === 'video') {
    if (m.read.state === 'reading' || m.read.state === 'unread') return { text: 'Reading…', tone: 'busy' }
    const n = m.stills?.length ?? 0
    return { text: n ? `Read · ${n} ${n === 1 ? 'still' : 'stills'}` : 'Read', tone: 'ok' }
  }
  if (hearingOf(d, id) === 'busy') return { text: 'Being written down…', tone: 'busy' }
  if (m.heard) {
    const left = m.heard.check?.length ?? 0
    return left ? { text: `Written down · ${left} ${left === 1 ? 'name' : 'names'} to check`, tone: 'warn' } : { text: m.heard.speakers ? `Written down · ${m.heard.speakers} ${m.heard.speakers === 1 ? 'person speaks' : 'people speak'}` : 'Written down · no one speaks', tone: 'ok' }
  }
  if (m.words?.text?.trim()) {
    const n = wordCount(m.words.text)
    return { text: `Words typed · ${n} ${n === 1 ? 'word' : 'words'}`, tone: 'ok' }
  }
  if (m.has_speech === false) return { text: 'No words · music or sound', tone: 'ok' }
  return { text: "No words yet · Claude can't hear it", tone: 'warn' }
}

export const wordCount = (t: string) => t.trim().split(/\s+/).filter(Boolean).length

/** "0:12": a length on a card. */
export const clock = (s: number) => `${Math.floor(Math.max(0, s) / 60)}:${String(Math.floor(Math.max(0, s) % 60)).padStart(2, '0')}`

/** The hint at the foot of a card: what linking it does. */
export function mediaHint(m: Pick<MediaFile, 'kind'>, sound = false): string {
  return m.kind === 'video' ? 'Link it to what it should inform, or a shot to move like it' : sound ? 'Link it, and say whether to read it, make the ad like it, or put it in' : 'Link it to a Film as a track, or a shot as a voice'
}

/** Does this audio file still ask whether it has words that matter (mock 04)? Never once answered or put off, never once it
 *  has words, never blocking a job. */
export const asksForWords = (m: MediaFile | undefined) => !!m && m.kind === 'audio' && !m.asked && m.has_speech === undefined && !m.words?.text?.trim() && !m.heard

export interface MediaDeps {
  doc: DocumentStore
  relay: Relay
  runner: Pick<JobRunner, 'submit'>
  /** Opens the file in this browser (tests pass their own). */
  probe?: (file: Blob, kind: MediaKind) => Promise<MediaProbe>
}

/** A refusal thrown by addMedia. */
export class MediaRefused extends Error {
  readonly refusal: MediaRefusal
  constructor(refusal: MediaRefusal) {
    super(`${refusal.name}: ${refusal.why}`)
    this.refusal = refusal
  }
}

/**
 * Add one video or audio file: opened here (its length and look), its bytes kept by hash, its asset and media entity
 * written (one system write: the person's step is the node on the canvas), then uploaded and read once by Nell. Resolves
 * the media id and the read job's, or throws a MediaRefused.
 */
export async function addMedia(deps: MediaDeps, file: File): Promise<{ id: Id; jobId?: string }> {
  const refused = mediaRefusal(file)
  if (refused) throw new MediaRefused(refused)
  const { kind, mime } = mediaFileKind(file)!
  const name = (file.name || `${kind === 'video' ? 'video.mp4' : 'audio.mp3'}`).slice(0, 200)
  const blob = file.type === mime ? file : new Blob([file], { type: mime })
  let probe: MediaProbe
  try {
    probe = await (deps.probe ?? probeMedia)(blob, kind)
  } catch {
    throw new MediaRefused(unplayable(name, kind))
  }
  const sha = await putBlob(blob) as Sha256
  const posterSha = probe.poster ? await putBlob(probe.poster.blob) as Sha256 : undefined
  const id = newId('media')
  const title = mediaTitle(name)
  await systemUpdate(deps.doc, (d) => {
    const asset: DocAsset = {
      sha256: sha, kind, mime, bytes: blob.size, duration_s: probe.durationS, origin: 'uploaded', rights: 'unknown',
      ...(probe.w ? { w: probe.w } : {}), ...(probe.h ? { h: probe.h } : {}),
    }
    if (posterSha && probe.poster) {
      d.assets[posterSha] ??= posterAsset(asset, posterSha, probe.poster.blob.size, probe.poster.w, probe.poster.h)
      asset.poster = posterSha
    }
    d.assets[sha] ??= asset
    d.media ??= {}
    d.media[id] = {
      id, v: 1, field_v: {}, kind, title, file_name: name, asset: sha, duration_s: probe.durationS,
      ...(probe.levels?.length ? { levels: probe.levels.slice(0, LEVELS) } : {}),
      read: { state: 'reading' },
    }
  }, `add the ${kind} file “${name}”`, kind === 'video' ? 'a video file: Nell reads it once, 6 stills and a card' : 'an audio file: its length is read; nothing is sent to be written down until the person asks')
  try {
    return { id, jobId: await readMedia(deps, id) }
  } catch (e) {
    await mediaReadFailed(deps.doc, id)
    throw e
  }
}

/** Send a media file to be read (once per file: the relay answers a file it read before from what it kept, free). The bytes
 *  go up first, as a document's do. Resolves the read job's id. */
export async function readMedia(deps: Pick<MediaDeps, 'doc' | 'relay' | 'runner'>, id: Id, hear = false): Promise<string> {
  const d = deps.doc.get()
  const m = d.media?.[id]
  if (!m) throw new Error('That file is no longer here.')
  const blob = await getBlob(m.asset)
  if (!blob) throw new Error('This browser no longer has the file. Add it again.')
  const mime = d.assets[m.asset]?.mime ?? (m.kind === 'video' ? 'video/mp4' : 'audio/mpeg')
  const up = await deps.relay.upload(blob, mime as InputMime)
  if (m.read.state !== 'reading') await systemUpdate(deps.doc, (x) => { const y = x.media?.[id]; if (y) y.read = { state: 'reading' } }, hear ? `send “${m.file_name}” to be written down` : `read “${m.file_name}” again`)
  return deps.runner.submit('read', {
    media: [{
      id, kind: m.kind, asset: { sha256: up.sha256 as Sha256, url: up.url, mime: mime as Mime }, fileName: m.file_name, title: m.title, durationS: m.duration_s,
      ...(m.has_speech !== undefined ? { hasSpeech: m.has_speech } : {}), ...(m.words?.text?.trim() ? { words: m.words.text.trim() } : {}),
      ...(hear ? { hear: { names: namesOf(d) } } : {}),
    }],
  }, [], { for: 'media_read', mediaId: id, ...(hear ? { hear } : {}) })
}

// ── written down by ElevenLabs (features/audio-inputs.clan) ──

/** The longest recording that is written down (relay/hearing.py HEAR_MAX_S). */
export const HEAR_MAX_S = 3600
export const TOO_LONG = 'Over an hour long, so it cannot be written down. Cut it into parts, or type its words.'
const NOT_WRITTEN = 'It could not be written down.'

/** Whether a file was sent to be written down and is not yet, by its latest read: still busy, or it failed. */
export function hearingOf(d: Pick<ProductionDocument, 'media' | 'jobs'>, id: Id): 'busy' | 'failed' | undefined {
  const state = d.media?.[id]?.read.state
  if ((state !== 'reading' && state !== 'failed') || !readJobOf(d, id)?.inputs?.some((r) => r.used_as === HEARD_BY)) return undefined
  return state === 'reading' ? 'busy' : 'failed'
}

/** Does linking this file for `role` send it to be written down? An audio file to be read or copied, once. */
export const isHeardFor = (m: MediaFile | undefined, role: string): boolean => !!m && m.kind === 'audio' && !m.heard && (role === 'input' || role === 'like')

/** Send a recording to ElevenLabs to be written down: the person's own choice, said on screen where they make it. Once per
 *  file: nothing goes when it is there already or on its way. A send that did not work is said on its card. */
export async function hearMedia(deps: Pick<MediaDeps, 'doc' | 'relay' | 'runner'>, id: Id): Promise<void> {
  const d = deps.doc.get()
  const m = d.media?.[id]
  if (!isHeardFor(m, 'input') || hearingOf(d, id) === 'busy') return
  if (m!.duration_s > HEAR_MAX_S) throw new Error(TOO_LONG)
  try {
    await readMedia(deps, id, true)
  } catch (e) {
    await mediaReadFailed(deps.doc, id)
    throw e
  }
}

/** A person's change to what was written down (heard.ts correctTurn, checkName). One undo step. */
export async function saveHeard(store: DocumentStore, id: Id, change: (h: MediaHeard) => MediaHeard | null, what: string): Promise<void> {
  const h = store.get().media?.[id]?.heard
  if (!h || !change(h)) return
  await updateDoc(store, (d) => {
    const m = d.media?.[id]
    const next = m?.heard && change(m.heard)
    if (m && next) m.heard = next
  }, what)
}

/** A read that did not work: the card says so ("Not read · …"); its words and length still go with jobs. */
export async function mediaReadFailed(store: DocumentStore, id: Id): Promise<void> {
  const m = store.get().media?.[id]
  if (!m || m.read.state === 'failed') return
  await systemUpdate(store, (d) => {
    const x = d.media?.[id]
    if (x) x.read = { state: 'failed' }
  }, `“${m.file_name}” was not read`)
}

/** Save the words in a file (the person's; they win over anything else said of it): has_speech true, asked. One undo step. */
export async function saveWords(store: DocumentStore, id: Id, text: string): Promise<void> {
  const words = text.replace(/\s+/g, ' ').trim().slice(0, WORDS_MAX)
  await updateDoc(store, (d) => {
    const m = d.media?.[id]
    if (!m) return
    if (words) { m.words = { text: words }; m.has_speech = true } else delete m.words
    m.asked = true
  }, words ? `type the words of “${store.get().media?.[id]?.file_name ?? 'a file'}”` : 'clear the words of a file')
}

/** The person's answer to "Are there words in it that matter?": no (music or sound), or later. Never blocks a job. */
export async function answerWords(store: DocumentStore, id: Id, answer: 'none' | 'later'): Promise<void> {
  await updateDoc(store, (d) => {
    const m = d.media?.[id]
    if (!m) return
    m.asked = true
    if (answer === 'none') { m.has_speech = false; delete m.words }
  }, answer === 'none' ? 'say a file has no words: music or sound' : 'leave the words of a file for later')
}

/** What a media read landed (op read with input.media): a video's stills (fetched into this browser) and card, state read. */
export function applyMediaRead(d: ProductionDocument, mediaId: Id, read: { stills: { sha: Sha256; atS: number; asset?: DocAsset }[]; card?: string; durationS?: number; heard?: Heard; names?: string[]; jobId?: string }): boolean {
  const m = d.media?.[mediaId]
  if (!m) return false
  for (const s of read.stills) if (s.asset) d.assets[s.sha] ??= s.asset
  if (m.kind === 'video') {
    const stills = read.stills.slice(0, 6).map((s) => ({ asset: s.sha, at_s: Math.max(0, Math.round(s.atS * 100) / 100) }))
    if (stills.length) m.stills = stills
    const card = read.card?.replace(/\s+/g, ' ').trim().slice(0, CARD_MAX)
    if (card) m.card = { text: card }
  }
  // Words a person put right are never written over.
  if (m.kind === 'audio' && read.heard && !m.heard?.corrected) m.heard = { ...read.heard, ...(read.names?.length ? { names: read.names } : {}) }
  // The read a file gets as it is added can land while the recording is still being written down.
  if (read.jobId && hearingOf(d, mediaId) === 'busy' && readJobOf(d, mediaId)?.id !== read.jobId) return true
  m.read = { state: 'read' }
  return true
}

/** Put a media node's card on the canvas (the person's one undo step), centred on `at` or in the middle of the view. An
 *  existing card for it is returned as it is. */
export function placeMedia(canvas: CanvasAdapter, id: Id, kind: MediaKind, at?: Pt, select = true): CanvasElement {
  const there = canvas.elements().find((e) => mediaOfElement(e) === id)
  if (there) return there
  const size = kind === 'video' ? VIDEO_CARD : AUDIO_CARD
  const v = canvas.visibleBounds()
  const c = at ?? { x: (v.minX + v.maxX) / 2, y: (v.minY + v.maxY) / 2 }
  const el = canvas.node({ x: Math.round(c.x - size.w / 2), y: Math.round(c.y - size.h / 2), width: size.w, height: size.h, customData: { kind: 'media', id } })
  canvas.transact((all) => [...all, el], { undoable: true })
  const placed = canvas.elements().find((e) => e.id === el.id) ?? el
  if (select) canvas.select([placed.id])
  return placed
}

/** Add media files and their nodes, side by side from `at`: what was added (with each node's element) and what was refused. */
export async function addMediaFiles(deps: MediaDeps & { canvas?: CanvasAdapter }, files: readonly File[], at?: Pt): Promise<{ ids: Id[]; els: CanvasElement[]; added: string[]; refused: MediaRefusal[] }> {
  const ids: Id[] = []
  const els: CanvasElement[] = []
  const added: string[] = []
  const refused: MediaRefusal[] = []
  let x = at?.x
  for (const f of files) {
    try {
      const { id } = await addMedia(deps, f)
      ids.push(id)
      added.push(f.name)
      const m = deps.doc.get().media?.[id]
      if (deps.canvas && m) {
        const size = m.kind === 'video' ? VIDEO_CARD : AUDIO_CARD
        const el = placeMedia(deps.canvas, id, m.kind, at && x !== undefined ? { x: x + size.w / 2, y: at.y } : undefined, false)
        els.push(el)
        if (x !== undefined) x += size.w + 32
      }
    } catch (e) {
      refused.push(e instanceof MediaRefused ? e.refusal : { name: f.name, tag: '!', why: e instanceof Error ? e.message : String(e) })
    }
  }
  return { ids, els, added, refused }
}

/** Fetch a media read's stills into this browser (as a job's outputs are) and land them with its card: one landing by the
 *  crew, never anyone's undo step. A still that cannot be fetched is left out; the read still lands. */
export async function landMediaRead(store: DocumentStore, relay: Pick<Relay, 'fetchOutput'>, job: Job, mediaId: Id, why: WriteWhy, names?: string[]): Promise<void> {
  const read = job.media
  const m = store.get().media?.[mediaId]
  const rights = m ? store.get().assets[m.asset]?.rights : undefined
  const stills: { sha: Sha256; atS: number; asset?: DocAsset }[] = []
  for (const s of read?.stills ?? []) {
    try {
      await putBlobAs(s.asset.sha256, await relay.fetchOutput(s.asset))
      stills.push({ sha: s.asset.sha256, atS: s.atS, asset: {
        sha256: s.asset.sha256, kind: 'image', mime: (s.asset.mime as Mime) || 'image/png', origin: 'extracted', job_id: job.jobId,
        ...(rights ? { rights } : {}), ...(s.asset.bytes ? { bytes: s.asset.bytes } : {}), ...(s.asset.w ? { w: s.asset.w } : {}), ...(s.asset.h ? { h: s.asset.h } : {}),
      } })
    } catch (e) {
      console.warn('a still of the read could not be fetched', e)
    }
  }
  await landUpdate(store, (d) => {
    if (!applyMediaRead(d, mediaId, { stills, jobId: job.jobId, ...(read?.card ? { card: read.card } : {}), ...(read?.heard ? { heard: read.heard } : {}), ...(names ? { names } : {}) })) return
  }, why)
}
