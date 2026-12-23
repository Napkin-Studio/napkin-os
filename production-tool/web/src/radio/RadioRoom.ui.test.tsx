// @vitest-environment happy-dom
// The Radio room (features/audio-studio.clan) over a real document and the mock relay: off and missing, empty, the list in
// order, each edit one undo step, what is left to do, words changed, a sound that failed, and the mix with its two files.

import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { newUlidId } from '../../../clan-store/src'
import { ServicesContext, ShellContext, type Services } from '../app/context'
import { CONFIGS } from '../contracts/load'
import type { AudioCue, AudioTake } from '../contracts/types'
import { updateDoc } from '../doc/store'
import { undo } from '../doc/undo'
import { mainScript } from '../model/selectors'
import { asset, SHA } from '../test/model'
import { show, soundFilm, unmount } from '../test/soundKit'
import { radioCues } from './radio'

// The bar (its menu, Share, Undo) is the shell's own, tested there; the room gives it its title and its primary.
vi.mock('../ui/chrome/TopBars', () => ({ EditorBar: (p: { title: string; right?: React.ReactNode; primary?: React.ReactNode }) => <header><b>{p.title}</b>{p.right}{p.primary}</header> }))
vi.mock('../stages/InputsStrip', () => ({ InputsStrip: () => null }))
const { RadioRoom } = await import('./RadioRoom')

const RAD = 'rad_01K7D000000000000000000AR1'
const VCE = 'vce_01K7D000000000000000000AV1'
const CUE = (n: number) => `cue_01K7D000000000000000000AC${n}`
const TAKE = (n: number) => `atk_01K7D000000000000000000AT${n}`
const NAMED = { name: 'Harbour Tea' }
const INDEX = { get: () => NAMED, subscribe: () => () => {} }
const fresh = (id: string) => ({ id, v: 1, field_v: {} })
afterEach(unmount)

async function room({ sound = true, radio = true }: { sound?: boolean; radio?: boolean } = {}) {
  const s = await soundFilm()
  s.ui.update((u) => { u.configChoice = 'remote' }, 'test')
  const remoteConfig = { ...CONFIGS.live, flags: { ...CONFIGS.live.flags, ...(sound ? { sound: true } : {}) } }
  if (radio) await updateDoc(s.doc, (d) => { d.radios = { [RAD]: { ...fresh(RAD), title: 'Harbour Tea', length_s: 20, target: 'radio' } } }, 'add a radio ad')
  const ui = show(s, <ServicesContext.Provider value={{ ...s.deps, remoteConfig, project: { id: 'p' } } as unknown as Services}><ShellContext.Provider value={{ index: INDEX } as never}><RadioRoom /></ShellContext.Provider></ServicesContext.Provider>)
  const rows = () => [...document.querySelectorAll('.rr-row')].map((r) => r.getAttribute('data-cue'))
  const pick = (n: number) => act(() => { document.querySelector(`[data-cue="${CUE(n)}"]`)!.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
  const back = async () => { await act(async () => { await undo(s.doc) }); await ui.settle() }
  return { ...s, ...ui, rows, pick, back, d: () => s.doc.get(), cues: () => radioCues(s.doc.get(), RAD) }
}
type R = Awaited<ReturnType<typeof room>>

const cue = (n: number, x: Partial<AudioCue>): AudioCue => ({ ...fresh(CUE(n)), owner: { kind: 'radio', id: RAD }, kind: 'line', text: '', order_key: `a${n}`, ...x }) as AudioCue
/** Music under, a line with two takes, and an effect with nothing made. */
const fill = (t: R) => act(async () => {
  await updateDoc(t.doc, (d) => {
    d.assets[SHA('a')] = asset(SHA('a'), 'audio' as never, { mime: 'audio/wav' })
    d.voices = { [VCE]: { ...fresh(VCE), name: 'Harbour voice', provider: 'elevenlabs', model: 'eleven_v4', provider_voice: 'mock-voice-aoife' } }
    const take = (n: number, c: number, words: string): AudioTake => ({ ...fresh(TAKE(n)), cue_id: CUE(c), asset: SHA('a'), duration_s: 1 + n, model: '', performed: words, words, how: 'made' })
    d.audio_takes = { [TAKE(1)]: take(1, 2, 'First light.'), [TAKE(2)]: take(2, 2, 'First light.'), [TAKE(3)]: take(3, 1, 'Slow piano') }
    d.audio_cues = {
      [CUE(1)]: cue(1, { kind: 'music', text: 'Slow piano', under: true, pick: TAKE(3) }),
      [CUE(2)]: cue(2, { text: 'First light.', who: 'MARA', voice_id: VCE, pick: TAKE(2) }),
      [CUE(3)]: cue(3, { kind: 'sfx', text: 'A kettle clicks off' }),
    }
  }, 'fill')
})

describe('the Radio room', () => {
  it('with sound off: says so with a way back, and the ad is kept', async () => {
    const t = await room({ sound: false })
    expect(t.text()).toContain('Radio is off right now.')
    await t.press('‹ Back to the canvas')
    expect(t.ui.get().stage).toBe('character')
    expect(t.d().radios![RAD]).toBeTruthy()
  })

  it('with no radio ad in the project: says where one is made', async () => {
    expect((await room({ radio: false })).text()).toContain('No radio ad here.')
  })

  it('empty, then a line and a pause after it: each is one undo step', async () => {
    const t = await room()
    expect(t.text()).toContain('Nothing in this ad yet.')
    await t.press('+ Voice line')
    await t.type('Words of Line 1', 'Tea before the tide.')
    await t.press('+ Pause')
    expect(t.cues().map((c) => [c.kind, c.text])).toEqual([['line', 'Tea before the tide.'], ['pause', '']])
    await t.back()
    expect(t.cues().map((c) => c.text)).toEqual(['Tea before the tide.'])
    await t.back()
    expect(t.cues().map((c) => c.text)).toEqual([''])
  })

  it('reads its linked script in one step', async () => {
    const t = await room()
    await act(async () => {
      await updateDoc(t.doc, (d) => {
        const sc = mainScript(d)!.id
        const scene = newUlidId('scene')
        d.scenes[scene] = { ...fresh(scene), script_id: sc, rank: 'a0', heading: '', text: 'SFX: Gulls\n\nMARA: Not again.' } as never
        const l = newUlidId('link')
        d.links[l] = { ...fresh(l), from: { kind: 'script', id: sc }, to: { kind: 'radio', id: RAD }, role: 'drives' } as never
      }, 'write and link the script')
    })
    await t.press('Bring in the script')
    expect(t.cues().map((c) => [c.kind, c.who, c.text])).toEqual([['sfx', undefined, 'Gulls'], ['line', 'MARA', 'Not again.']])
    expect(t.text()).not.toContain('say different things')
    await t.type('Words of Line 2', 'Again.')
    expect(t.text()).toContain('The script and this ad say different things.')
    await t.press('Use the script’s words')
    expect(t.cues()[1].text).toBe('Not again.')
  })

  it('moves a sound with its button or Alt and an arrow; removes one with its takes, and undo brings them back', async () => {
    const t = await room()
    await fill(t)
    expect(t.rows()).toEqual([CUE(1), CUE(2), CUE(3)])
    expect(t.button('Move Music 1 earlier')!.disabled).toBe(true)
    await t.press('Move Line 2 earlier')
    expect(t.rows()).toEqual([CUE(2), CUE(1), CUE(3)])
    act(() => { document.querySelector('[aria-label="Words of Line 1"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true })) })
    await t.settle()
    expect(t.rows()).toEqual([CUE(1), CUE(2), CUE(3)])
    expect(document.querySelector('.pt-sr[aria-live="polite"]')!.textContent).toBe('Moved to 2 of 3')
    await t.press('Remove Line 2')
    expect(t.rows()).toEqual([CUE(1), CUE(3)])
    expect(Object.keys(t.d().audio_takes!)).toEqual([TAKE(3)])
    await t.back()
    expect(t.rows()).toEqual([CUE(1), CUE(2), CUE(3)])
    expect(Object.keys(t.d().audio_takes!).sort()).toEqual([TAKE(1), TAKE(2), TAKE(3)])
  })

  it('Escape gives the words back; under, the take, the voice and the booked length are kept', async () => {
    const t = await room()
    await fill(t)
    const f = document.querySelector('[aria-label="Words of Line 2"]') as HTMLTextAreaElement
    act(() => {
      f.focus()
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(f, 'Something else.')
      f.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => { f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    await t.settle()
    expect(t.cues()[1].text).toBe('First light.')
    act(() => (document.querySelector('.rr-under input') as HTMLInputElement).click())
    await t.settle()
    expect(t.cues()[0].under).toBeUndefined()
    t.pick(2)
    await t.press('Use take v1')
    expect(t.cues()[1].pick).toBe(TAKE(1))
    await t.press('30 seconds')
    expect(t.d().radios![RAD].length_s).toBe(30)
    expect(t.text()).toContain('MARA Harbour voice')
  })

  it('says what is left: words changed since it was made, and too long in seconds', async () => {
    const t = await room()
    await fill(t)
    expect(t.text()).toContain('1 left to do')
    await t.type('Words of Line 2', 'Last light.')
    expect(t.text()).toContain('2 left to do')
    expect(document.querySelector(`[data-cue="${CUE(2)}"]`)!.textContent).toContain('The words changed since this was made. Make it again.')
    expect(t.button('Check the sound')!.disabled).toBe(true)
    await act(async () => { await updateDoc(t.doc, (d) => { d.audio_takes![TAKE(2)].duration_s = 40 }, 'a long take') })
    expect(document.querySelector('.rr-fit')!.textContent).toMatch(/seconds too long\. Cut some words\./)
  })

  it('makes what is missing after asking, mixes it into a WAV and an MP3, and says when the ad changed since', async () => {
    const t = await room()
    await fill(t)
    await t.press('Make 1 sound')
    expect(t.sent).not.toHaveBeenCalled()
    await t.press('Make')
    expect(t.sent.mock.calls.map((c) => c[0].op)).toEqual(['sfx'])
    await t.land()
    expect(t.cue(CUE(3)).pick).toBeTruthy()
    expect(t.text()).toContain('Every sound is ready')
    await act(async () => { await updateDoc(t.doc, (d) => { for (const c of [CUE(1), CUE(2)]) d.audio_cues![c].muted = true }, 'only the made one') })
    await t.press('Check the sound')
    await t.land()
    expect(t.sent.mock.calls.at(-1)![0]).toMatchObject({ op: 'audio_mix', input: { lengthS: 20, mix: { target: { i: -16, tp: -1 } } } })
    expect(document.querySelectorAll('.rr-files .dlbtn')).toHaveLength(2)
    expect(t.text()).not.toContain('The sound changed since this check.')
    expect(document.querySelector('.rr-files .dlbtn')!.getAttribute('title')).toBe('Download the WAV')
    // The review reads that check; Show goes to its sound, and nothing in the ad changes.
    const was = JSON.stringify(t.cues())
    await t.press('Review the sound')
    await t.land()
    await t.press('Show effect “A kettle clicks off”')
    expect(document.querySelector('.rr-row.on')!.getAttribute('data-cue')).toBe(CUE(3))
    expect(JSON.stringify(t.cues())).toBe(was)
    await t.press('15 seconds')
    expect(t.button('Review again')!.disabled).toBe(true)
    expect(t.text()).toContain('The sound changed since this check.')
  })

  it('leaves a locked sound out of Make, and says why', async () => {
    const t = await room()
    await fill(t)
    await act(async () => { await updateDoc(t.doc, (d) => { d.audio_cues![CUE(3)].locked = true }, 'lock') })
    expect(t.button('Make 1 sound')).toBeUndefined()
    expect(t.button('Make Effect 3')!.disabled).toBe(true)
    expect(document.querySelector(`[data-cue="${CUE(3)}"]`)!.textContent).toContain('It is locked: unlock it first.')
  })

  it('the plan needs a line; what is picked goes in as one step, a silence as a 1 second pause, and nothing is made', async () => {
    const t = await room()
    expect(t.button('Plan the sound')!.disabled).toBe(true)
    await fill(t)
    await t.press('Plan the sound')
    await t.land()
    // The mock plans no silence: give the plan one, as the Producer would.
    act(() => t.ui.update((u) => { for (const j of Object.values(u.jobs)) if (j.soundPlan) j.soundPlan = { ...j.soundPlan, silence: [{ afterLine: 1, why: 'Let it land' }] } }, 'test'))
    await t.settle()
    expect(t.text()).toContain('A light piano line that leaves room for the voice')
    // The effect it plans is in the ad already, so it is not offered again.
    const sent = t.sent.mock.calls.length
    const before = t.cues().length
    await t.press('Add 3 to the ad')
    const at = t.cues()
    expect(at).toHaveLength(before + 2)
    const line = at.findIndex((c) => c.id === CUE(2))
    expect(at[line]).toMatchObject({ note: 'As if to one person' })
    expect(at[line + 1]).toMatchObject({ kind: 'pause', length_s: 1 })
    expect(at.find((c) => c.kind === 'music' && c.id !== CUE(1))).toMatchObject({ under: true })
    expect(t.sent.mock.calls).toHaveLength(sent)
    await t.back()
    expect(t.cues()).toHaveLength(before)
  })

  it('a sound that did not work says so in its row, with a way to try again', async () => {
    const t = await room()
    await fill(t)
    await t.press('Make Effect 3')
    await act(async () => { await updateDoc(t.doc, (d) => { for (const j of Object.values(d.jobs)) { j.state = 'failed'; j.error = { code: 'provider_unavailable', message: 'The sound maker is not answering.', retryable: true } as never } }, 'fail') })
    const row = document.querySelector(`[data-cue="${CUE(3)}"]`)!
    expect(row.querySelector('[role="alert"]')!.textContent).toContain('The sound maker is not answering.')
    expect([...row.querySelectorAll('button')].some((b) => b.textContent === 'Try again')).toBe(true)
  })

  it('every control has a name', async () => {
    const t = await room()
    await fill(t)
    t.pick(2)
    const bare = [...t.host.querySelectorAll<HTMLElement>('button, input:not([hidden]), select, textarea')].filter((x) =>
      !(x.getAttribute('aria-label') || x.textContent?.trim() || x.closest('label')?.textContent?.trim() || (x.id && document.querySelector(`label[for="${x.id}"]`))))
    expect(bare.map((x) => x.outerHTML)).toEqual([])
  })
})
