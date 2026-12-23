// The Set node on the canvas (features/set-node.clan): + Node › Set makes the set and its card as one undo step on
// the canvas (the set itself is a system write); the card is a link end, so pictures and a Brand Clan can feed it.

import { describe, expect, it } from 'vitest'
import { endOf } from '../canvas/nodes/nodes'
import { FakeCanvas } from '../test/fakeCanvas'
import { MAYA, modelStore } from '../test/model'
import { addSet, freeSetName, setElement } from './canvas'
import { SET_CARD, setOfElement } from './card'
import { setOf } from './model'

describe('+ Node › Set', () => {
  it('makes an empty set and its card, one undoable canvas step, selected', async () => {
    const s = modelStore()
    await s.create(MAYA, 'Festival')
    const canvas = new FakeCanvas()
    const id = await addSet({ canvas, doc: s })
    await s.flush()
    expect(setOf(s.get(), id)).toMatchObject({ name: 'Set', items: {}, engine: { plan_form: 1, kit: 1 } })
    const el = setElement({ canvas, doc: s }, id)!
    expect(setOfElement(el)).toBe(id)
    expect([el.width, el.height]).toEqual([SET_CARD.w, SET_CARD.h])
    expect(canvas.commits).toEqual([{ undoable: true, n: 1 }])
    expect(canvas.selected).toEqual([el.id])
    // The card is a link end: a picture can be linked into it.
    expect(endOf(el, s.get())).toMatchObject({ doc: { kind: 'set', id }, core: { kind: 'set' } })
    // A second one gets its own name.
    const two = await addSet({ canvas, doc: s })
    await s.flush()
    expect(setOf(s.get(), two)?.name).toBe('Set 2')
  })

  it('names a new set clear of the others', () => {
    expect(freeSetName([])).toBe('Set')
    expect(freeSetName(['Set', 'Set 2'])).toBe('Set 3')
  })
})
