// Camera moves, a shot's phase and the checks of the phase shown, in the room (features/set-phases-more.clan): the move
// in words and in time, its rows on the Producer's card, a copy and a diff that carry it, the document writes (Apply,
// Remove, deleting a shot, a phase gone), a still built from its shot's phase, the loop's phase and its words, and the
// mock relay's move.

import { describe, expect, it, vi } from 'vitest'
import { applyPatch, changeCount, moveRow, camRow, pick, planDiff, planIn, rowsOf, type DocPlan } from '../agent/diff'
import { loopDeps } from '../agent/useSetAgent'
import { roundWords, runRounds, type LoopDeps } from '../agent/loop'
import type { SetEngine } from '../engine'
import { movesOf, setPhases, toPlan, writeAccepted, type SetEntity } from '../model'
import { mockSetPlan } from '../../relay/mockSet'
import { dayN, scrubWords } from '../phases'
import type { SetMove, SetPlanInput } from '../../contracts/types'
import { moveOf, moveWords, poseAt, removeMove } from './moves'
import { shotPhase, studioPlan } from './plan'
import { deleteShot } from './shots'

const RISE: SetMove = { rank: 'm0', name: 'Gate rise', camera: 'gate', keys: [
  { t: 0, pos: [0, 3, 30], look: [0, 4, 0] }, { t: 4, pos: [0, 20, 20], look: [0, 2, -10] }, { t: 8, pos: [0, 40, 10], look: [0, 0, -20] }] }

const set = (): SetEntity => ({
  id: 'set_1', v: 7, name: 'Fair', engine: { plan_form: 1, kit: 1 }, site: { w: 200, d: 130 },
  phases: { build: { rank: 'a', name: 'Build', start: '2027-06-07', end: '2027-06-10' }, show: { rank: 'b', name: 'Show', start: '2027-06-12', end: '2027-06-14' } },
  items: {
    stage: { rank: 'a0', kind: 'stage', at: [0, -20], w: 20, d: 10, phase_in: 'build' },
    gate: { rank: 'a1', kind: 'gate', at: [0, 50], w: 10, d: 2, phase_in: 'show' },
  },
  cameras: {
    gate: { rank: 'c0', name: 'Gate', pos: [0, 1.7, 60], look: [0, 1.5, 0], phase: 'show' },
    aerial: { rank: 'c1', name: 'Build aerial', pos: [60, 40, 60], look: [0, 0, 0], phase: 'build' },
    wide: { rank: 'c2', name: 'Wide', pos: [0, 10, 70], look: [0, 0, 0] },
  },
  camera_paths: { gate_rise: RISE },
} as unknown as SetEntity)

/** A document store over one set, as the writes see it. */
function store(s: SetEntity) {
  let doc = { sets: { [s.id]: structuredClone(s) } } as Record<string, unknown>
  const steps: string[] = []
  return {
    get: () => doc,
    set: (d: Record<string, unknown>) => { doc = d },
    update: async (fn: (d: Record<string, unknown>) => void, words: string) => { const d = structuredClone(doc); fn(d); doc = d; steps.push(words) },
    steps,
    now: () => (doc.sets as Record<string, SetEntity>)[s.id]!,
  }
}
vi.mock('../../doc/store', () => ({ updateDoc: (st: { update(fn: unknown, w: string): Promise<void> }, fn: unknown, w: string) => st.update(fn, w) }))

describe('a shot\'s move', () => {
  it('is its camera\'s, in words, and where the camera is at a time (straight between keys)', () => {
    const s = set()
    expect(moveOf(s, 'gate')?.id).toBe('gate_rise')
    expect(moveOf(s, 'wide')).toBeNull()
    expect(moveWords(RISE)).toBe('8 s · 3 keys · rises 3 m to 40 m')
    expect(moveWords({ ...RISE, keys: [...RISE.keys].reverse().map((k, i) => ({ ...k, t: i * 4 })) })).toBe('8 s · 3 keys · falls 40 m to 3 m')
    expect(poseAt(RISE, 2)!.pos).toEqual([0, 11.5, 25])
    expect(poseAt(RISE, 99)!.pos).toEqual([0, 40, 10])
  })

  it('goes to the engine and the Producer with the set, and only when it has one', () => {
    expect(toPlan(set()).camera_paths).toEqual({ gate_rise: RISE })
    expect(toPlan({ ...set(), camera_paths: {} }).camera_paths).toBeUndefined()
    expect(movesOf({})).toBeUndefined()
    const doc: DocPlan = { name: 'Fair', version: 7, site: { w: 200, d: 130 }, items: set().items, camera_paths: { gate_rise: RISE } }
    expect(planIn(doc).camera_paths).toEqual({ gate_rise: RISE })
  })
})

describe('the Producer\'s move on the card', () => {
  const doc = (): DocPlan => ({ name: 'Fair', version: 7, site: { w: 200, d: 130 }, items: set().items, cameras: set().cameras, phases: set().phases, camera_paths: { gate_rise: RISE } })
  const add = { id: 'wide_rise', camera: 'wide', name: 'Wide rise', keys: RISE.keys }

  it('is one row, "Move for Wide", in words; a copy and a diff carry it', () => {
    const p = { base_version: 7, moves: { add: [add], why: { wide_rise: 'A slow rise.' } } }
    const rows = rowsOf(p, doc())
    expect(rows).toEqual([expect.objectContaining({ id: moveRow('wide_rise'), kind: 'added', name: 'Move for Wide', what: 'move', words: '8 s · 3 keys · rises 3 m to 40 m', why: 'A slow rise.', needs: [] })])
    expect(changeCount(p)).toBe(1)
    const next = applyPatch(doc(), p)
    expect(next.camera_paths!.wide_rise).toMatchObject({ camera: 'wide', keys: RISE.keys })
    expect(typeof next.camera_paths!.wide_rise!.rank).toBe('string')
    const d = planDiff(doc(), next, { wide_rise: 'A slow rise.' })
    expect(d.moves).toEqual({ add: [{ id: 'wide_rise', camera: 'wide', name: 'Wide rise', keys: RISE.keys }], why: { wide_rise: 'A slow rise.' } })
    expect(pick(p, new Set()).moves).toBeUndefined()
    expect(pick(p, new Set([moveRow('wide_rise')])).moves?.add).toHaveLength(1)
  })

  it('needs its shot when the shot is new; a shot taken out takes its move on its own row', () => {
    const p = { base_version: 7, cameras: { add: [{ id: 'drone', name: 'Drone', pos: [0, 40, 0], look: [0, 0, 1] }] }, moves: { add: [{ ...add, id: 'd1', camera: 'drone' }] } }
    expect(rowsOf(p, doc()).find((r) => r.id === moveRow('d1'))!.needs).toEqual([camRow('drone')])
    const gone = { base_version: 7, cameras: { remove: ['gate'] }, moves: { remove: ['gate_rise'] } }
    const rows = rowsOf(gone, doc())
    expect(rows.map((r) => r.id)).toEqual([camRow('gate')])
    expect(rows[0]!.words).toBe('taken out, with its move')
  })
})

describe('the document writes', () => {
  it('Apply writes the moves as one step, after the shots they are for', async () => {
    const st = store(set())
    const ok = await writeAccepted(st as never, 'set_1', { cameras: { add: [{ id: 'drone', pos: [0, 40, 0], look: [0, 0, 1] }] }, moves: { add: [{ id: 'd1', camera: 'drone', keys: RISE.keys }], remove: ['gate_rise'] } }, 'Apply')
    expect(ok).toBe(true)
    expect(Object.keys(st.now().camera_paths!)).toEqual(['d1'])
    expect(st.steps).toEqual(['Apply'])
  })

  it('Remove takes the move out; deleting a shot takes its moves; a phase gone leaves its shots showing All', async () => {
    let st = store(set())
    await removeMove(st as never, 'set_1', 'gate_rise', 'remove the move')
    expect(st.now().camera_paths).toBeUndefined()
    st = store(set())
    await deleteShot(st as never, 'set_1', 'gate')
    expect(st.now().camera_paths).toBeUndefined()
    expect(st.steps).toHaveLength(1)
    st = store(set())
    await setPhases(st as never, 'set_1', [{ id: 'show', name: 'Show' }], 'remove the phase "Build"')
    expect(st.now().cameras!.aerial!.phase).toBeUndefined()
    expect(st.now().cameras!.gate!.phase).toBe('show')
  })
})

describe('a shot\'s phase', () => {
  it('builds its still from only what stands in it; All is the whole set', () => {
    const s = set()
    expect(shotPhase(s, s.cameras!.aerial!)).toBe('build')
    expect(shotPhase(s, { phase: 'nope' })).toBeNull()
    const built = studioPlan(s, 'build') as { items: Record<string, unknown>; cameras: Record<string, unknown> }
    expect(Object.keys(built.items)).toEqual(['stage'])
    expect(Object.keys(built.cameras)).toEqual(['aerial', 'wide'])
    expect(Object.keys((studioPlan(s) as { items: object }).items)).toEqual(['stage', 'gate'])
  })

  it('the scrubber says the day and the phase standing then', () => {
    const list = [{ id: 'build', name: 'Build', start: '2027-06-07', end: '2027-06-10' }, { id: 'show', name: 'Show', start: '2027-06-12', end: '2027-06-14' }]
    expect(scrubWords(list, dayN('2027-06-09'))).toBe('Wed 9 Jun · Build')
    expect(scrubWords(list, dayN('2027-06-11'))).toBe('Fri 11 Jun · after Build')
    expect(scrubWords(list, dayN('2027-06-01'))).toBe('Tue 1 Jun · before the build')
  })
})

describe('asked in a phase', () => {
  it('the rounds\' checks are of that phase, the phase goes with each round, and the round says so', async () => {
    const compiled: string[][] = []
    const engine = { compile: async (p: { items: { id: string }[]; cameras: { id: string }[] }) => { compiled.push([...p.items.map((i) => i.id), ...p.cameras.map((c) => `@${c.id}`)]); return { issues: [] } }, accept: async () => ({ accepted: {}, refused: [] }) } as unknown as SetEngine
    const sent: SetPlanInput[] = []
    const deps: LoopDeps = loopDeps(engine, async (input) => { sent.push(input); return { words: 'Nothing to do.', by: 'rules' } }, 'build')
    const s = set()
    const doc: DocPlan = { name: s.name, version: 7, site: s.site, items: s.items, cameras: s.cameras, phases: s.phases, camera_paths: s.camera_paths }
    const r = await runRounds({ plan: doc, words: 'Tidy the build', phase: { id: 'build', name: 'Build' } }, deps)
    expect(compiled[0]).toEqual(['stage', '@aerial', '@wide'])
    expect(sent[0]!.phase).toBe('build')
    expect(sent[0]!.plan.camera_paths).toEqual({ gate_rise: RISE })
    expect(roundWords(r.rounds[0]!)).toBe('Round 1 · in Build · no change · no errors')
    // All: the whole set less the shots that show a phase
    compiled.length = 0
    await loopDeps(engine, deps.send).compile(doc)
    expect(compiled[0]).toEqual(['stage', 'gate', '@wide'])
  })
})

describe('the mock relay', () => {
  it('answers an ask for a camera move with a rise for the shot named', () => {
    const s = set()
    const input = { step: 'change', base_version: 7, words: 'A camera move for the Wide shot: a slow rise', plan: { site: s.site, items: s.items, cameras: s.cameras, camera_paths: s.camera_paths } } as unknown as SetPlanInput
    const r = mockSetPlan(input)
    const add = r.proposal!.moves!.add![0]!
    expect(add.camera).toBe('wide')
    expect(add.keys).toHaveLength(5)
    expect(add.keys.at(-1)!.pos[1]).toBe(40)
    expect(mockSetPlan({ ...input, words: 'Move the stage 5 m east' }).proposal?.moves).toBeUndefined()
  })
})
