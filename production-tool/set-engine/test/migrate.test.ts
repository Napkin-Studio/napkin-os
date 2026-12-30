// plan/migrate.ts: the prototype's build list (form 0) to the document's form (1).
import { expect, test } from 'vitest'
import { compile } from '../src/plan/compile'
import { migrate, rankAt } from '../src/plan/migrate'
import type { Json } from '../src/types'
import festival from './golden/festival.json'
import docV1 from './fixtures/festival-v1.json'
import docV2 from './fixtures/festival-v2.json'
import { digest } from './oracle/digest'

test('the festival plans migrate to the contracts examples exactly', () => {
  expect(migrate((festival as Json).v1.plan).plan).toEqual(docV1)
  expect(migrate((festival as Json).v2.plan).plan).toEqual(docV2)
})
test('a migrated plan builds what it built before', () => {
  for (const k of ['v1', 'v2']) {
    const p = (festival as Json)[k].plan
    expect(digest(compile(migrate(p).plan))).toEqual(digest(compile(p)))
  }
})
test('ids the document cannot key are renamed, and every reference follows', () => {
  const r = migrate({ site: { w: 100, d: 100 }, items: [
    { id: 'main stage', kind: 'stage', at: [0, 0] },
    { id: 'deck:1', kind: 'deck', at: [10, 10] },
    { kind: 'stall', on: 'deck:1.top' },
    { id: 'p', kind: 'path', points: [[0, 0], [10, 0]] },
    { id: 'main_stage', kind: 'prop', rel: { east_of: 'main stage' } },
    { id: 'fz', kind: 'fence', points: [[-5, 5], [5, 5]], gaps: [{ item: 'main stage' }] },
  ], cameras: [{ name: 'gate cam', pos: [0, 2, 10], look: [0, 0, 0] }], camera_paths: [{ name: 'fly', camera: 'gate cam', keys: [{ t: 0, pos: [0, 5, 5] }, { t: 2, pos: [0, 5, -5] }] }] })
  expect(r.ids.items).toEqual({ 'main stage': 'main_stage_2', 'deck:1': 'deck_1' })
  expect(Object.keys(r.plan.items)).toEqual(['main_stage_2', 'deck_1', 'stall_1', 'p', 'main_stage', 'fz'])
  expect(r.plan.items.stall_1.on).toBe('deck_1.top')
  expect(r.plan.items.main_stage.rel.east_of).toBe('main_stage_2')
  expect(r.plan.items.fz.gaps[0].item).toBe('main_stage_2')
  expect(r.plan.cameras.gate_cam.name).toBe('gate_cam')
  expect(r.plan.camera_paths.fly.camera).toBe('gate_cam')
  expect(r.engine).toEqual({ plan_form: 1, kit: 1 })
  expect(migrate(r.plan).plan).toBe(r.plan)
})
test('ranks keep their order past 62 entries', () => {
  const rs = Array.from({ length: 5000 }, (_, i) => rankAt(i))
  expect([...rs].sort()).toEqual(rs)
  expect(rs.every((r) => /^[a-zA-Z][0-9A-Za-z]{0,63}$/.test(r))).toBe(true)
})
