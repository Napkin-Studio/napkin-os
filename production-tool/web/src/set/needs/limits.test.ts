// What a build may take (features/producer-reads-all.clan): the hard caps hold before a call is made, a call that never came
// back is counted at the most it can have cost, a build ends cleanly at a cap or before it starts when the site drawing was
// not read, and a run like the one on UAT that ended in stage 1 of 6, its calls cut off and its parts too big, still reaches
// all six stages.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { SET_STAGES, type SetPlanInput, type SetPlanResult, type SetRequirement, type SetStage } from '../../contracts/types'
import { applyPatch, planIn, planOf } from '../agent/diff'
import type { SetAnswer } from '../agent/jobs'
import { loadSetEngine, type SetEngine } from '../engine'
import { newSet, type Proposal, type SetEntity } from '../model'
import { buildAll, type BuildDeps } from './build'
import { siteUnread, UNDER } from './check'
import { ANSWER_MOST, limitWords, worstCost } from './estimate'
import { Budget, LIMITS, Size, type Limits } from './limits'

const INPUT: SetPlanInput = { step: 'change', stage: 'structures', base_version: 1, plan: { site: { w: 100, d: 100 }, items: {} }, words: 'Build it.' }
const answer = (usd?: number): SetAnswer => ({ words: '', by: 'claude', ...(usd === undefined ? {} : { usd }) })
const timeout = (more: object = {}) => Object.assign(new Error('It ran out of time.'), { code: 'timeout', ...more })
const caps = (more: Partial<Limits>): Limits => ({ ...LIMITS, ...more })

describe('the most one call may answer', () => {
  it('is the relay’s own hard cap for each kind of call', () => {
    const py = readFileSync(join(__dirname, '../../../../relay/setplan.py'), 'utf8')
    const hard = (kind: string) => Number(new RegExp(`"${kind}": Cap\\(\\s*[\\d.]+,\\s*[\\d.]+,\\s*\\d+,\\s*(\\d+)\\)`).exec(py)?.[1])
    expect({ fix: hard('fix'), list: hard('list'), build: hard('build') }).toEqual(ANSWER_MOST)
  })
})

describe('a build’s budget', () => {
  it('counts what came back, and stops at the most calls without making the next one', async () => {
    let made = 0
    const b = new Budget(async () => { made++; return answer(0.01) }, caps({ callsHard: 3 }))
    for (let i = 0; i < 3; i++) await b.send(INPUT)
    await expect(b.send(INPUT)).rejects.toMatchObject({ name: 'LimitHit', which: 'calls' })
    expect(made).toBe(3)
    expect(b.spend).toMatchObject({ calls: 3, lost: 0, estimated: false })
    expect(b.spend.usd).toBeCloseTo(0.03)
  })

  it('a call that never came back is lost, paid for at the most it can have cost, and enough of them stop the build', async () => {
    const b = new Budget(async () => { throw timeout() }, caps({ lostHard: 2 }))
    await expect(b.send(INPUT)).rejects.toMatchObject({ code: 'timeout' })
    expect(b.spend).toMatchObject({ calls: 0, lost: 1, estimated: true })
    expect(b.spend.usd).toBeCloseTo(worstCost(INPUT))
    await expect(b.send(INPUT)).rejects.toMatchObject({ code: 'timeout' })
    await expect(b.send(INPUT)).rejects.toMatchObject({ name: 'LimitHit', which: 'lost' })
  })

  it('a lost call the relay priced is counted at its price, not the worst', async () => {
    const b = new Budget(async () => { throw timeout({ usd: 0.05, estimated: false }) })
    await expect(b.send(INPUT)).rejects.toMatchObject({ code: 'timeout' })
    expect(b.spend.usd).toBeCloseTo(0.05)
    expect(b.spend.estimated).toBe(false)
  })

  it('never starts a call whose worst case could pass the money cap', async () => {
    let made = 0
    const worst = worstCost(INPUT)
    const b = new Budget(async () => { made++; return answer(worst * 0.9) }, caps({ usdHard: worst * 2.5 }))
    await b.send(INPUT); await b.send(INPUT)
    await expect(b.send(INPUT)).rejects.toMatchObject({ name: 'LimitHit', which: 'usd' })
    expect(made).toBe(2)
  })

  it('an answer nobody could read is asked for once more, and only once', async () => {
    let made = 0
    const b = new Budget(async () => { made++; throw Object.assign(new Error('unreadable'), { code: 'internal' }) })
    await expect(b.send(INPUT)).rejects.toMatchObject({ code: 'internal' })
    expect(made).toBe(2)
    expect(b.spend.lost).toBe(2)
  })

  it('a refused call costs nothing; a stopped one is paid for', async () => {
    const refused = new Budget(async () => { throw Object.assign(new Error('no'), { code: 'invalid_input' }) })
    await expect(refused.send(INPUT)).rejects.toThrow('no')
    expect(refused.spend).toMatchObject({ usd: 0, lost: 0 })
    const stopped = new Budget(async () => { throw new DOMException('Stopped', 'AbortError') })
    await expect(stopped.send(INPUT)).rejects.toMatchObject({ name: 'AbortError' })
    expect(stopped.spend.usd).toBeGreaterThan(0)
    expect(stopped.spend.estimated).toBe(true)
  })

  it('is tight past the soft caps: the calls, or the estimate the person saw', async () => {
    const b = new Budget(async () => answer(0.4), caps({ callsSoft: 2 }))
    await b.send(INPUT)
    expect(b.tight).toBe(false)
    await b.send(INPUT)
    expect(b.tight).toBe(true)
    const m = new Budget(async () => answer(0.6))
    m.usdSoft = 0.5
    await m.send(INPUT)
    expect(m.tight).toBe(true)
  })

  it('learns when the relay’s prices are dearer than the list, and holds the next call at that', async () => {
    const worst = worstCost(INPUT)
    let made = 0
    // the first call came to twice its worst case at list prices: the next worst case is doubled too (2 + 2 > 3.5; at list
    // prices 2 + 1 would have passed)
    const b = new Budget(async () => { made++; return answer(worst * 2) }, caps({ usdHard: worst * 3.5 }))
    await b.send(INPUT)
    await expect(b.send(INPUT)).rejects.toMatchObject({ name: 'LimitHit', which: 'usd' })
    expect(made).toBe(1)
  })
})

describe('the size of a part', () => {
  it('shrinks by a quarter past a soft cap, by half when lost, and never under the least', () => {
    const s = new Size(16, 2)
    s.over(16); expect(s.now).toBe(12)
    s.lost(12); expect(s.now).toBe(6)
    s.halve(); expect(s.now).toBe(3)
    s.halve(); expect(s.now).toBe(2)
    s.over(100); expect(s.now).toBe(2)
    s.ok(); expect(s.now).toBe(2.5)
    for (let i = 0; i < 20; i++) s.ok()
    expect(s.now).toBe(16)
  })
})

describe('the words for a cap', () => {
  it('name no price (the card shows one, the estimate: noPrices.test.ts)', () => {
    for (const w of ['calls', 'lost', 'usd'] as const) expect(limitWords(w, LIMITS)).not.toMatch(/\$|USD|cost about/)
  })
})

// ── a build ──────────────────────────────────────────────────────────────────────────────────────────
type Line = SetRequirement & { id: string }
const SITE_LINE: Line = { id: 'r_site', rank: 'a0', what: 'Site', type: 'need', stage: 'site', basis: 'stated', w: 200, d: 200, edited: true }
/** Lines over every stage but the cameras: stalls in a grid, each at its own place. */
function lines(n: number): Record<string, SetRequirement> {
  const stages: SetStage[] = ['site', 'ground', 'structures', 'inside', 'people']
  const out: Record<string, SetRequirement> = { [SITE_LINE.id]: SITE_LINE }
  for (let i = 0; i < n; i++) {
    out[`r_${i}`] = { rank: `b${String(i).padStart(3, '0')}`, what: `Stall ${i + 1}`, type: 'need', stage: stages[i % stages.length]!, basis: 'stated', kind: 'stall', count: 1, at: [-80 + (i % 8) * 20, -80 + Math.floor(i / 8) * 20] }
  }
  return out
}

describe('a build', () => {
  let engine: SetEngine
  beforeAll(async () => { engine = await loadSetEngine() })

  /** A Producer that builds every line it is given, at its place, and says which item stands for it. */
  const builds = (input: SetPlanInput): SetAnswer => {
    if (input.step === 'check') return { words: '', by: 'claude', judged: [], usd: 0.01 }
    const p: Proposal & { base_version: number } = { base_version: input.base_version, add: [], set: {} }, meets: Record<string, string[]> = {}
    for (const r of input.requirements ?? []) {
      if (r.type !== 'need' || !r.at || input.plan.items[`i_${r.id}`]) continue
      p.add!.push({ id: `i_${r.id}`, ...engine.defaults('stall', r.at as [number, number]) } as never)
      meets[r.id] = [`i_${r.id}`]
    }
    return { words: 'Built.', by: 'claude', proposal: p as never, meets, usd: 0.02 }
  }
  function harness(set0: SetEntity, send: (i: SetPlanInput) => Promise<SetPlanResult & { usd?: number }>) {
    let set = set0
    const writes: string[] = []
    const deps: BuildDeps = {
      send: (i) => send(structuredClone(i)), now: async () => set,
      accept: (plan, patch) => engine.accept(planIn(plan), patch), build: (plan) => engine.compile(planIn(plan)),
      write: async (accepted, w) => { writes.push(w); const next = applyPatch(planOf(set), accepted); set = { ...set, v: set.v + 1, site: { ...set.site, ...next.site }, items: next.items, cameras: next.cameras }; return true },
      note: async (fn) => { const n = structuredClone(set.requirements ?? {}), b = [...(set.reading?.built ?? [])]; fn(n, b); set = { ...set, requirements: n, reading: { at: '2026-12-22T00:00:00Z', key: 'k', sources: [], ...set.reading, built: b } } },
      pictures: async () => [],
    }
    return { deps, writes, get set() { return set } }
  }

  it('does not start when the site drawing was not read and nobody has said how big the site is', async () => {
    const set: SetEntity = { ...newSet('Show'), requirements: { r_gate: { rank: 'a0', what: 'Gate', type: 'need', stage: 'site', basis: 'stated', kind: 'arch', count: 1 } },
      reading: { at: '2026-12-22T00:00:00Z', key: 'k', sources: [{ name: 'Site plan 2026', kind: 'drawing', state: 'not_read', size: `${UNDER}, 1:1000`, why: 'Part of it was too much to read in the time there is.' }] } }
    expect(siteUnread(set)).toBe('Site plan 2026')
    let asked = 0
    const h = harness(set, async () => { asked++; return answer() })
    const end = await buildAll(h.deps, new AbortController().signal, () => {})
    expect(end).toMatchObject({ stop: 'site', done: [], left: [...SET_STAGES] })
    expect(asked).toBe(0)
    expect(h.writes).toEqual([])
    // the person gives the size: then it builds
    const sized = { ...set, requirements: { ...set.requirements, r_own_1: { rank: 'Z', what: 'Site', type: 'need' as const, stage: 'site' as const, basis: 'stated' as const, w: 300, d: 200, edited: true } } }
    expect(siteUnread(sized)).toBeNull()
  })

  it('stops cleanly at the most calls, keeps what it built, and goes on from there', async () => {
    const set: SetEntity = { ...newSet('Show'), requirements: lines(10) }
    const h = harness(set, async (i) => builds(i))
    const end = await buildAll(h.deps, new AbortController().signal, () => {}, caps({ callsHard: 2 }))
    expect(end).toMatchObject({ stop: 'limit', calls: 2, error: limitWords('calls', caps({ callsHard: 2 })) })
    expect(end.done).toEqual(['site', 'ground'])
    expect(end.left).toEqual(['structures', 'inside', 'people', 'cameras'])
    const kept = Object.keys(h.set.items).length
    expect(kept).toBeGreaterThan(0)
    // Build again: the stages that have had no first pass go first, and nothing is lost
    const again = await buildAll(h.deps, new AbortController().signal, () => {})
    expect(again.stop).toBe('done')
    expect(Object.keys(h.set.items).length).toBeGreaterThanOrEqual(kept)
  })

  it('a run like the UAT one, its calls hung up and its parts too big to answer, reaches all six stages', async () => {
    // On UAT, 22 Dec: 10 of 36 calls cut off, the 14 turns used up by failures, the build ended in stage 1 of 6.
    const set: SetEntity = { ...newSet('Show'), requirements: lines(60) }
    let call = 0, cut = 0
    const h = harness(set, async (i) => {
      call++
      const n = i.requirements?.filter((r) => r.type === 'need').length ?? 0
      if (n > 6) { cut++; throw timeout({ usd: 0.03, estimated: false }) }            // the answer is cut off at its length
      if (call === 2 || call === 3) throw timeout()                                    // the relay hangs up
      return { ...builds(i), ...(n > 4 ? { over: true } : {}) }
    })
    const stages = new Set<SetStage>()
    const end = await buildAll(h.deps, new AbortController().signal, (p) => stages.add(p.stage))
    expect(end.error).toBeUndefined()
    expect(end.stop).toBe('done')
    expect(end.done.sort()).toEqual([...SET_STAGES].sort())
    expect(end.lost).toBeLessThan(LIMITS.lostHard)
    expect(end.calls).toBeLessThanOrEqual(LIMITS.callsHard)
    expect(end.usd).toBeLessThan(LIMITS.usdHard)
    expect(cut).toBeGreaterThan(0)
    // every stall stands, each at its own place
    expect(Object.keys(h.set.items).filter((k) => k.startsWith('i_r_'))).toHaveLength(60)
  }, 60_000)
})
