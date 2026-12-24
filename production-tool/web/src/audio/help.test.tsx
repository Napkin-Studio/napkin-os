// @vitest-environment happy-dom
// The Producer's help with an ad's sound (features/audio-studio.clan): a plan accepted in part and in one undo step, a
// reading made only when it is picked, and a review that points at sounds and changes nothing. All text jobs.

import { act } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import type { AudioOwner, SoundPlan } from '../contracts/types'
import { undo } from '../doc/undo'
import { updateDoc } from '../doc/store'
import { purposeOf } from '../model/purpose'
import { newUlidId } from '../../../clan-store/src'
import { show, soundFilm, unmount } from '../test/soundKit'
import { CueInspector } from './CueInspector'
import { addCue, addVoice, setNote, setPerformed, setWords, takesOfCue } from './cues'
import { acceptPlan, planFound, planItems, readingsFound, reviewFound, sendPlan, sendReadings, sendReview, soundBrief, takeReading } from './help'
import { cuesOf, filmLayers } from './kit'
import { lastMix } from './lastMix'
import { performedOf, sendCue, sendMix } from './send'
import { SoundPlanner, SoundReview } from './SoundHelp'

afterEach(unmount)
const ops = (s: Awaited<ReturnType<typeof soundFilm>>) => s.sent.mock.calls.map((c) => c[0].op)

describe('Plan the sound', () => {
  it('becomes sounds only when accepted, in part, in one undo step, and nothing is made', async () => {
    const s = await soundFilm()
    const line = await addCue(s.doc, s.film, { kind: 'line', text: 'The first cup of the day.', atS: 2 })
    const v = show(s, <SoundPlanner owner={s.film} brief={(note) => soundBrief(s.doc.get(), s.film, { lengthS: 12, note })} />)
    await v.type('What you want, if you know', 'Almost no music')
    await v.press('Plan the sound')
    expect(s.sent.mock.calls[0][0].input).toEqual({ soundPlan: { kind: 'film', lengthS: 12, note: 'Almost no music', lines: [{ text: 'The first cup of the day.', atS: 2 }] } })
    await v.land()
    expect(v.text()).toContain('A kettle clicks off')
    expect(v.text()).toContain('Voice-over: Warm and unhurried')
    expect(cuesOf(s.doc.get(), s.film)).toHaveLength(1)
    // All but the music.
    const music = [...document.querySelectorAll('label.au-item')].find((l) => l.textContent!.includes('piano'))!.querySelector('input')!
    act(() => music.click())
    await v.settle()
    await v.press('Add 2 to the ad')
    expect(cuesOf(s.doc.get(), s.film).map((c) => [c.kind, c.at_s, c.length_s])).toEqual([['sfx', 0, 2], ['line', 2, undefined]])
    expect(s.cue(line).note).toBe('As if to one person')
    expect(v.text()).toContain('Added')
    expect(ops(s)).toEqual(['sound_plan'])
    await undo(s.doc)
    expect(cuesOf(s.doc.get(), s.film)).toHaveLength(1)
    expect(s.cue(line).note).toBeUndefined()
    await v.settle()
    await v.press('Put away')
    expect(planFound(s.doc.get(), s.ui.get(), s.film)).toBeUndefined()
  })

  it('goes into a radio ad in its order: music under all of it, then what follows each line, with pauses', async () => {
    const s = await soundFilm()
    const owner: AudioOwner = { kind: 'radio', id: newUlidId('rad') }
    await updateDoc(s.doc, (d) => { d.radios = { ...d.radios, [owner.id]: { id: owner.id, v: 1, field_v: {}, title: 'Harbour Tea 30', length_s: 30, target: 'radio' } } }, 'radio')
    for (const text of ['One in the pot?', 'Always.']) await addCue(s.doc, owner, { kind: 'line', text })
    await sendPlan(s.deps, s.ui.get(), owner, soundBrief(s.doc.get(), owner, { lengthS: 30 }))
    await s.land()
    const jobId = planFound(s.doc.get(), s.ui.get(), owner)!.jobId
    const plan: SoundPlan = {
      casting: [], music: { use: true, brief: 'Soft piano' }, silence: [{ afterLine: 1, why: 'Let it land' }],
      cues: [{ kind: 'sfx', text: 'Kettle', purpose: 'Opens it', afterLine: 0 }, { kind: 'sfx', text: 'Pour', purpose: 'Answers', afterLine: 1 }, { kind: 'sfx', text: 'Cup down', purpose: 'Ends', afterLine: 2 }],
    }
    s.ui.update((u) => { u.jobs[jobId].soundPlan = plan }, 'plan')
    const items = planItems(s.doc.get(), owner, s.ui.get().jobs[jobId].request!.input.soundPlan!, plan)
    await acceptPlan(s.doc, s.ui.get(), owner, jobId, new Set(items.map((x) => x.id)))
    expect(cuesOf(s.doc.get(), owner).map((c) => [c.kind, c.text, !!c.under])).toEqual([
      ['music', 'Soft piano', true], ['sfx', 'Kettle', false], ['line', 'One in the pot?', false], ['sfx', 'Pour', false], ['pause', '', false], ['line', 'Always.', false], ['sfx', 'Cup down', false],
    ])
    expect(planFound(s.doc.get(), s.ui.get(), owner)!.items.filter((x) => x.add).map((x) => x.added)).toEqual([true, true, true, false, true])
  })
})

describe('Try other readings', () => {
  it('a read is made only of the one picked, and one already made is used again', async () => {
    const s = await soundFilm()
    const voiceId = await addVoice(s.doc, { name: 'Narrator', providerVoice: 'mock-voice-aoife', about: 'Warm' })
    const id = await addCue(s.doc, s.film, { kind: 'line', text: 'The first cup of the day.', voiceId })
    const v = show(s, <CueInspector cueId={id} />)
    await v.press('Try other readings')
    expect(s.sent.mock.calls[0][0].input).toEqual({ reading: { text: 'The first cup of the day.', voice: 'Warm' } })
    await v.land()
    expect(ops(s)).toEqual(['readings'])
    expect(v.text()).toContain('[softly] The first cup of the day.')
    await v.press('Make the reading Closer')
    await v.land()
    expect(ops(s)).toEqual(['readings', 'vo'])
    expect(s.sent.mock.calls[1][0].input).toMatchObject({ performed: '[softly] The first cup of the day.', text: 'The first cup of the day.' })
    expect(v.text()).toContain('Picked')
    await v.press('Make the reading Plain')
    await v.land()
    await takeReading(s.deps, s.ui.get(), id, '[softly] The first cup of the day.')
    expect(ops(s)).toEqual(['readings', 'vo', 'vo'])
    expect(s.cue(id).pick).toBe(takesOfCue(s.doc.get(), id)[0].id)
    // Of other words, they are not this line's any more.
    await setWords(s.doc, id, 'The last cup of the day.')
    expect(readingsFound(s.doc.get(), s.ui.get(), id)).toBeUndefined()
    await expect(sendReadings(s.deps, s.ui.get(), await addCue(s.doc, s.film, { kind: 'line' }))).rejects.toThrow('Write the line first')
  })

  it('a plain reading beats an old note; a new note beats a picked reading', async () => {
    const s = await soundFilm()
    const id = await addCue(s.doc, s.film, { kind: 'line', text: 'Always.', note: 'slower' })
    await setPerformed(s.doc, id, 'Always.')
    expect(performedOf(s.cue(id))).toBe('Always.')
    await setNote(s.doc, id, 'brighter')
    expect(performedOf(s.cue(id))).toBe('[brighter] Always.')
  })
})

describe('Review the sound', () => {
  it('waits for a check, lists its fixes with a way to each sound, and changes nothing', async () => {
    const s = await soundFilm()
    const id = await addCue(s.doc, s.film, { kind: 'sfx', text: 'A kettle clicks off', atS: 1 })
    await sendCue(s.deps, s.ui.get(), id)
    await s.land()
    const mix = () => filmLayers(s.doc.get(), s.film.id)
    const found = () => lastMix(s.doc.get(), s.ui.get(), s.film, mix())
    const brief = () => soundBrief(s.doc.get(), s.film, { lengthS: 12 })
    await expect(sendReview(s.deps, s.ui.get(), s.film, brief(), found())).rejects.toThrow('Check the sound first')
    await sendMix(s.deps, s.ui.get(), s.film, mix())
    await s.land()
    const before = JSON.stringify(s.doc.get().audio_cues)
    const seen: string[] = []
    const v = show(s, <SoundReview owner={s.film} brief={brief} found={found()} onPick={(x) => seen.push(x)} />)
    await v.press('Review the sound')
    expect(s.sent.mock.calls.at(-1)![0].input.soundReview).toMatchObject({ cues: [{ id, kind: 'sfx', atS: 1 }], report: { checks: { loudness: true } } })
    await v.land()
    expect(v.text()).toContain('Bring it in half a second sooner')
    await v.press('Show effect “A kettle clicks off”')
    expect(seen).toEqual([id])
    expect(JSON.stringify(s.doc.get().audio_cues)).toBe(before)
    await setWords(s.doc, id, 'A kettle sings')
    expect(reviewFound(s.doc.get(), s.ui.get(), s.film)!.current).toBe(false)
    const kinds = Object.values(s.doc.get().jobs).map((j) => purposeOf(j)?.for)
    expect(kinds).toEqual(expect.arrayContaining(['cue', 'sound_mix', 'sound_review']))
  })
})
