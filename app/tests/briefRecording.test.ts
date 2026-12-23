// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Brief Maker, a recording (features/brief-audio.clan): it is listened to without holding other files, its words are
// shown to look at and correct, every refusal leaves a box to type in, and a draft never starts on a recording
// nobody has read.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'

let root = new URL('.', import.meta.url)
while (!root.pathname.endsWith('/app/')) root = new URL('..', root)
const html = readFileSync(new URL('templates/brief-maker/index.html', root), 'utf8')
const between = (a: string, b: string) => {
  const i = html.indexOf(a)
  assert.ok(i >= 0, a)
  return html.slice(i, html.indexOf(b, i))
}
const block = between('  // ---------- a recording: listened to once', '  // Files dropped anywhere on the page')
const first = between('  function tapesFirst(', "  $('genBtn').addEventListener('click',function(){ draftNow(")

type Asset = { type?: string; name: string; label?: string }
type Answer = Record<string, unknown>

function world(assets: Asset[], answers: Answer[]) {
  const calls: { method: string; url: string }[] = []
  const posts: { route: string; body: unknown }[] = []
  const drafts: unknown[] = []
  const status = { textContent: '' }
  let timers: (() => void)[] = []
  const ctx: Record<string, unknown> = {
    data: () => ({ reference_assets: assets }), arr: (x: unknown) => (Array.isArray(x) ? x : []), clanScheme: 'clan://localhost',
    esc: (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`), assetUrl: (n: string) => n, phase: 'intake',
    docLocked: () => false, upMaterials: () => [], toast() {}, hostErrText: () => 'No.', $: () => status, STARTING: false,
    draftNow: (p: unknown) => drafts.push(p),
    Audio: class { duration = 125.2; onloadedmetadata?: () => void; removeAttribute() {} set src(_: string) { queueMicrotask(() => this.onloadedmetadata?.()) } },
    fetch: (url: string, o: { method: string }) => { calls.push({ method: o.method, url }); const v = answers.shift(); return Promise.resolve(v ? { status: 200, json: () => Promise.resolve(v) } : { status: 404, json: () => Promise.resolve({ ok: false }) }) },
    hostPost: (route: string, body: { text: string }) => { posts.push({ route, body }); return Promise.resolve({ ok: true, text: body.text, about: { by: 'person' } }) },
    setTimeout: (f: () => void, ms: number) => { if (ms < 8000) timers.push(f); return 0 }, clearTimeout() {},
  }
  vm.createContext(ctx)
  vm.runInContext(`${block}\n${first}\nrenderRecs=function(){};`, ctx)
  const run = (src: string) => vm.runInContext(src, ctx)
  const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r)) }
  return { run, calls, posts, drafts, status, settle, tick: async () => { const t = timers; timers = []; t.forEach(f => f()); await settle() } }
}
const TAPE = { type: 'audio', name: 'audio-1.mp3', label: 'client call.mp3' }
const heard = { ok: true, state: 'heard', text: 'Speaker 1: Larkmore on a Tuesday.', about: { seconds: 125.2, speakers: 2, check: ['Larkmore'] } }

test('a recording is started, asked about, then shows how long it is, how many people and the names to check', async () => {
  const w = world([TAPE], [{ ok: true, state: 'listening', poll_s: 2 }, heard])
  w.run(`listen('audio-1.mp3')`)
  const live = w.run(`recHtml(tapes()[0], REC['audio-1.mp3'], false)`) as string
  assert.match(live, /Listening…/)
  assert.match(live, /Sent to ElevenLabs to be written down/)
  await w.settle()
  assert.deepEqual(w.calls[0], { method: 'POST', url: 'clan://localhost/hear-asset?name=audio-1.mp3&try=1&seconds=125.2' })
  await w.tick()
  assert.equal(w.calls[1]!.method, 'GET')
  const done = w.run(`recHtml(tapes()[0], REC['audio-1.mp3'], false)`) as string
  assert.match(done, /Read: 2 min 5 s, 2 people/)
  assert.match(done, /Check this name:.*Larkmore/)
  assert.equal(w.calls.length, 2, 'nothing more is asked once it is read')
})

test('a refusal, and a studio that cannot listen, say so and leave a box to type in', async () => {
  const w = world([TAPE], [{ ok: true, state: 'refused', message: 'This recording is longer than 1 hour.' }])
  w.run(`listen('audio-1.mp3')`); await w.settle()
  const no = w.run(`recHtml(tapes()[0], REC['audio-1.mp3'], false)`) as string
  assert.match(no, /longer than 1 hour/)
  assert.match(no, /<textarea/)
  assert.match(no, /Try again/)
  w.run(`listen('audio-1.mp3')`); await w.settle()   // the host has no such route: 404
  const off = w.run(`recHtml(tapes()[0], REC['audio-1.mp3'], false)`) as string
  assert.match(off, /not set up here/)
  assert.match(off, /<textarea/)
  assert.doesNotMatch(off, /Try again/)
  assert.match(w.calls[1]!.url, /try=2/, 'another try is another job')
})

test('what a person types is kept, and an answer that comes later does not replace it', async () => {
  const w = world([TAPE], [{ ok: true, state: 'listening', poll_s: 1 }, heard])
  w.run(`listen('audio-1.mp3')`); await w.settle()
  await (w.run(`saveWords('audio-1.mp3', 'My words')`) as Promise<unknown>)
  assert.deepEqual(JSON.parse(JSON.stringify(w.posts[0])), { route: '/set-asset-text?name=audio-1.mp3', body: { text: 'My words' } })
  await w.tick()
  assert.equal(w.run(`REC['audio-1.mp3'].text`), 'My words')
})

test('a draft does not start on a recording nobody has read; with other material the person may go on', async () => {
  const w = world([TAPE], [{ ok: true, state: 'listening', poll_s: 1 }])
  w.run(`listen('audio-1.mp3')`); await w.settle()
  assert.equal(w.run(`tapesFirst('', '', false)`), true)
  assert.match(w.status.textContent, /Still listening to client call\.mp3/)
  assert.equal(w.run(`tapesFirst('', '', false)`), true, 'a recording alone is never drafted from unread')
  assert.equal(w.run(`tapesFirst('Write it', 'Write it', false)`), true, 'said once')
  assert.equal(w.run(`tapesFirst('Write it', 'Write it', false)`), false, 'then the person decides')
  w.run(`REC['audio-1.mp3']={state:'refused'}`)
  assert.equal(w.run(`tapesFirst('', '', false)`), true)
  assert.match(w.status.textContent, /Type what was said/)
  w.run(`REC['audio-1.mp3'].state='heard'`)
  assert.equal(w.run(`tapesFirst('', '', false)`), false, 'a recording that was read is enough on its own')
})

test('words typed and not saved are saved before the draft starts', async () => {
  const w = world([TAPE], [])
  w.run(`REC['audio-1.mp3']={state:'off', draft:'They want Tuesdays.'}`)
  assert.equal(w.run(`tapesFirst('', 'ask', false)`), true)
  await w.settle()
  assert.equal(w.posts.length, 1)
  assert.deepEqual(w.drafts, ['ask'])
})

test('a name from the listener cannot write markup into the page', () => {
  const w = world([{ ...TAPE, label: '<img src=x>.mp3' }], [])
  const out = w.run(`recHtml(tapes()[0], {state:'heard', text:'', about:{check:['"><script>']}}, false)`) as string
  assert.doesNotMatch(out, /<script|<img/)
})
