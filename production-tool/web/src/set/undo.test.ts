// The Set on the real store (features/set-node.clan test plan): a move with auto-pin is one undo step, and undoing it
// puts back the place and the pin together; adding the set is never one; a Set node leaving the canvas takes the set
// and its links, and comes back whole; the stills its cameras made stay (they are refs, and refs are roots).

import { describe, expect, it } from 'vitest'
import type { Link, ProductionDocument, Sha256 } from '../contracts/types'
import { roots } from '../doc/gc'
import { deleteFrom, removeSet, restoreTo } from '../doc/remove'
import { emptyDocument, systemUpdate } from '../doc/store'
import { mainStoryboard } from '../model/selectors'
import { MAYA, modelStore } from '../test/model'
import { addSetEntity, deleteItems, moveItems, newSet, setOf, type SetEntity } from './model'

async function withSet() {
  const s = modelStore()
  await s.create(MAYA, 'Festival')
  const set: SetEntity = {
    ...newSet('Festival'),
    items: {
      stage: { kind: 'stage', rank: 'a0', label: 'Main stage', at: [0, -20], w: 18, d: 12 },
      bar: { kind: 'tent', rank: 'a1', label: 'Bar', at: [30, 10] },
    },
  }
  await addSetEntity(s, set)
  await s.flush()
  return { s, id: set.id }
}

describe('the Set on the store', () => {
  it('adding a set is not an undo step', async () => {
    const { s, id } = await withSet()
    expect(setOf(s.get(), id)?.name).toBe('Festival')
    expect(s.undoLabels().undo).toBeFalsy()
  })

  it('a move with auto-pin is one undo step; undo puts back the place and the pin', async () => {
    const { s, id } = await withSet()
    expect(await moveItems(s, id, { stage: [10, -20] }, { autoPin: true })).toBe(true)
    await s.flush()
    const moved = setOf(s.get(), id)!.items.stage!
    expect(moved.at).toEqual([10, -20])
    expect(moved.pinned).toEqual(['at'])
    expect(s.undoLabels().undo).toBeTruthy()
    expect(s.undoer.serialize().undo).toHaveLength(1)
    expect((await s.undo()).done).toBe(true)
    const back = setOf(s.get(), id)!.items.stage!
    expect(back.at).toEqual([0, -20])
    expect(back.pinned).toBeUndefined()
    expect(s.undoLabels().undo).toBeFalsy()
  })

  it('with auto-pin off, a move leaves the pin alone', async () => {
    const { s, id } = await withSet()
    await moveItems(s, id, { bar: [31, 10] }, { autoPin: false })
    await s.flush()
    expect(setOf(s.get(), id)!.items.bar!.pinned).toBeUndefined()
  })

  it('deleting an item clears what mentions it, in one step; undo puts both back (#530)', async () => {
    const { s, id } = await withSet()
    await systemUpdate(s, (d) => {
      const items = (d as unknown as { sets: Record<string, SetEntity> }).sets[id]!.items
      items.crowd = { kind: 'crowd_zone', rank: 'a2', zone: { at: [0, 0], w: 10, d: 10 }, n: 20, face: 'stage' }
      items.queue = { kind: 'queue', rank: 'a3', for: 'stage', n: 5 }
    }, 'seed')
    await s.flush()
    expect(await deleteItems(s, id, ['stage'])).toBe(true)
    await s.flush()
    const left = setOf(s.get(), id)!.items
    expect(left.stage).toBeUndefined()
    expect(left.crowd).not.toHaveProperty('face')
    expect(left.queue!.for).toBe('stage')   // nothing to queue at without it: its check still says so
    expect(s.undoLabels().undo).toMatch(/clear 1 reference to it/)
    expect((await s.undo()).done).toBe(true)
    const back = setOf(s.get(), id)!.items
    expect(back.stage?.at).toEqual([0, -20])
    expect(back.crowd!.face).toBe('stage')
    expect(s.undoLabels().undo).toBeFalsy()
  })

  it('a Set node leaving the canvas takes the set and its links; restoring brings both back', async () => {
    const { s, id } = await withSet()
    const sb = mainStoryboard(s.get())!.id
    const link: Link = { id: 'link_01K7A0000000000000000000ST', v: 1, field_v: {}, from: { kind: 'set', id }, to: { kind: 'storyboard', id: sb }, role: 'made_for' }
    await systemUpdate(s, (d) => { d.links[link.id] = link }, 'link the set')
    await s.flush()
    const r = await deleteFrom(s, (d) => removeSet(d, id), { system: true })
    await s.flush()
    expect(setOf(s.get(), id)).toBeUndefined()
    expect(s.get().links[link.id]).toBeUndefined()
    await restoreTo(s, r)
    await s.flush()
    expect(setOf(s.get(), id)?.items.stage?.at).toEqual([0, -20])
    expect(s.get().links[link.id]?.role).toBe('made_for')
  })

  it('a camera’s still is a ref, so Clean up keeps its picture after the set is gone', () => {
    const sha = `sha256:${'c'.repeat(64)}` as Sha256
    const d = emptyDocument(MAYA)
    d.refs.ref_01K7A0000000000000000000VW = { asset: sha } as unknown as ProductionDocument['refs'][string]
    expect(roots(d, []).has(sha)).toBe(true)
  })
})
