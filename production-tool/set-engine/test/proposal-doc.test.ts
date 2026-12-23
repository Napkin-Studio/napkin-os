// Proposals on the document's form (contracts/set-proposal.festival-v2.json against set-plan.festival-v2.json).
import { expect, test } from 'vitest'
import { compile } from '../src/plan/compile'
import { applyProposal, rankAfter } from '../src/plan/proposal'
import type { Json } from '../src/types'
import doc from './fixtures/festival-v2.json'
import proposal from '../../contracts/examples/set-proposal.festival-v2.json'
import festival from './golden/festival.json'

test('the contracts example proposal applies to the document as it does to the build list', () => {
  const r = applyProposal(structuredClone(doc), structuredClone(proposal))
  const list = applyProposal(structuredClone((festival as Json).v2.plan), structuredClone(proposal))
  expect(r.applied).toBe(list.applied)
  expect(r.issues).toEqual(list.issues)
  expect(r.plan.version).toBe(1)
  expect(Object.keys(r.plan.items)).toContain('food_link')
  expect(r.plan.items.tables).toBeUndefined()
  expect(r.plan.items.food.pitch).toBe(8)
  expect(r.plan.items.food_link.rank > r.plan.items.walk_food.rank).toBe(true)
  expect(r.plan.items.food_link.id).toBeUndefined()
  // what was kept, as one patch, with its reasons
  expect(Object.keys(r.changes.set).sort()).toEqual(Object.keys(proposal.set).filter((id) => r.changes.set[id]).sort())
  for (const id of [...Object.keys(r.changes.set), ...r.changes.remove, ...r.changes.add.map((a: Json) => a.id)]) expect(r.changes.why[id]).toBe((proposal.why as Json)[id])
  // and the result builds what the build list's result builds
  const a = compile(r.plan), b = compile(list.plan)
  expect(a.parts.list.length).toBe(b.parts.list.length)
  expect(a.issues.map((i) => i.msg)).toEqual(b.issues.map((i) => i.msg))
})
test('a proposal cannot change an item\'s rank', () => {
  const r = applyProposal(structuredClone(doc), { base_version: 0, set: { bar: { rank: 'a0', at: [60, 82] } } })
  expect(r.issues.some((i) => i.check === 'proposal_refused' && i.id === 'bar')).toBe(true)
  expect(r.plan.items.bar.rank).toBe((doc as Json).items.bar.rank)
  expect(r.plan.items.bar.at).toEqual([60, 82])
})
test('ranks for added items sort after the last, in order', () => {
  const a = rankAfter('a9', 0), b = rankAfter('a9', 1)
  expect('a9' < a && a < b).toBe(true)
  expect(rankAfter('z'.repeat(64), 3).length).toBeLessThanOrEqual(64)
})
test('a change that sets a field to null takes it out; a needed field taken out is the item\'s own error (UAT R35)', () => {
  const plan = { name: 'T', version: 0, site: { w: 40, d: 25 }, items: {
    crowd: { kind: 'crowd_zone', zone: { at: [0, 0], w: 5, d: 5 }, n: 20, face: 'gone_stage', mood: 'warm', rank: 'a0' },
  } }
  const r = applyProposal(structuredClone(plan), { base_version: 0, set: { crowd: { face: null, mood: 'chatting' } } })
  expect(r.applied).toBe(1)
  expect(r.plan.items.crowd).not.toHaveProperty('face')
  expect(r.plan.items.crowd.mood).toBe('chatting')
  expect(r.changes.set.crowd).toEqual({ face: null, mood: 'chatting' })
  expect(compile(r.plan).issues.filter((i) => i.id === 'crowd' && i.check === 'unknown_ref')).toEqual([])
  const needed = applyProposal(structuredClone(plan), { base_version: 0, set: { crowd: { zone: null } } })
  expect(needed.plan.items.crowd).not.toHaveProperty('zone')
  expect(compile(needed.plan).issues.some((i) => i.id === 'crowd' && i.level === 'error')).toBe(true)
})
