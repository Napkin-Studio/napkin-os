// The sounds of a film or a radio ad in the document (features/audio-studio.clan): every edit a person makes to one. Each
// write is one History entry and one undo step, and none of them costs anything. Making a sound is send.ts; what comes
// back is land.ts; reading an ad is clan-store's (kit.ts).

import { newUlidId, rankBetween } from '../../../clan-store/src'
import type { AudioCue, AudioCueKind, AudioOwner, DocAsset, Id, LayerBus, MixBusName, MixTarget, ProductionDocument, VideoMix } from '../contracts/types'
import { mediaFileKind, mediaRefusal, probeMedia, unplayable } from '../doc/media'
import { updateDoc } from '../doc/store'
import type { DocumentStore } from '../doc/types'
import { putBlob } from '../lib/blobs'
import { audioTakesOf as takesOfCue, voicesList } from '../model/selectors'
import { dbWords, LEVEL_MAX, LEVEL_MIN, secWords } from '../rooms/tracks'
import { cuesOf, sameWords } from './kit'

/** The shortest a sound is cut to by hand. */
export const MIN_CUE_S = 0.2

// ── Reading ──

/** A film with any sound of its own: without, it plays and renders as it did before Sound. */
export const hasSound = (d: ProductionDocument, videoId: Id | undefined): boolean => !!videoId && cuesOf(d, { kind: 'video', id: videoId }).length > 0

/** A sound's takes, oldest first: v1, v2… And the project's voices. */
export { takesOfCue, voicesList }

/** Which level a sound follows: a pause has none. */
export function busOf(kind: AudioCueKind): LayerBus | undefined {
  return kind === 'line' ? 'voice' : kind === 'music' ? 'music' : kind === 'pause' ? undefined : 'effects'
}

export const KIND_WORD: Readonly<Record<AudioCueKind, string>> = { line: 'Line', sfx: 'Effect', ambience: 'Background', music: 'Music', pause: 'Pause' }
const A_KIND: Readonly<Record<AudioCueKind, string>> = { line: 'a line', sfx: 'an effect', ambience: 'a background sound', music: 'music', pause: 'a pause' }

const short = (t: string, n = 40) => { const x = t.trim().replace(/\s+/g, ' '); return x.length > n ? `${x.slice(0, n - 1)}…` : x }
/** A sound in words, for History and for a screen reader: “The first cup of the day.” */
export const cueName = (c: Pick<AudioCue, 'text' | 'kind'>): string => (c.text.trim() ? `“${short(c.text)}”` : A_KIND[c.kind])

// ── Writing ──

const tenth = (s: number) => Math.round(s * 10) / 10
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x))

function edit(store: DocumentStore, cueId: Id, what: (c: AudioCue) => string, fn: (c: AudioCue, d: ProductionDocument) => void): Promise<unknown> {
  const now = store.get().audio_cues?.[cueId]
  if (!now) return Promise.resolve()
  return updateDoc(store, (d) => { const c = d.audio_cues?.[cueId]; if (c) fn(c, d) }, what(now))
}

/** Set a field, or take it off when it is its default. */
function put<K extends keyof AudioCue>(c: AudioCue, k: K, v: AudioCue[K] | undefined) {
  if (v === undefined) delete c[k]
  else c[k] = v
}

export interface NewCue { kind: AudioCueKind; text?: string; atS?: number; lengthS?: number; voiceId?: Id; who?: string; note?: string; under?: boolean; after?: Id | null; /** A person's own file it plays as it is (features/audio-inputs.clan). */ mediaId?: Id }

/** Put sounds into a draft, each after `after` (null: first), else last. Their ids, in order. */
export function putCues(d: ProductionDocument, owner: AudioOwner, list: readonly NewCue[]): Id[] {
  return list.map((n) => {
    const id = newUlidId('cue')
    const all = cuesOf(d as { audio_cues?: Record<string, AudioCue> }, owner)
    const i = n.after === null ? -1 : n.after ? all.findIndex((c) => c.id === n.after) : all.length - 1
    const cue: AudioCue = {
      id, v: 1, field_v: {}, owner: { ...owner }, kind: n.kind, text: (n.text ?? '').trim().slice(0, 2000),
      order_key: rankBetween(all[i]?.order_key ?? null, all[i + 1]?.order_key ?? null),
      ...(owner.kind === 'video' || n.atS !== undefined ? { at_s: clamp(tenth(n.atS ?? 0), 0, 600) } : {}),
      ...(n.lengthS !== undefined ? { length_s: clamp(n.lengthS, MIN_CUE_S, 600) } : {}),
      ...(n.voiceId ? { voice_id: n.voiceId } : {}), ...(n.who ? { who: n.who.slice(0, 60) } : {}), ...(n.note ? { note: n.note.slice(0, 500) } : {}), ...(n.under ? { under: true } : {}), ...(n.mediaId ? { media_id: n.mediaId } : {}),
    }
    d.audio_cues = { ...d.audio_cues, [id]: cue }
    return id
  })
}

/** Add a sound: at `atS` in a film; after another (else last) in the order. Resolves its id. */
export async function addCue(store: DocumentStore, owner: AudioOwner, n: NewCue): Promise<Id> {
  return (await addCues(store, owner, [n], `add ${A_KIND[n.kind]}${n.text?.trim() ? ` “${short(n.text)}”` : ''}`))[0]
}

/** Add several sounds in one undo step. Resolves their ids. */
export async function addCues(store: DocumentStore, owner: AudioOwner, list: readonly NewCue[], what: string): Promise<Id[]> {
  if (!list.length) return []
  let ids: Id[] = []
  await updateDoc(store, (d) => { ids = putCues(d, owner, list) }, what)
  return ids
}

/** Change its words. The marked-up reading of a line goes when it no longer says them. */
export const setWords = (store: DocumentStore, cueId: Id, text: string) => edit(store, cueId, (c) => `set the words of ${cueName(c)} to “${short(text)}”`, (c) => {
  c.text = text.trim().slice(0, 2000)
  if (c.performed && !sameWords(c.text, c.performed)) delete c.performed
})
/** How a line is said, in a few words ("slower, a smile in it"). It takes the place of a picked reading. */
export const setNote = (store: DocumentStore, cueId: Id, note: string) => edit(store, cueId, (c) => `set how ${cueName(c)} is said`, (c) => { put(c, 'note', note.trim().slice(0, 500) || undefined); delete c.performed })
/** The line marked up for the voice: its words with [tags], capitals and punctuation. Refused when it says other words. */
export async function setPerformed(store: DocumentStore, cueId: Id, performed: string): Promise<unknown> {
  const t = performed.trim().slice(0, 4000)
  const c = store.get().audio_cues?.[cueId]
  if (c && t && !sameWords(c.text, t)) throw new Error('This must say the same words as the line. Change the words first.')
  return edit(store, cueId, (x) => `set the reading of ${cueName(x)}`, (x) => put(x, 'performed', t && (t !== x.text || x.note) ? t : undefined))
}
export const setWho = (store: DocumentStore, cueId: Id, who: string) => edit(store, cueId, (c) => `set who says ${cueName(c)}`, (c) => put(c, 'who', who.trim().slice(0, 60) || undefined))
export const setVoice = (store: DocumentStore, cueId: Id, voiceId: Id) =>
  edit(store, cueId, (c) => `set the voice of ${cueName(c)} to ${store.get().voices?.[voiceId]?.name ?? 'another'}`, (c) => put(c, 'voice_id', voiceId))
export const moveCue = (store: DocumentStore, cueId: Id, atS: number) =>
  edit(store, cueId, (c) => `move ${cueName(c)} to ${secWords(Math.max(0, atS))}`, (c) => { c.at_s = clamp(tenth(atS), 0, 600) })
/** Change where it starts and how long it plays (its edges dragged). A line plays its whole take: only its start moves. */
export const trimCue = (store: DocumentStore, cueId: Id, p: { atS?: number; lengthS?: number }) =>
  edit(store, cueId, (c) => `trim ${cueName(c)}`, (c) => {
    if (p.atS !== undefined) c.at_s = clamp(tenth(p.atS), 0, 600)
    if (p.lengthS !== undefined && c.kind !== 'line') c.length_s = clamp(tenth(p.lengthS), MIN_CUE_S, 600)
  })
export const setLevel = (store: DocumentStore, cueId: Id, db: number) => {
  const v = clamp(Math.round(db), LEVEL_MIN, LEVEL_MAX)
  return edit(store, cueId, (c) => `set ${cueName(c)} to ${dbWords(v)}`, (c) => put(c, 'gain_db', v === 0 ? undefined : v))
}
export const setFades = (store: DocumentStore, cueId: Id, p: { inS?: number; outS?: number }) =>
  edit(store, cueId, (c) => `set the fades of ${cueName(c)}`, (c) => {
    if (p.inS !== undefined) put(c, 'fade_in_s', clamp(tenth(p.inS), 0, 30) || undefined)
    if (p.outS !== undefined) put(c, 'fade_out_s', clamp(tenth(p.outS), 0, 30) || undefined)
  })
export const setMuted = (store: DocumentStore, cueId: Id, on: boolean) =>
  edit(store, cueId, (c) => `${on ? 'mute' : 'unmute'} ${cueName(c)}`, (c) => put(c, 'muted', on || undefined))
export const setLocked = (store: DocumentStore, cueId: Id, on: boolean) =>
  edit(store, cueId, (c) => `${on ? 'lock' : 'unlock'} ${cueName(c)}`, (c) => put(c, 'locked', on || undefined))

/** Use a take: it plays from now on, in place of any file put there. */
export function pickTake(store: DocumentStore, takeId: Id): Promise<unknown> {
  const d = store.get()
  const t = d.audio_takes?.[takeId]
  if (!t) return Promise.resolve()
  const n = takesOfCue(d, t.cue_id).findIndex((x) => x.id === takeId) + 1
  return edit(store, t.cue_id, (c) => `pick take v${n} of ${cueName(c)}`, (c) => { c.pick = takeId; delete c.media_id })
}

/** Put the person's own file on a sound as a new take, and use it. Throws in plain words when it is not a sound we take. */
export async function uploadTake(store: DocumentStore, cueId: Id, file: File, how: 'uploaded' | 'recorded' = 'uploaded'): Promise<Id> {
  const kind = mediaFileKind(file)
  if (kind && kind.kind !== 'audio') throw new Error('That is a video. Pick an MP3, WAV or M4A.')
  const no = mediaRefusal(file)
  if (no || !kind) throw new Error(no?.why ?? 'Pick an MP3, WAV or M4A.')
  const probe = await probeMedia(file, 'audio').catch(() => { throw new Error(unplayable(file.name, 'audio').why) })
  const sha = await putBlob(file)
  const id = newUlidId('atk')
  await edit(store, cueId, (c) => `add ${short(file.name)} to ${cueName(c)}`, (c, d) => {
    d.assets[sha] ??= { sha256: sha, kind: 'audio', mime: kind.mime, bytes: file.size, duration_s: probe.durationS, origin: 'uploaded' } as DocAsset
    d.audio_takes = { ...d.audio_takes, [id]: { id, v: 1, field_v: {}, cue_id: cueId, asset: sha, duration_s: probe.durationS, model: '', performed: '', words: c.text, how } }
    c.pick = id
    delete c.media_id
  })
  return id
}

/** Keep a voice in this project under a name; the one already here when it is the same. Resolves its id. */
export async function addVoice(store: DocumentStore, v: { name: string; about?: string; providerVoice: string }): Promise<Id> {
  const have = voicesList(store.get()).find((x) => x.provider_voice === v.providerVoice)
  if (have) return have.id
  const id = newUlidId('vce')
  const name = v.name.trim().slice(0, 60) || 'Voice'
  await updateDoc(store, (d) => {
    d.voices = { ...d.voices, [id]: { id, v: 1, field_v: {}, name, ...(v.about ? { about: v.about.slice(0, 500) } : {}), provider: 'elevenlabs', model: 'eleven_v4', provider_voice: v.providerVoice } }
  }, `add the voice ${name}`)
  return id
}

// ── A film's mix ──

const BUS_WORD: Readonly<Record<MixBusName, string>> = { native: 'the shots’ own sound', voice: 'the voice', effects: 'the effects', music: 'the music' }

function editMix(store: DocumentStore, videoId: Id, what: string, fn: (m: VideoMix) => void): Promise<unknown> {
  return updateDoc(store, (d) => {
    const v = d.videos[videoId]
    if (!v) return
    const m: VideoMix = structuredClone(v.mix ?? {})
    fn(m)
    if (Object.keys(m).length) v.mix = m
    else delete v.mix
  }, what)
}

/** One kind of sound up or down, or muted. */
export function setBus(store: DocumentStore, videoId: Id, bus: MixBusName, p: { gainDb?: number; muted?: boolean }): Promise<unknown> {
  const db = p.gainDb === undefined ? undefined : clamp(Math.round(p.gainDb), LEVEL_MIN, LEVEL_MAX)
  const what = db !== undefined ? `set ${BUS_WORD[bus]} to ${dbWords(db)}` : `${p.muted ? 'mute' : 'unmute'} ${BUS_WORD[bus]}`
  return editMix(store, videoId, what, (m) => {
    const b = { ...m.buses?.[bus] }
    if (db !== undefined) { if (db === 0) delete b.gain_db; else b.gain_db = db }
    if (p.muted !== undefined) { if (p.muted) b.muted = true; else delete b.muted }
    const buses = { ...m.buses, [bus]: b }
    if (!Object.keys(b).length) delete buses[bus]
    if (Object.keys(buses).length) m.buses = buses
    else delete m.buses
  })
}

export const TARGET_WORD: Readonly<Record<MixTarget, string>> = { online: 'Online', tv: 'TV', radio: 'Radio' }
export const setTarget = (store: DocumentStore, videoId: Id, target: MixTarget) => editMix(store, videoId, `set the film’s loudness for ${target === 'tv' ? 'TV' : target}`, (m) => { m.target = target })
/** How far the music or the effects go down while a voice speaks. */
export function setUnder(store: DocumentStore, videoId: Id, bus: 'music' | 'effects', db: number): Promise<unknown> {
  const v = clamp(-Math.abs(Math.round(db)), -40, 0)
  return editMix(store, videoId, `lower ${BUS_WORD[bus]} by ${Math.abs(v)} dB under the voice`, (m) => { m[bus === 'music' ? 'music_under_db' : 'effects_under_db'] = v })
}
