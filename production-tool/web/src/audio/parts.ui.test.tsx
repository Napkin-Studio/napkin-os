// @vitest-environment happy-dom
// The shared sound parts as a person uses them (features/audio-studio.clan): a line written, given a voice, made, made
// again, listened to and checked in the mix, with every state said in words.

import { act } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { updateDoc } from '../doc/store'
import { SOUND_OFF } from '../jobs/errorWords'
import { CueInspector } from './CueInspector'
import { addCue, addVoice, setLevel, setWords, takesOfCue } from './cues'
import { filmLayers } from './kit'
import { MixCheck } from './MixCheck'
import { sendCue } from './send'
import { show, soundFilm, unmount } from '../test/soundKit'

afterEach(unmount)

describe('a line in its panel', () => {
  it('from no voice to a take in use, then again', async () => {
    const s = await soundFilm()
    const id = await addCue(s.doc, s.film, { kind: 'line', text: 'The first cup of the day.', atS: 1.5 })
    const v = show(s, <CueInspector cueId={id} />)
    await v.settle()
    expect(v.text()).toContain('Pick a voice, then make it.')
    expect(v.button('Make it')!.disabled).toBe(true)
    // With no voice in the project, the ready ones are listed at once.
    await v.land()
    await v.press('Use Aoife')
    expect(s.cue(id).voice_id).toBe(Object.keys(s.doc.get().voices!)[0])
    expect(v.text()).toContain('Nothing is made yet.')
    await v.press('Make it')
    expect(v.button('Making…')!.disabled).toBe(true)
    expect(v.text()).toContain('Waiting its turn…')
    await v.land()
    expect(v.text()).toContain('In use')
    expect(v.host.querySelector('.au-todo')).toBeNull()
    await v.press('Make again')
    await v.land()
    expect(takesOfCue(s.doc.get(), id)).toHaveLength(2)
    await v.press('Use take v1')
    expect(s.cue(id).pick).toBe(takesOfCue(s.doc.get(), id)[0].id)
  })

  it('a long direction is hinted at and still made; one read out loud says so', async () => {
    const s = await soundFilm()
    const voiceId = await addVoice(s.doc, { name: 'Narrator', providerVoice: 'mock-voice-aoife' })
    const id = await addCue(s.doc, s.film, { kind: 'line', text: 'Always.', voiceId })
    const v = show(s, <CueInspector cueId={id} />)
    await v.type('How to say it', 'Half asleep, amused')
    expect(v.text()).not.toContain('Longer directions')
    await v.type('How to say it', 'Shouting, one word at a time')
    expect(v.text()).toContain('Keep it to two or three words. Longer directions can be read out loud.')
    await v.press('Make it')
    expect(s.sent.mock.calls.at(-1)![0].input.performed).toBe('[shouting] [one word at a time] Always.')
    await v.land()
    await act(async () => { await updateDoc(s.doc, (d) => { d.audio_takes![s.cue(id).pick!].check = { ok: false, missed: [], added: ['one', 'word', 'at', 'a', 'time'] } }, 'check') })
    await v.settle()
    expect(v.text().split('It read the direction out loud. Shorten it and make it again.')).toHaveLength(3)
  })

  it('a voice from the library is added first, then used', async () => {
    const s = await soundFilm()
    const id = await addCue(s.doc, s.film, { kind: 'line', text: 'Harbour Tea.' })
    const v = show(s, <CueInspector cueId={id} />)
    await v.land()
    await v.press('More voices')
    await v.land()
    await v.press('Use Bram')
    expect(s.sent.mock.calls.at(-1)![0].input.voices).toMatchObject({ from: 'add', voiceId: 'mock-library-bram', ownerId: 'mock-owner-1' })
    expect(s.cue(id).voice_id).toBeUndefined()
    await v.land()
    await v.settle()
    expect(s.doc.get().voices![s.cue(id).voice_id!]).toMatchObject({ name: 'Bram', provider_voice: 'mock-library-bram' })
  })

  it('says when the words changed, and when the words were not all said; listening is only on request', async () => {
    const s = await soundFilm()
    const voiceId = await addVoice(s.doc, { name: 'Narrator', providerVoice: 'mock-voice-aoife' })
    const id = await addCue(s.doc, s.film, { kind: 'line', text: 'Two for a morning. #mishear', voiceId })
    const v = show(s, <CueInspector cueId={id} />)
    await v.press('Make it')
    await v.land()
    expect(s.sent.mock.calls.map((c) => c[0].op)).toEqual(['vo'])
    await v.press('Check the words')
    await v.land()
    expect(v.text()).toContain('The voice missed “#mishear”.')
    await v.type('Words', 'One for a morning.')
    expect(s.cue(id).text).toBe('One for a morning.')
    expect(v.text()).toContain('The words changed since this was made. Make it again.')
  })

  it('a workspace without sound is told plainly, and is not offered to try again', async () => {
    const s = await soundFilm({ soundOff: true })
    const id = await addCue(s.doc, s.film, { kind: 'sfx', text: 'A kettle lid settles' })
    const v = show(s, <CueInspector cueId={id} />)
    await v.press('Make it')
    await v.land()
    expect(v.host.querySelector('[role="alert"]')!.textContent!.trim()).toBe(SOUND_OFF)
  })

  it('a locked sound stays as it is; a deleted one comes back with its takes on Undo', async () => {
    const s = await soundFilm()
    const id = await addCue(s.doc, s.film, { kind: 'sfx', text: 'A kettle lid settles' })
    const v = show(s, <CueInspector cueId={id} />)
    await v.press('Make it')
    await v.land()
    await v.press('Lock')
    expect(v.button('Make again')!.disabled).toBe(true)
    expect(v.button('Delete')!.disabled).toBe(true)
    await v.press('Locked')
    await v.press('Delete')
    expect(s.cue(id)).toBeUndefined()
    expect(takesOfCue(s.doc.get(), id)).toEqual([])
    await s.doc.undo!()
    expect(takesOfCue(s.doc.get(), id)).toHaveLength(1)
  })
})

describe('the mix check', () => {
  it('is offered once there is a sound, reads plainly, and says when the sound changed since', async () => {
    const s = await soundFilm()
    const id = await addCue(s.doc, s.film, { kind: 'music', text: 'Slow piano, one hand' })
    const mix = () => filmLayers(s.doc.get(), s.film.id)
    let v = show(s, <MixCheck owner={s.film} mix={mix()} lengthS={12} target="online" />)
    expect(v.button('Check the sound')!.disabled).toBe(true)
    unmount()
    await sendCue(s.deps, s.ui.get(), id, 12)
    await s.land()
    v = show(s, <MixCheck owner={s.film} mix={mix()} lengthS={12} target="online" />)
    await v.press('Check the sound')
    await v.land()
    expect(v.text()).toContain('12.0 s, right on time')
    expect(v.text()).toContain('Right for where it plays')
    expect(v.text()).not.toContain('changed since')
    unmount()
    await setLevel(s.doc, id, -6)
    await setWords(s.doc, id, 'Slow piano, two hands')
    v = show(s, <MixCheck owner={s.film} mix={mix()} lengthS={12} target="online" />)
    expect(v.text()).toContain('The sound changed since this check.')
  })
})
