import { describe, expect, it, vi } from 'vitest'
import type { SetPlanInput, SetPlanResult } from '../../contracts/types'
import type { SetIssue } from '../engine'
import type { Proposal, SetItem } from '../model'
import type { DocPlan } from './diff'
import { fixWords, issuesToSend, MAX_ISSUES, MAX_ROUNDS, runRounds, stepsFor, type LoopDeps } from './loop'

const empty: DocPlan = { name: 'Fest', version: 7, site: { w: 300, d: 220 }, items: {} }
const err = (id: string): SetIssue => ({ check: 'overlap', id, level: 'error', msg: `"${id}" overlaps` })

/** A fake agent and engine: `answers` per call; the engine refuses changes to pinned items and reports `errorsAfter`
 *  errors after each compile (one list per compile). */
function fake(answers: ((i: SetPlanInput) => SetPlanResult)[], errorsAfter: SetIssue[][] = []) {
  const sent: SetPlanInput[] = []
  let compiles = 0
  const deps: LoopDeps = {
    send: vi.fn(async (input: SetPlanInput) => {
      sent.push(structuredClone(input))
      const a = answers[sent.length - 1]
      if (!a) throw new Error('no more answers')
      return a(input)
    }),
    accept: vi.fn(async (plan: DocPlan, patch: Proposal) => {
      const set = Object.fromEntries(Object.entries(patch.set ?? {}).filter(([id]) => !plan.items[id]?.pinned))
      const refused = Object.keys(patch.set ?? {}).filter((id) => plan.items[id]?.pinned).map((id) => ({ id, why: `"${id}" is pinned: the change to at was refused` }))
      return { accepted: { ...(Object.keys(set).length ? { set } : {}), ...(patch.add ? { add: patch.add } : {}), ...(patch.remove ? { remove: patch.remove } : {}), ...(patch.why ? { why: patch.why } : {}) }, refused }
    }),
    compile: vi.fn(async () => errorsAfter[compiles++] ?? []),
  }
  return { deps, sent }
}
const adds = (...ids: string[]) => (i: SetPlanInput): SetPlanResult => ({
  proposal: { base_version: i.base_version, add: ids.map((id) => ({ id, kind: 'stage', at: [0, 0] as [number, number] })), why: Object.fromEntries(ids.map((id) => [id, `why ${id}`])) },
  words: `added ${ids.join(', ')}`, by: 'rules',
})

describe('the steps and what a round sends', () => {
  it('an empty set is laid out in three steps; any other is changed', () => {
    expect(stepsFor(empty)).toEqual(['site', 'units', 'people'])
    expect(stepsFor({ items: { a: { rank: 'a0', kind: 'stage' } as SetItem } })).toEqual(['change'])
  })
  it('sends the asked-about checks first, then errors, then warnings, never info, at most 40', () => {
    const many = Array.from({ length: 50 }, (_, i): SetIssue => ({ check: 'fire_lane', id: `w${i}`, level: i % 2 ? 'warn' : 'error', msg: 'x', fix_words: 'Widen' }))
    const out = issuesToSend([...many, { check: 'budget_calls', id: 's', level: 'info', msg: 'i' }], [many[49]!])
    expect(out).toHaveLength(MAX_ISSUES)
    expect(out[0]!.id).toBe('w49')
    expect(out[1]!.level).toBe('error')
    expect(out.some((i) => i.level === 'info')).toBe(false)
    expect(out[0]).not.toHaveProperty('fix_words')
  })
  it('a fix round keeps the person\'s words and says what is left', () => {
    expect(fixWords('Widen the aisles', 2, 3)).toBe('Widen the aisles\n\nRound 2: fix the 3 errors the checks found, without moving anything pinned.')
  })
})

describe('the rounds (integration-plan §8 row 6)', () => {
  it('lays out a new site step by step, each round on the version the last one left, as one proposal against the first', async () => {
    const { deps, sent } = fake([adds('main_path'), adds('main', 'bar'), adds('crowd')])
    const seen: number[] = []
    const r = await runRounds({ plan: empty, words: 'A festival for 7,000' }, deps, { onRound: (l) => seen.push(l.length) })
    expect(sent.map((s) => [s.step, s.base_version])).toEqual([['site', 7], ['units', 8], ['people', 9]])
    expect(sent[0]!.words).toBe('A festival for 7,000')
    expect(Object.keys(sent[1]!.plan.items)).toEqual(['main_path'])
    expect(r.stop).toBe('clean')
    expect(r.proposal.base_version).toBe(7)
    expect(r.proposal.add!.map((a) => a.id)).toEqual(['main_path', 'main', 'bar', 'crowd'])
    expect(r.proposal.why).toMatchObject({ main: 'why main', crowd: 'why crowd' })
    expect(seen).toEqual([1, 2, 3])
  })

  it('stops after 3 rounds: a fourth is never sent', async () => {
    const plan: DocPlan = { ...empty, items: { a: { rank: 'a0', kind: 'stage', at: [0, 0] } as SetItem } }
    const { deps, sent } = fake([adds('b'), adds('c'), adds('d'), adds('e')], [[err('b')], [err('c')], [err('d')], [err('e')]])
    const r = await runRounds({ plan, words: 'Fix it', checks: [err('a')] }, deps)
    expect(r.error).toBeUndefined()
    expect(sent).toHaveLength(MAX_ROUNDS)
    expect(sent.map((s) => s.step)).toEqual(['change', 'change', 'change'])
    expect(sent[1]!.words).toContain('Round 2: fix the 1 error')
    expect(sent[1]!.issues!.map((i) => i.id)).toEqual(['b'])
    expect(r.stop).toBe('rounds')
    expect(r.rounds).toHaveLength(3)
    expect(r.issues.map((i) => i.id)).toEqual(['d'])
  })

  it('stops at a set with no errors', async () => {
    const plan: DocPlan = { ...empty, items: { a: { rank: 'a0', kind: 'stage', at: [0, 0] } as SetItem } }
    const { deps, sent } = fake([adds('b'), adds('c')], [[err('b')], []])
    const r = await runRounds({ plan, words: 'Add a stage', checks: [] }, deps)
    expect(sent).toHaveLength(2)
    expect(r.stop).toBe('clean')
    expect(r.rounds.map((x) => [x.round, x.errorsBefore, x.errors])).toEqual([[1, 0, 1], [2, 1, 0]])
  })

  it('stops when a round proposes nothing', async () => {
    const plan: DocPlan = { ...empty, items: { a: { rank: 'a0', kind: 'stage' } as SetItem } }
    const { deps, sent } = fake([(i) => ({ proposal: { base_version: i.base_version }, words: 'Nothing to change.', by: 'claude' })])
    const r = await runRounds({ plan, words: 'x', checks: [err('a')] }, deps)
    expect(sent).toHaveLength(1)
    expect(r.stop).toBe('nothing')
    expect(r.words).toBe('Nothing to change.')
  })

  it('keeps the engine\'s refusals verbatim and never moves a pinned item', async () => {
    const plan: DocPlan = { ...empty, items: { main: { rank: 'a0', kind: 'stage', at: [0, 0], pinned: true } as SetItem, bar: { rank: 'a1', kind: 'tent', at: [5, 5] } as SetItem } }
    const { deps } = fake([(i) => ({ proposal: { base_version: i.base_version, set: { main: { at: [9, 9] }, bar: { at: [6, 6] } } }, words: 'moved', by: 'claude' })])
    const r = await runRounds({ plan, words: 'Move things', checks: [] }, deps)
    expect(r.refused).toEqual([{ id: 'main', why: '"main" is pinned: the change to at was refused' }])
    expect(r.proposal.set).toEqual({ bar: { at: [6, 6] } })
    expect(r.plan.items.main!.at).toEqual([0, 0])
  })

  it('refuses a proposal made against another version whole', async () => {
    const plan: DocPlan = { ...empty, items: { a: { rank: 'a0', kind: 'stage' } as SetItem } }
    const { deps } = fake([() => ({ proposal: { base_version: 3, set: { a: { w: 9 } } }, words: 'w', by: 'claude' })])
    const r = await runRounds({ plan, words: 'x', checks: [] }, deps)
    expect(r.proposal.set).toBeUndefined()
    expect(r.refused[0]!.why).toMatch(/made against version 3; the set is version 7/)
  })

  it('Stop ends the run between calls with what the rounds before kept', async () => {
    const ctl = new AbortController()
    const { deps, sent } = fake([(i) => { const a = adds('main_path')(i); ctl.abort(); return a }, adds('main')])
    const r = await runRounds({ plan: empty, words: 'A festival' }, deps, { signal: ctl.signal })
    expect(sent).toHaveLength(1)
    expect(r.stop).toBe('stopped')
  })

  it('a failed call ends the run and says why', async () => {
    const plan: DocPlan = { ...empty, items: { a: { rank: 'a0', kind: 'stage' } as SetItem } }
    const deps: LoopDeps = { ...fake([]).deps, send: async () => { throw new Error('The relay said no: flag off') } }
    const r = await runRounds({ plan, words: 'x', checks: [] }, deps)
    expect(r.stop).toBe('failed')
    expect(r.error).toBe('The relay said no: flag off')
  })
})
