// The parts of the list and the staged build, one by one (features/producer-reads-all.clan): places from a drawing, texts in
// parts, one thing seen twice, conflicts, the check's honesty, and a reading that times out, fails or is stopped.
import { beforeAll, describe, expect, it } from 'vitest'
import type { SetFinding, SetPlanInput, SetPlanResult, SetRequirement, SetSitePlan } from '../../contracts/types'
import { loadSetEngine, type SetEngine } from '../engine'
import { newSet, type SetEntity } from '../model'
import { planIn, planOf } from '../agent/diff'
import { linesForAsk, picturesForAsk } from './ask'
import { loads } from './build'
import { checkLine, planHash, siteFor, tally, checkAll } from './check'
import { both, buildEstimate, estimateWords, readEstimate } from './estimate'
import { cutPlan, cutsOf, factsOf, toGround } from './ground'
import { makeList, onceEach, wordsOf, type Found, type Needs } from './list'
import { cutFor } from './pictures'
import { readAll, type ReadDeps } from './read'
import { briefWords, textParts, type Source } from './sources'

const PLAN: SetSitePlan = { mPerPx: 0.5, px: [1000, 800], at: [10, -20], yaw: 30, calibrated: true }
const found = (id: string, what: string, more: Partial<SetFinding> = {}, facts: Found['facts'] = {}, source = 'Schedule', kind: Found['kind'] = 'document'): Found =>
  ({ id, source, kind, finding: { what, type: 'need', stage: 'site', basis: 'stated', ...more }, facts })

describe('a place on a drawing', () => {
  it('is the same ground whether it is read off the whole or off a cut of it, on a turned drawing too', () => {
    for (const cut of cutsOf(1536, 1229)) {
      const [u1, v1, u2, v2] = cut
      const part = cutPlan(PLAN, cut)
      for (const [a, b] of [[0.1, 0.9], [0.5, 0.5], [1, 0]] as const) {
        const whole = toGround(PLAN, [u1 + a * (u2 - u1), v1 + b * (v2 - v1)]), own = toGround(part, [a, b])
        expect(Math.hypot(whole[0] - own[0], whole[1] - own[1])).toBeLessThan(1)
      }
      expect(part.part).toBe(true)
    }
  })
  it('cuts cover every point, overlapping; a small picture is not cut', () => {
    for (const [w, h] of [[1536, 1229], [4000, 3000], [3000, 640]] as const) {
      const cuts = cutsOf(w, h)
      for (let u = 0; u <= 1; u += 0.05) for (let v = 0; v <= 1; v += 0.05) expect(cuts.some(([a, b, c, d]) => u >= a && u <= c && v >= b && v <= d)).toBe(true)
    }
    expect(cutsOf(800, 600)).toEqual([])
    expect(cutsOf(9000, 9000)).toHaveLength(9)
  })
  it('gives metres only when the drawing has a scale, and never over a size the source states', () => {
    const f: SetFinding = { what: 'Hall', type: 'need', stage: 'structures', basis: 'measured', box: [0.4, 0.4, 0.6, 0.5] }
    const flat = { ...PLAN, yaw: 0 }
    expect(factsOf(f, flat, 'Plan')).toEqual({ at: [10, -40], w: 100, d: 40 })
    expect(factsOf({ ...f, w: 75, d: 30 }, flat, 'Plan')).toMatchObject({ w: 75, d: 30 })
    const none = factsOf(f, undefined, 'Detail')
    expect(none).toEqual({ on: 'Detail: 50% across, 45% down' })
  })
})

describe('the words of a source', () => {
  it('go in parts with nothing lost, a line longer than a part included', () => {
    const text = [...Array.from({ length: 300 }, (_, i) => `Row ${i}: thing ${i} | ${i * 3}`), 'word '.repeat(900).trim()].join('\n')
    const parts = textParts(text, 1000)
    expect(parts.every((p) => p.length <= 1000)).toBe(true)
    expect(parts.join(' ').split(/\s+/)).toEqual(text.split(/\s+/))
  })
  it('a brief goes whole, but what is marked Internal only', () => {
    const w = briefWords({ background: { value: 'By the sea.' }, mandatories: ['A', 'B'], budget_and_scope: { value: { total: '40k' } }, layout: 'x', projection: { facts: 1 }, measurement: 'secret', internal_fields: ['measurement', 'mandatories[1]'] })
    expect(w).toBe('Background: By the sea.\nMandatories: A\nBudget and scope: Total: 40k')
  })
})

describe('the list', () => {
  it('has one thing seen on two cuts once, with every place, and two things of one name twice', () => {
    const a = found('a', 'Emergency exits', {}, { count: 5, places: [[0, 0], [50, 0], [100, 0]] }, 'Plan', 'drawing')
    const b = found('b', 'Emergency exit', {}, { count: 4, places: [[100.5, 1], [150, 0]] }, 'Plan', 'drawing')
    const once = onceEach([a, b, found('c', 'Kiosk', {}, { at: [0, 0] }, 'Plan', 'drawing'), found('d', 'Kiosk', {}, { at: [60, 0] }, 'Plan', 'drawing')])
    expect(once.map((f) => f.finding.what)).toEqual(['Emergency exits', 'Kiosk', 'Kiosk'])
    expect(once[0]!.facts).toMatchObject({ count: 5, places: [[0, 0], [50, 0], [100, 0], [150, 0]] })
  })
  it('keeps a finding no group names, and a group that names nothing real makes no line', () => {
    const l = makeList([found('a', 'Gate'), found('b', 'Moat')], [{ ids: ['zz'] }])
    expect(Object.values(l).map((r) => r.what)).toEqual(['Gate', 'Moat'])
  })
  it('makes a conflict of two sources that give another size, never of a render or of a hair', () => {
    const own = [found('a', 'Hall', {}, { w: 75, d: 30 }), found('b', 'Hall', {}, { w: 30.2, d: 75 }, 'Tender'), found('c', 'Hall', { basis: 'assumed' }, { w: 50, d: 20 }, 'View', 'picture')]
    expect(Object.values(makeList(own, [{ ids: ['a', 'b', 'c'] }])).filter((r) => r.type === 'conflict')).toEqual([])
    const l = makeList([...own, found('d', 'Hall', {}, { w: 60, d: 30 }, 'Brief', 'brief')], [{ ids: ['a', 'b', 'c', 'd'] }])
    expect(Object.values(l).find((r) => r.type === 'conflict')!.options!.map((o) => o.says)).toEqual(['75 × 30 m', '60 × 30 m'])
  })
  it('read again, leaves what the person changed and the items a line had', () => {
    const before: Needs = { r_gate: { rank: 'a0', what: 'Gate', type: 'need', stage: 'site', basis: 'stated', count: 3, edited: true }, r_moat: { rank: 'a1', what: 'Moat', type: 'need', stage: 'site', basis: 'stated', items: ['m1'] } }
    const l = makeList([found('a', 'Gates', {}, { count: 2 }), found('b', 'Moat')], [], before)
    expect(Object.keys(l)).toEqual(['r_gate', 'r_moat'])
    expect(l.r_gate).toMatchObject({ count: 3, edited: true }); expect(l.r_moat!.items).toEqual(['m1'])
  })
  it('words: a plural and little words tell nothing apart', () => { expect(wordsOf('The Emergency Exits')).toEqual(wordsOf('emergency exit')) })
})

describe('the check', () => {
  let engine: SetEngine
  beforeAll(async () => { engine = await loadSetEngine() })
  const line = (more: Partial<SetRequirement>): SetRequirement => ({ rank: 'a0', what: 'Thing', type: 'need', stage: 'structures', basis: 'stated', ...more })
  const setWith = (items: SetEntity['items']): SetEntity => ({ ...newSet(), site: { w: 200, d: 200 }, items })
  const state = async (r: SetRequirement, set: SetEntity) => checkLine(r, set, await engine.compile(planIn(planOf(set))))
  const item = (kind: string, at: [number, number], more = {}) => ({ ...engine.defaults(kind, at), rank: 'a0', ...more }) as SetEntity['items'][string]

  it('never takes a claim for a check: nothing bound, gone items, another count, size or place', async () => {
    const set = setWith({ hall: item('tent', [0, 0], { w: 30, d: 15 }) })
    expect((await state(line({ count: 1 }), set)).status).toBe('missing')
    expect((await state(line({ count: 1, items: ['ghost'] }), set)).status).toBe('missing')
    expect(await state(line({ count: 2, items: ['hall'] }), set)).toMatchObject({ status: 'partly', why: '1 there, 2 needed.' })
    expect((await state(line({ w: 30, d: 20, items: ['hall'] }), set)).status).toBe('partly')
    expect((await state(line({ at: [40, 0], items: ['hall'] }), set)).status).toBe('partly')
    expect((await state(line({ count: 1, w: 15, d: 30, at: [1, 1], items: ['hall'] }), set)).status).toBe('met')
  })
  it('what cannot be measured is not met', async () => {
    const set = setWith({ road: item('path', [0, 0], { points: [[-50, 0], [50, 0]], width: 6, at: undefined }) })
    expect(await state(line({ count: 1, w: 30, d: 15, items: ['road'] }), set)).toMatchObject({ status: 'unknown', ask: true })
    expect(await state(line({ kind: 'tent', items: ['road'] }), set)).toMatchObject({ status: 'unknown', ask: true })
    expect((await state(line({ kind: 'path', items: ['road'] }), set)).status).toBe('met')
  })
  it('counts the pieces of a row, and one sign never answers for two places', async () => {
    const set = setWith({ row: item('stall_grid', [0, 0], { rows: 2, cols: 5 }), s: item('prop', [60, 60]) })
    expect((await state(line({ count: 10, items: ['row'] }), set)).status).toBe('met')
    expect(await state(line({ places: [[60, 60], [61, 60]], items: ['s'] }), set)).toMatchObject({ status: 'partly', why: '1 of 2 places have nothing at them.' })
  })
  it('a judgement holds for the plan it was made on and no other', async () => {
    const set = setWith({ hall: item('tent', [0, 0]) })
    const r = line({ type: 'rule', what: 'Step-free', judged: { status: 'met', why: 'Flat.', plan: planHash(set) } })
    expect((await state(r, set)).status).toBe('met')
    expect(await state(r, setWith({ ...set.items, step: item('deck', [50, 50]) }))).toMatchObject({ status: 'unknown', ask: true })
  })
  it('the site grows to what the list states and the drawing shows, and never shrinks under what stands on it', async () => {
    const reqs = { a: line({ what: 'Show site', w: 90, d: 70 }), b: line({ places: [[60, 0], [-10, 0]] }) }
    expect(siteFor({ ...setWith({}), requirements: reqs })).toEqual({ w: 120, d: 70 })
    expect(siteFor({ ...setWith({ hall: item('tent', [0, 0]) }), requirements: reqs })).toBeNull()
  })
  it('the count leaves out what is not the set’s to meet', async () => {
    const set = { ...setWith({}), requirements: { a: line({}), b: line({ type: 'cannot' }), c: line({ type: 'conflict' }), d: line({ type: 'conflict', settled: true }) } }
    expect(tally(set, checkAll(set, await engine.compile(planIn(planOf(set)))))).toEqual({ met: 0, partly: 0, missing: 1, unknown: 0, conflicts: 1, cannot: 1, of: 1 })
  })
})

describe('reading', () => {
  const ok = (findings: SetFinding[] = []): SetPlanResult => ({ words: '', by: 'claude', findings, read: { about: 'x' } })
  const deps = (send: (i: SetPlanInput) => Promise<SetPlanResult>): ReadDeps => ({ send, picture: async () => { throw new Error('It is not in this browser. Add it again.') }, pdf: async () => { throw new Error('no') } })
  const text = (name: string, t: string): Source => ({ name, kind: 'document', text: t })
  const go = (s: Source[], d: ReadDeps, signal = new AbortController().signal) => readAll(s, d, {}, signal)

  it('a part too long for the time is halved until it fits, with nothing lost', async () => {
    const got: string[] = []
    const long = Array.from({ length: 900 }, (_, i) => `Line ${i} of the tender`).join('\n')
    const r = await go([text('Tender', long)], deps(async (i) => {
      if (i.reading && i.reading.text!.length > 6000) throw Object.assign(new Error('slow'), { code: 'timeout' })
      if (i.reading) got.push(i.reading.text!)
      return ok()
    }))
    expect(got.join('\n').split('\n').sort()).toEqual(long.split('\n').sort())
    expect(r.reading.sources[0]!.state).toBe('read')
  })
  it('what fails is said on its own source, and the rest is still read', async () => {
    const r = await go([text('Good', 'one'), text('Bad', 'two'), { name: 'Plan', kind: 'drawing', pictures: [{ name: 'Plan', role: 'site_map', sha: 'x' }] }], deps(async (i) => {
      if (i.reading?.name === 'Bad') throw Object.assign(new Error('The Producer could not read this one.'), { code: 'invalid_input' })
      return ok([{ what: 'Gate', type: 'need', stage: 'site', basis: 'stated' }])
    }))
    expect(r.reading.sources.map((s) => [s.name, s.state, s.why])).toEqual([['Bad', 'not_read', 'The Producer could not read this one.'], ['Plan', 'not_read', 'It is not in this browser. Add it again.'], ['Good', 'read', undefined]])
    expect(Object.values(r.needs).map((x) => x.what)).toEqual(['Gate'])
  })
  it('a merge that fails leaves a longer list, never a shorter one', async () => {
    const r = await go([text('A', 'a'), text('B', 'b')], deps(async (i) => { if (i.step === 'merge') throw new Error('no'); return ok([{ what: `From ${i.reading!.name}`, type: 'need', stage: 'site', basis: 'stated' }]) }))
    expect(Object.values(r.needs).map((x) => x.what).sort()).toEqual(['From A', 'From B'])
  })
  it('a drawing too much to read at once is read again in quarters, once, and what still fails is said', async () => {
    const cuts: (readonly number[] | undefined)[] = [], parts: string[] = []
    const d: ReadDeps = {
      picture: async (_p, cut) => { cuts.push(cut); return { asset: { sha256: `sha256:${String(cuts.length).padStart(64, '0')}`, url: 'https://cdn.example/x.jpg', mime: 'image/jpeg' }, w: 600, h: 450 } },   // small enough to go whole, with no closer cuts
      pdf: async () => { throw new Error('no') },
      send: async (i) => {
        if (i.step === 'merge') return { words: '', by: 'claude' }
        parts.push(i.reading!.part ?? 'whole')
        if (i.refs!.length === 1 || /quarter 2 /.test(i.reading!.part ?? '')) throw Object.assign(new Error('slow'), { code: 'timeout' })
        return ok([{ what: `Gate in ${i.reading!.part}`, type: 'need', stage: 'site', basis: 'stated' }])
      },
    }
    const r = await go([{ name: 'Site plan', kind: 'drawing', pictures: [{ name: 'Site plan', role: 'site_map', sha: 'x' }] }], d)
    expect(parts).toEqual(['whole', 'the whole, quarter 1 of 4', 'the whole, quarter 2 of 4', 'the whole, quarter 3 of 4', 'the whole, quarter 4 of 4'])
    // four overlapping quarters that cover the whole
    const q = cuts.filter(Boolean) as number[][]
    expect(q).toHaveLength(4)
    expect(Math.min(...q.map((c) => c[0]!))).toBe(0); expect(Math.max(...q.map((c) => c[2]!))).toBe(1)
    expect(Math.min(...q.map((c) => c[1]!))).toBe(0); expect(Math.max(...q.map((c) => c[3]!))).toBe(1)
    // the quarter that still failed is not cut again: it is said
    expect(r.reading.sources[0]).toMatchObject({ state: 'part', why: expect.stringContaining('too much to read') })
    expect(Object.values(r.needs)).toHaveLength(3)
  })
  it('Stop ends it at once', async () => {
    const c = new AbortController()
    let n = 0
    await expect(go(Array.from({ length: 20 }, (_, i) => text(`T${i}`, 'x')), deps(async () => { n++; c.abort(); throw new DOMException('Stopped', 'AbortError') }), c.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(n).toBeLessThanOrEqual(4)
  })
})

describe('what goes where', () => {
  it('a line with many places fills a call sooner', () => {
    const l = (n: number) => ({ id: `r${n}`, rank: 'a', what: 'x', type: 'need', stage: 'inside', basis: 'stated', ...(n ? { places: Array.from({ length: n }, () => [0, 0] as [number, number]) } : {}) }) as never
    expect(loads([l(130), l(0), l(0), l(130)]).map((x) => x.length)).toEqual([2, 2])
    expect(loads(Array.from({ length: 25 }, () => l(0))).map((x) => x.length)).toEqual([15, 10])
  })
  it('the cut sent covers the lines’ places, with room; none when they are all over', () => {
    const set = { site: { w: 500, d: 400, underlay: { ref: 'r', px: [1000, 800], m_per_px: 0.5, at: [0, 0] } } } as unknown as SetEntity
    const l = (more: object) => ({ rank: 'a', what: 'x', type: 'need', stage: 'site', basis: 'measured', ...more }) as SetRequirement
    expect(cutFor(set, [l({ at: [100, 0], w: 50, d: 20 })])).toEqual([0.59, 0.38, 0.81, 0.62])
    expect(cutFor(set, [l({ places: [[-240, -190], [240, 190]] })])).toBeNull()
    expect(cutFor(set, [l({})])).toBeNull()
  })
  it('an ask carries the lines it is about, by its words and its focus, and the rules', () => {
    const r = (what: string, more: Partial<SetRequirement> = {}): SetRequirement => ({ rank: what, what, type: 'need', stage: 'site', basis: 'stated', ...more })
    const set: SetEntity = { ...newSet(), items: { hall: { rank: 'a', kind: 'tent' } }, requirements: { a: r('Emergency exits', { sources: [{ name: 'Site plan' }] }), b: r('Food hall', { items: ['hall'] }), c: r('Bar'), d: r('Under 12 m', { type: 'rule' }) } }
    expect(linesForAsk(set, 'Move the exits off the road', []).map((l) => l.id)).toEqual(['a', 'd'])
    expect(linesForAsk(set, 'Make it wider', ['hall']).map((l) => l.id)).toEqual(['b', 'd'])
    const refs = Object.fromEntries(['Mood', 'Site plan', 'Bar at night'].map((label, i) => [`ref_${i}`, { id: `ref_${i}`, key: 'k', variant: 'v', role: 'style', asset: 'x', label }]))
    const links = Object.fromEntries(Object.keys(refs).map((k) => [k, { from: { kind: 'ref', id: k }, to: { kind: 'set', id: set.id }, role: 'style' }]))
    expect(picturesForAsk({ refs, links } as never, set, 'Move the exits off the road', linesForAsk(set, 'Move the exits off the road', []))).toEqual(['ref_1'])
  })
  it('a large site is estimated well under the most it may cost', () => {
    const src: Source[] = [{ name: 'Plan', kind: 'drawing', pictures: [{ name: 'Plan', role: 'site_map', sitePlan: PLAN }] }, { name: 'Detail', kind: 'drawing', pictures: [] }, { name: 'Tender', kind: 'document', text: 'x'.repeat(60_000) }, { name: 'Schedule', kind: 'document', text: 'x'.repeat(12_000) }, { name: 'Bridge', kind: 'document', size: '2 pages', pdf: {} }, { name: 'Brief', kind: 'brief', text: 'x'.repeat(8000) }, ...Array.from({ length: 5 }, (_, i): Source => ({ name: `View ${i}`, kind: 'picture', pictures: [] }))]
    const read = readEstimate(src), all = both(read, buildEstimate({ items: {} }, 60, src.length))
    expect(read.usd).toBeLessThan(0.75)
    expect(all.usd).toBeGreaterThan(0.5); expect(all.usd).toBeLessThan(1.4); expect(all.calls).toBeLessThan(32)
    expect(estimateWords(all)).toMatch(/^About \$1\.\d0 and \d+ minutes$/)
  })
})
