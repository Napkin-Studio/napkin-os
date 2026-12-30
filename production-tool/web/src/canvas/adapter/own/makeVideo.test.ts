// Make film and the storyboard a script drives, on our own engine (ui-behaviour 3.5, 3.10;
// features/production-ui.clan), with a real contract-3 document: each make is one undo step, beside
// what it came from, with only the links the spec names.

import { describe, expect, it } from 'vitest'
import type { ProductionDocument } from '../../../contracts/types'
import { addShots, modelStore, MAYA } from '../../../test/model'
import { mainScript, mainStoryboard, scriptText, storyboardOfScript, storyboardOfVideo } from '../../../model/selectors'
import { cardOf, createNode, linkIdOf, seedNodes } from '../../nodes/nodes'
import { madeFromNote, makeVideo, newScriptFor, storyboardFor, storyboardFromShots } from '../../nodes/make'
import { wordsOnPage } from '../../../script/edits'
import { ownShotList, scriptOf } from '../../../jobs/prompt'
import { systemUpdate, updateDoc } from '../../../doc/store'
import { deleteFrom, removeNode } from '../../../doc/remove'
import { CanvasDocSync } from '../../sync'
import { waitsOnScriptAsk } from '../../../jobs/scriptVideo'
import { OwnAdapter } from './adapter'

async function seeded() {
  const s = modelStore()
  await s.create(MAYA, 'Rain')
  const a = new OwnAdapter()
  a.resize(1600, 1000, 0, 0)
  a.transact((els) => [...els, ...seedNodes(a, s.get() as unknown as ProductionDocument)], { undoable: false })
  return { a, s, doc: () => s.get() as unknown as ProductionDocument }
}

const nodeOf = (a: OwnAdapter, id: string) => a.elements().find((e) => cardOf(e)?.id === id)!
const linksTo = (d: ProductionDocument, id: string) => Object.values(d.links).filter((l) => l.to.id === id || l.from.id === id)
const arrows = (a: OwnAdapter) => a.elements().filter((e) => linkIdOf(e))

describe('Make film (3.5)', () => {
  it('Script + Storyboard: the Film right of the storyboard, a renders link and the missing drives link, one undo step', async () => {
    const { a, s, doc } = await seeded()
    const sc = mainScript(doc())!.id
    // A second, unlinked storyboard: its drives link is missing.
    const sbEl = await createNode({ canvas: a, doc: s }, 'storyboard')
    const sb = cardOf(sbEl)!.id
    const before = arrows(a).length
    const r = await makeVideo({ canvas: a, doc: s }, { scriptId: sc, storyboardId: sb })
    expect(r.label).toBe('Video made from Script and Storyboard · 2 links')
    const v = doc().videos[r.videoId]
    expect(v).toBeTruthy()
    const el = nodeOf(a, r.videoId)
    expect(el.x).toBeGreaterThanOrEqual(sbEl.x + sbEl.width)
    const roles = linksTo(doc(), r.videoId).map((l) => `${l.from.kind}>${l.to.kind}:${l.role}`)
    expect(roles).toEqual(['storyboard>video:renders'])
    expect(Object.values(doc().links).some((l) => l.from.id === sc && l.to.id === sb && l.role === 'drives')).toBe(true)
    expect(arrows(a).length).toBe(before + 2)
    expect(a.view().selectedIds).toEqual([el.id])
    // One undo step takes the node and both link elements away.
    a.undoScene('undo')
    expect(a.elements().some((e) => cardOf(e)?.id === r.videoId)).toBe(false)
    expect(arrows(a).length).toBe(before)
    await s.close()
  })

  it('a drives link already there is not made again', async () => {
    const { a, s, doc } = await seeded()
    const r = await makeVideo({ canvas: a, doc: s }, { scriptId: mainScript(doc())!.id, storyboardId: mainStoryboard(doc())!.id })
    expect(r.links).toBe(1)
    expect(r.label).toBe('Video made from Script and Storyboard · 1 link')
    await s.close()
  })

  it('a Script alone: the Film beside it with a drives link, and the video waits on the Director agent\'s question', async () => {
    const { a, s, doc } = await seeded()
    const sc = mainScript(doc())!.id
    const r = await makeVideo({ canvas: a, doc: s }, { scriptId: sc })
    expect(r.label).toBe('Video made from Script · 1 link')
    expect(linksTo(doc(), r.videoId).map((l) => `${l.from.kind}>${l.to.kind}:${l.role}`)).toEqual(['script>video:drives'])
    expect(waitsOnScriptAsk(doc(), r.videoId)).toBe(sc)
    const scEl = nodeOf(a, sc)
    expect(nodeOf(a, r.videoId).x).toBeGreaterThanOrEqual(scEl.x + scEl.width)
    await s.close()
  })

  it('a Storyboard alone: a renders link only; no job starts', async () => {
    const { a, s, doc } = await seeded()
    const jobs = Object.keys(doc().jobs).length
    const r = await makeVideo({ canvas: a, doc: s }, { storyboardId: mainStoryboard(doc())!.id })
    expect(linksTo(doc(), r.videoId).map((l) => l.role)).toEqual(['renders'])
    expect(Object.keys(doc().jobs)).toHaveLength(jobs)
    await s.close()
  })
})

describe('the storyboard a script drives (3.10 Plan shots)', () => {
  it('a script with none gets a new one beside it with the drives link, one undo step; asked again, the same one', async () => {
    const { a, s, doc } = await seeded()
    const scEl = await createNode({ canvas: a, doc: s }, 'script')
    const sc = cardOf(scEl)!.id
    const r = await storyboardFor({ canvas: a, doc: s }, sc)
    expect(r.made).toBe(true)
    expect(doc().storyboards[r.storyboardId]).toBeTruthy()
    expect(Object.values(doc().links).filter((l) => l.to.id === r.storyboardId).map((l) => [l.from.id, l.role])).toEqual([[sc, 'drives']])
    expect(nodeOf(a, r.storyboardId).x).toBeGreaterThanOrEqual(scEl.x + scEl.width)
    expect((await storyboardFor({ canvas: a, doc: s }, sc)).storyboardId).toBe(r.storyboardId)
    a.undoScene('undo')
    expect(a.elements().some((e) => cardOf(e)?.id === r.storyboardId)).toBe(false)
    await s.close()
  })

  it('a script\'s new storyboard is named after the script (UAT round 4 A18: "Copperell Refill" drove "Storyboard 2")', async () => {
    const { a, s, doc } = await seeded()
    const scEl = await createNode({ canvas: a, doc: s }, 'script')
    const sc = cardOf(scEl)!.id
    await systemUpdate(s, (d) => { d.scripts[sc].title = 'Copperell Refill' }, 'name the script')
    const r = await storyboardFor({ canvas: a, doc: s }, sc)
    expect(doc().storyboards[r.storyboardId].title).toBe('Copperell Refill')
    await s.close()
  })

  it('the project\'s script keeps its storyboard', async () => {
    const { a, s, doc } = await seeded()
    const r = await storyboardFor({ canvas: a, doc: s }, mainScript(doc())!.id)
    expect(r).toMatchObject({ storyboardId: mainStoryboard(doc())!.id, made: false })
    await s.close()
  })
})

describe('Make a storyboard from these shots (3.13, decided 2026-10-15)', () => {
  /** A video made from the script alone, with its own shot list (no node) holding one shot. */
  async function direct() {
    const env = await seeded()
    const { a, s, doc } = env
    const r = await makeVideo({ canvas: a, doc: s }, { scriptId: mainScript(doc())!.id })
    const own = await ownShotList(s, r.videoId)
    let shotId = ''
    await updateDoc(s, (d) => { const [x] = addShots(d, 1, { action: 'She drinks.' }); x.storyboard_id = own; shotId = x.id }, 'plan')
    const sync = new CanvasDocSync({ doc: s, cancel: () => {} })
    await sync.nodes(a.elements({ includeDeleted: true }))
    return { ...env, videoId: r.videoId, own, shotId, sync }
  }

  it('the Producer\'s order on a Film: its storyboard left of it, that storyboard\'s script left of that (owner 2026-12-11)', async () => {
    const { a, s, videoId } = await direct()
    const env = { canvas: a, doc: s }
    // What the run does (jobs/producer.ts storyboardForFilm, then scriptFirst ownScript): the storyboard from the
    // Film's shots, then a script for it.
    const sb = await storyboardFromShots(env, videoId)
    const sc = await newScriptFor(env, sb.storyboardId)
    const [scEl, sbEl, vEl] = [nodeOf(a, sc.scriptId), nodeOf(a, sb.storyboardId), nodeOf(a, videoId)]
    expect(scEl.x + scEl.width).toBeLessThanOrEqual(sbEl.x)
    expect(sbEl.x + sbEl.width).toBeLessThanOrEqual(vEl.x)
    // At the new card sizes.
    expect([scEl.width, sbEl.width]).toEqual([236, 480])
    await s.close()
  })

  it('a video\'s own shot list has no node and is not the script\'s storyboard', async () => {
    const { a, s, doc, videoId, own } = await direct()
    expect(doc().storyboards[own]).toMatchObject({ implicit: true, video_id: videoId })
    expect(a.elements().some((e) => cardOf(e)?.id === own)).toBe(false)
    expect(storyboardOfScript(doc(), mainScript(doc())!.id)?.id).not.toBe(own)
    expect(storyboardOfVideo(doc(), videoId)?.id).toBe(own)
    await s.close()
  })

  it('shows it as a node beside the video, driven by the script, the shots kept; Undo puts them back in the video', async () => {
    const { a, s, doc, videoId, own, shotId, sync } = await direct()
    const r = await storyboardFromShots({ canvas: a, doc: s }, videoId)
    expect(r.storyboardId).toBe(own)
    expect(doc().storyboards[own].implicit).toBeUndefined()
    const vEl = nodeOf(a, videoId)
    // On the flow side of the video: left of it (owner 2026-12-11: Script, Storyboard, Film, left to right).
    expect(nodeOf(a, own).x + nodeOf(a, own).width).toBeLessThanOrEqual(vEl.x)
    expect(linksTo(doc(), own).map((l) => `${l.from.kind}>${l.to.kind}:${l.role}`).sort()).toEqual(['script>storyboard:drives', 'storyboard>video:renders'])
    expect(storyboardOfScript(doc(), mainScript(doc())!.id)?.id).not.toBe(own) // the main storyboard is still the script's first
    expect(doc().shots[shotId].storyboard_id).toBe(own)
    await sync.nodes(a.elements({ includeDeleted: true }))
    a.undoScene('undo')
    await sync.nodes(a.elements({ includeDeleted: true }))
    expect(a.elements().some((e) => cardOf(e)?.id === own)).toBe(false)
    expect(doc().storyboards[own]).toMatchObject({ implicit: true, video_id: videoId })
    expect(doc().shots[shotId]).toBeDefined()
    a.undoScene('redo')
    await sync.nodes(a.elements({ includeDeleted: true }))
    expect(doc().storyboards[own].implicit).toBeUndefined()
    await s.close()
  })

  it('deleting the Film takes its own shot list and shots with it', async () => {
    const { s, doc, videoId, own, shotId } = await direct()
    await deleteFrom(s, (d) => removeNode(d, 'video', videoId))
    expect(doc().storyboards[own]).toBeUndefined()
    expect(doc().shots[shotId]).toBeUndefined()
    await s.close()
  })
})

// UAT round 3 R3-1: "New storyboard from this text" bound the new storyboard to the project's first script, and its
// plan wrote Mia's shots over the harbour picnic. A storyboard or film made from a note gets a script of its own.
describe('a storyboard or film made from a note (pt-canvas-r3)', () => {
  it('gets its own script with the note’s words, driving it; the project’s script is untouched', async () => {
    const { a, s, doc } = await seeded()
    const old = mainScript(doc())!.id
    const before = JSON.stringify(Object.values(doc().scenes).filter((x) => x.script_id === old))
    const linked: string[] = []
    for (const kind of ['storyboard', 'video'] as const) {
      const { script, made } = await madeFromNote({ canvas: a, doc: s }, kind, { x: 900, y: 600 },
        (id) => wordsOnPage(s, id, 'Mia finds a puppy in the rain.'), async (el) => { linked.push(cardOf(el)!.id) })
      const sc = cardOf(script)!.id
      const end = cardOf(made)!
      expect(sc).not.toBe(old)
      expect(scriptText(doc(), sc)).toContain('Mia finds a puppy')
      expect(Object.values(doc().links).some((l) => l.role === 'drives' && l.from.id === sc && l.to.id === end.id)).toBe(true)
      if (kind === 'storyboard') {
        expect(storyboardOfScript(doc(), sc)?.id).toBe(end.id)
        expect(scriptOf(doc(), end.id)).toBe(sc)
      }
    }
    expect(linked).toHaveLength(2)
    expect(JSON.stringify(Object.values(doc().scenes).filter((x) => x.script_id === old))).toBe(before)
    await s.close()
  })
})
