// @vitest-environment happy-dom
// The Film's Sound tab (features/audio-studio.clan): behind flags.sound, its lanes by mouse and by keyboard, and a render
// that carries a mix only when the film has sound of its own.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { ClanDocumentStore } from '../../../clan-store/src'
import { RouterContext, ShellContext } from '../app/context'
import { Router } from '../app/route'
import { addCue, addVoice, setMuted } from '../audio/cues'
import { filmMix, heardLines, linesToAdd, soundChecks, withoutMixedTracks } from '../audio/filmSound'
import { cuesOf } from '../audio/kit'
import { sendCue } from '../audio/send'
import type { AudioCueKind } from '../contracts/types'
import { SnapshotStore, updateDoc } from '../doc/store'
import { initialAppUi, type AppUi } from '../doc/ui'
import { undo } from '../doc/undo'
import { mainStoryboard, shotsOf } from '../model/selectors'
import { ModelStore } from '../model/store'
import { ProjectIndex } from '../projects/projectIndex'
import type { MakeClan } from '../projects/session'
import { Shell } from '../projects/shell'
import { memoryStorage } from '../projects/storage'
import { MockRelay } from '../relay/mock'
import { addShots, id as newId, MAYA, seedStages, wasm } from '../test/model'
import { show, soundFilm, unmount, type SoundFilm } from '../test/soundKit'
import { sendRender } from './renderSend'
import { Rooms, type RoomData } from './Rooms'
import { SoundRoom } from './SoundRoom'
import { rowsOf } from './soundRows'
import type { Plan } from './timelineModel'

afterEach(unmount)

const dataOf = (s: SoundFilm): RoomData => ({ videoId: s.film.id, title: 'Harbour Tea', ratio: '16:9', targetS: 12, boxes: [], gens: [] })
const room = (s: SoundFilm) => <SoundRoom data={dataOf(s)} shots={shotsOf(s.doc.get(), mainStoryboard(s.doc.get())!.id)} register={() => () => {}} />
const cues = (s: SoundFilm) => cuesOf(s.doc.get(), s.film)
const bar = (part: string) => [...document.querySelectorAll<HTMLElement>('.sd-cue')].find((b) => b.getAttribute('aria-label')!.includes(part))!
const made = async (s: SoundFilm, kind: AudioCueKind, text: string, atS: number) => {
  const voiceId = kind === 'line' ? await addVoice(s.doc, { name: 'Narrator', providerVoice: 'mock-voice-aoife' }) : undefined
  const id = await addCue(s.doc, s.film, { kind, text, atS, ...(voiceId ? { voiceId } : {}) })
  await sendCue(s.deps, s.ui.get(), id)
  await s.land()
  return id
}

describe('where the tab is', () => {
  /** The film's screen in a real project (projects/shell.ts), its storyboard and film made. */
  async function film() {
    const app = new SnapshotStore<AppUi>({ ...initialAppUi(), me: { participantId: MAYA.id, handle: 'maya', team: 'napkin', workspace: MAYA.tenant_id, tenant: { id: MAYA.tenant_id, agency: 'napkin' }, allow: { claude: true, makers: ['runway', 'google'] }, quotas: null } }, null)
    const relay = new MockRelay({ renderer: { async render() { return [] } }, delayMs: 60_000, persistKey: null })
    const storage = memoryStorage()
    const makeClan: MakeClan = (persistence, opts = {}) => new ModelStore(new ClanDocumentStore({ wasm: wasm(), persistence, saveDebounceMs: 0, person: opts.person }), { debounceMs: 1, undo: opts.undo })
    const shell = new Shell({ relay, app, index: new ProjectIndex(storage), storage, remoteConfig: null, makeClan, summaryDelayMs: 1 })
    await shell.newProject()
    const services = shell.get().session!.services
    await seedStages(services.doc)
    const screen = <ShellContext.Provider value={shell}><RouterContext.Provider value={new Router()}><Rooms /></RouterContext.Provider></ShellContext.Provider>
    return { services, screen }
  }
  it('is not there while flags.sound is off: Open Sound opens the view it always did', async () => {
    const { services, screen } = await film()
    services.ui.update((u) => { u.configChoice = 'testing' }, 'flags')
    const v = show({ deps: services } as unknown as SoundFilm, screen)
    await v.settle()
    expect(v.button('Sound')).toBeUndefined()
    expect(v.text()).toContain('Open Sound')
    await v.press('Open Sound')
    expect(document.querySelector('.sd-room')).toBeNull()
    expect(document.querySelector('.rm-sound')).not.toBeNull()
  })
  it('is the third room while it is on', async () => {
    const { services, screen } = await film()
    services.ui.update((u) => { u.configChoice = 'allon' }, 'flags')
    const v = show({ deps: services } as unknown as SoundFilm, screen)
    await v.settle()
    expect(v.text()).not.toContain('Open Sound')
    await v.press('Sound')
    expect(document.querySelector('.sd-room')).not.toBeNull()
    expect(document.querySelector('.rm-sound')).toBeNull()
  })
})

describe('the Sound tab', () => {
  it('a film with none says so, and its levels and check wait', async () => {
    const s = await soundFilm()
    const v = show(s, room(s))
    await v.settle()
    expect(v.text()).toContain('This film has no sound of its own yet, so it plays and renders as it is.')
    expect(v.button('Mute Voice')!.disabled).toBe(true)
    await v.press('+ Effect')
    expect(cues(s)).toMatchObject([{ kind: 'sfx', at_s: 0 }])
    expect(bar('Effect').getAttribute('aria-pressed')).toBe('true')
    expect(v.text()).toContain('What it is')
    expect(s.sent).not.toHaveBeenCalled()
  })

  it('makes what is missing, and says when the words changed after', async () => {
    const s = await soundFilm()
    const id = await addCue(s.doc, s.film, { kind: 'sfx', text: 'A kettle clicks off', atS: 1 })
    const v = show(s, room(s))
    await v.press('Make 1 sound')
    expect(bar('A kettle clicks off').getAttribute('aria-label')).toContain('being made')
    await v.land()
    expect(bar('A kettle clicks off').classList.contains('made')).toBe(true)
    expect(v.button('Make 1 sound')).toBeUndefined()
    expect(v.button('Mute Effects')!.disabled).toBe(false)
    await act(async () => { await updateDoc(s.doc, (d) => { d.audio_cues![id].text = 'A kettle sings' }, 'words') })
    await v.settle()
    expect(bar('A kettle sings').textContent).toContain('Words changed')
    expect(v.button('Make 1 sound')).toBeTruthy()
  })

  it('a key held down moves a sound in one undo step; the brackets trim it; M mutes; Delete takes it out', async () => {
    const s = await soundFilm()
    const id = await addCue(s.doc, s.film, { kind: 'music', text: 'Slow piano', atS: 2, lengthS: 6 })
    const v = show(s, room(s))
    await v.settle()
    const key = async (k: string, times = 1, shiftKey = false) => {
      act(() => { for (let i = 0; i < times; i++) bar('Slow piano').dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey, bubbles: true })) })
      act(() => { bar('Slow piano')?.dispatchEvent(new KeyboardEvent('keyup', { key: k, bubbles: true })) })
      await v.settle()
    }
    await key('ArrowRight', 5)
    expect(s.cue(id).at_s).toBe(2.5)
    await act(async () => { await undo(s.doc) })
    expect(s.cue(id).at_s).toBe(2)
    await key(']', 2, true)
    expect(s.cue(id).length_s).toBe(8)
    await key('m')
    expect(s.cue(id).muted).toBe(true)
    await key('Delete')
    expect(cues(s)).toEqual([])
  })

  it('a drag moves it, an edge trims it, and a locked one stays', async () => {
    const s = await soundFilm()
    const id = await addCue(s.doc, s.film, { kind: 'music', text: 'Slow piano', atS: 2, lengthS: 6 })
    const v = show(s, room(s))
    await v.settle()
    const pps = parseFloat(bar('Slow piano').style.left) / 2
    const drag = async (el: Element, ds: number) => {
      act(() => { el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 100 })) })
      act(() => { window.dispatchEvent(new PointerEvent('pointermove', { clientX: 100 + ds * pps })) })
      act(() => { window.dispatchEvent(new PointerEvent('pointerup', { clientX: 100 + ds * pps })) })
      await v.settle()
    }
    await drag(bar('Slow piano'), 1)
    expect(s.cue(id).at_s).toBeCloseTo(3, 1)
    await drag(bar('Slow piano').querySelector('.sd-edge.tail')!, -2)
    expect(s.cue(id).length_s).toBeCloseTo(4, 1)
    await drag(bar('Slow piano').querySelector('.sd-edge.head')!, 1)
    expect([s.cue(id).at_s, s.cue(id).length_s]).toEqual([4, 3])
    await v.press('Lock')
    await drag(bar('Slow piano'), 2)
    expect(s.cue(id).at_s).toBe(4)
  })

  it('only a muted sound is struck through', () => {
    const css = readFileSync(join(__dirname, 'sound-room.css'), 'utf8')
    expect(css.split('\n').filter((l) => l.includes('line-through')).map((l) => l.split(' {')[0])).toEqual(['.sd-cue.muted .sd-words'])
  })

  it('sounds that overlap are drawn on rows of their own', () => {
    expect(rowsOf([{ startS: 0, lengthS: 3 }, { startS: 1, lengthS: 1 }, { startS: 3, lengthS: 1 }, { startS: 3.1, lengthS: 1 }], 0.5)).toEqual([0, 1, 0, 1])
  })

  it('the script lines no clip says are added in one step, each at its shot', async () => {
    const s = await soundFilm()
    await updateDoc(s.doc, (d) => {
      const shots = addShots(d, 2, { duration_s: 4 })
      const beat = newId('beat')
      d.beats[beat] = { id: beat, v: 1, field_v: {}, shot_id: shots[1].id, rank: 'a0', at_s: 1, kind: 'vo', text: 'Harbour Tea, from the first cup.' }
    }, 'shots')
    await s.doc.flush()
    const shots = shotsOf(s.doc.get(), mainStoryboard(s.doc.get())!.id)
    const list = linesToAdd(s.doc.get(), s.film.id, shots)
    expect(list).toMatchObject([{ kind: 'line', text: 'Harbour Tea, from the first cup.' }])
    const v = show(s, room(s))
    await v.settle()
    await v.press('Add 1 line from the script')
    expect(cues(s).map((c) => c.at_s)).toEqual(list.map((l) => Math.round(l.atS! * 10) / 10))
    expect(linesToAdd(s.doc.get(), s.film.id, shots)).toEqual([])
  })
})

describe('the render', () => {
  const plan: Plan = { clips: [], texts: [], lengthS: 12, missing: [] }
  it('of a film with no sound is sent as it always was, flag on or off', async () => {
    const s = await soundFilm()
    await addCue(s.doc, s.film, { kind: 'music', text: 'Slow piano' }) // written, not made: nothing plays
    const sent = async (on?: boolean) => { await sendRender(s.relay, s.runner, s.doc.get(), dataOf(s), plan, on); return s.sent.mock.calls.at(-1)![0].input }
    const off = await sent()
    expect(Object.keys(off).sort()).toEqual(['ratio', 'timeline'])
    expect(await sent(true)).toEqual(off)
  })

  it('of a film with sound carries its mix, never with the flag off, and no file in both places', async () => {
    const s = await soundFilm()
    const id = await made(s, 'line', 'The first cup of the day.', 1)
    const mix = filmMix(s.doc.get(), s.film.id)!
    const track = (sha256: string) => ({ link_id: sha256, sha256, inS: 0, outS: 3, startS: 0, gainDb: 0 }) as never
    const both = { ...plan, tracks: [track(mix.layers[0].asset), track('other')] }
    expect(withoutMixedTracks(both, mix).tracks).toEqual([track('other')])
    expect(withoutMixedTracks(both, null)).toBe(both)
    await sendRender(s.relay, s.runner, s.doc.get(), dataOf(s), plan, true)
    expect(s.sent.mock.calls.at(-1)![0].input.mix).toMatchObject({ layers: [{ bus: 'voice', atS: 1 }] })
    await sendRender(s.relay, s.runner, s.doc.get(), dataOf(s), plan)
    expect(s.sent.mock.calls.at(-1)![0].input.mix).toBeUndefined()
    expect(heardLines(s.doc.get(), s.film.id)).toEqual(['The first cup of the day.'])
    await setMuted(s.doc, id, true)
    expect(heardLines(s.doc.get(), s.film.id)).toEqual([])
  })

  it('is told what is not ready', async () => {
    const s = await soundFilm()
    const id = await made(s, 'sfx', 'A kettle clicks off', 0)
    await addCue(s.doc, s.film, { kind: 'music', text: 'Slow piano' })
    await updateDoc(s.doc, (d) => { d.audio_cues![id].text = 'A kettle sings' }, 'words')
    expect(soundChecks(s.doc.get(), s.film.id, filmMix(s.doc.get(), s.film.id)!).map((c) => c.text)).toEqual(['1 sound is mixed into the film', '1 sound was made before the words changed', '1 sound is not made yet and is left out'])
  })
})
