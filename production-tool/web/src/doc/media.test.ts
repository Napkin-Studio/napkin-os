// Video and audio files as inputs (features/pt-media-inputs.clan part 1): what a file is and why one is refused; adding a
// video or an audio file (its entity, its upload, one read job); the audio file's one question and the person's words; a
// read landing its stills and card; linking (a voice says it has words); what jobs get (words, a budget of their own, stills
// Claude may add); what the send rows say; removing a node; Clean up keeping its files.

import { describe, expect, it, vi } from 'vitest'
import type { Job, JobInput, Link, MediaFile, ProductionDocument } from '../contracts/types'
import { makeAjv, SCHEMA } from '../test/schemas'
import { snapshotDoc } from '../test/jobFixtures'
import { withContext, readsMedia } from '../jobs/context'
import { frameLabel, offeredFrames } from '../jobs/select'
import { scopeOf } from '../model/scope'
import { purposeNode, purposeOf } from '../model/purpose'
import { mediaSendRows } from '../ui/sendRows'
import { linkInput } from '../canvas/nodes/nodes'
import { removeMedia } from './remove'
import { unused } from './gc'
import { extFor } from '../lib/hash'
import { mainScript, mainStoryboard } from '../model/selectors'
import {
  addMedia, addMediaFiles, answerWords, asksForWords, landMediaRead, levelsOf, mediaFileKind, mediaLine, mediaReadFailed, mediaRefusal, MEDIA_MAX_BYTES,
  mediaTitle, saveWords, soundSpan, type MediaProbe,
} from './media'

const file = (name: string, type: string, body = 'x') => new File([body], name, { type })
const SHA = (c: string) => `sha256:${c.repeat(64)}` as never

function deps(probe: (b: Blob, k: 'video' | 'audio') => Promise<MediaProbe> = async (_b, k) => (k === 'video' ? { durationS: 12.4, w: 1920, h: 1080 } : { durationS: 20.3, levels: [0, 0, 40, 60, 0, 0, 0, 55, 70, 0] })) {
  const doc = snapshotDoc()
  const submit = vi.fn(async (_op: string, _input: JobInput) => 'job_01K7A0000000000000000000RM')
  const upload = vi.fn(async (b: Blob, mime: string) => ({ sha256: `sha256:${'b'.repeat(64)}`, url: 'https://cdn.test/b', mime, exists: false, bytes: b.size }))
  return { doc, submit, upload, deps: { doc, relay: { upload } as never, runner: { submit } as never, probe } }
}

const valid = (m: MediaFile) => {
  const ajv = makeAjv()
  const ok = ajv.validate(`${SCHEMA('document')}#/$defs/media`, m)
  return ok ? true : ajv.errors
}

describe('what a media file is', () => {
  it('an .mp4 is a video; an .mp3, .wav or .m4a is audio; a picture or a PDF is neither', () => {
    expect(mediaFileKind(file('run.mp4', 'video/mp4'))).toEqual({ kind: 'video', mime: 'video/mp4' })
    expect(mediaFileKind(file('vo.mp3', ''))).toEqual({ kind: 'audio', mime: 'audio/mpeg' })
    expect(mediaFileKind(file('vo.wav', 'audio/x-wav'))).toEqual({ kind: 'audio', mime: 'audio/wav' })
    expect(mediaFileKind(file('vo.m4a', 'audio/x-m4a'))).toEqual({ kind: 'audio', mime: 'audio/mp4' })
    expect(mediaFileKind(file('cat.png', 'image/png'))).toBeNull()
    expect(mediaTitle('run_ref.mp4')).toBe('run ref')
  })

  it('a .mov, a .flac and a file over 32 MB are refused in words (mock 09)', () => {
    expect(mediaRefusal(file('holiday.mov', 'video/quicktime'))).toMatchObject({ tag: 'MOV', why: 'Production takes MP4 (H.264). Export it as an MP4 under 32 MB.' })
    expect(mediaRefusal(file('interview.flac', 'audio/flac'))).toMatchObject({ tag: 'FLAC', why: 'Audio goes in as MP3, WAV or M4A. Export it as one of those.' })
    expect(mediaRefusal({ name: 'long-take.mp4', type: 'video/mp4', size: MEDIA_MAX_BYTES + 1 })).toMatchObject({ tag: 'MB', why: 'Over 32 MB. Trim it, or export it smaller.', size: '32.0 MB' })
    expect(mediaRefusal(file('ok.mp4', 'video/mp4'))).toBeUndefined()
  })

  it('a file this browser cannot play is refused, and nothing is kept or sent', async () => {
    const { doc, submit, upload, deps: dd } = deps(async () => { throw new Error('no decoder') })
    const r = await addMediaFiles(dd, [file('phone-clip.mp4', 'video/mp4'), file('holiday.mov', 'video/quicktime')])
    expect(r.refused.map((x) => x.why)).toEqual(["This browser can't play it (likely HEVC). Export it as an H.264 MP4.", 'Production takes MP4 (H.264). Export it as an MP4 under 32 MB.'])
    expect(r.ids).toEqual([])
    expect(Object.keys(doc.get().media ?? {})).toHaveLength(0)
    expect(submit).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()
  })

  it('the waveform is loudness in even steps, the loudest 100; where the sound is, with its pauses', () => {
    const lv = levelsOf(new Float32Array([0, 0, 0.5, 0.5, 0, 0, 1, 1]), 4)
    expect(lv).toEqual([0, 50, 0, 100])
    expect(soundSpan([0, 40, 50, 0, 0, 60, 0, 0, 70, 0], 10)).toEqual({ fromS: 1, toS: 9, pauses: 2 })
    expect(soundSpan([0, 0, 0], 3)).toBeUndefined()
  })
})

describe('adding a video file', () => {
  it('keeps its length and size, uploads it as it is, and asks Nell to read it once', async () => {
    const { doc, submit, upload, deps: dd } = deps()
    const { id, jobId } = await addMedia(dd, file('run-ref.mp4', 'video/mp4', 'mp4bytes'))
    expect(jobId).toBe('job_01K7A0000000000000000000RM')
    const m = doc.get().media![id]
    expect(m).toMatchObject({ kind: 'video', title: 'run-ref', file_name: 'run-ref.mp4', duration_s: 12.4, read: { state: 'reading' } })
    expect(valid(m)).toBe(true)
    expect(doc.get().assets[m.asset]).toMatchObject({ kind: 'video', mime: 'video/mp4', w: 1920, h: 1080, duration_s: 12.4, origin: 'uploaded', rights: 'unknown' })
    // The file goes up as itself, never through the picture fit.
    expect(upload).toHaveBeenCalledWith(expect.any(Blob), 'video/mp4')
    expect((upload.mock.calls[0][0] as Blob).size).toBe(8)
    const [op, input, , purpose] = submit.mock.calls[0] as unknown as [string, JobInput, unknown, { for: string; mediaId: string }]
    expect(op).toBe('read')
    expect(input.media).toEqual([{ id, kind: 'video', asset: { sha256: `sha256:${'b'.repeat(64)}`, url: 'https://cdn.test/b', mime: 'video/mp4' }, fileName: 'run-ref.mp4', title: 'run-ref', durationS: 12.4 }])
    expect(purpose).toEqual({ for: 'media_read', mediaId: id })
    expect(purposeNode(doc.get(), purpose as never, 'job_x')).toEqual({ kind: 'media', id })
    expect(purposeOf({ purpose: 'media_read', node: { kind: 'media', id } } as never)).toEqual({ for: 'media_read', mediaId: id })
    expect(mediaLine(doc.get(), id)).toEqual({ text: 'Reading…', tone: 'busy' })
  })

  it('a read lands its stills (fetched here, kept as extracted pictures) and its card; a failed read says so', async () => {
    const { doc, deps: dd } = deps()
    const { id } = await addMedia(dd, file('run-ref.mp4', 'video/mp4'))
    const stills = [1, 2, 3, 4, 5, 6].map((i) => ({ asset: { sha256: SHA(String(i)), url: `https://cdn.test/s${i}.png`, mime: 'image/png', w: 640, h: 360, bytes: 100 }, atS: i * 2 - 1 }))
    const fetchOutput = vi.fn(async () => new Blob(['png'], { type: 'image/png' }))
    const job = { jobId: 'job_01K7A0000000000000000000RM', op: 'read', media: { kind: 'video', durationS: 12.4, stills, card: 'A runner jogs along an empty road at dawn.' } } as unknown as Job
    await landMediaRead(doc, { fetchOutput }, job, id, { action: 'land', rationale: 'Nell read it' } as never)
    const m = doc.get().media![id]
    expect(fetchOutput).toHaveBeenCalledTimes(6)
    expect(m.stills).toHaveLength(6)
    expect(m.stills![0]).toEqual({ asset: SHA('1'), at_s: 1 })
    expect(m.card).toEqual({ text: 'A runner jogs along an empty road at dawn.' })
    expect(m.read.state).toBe('read')
    expect(doc.get().assets[SHA('1')]).toMatchObject({ kind: 'image', mime: 'image/png', origin: 'extracted', rights: 'unknown' })
    expect(valid(m)).toBe(true)
    expect(mediaLine(doc.get(), id)).toEqual({ text: 'Read · 6 stills', tone: 'ok' })

    const other = await addMedia(dd, file('b.mp4', 'video/mp4', 'other'))
    await mediaReadFailed(doc, other.id)
    expect(mediaLine(doc.get(), other.id)).toMatchObject({ tone: 'failed' })
    expect(mediaLine(doc.get(), other.id).text).toMatch(/^Not read · /)
  })
})

describe('adding an audio file', () => {
  it('keeps its length and waveform, is read by no model, and asks once whether it has words that matter', async () => {
    const { doc, submit, deps: dd } = deps()
    const { id } = await addMedia(dd, file('vo-take.mp3', 'audio/mpeg'))
    const m = doc.get().media![id]
    expect(m).toMatchObject({ kind: 'audio', duration_s: 20.3, levels: [0, 0, 40, 60, 0, 0, 0, 55, 70, 0] })
    expect(valid(m)).toBe(true)
    expect((submit.mock.calls[0][1] as JobInput).media![0]).toMatchObject({ kind: 'audio', durationS: 20.3 })
    expect(mediaLine(doc.get(), id)).toEqual({ text: "No words yet · The Producer can't hear it", tone: 'warn' })
    expect(asksForWords(m)).toBe(true)
  })

  it('"No words: music or sound" and "Later" end the question; typed words win and say they have speech', async () => {
    const { doc, deps: dd } = deps()
    const a = (await addMedia(dd, file('bed.mp3', 'audio/mpeg'))).id
    await answerWords(doc, a, 'none')
    expect(doc.get().media![a]).toMatchObject({ has_speech: false, asked: true })
    expect(asksForWords(doc.get().media![a])).toBe(false)
    expect(mediaLine(doc.get(), a).text).toBe('No words · music or sound')

    const b = (await addMedia(dd, file('vo.wav', 'audio/wav', 'other'))).id
    await answerWords(doc, b, 'later')
    expect(doc.get().media![b]).toMatchObject({ asked: true })
    expect(doc.get().media![b].has_speech).toBeUndefined()
    expect(asksForWords(doc.get().media![b])).toBe(false)
    await saveWords(doc, b, '  Every morning,   the same hill. ')
    expect(doc.get().media![b]).toMatchObject({ words: { text: 'Every morning, the same hill.' }, has_speech: true })
    expect(mediaLine(doc.get(), b)).toEqual({ text: 'Words typed · 5 words', tone: 'ok' })
  })
})

// ── What jobs get, once linked ──

const SCRIPT = (d: ProductionDocument) => mainScript(d)!.id
const SB = (d: ProductionDocument) => mainStoryboard(d)!.id

function withMedia(): ProductionDocument {
  const d = snapshotDoc().get()
  const v = 'media_01K7A0000000000000000000MV'
  const a = 'media_01K7A0000000000000000000MA'
  d.assets[SHA('e')] = { sha256: SHA('e'), kind: 'video', mime: 'video/mp4', bytes: 9, duration_s: 12.4, origin: 'uploaded', rights: 'unknown' }
  d.assets[SHA('d')] = { sha256: SHA('d'), kind: 'audio', mime: 'audio/mpeg', bytes: 9, duration_s: 20.3, origin: 'uploaded', rights: 'unknown' }
  for (const i of [1, 2, 3]) d.assets[SHA(String(i))] = { sha256: SHA(String(i)), kind: 'image', mime: 'image/png', origin: 'extracted' }
  d.media = {
    [v]: { id: v, v: 1, field_v: {}, kind: 'video', title: 'run-ref', file_name: 'run-ref.mp4', asset: SHA('e'), duration_s: 12.4, stills: [1, 2, 3].map((i) => ({ asset: SHA(String(i)), at_s: i })), card: { text: 'A runner tracks left to right at dawn.' }, read: { state: 'read' } },
    [a]: { id: a, v: 1, field_v: {}, kind: 'audio', title: 'vo-take', file_name: 'vo-take.mp3', asset: SHA('d'), duration_s: 20.3, words: { text: 'Every morning, the same hill.' }, has_speech: true, read: { state: 'read' } },
  }
  return d
}
const link = (id: string, from: { kind: 'media'; id: string }, to: Link['to'], role: Link['role']): Link => ({ id, v: 1, field_v: {}, from, to, role })

describe('what a linked media file gives a job', () => {
  it('a video as input offers its stills to the Producer, labelled by time; as motion it offers none (it goes as words or as itself)', () => {
    const d = withMedia()
    d.links.link_01K7A00000000000000000MV01 = link('link_01K7A00000000000000000MV01', { kind: 'media', id: 'media_01K7A0000000000000000000MV' }, { kind: 'storyboard', id: SB(d) }, 'input')
    const offers = offeredFrames(d, scopeOf(d, SB(d)))
    expect(offers).toHaveLength(3)
    expect(offers[0].frame.id).toMatch(/^still_[0-9A-HJKMNP-TV-Z]{26}$/)
    expect(new Set(offers.map((o) => o.frame.id)).size).toBe(3)
    expect(frameLabel(d, offers[1])).toBe('run-ref.mp4 · 2.0 s')
    d.links.link_01K7A00000000000000000MV01.role = 'motion'
    expect(offeredFrames(d, scopeOf(d, SB(d)))).toHaveLength(0)
  })

  it('a shot list reads the video as words (its use, length and card) and the track\'s typed words, in a room of its own', () => {
    const d = withMedia()
    d.links.link_01K7A00000000000000000MV01 = link('link_01K7A00000000000000000MV01', { kind: 'media', id: 'media_01K7A0000000000000000000MV' }, { kind: 'storyboard', id: SB(d) }, 'motion')
    d.links.link_01K7A00000000000000000MA01 = link('link_01K7A00000000000000000MA01', { kind: 'media', id: 'media_01K7A0000000000000000000MA' }, { kind: 'storyboard', id: SB(d) }, 'track')
    const out = withContext(d, 'shot_list', { kind: 'storyboard', id: SB(d) }, {})
    const media = (out.input.context ?? []).filter((c) => c.kind === 'media')
    // In link order (by id): the track's link sorts first here.
    expect(media.map((c) => c.title)).toEqual(['Audio file · vo-take.mp3 · track', 'Video file · run-ref.mp4 · motion'])
    expect(media[1].text).toContain('12.4 s. Move like this')
    expect(media[1].text).toContain('A runner tracks left to right at dawn.')
    expect(media[0].text).toContain('"Every morning, the same hill."')
    expect(out.rows.filter((r) => r.kind === 'media')).toHaveLength(2)
    // A view reads none; the ops that read media are its opReads rows.
    expect(withContext(d, 'view', { kind: 'storyboard', id: SB(d) }, {}).input.context).toBeUndefined()
    expect((['write', 'shot_list', 'generate', 'frame', 'clip', 'frame_edit', 'view'] as const).map((op) => readsMedia(op))).toEqual([true, true, true, true, true, false, false])
  })

  it('an audio file with no words typed says nothing is known of what it says', () => {
    const d = withMedia()
    delete d.media!.media_01K7A0000000000000000000MA.words
    delete d.media!.media_01K7A0000000000000000000MA.has_speech
    d.links.link_01K7A00000000000000000MA01 = link('link_01K7A00000000000000000MA01', { kind: 'media', id: 'media_01K7A0000000000000000000MA' }, { kind: 'script', id: SCRIPT(d) }, 'track')
    const ctx = withContext(d, 'write', { kind: 'script', id: SCRIPT(d) }, {}).input.context ?? []
    expect(ctx.find((c) => c.kind === 'media')?.text).toContain('No words typed: nothing is known of what it says')
  })

  it('the send rows say an input goes as words, a track times the film and plays under it; motion and a voice go as themselves where the model takes them', () => {
    const d = withMedia()
    d.links.link_01K7A00000000000000000MV01 = link('link_01K7A00000000000000000MV01', { kind: 'media', id: 'media_01K7A0000000000000000000MV' }, { kind: 'storyboard', id: SB(d) }, 'input')
    d.links.link_01K7A00000000000000000MA01 = link('link_01K7A00000000000000000MA01', { kind: 'media', id: 'media_01K7A0000000000000000000MA' }, { kind: 'storyboard', id: SB(d) }, 'track')
    const rows = mediaSendRows(d, SB(d), 'frame')
    expect(rows).toEqual([
      { key: 'media:media_01K7A0000000000000000000MA', label: 'vo-take.mp3', detail: 'track · the film is timed to its 20.3 s; your words go with it. Its sound plays under the film when you render the ad', tag: 'words' },
      { key: 'media:media_01K7A0000000000000000000MV', label: 'run-ref.mp4', detail: 'input · its card and 3 stills the Producer may add', tag: 'words' },
    ])
    d.links.link_01K7A00000000000000000MV01.role = 'motion'
    expect(mediaSendRows(d, SB(d), 'frame')[1]).toEqual({ key: 'media:media_01K7A0000000000000000000MV', label: 'run-ref.mp4', detail: "motion · itself where the clip's model takes it, else its card and up to 3 stills the Producer may add" })
    expect(mediaSendRows(d, SB(d), 'cutdown')).toEqual([])
  })
})

describe('linking and removing a media file', () => {
  it('a voice link says the file has words that matter; an audio file never links as motion', async () => {
    const store = snapshotDoc()
    await store.change((x) => { Object.assign(x, { media: withMedia().media, assets: { ...x.assets, ...withMedia().assets } }) }, { action: 'create', rationale: 'test', quiet: true })
    const a = 'media_01K7A0000000000000000000MA'
    await store.change((x) => { delete x.media![a].has_speech }, { action: 'create', rationale: 'test', quiet: true })
    const shotless = mainStoryboard(store.get())!
    const vid = Object.values(store.get().videos)[0]
    expect((await linkInput(store, store.get(), { kind: 'media', id: a }, { kind: 'storyboard', id: shotless.id }, 'motion')).ok).toBe(true) // falls back to track
    expect(Object.values(store.get().links).find((l) => l.from.id === a)?.role).toBe('track')
    const r = await linkInput(store, store.get(), { kind: 'media', id: a }, { kind: 'video', id: vid.id }, 'voice')
    expect(r.ok).toBe(true)
    expect(store.get().media![a].has_speech).toBe(true)
  })

  it('removing the node takes its links; Clean up keeps its file, poster and stills', () => {
    const d = withMedia()
    d.links.link_01K7A00000000000000000MV01 = link('link_01K7A00000000000000000MV01', { kind: 'media', id: 'media_01K7A0000000000000000000MV' }, { kind: 'storyboard', id: SB(d) }, 'input')
    expect(unused(d, [])).not.toContain(SHA('e'))
    expect(unused(d, [])).not.toContain(SHA('1'))
    const r = removeMedia(d, 'media_01K7A0000000000000000000MV')
    expect(d.media!.media_01K7A0000000000000000000MV).toBeUndefined()
    expect(d.links.link_01K7A00000000000000000MV01).toBeUndefined()
    expect(r.removed.map((x) => x.map).sort()).toEqual(['links', 'media'])
  })

  it('Export and Open file keep an audio file as what it is', () => {
    expect([extFor('audio/mpeg'), extFor('audio/wav'), extFor('audio/mp4')]).toEqual(['mp3', 'wav', 'm4a'])
  })
})
