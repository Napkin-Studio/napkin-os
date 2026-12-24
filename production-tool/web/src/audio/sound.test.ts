// Making a film's sound from the first line to the mix (features/audio-studio.clan), on the real CLAN store and the mock
// relay: what is sent, what lands, one undo step for each edit, and what the workspace is told while sound is off.

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { ClanDocumentStore } from '../../../clan-store/src'
import { SnapshotStore } from '../doc/store'
import { initialUi, type UiState } from '../doc/ui'
import { getBlob } from '../lib/blobs'
import { mainVideo } from '../model/selectors'
import { ModelStore } from '../model/store'
import { MockRelay } from '../relay/mock'
import { MAYA } from '../test/jobFixtures'
import { JobRunner } from '../jobs/runner'
import { SOUND_OFF } from '../jobs/errorWords'
import { wireJobs } from '../jobs/wire'
import { addCue, addVoice, hasSound, moveCue, pickTake, setBus, setLevel, setMuted, setNote, setPerformed, setTarget, setWords, takesOfCue, trimCue } from './cues'
import { cuesOf, filmLayers, outstanding, staleCue } from './kit'
import { cueJob, cueJobId, sendCue, sendListen, sendMix, sendVoices } from './send'
import { checkWords, longNote, noteTags, reportRows } from './words'

const here = dirname(fileURLToPath(import.meta.url))
const wasmPath = join(here, '..', '..', '..', 'clan-store', 'src', 'wasm', 'napkin_wasm_bg.wasm')
if (!existsSync(wasmPath)) throw new Error(`no ${wasmPath}: run \`npm run clan-store\` first`)
const wasm = new Uint8Array(readFileSync(wasmPath))
const flush = async () => { for (let i = 0; i < 30; i++) await new Promise<void>((r) => setImmediate(r)) }

async function setup(opts: { soundOff?: boolean } = {}) {
  let t = 1_000_000
  const relay = new MockRelay({ renderer: { async render() { return [{ blob: new Blob(['x'], { type: 'video/mp4' }), mime: 'video/mp4', durationS: 12 }] } }, now: () => t, delayMs: 2000, persistKey: null, ...opts })
  const doc = new ModelStore(new ClanDocumentStore({ wasm, persistence: null, person: MAYA }), { debounceMs: 5 })
  await doc.create(MAYA, 'Harbour Tea')
  const ui = new SnapshotStore<UiState>(initialUi())
  const runner = new JobRunner(relay, doc, ui)
  const deps = { relay, doc, ui, runner }
  wireJobs(deps)
  const land = async () => {
    t += 5000
    await runner.pollNow()
    await relay.settled()
    await runner.pollNow()
    await flush()
    await doc.flush()
  }
  const film = { kind: 'video' as const, id: mainVideo(doc.get())!.id }
  return { ...deps, deps, land, film, cue: (id: string) => doc.get().audio_cues![id] }
}

async function withLine(opts: { soundOff?: boolean } = {}) {
  const s = await setup(opts)
  const voiceId = await addVoice(s.doc, { name: 'Narrator', providerVoice: 'mock-voice-aoife' })
  const id = await addCue(s.doc, s.film, { kind: 'line', text: 'The first cup of the day.', atS: 1.5, voiceId })
  return { ...s, id, voiceId }
}

describe('making a sound', () => {
  it('a line goes to its voice with how to say it, and lands as the picked take', async () => {
    const { doc, deps, ui, land, id, cue } = await withLine()
    await setNote(doc, id, 'slower, a smile in it')
    const spy = vi.spyOn(deps.relay, 'createJob')
    const jobId = await sendCue(deps, ui.get(), id)
    expect(spy.mock.calls[0][0]).toMatchObject({ op: 'vo', purpose: `cue ${id}`, node: { kind: 'video' }, input: { cueId: id, text: 'The first cup of the day.', performed: '[slower] [a smile in it] The first cup of the day.', voice: 'mock-voice-aoife', model: 'eleven_v4' } })
    expect(spy.mock.calls[0][0].input.again).toBeUndefined()
    expect(cueJobId(doc.get(), ui.get(), id)).toBe(jobId)
    await land()
    const [take] = takesOfCue(doc.get(), id)
    expect(cue(id).pick).toBe(take.id)
    expect(take).toMatchObject({ words: 'The first cup of the day.', performed: '[slower] [a smile in it] The first cup of the day.', how: 'made' })
    expect(doc.get().assets[take.asset]).toMatchObject({ kind: 'audio', mime: 'audio/wav' })
    expect((await getBlob(take.asset))?.size).toBeGreaterThan(1000)
    expect(outstanding(doc.get(), cue(id).owner)).toEqual([])
    // Asked again: another take, said to be another, and the newest one plays.
    await sendCue(deps, ui.get(), id)
    expect(spy.mock.calls[1][0].input.again).toBe(true)
    await land()
    expect(takesOfCue(doc.get(), id)).toHaveLength(2)
    expect(cue(id).pick).toBe(takesOfCue(doc.get(), id)[1].id)
  })

  it('pressed twice, it is sent once', async () => {
    const { deps, ui, id } = await withLine()
    const first = await sendCue(deps, ui.get(), id)
    expect(await sendCue(deps, ui.get(), id)).toBe(first)
  })

  it('words changed since it was made, or while it was being made, say so', async () => {
    const { doc, deps, ui, land, id, cue, film } = await withLine()
    await sendCue(deps, ui.get(), id)
    await setWords(doc, id, 'The last cup of the day.')
    await land()
    expect(staleCue(cue(id), takesOfCue(doc.get(), id)[0])).toBe(true)
    expect(outstanding(doc.get(), film)).toEqual([{ cue_id: id, why: 'stale' }])
  })

  it('effects and music go as their words and length, kept inside what can be made', async () => {
    const { doc, film } = await setup()
    const sfx = await addCue(doc, film, { kind: 'sfx', text: 'A kettle lid settles', lengthS: 90 })
    const music = await addCue(doc, film, { kind: 'music', text: 'Slow piano, one hand' })
    expect(cueJob(doc.get(), sfx)).toEqual({ op: 'sfx', input: { cueId: sfx, prompt: 'A kettle lid settles', durationS: 30 } })
    expect(cueJob(doc.get(), music, 15).input.durationS).toBe(15)
    expect(cueJob(doc.get(), music, 500).input.durationS).toBe(300)
  })

  it('what is missing is said in plain words, and nothing is sent', async () => {
    const { doc, deps, ui, film } = await setup()
    const spy = vi.spyOn(deps.relay, 'createJob')
    const id = await addCue(doc, film, { kind: 'line', text: 'Harbour Tea.' })
    await expect(sendCue(deps, ui.get(), id)).rejects.toThrow('Pick a voice first.')
    await setWords(doc, id, '')
    await expect(sendCue(deps, ui.get(), id)).rejects.toThrow('Write the line first.')
    await expect(sendMix(deps, ui.get(), film, filmLayers(doc.get(), film.id))).rejects.toThrow('There is no sound to mix yet.')
    expect(spy).not.toHaveBeenCalled()
  })

  it('while the workspace may not use sound, the failure says so plainly', async () => {
    const { doc, deps, ui, land, id } = await withLine({ soundOff: true })
    const jobId = await sendCue(deps, ui.get(), id)
    await land()
    expect(doc.get().jobs[jobId]).toMatchObject({ state: 'failed', error: { message: SOUND_OFF, retryable: false } })
  })
})

describe('listening, mixing and voices', () => {
  it('a listen lands as the take’s check, only when it is asked for', async () => {
    const { doc, deps, ui, land, id } = await withLine()
    await setWords(doc, id, 'Two for a morning. #mishear')
    await sendCue(deps, ui.get(), id)
    await land()
    expect(takesOfCue(doc.get(), id)[0].check).toBeUndefined()
    await sendListen(deps, ui.get(), takesOfCue(doc.get(), id)[0].id)
    await land()
    expect(takesOfCue(doc.get(), id)[0].check).toEqual({ ok: false, missed: ['#mishear'], added: [] })
  })

  it('a mix names each file for the relay and keeps its report here', async () => {
    const { doc, deps, ui, land, id, film } = await withLine()
    await sendCue(deps, ui.get(), id)
    await land()
    await setTarget(doc, film.id, 'tv')
    const spy = vi.spyOn(deps.relay, 'createJob')
    const jobId = await sendMix(deps, ui.get(), film, filmLayers(doc.get(), film.id), { lengthS: 12 })
    const sha = takesOfCue(doc.get(), id)[0].asset
    expect(spy.mock.calls[0][0].input).toMatchObject({ lengthS: 12, mix: { target: { i: -23, tp: -1 }, layers: [{ id, bus: 'voice', atS: 1.5, asset: { sha256: sha, url: expect.any(String) } }] } })
    await land()
    const mix = ui.get().jobs[jobId].mix!
    expect(mix.report).toMatchObject({ seconds: 12, checks: { length: true, loudness: true, peak: true, clear: true } })
    expect(mix.wav?.mime).toBe('audio/wav')
  })

  it('lists voices, and adds one of the library’s', async () => {
    const { deps, ui, land } = await setup()
    const own = await sendVoices(deps, { from: 'own' })
    const add = await sendVoices(deps, { from: 'add', voiceId: 'mock-library-bram', ownerId: 'mock-owner-1' })
    await land()
    expect(ui.get().jobs[own].voices!.items.every((v) => v.kind === 'ready')).toBe(true)
    expect(ui.get().jobs[add].voices!.items).toMatchObject([{ id: 'mock-library-bram', kind: 'own' }])
  })
})

describe('edits', () => {
  it('each is one undo step', async () => {
    const { doc, id, cue, film } = await withLine()
    const before = structuredClone(cue(id))
    for (const [edit, look] of [
      [() => moveCue(doc, id, 3.24), () => cue(id).at_s === 3.2],
      [() => setLevel(doc, id, -6), () => cue(id).gain_db === -6],
      [() => setMuted(doc, id, true), () => cue(id).muted === true],
      [() => setBus(doc, film.id, 'music', { gainDb: -3 }), () => doc.get().videos[film.id].mix?.buses?.music?.gain_db === -3],
    ] as const) {
      await edit()
      expect(look()).toBe(true)
      await doc.undo!()
      expect(look()).toBe(false)
    }
    expect({ ...cue(id), v: 0, field_v: {} }).toEqual({ ...before, v: 0, field_v: {} })
    expect(doc.get().videos[film.id].mix).toBeUndefined()
  })

  it('a line is never cut; an effect is', async () => {
    const { doc, id, cue, film } = await withLine()
    await trimCue(doc, id, { lengthS: 0.5 })
    expect(cue(id).length_s).toBeUndefined()
    const sfx = await addCue(doc, film, { kind: 'sfx', text: 'A door', atS: 2 })
    await trimCue(doc, sfx, { atS: 2.5, lengthS: 0.05 })
    expect(cue(sfx)).toMatchObject({ at_s: 2.5, length_s: 0.2 })
  })

  it('a marked-up line keeps the line’s words, and goes when they change', async () => {
    const { doc, id, cue } = await withLine()
    await expect(setPerformed(doc, id, 'The first mug of the day.')).rejects.toThrow('same words')
    await setPerformed(doc, id, '[softly] The FIRST cup... of the day.')
    expect(cue(id).performed).toBe('[softly] The FIRST cup... of the day.')
    await setWords(doc, id, 'The second cup of the day.')
    expect(cue(id).performed).toBeUndefined()
  })

  it('picking a take plays it; a new sound goes after the one named', async () => {
    const { doc, deps, ui, land, id, cue, film } = await withLine()
    expect(hasSound(doc.get(), film.id)).toBe(true)
    await sendCue(deps, ui.get(), id); await land()
    await sendCue(deps, ui.get(), id); await land()
    const [v1] = takesOfCue(doc.get(), id)
    await pickTake(doc, v1.id)
    expect(cue(id).pick).toBe(v1.id)
    const last = await addCue(doc, film, { kind: 'sfx', text: 'Last' })
    const mid = await addCue(doc, film, { kind: 'sfx', text: 'Middle', after: id })
    expect(cuesOf(doc.get(), film).map((c) => c.id)).toEqual([id, mid, last])
  })
})

describe('words', () => {
  it('says a check and a report plainly', () => {
    expect(checkWords({ ok: false, missed: ['day'], added: ['oh'] })).toBe('The voice missed “day” and added “oh”.')
    const rows = reportRows({ seconds: 31.2, lufs: -19.2, truePeak: -1.4, voiceOverMusicDb: 6, overS: 1.2, speech: [], checks: { length: false, loudness: false, peak: true, clear: false } }, 'online')
    expect(rows.map((r) => [r.ok, r.line])).toEqual([
      [false, '1.2 s too long. Cut some words.'], [false, 'Too quiet for where it plays (−19.2, not −14)'], [true, 'Nothing will crackle'], [false, 'The music is close to the voice. Turn it down.'],
    ])
  })
})

describe('how a line is said', () => {
  it('goes to the voice as short tags, one for each part', () => {
    expect(noteTags('Half asleep, amused')).toEqual(['half asleep', 'amused'])
    expect(noteTags(' [Dry]. TV voice.. ,')).toEqual(['dry', 'TV voice'])
    expect(noteTags(undefined)).toEqual([])
  })
  it('is long when any one part has more than three words', () => {
    expect(longNote('Whispers, amazed, half asleep')).toBe(false)
    expect(longNote('Shouting louder, one word at a time')).toBe(true)
  })
  it('is said to have been read out loud when the added words are the direction', () => {
    const line = '[shouting louder] [one word at a time] Is there one in the pot?'
    const out = 'It read the direction out loud. Shorten it and make it again.'
    expect(checkWords({ ok: false, missed: [], added: ['one', 'word', 'at', 'a', 'time'] }, line)).toBe(out)
    expect(checkWords({ ok: false, missed: [], added: ['Can\u2019t', 'hear'] }, "[shouting, can't hear] Always.")).toBe(out)
    expect(checkWords({ ok: false, missed: ['pot'], added: ['word', 'time'] }, line)).toBe(`The voice missed \u201cpot\u201d. ${out}`)
    expect(checkWords({ ok: false, missed: [], added: ['a'] }, line)).toBe('The voice added \u201ca\u201d.')
    expect(checkWords({ ok: false, missed: [], added: ['kettle'] }, line)).toBe('The voice added \u201ckettle\u201d.')
  })
})
