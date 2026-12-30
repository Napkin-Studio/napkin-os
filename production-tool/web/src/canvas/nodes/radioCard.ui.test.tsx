// @vitest-environment happy-dom
// The Radio ad's card (features/audio-studio.clan): what it says as the ad is made, and its name typed in place. A project
// that holds one opened with sound off is adapter/own/radioOff.ui.test.tsx.

import { act } from 'react'
import { afterEach, describe, expect, it } from 'vitest'

import { ServicesContext, ShellContext, type Services } from '../../app/context'
import type { AudioCue, AudioTake, ProductionDocument } from '../../contracts/types'
import { updateDoc } from '../../doc/store'
import { asset, job, SHA } from '../../test/model'
import { show, soundFilm, unmount } from '../../test/soundKit'
import { NodeCard } from './cards'

const RAD = 'rad_01K7D000000000000000000AR1'
const CUE = (n: number) => `cue_01K7D000000000000000000AC${n}`
const TAKE = 'atk_01K7D000000000000000000AT1'
const fresh = (id: string) => ({ id, v: 1, field_v: {} })
const NAMED = { name: 'Harbour Tea' }
const INDEX = { get: () => NAMED, subscribe: () => () => {} }
afterEach(unmount)

/** Two lines, the first with a take. */
function fill(d: ProductionDocument, radio: string) {
  const owner = { kind: 'radio' as const, id: radio }
  d.assets[SHA('a')] = asset(SHA('a'), 'audio' as never, { mime: 'audio/wav' })
  d.audio_takes = { [TAKE]: { ...fresh(TAKE), cue_id: CUE(1), asset: SHA('a'), duration_s: 2, model: '', performed: 'First light.', words: 'First light.', how: 'made' } as AudioTake }
  d.audio_cues = {
    [CUE(1)]: { ...fresh(CUE(1)), owner, kind: 'line', text: 'First light.', order_key: 'a1', pick: TAKE } as AudioCue,
    [CUE(2)]: { ...fresh(CUE(2)), owner, kind: 'line', text: 'Tea first.', order_key: 'a2' } as AudioCue,
  }
}

describe('the Radio ad card', () => {
  async function card(renaming = false) {
    const s = await soundFilm()
    await updateDoc(s.doc, (d) => { d.radios = { [RAD]: { ...fresh(RAD), title: 'Morning', length_s: 20, target: 'radio' } } }, 'add a radio ad')
    const v = show(s, <ShellContext.Provider value={{ index: INDEX } as never}><ServicesContext.Provider value={{ ...s.deps, project: { id: 'p' } } as unknown as Services}><NodeCard kind="radio" id={RAD} onOpen={() => {}} renaming={renaming} /></ServicesContext.Provider></ShellContext.Provider>)
    const change = (what: string, fn: (d: ProductionDocument) => void) => act(async () => { await updateDoc(s.doc, fn, what) })
    return { ...s, ...v, change }
  }

  it('empty, then lines recorded, words changed, too long, being made, failed, and play once it is mixed', async () => {
    const t = await card()
    expect(t.text()).toContain('Morning')
    expect(t.text()).toContain('20 s')
    expect(t.text()).toContain('Nothing in it yet')
    await t.change('fill', (d) => fill(d, RAD))
    expect(t.text()).toContain('1 of 2 lines recorded')
    expect(t.host.querySelector('.rad-bars')!.getAttribute('aria-label')).toBe('2 sounds in the ad')
    expect(t.button('Play Morning')).toBeUndefined()
    await t.change('other words', (d) => { d.audio_cues![CUE(1)].text = 'Last light.' })
    expect(t.text()).toContain('1 sound was made before the words changed')
    await t.change('a long take', (d) => { d.audio_takes![TAKE].duration_s = 40 })
    expect(t.text()).toMatch(/ s too long/)
    const node = { kind: 'radio' as const, id: RAD }
    let id = ''
    await t.change('a job', (d) => { const j = job(d, 'audio_mix', [], null, { state: 'submitted', node }); d.jobs[j.id] = j; id = j.id })
    expect(t.text()).toContain('Mixing the ad')
    await t.change('it fails', (d) => { d.jobs[id].state = 'failed' })
    expect(t.text()).toContain('The last one did not work')
    await t.change('a mix', (d) => { const j = job(d, 'audio_mix', [], SHA('a'), { state: 'completed', node }); d.jobs[j.id] = j })
    expect(t.text()).toContain('ad made')
    expect([...t.host.querySelectorAll('button')].some((b) => /play/i.test(b.getAttribute('aria-label') ?? ''))).toBe(true)
  })

  it('is renamed in place: Enter keeps the name', async () => {
    const t = await card(true)
    const box = t.host.querySelector('[aria-label="Radio ad name"]') as HTMLInputElement
    act(() => { box.value = 'Evening'; box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    await t.settle()
    expect(t.doc.get().radios![RAD].title).toBe('Evening')
  })
})
