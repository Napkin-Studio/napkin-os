// Sound leaving the document (features/audio-studio.clan): a cue takes its takes, a film or radio ad its cues, a voice or
// an Audio file in use lets go of the cues that had it. What is left always passes the store's checks, and restore puts
// everything back.
import { describe, expect, it } from 'vitest'
import { integrity, problems } from '../../../clan-store/src'
import type { ProductionDocument } from '../contracts/types'
import { audioCuesOf, audioTakesOf, cuesOfVoice, pickedTake, radiosList, scriptOfRadio, voicesList } from '../model/selectors'
import { nodeKindOf } from '../model/scope'
import { id, SHA } from '../test/model'
import { loadJson } from '../test/schemas'
import { roots, unused } from './gc'
import { removeAudioTake, removeCue, removeMedia, removeNode, removeRadio, removeVoice, restore, voiceDeleteText, type Removal } from './remove'

/** The contract's example: a film with cues, a radio ad with cues, voices, takes and an Audio file. */
const doc = () => loadJson<ProductionDocument>('examples/document.audio.json')
const valid = (d: ProductionDocument) => expect([...problems(d), ...integrity(d as never)]).toEqual([])

/** Remove, check what is left, put it back, check it is the document again. */
function there(remove: (d: ProductionDocument) => Removal, d = doc()) {
  const before = structuredClone(d)
  const r = remove(d)
  valid(d)
  const after = structuredClone(d)
  restore(d, r)
  expect(d).toEqual(before)
  return { r, before, after }
}
const film = (d: ProductionDocument) => ({ kind: 'video' as const, id: Object.keys(d.videos)[0] })
const radio = (d: ProductionDocument) => ({ kind: 'radio' as const, id: radiosList(d)[0].id })
const withTake = (d: ProductionDocument) => Object.values(d.audio_cues!).find((c) => c.pick)!

describe('sound leaving the document', () => {
  it('a cue goes with its takes', () => {
    const cue = withTake(doc())
    const { r, after } = there((d) => removeCue(d, cue.id))
    expect(after.audio_cues![cue.id]).toBeUndefined()
    expect(audioTakesOf(after, cue.id)).toEqual([])
    expect(r.removed.map((x) => x.map)).toEqual([...audioTakesOf(doc(), cue.id).map(() => 'audio_takes'), 'audio_cues'])
  })

  it('a picked take hands the pick to the newest left, and the last one clears it', () => {
    const d = doc()
    const cue = structuredClone(withTake(d))
    for (const t of audioTakesOf(d, cue.id)) if (t.id !== cue.pick) delete d.audio_takes![t.id]
    const other = { ...structuredClone(pickedTake(d, cue)!), id: id('atk') }
    d.audio_takes![other.id] = other
    const { after } = there((x) => removeAudioTake(x, cue.pick!), d)
    expect(after.audio_cues![cue.id].pick).toBe(other.id)
    removeAudioTake(d, other.id)
    expect(d.audio_cues![cue.id].pick).toBe(cue.pick)
    removeAudioTake(d, cue.pick!)
    expect(d.audio_cues![cue.id]).not.toHaveProperty('pick')
    valid(d)
  })

  it('a radio ad takes its cues, their takes and its links; the film keeps its own', () => {
    const { r, before, after } = there((d) => removeRadio(d, radio(d).id))
    expect(after.radios).toEqual({})
    expect(audioCuesOf(after, radio(before))).toEqual([])
    expect(audioCuesOf(after, film(before))).toEqual(audioCuesOf(before, film(before)))
    expect(Object.values(after.links).some((l) => l.to.kind === 'radio')).toBe(false)
    expect(r.note).toMatch(/^with \d+ sounds?$/)
  })

  it('a film takes its cues and their takes', () => {
    const { before, after } = there((d) => removeNode(d, 'video', film(d).id))
    expect(audioCuesOf(before, film(before)).length).toBeGreaterThan(0)
    expect(audioCuesOf(after, film(before))).toEqual([])
    expect(audioCuesOf(after, radio(before))).toEqual(audioCuesOf(before, radio(before)))
  })

  it('a script leaves the sounds made from it, no longer following it', () => {
    const d = doc()
    const script = Object.keys(d.scripts)[0]
    const cue = audioCuesOf(d, radio(d))[0]
    cue.script_id = script
    const { after } = there((x) => removeNode(x, 'script', script), d)
    expect(after.audio_cues![cue.id]).not.toHaveProperty('script_id')
  })

  it('a voice in use asks first, and its lines wait for another', () => {
    const v = voicesList(doc()).find((x) => cuesOfVoice(doc(), x.id).length)!
    expect(voiceDeleteText(doc(), v.id)).toMatch(/^Delete this voice\? \d+ lines? will need another\.$/)
    const { after } = there((d) => removeVoice(d, v.id))
    expect(cuesOfVoice(after, v.id)).toEqual([])
    expect(Object.keys(after.audio_takes!)).toEqual(Object.keys(doc().audio_takes!))
    expect(voiceDeleteText(after, v.id)).toBeNull()
  })

  it('an Audio file lets go of the cues that play it', () => {
    const d = doc()
    const file = Object.values(d.media!).find((m) => m.kind === 'audio')!
    const cue = withTake(d)
    cue.media_id = file.id
    const { after } = there((x) => removeMedia(x, file.id), d)
    expect(after.audio_cues![cue.id]).not.toHaveProperty('media_id')
    expect(after.audio_cues![cue.id].pick).toBe(cue.pick)
  })
})

describe('sound, elsewhere in the document', () => {
  it('Clean up keeps every take, picked or not', () => {
    const d = doc()
    const spare = { ...structuredClone(Object.values(d.audio_takes!)[0]), id: id('atk'), asset: SHA('7') }
    d.audio_takes![spare.id] = spare
    const keep = roots(d, [])
    for (const t of Object.values(d.audio_takes!)) expect(keep.has(t.asset)).toBe(true)
    d.assets[SHA('7')] = { ...Object.values(d.assets)[0], sha256: SHA('7') }
    expect(unused(d, [])).not.toContain(SHA('7'))
    removeAudioTake(d, spare.id)
    expect(unused(d, [])).toContain(SHA('7'))
  })

  it('a radio ad is a node, and knows its script', () => {
    const d = doc()
    const r = radio(d).id
    expect(nodeKindOf(d, r)).toBe('radio')
    const link = Object.values(d.links).find((l) => l.role === 'drives' && l.to.id === r)
    expect(scriptOfRadio(d, r)?.id).toBe(link?.from.id)
  })
})
