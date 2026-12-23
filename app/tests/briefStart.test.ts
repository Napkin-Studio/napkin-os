// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// WP07 (Brief Maker, starting a draft and watching it run): one run per click; a 409 on start joins the run that is
// writing and never shows the code; the intake wait has a clock and sends what is typed before it ends; a stopped
// run says so on the parts it did not write.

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
// the page's middleware block: hostErr, onJobReply, polling, answering, extending and attaching
const mwBlock = html.slice(html.indexOf("var MW_API='napkin.middleware/1';"), html.indexOf('// ---------- working: the crew'))

type Call = { task: string; input: Record<string, unknown> }

function world(replies: (c: Call) => unknown, host: string[] = []) {
  const calls: Call[] = []
  const toasts: string[] = []
  const ctx: Record<string, unknown> = {
    window: { clan: { apiProxy: (_k: string, c: Call) => { calls.push(c); return Promise.resolve(replies(c)) } } },
    fetch: () => Promise.resolve({ ok: false }), clanScheme: 'clan:', render() {}, loadChain() {}, toast: (m: string) => toasts.push(m),
    landed: () => false, LAST_PROPOSALS: null, arr: (x: unknown) => (Array.isArray(x) ? x : []), clearTimeout, setTimeout: () => 0,
    LIVE_JOB: { queued: 1, running: 1, needs_input: 1 }, SEEN_JOBS: {}, DRAFT: null, console,
  }
  vm.createContext(ctx)
  vm.runInContext(mwBlock, ctx)
  ctx.HOST_JOBS = host
  return { ctx, calls, toasts, run: (src: string) => vm.runInContext(src, ctx) }
}

const job = (id: string, state: string, extra: Record<string, unknown> = {}) =>
  ({ ok: true, status: 200, data: { api: 'napkin.middleware/1', task: 'draft_brief', job: { id, state, stage: 'context', progress: { done: 1, total: 4 }, ...extra }, result: {}, change: null } })
const conflict = { ok: true, status: 409, error: { type: 'job_state', message: 'a draft_brief job on this document is still running' } }
const tick = () => new Promise(r => setImmediate(r))

test('a 409 job_state on start never reaches the screen as the code', () => {
  const w = world(() => null)
  const text = w.run(`hostErr(${JSON.stringify(conflict)})`) as string
  assert.ok(!/job_state|409/.test(text), text)
})

test('a second start joins the run that is writing: the agents screen, no error text', async () => {
  const w = world(c => (c.task === 'job_status' ? job('job_live', 'running') : conflict), ['job_live'])
  w.run(`var j={task:'draft_brief', fields:{}, state:'sending', delay:900, onUpdate(){}, onEnd(){}}; DRAFT=j;`)
  w.run(`onJobReply(j, ${JSON.stringify(conflict)})`)
  await tick(); await tick()
  assert.equal(w.run('j.id'), 'job_live')
  assert.equal(w.run('j.state'), 'running')
  assert.equal(w.run('j.error'), null)
  assert.equal(w.run('j.attaching'), false)
  assert.deepEqual(w.calls.map(c => c.task), ['job_status'], 'it polls the listed job; it does not start another')
})

test('a 409 with no run known yet is kept open for the shell\'s list, not shown as an error', () => {
  const w = world(() => null, [])
  w.run(`var j={task:'draft_brief', fields:{}, state:'sending', delay:900, onUpdate(){}, onEnd(){}}; DRAFT=j;`)
  w.run(`onJobReply(j, ${JSON.stringify(conflict)})`)
  assert.equal(w.run('j.attaching'), true)
  assert.equal(w.run('j.error'), null)
  assert.equal(w.run('j.state'), 'checking')
})

test('only a draft that is live is joined: a finished or other run is not', async () => {
  const w = world(c => (c.task === 'job_status' ? job('job_done', 'done') : conflict), ['job_done'])
  w.run(`var j={task:'draft_brief', fields:{}, state:'sending', delay:900, onUpdate(){}, onEnd(){}}; DRAFT=j;`)
  w.run(`onJobReply(j, ${JSON.stringify(conflict)})`)
  await tick(); await tick()
  assert.equal(w.run('j.id'), undefined)
})

test('the intake reply sets a clock, and "Wait for me" sends extend and takes the new clock', async () => {
  const w = world(c => (c.task === 'answer_question' ? job('job_1', 'needs_input', { questions_id: 'qs_1', questions: [{ id: 'q_a', text: 'x?' }], questions_left_s: 590, questions_can_extend: false }) : null))
  w.run(`var j={task:'draft_brief', fields:{}, state:'needs_input', id:'job_1', questions_id:'qs_1', questions:[{id:'q_a'}], delay:900, onUpdate(){}, onEnd(){}}; DRAFT=j;`)
  w.run('extendJob(j)')
  await tick(); await tick()
  assert.deepEqual(JSON.parse(JSON.stringify(w.calls[0])), { task: 'answer_question', input: { job_id: 'job_1', questions_id: 'qs_1', extend: true } })
  const left = (w.run('j.askEnd') as number) - Date.now()
  assert.ok(left > 580_000 && left <= 590_000, String(left))
  assert.equal(w.run('j.canExtend'), false)
})

test('an answer after the wait ran out says so in words, and the page goes on polling', async () => {
  const w = world(c => (c.task === 'answer_question' ? conflict : job('job_1', 'running')))
  w.run(`var j={task:'draft_brief', fields:{}, state:'needs_input', id:'job_1', questions_id:'qs_1', delay:900, onUpdate(){}, onEnd(){}}; DRAFT=j;`)
  w.run('answerJob(j, {q_a:"x"})')
  await tick(); await tick(); await tick()
  assert.match(w.toasts[0], /went on without your answers/)
  assert.ok(w.calls.some(c => c.task === 'job_status'))
})

test('a few seconds before the wait ends, what is typed is sent, not dropped', () => {
  const sent: unknown[] = []
  const boxes: Record<string, { value: string }> = { '#ask_q_a': { value: ' July launch ' }, '#ask_q_b': { value: '' } }
  const ctx: Record<string, unknown> = {
    $: (id: string) => (id === 'askClock' ? { textContent: '' } : { querySelector: (sel: string) => boxes[sel] }),
    WRITER: 'the Brief agent', answerJob: (_j: unknown, a: unknown) => sent.push(a), arr: (x: unknown) => x, Date,
  }
  vm.createContext(ctx)
  vm.runInContext(`${fn('clock')}; ${fn('typedAnswers')}; ${fn('tickAsk')}`, ctx)
  vm.runInContext(`var qs=[{id:'q_a'},{id:'q_b'}], j={state:'needs_input', questions:qs, skipped:{}, askEnd:Date.now()+60000};`, ctx)
  vm.runInContext('tickAsk(j)', ctx)
  assert.equal(sent.length, 0, 'with a minute left nothing is sent')
  vm.runInContext('j.askEnd=Date.now()+3000; tickAsk(j); tickAsk(j)', ctx)
  assert.deepEqual(sent.map(a => ({ ...(a as object) })), [{ q_a: 'July launch', q_b: null }], 'sent once, trimmed, the blank as a skip')
  assert.equal(vm.runInContext('clock(598)', ctx), '9:58')
})

test('two clicks on Write send one draft: the button is held until the run is sent', async () => {
  let starts = 0
  let release: (v: unknown[]) => void = () => {}
  const ctx: Record<string, unknown> = {
    window: { clan: {} }, $: () => ({ textContent: '', classList: { remove() {} } }), draftLive: () => false, noMiddleware: () => false,
    get: () => '', data: () => ({ reference_assets: [] }), upMaterials: () => [], isResearchFed: () => false, upPrompt: () => '', upTitle: () => '',
    patch: () => Promise.resolve(), genOff() {}, startDraft: () => { starts++ }, setPhase() {}, renderProc() {},
    attachmentsFor: () => new Promise(r => { release = r }), phase: 'intake', renderIntake() {}, Promise,
  }
  vm.createContext(ctx)
  vm.runInContext(`var STARTING=false; ${fn('draftNow')}`, ctx)
  vm.runInContext(`draftNow('write a brief'); draftNow('write a brief'); draftNow('write a brief')`, ctx)
  await tick(); await tick()
  release([])
  await tick(); await tick(); await tick()
  assert.equal(starts, 1)
})

test('a stopped run labels the parts it did not write "you stopped the run"; real review failures keep their words', () => {
  const ctx: Record<string, unknown> = { get: () => '', hasVal: () => false, KNOW_: 'K', STRAT_: 'S', WRITER_: 'W', REV_: 'R', REV: 'r', DRAFT: { state: 'cancelled' } }
  vm.createContext(ctx)
  vm.runInContext(`${fn('stopped')}; ${fn('stateText')}`, ctx)
  const f = '({key:"x"}), ({state:"failed"})'
  assert.equal(vm.runInContext(`stateText(${f})`, ctx), 'Not written: you stopped the run')
  vm.runInContext("DRAFT={state:'done'}", ctx)
  assert.match(vm.runInContext(`stateText(${f})`, ctx) as string, /turned it down twice/)
})

// UAT 2026-12-21: "the questions skip themselves": the clock counted down from the first second, and was missed.
test('the question says it waits, and counts seconds only at the end', () => {
  const el = { textContent: '' }
  const ctx: Record<string, unknown> = { $: () => el, WRITER: 'the Brief agent', arr: (x: unknown) => x, Date }
  vm.createContext(ctx)
  vm.runInContext(`${fn('clock')}; ${fn('tickAsk')}; var j={state:'needs_input', questions:[], askEnd:Date.now()+1800000}; tickAsk(j)`, ctx)
  assert.equal(el.textContent, 'Take your time: this waits 30 minutes for you. After that the Brief agent drafts without these answers and marks the gaps for you to confirm.')
  vm.runInContext('j.askEnd=Date.now()+120000; tickAsk(j)', ctx)
  assert.match(el.textContent, /^Answer in the next 2:00, or the Brief agent drafts without them/)
})
