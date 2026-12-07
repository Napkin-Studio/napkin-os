// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// WP05 (Brief Maker, lock in two clicks): open questions travel with the brief and never hold the lock; the review
// notes are accepted in one action with one reason (one verdict per flagged part) and then the lock; "Next" skips a
// settled part; locking never asks the shell to save a file; reopen then lock again is the host's v2.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'

let root = new URL('.', import.meta.url)
while (!root.pathname.endsWith('/app/')) root = new URL('..', root)
const html = readFileSync(new URL('templates/brief-maker/index.html', root), 'utf8')

function fn(name: string): string {
  const at = html.indexOf(`function ${name}(`)
  assert.ok(at >= 0, `${name} is in the page`)
  let depth = 0
  for (let i = html.indexOf('{', at); i < html.length; i++) {
    if (html[i] === '{') depth++
    else if (html[i] === '}' && --depth === 0) return html.slice(at, i + 1)
  }
  throw new Error('unbalanced')
}

type Post = { route: string; body: unknown }
function world(opts: { items: (string | { code: string; address?: string; field?: { key: string; label: string } | null; ref?: string })[]; settled?: string[]; openQs?: number; locked?: boolean }) {
  const posts: Post[] = []
  const saves: number[] = []
  const toasts: string[] = []
  const opened: string[] = []
  const items = opts.items.filter((x) => !(opts.settled || []).includes(typeof x === 'string' ? x : x.field?.key || x.ref || ''))
  const reason = /var LOCK_REASON=[^;]*;/.exec(html)![0]
  const ctx: Record<string, unknown> = {
    posts, saves, toasts, opened,
    lockItems: () => items.map((x) => typeof x === 'string'
      ? { code: 'bad_verdict', address: 'x#' + x, field: { key: x, label: x }, ref: x }
      : x),
    docLocked: () => !!opts.locked,
    approveLocked: () => !!opts.locked,
    openQsLeft: () => new Array(opts.openQs || 0).fill({}),
    $: () => ({ disabled: false }),
    toast: (t: string) => toasts.push(t),
    loadChain: () => {},
    hostErrText: () => 'err',
    OSF: () => null,
    phase: 'doc', fieldOf: () => null, goPart: (key: string) => opened.push(key),
    get: () => 'Proj',
    window: { clan: { requestSave: () => saves.push(1) }, napkin: undefined },
    hostPost: (route: string, body: unknown) => { posts.push({ route, body }); return Promise.resolve({ ok: true }) },
  }
  ctx.window.clan.requestSave = () => saves.push(1)
  vm.createContext(ctx)
  vm.runInContext(
    ['var window=this.window;', reason, fn('needsRows'), fn('openQsLine'), fn('nextRow'), fn('openLockRow'), fn('acceptAndLock'), fn('postApprove')].join('\n'),
    ctx,
  )
  return ctx
}

const twelve = Array.from({ length: 12 }, (_, i) => 'part' + i)

test('open questions do not hold the lock and are said on their own line', () => {
  const w = world({ items: [], openQs: 9 })
  assert.equal(w.needsRows().length, 0)
  assert.match(w.openQsLine(), /^9 questions for the client travel with the brief\.$/)
  assert.equal(world({ items: [], openQs: 1 }).openQsLine(), '1 question for the client travels with the brief.')
  assert.equal(world({ items: [], openQs: 3, locked: true }).openQsLine(), '')
})

test('12 review notes and 9 open questions lock in one accept action: 12 verdicts with the reason, then approve', async () => {
  const w = world({ items: twelve, openQs: 9 })
  assert.equal(w.needsRows().length, 12)
  const ok = await w.acceptAndLock('')
  assert.equal(ok, true)
  const verdicts = w.posts.filter((p: Post) => p.route === '/verdict')
  assert.equal(verdicts.length, 12)
  for (const v of verdicts) {
    assert.equal(v.body.polarity, 'good')
    assert.equal(v.body.rationale, 'Marked good as-is by the planner. Review note stays on record.')
  }
  assert.equal(w.posts[w.posts.length - 1].route, '/approve')
  assert.equal(w.posts.filter((p: Post) => p.route === '/approve').length, 1)
  // no route touched the open questions
  assert.ok(!w.posts.some((p: Post) => /open_questions/.test(JSON.stringify(p))))
})

test('a typed reason replaces the default', async () => {
  const w = world({ items: ['a'] })
  await w.acceptAndLock('Client has seen this')
  assert.equal(w.posts[0].body.rationale, 'Client has seen this')
})

test('accept batch sends verdicts only for part-level bad verdict blockers', async () => {
  const w = world({ items: [
    { code: 'bad_verdict', address: 'brief#strategy', field: { key: 'strategy', label: 'Strategy' }, ref: 'strategy' },
    { code: 'open_contest', address: 'brief#selection.contested[source-1]', field: null, ref: 'source-1' },
    { code: 'unverified_finding', address: 'brief#findings[f-2]', field: null, ref: 'f-2' },
  ] })
  await w.acceptAndLock('Checked with the client')
  assert.deepEqual(w.posts.map((p: Post) => p.route), ['/verdict'])
  assert.equal(w.posts[0].body.target, 'strategy')
  assert.equal(w.posts[0].body.rationale, 'Checked with the client')
  assert.match(w.toasts[0], /Resolve the other items above before locking/)
})

test('intake lock list renders no accept control, while the document list can render one', () => {
  const w: Record<string, unknown> & { lockListHtml?: (...a: unknown[]) => string } = { esc: (s: string) => String(s), LOCK_REASON: 'Reason', lkItemHtml: () => '<button></button>' }
  vm.createContext(w)
  vm.runInContext(fn('lockListHtml'), w)
  const row = { code: 'bad_verdict', address: 'brief#x', field: { key: 'x', label: 'X' }, ref: 'x' }
  assert.doesNotMatch(w.lockListHtml([row], false), /lk-accept/)
  assert.match(w.lockListHtml([row], true), /lk-accept/)
  assert.match(fn('renderFromUp'), /lockListHtml\(items, false\)/)
})

test('lock with nothing flagged but open questions is a plain approve', async () => {
  const w = world({ items: [], openQs: 4 })
  await w.acceptAndLock('')
  assert.deepEqual(w.posts.map((p: Post) => p.route), ['/approve'])
})

test('accepting notes after reopening locks the next version', async () => {
  const w = world({ items: ['a'], locked: true })
  await w.acceptAndLock('')
  assert.equal(w.posts[w.posts.length - 1].route, '/approve')
  assert.match(w.posts[w.posts.length - 1].body.rationale, /locked again/)
})

test('a failed verdict stops before the lock', async () => {
  const w = world({ items: ['a', 'b'] })
  w.hostPost = (route: string, body: unknown) => { w.posts.push({ route, body }); return Promise.resolve({ ok: false }) }
  assert.equal(await w.acceptAndLock(''), false)
  assert.deepEqual(w.posts.map((p: Post) => p.route), ['/verdict'])
})

test('Next skips a part that is already settled', () => {
  assert.equal(world({ items: ['a', 'b', 'c'] }).nextRow().field.key, 'a')
  assert.equal(world({ items: ['a', 'b', 'c'], settled: ['a'] }).nextRow().field.key, 'b')
  assert.equal(world({ items: ['a'], settled: ['a'] }).nextRow(), null)
})

test('Next opens the live unresolved part itself', () => {
  const w = world({ items: ['a', 'b', 'c'], settled: ['a'] })
  w.openLockRow(w.nextRow())
  assert.deepEqual(w.opened, ['b'])
})

test('locking asks the shell for no file save', async () => {
  const w = world({ items: [] })
  await w.postApprove(false)
  assert.equal(w.saves.length, 0)
  assert.ok(!/requestSave/.test(html.slice(html.indexOf('function postApprove('), html.indexOf('function postApprove(') + 900)))
  assert.ok(!/saved as/i.test(fn('postApprove')))
})

test('reopen then lock again is a new approve, worded as the second lock (the host makes it v2)', async () => {
  const w = world({ items: [] })
  await w.postApprove(true)
  assert.match(w.posts[0].body.rationale, /locked again/)
  assert.match(fn('renderLockBtn'), /Lock the brief again/)
})

test('the page says what the lock waits for in agency words', () => {
  assert.match(html, /review notes to accept, then lock/)
  assert.match(html, /The agents are still writing\. Lock when they finish\./)
  assert.match(html, /Accept the review notes and lock/)
  assert.match(html, /'Next: '\+headOf/)
  assert.ok(!/Go to the first one/.test(html.replace(/id="lockFirst"[^>]*>Go to the first one/, '')))
})
