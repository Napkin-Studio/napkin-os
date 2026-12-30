// Camera moves, a shot per phase and the date scrubber's rule (features/set-phases-more.clan): moveAt (straight between
// keys, as camera_path_collides sweeps them), the proposal's moves part through applyProposal (its refusals, keys kept
// above the ground, a removed camera's moves, a scale), a shot's phase (planAtPhase's camera rule, the phases list, the
// validator), and phaseOnDay.
import { expect, test } from 'vitest'
import { compile } from '../src/plan/compile'
import { moveAt, moveLength, movesOfCamera } from '../src/plan/moves'
import { applyMoveOps, readMove, scaleChanges } from '../src/plan/ops'
import { datedSpan, phaseOnDay, planAtPhase } from '../src/plan/phases'
import { applyProposal } from '../src/plan/proposal'
import { PROPOSAL } from '../src/plan/schema'
import { prepare } from '../src/plan/validate'
import type { Json } from '../src/types'
import doc from './fixtures/festival-v2.json'

const rise = (camera = 'gate'): Json => ({
  camera, name: 'Rise', keys: [
    { t: 0, pos: [0, 3, 30], look: [0, 4, 0] },
    { t: 4, pos: [0, 20, 20], look: [0, 2, -10] },
    { t: 8, pos: [0, 40, 10], look: [0, 0, -20] },
  ],
})
const small = (): Json => ({
  version: 3,
  site: { w: 100, d: 80 },
  items: {
    road: { kind: 'path', rank: 'a1', points: [[-40, 0], [40, 0]], width: 6, phase_in: 'build' },
    hall: { kind: 'tent', rank: 'a2', at: [0, 20], w: 20, d: 10, h: 5, phase_in: 'show' },
  },
  cameras: {
    gate: { rank: 'c1', name: 'Gate', pos: [0, 1.7, 35], look: [0, 1.5, 0] },
    build_aerial: { rank: 'c2', name: 'Build aerial', pos: [30, 40, 30], look: [0, 0, 0], phase: 'build' },
  },
})

test('moveAt goes straight between keys and holds at the ends', () => {
  const m = rise()
  expect(moveLength(m)).toBe(8)
  expect(moveAt(m, 0)!.pos).toEqual([0, 3, 30])
  expect(moveAt(m, 2)!.pos).toEqual([0, 11.5, 25])
  expect(moveAt(m, 6)!.look).toEqual([0, 1, -15])
  expect(moveAt(m, -5)!.pos).toEqual([0, 3, 30])
  expect(moveAt(m, 99)!.pos).toEqual([0, 40, 10])
  // a key without a look takes it from the keys either side; none at all: the camera's own (null)
  const gap = { keys: [{ t: 0, pos: [0, 1, 0], look: [0, 0, 0] }, { t: 1, pos: [1, 1, 0] }, { t: 2, pos: [2, 1, 0], look: [2, 0, 0] }] }
  expect(moveAt(gap, 1)!.look).toEqual([1, 0, 0])
  expect(moveAt({ keys: [{ t: 0, pos: [0, 1, 0] }, { t: 1, pos: [1, 1, 0] }] }, 0.5)!.look).toBeNull()
  expect(moveAt({ keys: [] }, 1)).toBeNull()
  expect(movesOfCamera({ m1: rise(), m2: rise('other') }, 'gate').map(([id]) => id)).toEqual(['m1'])
})

test('a proposal adds a move for a camera, every key at least 0.3 m up, as one change', () => {
  const low = rise(); low.keys[0].pos = [0, -2, 30]; low.keys[2].look = [0, -5, -20]
  const r = applyProposal(small(), { base_version: 3, moves: { add: [{ id: 'm1', ...low }], why: { m1: 'A slow rise from the gate.' } } })
  expect(r.issues).toEqual([])
  expect(r.applied).toBe(1)
  expect(r.plan.camera_paths.m1.keys[0].pos).toEqual([0, PROPOSAL.cameraMinY, 30])
  expect(r.plan.camera_paths.m1.keys[2].look).toEqual([0, 0, -20])
  expect(typeof r.plan.camera_paths.m1.rank).toBe('string')
  expect(r.changes.moves!.add[0]!.id).toBe('m1')
  expect(r.changes.moves!.why).toEqual({ m1: 'A slow rise from the gate.' })
  // a move for a camera the same proposal adds
  const both = applyProposal(small(), { base_version: 3, cameras: { add: [{ id: 'stage', pos: [0, 2, 10], look: [0, 1, 0] }] }, moves: { add: [{ id: 'm2', ...rise('stage') }] } })
  expect(both.issues).toEqual([])
  expect(both.plan.camera_paths.m2.camera).toBe('stage')
})

test('each refusal of a move says why, and the rest of the proposal applies', () => {
  const bad = (m: Json) => applyProposal(small(), { base_version: 3, set: { hall: { h: 6 } }, moves: { add: [{ id: 'm1', ...m }] } })
  const why = (m: Json) => { const r = bad(m); expect(r.plan.items.hall.h).toBe(6); expect(r.plan.camera_paths).toBeUndefined(); return r.issues.map((i) => i.msg).join(' ') }
  expect(why(rise('nobody'))).toMatch(/no camera "nobody"/)
  expect(why({ ...rise(), camera: undefined })).toMatch(/name the camera/)
  expect(why({ ...rise(), keys: [rise().keys[0]] })).toMatch(/at least two keys/)
  expect(why({ ...rise(), keys: [rise().keys[1], rise().keys[0]] })).toMatch(/times must go up/)
  expect(why({ ...rise(), keys: [{ t: 0, pos: [0, 2, 0] }, { t: 61, pos: [0, 2, 1] }] })).toMatch(/at most 60 s/)
  const many = Array.from({ length: PROPOSAL.moveKeys + 1 }, (_, i) => ({ t: i, pos: [i, 2, 0] }))
  expect(why({ ...rise(), keys: many })).toMatch(/at most 24/)
  // at most moveAdd moves an answer
  const seven = Array.from({ length: PROPOSAL.moveAdd + 1 }, (_, i) => ({ id: `m${i}`, ...rise() }))
  const r = applyProposal(small(), { base_version: 3, moves: { add: seven } })
  expect(Object.keys(r.plan.camera_paths)).toHaveLength(PROPOSAL.moveAdd)
  expect(r.issues.some((i) => i.check === 'too_many')).toBe(true)
  // a stored move can be changed and removed; its order can't
  const have = { ...small(), camera_paths: { m1: { rank: 'm0', ...rise() } } }
  const ch = applyProposal(have, { base_version: 3, moves: { set: { m1: { name: 'Gate rise', rank: 'zz' } } } })
  expect(ch.plan.camera_paths.m1.name).toBe('Gate rise')
  expect(ch.plan.camera_paths.m1.rank).toBe('m0')
  expect(ch.issues.some((i) => /order/.test(i.msg))).toBe(true)
  const rm = applyProposal(have, { base_version: 3, moves: { remove: ['m1', 'ghost'] } })
  expect(rm.plan.camera_paths).toEqual({})
  expect(rm.issues.map((i) => i.check)).toEqual(['unknown_ref'])
})

test('removing a camera removes its moves, and the changes say so; other moves are left alone', () => {
  const have = { ...small(), camera_paths: { m1: { rank: 'm0', ...rise() }, old: { rank: 'm1', name: 'Old', camera: 'Gate label', keys: rise().keys } } }
  const r = applyProposal(have, { base_version: 3, cameras: { remove: ['gate'] } })
  expect(Object.keys(r.plan.camera_paths)).toEqual(['old'])
  expect(r.changes.moves!.remove).toEqual(['m1'])
  expect(r.changes.moves!.why.m1).toMatch(/shot was taken out/)
  // a proposal that touches no camera leaves the stored moves as they are, even one naming no camera of the set
  const n = applyProposal(have, { base_version: 3, set: { hall: { h: 6 } } })
  expect(n.plan.camera_paths).toEqual(have.camera_paths)
  expect(n.changes.moves).toBeUndefined()
})

test('a scale moves and scales every move\'s keys with the cameras', () => {
  const have = { ...small(), camera_paths: { m1: { rank: 'm0', ...rise() } } }
  const sc = scaleChanges(have, { by: 2, about: [0, 0] })
  expect(sc.moves.m1!.keys[2].pos).toEqual([0, 80, 20])
  const r = applyProposal(have, { base_version: 3, scale: { by: 2, about: [0, 0] } })
  expect(r.plan.camera_paths.m1.keys[0].pos).toEqual([0, 6, 60])
  expect(r.changes.moves!.set.m1).toBeDefined()
  expect(r.plan.cameras.gate.pos).toEqual([0, 3.4, 70])
})

test('readMove and applyMoveOps keep to the limits they are given', () => {
  expect('move' in readMove(rise(), new Set(['gate']))).toBe(true)
  expect(readMove({ ...rise(), keys: [{ t: 0, pos: [0, 2, 0] }, { t: 100, pos: [0, 2, 1] }] }, new Set(['gate']), { maxKeys: 500, maxSeconds: 600 })).toHaveProperty('move')
  const r = applyMoveOps({}, new Set(['gate']), { add: 'nope' })
  expect(r.issues[0]!.msg).toMatch(/can't be read/)
})

test('a move through a structure is a camera_path_collides check once the plan carries it', () => {
  const p = { ...small(), camera_paths: { m1: { rank: 'm0', camera: 'gate', keys: [{ t: 0, pos: [0, 2, 35] }, { t: 5, pos: [0, 2, 5] }] } } }
  const c = compile(prepare(structuredClone(p)).plan)!
  expect(c.issues.some((i: Json) => i.check === 'camera_path_collides' && i.id === 'm1')).toBe(true)
})

test('a shot shows its phase: planAtPhase keeps that phase\'s shots and those of none, with their moves', () => {
  const p = { ...small(), camera_paths: { m1: { rank: 'm0', ...rise('build_aerial') }, m2: { rank: 'm1', ...rise('gate') } } }
  const b = planAtPhase(p, 'build')
  expect(Object.keys(b.cameras)).toEqual(['gate', 'build_aerial'])
  expect(Object.keys(b.items)).toEqual(['road'])
  const s = planAtPhase(p, 'show')
  expect(Object.keys(s.cameras)).toEqual(['gate'])
  expect(Object.keys(s.camera_paths)).toEqual(['m2'])
  // All: every item, but the shots that show a phase are checked in it, not here
  const all = planAtPhase(p, null)
  expect(Object.keys(all.items)).toEqual(['road', 'hall'])
  expect(Object.keys(all.cameras)).toEqual(['gate'])
  expect(Object.keys(all.camera_paths)).toEqual(['m2'])
  // a set with no shot phases is the same object in All, as before; the build list's form reads the same
  const plain = { ...small(), cameras: { gate: small().cameras.gate } }
  expect(planAtPhase(plain, null)).toBe(plain)
  expect(planAtPhase(doc, null)).toBe(doc)
  const list = { ...p, cameras: [{ name: 'gate', pos: [0, 2, 1], look: [0, 1, 0] }, { name: 'build_aerial', phase: 'build', pos: [0, 9, 1], look: [0, 0, 0] }] }
  expect(planAtPhase(list, 'show').cameras.map((c: Json) => c.name)).toEqual(['gate'])
  // a phase the set does not have reads as none: kept everywhere
  const odd = { ...small(), cameras: { x: { rank: 'c', pos: [0, 2, 1], look: [0, 0, 0], phase: 'nope' } } }
  expect(Object.keys(planAtPhase(odd, 'show').cameras)).toEqual(['x'])
})

test('a shot\'s phase must be one of the set\'s, and a phase a shot shows can\'t be dropped from the list', () => {
  const r = applyProposal(small(), { base_version: 3, cameras: { set: { gate: { phase: 'nope' } } } })
  expect(r.issues[0]!.msg).toMatch(/no phase "nope"/)
  const ok = applyProposal(small(), { base_version: 3, cameras: { set: { gate: { phase: 'show' } } } })
  expect(ok.plan.cameras.gate.phase).toBe('show')
  const drop = applyProposal(small(), { base_version: 3, set: { road: { phase_in: null } }, phases: [{ id: 'show', name: 'Show' }, { id: 'dismantle', name: 'Dismantle' }] })
  expect(drop.issues.some((i) => /the shot "build_aerial" shows/.test(i.msg))).toBe(true)
  // the validator warns of a phase the set does not have, and reads the shot as All
  const w = prepare({ ...small(), cameras: { x: { rank: 'c', pos: [0, 2, 1], look: [0, 0, 0], phase: 'nope' } } })
  expect(w.issues.some((i) => i.check === 'unknown_phase' && /Camera "x"/.test(i.msg))).toBe(true)
})

test('phaseOnDay: the phase standing that day, the one before in a gap, the later where two overlap', () => {
  const ph = [
    { id: 'build', name: 'Build', start: '2027-06-07', end: '2027-06-10' },
    { id: 'show', name: 'Show', start: '2027-06-12', end: '2027-06-14' },
    { id: 'dismantle', name: 'Dismantle', start: '2027-06-14', end: '2027-06-16' },
    { id: 'later', name: 'Later' },
  ]
  expect(phaseOnDay(ph, '2027-06-09')).toEqual({ id: 'build', after: false })
  expect(phaseOnDay(ph, '2027-06-11')).toEqual({ id: 'build', after: true })
  expect(phaseOnDay(ph, '2027-06-14')).toEqual({ id: 'dismantle', after: false })
  expect(phaseOnDay(ph, '2027-06-20')).toEqual({ id: 'dismantle', after: true })
  expect(phaseOnDay(ph, '2027-06-01')).toBeNull()
  expect(datedSpan(ph)).toEqual({ from: '2027-06-07', to: '2027-06-16' })
  expect(datedSpan([ph[0]!, ph[3]!])).toBeNull()
})
