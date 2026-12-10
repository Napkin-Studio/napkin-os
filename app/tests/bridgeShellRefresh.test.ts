// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// When the shell changes the document outside the app (Continue in > Link, a
// client's answer, a suggestion settled), it posts `clan:dataupdated` to the
// frame. The bridge reads the document again (GET /data) into the page's copy
// before it tells the app, as it does after a middleware change. Before, the
// event came with the old copy: a brief linked to a research showed no
// Rewrite offer until it was reopened (UAT 2026-12-10;
// features/shell-change-refreshes-page.clan).

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

function appRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  while (!existsSync(join(dir, 'src', 'shell', 'bridge'))) dir = dirname(dir)
  return dir
}
const src = readFileSync(join(appRoot(), 'src/shell/bridge/structuredEditBridge.js'), 'utf8').replace(/^(\/\/[^\n]*\n)+/, '')

type Ev = { type: string; detail?: { source?: string; version?: string } }

/** A frame with the bridge in it; `answer` is what GET /data gives (an object, or 'fail' for a refused read). */
function frame(data: Record<string, unknown>, answer: Record<string, unknown> | 'fail' | 'reject') {
  const events: Ev[] = []
  const seenAt: unknown[] = []   // the page's data as each event fires
  const listeners: Record<string, ((e: unknown) => void)[]> = {}
  const parent = { postMessage: () => {} }
  const win: Record<string, unknown> & { __CLAN__: { data: unknown } } = {
    __CLAN__: { data },
    parent,
    navigator: { userAgent: 'test' },
    addEventListener: (t: string, fn: (e: unknown) => void) => { (listeners[t] ??= []).push(fn) },
    removeEventListener: () => {},
    dispatchEvent: (e: Ev) => { events.push(e); seenAt.push(win.__CLAN__.data); return true },
  }
  const reads: string[] = []
  const fetch = (url: string) => {
    reads.push(url)
    if (!url.endsWith('/data')) return Promise.resolve({ ok: true, json: () => Promise.resolve({}) })
    if (answer === 'reject') return Promise.reject(new Error('offline'))
    if (answer === 'fail') return Promise.resolve({ ok: false, json: () => Promise.resolve({ error: 'no document is open' }) })
    return Promise.resolve({ ok: true, json: () => Promise.resolve(answer) })
  }
  const doc = { documentElement: { setAttribute() {}, style: {}, outerHTML: '' }, querySelectorAll: () => [] }
  class CE { type: string; detail: unknown; constructor(t: string, o?: { detail?: unknown }) { this.type = t; this.detail = o?.detail } }
  class MO { observe() {} disconnect() {} }
  new Function('window', 'document', 'CustomEvent', 'MutationObserver', 'setInterval', 'setTimeout', 'clearTimeout', 'fetch', src)(
    win, doc, CE, MO, () => 0, () => 0, () => {}, fetch)
  const fromShell = async (source: unknown = parent) => {
    for (const fn of listeners.message ?? []) fn({ source, data: { type: 'clan:dataupdated', source: 'shell' } })
    for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r))
  }
  return { win, events, seenAt, reads, fromShell }
}

test("the shell's change reaches the page's copy before the app is told", async () => {
  const now = { id: 'doc-1', revision: 'r', version: 'v2', data: { title: 'Brief', upstream: { 'doc-research': { title: 'Research' } } }, edits: {} }
  const f = frame({ title: 'Brief' }, now)
  await f.fromShell()
  assert.ok(f.reads.some(u => u.endsWith('/data')), 'the bridge read the document again')
  const fired = f.events.filter(e => e.type === 'clan:dataupdated')
  assert.equal(fired.length, 1, 'one event')
  assert.equal(fired[0].detail?.source, 'shell')
  assert.equal(fired[0].detail?.version, 'v2')
  assert.deepEqual(f.seenAt[f.events.indexOf(fired[0])], now.data, 'the app redraws from the document as it now stands')
  assert.deepEqual(f.win.__CLAN__.data, now.data)
})

test('a read that fails still tells the app, and keeps the copy it had', async () => {
  for (const answer of ['fail', 'reject'] as const) {
    const was = { title: 'Brief' }
    const f = frame(was, answer)
    await f.fromShell()
    const fired = f.events.filter(e => e.type === 'clan:dataupdated')
    assert.equal(fired.length, 1, `${answer}: one event, as before`)
    assert.equal(fired[0].detail?.source, 'shell')
    assert.equal(f.win.__CLAN__.data, was, `${answer}: the page's copy is untouched`)
  }
})

test('a message from anyone but the shell is ignored', async () => {
  const f = frame({ title: 'Brief' }, { data: { title: 'Other' }, version: 'v9' })
  const updates = () => f.events.filter(e => e.type === 'clan:dataupdated').length
  await f.fromShell({ postMessage: () => {} })   // another frame, not window.parent
  assert.equal(updates(), 0)
  assert.ok(!f.reads.some(u => u.endsWith('/data')))
})
