// A node from another tool the document holds but this browser's canvas has no card for (features/pt-upstream-node-open.clan;
// found on the local stack 2026-12-11 checking "Open in" with real clicks): the canvas scene is this browser's own (IndexedDB),
// so a project saved in one browser and opened in another, or after its storage was cleared, held the Brief node in its
// document with nothing on the canvas: no card to read, link or open, and the spin-off would not bring it again (it is there).
// On open its card is put back, once, out of the person's undo; a card that is there is left alone.
import { describe, expect, it } from 'vitest'
import type { ProductionDocument } from '../../../contracts/types'
import { MAYA, modelStore } from '../../../test/model'
import { systemUpdate } from '../../../doc/store'
import { briefElement, placeMissingNodes, RESEARCH_CARD } from '../../../brief/canvas'
import { newBrief } from '../../../brief/model'
import { RESEARCH_APP_ID } from '../../../brief/research'
import { OwnAdapter } from './adapter'

const SHA = `sha256:${'b'.repeat(64)}`
async function heldOnly() {
  const s = modelStore()
  await s.create(MAYA, 'Elsewhere', true)
  const brief = newBrief({ documentId: 'doc-b', title: 'Weekend by Rail', appId: 'ie.napkin.brief-maker', dataSha256: SHA, version: 1, data: { project_name: 'Weekend by Rail' } }, 'spinoff')
  const research = newBrief({ documentId: 'doc-r', title: 'Lune', appId: RESEARCH_APP_ID, dataSha256: SHA, version: 1, data: { campaign: { name: { value: 'Lune' } }, report: {} } }, 'spinoff')
  await systemUpdate(s, (d) => { d.briefs = { [brief.id]: brief, [research.id]: research } }, 'held in the document, saved elsewhere')
  const a = new OwnAdapter()
  a.resize(1600, 1000, 0, 0)
  return { a, env: { canvas: a, doc: s as never }, brief, research, doc: () => s.get() as unknown as ProductionDocument }
}

describe('a node the document holds with no card on this canvas', () => {
  it('gets its card back, in view, its own size, nothing selected and nothing to undo', async () => {
    const { a, env, brief, research } = await heldOnly()
    expect(briefElement(env, brief.id)).toBeUndefined()
    const steps: unknown[] = []
    a.onStep?.((s) => steps.push(s))
    const made = placeMissingNodes(env)
    expect(made).toHaveLength(2)
    const b = briefElement(env, brief.id)!
    const r = briefElement(env, research.id)!
    expect(b).toBeTruthy()
    expect([r.width, r.height]).toEqual([RESEARCH_CARD.w, RESEARCH_CARD.h])
    const v = a.visibleBounds()
    for (const e of [b, r]) expect(e.x).toBeGreaterThanOrEqual(v.minX)
    expect(a.view().selectedIds).toHaveLength(0)
    expect(steps).toEqual([])
  })

  it('once: a card that is there is left alone', async () => {
    const { env, brief } = await heldOnly()
    placeMissingNodes(env)
    const first = briefElement(env, brief.id)!
    expect(placeMissingNodes(env)).toEqual([])
    expect(briefElement(env, brief.id)!.id).toBe(first.id)
  })
})
