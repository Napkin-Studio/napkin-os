import { describe, expect, it } from 'vitest'
import festival from '../../../contracts/examples/set-plan.festival-v2.json'
import type { JobRequest, SetItem, SetPlan, SetPlanInput } from '../contracts/types'
import { newId } from '../lib/ulid'
import { makeAjv, SCHEMA } from '../test/schemas'
import { MockRelay, type MockRenderer } from './mock'
import { mockSetPlan, SET_STEP_KINDS } from './mockSet'

const FESTIVAL = festival as unknown as SetPlan
const validateJob = makeAjv().compile({ $ref: SCHEMA('relay-api') + '#/$defs/Job' })
const validateProposal = makeAjv().compile({ $ref: SCHEMA('set-plan') + '#/$defs/proposal' })

function setup() {
  let t = 1_000_000
  const renderer: MockRenderer = { async render() { throw new Error('a set_plan draws nothing') } }
  const relay = new MockRelay({ renderer, now: () => t, delayMs: 2000, persistKey: null, putOutput: async () => 'x', getInput: async () => undefined })
  return { relay, advance: (ms: number) => (t += ms) }
}

const request = (setPlan?: SetPlanInput): JobRequest => {
  const jobId = newId('job')
  return {
    contractVersion: '3', jobId, op: 'set_plan', projectId: 'proj_01K6XA7Q3M9V2D4R8T0B5C1E6F', nonce: `n${jobId.slice(-12)}`,
    purpose: 'set_plan', node: { kind: 'set', id: newId('set') }, parentIds: [], input: setPlan ? { setPlan } : {},
  }
}

const empty = (): SetPlan => ({ site: { ...FESTIVAL.site }, items: {} })

describe('mock relay: set_plan (features/set-plan-relay.clan)', () => {
  it('lays out the example festival step by step, by the rules, as the Set crew', async () => {
    const { relay, advance } = setup()
    let plan = empty()
    for (const [v, step] of (['site', 'units', 'people'] as const).entries()) {
      const req = request({ step, base_version: v, plan })
      await relay.createJob(req)
      advance(5000)
      await relay.getJob(req.jobId)
      await relay.settled()
      const job = await relay.getJob(req.jobId)
      expect(job.state).toBe('completed')
      expect(job.crew).toBe('set')
      expect(validateJob(job), JSON.stringify(validateJob.errors)).toBe(true)
      const p = job.setPlan!.proposal!
      expect(job.setPlan!.by).toBe('rules')
      expect(p.base_version).toBe(v)
      expect(p.add!.length).toBeGreaterThan(0)
      expect(p.add!.every((a) => SET_STEP_KINDS[step].includes(a.kind as string))).toBe(true)
      const items = { ...plan.items }
      p.add!.forEach(({ id, ...it }, i) => { items[id] = { ...it, rank: `a${v}${i}` } as SetItem })
      plan = { ...plan, items }
    }
    expect(Object.keys(plan.items).sort()).toEqual(Object.keys(FESTIVAL.items).sort())
  })

  it("answers a change on the festival with the example proposal, at the set's version", () => {
    const out = mockSetPlan({ step: 'change', base_version: 9, plan: FESTIVAL, words: 'Widen the food lanes' })
    expect(out.proposal!.base_version).toBe(9)
    expect(out.proposal!.set!.food).toEqual({ pitch: 8, aisle: 4 })
    expect(validateProposal(out.proposal), JSON.stringify(validateProposal.errors)).toBe(true)
    const none = mockSetPlan({ step: 'change', base_version: 0, plan: empty(), words: 'Widen the food lanes' })
    expect(none.proposal).toEqual({ base_version: 0, set: {}, add: [], remove: [] })
    expect(none.words).toMatch(/nothing proposed/)
  })

  it('refuses a set_plan without its set, or a change with nothing to change', async () => {
    const { relay } = setup()
    await expect(relay.createJob(request())).rejects.toMatchObject({ error: { code: 'invalid_input' } })
    await expect(relay.createJob(request({ step: 'change', base_version: 0, plan: empty() })))
      .rejects.toMatchObject({ error: { message: 'Say what to change, or send the checks to fix.' } })
  })
})
