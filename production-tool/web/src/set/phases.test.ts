// Build phases and the proposal's other parts in the room (features/set-phases.clan): the model's writes, the card's
// rows and ticks, the diff between two plans, and the engine's accept of a scale, a site size and cameras.

import { describe, expect, it } from 'vitest'
import { emptyDocument, SnapshotDocumentStore } from '../doc/store'
import { MAYA } from '../test/model'
import { applyPatch, camRow, changeCount, PHASES_ROW, pick, planDiff, planIn, planOf, rowsOf, SCALE_ROW, SITE_ROW, tick } from './agent/diff'
import { setEngine } from './engineSet'
import { newSet, setFields, setOf, setPhases, toPlan, writeAccepted, type SetEntity } from './model'
import { dateWords, freePhaseId, phasesOf, setAtPhase, spanWords } from './phases'

function storeWith(set: SetEntity) {
  const d = emptyDocument(MAYA, 'Show')
  ;(d as unknown as { sets: Record<string, SetEntity> }).sets = { [set.id]: set }
  return new SnapshotDocumentStore(d, null, 0)
}

function site(): SetEntity {
  const s = newSet('Show field')
  s.site = { w: 100, d: 80, use: 'outdoor' }
  s.items = {
    road: { rank: 'a0', kind: 'path', points: [[-40, 0], [40, 0]], width: 6, phase_in: 'build' },
    hall: { rank: 'a1', kind: 'tent', at: [0, 20], w: 20, d: 10, h: 5, phase_in: 'show', label: 'Food hall' },
    crane: { rank: 'a2', kind: 'prop', at: [10, -20], w: 3, d: 3, h: 8, phase_out: 'show' },
    bar: { rank: 'a3', kind: 'stall', at: [-20, 20], w: 4, d: 3, pinned: true },
  }
  s.cameras = { wide: { rank: 'a', name: 'Wide', pos: [0, 10, 40], look: [0, 1.5, 0], fov: 40 } }
  return s
}

describe('the set\'s phases', () => {
  it('a set that names none has Build, Show and Dismantle, and writes none until the person changes them', () => {
    const s = site()
    expect(phasesOf(s).map((p) => p.name)).toEqual(['Build', 'Show', 'Dismantle'])
    expect(s.phases).toBeUndefined()
    expect(toPlan(s).phases).toBeUndefined()
  })
  it('the site as it stands in a phase holds only what stands in it', () => {
    const s = site()
    expect(Object.keys(setAtPhase(s, 'build').items).sort()).toEqual(['bar', 'crane', 'road'])
    expect(Object.keys(setAtPhase(s, 'show').items).sort()).toEqual(['bar', 'hall', 'road'])
    expect(setAtPhase(s, null)).toBe(s)
  })
  it('the person names the phases in one step; an item that named a phase now gone stops naming it, and undo is one step', async () => {
    const s = site(), store = storeWith(s)
    await setPhases(store, s.id, [{ id: 'build', name: 'Week 1', start: '2027-06-01', end: '2027-06-07' }, { id: 'phase_4', name: 'Week 2' }, { id: 'dismantle', name: 'Derig' }], 'name the phases')
    const now = setOf(store.get(), s.id)!
    expect(phasesOf(now).map((p) => p.name)).toEqual(['Week 1', 'Week 2', 'Derig'])
    expect(phasesOf(now)[0]).toMatchObject({ start: '2027-06-01', end: '2027-06-07' })
    expect(now.items.road!.phase_in).toBe('build')
    expect(now.items.hall!.phase_in).toBeUndefined()
    expect(now.items.crane!.phase_out).toBeUndefined()
  })
  it('several items are given a phase at once, and a phase never pins', async () => {
    const s = site(), store = storeWith(s)
    await setFields(store, s.id, ['hall', 'bar'], { phase_in: 'dismantle' }, { autoPin: true })
    const now = setOf(store.get(), s.id)!
    expect(now.items.hall!.phase_in).toBe('dismantle')
    expect(now.items.bar!.phase_in).toBe('dismantle')
    expect(now.items.hall!.pinned).toBeUndefined()
  })
  it('says dates, a free id and when an item stands', () => {
    expect(dateWords({ start: '2027-06-01', end: '2027-06-07' })).toBe('1 Jun – 7 Jun')
    expect(dateWords({ start: '2027-06-01' })).toBe('from 1 Jun')
    expect(dateWords({})).toBe('')
    expect(freePhaseId([{ id: 'build' }, { id: 'show' }, { id: 'phase_4' }])).toBe('phase_5')
    expect(spanWords({ phase_in: 'build', phase_out: 'show' }, phasesOf(site()))).toBe('Build → out in Show')
  })
})

describe('the proposal card', () => {
  const p = {
    base_version: 1,
    scale: { by: 2, about: [0, 0] as [number, number] },
    site: { w: 500, d: 400 },
    phases: [{ id: 'wk1', name: 'Week 1', start: '2027-06-01' }, { id: 'wk2', name: 'Week 2' }, { id: 'show', name: 'Show' }],
    set: { road: { phase_in: 'wk1' }, hall: { phase_in: 'wk2', phase_out: null } },
    add: [{ id: 'fence', kind: 'fence', points: [[-40, -30], [40, -30]] as [number, number][], phase_in: 'wk1' }],
    cameras: { add: [{ id: 'gate', name: 'Gate', pos: [-40, 1.7, 10], look: [0, 1.5, 0], fov: 46, note: 'Arrival' }], set: { wide: { fov: 30 } }, remove: ['old'], why: { gate: 'The arrival view' } },
  }
  it('shows the scale, the site, the phases and each camera as rows, and an item\'s phases by name', () => {
    const rows = rowsOf(p, planOf(site()))
    const by = Object.fromEntries(rows.map((r) => [r.id, r]))
    expect(rows.slice(0, 3).map((r) => r.id)).toEqual([SCALE_ROW, SITE_ROW, PHASES_ROW])
    expect(by[SCALE_ROW]!.words).toMatch(/scaled × 2 about 0, 0 · site 100 × 80 m → 200 × 160 m/)
    expect(by[SITE_ROW]!.words).toBe('100 × 80 m → 500 × 400 m')
    expect(by[PHASES_ROW]!.words).toBe('Week 1 (from 1 Jun) → Week 2 → Show')
    expect(by.road!.words).toBe('goes in Week 1')
    expect(by.hall!.words).toBe('goes in Week 2 · stays to the end')
    expect(by.fence!.words).toMatch(/^goes in Week 1/)
    expect(by.road!.look).toBe(false)
    expect(by[camRow('gate')]).toMatchObject({ kind: 'added', name: 'Gate', what: 'shot', why: 'The arrival view' })
    expect(by[camRow('gate')]!.words).toMatch(/at -40, 10 · eye level 1.7 m · looks at 0, 0 \(1.5 m up\) · 24 mm · “Arrival”/)
    expect(by[camRow('wide')]!.words).toMatch(/^lens → /)
    expect(by[camRow('old')]!.kind).toBe('removed')
    expect(changeCount(p)).toBe(9)
  })
  it('an item moved to a new phase needs the new list: unticking the list unticks it', () => {
    const rows = rowsOf(p, planOf(site()))
    const all = new Set(rows.map((r) => r.id))
    const next = tick(rows, all, PHASES_ROW, false)
    expect(next.has('road')).toBe(false)
    expect(next.has('fence')).toBe(false)
    expect(next.has(SITE_ROW)).toBe(true)
  })
  it('picks the ticked rows only', () => {
    const got = pick(p, new Set([SITE_ROW, camRow('gate'), 'road']))
    expect(got).toEqual({ base_version: 1, set: { road: { phase_in: 'wk1' } }, site: { w: 500, d: 400 }, cameras: { add: p.cameras.add, why: { gate: 'The arrival view' } } })
    expect(pick(p, new Set([SCALE_ROW])).scale).toEqual(p.scale)
  })
  it('a patch applied to a copy and the diff back are the same changes', () => {
    const before = planOf(site())
    const after = applyPatch(before, { site: { w: 500 }, phases: p.phases, set: { road: { phase_in: 'wk1' } }, cameras: { add: p.cameras.add, set: { wide: { fov: 30 } } } })
    expect(after.site).toEqual({ w: 500, d: 80, use: 'outdoor' })
    expect(phasesOf(after).map((x) => x.id)).toEqual(['wk1', 'wk2', 'show'])
    expect(after.cameras!.gate!.rank > after.cameras!.wide!.rank).toBe(true)
    expect(planIn(after).phases).toBeDefined()
    const d = planDiff(before, after)
    expect(d.site).toEqual({ w: 500 })
    expect(d.phases).toEqual(p.phases)
    expect(d.set).toEqual({ road: { phase_in: 'wk1' } })
    expect(d.cameras).toEqual({ add: p.cameras.add, set: { wide: { fov: 30 } } })
    expect(planDiff(before, before)).toEqual({ base_version: 1 })
  })
})

describe('the engine\'s accept, and the one write', () => {
  it('a scale comes back as the item, camera and site changes it came to; a pinned item stays and says so', async () => {
    const s = site()
    const { accepted, refused } = await setEngine.accept(toPlan(s), { scale: { by: 2, about: [0, 0] } })
    expect(accepted.scale).toBeUndefined()
    expect(accepted.site).toEqual({ w: 200, d: 160 })
    expect(accepted.set!.hall).toEqual({ at: [0, 40], w: 40, d: 20, h: 10 })
    expect(accepted.set!.bar).toBeUndefined()
    expect(accepted.cameras!.set!.wide).toEqual({ pos: [0, 20, 80], look: [0, 3, 0] })
    expect(refused.some((r) => r.id === 'bar')).toBe(true)
    const store = storeWith(s)
    expect(await writeAccepted(store, s.id, accepted, 'Apply the Producer\'s proposal (1 change)')).toBe(true)
    const now = setOf(store.get(), s.id)!
    expect(now.site).toEqual({ w: 200, d: 160, use: 'outdoor' })
    expect(now.items.road!.points).toEqual([[-80, 0], [80, 0]])
    expect(now.items.bar!.at).toEqual([-20, 20])
    expect(now.cameras!.wide).toMatchObject({ rank: 'a', pos: [0, 20, 80] })
  })
  it('phases and cameras are accepted and written in the same step', async () => {
    const s = site()
    const { accepted, refused } = await setEngine.accept(toPlan(s), {
      phases: [{ id: 'build', name: 'Week 1' }, { id: 'wk2', name: 'Week 2' }, { id: 'show', name: 'Show' }],
      set: { hall: { phase_in: 'wk2' }, crane: { phase_in: 'nowhere' } },
      cameras: { add: [{ id: 'gate', name: 'Gate', pos: [-40, 1.7, 10], look: [0, -9, 0], fov: 46 }], set: { wide: { note: 'All of it' } } },
    })
    expect(accepted.phases!.map((x) => x.id)).toEqual(['build', 'wk2', 'show'])
    expect(accepted.set).toEqual({ hall: { phase_in: 'wk2' } })
    expect(accepted.cameras!.add![0]).toMatchObject({ id: 'gate', look: [0, 0, 0] })
    expect(refused.map((r) => r.id)).toEqual(['crane'])
    const store = storeWith(s)
    await writeAccepted(store, s.id, accepted, 'apply')
    const now = setOf(store.get(), s.id)!
    expect(phasesOf(now).map((x) => x.name)).toEqual(['Week 1', 'Week 2', 'Show'])
    expect(now.items.hall!.phase_in).toBe('wk2')
    expect(now.cameras!.gate).toMatchObject({ name: 'Gate', look: [0, 0, 0] })
    expect(now.cameras!.gate!.rank > 'a').toBe(true)
    expect(now.cameras!.wide!.note).toBe('All of it')
  })
  it('the checks of a phase are those of what stands in it', async () => {
    const s = site()
    s.items.block = { rank: 'a4', kind: 'prop', at: [0, 0], w: 4, d: 4, h: 2, phase_in: 'show' }
    const all = await setEngine.compile(toPlan(s)), build = await setEngine.compile(toPlan(setAtPhase(s, 'build')))
    const about = (b: typeof all) => b.issues.filter((i) => i.id === 'block' || i.ids?.includes('block')).length
    expect(about(all)).toBeGreaterThan(0)
    expect(about(build)).toBe(0)
    expect(build.items.has('hall')).toBe(false)
  })
})

describe('the drawing under the plan (features/set-underlay.clan)', () => {
  const under = { ref: 'ref_01J0000000000000000000000A', px: [1000, 800] as [number, number], m_per_px: 0.5, at: [10, -20] as [number, number], yaw: 15, locked: true }
  it('a new site size leaves it as it is; a scale takes it along with the plan', async () => {
    const s = site(); s.site = { ...s.site, underlay: under }
    const store = storeWith(s)
    const sized = await setEngine.accept(toPlan(s), { site: { w: 150 } })
    await writeAccepted(store, s.id, sized.accepted, 'resize')
    expect(setOf(store.get(), s.id)!.site).toEqual({ w: 150, d: 80, use: 'outdoor', underlay: under })
    const { accepted } = await setEngine.accept(toPlan(setOf(store.get(), s.id)!), { scale: { by: 2, about: [0, 0] } })
    expect(accepted.scaled).toEqual({ by: 2, about: [0, 0] })
    await writeAccepted(store, s.id, accepted, 'scale')
    const now = setOf(store.get(), s.id)!
    expect(now.site.underlay).toEqual({ ...under, m_per_px: 1, at: [20, -40] })
    expect(now.site.w).toBe(300)
  })
})
