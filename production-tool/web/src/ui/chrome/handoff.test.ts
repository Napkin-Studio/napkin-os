// Person handoff in Production's bar (04-handoff-design.md §3, HO10): the banner's words, the first-open rule,
// and the host's handoff routes as ProjectServer calls them (the person is the session's, never named here).
import { describe, expect, it, vi } from 'vitest'
import { ProjectServer, type HandoffEntry } from '../../projects/server'
import { handoffLine, opensFirst } from './handoffModel'

const entry = (over: Partial<HandoffEntry> = {}): HandoffEntry => ({
  state: 'assigned', by: 'human:sam@wk', at: '2026-12-07T10:00:00Z', note: 'Cut for Friday.',
  assignees: [{ who: 'human:keith@wk', state: 'pending', opened_at: null, copies: [] }], decision: 'd_1', ...over,
})
const NOW = new Date('2026-12-09T10:00:00Z')

describe('the banner in Production\'s bar', () => {
  it('says Assigned to Keith · by Sam · 2 days ago, and offers Done to Keith only', () => {
    const people = [{ id: 'keith@wk', name: 'Keith Doyle' }, { id: 'sam@wk', name: 'Sam Byrne' }]
    expect(handoffLine(entry(), { me: 'sam@wk', people, now: NOW })).toEqual({ text: 'Assigned to Keith', sub: 'by Sam · 2 days ago', mine: false })
    expect(handoffLine(entry(), { me: 'keith@wk', now: NOW })?.mine).toBe(true)
  })

  it('is gone after a recall and once complete', () => {
    expect(handoffLine(entry({ state: 'recalled' }))).toBeNull()
    expect(handoffLine(entry({ state: 'completed' }))).toBeNull()
    expect(handoffLine(null)).toBeNull()
  })

  it('an open posts `opened` only for an assignee who has not opened it yet', () => {
    expect(opensFirst(entry(), 'keith@wk')).toBe(true)
    expect(opensFirst(entry(), 'sam@wk')).toBe(false)
    expect(opensFirst(entry({ assignees: [{ who: 'human:keith@wk', state: 'opened', opened_at: 't', copies: [] }] }), 'keith@wk')).toBe(false)
  })
})

describe('the host\'s handoff routes', () => {
  it('reads the entry, takes each step on its own route, and lists who can be picked', async () => {
    const calls: [string, string, string | undefined][] = []
    const fetchFn = vi.fn(async (url: string, init?: { method?: string; body?: BodyInit }) => {
      calls.push([init?.method ?? 'GET', url, init?.body ? String(init.body) : undefined])
      if (url.endsWith('/session')) return new Response(JSON.stringify({ tenant: 't1' }), { status: 200 })
      if (url.endsWith('/people')) return new Response(JSON.stringify({ roster: true, me: 'sam@wk', people: [{ id: 'keith@wk', name: 'Keith', role: 'Creative' }] }), { status: 200 })
      return new Response(JSON.stringify({ handoff: entry() }), { status: 200 })
    })
    const server = new ProjectServer({ host: '/api', signedIn: () => true, fetchFn: fetchFn as unknown as typeof fetch })
    expect((await server.handoff('doc-1'))?.state).toBe('assigned')
    await server.handoffStep('doc-1', 'assign', { to: ['keith@wk'], note: 'Cut for Friday.' })
    await server.handoffStep('doc-1', 'opened')
    expect((await server.people()).people[0].role).toBe('Creative')
    const steps = calls.filter(([, u]) => !u.endsWith('/session')).map(([m, u]) => `${m} ${u}`)
    expect(steps).toEqual([
      'GET /api/t/t1/d/doc-1/handoff',
      'POST /api/t/t1/d/doc-1/handoff/assign',
      'POST /api/t/t1/d/doc-1/handoff/opened',
      'GET /api/t/t1/people',
    ])
    const assign = calls.find(([, u]) => u.endsWith('/assign'))!
    expect(JSON.parse(assign[2]!)).toEqual({ to: ['keith@wk'], note: 'Cut for Friday.' })
  })
})
