// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Two people on one field (features/multi-user-sync.clan, the field picker): the edit bridge sends what the page read, a
// reply that held a second version is not merged into the page's copy (the page reads the document again instead), a page
// that follows remote writes reads the document when the shell says it changed (baseline C1: stale 6/6), and the shell
// tells the frame once per burst of writes to its own document only.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { followRemoteWrites } from '../src/shell/followRemote'

function appRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  while (!existsSync(join(dir, 'src', 'shell', 'bridge'))) dir = dirname(dir)
  return dir
}
const src = readFileSync(join(appRoot(), 'src/shell/bridge/structuredEditBridge.js'), 'utf8').replace(/^(\/\/[^\n]*\n)+/, '')
const flush = () => new Promise(r => setTimeout(r, 0))

type Reply = Record<string, unknown>
function frame(data: Record<string, unknown>, opts: { reply?: Reply; now?: Record<string, unknown> } = {}) {
  const events: { type: string; detail: unknown }[] = []
  const onMessage: ((e: { source: unknown; data: unknown }) => void)[] = []
  const parent = { postMessage: () => {} }
  const win: Record<string, unknown> = {
    __CLAN__: { data },
    parent,
    navigator: { userAgent: 'test' },
    addEventListener: (t: string, f: (e: { source: unknown; data: unknown }) => void) => { if (t === 'message') onMessage.push(f) },
    removeEventListener: () => {},
    dispatchEvent: (e: { type: string; detail: unknown }) => { events.push(e); return true },
  }
  const bodies: Record<string, unknown>[] = []
  const reads: string[] = []
  const fetch = (url: string, init?: { body?: string }) => {
    if (url.endsWith('/patch-data') && init?.body) bodies.push(JSON.parse(init.body))
    if (url.endsWith('/document-now')) {
      reads.push(url)
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ id: 'doc_1', version: 'v_9', data: opts.now ?? {} }) })
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve(url.endsWith('/patch-data') ? (opts.reply ?? { ok: true }) : {}) })
  }
  const doc = { documentElement: { setAttribute() {}, style: {}, outerHTML: '' }, querySelectorAll: () => [] }
  class CE { type: string; detail: unknown; constructor(t: string, o?: { detail?: unknown }) { this.type = t; this.detail = o?.detail } }
  class MO { observe() {} disconnect() {} }
  new Function('window', 'document', 'CustomEvent', 'MutationObserver', 'setInterval', 'setTimeout', 'clearTimeout', 'fetch', src)(
    win, doc, CE, MO, () => 0, () => 0, () => {}, fetch)
  const post = (m: unknown) => onMessage.forEach(f => f({ source: parent, data: m }))
  return {
    win, events, bodies, reads, post,
    clan: win.clan as { patchData: (p: unknown, v?: unknown, o?: unknown) => Promise<Reply>; followRemote: (on?: boolean) => void },
    data: () => (win.__CLAN__ as { data: Record<string, unknown> }).data,
  }
}

test('patchData sends what the page read, when the page gives it, and nothing new when it does not', async () => {
  const f = frame({ insight: 'Base' })
  await f.clan.patchData('insight', 'Mine', { actor: 'human', read: { insight: 'Base' } })
  assert.deepEqual(f.bodies[0].read, { insight: 'Base' })
  await f.clan.patchData('insight', 'Again', { actor: 'human' })
  assert.equal(f.bodies[1].read, undefined, 'an old page sends no read-set, as before')
  await f.clan.patchData('insight', 'Bad', { read: ['not', 'an', 'object'] })
  assert.equal(f.bodies[2].read, undefined)
})

test('a save held as a second version is not merged into the page: the page reads the document again and hears it', async () => {
  const f = frame({ insight: 'Base' }, {
    reply: { ok: true, applied: false, contested: ['insight'], contests: ['ct_1'] },
    now: { insight: 'Strat’s', selection: { contested: [{ id: 'ct_1', kind: 'field', key: 'insight', status: 'open', values: [] }] } },
  })
  const res = await f.clan.patchData('insight', 'Creative’s', { read: { insight: 'Base' } })
  assert.equal(res.applied, false)
  assert.equal(f.data().insight, 'Strat’s', 'what the host holds, not the words it held back')
  assert.equal(f.reads.length, 1)
  const contested = f.events.find(e => e.type === 'clan:contested')
  assert.deepEqual(contested?.detail, { paths: ['insight'], contests: ['ct_1'], applied: false })
  assert.ok(f.events.some(e => e.type === 'clan:dataupdated' && (e.detail as { source?: string }).source === 'contested'))
})

test('the path form with append_keys appends on the page as the host does (dismissed_proposals)', async () => {
  const f = frame({ dismissed_proposals: ['d_other_tab'] })
  await f.clan.patchData('dismissed_proposals', ['d_mine'], { append_keys: ['dismissed_proposals'] })
  assert.deepEqual(f.bodies[0].append_keys, ['dismissed_proposals'])
  assert.deepEqual(f.data().dismissed_proposals, ['d_other_tab', 'd_mine'])
})

test('a page that follows remote writes reads the document when the shell says so; any other page does not', async () => {
  const quiet = frame({ insight: 'Old' }, { now: { insight: 'New' } })
  quiet.post({ type: 'clan:remote-data' })
  await flush()
  assert.equal(quiet.reads.length, 0, 'off unless the page asks')
  assert.equal(quiet.data().insight, 'Old')

  const brief = frame({ insight: 'Old' }, { now: { insight: 'New from a colleague' } })
  brief.clan.followRemote(true)
  brief.post({ type: 'clan:remote-data' })
  await flush(); await flush()
  assert.equal(brief.reads.length, 1)
  assert.equal(brief.data().insight, 'New from a colleague')
  const up = brief.events.filter(e => e.type === 'clan:dataupdated')
  assert.deepEqual(up[up.length - 1].detail, { source: 'remote', version: 'v_9' })
})

test('the shell tells the frame once per burst of writes, and only for its own document', async () => {
  let handler: ((p: { path?: unknown } | null) => void) | null = null
  let off = 0
  const on = (_e: 'clan-data-changed', cb: (p: { path?: unknown } | null) => void) => { handler = cb; return Promise.resolve(() => { off++ }) }
  let told = 0
  const stop = followRemoteWrites(on, 'docs/brief.clan', () => { told++ }, 5)
  handler!({ path: 'docs/other.clan' })
  handler!({ path: 'docs/brief.clan' })
  handler!({ path: 'docs/brief.clan' })
  handler!({ path: 'docs/brief.clan' })
  await new Promise(r => setTimeout(r, 20))
  assert.equal(told, 1, 'a burst is one read')
  handler!({ path: 'docs/brief.clan' })
  stop()
  await new Promise(r => setTimeout(r, 20))
  assert.equal(told, 1, 'nothing after it stops')
  await flush()
  assert.equal(off, 1)
})
