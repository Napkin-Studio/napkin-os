// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Push instead of polling, the shell's side (features/catalog-push). The stream reads as live only once it is open
// and the server's hello says `{"push": true}`; a server without push, or with it off, leaves every consumer
// polling as before. Live, the landing polls every 60 s and reads on the events; `resync` and a
// reconnect read everything; side reads follow only events that touch the open document; a Brand Clan's change
// reaches only the pages of its client.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { HostEvents, LibraryItem } from '../src/host/types.ts'
import { httpHost } from '../src/host/http.ts'
import { followStream, type StreamHost } from '../src/shell/stream.ts'
import { followLanding, leanRead, pollEvery, POLL_MS, PUSH_POLL_MS, somethingRuns } from '../src/shell/landing/push.ts'
import { REREAD_MS, watchSideReads, type Reread } from '../src/components/sideReads.ts'
import { BRAND_CHANGED, brandChangedFor } from '../src/shell/brandChanged.ts'

// ── a fake stream host ───────────────────────────────────────────────────────

type Handler = (p: unknown) => void
function fakeHost() {
  const handlers = new Map<string, Set<Handler>>()
  const watchers = new Set<(live: boolean) => void>()
  const h: StreamHost = {
    on: async (event, f) => {
      const set = handlers.get(event) ?? new Set()
      handlers.set(event, set)
      set.add(f as Handler)
      return () => { set.delete(f as Handler) }
    },
    onStream: async cb => { watchers.add(cb); cb(false); return () => { watchers.delete(cb) } },
  }
  const emit = <K extends keyof HostEvents>(event: K, payload: HostEvents[K]) => handlers.get(event)?.forEach(f => f(payload))
  const live = (l: boolean) => watchers.forEach(w => w(l))
  const listening = () => [...handlers.values()].reduce((n, s) => n + s.size, 0) + watchers.size
  return { h, emit, live, listening }
}
const tick = () => new Promise(r => setTimeout(r, 0))

// ── http.ts: onStream ────────────────────────────────────────────────────────

class FakeES {
  static last: FakeES | null = null
  listeners = new Map<string, Set<(e: unknown) => void>>()
  constructor(public url: string) { FakeES.last = this }
  addEventListener(name: string, f: (e: unknown) => void) { (this.listeners.get(name) ?? this.listeners.set(name, new Set()).get(name)!).add(f) }
  removeEventListener(name: string, f: (e: unknown) => void) { this.listeners.get(name)?.delete(f) }
  fire(name: string, e: Record<string, unknown> = {}) { this.listeners.get(name)?.forEach(f => f({ type: name, data: 'null', lastEventId: '', ...e })) }
}

test('the http stream is live only while open and once the server\'s hello says it pushes; a hello without push never is', async () => {
  ;(globalThis as Record<string, unknown>).EventSource = FakeES
  globalThis.fetch = (async (input: string | URL) => {
    if (String(input) === '/api/session') return new Response(JSON.stringify({ tenant: 't1', sandbox_origin: null, quota: { used: 0, cap: 1 } }))
    throw new Error(`unexpected ${input}`)
  }) as typeof fetch
  const said: boolean[] = []
  const off = await httpHost.onStream!(l => said.push(l))
  const es = FakeES.last!
  assert.equal(es.url, '/api/t/t1/events')
  assert.deepEqual(said, [false], 'told at once')
  const got: unknown[] = []
  await httpHost.on('clan-library-changed', p => got.push(p))
  es.fire('open')
  es.fire('clan-data-changed', { data: JSON.stringify({ path: 'a' }), lastEventId: 'b0ot.2' })
  assert.deepEqual(said, [false], 'open, no hello (today\'s server): still polling')
  es.fire('hello', { data: '{}', lastEventId: 'b0ot.2' })
  assert.deepEqual(said, [false], 'a hello with push off: still polling')
  es.fire('hello', { data: JSON.stringify({ push: true }), lastEventId: 'b0ot.2' })
  assert.deepEqual(said, [false, true])
  es.fire('clan-library-changed', { data: JSON.stringify({ seq: 3, gen: 9, docs: ['a.clan'] }), lastEventId: 'b0ot.3' })
  assert.deepEqual(got, [{ seq: 3, gen: 9, docs: ['a.clan'] }])
  es.fire('hello', { data: JSON.stringify({ push: false }), lastEventId: 'b0ot.3' })
  assert.deepEqual(said, [false, true, false], 'the server turned push off')
  es.fire('hello', { data: JSON.stringify({ push: true }), lastEventId: 'b0ot.3' })
  es.fire('error')
  assert.deepEqual(said, [false, true, false, true, false], 'a drop')
  es.fire('open')
  assert.deepEqual(said, [false, true, false, true, false], 'reconnected, not yet greeted')
  es.fire('hello', { data: JSON.stringify({ push: true }), lastEventId: 'b0ot.3' })
  assert.deepEqual(said, [false, true, false, true, false, true])
  off()
  es.fire('error')
  assert.equal(said.length, 6, 'stopped')
})

// ── stream.ts: followStream ──────────────────────────────────────────────────

test('followStream says when the stream is back after a drop, not when it first goes live', async () => {
  const f = fakeHost()
  const said: string[] = []
  const stop = followStream(f.h, {}, { live: l => said.push(String(l)), back: () => said.push('back') })
  await tick()
  f.live(true); f.live(true); f.live(false); f.live(true)
  assert.deepEqual(said, ['true', 'false', 'true', 'back'])
  stop()
  assert.equal(f.listening(), 0)
})

test('a host without a stream, or one that refuses, is simply not followed', async () => {
  const stop = followStream({}, { resync: () => {} })
  stop()
  const refusing: StreamHost = { on: () => Promise.reject(new Error('no')), onStream: () => Promise.reject(new TypeError('not a function')) }
  const stop2 = followStream(refusing, { resync: () => {} }, { live: () => assert.fail('never live') })
  await tick()
  stop2()
})

// ── the landing ──────────────────────────────────────────────────────────────

test('the landing polls every 5 s, and every 60 s only while the stream pushes and nothing runs', () => {
  assert.equal(POLL_MS, 5000)
  assert.equal(PUSH_POLL_MS, 60_000)
  assert.equal(pollEvery(false), POLL_MS)
  assert.equal(pollEvery(true), PUSH_POLL_MS)
  assert.equal(pollEvery(true, true), POLL_MS, 'a run or a job keeps the 5 s poll')
  assert.equal(pollEvery(false, true), POLL_MS)
})

test('something runs while a run works or waits, or a job is not settled', () => {
  const it = (over: Partial<LibraryItem>): LibraryItem => ({ path: 'a', app_id: null, title: 'a', updated_at: 't', client: null, run: null, ...over })
  const run = (state: 'idle' | 'working' | 'waiting' | 'failed' | 'done') => ({ state, label: '' })
  assert.equal(somethingRuns(null), false)
  assert.equal(somethingRuns([it({}), it({ run: run('idle') }), it({ run: run('done') }), it({ run: run('failed') }), it({ jobs: [] })]), false)
  assert.equal(somethingRuns([it({}), it({ run: run('working') })]), true)
  assert.equal(somethingRuns([it({ run: run('waiting') })]), true)
  assert.equal(somethingRuns([it({ jobs: ['job_1'] })]), true)
})

test('in a document the reads leave /apps and /clients out only while the stream pushes their changes', () => {
  const kept = [{ id: 'cli_1', name: 'A', initials: 'A', material: 'pearl', owner: 'o', created_at: 't' }]
  assert.deepEqual(leanRead(true, true, kept), { skipAppsClients: true, clients: kept })
  assert.equal(leanRead(true, false, kept), undefined, 'no push: as before')
  assert.equal(leanRead(false, true, kept), undefined, 'on the home')
  assert.equal(leanRead(true, true, null), undefined, 'nothing read yet')
})

const prod: LibraryItem = { path: 'p.clan', app_id: 'ie.napkin.production', title: 'P', updated_at: 't', client: null, run: null }
const brief: LibraryItem = { ...prod, path: 'b.clan', app_id: 'ie.napkin.brief-maker' }

function landing(shown = true) {
  const f = fakeHost()
  const did: string[] = []
  const stop = followLanding(f.h, {
    library: () => did.push('library'),
    whole: () => did.push('whole'),
    live: l => did.push(`live:${l}`),
    items: () => [prod, brief],
    shown: () => shown,
  })
  return { ...f, did, stop }
}

test('the landing reads the library on clan-library-changed, and everything on apps-changed, clients-changed and resync', async () => {
  const l = landing()
  await tick()
  l.emit('clan-library-changed', { seq: 1, gen: 1, docs: ['b.clan'] })
  l.emit('apps-changed', {})
  l.emit('clients-changed', {})
  l.emit('resync', {})
  assert.deepEqual(l.did, ['library', 'whole', 'whole', 'whole'])
  l.stop()
  l.emit('resync', {})
  assert.equal(l.did.length, 4)
})

test('a reconnect reads everything (what it missed); going live the first time does not', async () => {
  const l = landing()
  await tick()
  l.live(true)
  l.live(false)
  l.live(true)
  assert.deepEqual(l.did, ['live:true', 'live:false', 'live:true', 'whole'])
})

test('napkin-job-settled reads the listing for a Production project only', async () => {
  const l = landing()
  await tick()
  l.emit('napkin-job-settled', { doc: 'b.clan', job: 'j' })
  assert.deepEqual(l.did, [], 'a brief\'s job is the middleware poll\'s')
  l.emit('napkin-job-settled', { doc: 'p.clan', job: 'j' })
  assert.deepEqual(l.did, ['library'])
})

test('a hidden page reads on resync, and leaves the rest to its wake', async () => {
  const l = landing(false)
  await tick()
  l.emit('clan-library-changed', { seq: 1, gen: 1, docs: ['b.clan'] })
  l.emit('apps-changed', {})
  l.emit('resync', {})
  assert.deepEqual(l.did, ['whole'])
})

// ── side reads ───────────────────────────────────────────────────────────────

test('side reads: pushed changes within 300 ms read once, links and targets as each event says; resync and a reconnect read all', async () => {
  const f = fakeHost()
  const reads: Reread[] = []
  const stop = watchSideReads(f.h, docs => ({ links: !!docs?.some(d => d !== 'mine.clan'), targets: !!docs?.includes('kit.clan') }), r => reads.push(r))
  await tick()
  const wait = () => new Promise(r => setTimeout(r, REREAD_MS + 50))
  f.emit('clan-library-changed', { seq: 1, gen: 1, docs: ['mine.clan'] })
  await wait()
  assert.deepEqual(reads, [], 'its own write alone')
  f.emit('clan-library-changed', { seq: 2, gen: 2, docs: ['brief.clan'] })
  f.emit('clan-library-changed', { seq: 3, gen: 3, docs: ['other.clan'] })
  await wait()
  assert.deepEqual(reads, [{ links: true, targets: false }], 'a burst reads once; a brief made from it reads its links')
  f.emit('clan-library-changed', { seq: 4, gen: 4, docs: ['kit.clan'] })
  await wait()
  assert.deepEqual(reads[1], { links: true, targets: true })
  f.emit('resync', {})
  await wait()
  f.live(true); f.live(false); f.live(true)
  await wait()
  assert.deepEqual(reads.slice(2), [{ links: true, targets: true }, { links: true, targets: true }])
  f.emit('resync', {})
  stop()
  await wait()
  assert.equal(reads.length, 4, 'stopped: a change still gathering is dropped')
})

// ── the Brand chip ───────────────────────────────────────────────────────────

test('a Brand Clan change reaches pages of its own client, or every page when it has no client; the message says nothing', () => {
  const e = (client: string | null) => ({ client, document_id: 'bc', kit_version: 4 })
  assert.equal(brandChangedFor(e('cli_1'), 'cli_1'), true)
  assert.equal(brandChangedFor(e('cli_1'), 'cli_2'), false, 'another client\'s page hears nothing')
  assert.equal(brandChangedFor(e('cli_1'), null), false, 'a page with no client hears only client-less kits')
  assert.equal(brandChangedFor(e(null), 'cli_2'), true)
  assert.equal(brandChangedFor(e(null), null), true)
  assert.equal(brandChangedFor({ ...e(null), client: '' as unknown as null }, 'cli_2'), true)
  assert.equal(brandChangedFor(null, 'cli_1'), false)
  assert.deepEqual(BRAND_CHANGED, { type: 'clan:brand-changed' })
})
