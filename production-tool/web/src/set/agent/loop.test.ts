import { describe, expect, it, vi } from 'vitest'
import type { SetPlanInput, SetPlanResult } from '../../contracts/types'
import type { SetIssue } from '../engine'
import type { Proposal, SetItem } from '../model'
import type { DocPlan } from './diff'
import { checkedWords, fixWords, isFixAsk, madeWorse, MAX_TIMEOUTS, ownWords, worseWords, issuesToSend, leftOutWords, MAX_ISSUES, MAX_ROUNDS, MAX_WORDS, mustFix, placementFailed, repairWords, roundWords, runRounds, stepsFor, type LoopDeps } from './loop'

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

describe('a note of several points (UAT 2026-12-21 R33: it ran out of time and nothing was kept)', () => {
  const plan: DocPlan = { ...empty, items: { a: { rank: 'a0', kind: 'stage', at: [0, 0] } as SetItem } }
  const FIVE = ['Consent point at the arrival', 'Booking desk by the door', 'Terrace 9 m wide', 'A shorter queue', 'Warmer wood on the bar'].map((x) => `- ${x}`).join('\n')
  const ranOut = () => { throw Object.assign(new Error('The Set agent ran out of time on this step.'), { code: 'timeout' }) }

  it('goes in parts, each on the set the part before left, as one proposal with every part\'s words', async () => {
    const { deps, sent } = fake([adds('consent', 'desk'), adds('terrace', 'queue'), adds('wood')])
    const r = await runRounds({ plan, words: FIVE, scope: ['a'], checks: [] }, deps)
    expect(sent.map((s) => [s.step, s.base_version, Object.keys(s.plan.items).length])).toEqual([['change', 7, 1], ['change', 8, 3], ['change', 9, 5]])
    expect(sent[1]!.words).toMatch(/^Do only this part of a longer note now:\n- Terrace 9 m wide\n- A shorter queue\n/)
    expect(sent.every((s) => s.words!.endsWith('About: "a".') && s.words!.length <= MAX_WORDS)).toBe(true)
    expect(r.proposal.base_version).toBe(7)
    expect(r.proposal.add!.map((a) => a.id)).toEqual(['consent', 'desk', 'terrace', 'queue', 'wood'])
    expect(r.words).toBe('added consent, desk added terrace, queue added wood')
    expect(r.rounds.map(roundWords)[0]).toBe('Round 1 · “Consent point at the arrival” +1 · 2 changes · no errors')
    expect([r.stop, r.undone]).toEqual(['clean', undefined])
  })

  it('a part that runs out of time is halved; what cannot be done is named and the rest is kept', async () => {
    const { deps, sent } = fake([adds('consent', 'desk'), ranOut, adds('terrace'), ranOut, adds('wood')])
    const r = await runRounds({ plan, words: FIVE, checks: [] }, deps)
    expect(sent).toHaveLength(5)
    expect(r.proposal.add!.map((a) => a.id)).toEqual(['consent', 'desk', 'terrace', 'wood'])
    expect(r.undone).toEqual(['A shorter queue'])
    expect(r.error).toBeUndefined()
  })

  it('a note in running sentences goes whole first, and in halves once it runs out of time', async () => {
    const { deps, sent } = fake([ranOut, adds('b'), adds('c')])
    const r = await runRounds({ plan, words: 'Move the desk. Widen the terrace. Warm up the bar.', checks: [] }, deps)
    expect(sent[0]!.words).toBe('Move the desk. Widen the terrace. Warm up the bar.')
    expect(sent[1]!.words).toContain('- Move the desk.\n- Widen the terrace.\n')
    expect(changeTotal(r.proposal)).toBe(2)
    expect(r.error).toBeUndefined()
  })

  it('gives up after a few calls that ran out of time, keeps what was done, and fails plainly when nothing was', async () => {
    const some = fake([adds('consent'), ranOut, ranOut, ranOut, adds('never')])
    const r = await runRounds({ plan, words: FIVE, checks: [] }, some.deps)
    expect(some.sent).toHaveLength(1 + MAX_TIMEOUTS)
    expect(r.undone).toEqual(['Terrace 9 m wide', 'A shorter queue', 'Warmer wood on the bar'])
    expect(changeTotal(r.proposal)).toBe(1)
    const none = fake([ranOut, ranOut, ranOut, adds('never')])
    const f = await runRounds({ plan, words: FIVE, checks: [] }, none.deps)
    expect(none.sent).toHaveLength(MAX_TIMEOUTS)
    expect([f.stop, f.error, f.undone]).toEqual(['failed', 'The Set agent ran out of time on this step.', undefined])
  })

  it('one point that runs out of time is not asked again, and another failure ends the run with what was kept', async () => {
    const one = fake([ranOut, adds('never')])
    expect((await runRounds({ plan, words: 'Widen the terrace', checks: [] }, one.deps)).stop).toBe('failed')
    expect(one.sent).toHaveLength(1)
    const { deps } = fake([adds('consent'), () => { throw new Error('The budget is used up.') }])
    const r = await runRounds({ plan, words: FIVE, checks: [] }, deps)
    expect([r.stop, r.error, changeTotal(r.proposal)]).toEqual(['failed', 'The budget is used up.', 1])
    expect(r.undone).toEqual(['Terrace 9 m wide', 'A shorter queue', 'Warmer wood on the bar'])
  })

  it('the fix rounds come once, after every part, and do not ask for the whole note again', async () => {
    const { deps, sent } = fake([adds('b'), adds('c'), adds('d'), adds('e'), adds('f'), adds('never')], [[err('b')], [err('b')], [err('b')], [err('b')], [err('b')]])
    const r = await runRounds({ plan, words: FIVE, checks: [] }, deps)
    expect(sent).toHaveLength(3 + MAX_ROUNDS - 1)
    expect(sent[3]!.words).toBe('Round 4: fix the 1 error the checks found, without moving anything pinned.')
    expect(r.stop).toBe('rounds')
  })

  it('names the focus as the person sees it, beside its id', async () => {
    const named: DocPlan = { ...empty, items: { prop_1: { rank: 'a0', kind: 'prop', at: [0, 0], label: 'AC plant + backup generator' } as SetItem } }
    const { deps, sent } = fake([adds('b')])
    await runRounds({ plan: named, words: 'Move it 2 m', scope: ['prop_1'], checks: [] }, deps)
    expect(sent[0]!.words).toBe('Move it 2 m\n\nAbout: "prop_1" (AC plant + backup generator).')
    // the name a person gave goes with the item itself too (UAT 2026-12-21: prop_1 with no name)
    expect(sent[0]!.plan.items.prop_1).toMatchObject({ label: 'AC plant + backup generator' })
  })
})

describe('the words say only what the person asked and what the checks show (UAT 2026-12-21)', () => {
  it('"as you asked" is taken out, wherever it stands; the rest of the sentence stays', () => {
    const ask = 'Move the bar 5 m east'
    expect(ownWords('Moved the bar 5 m east. As you asked, I left the two picnic-table warnings alone.', ask)).toBe('Moved the bar 5 m east. I left the two picnic-table warnings alone.')
    expect(ownWords('The bar moves 5 m east, as requested.', ask)).toBe('The bar moves 5 m east.')
    expect(ownWords('I kept the tap where it is (as you asked) and moved the bar.', ask)).toBe('I kept the tap where it is and moved the bar.')
    expect(ownWords('At your request, the hall stays.', ask)).toBe('The hall stays.')
    expect(ownWords('The deck is as wide as you asked the builder for.', ask)).toBe('The deck is as wide as you asked the builder for.')
  })
  it('a sentence of what "you asked" stays when the ask has it and goes when it does not', () => {
    expect(ownWords('You asked for 110 seats; 92 fit. Moved the bar.', 'Benches for 110 seated')).toBe('You asked for 110 seats; 92 fit. Moved the bar.')
    expect(ownWords('You asked me to leave the picnic warnings alone. Moved the bar.', 'Move the bar east')).toBe('Moved the bar.')
  })
  it('a claim that the ground stays clear goes when the changes add a blocked path', () => {
    const blocked: SetIssue = { check: 'blocked_path', id: 'tap', level: 'warn', msg: 'x', count: 2 }
    expect(checkedWords('The north trackway moves 3 m. Everything stays clear.', [], [blocked])).toBe('The north trackway moves 3 m. Checked by the engine: applied whole, it adds 2 blocked path warnings.')
    expect(checkedWords('The bar moves. Everything stays clear.', [], [])).toBe('The bar moves. Everything stays clear.')
    const soft: SetIssue = { check: 'crowd_density', id: 'c', level: 'warn', msg: 'x' }
    expect(checkedWords('The bar moves. Everything stays clear.', [], [soft])).toBe('The bar moves. Everything stays clear.')
  })
})

describe('a fix that makes a new check (issue #583)', () => {
  const yard: DocPlan = { name: 'Yard', version: 4, site: { w: 300, d: 220 }, items: {
    fence: { rank: 'a0', kind: 'fence', points: [[0, 0], [40, 0], [40, 30], [0, 30]], loop: true } as SetItem,
    bay: { rank: 'a1', kind: 'prop', at: [35, 25], w: 6, d: 12 } as SetItem,
  } }
  const narrowed: SetIssue = { check: 'blocked_path', id: 'fence', level: 'warn', msg: '"fence" narrows "road" by 2.5 m' }
  const overlap: SetIssue = { check: 'overlap', id: 'fence', ids: ['fence', 'bay'], level: 'warn', msg: '"fence" crosses "bay": overlap by 1.20 m' }
  const move = (points: number[][], words: string) => (i: SetPlanInput): SetPlanResult => ({ proposal: { base_version: i.base_version, set: { fence: { points } } }, words, by: 'claude' })

  it('tells the Producer once that its fix made a new overlap, and asks for both together or nothing', async () => {
    const { deps, sent } = fake([
      move([[0, 0], [37, 0], [37, 30], [0, 30]], 'Moved the fence corner; the bay will overlap.'),
      (i) => ({ proposal: { base_version: i.base_version, set: { bay: { at: [32, 25] } } }, words: 'Moved the bay with the fence.', by: 'claude' }),
    ], [[overlap], []])
    const r = await runRounds({ plan: yard, words: 'Fix this without moving anything pinned: "fence" narrows "road" by 2.5 m', issues: [narrowed], checks: [narrowed] }, deps)
    expect(sent).toHaveLength(2)
    expect(sent[1]!.words).toMatch(/^Round 2:/)
    expect(sent[1]!.words).toContain('Your fix made a new check the set did not have:\n- "fence" crosses "bay": overlap by 1.20 m')
    expect(sent[1]!.words).toMatch(/Move what is now in the way together with what you moved, by the same amount/)
    expect(sent[1]!.words).toMatch(/put what you moved back where it was/)
    expect(sent[1]!.issues![0]).toMatchObject({ check: 'overlap', id: 'fence' })
    expect(Object.keys(r.proposal.set!).sort()).toEqual(['bay', 'fence'])
    expect(r.notes.some((n) => n.startsWith('This fix makes'))).toBe(false)
    expect(r.stop).toBe('clean')
  })
  it('when the new check is still there, the card says so above the changes', async () => {
    const { deps, sent } = fake([
      move([[0, 0], [37, 0], [37, 30], [0, 30]], 'Moved the fence corner.'),
      () => ({ proposal: { base_version: 5 }, words: 'It cannot be cleared without moving the bay: your choice.', by: 'claude' }),
    ], [[overlap]])
    const r = await runRounds({ plan: yard, issues: [narrowed], checks: [narrowed], words: 'Fix the fence' }, deps)
    expect(sent).toHaveLength(2)
    expect(r.notes[0]).toMatch(/^This fix makes a new check: "fence" crosses "bay": overlap by 1\.20 m Untick the change that causes it, or ask the Producer to move both together\.$/)
  })
  it('an ask that is not a fix is not sent back for the checks it adds', async () => {
    const { deps, sent } = fake([move([[0, 0], [37, 0], [37, 30], [0, 30]], 'Moved it.')], [[overlap]])
    const r = await runRounds({ plan: yard, words: 'Bring the fence corner in by 3 m', checks: [] }, deps)
    expect(sent).toHaveLength(1)
    expect(r.notes.some((n) => n.startsWith('This fix makes'))).toBe(false)
    expect(isFixAsk({ words: 'Clear the fence off the road' })).toBe(true)
    expect(isFixAsk({ words: 'Add a bar' })).toBe(false)
    expect(madeWorse([narrowed], [narrowed, overlap, { check: 'artwork_soft', id: 'x', level: 'warn', msg: 'soft' }])).toEqual([overlap])
    expect(worseWords([overlap, overlap])).toMatch(/^Your fix made 2 new checks/)
  })
})

describe('a scale, the site, the phases and the cameras in the rounds (features/set-phases.clan)', () => {
  const plan: DocPlan = { name: 'Show', version: 2, site: { w: 100, d: 80 }, phases: { wk1: { rank: 'a', name: 'Week 1' }, show: { rank: 'b', name: 'Show' } }, items: {
    hall: { rank: 'a0', kind: 'tent', at: [10, 20], w: 20, d: 10 } as SetItem,
    bar: { rank: 'a1', kind: 'stall', at: [-20, 20], w: 4, d: 3 } as SetItem,
  } }
  /** An engine that works a scale out as the real one does: item changes and the site's sides, no scale left. */
  function scaling(answers: ((i: SetPlanInput) => SetPlanResult)[]) {
    const f = fake(answers)
    f.deps.accept = vi.fn(async (p: DocPlan, patch: Proposal) => {
      const { scale, ...rest } = patch
      const set: Record<string, Record<string, unknown>> = {}
      if (scale) for (const [id, it] of Object.entries(p.items)) set[id] = { at: [it.at![0] * scale.by, it.at![1] * scale.by] }
      for (const [id, ch] of Object.entries(rest.set ?? {})) set[id] = { ...set[id], ...ch }
      return { accepted: { ...rest, ...(Object.keys(set).length ? { set } : {}), ...(scale ? { site: { w: p.site.w * scale.by, d: p.site.d * scale.by } } : {}) }, refused: [] }
    })
    return f
  }
  it('sends the set\'s phases, and keeps a scale as one change with the rest said after it', async () => {
    const { deps, sent } = scaling([(i) => ({ proposal: { base_version: i.base_version, scale: { by: 2, about: [0, 0] }, set: { bar: { phase_in: 'show' } } }, words: 'Scaled by 2.', by: 'claude' })])
    const r = await runRounds({ plan, words: 'Scale everything by 2', checks: [] }, deps)
    expect(sent[0]!.plan.phases).toEqual(plan.phases)
    expect(r.proposal.scale).toEqual({ by: 2, about: [0, 0] })
    expect(r.proposal.base_version).toBe(2)
    expect(r.proposal.set).toEqual({ bar: { phase_in: 'show' } })
    expect(r.proposal.site).toBeUndefined()
    expect(r.plan.items.hall!.at).toEqual([20, 40])
    expect(r.plan.site).toMatchObject({ w: 200, d: 160 })
  })
  it('a new site size, a list of phases and cameras come back as the proposal\'s own parts', async () => {
    const cams = { add: [{ id: 'gate', name: 'Gate', pos: [0, 1.7, 30], look: [0, 1.5, 0], fov: 46 }] }
    const phases = [{ id: 'wk1', name: 'Week 1' }, { id: 'wk2', name: 'Week 2' }, { id: 'show', name: 'Show' }]
    const { deps } = fake([(i) => ({ proposal: { base_version: i.base_version, site: { w: 500, d: 400 }, phases, cameras: cams }, words: 'Done.', by: 'claude' })])
    deps.accept = vi.fn(async (_p: DocPlan, patch: Proposal) => ({ accepted: patch, refused: [] }))
    const r = await runRounds({ plan, words: 'Make the site 500 x 400 m, add week 2 and a gate shot', checks: [] }, deps)
    expect(r.proposal.site).toEqual({ w: 500, d: 400 })
    expect(r.proposal.phases).toEqual(phases)
    expect(r.proposal.cameras).toEqual(cams)
    expect(r.rounds[0]!.changes).toBe(3)
  })
})
