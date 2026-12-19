import { describe, expect, it } from 'vitest'
import type { SetIssue } from '../engine'
import type { SetItem } from '../model'
import { applyPatch, changeCount, checkDelta, deltaWords, missingNeed, moveWords, pick, planDiff, rowsOf, tick, type DocPlan } from './diff'

const plan = (items: Record<string, Partial<SetItem>>, version = 4): DocPlan => ({
  name: 'Fest', version, site: { w: 300, d: 220 },
  items: Object.fromEntries(Object.entries(items).map(([id, it], i) => [id, { rank: `a${i}`, kind: 'stage', ...it } as SetItem])),
})

const base = plan({
  main: { kind: 'stage', at: [0, -80], pinned: true },
  bar: { kind: 'tent', at: [55, 82] },
  food: { kind: 'stall_grid', pitch: 6, aisle: 7 },
  tables: { kind: 'table_rule' },
  main_path: { kind: 'path', points: [[0, 0], [10, 0]], width: 8 },
})

const proposal = {
  base_version: 4,
  set: { food: { pitch: 8, aisle: 4 }, bar: { at: [60, 82] as [number, number] } },
  add: [
    { id: 'food_link', kind: 'path', points: [[6, 40], [60, 10]] as [number, number][], width: 6 },
    { id: 'food_east', kind: 'stall_row', along: 'food_link', n: 12 },
  ],
  remove: ['tables'],
  why: { food: 'Wider lanes.', food_link: 'A short path.' },
}

describe('a patch on a copy, and the difference of two plans', () => {
  it('applies sets, adds after the last item and removes, moving the version on by one; the input is untouched', () => {
    const next = applyPatch(base, proposal)
    expect(next.version).toBe(5)
    expect(next.items.food).toMatchObject({ pitch: 8, aisle: 4 })
    expect(next.items.bar!.at).toEqual([60, 82])
    expect(next.items.tables).toBeUndefined()
    expect(Object.keys(next.items)).toEqual(expect.arrayContaining(['food_link', 'food_east']))
    expect(next.items.food_link!.rank > next.items.main_path!.rank).toBe(true)
    expect(next.items.food_east!.rank > next.items.food_link!.rank).toBe(true)
    expect(base.items.food!.pitch).toBe(6)
  })
  it('never writes a pin, a rank or a kind, even when a patch names them', () => {
    const next = applyPatch(base, { set: { bar: { pinned: true, rank: 'zz', kind: 'stage', w: 4 } }, add: [{ id: 'x', kind: 'tent', pinned: true }] })
    expect(next.items.bar).toMatchObject({ kind: 'tent', rank: 'a1', w: 4 })
    expect(next.items.bar!.pinned).toBeUndefined()
    expect(next.items.x!.pinned).toBeUndefined()
  })
  it('the difference of the rounds is one proposal against the first version, with the reasons of what is in it', () => {
    const after = applyPatch(applyPatch(base, proposal), { set: { food: { pitch: 9 } } })
    const d = planDiff(base, after, { ...proposal.why, gone: 'not in it' })
    expect(d.base_version).toBe(4)
    expect(d.set).toEqual({ food: { pitch: 9, aisle: 4 }, bar: { at: [60, 82] } })
    expect(d.add!.map((a) => a.id)).toEqual(['food_link', 'food_east'])
    expect(d.add![0]).not.toHaveProperty('rank')
    expect(d.remove).toEqual(['tables'])
    expect(d.why).toEqual({ food: 'Wider lanes.', food_link: 'A short path.' })
    expect(changeCount(d)).toBe(5)
  })
  it('picks the ticked changes', () => {
    const p = pick(proposal, new Set(['food', 'tables']))
    expect(p).toEqual({ base_version: 4, set: { food: { pitch: 8, aisle: 4 } }, remove: ['tables'], why: { food: 'Wider lanes.' } })
  })
})

describe('the card rows (ui-spec §6.2)', () => {
  const rows = rowsOf(proposal, base)
  it('groups Added, Changed, Removed with a diff in units', () => {
    expect(rows.map((r) => [r.kind, r.id])).toEqual([['added', 'food_link'], ['added', 'food_east'], ['changed', 'food'], ['changed', 'bar'], ['removed', 'tables']])
    expect(rows[0]!.words).toBe('62 m · 6 m wide')
    expect(rows[2]!.words).toBe('pitch 6 → 8 m · aisle 7 → 4 m')
    expect(rows[3]!.words).toBe('at 55, 82 → 60, 82 (5 m east)')
    expect(rows[0]!.why).toBe('A short path.')
  })
  it('a change that refers to an added item needs it; unticking it unticks and greys what needs it', () => {
    expect(rows[1]!.needs).toEqual(['food_link'])
    const all = new Set(rows.map((r) => r.id))
    const off = tick(rows, all, 'food_link', false)
    expect(off.has('food_east')).toBe(false)
    expect(missingNeed(rows[1]!, off)).toBe('food_link')
    const back = tick(rows, new Set(['food']), 'food_east', true)
    expect([...back].sort()).toEqual(['food', 'food_east', 'food_link'])
  })
  it('says a move in compass words (north is −z)', () => {
    expect(moveWords([0, 0], [0, -3])).toBe('3 m north')
    expect(moveWords([0, 0], [-3, 3])).toBe('4.2 m south-west')
  })
})

describe('the checks if applied', () => {
  const i = (check: string, id: string, level: SetIssue['level'] = 'error'): SetIssue => ({ check, id, level, msg: `${check} ${id}` })
  it('compares by check and item: what goes is fixed, what comes is added; info is not counted', () => {
    const before = [i('fire_lane', 'a'), i('fire_lane', 'b'), i('overlap', 'x', 'warn'), i('budget_calls', 'set', 'info')]
    const after = [i('fire_lane', 'b'), i('camera_occluded', 'cam1', 'warn')]
    const d = checkDelta(before, after)
    expect(d.fixed.map((x) => x.id)).toEqual(['a', 'x'])
    expect(d.added.map((x) => x.id)).toEqual(['cam1'])
    expect(deltaWords(d)).toBe('fixes 1 lane, 1 overlap  ·  adds 1 camera occluded check warning')
    expect(deltaWords({ fixed: [], added: [] })).toBe('changes no checks')
  })
})
