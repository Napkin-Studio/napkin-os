// A set's views in the document (features/set-views.clan test plan, unit): a send writes pictures named set_<camera>
// with role layout, sets[id].views {ref, at}, and the set → storyboard link, as ONE undo step on the real store (its
// schema and integrity checks run); a send again keeps the ref and its name; a shot gets the still as its layout; the
// storyboard's scope shows the set and its views; the card's view is the active shot's.

import { describe, expect, it } from 'vitest'
import type { Sha256 } from '../../contracts/types'
import { systemUpdate } from '../../doc/store'
import { scopeOf } from '../../model/scope'
import { mainStoryboard, shotsOf as boardShots } from '../../model/selectors'
import { addShots, MAYA, modelStore } from '../../test/model'
import { addSetEntity, newSet, setOf, type SetEntity } from '../model'
import { activeView, sendProblem, shotTargets, storyboardTargets, viewName, viewVariant, writeViews, type Still } from './views'

const sha = (c: string) => `sha256:${c.repeat(64)}` as Sha256
const still = (camId: string, c: string): Still => ({ camId, sha: sha(c), bytes: 1234, w: 1600, h: 900 })

async function withSet() {
  const s = modelStore()
  await s.create(MAYA, 'Festival')
  const set: SetEntity = {
    ...newSet('Summer Sound'),
    cameras: {
      gate: { rank: 'a1', name: 'Gate', pos: [0, 1.7, 135], look: [0, 5, 60], fov: 48 },
      crowd_pov: { rank: 'a0', name: 'Crowd POV', pos: [0, 1.7, 20], look: [0, 4, -60], fov: 44 },
    },
  }
  await addSetEntity(s, set)
  await s.flush()
  return { s, id: set.id, sb: mainStoryboard(s.get())!.id }
}

describe('view names', () => {
  it('set_<camera>, lower case with hyphens, numbered on a clash', () => {
    expect(viewVariant('crowd_POV')).toBe('crowd-pov')
    expect(viewVariant('__')).toBe('view')
    expect(viewVariant('a'.repeat(70))).toHaveLength(32)
  })
})

describe('Send views to Storyboard: the write', { timeout: 30_000 }, () => {
  it('one undo step: layout refs named set_<camera>, views {ref, at}, the set linked made_for', async () => {
    const { s, id, sb } = await withSet()
    expect(sendProblem(s.get(), id, { kind: 'storyboard', id: sb })).toBeNull()
    expect(storyboardTargets(s.get(), id)).toEqual([expect.objectContaining({ id: sb, linked: false })])
    const said = await writeViews(s, id, [still('crowd_pov', 'a'), still('gate', 'b')], { kind: 'storyboard', id: sb }, '2026-12-19T12:00:00.000Z')
    await s.flush()
    expect(said).toBeNull()
    const d = s.get()
    const set = setOf(d, id)!
    expect(Object.keys(set.views!).sort()).toEqual(['crowd_pov', 'gate'])
    const ref = d.refs[set.views!.gate!.ref]!
    expect(ref).toMatchObject({ key: 'set', variant: 'gate', role: 'layout', asset: sha('b'), label: 'Summer Sound · Gate' })
    expect(d.refs[set.views!.crowd_pov!.ref]!.variant).toBe('crowd-pov')
    expect(d.assets[sha('b')]).toMatchObject({ kind: 'image', mime: 'image/png', w: 1600, h: 900, origin: 'drawn', rights: 'own' })
    expect(set.views!.gate!.at).toBe('2026-12-19T12:00:00.000Z')
    const links = Object.values(d.links).filter((l) => l.from.kind === 'set')
    expect(links).toEqual([expect.objectContaining({ from: { kind: 'set', id }, to: { kind: 'storyboard', id: sb }, role: 'made_for' })])
    expect(s.undoer.serialize().undo).toHaveLength(1)
    expect(storyboardTargets(s.get(), id)[0]!.linked).toBe(true)

    // the storyboard sees the set as an input, and its views as layout pictures in shot order
    const scope = scopeOf(s.get(), sb).filter((x) => x.kind === 'set' || x.through === id)
    expect(scope.map((x) => [x.kind, x.role, x.name ?? x.label])).toEqual([
      ['set', 'made_for', 'Set · Summer Sound'], ['ref', 'layout', 'set_crowd-pov'], ['ref', 'layout', 'set_gate'],
    ])

    // undo takes the whole send back
    await s.undo()
    expect(setOf(s.get(), id)!.views).toBeUndefined()
    expect(Object.values(s.get().links).filter((l) => l.from.kind === 'set')).toHaveLength(0)
  })

  it('a send again keeps the ref, its name and the one link; the picture is the new one', async () => {
    const { s, id, sb } = await withSet()
    await writeViews(s, id, [still('gate', 'b')], { kind: 'storyboard', id: sb }, '2026-12-19T12:00:00.000Z')
    const ref1 = setOf(s.get(), id)!.views!.gate!.ref
    await writeViews(s, id, [still('gate', 'c')], { kind: 'storyboard', id: sb }, '2026-12-19T12:05:00.000Z')
    await s.flush()
    const d = s.get()
    const v = setOf(d, id)!.views!.gate!
    expect(v).toEqual({ ref: ref1, at: '2026-12-19T12:05:00.000Z' })
    expect(d.refs[ref1]!.asset).toBe(sha('c'))
    expect(Object.values(d.refs).filter((r) => r.key === 'set')).toHaveLength(1)
    expect(Object.values(d.links).filter((l) => l.from.kind === 'set')).toHaveLength(1)
  })

  it('another set’s camera of the same name gets a numbered name', async () => {
    const { s, id, sb } = await withSet()
    const other: SetEntity = { ...newSet('Second'), cameras: { gate: { rank: 'a0', name: 'Gate', pos: [1, 1.7, 1], look: [0, 1, 0], fov: 40 } } }
    await addSetEntity(s, other)
    await writeViews(s, id, [still('gate', 'b')], { kind: 'storyboard', id: sb })
    expect(viewName(s.get(), setOf(s.get(), other.id)!, 'gate')).toEqual({ key: 'set', variant: 'gate2' })
    expect(viewName(s.get(), setOf(s.get(), id)!, 'gate')).toEqual({ key: 'set', variant: 'gate' })
  })

  it('to a shot: the set linked made_for, the still as the shot’s layout', async () => {
    const { s, id, sb } = await withSet()
    await systemUpdate(s, (d) => { addShots(d, 2) }, 'shots')
    const shot = boardShots(s.get(), sb)[1]!.id
    expect(shotTargets(s.get(), id).map((t) => t.label)).toContain(`Shot 2 · ${s.get().storyboards[sb]!.title}`)
    const said = await writeViews(s, id, [still('gate', 'b')], { kind: 'shot', id: shot })
    await s.flush()
    expect(said).toBeNull()
    const d = s.get()
    const ref = setOf(d, id)!.views!.gate!.ref
    const links = Object.values(d.links)
    expect(links).toEqual(expect.arrayContaining([
      expect.objectContaining({ from: { kind: 'set', id }, to: { kind: 'shot', id: shot }, role: 'made_for' }),
      expect.objectContaining({ from: { kind: 'ref', id: ref }, to: { kind: 'shot', id: shot }, role: 'layout' }),
    ]))
    // the shot's scope: the set, without every other view, and the one still as its layout
    const scope = scopeOf(d, shot).filter((x) => x.via === 'link')
    expect(scope.map((x) => [x.kind, x.role])).toEqual(expect.arrayContaining([['set', 'made_for'], ['ref', 'layout']]))
    expect(scopeOf(d, shot).filter((x) => x.through === id)).toHaveLength(0)
  })
})

describe('the card’s view', { timeout: 30_000 }, () => {
  it('the active shot’s last view, else the newest', async () => {
    const { s, id } = await withSet()
    await writeViews(s, id, [still('gate', 'b')], null, '2026-12-19T12:00:00.000Z')
    await writeViews(s, id, [still('crowd_pov', 'a')], null, '2026-12-19T12:01:00.000Z')
    const d = s.get()
    const set = setOf(d, id)!
    expect(activeView(d, set, null)).toMatchObject({ camId: 'crowd_pov', asset: sha('a'), name: 'Crowd POV' })
    expect(activeView(d, set, 'gate')).toMatchObject({ camId: 'gate', asset: sha('b') })
    expect(activeView(d, { cameras: set.cameras }, 'gate')).toBeNull()
  })
})
