// Build phases and the other things a proposal may change (features/set-phases.clan): which items stand when, the plan
// of one phase, the site, a scale, the list of phases and the cameras, all on the document's form.
import { expect, test } from 'vitest'
import { compile } from '../src/plan/compile'
import { scaleItem } from '../src/plan/ops'
import { phaseCounts, phasesOf, planAtPhase, standing } from '../src/plan/phases'
import { applyProposal } from '../src/plan/proposal'
import { prepare } from '../src/plan/validate'
import type { Json } from '../src/types'
import doc from './fixtures/festival-v2.json'

const small = (): Json => ({
  site: { w: 100, d: 80 },
  items: {
    road: { kind: 'path', rank: 'a1', points: [[-40, 0], [40, 0]], width: 6, phase_in: 'build' },
    hall: { kind: 'tent', rank: 'a2', at: [0, 20], w: 20, d: 10, h: 5, phase_in: 'show' },
    crane: { kind: 'prop', rank: 'a3', at: [10, -20], w: 3, d: 3, h: 8, phase_in: 'build', phase_out: 'show' },
    bar: { kind: 'stall', rank: 'a4', at: [-20, 20], w: 4, d: 3 },
  },
})

test('a set that names no phases has the defaults, and every item stands in each', () => {
  expect(phasesOf(doc).map((p) => p.id)).toEqual(['build', 'show', 'dismantle'])
  for (const p of ['build', 'show', 'dismantle']) expect(standing(doc, p).stands.size).toBe(Object.keys((doc as Json).items).length)
  // and it builds as it did: no phase issue, the same plan out
  const r = prepare(structuredClone(doc))
  expect(r.issues.filter((i) => i.check === 'unknown_phase' || i.check === 'phase_order')).toEqual([])
  expect(r.plan.phases).toBeUndefined()
})

test('an item stands from the phase it goes in up to, not in, the phase it comes out', () => {
  const p = small()
  expect([...standing(p, 'build').stands].sort()).toEqual(['bar', 'crane', 'road'])
  expect([...standing(p, 'show').stands].sort()).toEqual(['bar', 'hall', 'road'])
  expect([...standing(p, null).stands].sort()).toEqual(['bar', 'crane', 'hall', 'road'])
  expect(Object.keys(planAtPhase(p, 'build').items).sort()).toEqual(['bar', 'crane', 'road'])
  expect(planAtPhase(p, 'nope')).toBe(p)
  expect(phaseCounts(p)).toEqual([{ id: 'build', goesIn: 3, stands: 3 }, { id: 'show', goesIn: 1, stands: 3 }, { id: 'dismantle', goesIn: 0, stands: 3 }])
})

test('the plan of a phase builds, and its checks are those of what stands in it', () => {
  const p = small()
  p.items.blocker = { kind: 'prop', rank: 'a5', at: [0, 0], w: 4, d: 4, h: 2, phase_in: 'show' }   // on the road, from the show on
  const all = compile(p), build = compile(planAtPhase(p, 'build'))
  expect(all.issues.some((i) => i.id === 'blocker' || i.ids?.includes('blocker'))).toBe(true)
  expect(build.issues.some((i) => i.id === 'blocker' || i.ids?.includes('blocker'))).toBe(false)
  expect(build.items.has('hall')).toBe(false)
  expect(build.items.has('crane')).toBe(true)
})

test('the person\'s own phases are read in rank order; a slip is a warning and never takes an item out', () => {
  const p = small()
  p.phases = { wk2: { rank: 'b', name: 'Week 2' }, wk1: { rank: 'a', name: 'Week 1', start: '2027-06-01', end: '2027-06-07' }, show: { rank: 'c', name: 'Show' } }
  p.items.road.phase_in = 'wk1'; p.items.crane.phase_in = 'wk2'; p.items.crane.phase_out = 'wk1'; p.items.hall.phase_in = 'nowhere'
  expect(phasesOf(p).map((x) => x.id)).toEqual(['wk1', 'wk2', 'show'])
  const r = prepare(p)
  expect(r.plan.phases.map((x: Json) => x.id)).toEqual(['wk1', 'wk2', 'show'])
  expect(r.plan.items.map((x: Json) => x.id).sort()).toEqual(['bar', 'crane', 'hall', 'road'])
  expect(r.issues.filter((i) => i.level === 'error')).toEqual([])
  expect(r.issues.find((i) => i.check === 'unknown_phase' && i.id === 'hall')).toBeTruthy()
  expect(r.issues.find((i) => i.check === 'phase_order' && i.id === 'crane')).toBeTruthy()
})

test('an item that stands before what it is placed from is warned about, and the phase keeps both', () => {
  const p = small()
  p.items.row = { kind: 'stall_row', rank: 'a6', along: 'road', n: 4, phase_in: 'build' }
  p.items.road.phase_in = 'show'
  const s = standing(p, 'build')
  expect(s.stands.has('row')).toBe(true)
  expect(s.carried.has('road')).toBe(true)
  expect(prepare(p).issues.find((i) => i.check === 'phase_order' && i.id === 'row')).toBeTruthy()
})

test('a proposal sets items\' phases, even on a pinned item, and refuses a phase the set does not have', () => {
  const p = small(); p.items.hall.pinned = true
  const r = applyProposal(p, { base_version: 0, set: { hall: { phase_in: 'build' }, bar: { phase_in: 'week9' }, crane: { phase_out: 'build' } } })
  expect(r.plan.items.hall.phase_in).toBe('build')
  expect(r.plan.items.bar.phase_in).toBeUndefined()
  expect(r.plan.items.crane.phase_out).toBe('show')
  expect(r.issues.map((i) => i.id).sort()).toEqual(['bar', 'crane'])
  expect(Object.keys(r.changes.set)).toEqual(['hall'])
})

test('a proposal names the list of phases; a phase items still name cannot go', () => {
  const p = small()
  const bad = applyProposal(p, { base_version: 0, phases: [{ id: 'wk1', name: 'Week 1' }, { id: 'show', name: 'Show' }] })
  expect(bad.plan.phases).toBeUndefined()
  expect(bad.issues.find((i) => i.id === 'phases')?.msg).toMatch(/build.*still named/)
  const ok = applyProposal(p, { base_version: 0, phases: [{ id: 'wk1', name: 'Week 1', start: '2027-06-01' }, { id: 'wk2', name: 'Week 2' }, { id: 'show', name: 'Show' }], set: { road: { phase_in: 'wk1' }, crane: { phase_in: 'wk2' } } })
  expect(ok.issues).toEqual([])
  expect(phasesOf(ok.plan).map((x) => x.name)).toEqual(['Week 1', 'Week 2', 'Show'])
  expect(ok.changes.phases?.length).toBe(3)
  expect(ok.plan.items.road.phase_in).toBe('wk1')
  expect(ok.plan.version).toBe(1)
  // the same moves with a list that can't be read: the items go back to the phases they had
  const half = applyProposal(p, { base_version: 0, phases: [{ id: 'wk1', name: '' }], set: { road: { phase_in: 'wk1', width: 8 } } })
  expect(half.plan.items.road.phase_in).toBe('build')
  expect(half.plan.items.road.width).toBe(8)
})

test('a proposal changes the site\'s sides, and nothing else of the site', () => {
  const r = applyProposal(small(), { base_version: 0, site: { w: 150 } })
  expect(r.plan.site).toEqual({ w: 150, d: 80 })
  expect(r.changes.site).toEqual({ w: 150 })
  expect(r.applied).toBe(1)
  const no = applyProposal(small(), { base_version: 0, site: { use: 'stand' } })
  expect(no.plan.site).toEqual({ w: 100, d: 80 })
  expect(no.issues[0].id).toBe('site')
  expect(applyProposal(small(), { base_version: 0, site: { w: 99999 } }).issues[0].id).toBe('site')
})

test('a scale moves and sizes everything about a point, the site and the cameras with it', () => {
  const p = small()
  p.cameras = { wide: { rank: 'a', pos: [0, 10, 40], look: [0, 1.5, 0], fov: 40 } }
  const r = applyProposal(p, { base_version: 0, scale: { by: 2, about: [0, 0] } })
  expect(r.issues).toEqual([])
  expect(r.plan.site).toEqual({ w: 200, d: 160 })
  expect(r.plan.items.hall).toMatchObject({ at: [0, 40], w: 40, d: 20, h: 10 })
  expect(r.plan.items.road).toMatchObject({ points: [[-80, 0], [80, 0]], width: 12 })
  expect(r.plan.cameras.wide).toMatchObject({ pos: [0, 20, 80], look: [0, 3, 0], fov: 40, rank: 'a' })
  expect(r.changes.cameras?.set.wide).toEqual({ pos: [0, 20, 80], look: [0, 3, 0] })
  // about another point: that point stays where it is
  const q = applyProposal(small(), { base_version: 0, scale: { by: 0.5, about: [0, 20] } })
  expect(q.plan.items.hall.at).toEqual([0, 20])
  expect(q.plan.items.bar.at).toEqual([-10, 20])
})

test('a scale leaves a pinned item where the person put it, and says so', () => {
  const p = small(); p.items.hall.pinned = true
  const r = applyProposal(p, { base_version: 0, scale: { by: 2 } })
  expect(r.plan.items.hall).toMatchObject({ at: [0, 20], w: 20 })
  expect(r.plan.items.bar.at).toEqual([-40, 40])
  expect(r.issues.find((i) => i.check === 'pinned_moved' && i.id === 'hall')).toBeTruthy()
})

test('a scale reads lengths and places from each kind\'s schema: an angle, a count and a fraction stay', () => {
  expect(scaleItem({ kind: 'tent', at: [10, 10], w: 12, d: 8, h: 5, yaw: 30, openings: [{ face: 'south', from: 0.2, to: 0.8 }] }, { by: 3, about: [0, 0] }))
    .toEqual({ at: [30, 30], w: 36, d: 24, h: 15 })
  expect(scaleItem({ kind: 'crowd_zone', zone: { at: [5, 5], w: 10, d: 4, yaw: 20 }, n: 200, density_max: 2 }, { by: 2, about: [0, 0] }))
    .toEqual({ zone: { at: [10, 10], w: 20, d: 8, yaw: 20 } })
  expect(scaleItem({ kind: 'stall_grid', at: [0, 0], stall: [3, 3], cols: 4, rows: 2, pitch: 6, aisle: 4 }, { by: 2, about: [10, 0] }))
    .toEqual({ at: [-10, 0], stall: [6, 6], pitch: 12, aisle: 8 })
})

test('a proposal adds, changes and removes cameras; a look-at is never under the ground', () => {
  const p = small()
  p.cameras = { wide: { rank: 'a', name: 'Wide', pos: [0, 10, 40], look: [0, 1.5, 0], fov: 40 }, old: { rank: 'b', pos: [5, 2, 5], look: [0, 1, 0] } }
  const r = applyProposal(p, { base_version: 0, cameras: {
    add: [{ id: 'gate', name: 'Gate', pos: [-40, 1.7, 10], look: [0, -30, 0], fov: 50, note: 'Arrival', aspect: '16:9' }, { id: 'wide', pos: [0, 2, 0], look: [1, 1, 1] }, { id: 'low', pos: [0, 0, 0], look: [5, 1, 5] }, { id: 'bad', pos: [0, 2, 0] }],
    set: { wide: { fov: 30, look: [0, -5, 0], rank: 'zz' }, nobody: { fov: 30 } },
    remove: ['old', 'ghost'],
    why: { gate: 'The arrival view', old: 'A duplicate' },
  } })
  expect(Object.keys(r.plan.cameras).sort()).toEqual(['gate', 'low', 'wide'])
  expect(r.plan.cameras.gate).toMatchObject({ name: 'Gate', pos: [-40, 1.7, 10], look: [0, 0, 0], fov: 50, note: 'Arrival' })
  expect(r.plan.cameras.gate.rank > 'a').toBe(true)
  expect(r.plan.cameras.low.pos).toEqual([0, 0.3, 0])
  expect(r.plan.cameras.wide).toMatchObject({ rank: 'a', fov: 30, look: [0, 0, 0] })
  expect(r.changes.cameras).toMatchObject({ set: { wide: { fov: 30, look: [0, 0, 0] } }, remove: ['old'], why: { gate: 'The arrival view', old: 'A duplicate' } })
  expect(r.changes.cameras?.add.map((a: Json) => a.id)).toEqual(['gate', 'low'])
  expect(r.issues.map((i) => i.id).sort()).toEqual(['bad', 'ghost', 'nobody', 'wide', 'wide'])
  expect(r.applied).toBe(4)
  // and the plan it leaves is one the validator takes whole
  expect(prepare(r.plan).issues.filter((i) => i.level === 'error')).toEqual([])
})

test('a stale proposal changes none of them', () => {
  const p = small()
  const r = applyProposal(p, { base_version: 7, site: { w: 150 }, scale: { by: 2 }, cameras: { add: [{ id: 'c', pos: [0, 2, 0], look: [1, 1, 1] }] } })
  expect(r.stale).toBe(true)
  expect(r.plan).toBe(p)
  expect(r.changes.site).toBeUndefined()
})

test('the contracts\' phases example builds, and its proposal applies whole', async () => {
  const plan = (await import('../../contracts/examples/set-plan.phases.json')).default as Json
  const proposal = (await import('../../contracts/examples/set-proposal.phases.json')).default as Json
  expect(prepare(structuredClone(plan)).issues.filter((i) => i.level === 'error' || i.check === 'unknown_phase' || i.check === 'phase_order')).toEqual([])
  expect(Object.keys(planAtPhase(plan, 'wk1').items).sort()).toEqual(['bar', 'perimeter', 'trackway'])
  const r = applyProposal(structuredClone(plan), structuredClone(proposal))
  expect(r.issues).toEqual([])
  expect(phasesOf(r.plan).map((p) => p.id)).toEqual(['wk1', 'wk2', 'wk3', 'show', 'derig'])
  expect(r.plan.site).toMatchObject({ w: 150, d: 100 })
  expect(r.plan.items.food_hall).toMatchObject({ at: [0, 22.5], w: 37.5, d: 15 })
  expect(r.plan.items.toilets.phase_in).toBe('wk3')
  expect(r.plan.cameras.inside).toMatchObject({ fov: 33, roof_off: true })
  expect(r.plan.cameras.inside.note).toBeUndefined()
  expect(r.plan.cameras.gate.name).toBe('Gate')
  expect(prepare(r.plan).issues.filter((i) => i.level === 'error')).toEqual([])
})

test('the production kinds take phases and scale like any other (features/set-production-kit.clan)', async () => {
  const { quantities } = await import('../src/plan/quantities')
  const p: Json = { site: { w: 200, d: 160 }, items: {
    yard: { kind: 'area', rank: 'a0', zone: { at: [0, 0], w: 30, d: 20 }, made_of: 'trackway', phase_in: 'build', phase_out: 'dismantle' },
    lodge: { kind: 'existing', rank: 'a1', at: [60, 40], w: 20, d: 12, h: 8 },
    lawn: { kind: 'keep_out', rank: 'a2', zone: { at: [-60, 40], w: 20, d: 20 } },
    span: { kind: 'bridge', rank: 'a3', at: [0, -40], phase_in: 'show' },
    rig: { kind: 'truss', rank: 'a4', at: [30, -40], phase_in: 'show' },
    arch: { kind: 'portal', rank: 'a5', at: [-30, -40], phase_in: 'show' },
    genny: { kind: 'generator', rank: 'a6', at: [70, -50], phase_in: 'build' },
    tap: { kind: 'water_point', rank: 'a7', at: [75, -50], phase_in: 'build', phase_out: 'show' },
  } }
  expect(prepare(structuredClone(p)).issues.filter((i) => i.level === 'error' || i.check === 'unknown_phase' || i.check === 'phase_order')).toEqual([])
  expect(Object.keys(planAtPhase(p, 'build').items).sort()).toEqual(['genny', 'lawn', 'lodge', 'tap', 'yard'])
  expect(Object.keys(planAtPhase(p, 'show').items).sort()).toEqual(['arch', 'genny', 'lawn', 'lodge', 'rig', 'span', 'yard'])
  expect(Object.keys(planAtPhase(p, 'dismantle').items)).not.toContain('yard')
  // quantities of one phase: the trackway is counted while it is down, not after
  const has = (phase: string) => quantities(compile(planAtPhase(p, phase))).some((l) => l.ids.includes('yard'))
  expect([has('build'), has('show'), has('dismantle')]).toEqual([true, true, false])
  const r = applyProposal(p, { base_version: 0, scale: { by: 2, about: [0, 0] } })
  expect(r.issues).toEqual([])
  expect(r.plan.items.yard.zone).toMatchObject({ at: [0, 0], w: 60, d: 40 })
  expect(r.plan.items.lodge).toMatchObject({ at: [120, 80], w: 40, d: 24, h: 16 })
  expect(r.plan.items.tap.at).toEqual([150, -100])
  expect(prepare(r.plan).issues.filter((i) => i.level === 'error')).toEqual([])
})

test('a new site size keeps the drawing under the plan; a scale takes it along (features/set-underlay.clan)', () => {
  const under = { ref: 'ref_01J0000000000000000000000A', px: [1000, 800], m_per_px: 0.5, at: [10, -20], yaw: 15, opacity: 0.6, cal: { a: [10, 10], b: [160, 10], m: 75 } }
  const p = small(); p.site.underlay = under
  const sized = applyProposal(p, { base_version: 0, site: { w: 150, d: 120 } })
  expect(sized.plan.site).toEqual({ w: 150, d: 120, underlay: under })
  expect(sized.changes.scaled).toBeUndefined()
  const r = applyProposal(p, { base_version: 0, scale: { by: 2, about: [0, 0] } })
  expect(r.changes.scaled).toEqual({ by: 2, about: [0, 0] })
  expect(r.plan.site.underlay).toEqual({ ...under, m_per_px: 1, at: [20, -40], cal: { ...under.cal, m: 150 } })
  expect(applyProposal(p, { base_version: 0, site: { underlay: null } }).issues[0].id).toBe('site')
})
