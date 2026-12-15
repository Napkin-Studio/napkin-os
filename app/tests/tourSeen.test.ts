// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// What a person has seen, kept on the server (features/guided-tours.clan).

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { higher, memorySeenStore, parseSeen, serverSeenStore } from '../src/tour/seen.ts'

type Call = { url: string; init?: RequestInit }
const fake = (answer: { status: number; body?: unknown } | Error) => {
  const calls: Call[] = []
  const fetcher = async (url: string, init?: RequestInit) => {
    calls.push({ url, init })
    if (answer instanceof Error) throw answer
    return { ok: answer.status >= 200 && answer.status < 300, status: answer.status, json: async () => answer.body }
  }
  return { calls, fetcher }
}

test('the server’s answer is read as it is', () => {
  assert.deepEqual(parseSeen({ on: true, existing: false, seen: { welcome: 'done', 'quick:brief': 'offered' } }),
    { on: true, existing: false, seen: { welcome: 'done', 'quick:brief': 'offered' } })
  assert.equal(parseSeen({ on: true, existing: true, seen: {} }).existing, true)
})

test('anything unexpected is off, and a state we do not know is left out', () => {
  assert.equal(parseSeen(null).on, false)
  assert.equal(parseSeen({ ok: false, error: 'Tours are off on this server.' }).on, false)
  assert.equal(parseSeen({ on: false }).on, false)
  assert.deepEqual(parseSeen({ on: true, existing: false, seen: { welcome: 'bogus', 'quick:deck': 'skipped' } }).seen, { 'quick:deck': 'skipped' })
  assert.equal(parseSeen({ on: true }).existing, true, 'missing means never ambush')
})

test('read: GET at /api/me/tours with the session; a 404 means off', async () => {
  const ok = fake({ status: 200, body: { on: true, existing: false, seen: { welcome: 'skipped' } } })
  const r = await serverSeenStore(undefined, ok.fetcher).read()
  assert.equal(ok.calls[0].url, '/api/me/tours')
  assert.equal(ok.calls[0].init?.credentials, 'same-origin')
  assert.deepEqual(r, { on: true, existing: false, seen: { welcome: 'skipped' } })
  const off = await serverSeenStore('/x', fake({ status: 404, body: { ok: false } }).fetcher).read()
  assert.equal(off.on, false)
  assert.equal((await serverSeenStore('/x', fake({ status: 401 }).fetcher).read()).on, false)
})

test('read: a network error is on:false, never a throw, and nothing automatic follows (existing is true)', async () => {
  const r = await serverSeenStore('/x', fake(new TypeError('offline')).fetcher).read()
  assert.deepEqual(r, { on: false, existing: true, seen: {} })
})

test('mark: POSTs {key, state}; a failure is swallowed', async () => {
  const f = fake({ status: 200, body: {} })
  await serverSeenStore(undefined, f.fetcher).mark('quick:brief', 'done')
  assert.equal(f.calls[0].init?.method, 'POST')
  assert.deepEqual(JSON.parse(String(f.calls[0].init?.body)), { key: 'quick:brief', state: 'done' })
  assert.deepEqual(f.calls[0].init?.headers, { 'content-type': 'application/json' })
  await assert.doesNotReject(serverSeenStore('/x', fake(new Error('down')).fetcher).mark('welcome', 'offered'))
})

test('a state never goes down, in the memory store as on the server', async () => {
  assert.equal(higher('done', 'offered'), 'done')
  assert.equal(higher('skipped', 'offered'), 'skipped')
  assert.equal(higher('offered', 'done'), 'done')
  assert.equal(higher(undefined, 'offered'), 'offered')
  const m = memorySeenStore()
  await m.mark('welcome', 'done')
  await m.mark('welcome', 'offered')
  assert.equal((await m.read()).seen.welcome, 'done')
  assert.deepEqual(m.marks.map(x => x.state), ['done', 'offered'])
})
