// Names and kinds of canvas pictures against the CLAN store, which refuses a document that does not hold together (UAT
// 2026-12-21, #552 and #526): Remove name on a linked picture, a name moved onto a linked one, and a change of kind.

import { afterEach, describe, expect, it } from 'vitest'
import type { Services } from '../../../app/context'
import type { ProductionDocument, RefRole } from '../../../contracts/types'
import { updateDoc } from '../../../doc/store'
import { newId } from '../../../lib/ulid'
import { mainScript, mainStoryboard } from '../../../model/selectors'
import { unlinkedFor } from '../../../model/unlinked'
import { newSet } from '../../../set/model'
import { addKey, addRef } from '../../../test/jobFixtures'
import { MAYA, modelStore, SHA } from '../../../test/model'
import { CanvasController } from '../../controller'
import { firstRoles, nodeInSet, PICTURE_ROLES } from '../../naming'
import { linkIdOf, linkMemory, reconcileLinks, seedNodes } from '../../nodes/nodes'
import { OwnAdapter } from './adapter'

let close: (() => Promise<unknown>) | null = null
afterEach(async () => { await close?.(); close = null })

/** Pictures named in the document, on the canvas; `fail` is what the store could not save. */
async function setup(names: [key: string, variant: string, role: RefRole][]) {
  const s = modelStore()
  close = () => s.close()
  await s.create(MAYA, 'Rain')
  const fail: string[] = []
  s.onTrouble((m) => fail.push(m))
  const a = new OwnAdapter()
  a.transact((els) => [...els, ...seedNodes(a, s.get() as unknown as ProductionDocument)], { undoable: false })
  const nodes = names.map((_, i) => ({ node: newId('node'), sha: SHA('abcdef'[i]) }))
  a.transact((els) => [...els, ...nodes.map((n, i) => a.imageNode({ x: 900 + i * 400, y: 0, width: 300, height: 400, assetSha: n.sha, status: 'saved', customData: { kind: 'pic', id: n.node, asset: n.sha } }))], { undoable: false })
  await updateDoc(s, (d) => {
    names.forEach(([key, variant, role], i) => {
      if (!Object.values(d.keys).some((k) => k.key === key)) addKey(d, key, role)
      addRef(d, key, variant, nodes[i].sha, role).node = nodes[i].node
    })
  }, 'names')
  const services = { doc: s, runner: {}, relay: {}, project: { canvasKey: 'k' }, ui: { get: () => ({ me: { participantId: 'p_1' } }) } } as unknown as Services
  const ctrl = new CanvasController(a, services)
  const doc = () => s.get() as unknown as ProductionDocument
  const ref = (i: number) => Object.values(doc().refs).find((r) => r.node === nodes[i].node)
  const link = async (from: { kind: 'ref' | 'key'; id: string }, to: { kind: 'script' | 'storyboard' | 'set'; id: string }, role: RefRole) => {
    const id = newId('link')
    await updateDoc(s, (d) => { d.links[id] = { id, v: 1, field_v: {}, from, to: to as never, role } }, 'link')
    return id
  }
  const saved = async () => { await new Promise((r) => setTimeout(r, 20)); await s.flush(); return fail }
  return { s, a, ctrl, doc, nodes, ref, link, saved }
}

describe('Remove name (#552: "could not be saved to the .clan and was undone")', () => {
  it('a linked picture loses its name, its key and the link; the arrow goes; Undo brings them back', async () => {
    const t = await setup([['siteplan', 'main', 'site_map']])
    const id = await t.link({ kind: 'ref', id: t.ref(0)!.id }, { kind: 'script', id: mainScript(t.doc())!.id }, 'site_map')
    const mem = linkMemory()
    const { draw } = reconcileLinks(t.a.elements(), t.doc(), mem)
    t.a.transact((els) => [...els, t.a.link({ fromElId: draw.find((d) => d.link.id === id)!.from.id, toElId: draw.find((d) => d.link.id === id)!.to.id, role: 'site_map', linkId: id })], { undoable: false })
    reconcileLinks(t.a.elements(), t.doc(), mem)
    await t.ctrl.unname(t.nodes[0].node)
    expect(await t.saved()).toEqual([])
    expect([Object.keys(t.doc().refs), Object.keys(t.doc().keys), t.doc().links[id]]).toEqual([[], [], undefined])
    expect(reconcileLinks(t.a.elements(), t.doc(), mem)).toMatchObject({ relink: [], erase: [t.a.elements().find((e) => linkIdOf(e) === id)!.id] })
    await t.s.undo()
    expect(t.ref(0)).toMatchObject({ key: 'siteplan', variant: 'main' })
    expect(t.doc().links[id]).toBeDefined()
  })

  it('the last picture of a name linked whole takes the name’s own link too; one of two leaves it', async () => {
    const t = await setup([['maya', 'front', 'character'], ['maya', 'side', 'character']])
    const key = Object.values(t.doc().keys).find((k) => k.key === 'maya')!
    const id = await t.link({ kind: 'key', id: key.id }, { kind: 'storyboard', id: mainStoryboard(t.doc())!.id }, 'character')
    await t.ctrl.unname(t.nodes[1].node)
    expect(t.doc().links[id]).toBeDefined()
    await t.ctrl.unname(t.nodes[0].node)
    expect(await t.saved()).toEqual([])
    expect([t.doc().links[id], t.doc().keys[key.id]]).toEqual([undefined, undefined])
  })

  it('a picture a set shows keeps its name, and says which set', async () => {
    const t = await setup([['canvas', 'main', 'texture']])
    const set = newSet('Main field')
    await updateDoc(t.s, (d) => { (d as unknown as ProductionDocument).sets = { [set.id]: { ...set, items: { tent: { art: { side: t.ref(0)!.id } } } as never } } }, 'set')
    await expect(t.ctrl.unname(t.nodes[0].node)).rejects.toThrow('@canvas_main is used in the set Main field. Take it off there first, then remove its name.')
    expect(t.ref(0)).toBeDefined()
  })
})

describe('renaming a linked picture', () => {
  it('onto a name another picture holds: its links go on under that name, once each', async () => {
    const t = await setup([['gate', 'main', 'other'], ['bridge', 'main', 'other']])
    const script = { kind: 'script' as const, id: mainScript(t.doc())!.id }
    const sb = { kind: 'storyboard' as const, id: mainStoryboard(t.doc())!.id }
    await t.link({ kind: 'ref', id: t.ref(0)!.id }, script, 'other')
    await t.link({ kind: 'ref', id: t.ref(0)!.id }, sb, 'other')
    await t.link({ kind: 'ref', id: t.ref(1)!.id }, script, 'other')
    t.ctrl.name(t.nodes[0].node, 'bridge', 'main')
    expect(await t.saved()).toEqual([])
    const held = t.ref(0)!
    expect(held).toMatchObject({ key: 'bridge', variant: 'main' })
    expect(Object.values(t.doc().links).filter((l) => l.from.kind === 'ref').map((l) => [l.from.id, l.to.kind]).sort()).toEqual([[held.id, 'script'], [held.id, 'storyboard']])
  })
})

describe('the kind of a picture (#526: the stored role stayed character)', () => {
  it('can be changed on a name in use: the name, its pictures and their links take it', async () => {
    const t = await setup([['stand', 'main', 'character']])
    const set = newSet('Main field')
    await updateDoc(t.s, (d) => { (d as unknown as ProductionDocument).sets = { [set.id]: set } }, 'set')
    const id = await t.link({ kind: 'ref', id: t.ref(0)!.id }, { kind: 'set', id: set.id }, 'character')
    expect(nodeInSet(t.doc(), t.nodes[0].node)).toBe(true)
    t.ctrl.name(t.nodes[0].node, 'stand', 'main', 'layout', undefined, true)
    expect(await t.saved()).toEqual([])
    expect([t.ref(0)!.role, Object.values(t.doc().keys)[0].role, t.doc().links[id].role]).toEqual(['layout', 'layout', 'layout'])
  })

  it('a whole name linked into a set can become a site plan: its link keeps a kind it may carry, and it saves', async () => {
    const t = await setup([['ground', 'main', 'style'], ['ground', 'two', 'style']])
    const set = newSet('Main field')
    await updateDoc(t.s, (d) => { (d as unknown as ProductionDocument).sets = { [set.id]: set } }, 'set')
    const id = await t.link({ kind: 'key', id: Object.values(t.doc().keys)[0].id }, { kind: 'set', id: set.id }, 'style')
    expect(nodeInSet(t.doc(), t.nodes[1].node)).toBe(true)
    t.ctrl.setRole('ground', 'site_map')
    expect(await t.saved()).toEqual([])
    expect([t.ref(0)!.role, t.ref(1)!.role, t.doc().links[id].role]).toEqual(['site_map', 'site_map', 'style'])
  })

  it('a set’s picture is not said to be missing from the Storyboard; one that feeds nothing is', async () => {
    const t = await setup([['siteplan', 'main', 'site_map'], ['bridge', 'main', 'other']])
    const set = newSet('Main field')
    await updateDoc(t.s, (d) => {
      const x = d as unknown as ProductionDocument
      x.sets = { [set.id]: set }
      // A storyboard with a shot: no plan still to come takes every named picture.
      const sb = mainStoryboard(x)!.id
      const shot = newId('shot')
      x.shots[shot] = { id: shot, v: 1, field_v: {}, storyboard_id: sb, rank: 'a0', kind: 'shot', duration_s: 5, camera: { size: 'insert' }, status: 'locked' } as never
    }, 'set and shot')
    await t.link({ kind: 'ref', id: t.ref(0)!.id }, { kind: 'set', id: set.id }, 'site_map')
    expect(unlinkedFor(t.doc(), mainStoryboard(t.doc())!.id).refs.map((r) => r.key)).toEqual(['bridge'])
  })

  it('without asking for it, a name in use keeps its kind', async () => {
    const t = await setup([['stand', 'main', 'layout']])
    t.ctrl.name(t.nodes[0].node, 'stand', 'two', 'character')
    expect(await t.saved()).toEqual([])
    expect(t.ref(0)).toMatchObject({ variant: 'two', role: 'layout' })
  })

  it('a picture of a set is offered a set’s kinds first, never character; none is a read document', () => {
    expect(firstRoles(true)).toEqual(expect.arrayContaining(['site_map', 'layout', 'texture', 'style', 'prop']))
    expect(firstRoles(true)).not.toContain('character')
    expect(firstRoles(false)[0]).toBe('character')
    expect(PICTURE_ROLES).not.toContain('document')
  })
})
