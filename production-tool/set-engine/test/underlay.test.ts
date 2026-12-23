// site.underlay (features/set-underlay.clan): a drawing under the plan, for the room's Plan view only. The engine
// takes a plan that carries one without a word, reads none of it, and builds exactly what it built without it.
import { expect, test } from 'vitest'
import { compile } from '../src/plan/compile'
import { SITE } from '../src/plan/schema'
import { prepare } from '../src/plan/validate'
import type { Json } from '../src/types'
import docV2 from './fixtures/festival-v2.json'
import { digest } from './oracle/digest'

const UNDERLAY = { ref: 'ref_01K7S00000000000000000SM01', px: [2000, 1414], m_per_px: 0.18, at: [0, 0], yaw: 0, opacity: 0.6, locked: true, cal: { a: [310, 422], b: [726.67, 422], m: 75 } }

test('a site with a drawing under it prepares without an issue, and the engine keeps none of it', () => {
  const plan = { site: { w: 300, d: 220, use: 'outdoor', underlay: UNDERLAY }, items: {} }
  const r = prepare(plan)
  expect(r.issues).toEqual([])
  expect(r.plan.site).toEqual({ w: 300, d: 220, use: 'outdoor' })
  // a field the site does not have is still said
  expect(prepare({ site: { w: 300, d: 220, overlay: UNDERLAY }, items: {} }).issues.map((i) => i.check)).toEqual(['invalid_field'])
  expect('underlay' in SITE.shape).toBe(true)
})

test('a plan builds the same with and without a drawing under it', () => {
  const doc = structuredClone(docV2) as Json
  const before = digest(compile(structuredClone(doc)))
  doc.site.underlay = UNDERLAY
  expect(digest(compile(doc))).toEqual(before)
})
