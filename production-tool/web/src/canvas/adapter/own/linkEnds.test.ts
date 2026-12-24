// Links from pictures and into sketch areas, and links written elsewhere (ui-behaviour 3.4, 3.16;
// features/canvas-nodes.clan), on our own engine with the CLAN store: a named picture feeds a script,
// a storyboard, a video or a sketch area in its own role, and the store takes the link; an unnamed
// picture is named on the way (features/pt-link-anything.clan); nothing links into a picture. A link written by something else (an
// ask, another person) gets its arrow; one removed elsewhere (an inputs chip's ×) loses it; the
// canvas's own delete and undo still move the document.

import { describe, expect, it } from 'vitest'
import type { Link, ProductionDocument } from '../../../contracts/types'
import { updateDoc } from '../../../doc/store'
import { newId } from '../../../lib/ulid'
import { mainScript, mainStoryboard } from '../../../model/selectors'
import { addKey, addRef } from '../../../test/jobFixtures'
import { modelStore, MAYA, SHA } from '../../../test/model'
import { cardOf, endOf, linkCheck, linkIdOf, linkMemory, linkNodes, reconcileLinks, seedNodes, unlinkInput } from '../../nodes/nodes'
import { OwnAdapter } from './adapter'
import { titleForPurpose } from '../../boards/boards'
import { rankBetween } from '../../../../../clan-store/src'

async function setup() {
  const s = modelStore()
  await s.create(MAYA, 'Rain')
  const a = new OwnAdapter()
  a.transact((els) => [...els, ...seedNodes(a, s.get() as unknown as ProductionDocument)], { undoable: false })
  const maya = a.imageNode({ x: 900, y: 0, width: 300, height: 400, assetSha: SHA('a'), status: 'saved', customData: { kind: 'pic', id: newId('node'), asset: SHA('a') } })
  const plain = a.imageNode({ x: 1300, y: 0, width: 300, height: 400, assetSha: SHA('b'), status: 'saved', customData: { kind: 'pic', id: newId('node'), asset: SHA('b') } })
  const sketchId = newId('sketch')
  const sketch = a.sketchArea({ x: 900, y: 600, w: 320, h: 180, sketchId })
  a.transact((els) => [...els, maya, plain, sketch], { undoable: false })
  await updateDoc(s, (d) => {
    addKey(d, 'maya', 'character')
    const r = addRef(d, 'maya', 'front', SHA('a'), 'character')
    r.node = (maya.customData as { id: string }).id
    d.sketches[sketchId] = { id: sketchId, v: 1, field_v: {}, aspect: { w: 16, h: 9 }, ratio: '16:9', drawn_by: `human:${MAYA.id}` }
  }, 'name maya_front')
  const doc = () => s.get() as unknown as ProductionDocument
  const node = (k: string) => a.elements().find((e) => cardOf(e)?.kind === k)!
  const write = (l: Link) => updateDoc(s, (d) => { d.links[l.id] = l }, `link ${l.from.kind} to ${l.to.kind}`).then(() => {})
  return { s, a, doc, node, maya, plain, sketch, write }
}

describe('a brief into a Format set (live test 2026-11-18: the Sizes board never offered itself)', () => {
  it('the Format set\'s node is a link end, a target the brief may feed; it feeds nothing itself', async () => {
    const { s, a, doc } = await setup()
    const briefEl = a.node({ x: 0, y: 900, width: 300, height: 132, customData: { kind: 'brief', id: 'brief_01K7A0000000000000000000B1' } })
    const setEl = a.node({ x: 600, y: 900, width: 400, height: 300, customData: { kind: 'format_set', id: 'fset_01K7A0000000000000000000F1' } })
    a.transact((els) => [...els, briefEl, setEl], { undoable: false })
    const d = structuredClone(doc())
    d.briefs = { brief_01K7A0000000000000000000B1: { id: 'brief_01K7A0000000000000000000B1', title: 'Cut-down brief' } as never }
    d.format_sets = { fset_01K7A0000000000000000000F1: { id: 'fset_01K7A0000000000000000000F1' } as never }
    const els = a.elements()
    const b = els.find((e) => e.id === briefEl.id)!
    const f = els.find((e) => e.id === setEl.id)!
    expect(endOf(f, d)).toMatchObject({ doc: { kind: 'format_set', id: 'fset_01K7A0000000000000000000F1' }, core: { kind: 'format_set' } })
    expect(linkCheck(els, d, b, f)).toMatchObject({ ok: true })
    expect(linkCheck(els, d, f, b)).toMatchObject({ ok: false })
    await s.close()
  })
})

describe('a Brand board feeds a generating node (UAT round 2 R2-5)', () => {
  it('a board with purpose brand is a link source in role brand; any other board is no end; its name follows the purpose', async () => {
    const { s, a, doc, node, write } = await setup()
    const boardId = newId('board')
    const frame = a.board({ x: 0, y: 1200, width: 500, height: 400, title: 'New board', boardId, purpose: 'brand' })
    a.transact((els) => [...els, frame], { undoable: false })
    await updateDoc(s, (d) => { d.boards[boardId] = { id: boardId, v: 1, field_v: {}, title: 'New board', purpose: 'brand', rank: rankBetween(null, null) } }, 'board')
    const els = a.elements()
    const b = els.find((e) => e.id === frame.id)!
    expect(endOf(b, doc())).toMatchObject({ doc: { kind: 'board', id: boardId }, core: { kind: 'board', purpose: 'brand' } })
    const check = linkCheck(els, doc(), b, node('script'))
    expect(check, JSON.stringify(check)).toMatchObject({ ok: true })
    const made = await linkNodes(a, doc(), b, node('script'), write)
    expect(made.ok).toBe(true)
    expect(Object.values(doc().links).some((l) => l.from.kind === 'board' && l.from.id === boardId && l.role === 'brand')).toBe(true)
    const other = structuredClone(doc())
    other.boards[boardId].purpose = 'character'
    expect(endOf({ ...b, purpose: 'character' } as typeof b, other)).toBeNull()
    expect(titleForPurpose('New board', 'none', 'brand')).toBe('Brand')
    expect(titleForPurpose('Brand', 'brand', 'character')).toBe('Characters')
    expect(titleForPurpose('Spring look', 'none', 'brand')).toBeUndefined()
    await s.close()
  })
})

describe('links from pictures and into sketch areas', () => {
  it('a named picture feeds a script, a storyboard, a video and a sketch area in its own role; the store takes the link', async () => {
    const { s, a, doc, node, maya, sketch, write } = await setup()
    expect(endOf(maya, doc())).toMatchObject({ doc: { kind: 'ref' }, core: { kind: 'picture', role: 'character' } })
    for (const k of ['script', 'storyboard', 'video']) expect(linkCheck(a.elements(), doc(), maya, node(k))).toMatchObject({ ok: true, role: 'reference', docRole: 'character' })
    expect(linkCheck(a.elements(), doc(), maya, sketch)).toMatchObject({ ok: true, docRole: 'character' })
    const r = await linkNodes(a, doc(), maya, node('script'), write)
    expect(r.ok).toBe(true)
    const link = Object.values(doc().links).find((l) => l.from.kind === 'ref')!
    expect(link).toMatchObject({ from: { kind: 'ref' }, to: { kind: 'script', id: mainScript(doc())!.id }, role: 'character' })
    expect(a.elements().some((e) => linkIdOf(e) === link.id)).toBe(true)
    // Into the sketch area too.
    expect((await linkNodes(a, doc(), maya, sketch, write)).ok).toBe(true)
    expect(Object.values(doc().links).some((l) => l.to.kind === 'sketch')).toBe(true)
    await s.close()
  })

  // features/pt-link-anything.clan (owner 2026-12-11: "name it automatically"): an unnamed picture is named on the link,
  // role other, from what made it, in the same step as the link; nothing links into a picture.
  it('an unnamed picture is named and linked in one step, role other; nothing links into a picture', async () => {
    const { s, a, doc, node, maya, plain, sketch } = await setup()
    expect(linkCheck(a.elements(), doc(), plain, node('script'))).toMatchObject({ ok: true, role: 'reference', docRole: 'other' })
    expect(linkCheck(a.elements(), doc(), node('script'), maya)).toMatchObject({ ok: false })
    let steps = 0
    const write = (l: Link, before?: (d: ProductionDocument) => void) =>
      updateDoc(s, (d) => { steps++; before?.(d as unknown as ProductionDocument); d.links[l.id] = l }, 'name and link').then(() => {})
    const made = await linkNodes(a, doc(), plain, sketch, write)
    expect(made.ok).toBe(true)
    expect(steps).toBe(1)
    const ref = Object.values(doc().refs).find((r) => r.asset === SHA('b'))!
    expect(ref).toMatchObject({ key: 'picture', variant: 'main', role: 'other', node: (plain.customData as { id: string }).id })
    expect(Object.values(doc().links).find((l) => l.from.id === ref.id)).toMatchObject({ from: { kind: 'ref' }, to: { kind: 'sketch' }, role: 'other' })
    // Named now: the picture is its reference, as any named picture is.
    expect(endOf(a.elements().find((e) => e.id === plain.id), doc())).toMatchObject({ doc: { kind: 'ref', id: ref.id }, core: { kind: 'picture', role: 'other' } })
    await s.close()
  })

  it('a made frame is named from its job\'s words; two from the same words get two names, never one key', async () => {
    const { s, a, doc, node } = await setup()
    const jobs = [newId('job'), newId('job')]
    const frames = jobs.map((id, i) => a.imageNode({ x: 1700 + i * 400, y: 0, width: 300, height: 300, assetSha: SHA(i ? 'd' : 'c'), status: 'saved', customData: { kind: 'gen', id, op: 'generate', parentIds: [], state: 'completed', asset: SHA(i ? 'd' : 'c') } }))
    a.transact((els) => [...els, ...frames], { undoable: false })
    await updateDoc(s, (d) => {
      for (const id of jobs) (d.jobs as Record<string, unknown>)[id] = { id, v: 1, field_v: {}, op: 'generate', state: 'completed', node: { kind: 'group', id: 'canvas' }, started_by: `human:${MAYA.id}`, tenant_id: MAYA.tenant_id, nonce: id, crew: 'fin', parent_ids: [], input_hashes: [], text: 'A lighthouse at dusk', created_at: new Date().toISOString() }
    }, 'jobs')
    const write = (l: Link, before?: (d: ProductionDocument) => void) => updateDoc(s, (d) => { before?.(d as unknown as ProductionDocument); d.links[l.id] = l }, 'name and link').then(() => {})
    for (const f of frames) expect((await linkNodes(a, doc(), a.elements().find((e) => e.id === f.id)!, node('storyboard'), write)).ok).toBe(true)
    const names = Object.values(doc().refs).filter((r) => r.asset === SHA('c') || r.asset === SHA('d')).map((r) => `${r.key}_${r.variant}`).sort()
    expect(names).toEqual(['lighthouse2_main', 'lighthouse_main'])
    await s.close()
  })

  // A film made from the project's storyboard renders it with no link in the document (selectors storyboardOfVideo): a
  // Film into that storyboard, or the script that drives it, is still a loop (live click-through, 2026-12-11).
  it('a Film feeds a sketch area; into the storyboard it is made from it is a loop, link or not', async () => {
    const { s, a, doc, node, sketch } = await setup()
    await updateDoc(s, (d) => { for (const [id, l] of Object.entries(d.links)) if (l.role === 'renders') delete d.links[id] }, 'no renders link')
    expect(Object.values(doc().links).some((l) => l.role === 'renders')).toBe(false)
    expect(linkCheck(a.elements(), doc(), node('video'), sketch)).toMatchObject({ ok: true, docRole: 'input' })
    expect(linkCheck(a.elements(), doc(), node('video'), node('storyboard'))).toEqual({ ok: false, reason: 'That would make a loop.' })
    expect(linkCheck(a.elements(), doc(), node('video'), node('script'))).toEqual({ ok: false, reason: 'That would make a loop.' })
    await s.close()
  })

  it('a picture still being made says to wait', async () => {
    const { s, doc, plain } = await setup()
    const pending = { ...plain, customData: { kind: 'gen', id: newId('job'), op: 'generate', parentIds: [], state: 'running' } } as typeof plain
    expect(endOf(pending, doc())).toMatchObject({ refuse: 'Wait for this picture to finish, then link it.' })
    await s.close()
  })
})

describe('the arrows follow the document\'s links, whoever wrote them', () => {
  it('draws a link written elsewhere, erases one removed elsewhere, and keeps the canvas\'s own delete and undo', async () => {
    const { s, a, doc, maya, node } = await setup()
    const mem = linkMemory()
    const apply = () => {
      const r = reconcileLinks(a.elements(), doc(), mem)
      a.transact((els) => {
        let all = els.map((e) => (r.erase.includes(e.id) ? a.patch(e, { isDeleted: true }) : e))
        for (const d of r.draw) {
          const el = a.link({ fromElId: d.from.id, toElId: d.to.id, role: d.link.role, linkId: d.link.id })
          all = a.bindArrow([...all, el])
        }
        return all
      }, { undoable: false })
      return r
    }
    apply()
    // An ask links the picture to the storyboard (a document write, not the canvas's).
    const id = newId('link')
    await updateDoc(s, (d) => { d.links[id] = { id, v: 1, field_v: {}, from: { kind: 'ref', id: Object.keys(d.refs)[0] }, to: { kind: 'storyboard', id: mainStoryboard(d)!.id }, role: 'character' } }, 'link ref to storyboard')
    expect(apply().draw.map((d) => d.link.id)).toEqual([id])
    const arrow = a.elements().find((e) => linkIdOf(e) === id)!
    expect((arrow as unknown as { startBinding: { elementId: string } }).startBinding.elementId).toBe(maya.id)
    expect((arrow as unknown as { endBinding: { elementId: string } }).endBinding.elementId).toBe(node('storyboard').id)
    // An inputs chip's × removes it from the document: the arrow goes.
    await unlinkInput(s, id)
    expect(doc().links[id]).toBeUndefined()
    expect(apply().erase).toEqual([arrow.id])
    expect(a.elements().some((e) => linkIdOf(e) === id)).toBe(false)
    // The canvas's own delete unlinks; its undo links again (not an erase).
    const drives = a.elements().find((e) => linkIdOf(e) && doc().links[linkIdOf(e)!]?.role === 'drives')!
    a.selector.set([drives.id])
    a.selector.deleteSelected()
    const r1 = apply()
    expect(r1.unlink).toEqual([linkIdOf(drives)])
    await updateDoc(s, (d) => { delete d.links[r1.unlink[0]] }, 'unlink on the canvas')
    a.undoScene('undo')
    const r2 = apply()
    expect(r2.erase).toEqual([])
    expect(r2.relink.map((l) => l.id)).toEqual([linkIdOf(drives)])
    await s.close()
  })
})
