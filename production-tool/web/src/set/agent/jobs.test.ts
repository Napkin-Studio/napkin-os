import { describe, expect, it, vi } from 'vitest'
import type { DocJob, SetPlanInput } from '../../contracts/types'
import type { DocumentStore } from '../../doc/types'
import { purposeNode, purposeOf, purposeWords } from '../../model/purpose'
import { CAST, MAKER_OF, whoIsWorking } from '../../ui/agents/cast'
import { askSetAgent, deliverSetPlan, waitingCount, type RunnerLike } from './jobs'

const input: SetPlanInput = { step: 'site', base_version: 3, plan: { site: { w: 300, d: 220 }, items: {} }, words: 'A festival' }

/** A runner that records the submit and lets the test say what the job did. */
function fakeRunner() {
  const subs = new Set<() => void>()
  const live = new Map<string, { state: DocJob['state'] }>()
  let jobId = ''
  const runner: RunnerLike = {
    submit: vi.fn(async (_op, _input, _parents, _purpose, id) => { jobId = id!; return id! }),
    subscribe: (fn: () => void) => { subs.add(fn); return () => subs.delete(fn) },
    cancel: vi.fn(async () => {}),
    liveInfo: (id: string) => live.get(id),
  } as unknown as RunnerLike
  const set = (state: DocJob['state']) => { live.set(jobId, { state }); for (const f of subs) f() }
  return { runner, id: () => jobId, set }
}
const doc = (error?: string) => ({ get: () => ({ jobs: error ? { any: { error: { message: error } } } : {} }) }) as unknown as DocumentStore

describe('one round through the runner', () => {
  it('sends set_plan for the set and hands the landed answer back', async () => {
    const f = fakeRunner()
    const p = askSetAgent(f.runner, doc(), 'set_1', input)
    await Promise.resolve()
    expect(f.runner.submit).toHaveBeenCalledWith('set_plan', { setPlan: input }, [], { for: 'set_plan', setId: 'set_1' }, f.id())
    expect(waitingCount()).toBe(1)
    expect(deliverSetPlan({ jobId: f.id(), setPlan: { words: 'Paths first.', by: 'rules', proposal: { base_version: 3, add: [] } } })).toBe(true)
    await expect(p).resolves.toMatchObject({ words: 'Paths first.' })
    expect(waitingCount()).toBe(0)
    expect(deliverSetPlan({ jobId: f.id() })).toBe(false)
  })
  it('a failed job rejects with its message; Stop cancels the job at the relay', async () => {
    const f = fakeRunner()
    const failing = askSetAgent(f.runner, { get: () => ({ jobs: {} }) } as unknown as DocumentStore, 'set_1', input)
    await Promise.resolve()
    f.set('failed')
    await expect(failing).rejects.toThrow('The Set agent could not answer.')
    // its error code goes with it: a call that ran out of time is asked again in parts (loop.ts)
    const t = fakeRunner()
    const late = askSetAgent(t.runner, { get: () => ({ jobs: { [t.id()]: { error: { code: 'timeout', message: 'Ran out of time.' } } } }) } as unknown as DocumentStore, 'set_1', input)
    await Promise.resolve()
    t.set('failed')
    await expect(late).rejects.toMatchObject({ code: 'timeout', message: 'Ran out of time.' })
    const g = fakeRunner()
    const ctl = new AbortController()
    const stopped = askSetAgent(g.runner, doc(), 'set_1', input, ctl.signal)
    await Promise.resolve()
    ctl.abort()
    await expect(stopped).rejects.toThrow('Stopped')
    expect(g.runner.cancel).toHaveBeenCalledWith(g.id())
    expect(waitingCount()).toBe(0)
  })
})

describe('set_plan in the job model', () => {
  it('its purpose runs on the set node and comes back from the document', () => {
    const p = { for: 'set_plan' as const, setId: 'set_9' }
    expect(purposeWords(p)).toBe('set_plan')
    const node = purposeNode({} as never, p, 'job_x')
    expect(node).toEqual({ kind: 'set', id: 'set_9' })
    expect(purposeOf({ purpose: 'set_plan', node, inputs: [] })).toEqual(p)
  })
  it('the Set agent signs it (owner O5), with its own figure', () => {
    expect(MAKER_OF.set_plan).toBe('set')
    expect(CAST.set.given).toBe('Set agent')
    expect(whoIsWorking({ op: 'set_plan' }, 'submitted', { for: 'set_plan', setId: 's' })).toEqual({ agent: 'set', state: 'working', line: 'The Set agent is planning the set' })
  })
})
