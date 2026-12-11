// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A job that ends after its page closed lands on the landing's next read: the
// watcher polls every unsettled job the listing names, through the host, once
// at a time, and leaves alone a job whose poll keeps failing.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { LibraryItem } from '../src/host/types.ts'
import { GIVE_UP_AFTER, OPEN_FRESH_MS, SLOW_AFTER_MS, SLOW_POLL_MS, makeSettler, markOpen, openInOtherTabs, settledRefreshes } from '../src/shell/landing/settle.ts'

const item = (path: string, jobs?: string[]): LibraryItem => ({
  path, app_id: 'ie.napkin.campaign-research', title: path, updated_at: '2026-11-09T06:00:00Z', client: null, run: null,
  ...(jobs ? { jobs } : {}),
})

test('every unsettled job is polled through the host, by its document', async () => {
  const calls: string[] = []
  const s = makeSettler({ settleJob: async (path, job) => { calls.push(`${path} ${job}`) } })
  await s.settle([item('a.clan', ['job_1', 'job_2']), item('b.clan'), item('c.clan', [])])
  assert.deepEqual(calls.sort(), ['a.clan job_1', 'a.clan job_2'])
})

test('a job already being polled is not polled again until it answers', async () => {
  let release: () => void = () => {}
  let n = 0
  const s = makeSettler({ settleJob: () => { n += 1; return new Promise<void>(r => { release = r }) } })
  const first = s.settle([item('a.clan', ['job_1'])])
  await s.settle([item('a.clan', ['job_1'])])  // the next 5 s read, while the first poll waits
  assert.equal(n, 1)
  release()
  await first
  const third = s.settle([item('a.clan', ['job_1'])])  // answered: polled again on the next read
  assert.equal(n, 2)
  release()
  await third
})

test('a job whose poll keeps failing is left alone', async () => {
  let n = 0
  const s = makeSettler({ settleJob: async () => { n += 1; throw new Error('502') } })
  for (let i = 0; i < GIVE_UP_AFTER + 2; i++) await s.settle([item('a.clan', ['job_1'])])
  assert.equal(n, GIVE_UP_AFTER)
})

test('a host with one document at a time settles nothing', async () => {
  await makeSettler({}).settle([item('a.clan', ['job_1'])])
})

test('a tab with a document open polls no job: its page polls its own, and another document\'s is its own page\'s (UAT RT3)', async () => {
  const calls: string[] = []
  const s = makeSettler({ settleJob: async (path, job) => { calls.push(`${path} ${job}`) } }, Date.now, () => new Set())
  await s.settle([item('a.clan', ['job_1']), item('b.clan', ['job_2'])], 'a.clan')
  assert.deepEqual(calls, [], 'the tab on a.clan never polls the tender b.clan another tab is building')
  await s.settle([item('a.clan', ['job_1'])], null)  // back on the desk: nobody else polls it
  assert.deepEqual(calls, ['a.clan job_1'])
})

test('on the desk, a document open in another tab of this browser is left to that tab\'s page (UAT RT3)', async () => {
  const mem = new Map<string, string>()
  const ls = { get length() { return mem.size }, key: (i: number) => [...mem.keys()][i] ?? null, getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v) }, removeItem: (k: string) => { mem.delete(k) }, clear: () => mem.clear() } as Storage
  markOpen('b.clan', 1000, 'tabB', ls)
  markOpen('a.clan', 1000, 'tabA', ls)
  assert.deepEqual([...openInOtherTabs(2000, 'tabA', ls)], ['b.clan'], 'its own tab is not "elsewhere"')
  const calls: string[] = []
  const s = makeSettler({ settleJob: async (path, job) => { calls.push(`${path} ${job}`) } }, () => 2000, () => openInOtherTabs(2000, 'tabA', ls))
  await s.settle([item('b.clan', ['job_2']), item('c.clan', ['job_3'])], null)
  assert.deepEqual(calls, ['c.clan job_3'])
  // a tab that closed without saying so goes stale; one that closed the document says so
  assert.deepEqual([...openInOtherTabs(1000 + OPEN_FRESH_MS + 1, 'tabA', ls)], [])
  markOpen(null, 3000, 'tabB', ls)
  assert.deepEqual([...openInOtherTabs(3000, 'tabA', ls)], [])
})

// features/edit-mode-pushed.clan: a job waiting on a person, or polled for over a minute, is polled
// every 30 s rather than on every 5 s read.
test('a job waiting on a person is polled every 30 s, not on every read', async () => {
  let clock = 0
  let n = 0
  const s = makeSettler({ settleJob: async () => { n += 1; return { ok: true, data: { job: { state: 'needs_input' } } } } }, () => clock)
  const items = [item('a.clan', ['job_1'])]
  for (; clock < SLOW_POLL_MS; clock += 5_000) await s.settle(items)
  assert.equal(n, 1, 'once in its first 30 s')
  await s.settle(items)  // 30 s on
  assert.equal(n, 2)
})

test('a running job is polled on every read for its first minute, then every 30 s', async () => {
  let clock = 0
  let n = 0
  const s = makeSettler({ settleJob: async () => { n += 1; return { ok: true, data: { job: { state: 'running' } } } } }, () => clock)
  const items = [item('a.clan', ['job_1'])]
  for (; clock <= SLOW_AFTER_MS; clock += 5_000) await s.settle(items)
  assert.equal(n, 13, 'every 5 s read, 0 s to 60 s')
  const before = n
  for (; clock < SLOW_AFTER_MS + 5_000 + 2 * SLOW_POLL_MS; clock += 5_000) await s.settle(items)
  assert.equal(n - before, 2, 'then every 30 s')
})

test('a waiting job that moves on is polled on every read again (within its first minute)', async () => {
  let clock = 0
  let state = 'needs_input'
  let n = 0
  const s = makeSettler({ settleJob: async () => { n += 1; return { data: { job: { state } } } } }, () => clock)
  const items = [item('a.clan', ['job_1'])]
  await s.settle(items)
  state = 'running'
  clock = SLOW_POLL_MS
  await s.settle(items)
  clock += 5_000
  await s.settle(items)
  assert.equal(n, 3)
})

test('giving up still counts failures, not the backoff', async () => {
  let clock = 0
  let n = 0
  const s = makeSettler({ settleJob: async () => { n += 1; throw new Error('502') } }, () => clock)
  for (let i = 0; i < GIVE_UP_AFTER + 2; i++, clock += 5_000) await s.settle([item('a.clan', ['job_1'])])
  assert.equal(n, GIVE_UP_AFTER)
})

// features/catalog-push: only Production says a job settled; the event refreshes its items, never a middleware poll.
test('napkin-job-settled reads the listing again for a Production project, or one the listing does not know', () => {
  const prod: LibraryItem = { ...item('p.clan'), app_id: 'ie.napkin.production' }
  const list = [prod, item('a.clan', ['job_1'])]
  assert.equal(settledRefreshes(list, { doc: 'p.clan', job: 'j' }), true)
  assert.equal(settledRefreshes(list, { doc: 'new.clan', job: 'j' }), true, 'not listed yet')
  assert.equal(settledRefreshes(list, { doc: 'a.clan', job: 'job_1' }), false, 'a middleware job is the poll\'s')
  assert.equal(settledRefreshes(null, { doc: 'p.clan', job: 'j' }), true)
})
