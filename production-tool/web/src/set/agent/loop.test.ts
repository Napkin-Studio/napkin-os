import { describe, expect, it, vi } from 'vitest'
import type { SetPlanInput, SetPlanResult } from '../../contracts/types'
import type { SetIssue } from '../engine'
import type { Proposal, SetItem } from '../model'
import type { DocPlan } from './diff'
import { checkedWords, fixWords, issuesToSend, leftOutWords, MAX_ISSUES, MAX_ROUNDS, MAX_WORDS, mustFix, placementFailed, repairWords, roundWords, runRounds, stepsFor, type LoopDeps } from './loop'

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

describe('placement failures and the words (UAT 2026-12-21 R28, R29)', () => {
  const noArea = (id: string, n = 20): SetIssue => ({ check: 'crowd_density', id, level: 'warn', msg: `"${id}" has no area to stand in (0 m²): left out ${n} people`, placed: 0, wanted: n, left_out: n } as SetIssue)
  const tables = (id: string, placed: number, wanted: number): SetIssue => ({ check: 'rule_unsatisfiable', id, level: 'warn', msg: `"${id}": placed ${placed} of ${wanted} tables`, placed, wanted } as SetIssue)
  const sticks: SetIssue = { check: 'overlap', id: 'evening_stage', level: 'warn', msg: '"evening_stage" is meant to be inside "evening_tent" but sticks out', ids: ['evening_stage', 'evening_tent'] }
  const warn = (id: string): SetIssue => ({ check: 'blocked_path', id, level: 'warn', msg: `"${id}" takes 1.5 m of a path` })

  it('a crowd, table or queue that placed under half, or an item sticking out of its host, is must-fix; a crowded one is not', () => {
    expect([noArea('d'), tables('t', 0, 3), tables('t', 2, 3), sticks, warn('h'), err('x')].map(placementFailed)).toEqual([true, true, false, true, false, false])
    expect(mustFix([noArea('d'), tables('t', 1, 3), warn('h'), err('x')])).toBe(3)
    expect(placementFailed({ check: 'rule_unsatisfiable', id: 'trees', level: 'info', msg: '9 of 10 trees placed', placed: 9, want: 10 } as SetIssue)).toBe(false)
  })

  it('a step whose crowds have no ground gets another round, told to put them on free ground, within the round cap', async () => {
    const { deps, sent } = fake([adds('diners'), adds('diners_moved'), adds('again')], [[noArea('diners'), warn('hall')], [warn('hall')]])
    const r = await runRounds({ plan: empty, words: 'Lay it out', steps: ['people'], checks: [] }, deps)
    expect(sent.map((s) => s.step)).toEqual(['people', 'change'])
    expect(sent[1]!.words).toContain('fix the 1 crowd, table or item that could not be placed (must_fix)')
    expect(sent[1]!.words).toContain('beside structures, not over them')
    expect(sent[1]!.issues!.map((i) => i.id)).toEqual(['diners', 'hall'])
    expect(r.stop).toBe('clean')
    expect(r.rounds.map(roundWords)).toEqual(['Round 1 · people and dressing · 1 change · no errors · 1 not placed', 'Round 2 · people and dressing · 1 change · fixed 1 · no errors'])
  })

  it('stops after 3 rounds while a placement keeps failing, and says so', async () => {
    const { deps, sent } = fake([adds('a'), adds('b'), adds('c'), adds('d')], [[tables('t', 0, 3)], [tables('t', 0, 3)], [tables('t', 0, 3)]])
    const r = await runRounds({ plan: empty, words: 'x', steps: ['people'], checks: [] }, deps)
    expect(sent).toHaveLength(MAX_ROUNDS)
    expect(r.stop).toBe('rounds')
  })

  it('placement failures are sent right after the errors', () => {
    expect(issuesToSend([warn('h'), noArea('d'), err('x')]).map((i) => i.id)).toEqual(['x', 'd', 'h'])
  })

  it('words that claim checks are cleared while the proposal adds checks say the engine\'s count instead', () => {
    const before = [sticks, warn('main_hall')]
    const after = [noArea('terrace_diners'), noArea('evening_crowd', 30), tables('terrace_tables', 0, 3)]
    const words = 'This adds the people and the dressing. It also clears both warnings: the evening stage moves 0.2 m south and the arrival walk ends 1.8 m earlier. Tell me your expected guests per session.'
    const out = checkedWords(words, before, after)
    expect(out).not.toMatch(/clears both warnings/)
    expect(out).toMatch(/^This adds the people and the dressing\. Tell me your expected guests per session\. Checked by the engine: applied whole, it fixes 1 overlap, 1 blocked path; adds 2 crowded area warnings, 1 rule unsatisfiable warning\.$/)
    // words that claim nothing, or a proposal that adds no check, stay as written
    expect(checkedWords('Moves the stage south.', before, after)).toBe('Moves the stage south.')
    expect(checkedWords(words, before, [])).toBe(words)
  })

  it('the run\'s words are checked against the checks it started from', async () => {
    const { deps } = fake([(i) => ({ ...adds('crowd')(i), words: 'Adds a crowd. No warnings remain.' })], [[noArea('crowd')]])
    const r = await runRounds({ plan: empty, words: 'x', steps: ['people'], checks: [] }, deps, { maxRounds: 1 })
    expect(r.words).toBe('Adds a crowd. Checked by the engine: applied whole, it adds 1 crowded area warning.')
  })
})

describe('changes the relay left out (UAT 2026-12-21: eight sign moves left out, the words said they moved)', () => {
  const signs: DocPlan = { name: 'Show', version: 4, site: { w: 120, d: 80 }, items: Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`exit${i + 1}_sign`, { rank: `a${i}`, kind: 'sign', at: [i * 10, -30] } as SetItem])) }
  const leftOut = Array.from({ length: 8 }, (_, i) => `"exit${i + 1}_sign": at (not a field a sign takes)`)
  const nothingKept = (i: SetPlanInput): SetPlanResult => ({ proposal: { base_version: i.base_version, set: {}, add: [], remove: [] }, words: 'Nothing changed: every change in this answer was left out, so none of it was made.', by: 'claude', dropped: leftOut })
  const replaced = (i: SetPlanInput): SetPlanResult => ({
    proposal: { base_version: i.base_version, add: [{ id: 'exit1_sign_b', kind: 'sign', at: [8, -24] as [number, number] }], remove: ['exit1_sign'] },
    words: 'Replaces the first exit sign at its opening.', by: 'claude',
  })

  it('a round whose every change was left out is followed by one that names each and why, asking for a form the set takes', async () => {
    const { deps, sent } = fake([nothingKept, replaced])
    const r = await runRounds({ plan: signs, words: 'Move the 8 exit signs to the exit openings', checks: [] }, deps)
    expect(sent).toHaveLength(2)
    expect(sent[1]!.step).toBe('change')
    expect(sent[1]!.words).toMatch(/^Move the 8 exit signs to the exit openings\n\nRound 2: These changes of your last answer were left out/)
    expect(sent[1]!.words).toContain('- "exit8_sign": at (not a field a sign takes)')
    expect(sent[1]!.words).toContain('add a new one where it should be and remove the old one')
    expect(r.rounds.map(roundWords)).toEqual(['Round 1 · no change · no errors · 8 left out', 'Round 2 · 2 changes · no errors'])
    expect(r.proposal.remove).toEqual(['exit1_sign'])
    expect(r.words).toBe('Replaces the first exit sign at its opening.')
    expect(r.stop).toBe('clean')
  })

  it('a round that keeps some changes and loses others gets a repair round too, within the round cap', async () => {
    const someKept = (i: SetPlanInput): SetPlanResult => ({ ...adds('bar')(i), dropped: ['"site": the site is not an item'] })
    const { deps, sent } = fake([someKept, someKept, someKept, someKept])
    const r = await runRounds({ plan: signs, words: 'x', checks: [] }, deps)
    expect(sent).toHaveLength(MAX_ROUNDS)
    expect(sent[2]!.words).toContain('- "site": the site is not an item')
    expect(r.rounds.every((x) => x.leftOut === 1)).toBe(true)
  })

  it('when every change keeps being left out, the last words are the relay\'s, never a claim it was made', async () => {
    const { deps, sent } = fake([nothingKept, nothingKept, nothingKept, nothingKept])
    const r = await runRounds({ plan: signs, words: 'Move the signs', checks: [] }, deps)
    expect(sent).toHaveLength(MAX_ROUNDS)
    expect(changeTotal(r.proposal)).toBe(0)
    expect(r.words).toMatch(/^Nothing changed/)
    expect(r.stop).not.toBe('failed')
  })

  it('nothing left out: a round with no change still ends the step', async () => {
    const { deps, sent } = fake([(i) => ({ proposal: { base_version: i.base_version }, words: 'Nothing to change.', by: 'claude' })])
    await runRounds({ plan: signs, words: 'x', checks: [] }, deps)
    expect(sent).toHaveLength(1)
  })

  it('the repair words fit the relay\'s limit, cutting the ask first and naming at most a dozen', () => {
    const many = Array.from({ length: 40 }, (_, i) => `"sign_${i}": at (not a field a sign takes)`)
    const w = repairWords('m'.repeat(5000), 2, 1, 0, many)
    expect(w.length).toBeLessThanOrEqual(MAX_WORDS)
    expect(w).toContain('Round 2: fix the 1 error the checks found')
    expect(w).toContain('These changes of your last answer were left out')
    expect(leftOutWords(many)).toMatch(/- and \d+ more/)
    expect(repairWords('Widen the aisles', 2, 3, 0, [])).toBe(fixWords('Widen the aisles', 2, 3))
  })
})

const changeTotal = (p: Proposal) => Object.keys(p.set ?? {}).length + (p.add?.length ?? 0) + (p.remove?.length ?? 0)
