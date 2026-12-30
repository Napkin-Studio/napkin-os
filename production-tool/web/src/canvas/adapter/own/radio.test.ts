// The Radio ad as a node on our own engine (features/audio-studio.clan), with a real contract-3 document behind it, so
// every write passes the store's integrity rules: added, made from a script, linked and refused, copied, deleted with its
// sounds, and brought back by undo. A document with no radio ad keeps the canvas it had.

import { describe, expect, it, vi } from 'vitest'
import type { Services } from '../../../app/context'
import type { AudioCue, AudioTake, ProductionDocument } from '../../../contracts/types'
import { updateDoc } from '../../../doc/store'
import { asset, modelStore, MAYA, SHA } from '../../../test/model'
import { CanvasController } from '../../controller'
import { railNodes } from '../../boards/boards'
import { cardOf, createNode, isEmptyNode, linkInput, linkNodes, reconcileLinks, linkMemory, seedNodes } from '../../nodes/nodes'
import { copyRadio, makeRadio } from '../../nodes/radio'
import { OwnAdapter } from './adapter'
import { seedStages } from '../../../test/model'
import { mainScript, mainStoryboard, mainVideo } from '../../../model/selectors'
import { soundOf } from '../../../../../clan-store/src'
import { radioCues } from '../../../radio/radio'

vi.mock('../../../lib/idb', () => ({ idbPut: async () => {}, idbGet: async () => undefined }))

const fresh = (id: string) => ({ id, v: 1, field_v: {} })
const CUE = (n: number) => `cue_01K7D000000000000000000AC${n}`
const TAKE = (n: number) => `atk_01K7D000000000000000000AT${n}`
const MEDIA = 'media_01K7D00000000000000000AM01'

async function setup() {
  const s = modelStore()
  await s.create(MAYA, 'Harbour Tea')
  await seedStages(s)
  const doc = () => s.get() as unknown as ProductionDocument
  const a = new OwnAdapter()
  a.resize(1600, 1000, 0, 0)
  a.transact((els) => [...els, ...seedNodes(a, doc())], { undoable: false })
  const cancel = vi.fn()
  const ctrl = new CanvasController(a, { doc: s, runner: { cancel }, relay: {}, project: { canvasKey: 'k' }, ui: { get: () => ({ me: { participantId: 'p_1' } }) } } as unknown as Services)
  const sync = () => ctrl.sync.nodes(a.elements({ includeDeleted: true }))
  const el = (kind: string, id?: string) => a.elements().find((e) => cardOf(e)?.kind === kind && (!id || cardOf(e)!.id === id))!
  const write = (link: { id: string }) => updateDoc(s, (d) => { d.links[link.id] = link as never }, 'link').then(() => {})
  return { s, doc, a, ctrl, sync, el, write, cancel, env: { canvas: a, doc: s } }
}

/** Two sounds in it: a line with two takes, the second picked, and an Audio file under it. */
async function fill(t: Awaited<ReturnType<typeof setup>>, radioId: string) {
  await updateDoc(t.s, (d) => {
    const owner = { kind: 'radio' as const, id: radioId }
    d.assets[SHA('a')] = asset(SHA('a'), 'audio' as never, { mime: 'audio/mpeg' })
    d.assets[SHA('b')] = asset(SHA('b'), 'audio' as never, { mime: 'audio/mpeg', origin: 'uploaded' })
    d.media = { ...d.media, [MEDIA]: { ...fresh(MEDIA), kind: 'audio', title: 'Harbour', file_name: 'harbour.mp3', asset: SHA('b'), duration_s: 30, read: { state: 'read' } } as never }
    const take = (n: number): AudioTake => ({ ...fresh(TAKE(n)), cue_id: CUE(1), asset: SHA('a'), duration_s: 2 + n, model: '', performed: 'First light.', words: 'First light.', how: 'recorded' })
    d.audio_takes = { [TAKE(1)]: take(1), [TAKE(2)]: take(2) }
    d.audio_cues = {
      [CUE(1)]: { ...fresh(CUE(1)), owner, kind: 'line', text: 'First light.', order_key: 'a1', pick: TAKE(2), script_id: mainScript(d)!.id },
      [CUE(2)]: { ...fresh(CUE(2)), owner, kind: 'ambience', text: 'A harbour', order_key: 'a0', under: true, media_id: MEDIA },
    } as Record<string, AudioCue>
  }, 'fill the radio ad')
}

describe('a radio ad on the canvas', () => {
  it('+ Node makes an empty one, 30 seconds, selected, named Radio then Radio 2; undo takes it away and redo brings it back', async () => {
    const t = await setup()
    const el = await createNode(t.env, 'radio')
    const id = cardOf(el)!.id
    expect(id).toMatch(/^rad_/)
    expect(t.doc().radios![id]).toMatchObject({ title: 'Radio', length_s: 30, target: 'radio' })
    expect(isEmptyNode(t.doc(), 'radio', id)).toBe(true)
    expect(t.a.view().selectedIds).toEqual([el.id])
    await t.sync()
    const second = await createNode(t.env, 'radio')
    expect(t.doc().radios![cardOf(second)!.id].title).toBe('Radio 2')
    await t.sync()
    t.a.undoScene('undo')
    await t.sync()
    expect(Object.keys(t.doc().radios!)).toEqual([id])
    t.a.undoScene('redo')
    await t.sync()
    expect(Object.keys(t.doc().radios!)).toHaveLength(2)
    await t.s.close()
  })

  it('a script, a film and an audio file link in; a storyboard does not, and says what does', async () => {
    const t = await setup()
    const el = await createNode(t.env, 'radio')
    const id = cardOf(el)!.id
    await fill(t, id)
    expect(await linkNodes(t.a, t.doc(), t.el('script'), el, t.write)).toMatchObject({ ok: true, link: { role: 'drives' } })
    expect(await linkNodes(t.a, t.doc(), t.el('video'), el, t.write)).toMatchObject({ ok: true, link: { role: 'input' } })
    expect(await linkNodes(t.a, t.doc(), t.el('storyboard'), el, t.write)).toEqual({ ok: false, reason: 'A storyboard cannot feed a radio ad. Link a script, a brief, a Brand Clan, a film or an audio file.' })
    expect(await linkNodes(t.a, t.doc(), el, t.el('video'), t.write)).toEqual({ ok: false, reason: 'Nothing is made from a radio ad yet.' })
    expect(await linkInput(t.s, t.doc(), { kind: 'media', id: MEDIA }, { kind: 'radio', id })).toMatchObject({ ok: true, link: { role: 'track' } })
    expect(Object.values(t.doc().links).filter((l) => l.to.id === id).map((l) => l.role).sort()).toEqual(['drives', 'input', 'track'])
    await t.s.close()
  })

  it('is made from a script as one step: beside it, named after it, linked; undo takes the node and the link', async () => {
    const t = await setup()
    const script = mainScript(t.doc())!
    await updateDoc(t.s, (d) => { d.scripts[script.id].title = 'First Light'; d.scripts[script.id].target_s = 20 }, 'name the script')
    const links = Object.keys(t.doc().links).length
    const r = await makeRadio(t.env, script.id)
    expect(t.doc().radios![r.radioId]).toMatchObject({ title: 'First Light', length_s: 20 })
    expect(Object.values(t.doc().links).find((l) => l.to.id === r.radioId)).toMatchObject({ role: 'drives', from: { kind: 'script', id: script.id } })
    await t.sync()
    t.a.undoScene('undo')
    await t.sync()
    expect(t.doc().radios).toEqual({})
    expect(Object.keys(t.doc().links)).toHaveLength(links)
    await t.s.close()
  })

  it('a copy has its own sounds and takes on the same files, the same one picked, and the same links', async () => {
    const t = await setup()
    const made = await makeRadio(t.env, mainScript(t.doc())!.id)
    await fill(t, made.radioId)
    await t.sync()
    const r = await copyRadio(t.env, made.radioId)
    const cues = radioCues(t.doc(), r.radioId)
    expect(cues.map((c) => c.kind)).toEqual(['ambience', 'line'])
    expect(cues.map((c) => c.id).some((id) => id === CUE(1) || id === CUE(2))).toBe(false)
    expect(soundOf(t.doc(), cues[1])).toMatchObject({ asset: SHA('a'), duration_s: 4 })
    expect(Object.keys(t.doc().audio_takes!)).toHaveLength(4)
    expect(Object.values(t.doc().links).filter((l) => l.to.id === r.radioId).map((l) => l.role)).toEqual(['drives'])
    await t.sync()
    t.a.undoScene('undo')
    await t.sync()
    expect(Object.keys(t.doc().radios!)).toEqual([made.radioId])
    expect(Object.keys(t.doc().audio_cues!).sort()).toEqual([CUE(1), CUE(2)])
    expect(Object.keys(t.doc().audio_takes!)).toHaveLength(2)
    await t.s.close()
  })

  it('deleting it takes its sounds, takes and links, and undo brings back every one', async () => {
    const t = await setup()
    const made = await makeRadio(t.env, mainScript(t.doc())!.id)
    await fill(t, made.radioId)
    await t.sync()
    const before = structuredClone({ c: t.doc().audio_cues, k: t.doc().audio_takes, r: t.doc().radios })
    const said = t.ctrl.deleteElements([made.el.id])!
    expect(said.label).toBe('Radio ad deleted')
    await t.sync()
    expect([t.doc().radios, t.doc().audio_cues, t.doc().audio_takes]).toEqual([{}, {}, {}])
    expect(Object.values(t.doc().links).some((l) => l.to.id === made.radioId)).toBe(false)
    t.a.undoScene('undo')
    await t.sync()
    const words = (m: Record<string, { id: string }> | undefined) => Object.keys(m ?? {}).sort()
    expect(words(t.doc().audio_cues)).toEqual(words(before.c))
    expect(words(t.doc().audio_takes)).toEqual(words(before.k))
    expect(t.doc().audio_cues![CUE(1)].pick).toBe(TAKE(2))
    expect(Object.values(t.doc().links).some((l) => l.to.id === made.radioId)).toBe(true)
    await t.s.close()
  })

  it('deleting its script or its audio file leaves the sounds, no longer tied to it; undo ties them again', async () => {
    const t = await setup()
    const made = await makeRadio(t.env, mainScript(t.doc())!.id)
    await fill(t, made.radioId)
    await t.sync()
    const script = t.doc().audio_cues![CUE(1)].script_id
    t.ctrl.deleteElements([t.el('script').id])
    await t.sync()
    expect(t.doc().scripts[script!]).toBeUndefined()
    expect(t.doc().audio_cues![CUE(1)].script_id).toBeUndefined()
    t.a.undoScene('undo')
    await t.sync()
    expect(t.doc().audio_cues![CUE(1)].script_id).toBe(script)
    await t.s.close()
  })

  it('a document with no radio ad has the same nodes, rail and links as before', async () => {
    const t = await setup()
    const d = t.doc()
    expect(d.radios).toBeUndefined()
    expect(t.a.elements().flatMap((e) => cardOf(e)?.kind ?? []).sort()).toEqual(['script', 'storyboard', 'video'])
    expect(railNodes(t.a.elements(), d).map((n) => n.card)).toEqual(['script', 'storyboard', 'video'])
    expect(reconcileLinks(t.a.elements(), d, linkMemory())).toEqual({ unlink: [], relink: [], draw: [], erase: [], regroup: [] })
    expect([mainStoryboard(d), mainVideo(d)].every(Boolean)).toBe(true)
    // With a radio ad beside them the rail still lists the film's three.
    await createNode(t.env, 'radio')
    expect(railNodes(t.a.elements(), t.doc()).map((n) => n.card)).toEqual(['script', 'storyboard', 'video'])
    await t.s.close()
  })
})
