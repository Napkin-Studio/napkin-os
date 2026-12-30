// @vitest-environment happy-dom
// What an audio file is for (features/audio-inputs.clan), as a person uses it, on the real CLAN store and the mock relay: the
// choice as it is linked, what it says before anything is sent, the names to check, the words put right, the use changed,
// and a person's own sound placed in the ad. And what Claude then reads.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ServicesContext, type Services } from '../app/context'
import { CueInspector } from '../audio/CueInspector'
import { OwnSounds } from '../audio/OwnSounds'
import { addCue } from '../audio/cues'
import { sendPlan, soundBrief, planFound, acceptPlan } from '../audio/help'
import { cuesOf, filmLayers } from '../audio/kit'
import type { CanvasElement } from '../canvas/core/canvasAdapter'
import { RolePick } from '../canvas/nodes/mediaLink'
import { linkInput } from '../canvas/nodes/nodes'
import { withContext } from '../jobs/context'
import { putBlob } from '../lib/blobs'
import { mainScript, mainStoryboard } from '../model/selectors'
import { filmTracks, timingTrack } from '../rooms/tracks'
import { linkChoices } from '../stages/inputsEdit'
import { show, soundFilm, unmount } from '../test/soundKit'
import { CONFIGS } from '../contracts/load'
import { mediaSendRows } from '../ui/sendRows'
import { MediaBooth } from './MediaBooth'
import { hearMedia, mediaLine } from './media'
import { updateDoc } from './store'
import { undo } from './undo'

afterEach(unmount)
const ID = 'media_01K7A0000000000000000000MA'

async function studio({ sound = true, seconds = 20.3 } = {}) {
  const s = await soundFilm()
  s.ui.update((u) => { u.configChoice = 'remote' }, 'test')
  const asset = await putBlob(new Blob(['a recording'], { type: 'audio/mpeg' })) as never
  await updateDoc(s.doc, (d) => {
    d.assets[asset] = { sha256: asset, kind: 'audio', mime: 'audio/mpeg', bytes: 11, duration_s: seconds, origin: 'uploaded', rights: 'unknown' }
    d.media = { [ID]: { id: ID, v: 1, field_v: {}, kind: 'audio', title: 'call', file_name: 'call.mp3', asset, duration_s: seconds, read: { state: 'read' } } }
  }, 'add a file')
  const remoteConfig = { ...CONFIGS.live, flags: { ...CONFIGS.live.flags, sound } }
  const screen = (x: React.ReactNode) => show(s, <ServicesContext.Provider value={{ ...s.deps, remoteConfig } as unknown as Services}>{x}</ServicesContext.Provider>)
  const booth = () => screen(<MediaBooth mediaId={ID} onClose={() => {}} onDelete={() => {}} />)
  const d = () => s.doc.get()
  const script = { kind: 'script' as const, id: mainScript(d())!.id }
  const storyboard = { kind: 'storyboard' as const, id: mainStoryboard(d())!.id }
  const link = (to: { kind: 'script' | 'storyboard' | 'video'; id: string }, role: 'input' | 'like' | 'track' | 'voice', about?: string) => linkInput(s.doc, d(), { kind: 'media', id: ID }, to, role, about)
  return { ...s, d, screen, booth, script, storyboard, link, m: () => d().media![ID], line: () => mediaLine(d(), ID).text }
}
type S = Awaited<ReturnType<typeof studio>>
const read = (s: S, op: 'write' | 'shot_list' | 'frame', node: { kind: 'script' | 'storyboard'; id: string }) => withContext(s.d(), op, node, {}).input.context ?? []

describe('choosing what it is for', () => {
  const el = (kind: string, id: string) => ({ id: `el_${id}`, customData: { kind, id } }) as unknown as CanvasElement
  const pick = (s: S, onPick = vi.fn(async (_role: string, _about?: string) => true)) => ({ onPick, ...s.screen(<RolePick at={{ x: 0, y: 0 }} from={el('media', ID)} to={el('video', s.film.id)} roles={['track', 'voice', 'input', 'like']} onPick={onPick} onCancel={() => {}} />) })
  const titles = () => [...document.querySelectorAll('.mf-choice > b')].map((b) => b.textContent)

  it('three uses and a voice, in plain words; the two that send it say so before', async () => {
    const s = await studio()
    const v = pick(s)
    expect(titles()).toEqual(['Read it', 'Make it like this', 'Put it in the ad', 'Voice'])
    const notes = [...document.querySelectorAll('.mf-choice > small')].map((b) => b.textContent)
    expect(notes.slice(0, 3)).toEqual(['Sent to ElevenLabs to be written down', 'Sent to ElevenLabs to be written down', 'Nothing is sent'])
    ;(document.querySelector('.mf-choice') as HTMLButtonElement).click()
    await v.settle()
    expect(v.onPick).toHaveBeenCalledWith('input', undefined)
  })

  it('a sound to put in the ad is asked what it is and when it plays', async () => {
    const s = await studio()
    const v = pick(s)
    ;(document.querySelectorAll('.mf-choice')[2] as HTMLButtonElement).click()
    await v.settle()
    expect(v.onPick).not.toHaveBeenCalled()
    await v.type('What is it, and when does it play?', 'Our lid click, on the last shot')
    await v.press('Put it in')
    expect(v.onPick).toHaveBeenCalledWith('track', 'Our lid click, on the last shot')
  })

  it('a recording over an hour says it cannot be written down', async () => {
    const s = await studio({ seconds: 4000 })
    pick(s)
    expect(document.querySelector('.mf-choice > small')!.textContent).toContain('Over an hour long')
    await expect(hearMedia(s.deps, ID)).rejects.toThrow('Over an hour long')
    expect(s.sent).not.toHaveBeenCalled()
  })

  it('with sound off it is a track or a voice, as it was, and nothing can be sent', async () => {
    const s = await studio({ sound: false })
    pick(s)
    expect(titles()).toEqual(['Put it in the ad', 'Voice'])
    const v = s.booth()
    expect(v.text()).not.toContain('ElevenLabs')
    expect(linkChoices(s.d(), s.film.id).filter((c) => c.from.kind === 'media').map((c) => c.role)).toEqual(['track', 'voice'])
    expect(linkChoices(s.d(), s.film.id, true).filter((c) => c.from.kind === 'media').map((c) => c.role)).toEqual(['input', 'like', 'track', 'voice'])
  })
})

describe('written down once', () => {
  it('says it is on its way, then shows the words; the same file is not sent again', async () => {
    const s = await studio()
    const v = s.booth()
    expect(v.text()).toContain('Are there words in it that matter?')
    await v.press('Write it down')
    expect(s.sent.mock.calls.map((c) => [c[0].op, c[0].input.media![0].hear])).toEqual([['read', { names: [] }]])
    expect(s.line()).toBe('Being written down…')
    expect(v.text()).toContain('Sent to ElevenLabs to be written down. You can go on working.')
    await v.land()
    expect(s.m().heard).toMatchObject({ speakers: 2, language: 'eng' })
    expect(s.line()).toBe('Written down · 2 people speak')
    expect(v.text()).toContain('So slow and quiet?')
    expect(v.text()).toContain("Claude can't hear audio. It knows what was written down and this:")
    expect(v.text()).not.toContain('Are there words in it')
    await hearMedia(s.deps, ID)
    expect(s.sent).toHaveBeenCalledTimes(1)
  })

  it('one that did not work says why and can be tried again', async () => {
    const s = await studio()
    const v = s.booth()
    s.sent.mockImplementationOnce(async () => { throw new Error('offline') })
    await v.press('Write it down')
    await v.land()
    await updateDoc(s.doc, (d) => { d.media![ID].read = { state: 'failed' } }, 'failed')
    await v.settle()
    expect(s.line()).toContain('Not written down')
    await v.press('Try again')
    await v.land()
    expect(s.line()).toBe('Written down · 2 people speak')
  })

  it('names to check are put right everywhere, a turn is put right in place, and each is one undo step', async () => {
    const s = await studio()
    await hearMedia(s.deps, ID)
    await s.land()
    await updateDoc(s.doc, (d) => { d.media![ID].heard!.check = ['Harbour Tea', 'Maya'] }, 'names')
    const v = s.booth()
    expect(s.line()).toBe('Written down · 2 names to check')
    await v.type('The name heard as Harbour Tea', 'Arbour Tea')
    await v.press('Change it')
    expect(s.m().heard!.text).toContain('Arbour Tea is the quiet one')
    expect(s.m().heard!.sheet).toContain('"Yes. Arbour Tea is the quiet one."')
    await v.press('It is right')
    expect(s.m().heard!.check).toBeUndefined()
    await v.press('So slow and quiet?')
    await v.type('What Speaker 2 says', 'So warm and quiet?')
    expect(s.m().heard!.sheet).toContain('"So warm and quiet?"')
    await undo(s.doc)
    expect(s.m().heard!.text).toContain('So slow and quiet?')
    expect(s.m().heard!.text).toContain('Arbour Tea')
  })
})

describe('changing what it is for', () => {
  it('from the file: a sound becomes a recording to read, which sends it; and back, which asks when it plays', async () => {
    const s = await studio()
    await s.link(s.film, 'track')
    const v = s.booth()
    const change = async (role: string) => {
      const sel = document.querySelector('select')!
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(sel, role)
      sel.dispatchEvent(new Event('change', { bubbles: true }))
      await v.settle()
    }
    expect([...document.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Read it', 'Make it like this', 'Put it in the ad', 'Voice'])
    expect(v.text()).toContain('To be read or copied it is sent to ElevenLabs to be written down.')
    await change('input')
    const roles = () => Object.values(s.d().links).filter((l) => l.from.id === ID).map((l) => [l.role, l.about])
    expect(roles()).toEqual([['input', undefined]])
    expect(s.sent).toHaveBeenCalledTimes(1)
    await v.land()
    await change('track')
    await v.type('What is it, and when does it play?', 'Under the last line')
    await v.press('Save')
    expect(roles()).toEqual([['track', 'Under the last line']])
    expect(s.sent).toHaveBeenCalledTimes(1)
  })
})

describe('what Claude reads', () => {
  it('to read it: the whole sheet in a room of its own; typed words stay and win', async () => {
    const s = await studio()
    await s.link(s.script, 'input')
    await hearMedia(s.deps, ID)
    await s.land()
    await updateDoc(s.doc, (d) => { d.media![ID].words = { text: 'The tea is for the morning.' } }, 'words')
    const [media, heard] = read(s, 'write', s.script).filter((c) => c.kind === 'media' || c.kind === 'heard')
    expect(media.text).toContain('they win over what was written down): "The tea is for the morning."')
    expect(heard).toEqual({ kind: 'heard', title: 'Audio file · call.mp3 · input', text: s.m().heard!.sheet, use: 'input' })
    expect(mediaSendRows(s.d(), s.script.id, 'write')[0].detail).toBe('input · your words, what was written down and its length')
  })

  it('an op with no room for it reads a short start of it', async () => {
    const s = await studio()
    await s.link(s.storyboard, 'input')
    await hearMedia(s.deps, ID)
    await s.land()
    const out = read(s, 'frame', s.storyboard)
    expect(out.some((c) => c.kind === 'heard')).toBe(false)
    expect(out.find((c) => c.kind === 'media')!.text).toContain("The start of what is said in it, written down and maybe misheard: \"Speaker 1: Hi, it's Maya.")
  })

  it('to make it like this: no word of it goes anywhere, typed or heard', async () => {
    const s = await studio()
    await s.link(s.storyboard, 'like')
    await hearMedia(s.deps, ID)
    await s.land()
    await updateDoc(s.doc, (d) => { d.media![ID].words = { text: 'Harbour Tea is the quiet one.' } }, 'words')
    for (const op of ['shot_list', 'frame'] as const) {
      const all = JSON.stringify(read(s, op, s.storyboard).filter((c) => c.kind === 'media' || c.kind === 'heard'))
      expect(all).toContain('never its words, names or claims')
      for (const w of ['Maya', 'Harbour', 'quiet', 'evening']) expect(all).not.toContain(w)
    }
    expect(read(s, 'shot_list', s.storyboard).find((c) => c.kind === 'heard')).toMatchObject({ use: 'like', text: expect.stringContaining('Speaker 2 speaks: 4 words, a question') })
    expect(JSON.stringify(soundBrief(s.d(), s.film, { lengthS: 12 }).files)).not.toMatch(/Maya|Harbour|quiet|evening/)
  })
})

describe("a person's own sound", () => {
  it('said when it plays, it waits to be placed: it neither times the film nor plays under it', async () => {
    const s = await studio({ seconds: 0.6 })
    await s.link(s.film, 'track', 'Our lid click, on the last shot')
    expect(filmTracks(s.d(), s.film.id)).toEqual([])
    expect(timingTrack(s.d(), { videoId: s.film.id })).toBeUndefined()
    expect(s.sent).not.toHaveBeenCalled()
    await addCue(s.doc, s.film, { kind: 'line', text: 'The quiet one.', atS: 2 })
    // Claude places it: the plan names the file, and accepting it plays the file as it is.
    await sendPlan(s.deps, s.ui.get(), s.film, soundBrief(s.d(), s.film, { lengthS: 12, shots: [{ id: 'a', atS: 0, durationS: 6, action: 'Pour' }, { id: 'b', atS: 6, durationS: 6, action: 'The lid' }] }))
    expect(s.sent.mock.calls[0][0].input.soundPlan!.files).toEqual([{ id: ID, use: 'track', name: 'call.mp3', lengthS: 0.6, about: 'Our lid click, on the last shot' }])
    await s.land()
    const found = planFound(s.d(), s.ui.get(), s.film)!
    const mine = found.items.find((x) => x.title === 'Your file call.mp3')!
    expect(mine).toMatchObject({ group: 'Sounds', where: 'on shot 2', added: false })
    const [id] = await acceptPlan(s.doc, s.ui.get(), s.film, found.jobId, new Set([mine.id]))
    expect(s.cue(id)).toMatchObject({ kind: 'sfx', at_s: 6, media_id: ID, text: 'Our lid click, on the last shot' })
    expect(filmLayers(s.d(), s.film.id).layers).toMatchObject([{ id, asset: s.m().asset }])
    expect(planFound(s.d(), s.ui.get(), s.film)!.items.find((x) => x.id === mine.id)!.added).toBe(true)
  })

  it('or the person puts it in by hand; it is never made again', async () => {
    const s = await studio({ seconds: 0.6 })
    await s.link(s.film, 'track', 'Our lid click')
    const v = s.screen(<OwnSounds owner={s.film} where="Here" busy={false} onAdd={(c) => void addCue(s.doc, s.film, { ...c, atS: 3 })} />)
    await v.press('Add call.mp3 here')
    const [cue] = cuesOf(s.d(), s.film)
    expect(cue).toMatchObject({ media_id: ID, at_s: 3 })
    expect(v.text()).toContain('In the ad')
    const c = s.screen(<CueInspector cueId={cue.id} />)
    expect(c.text()).toContain('It plays your file call.mp3 as it is.')
    expect(c.button('Make it')).toBeUndefined()
  })
})
