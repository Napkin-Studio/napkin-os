// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Update the files (owner, 2026-12-06): a hand edit shows on the slide at once, but the downloads (the PowerPoint, the web deck, the client
// copy) are the last build's. Only while the person has changes newer than that build, the whole-deck Booth says how many, with ONE button
// that builds the deck again through the usual run (build_deck): the sign-offs and picture approvals stand, the paid steps are reused
// (engine/deck/tests/test_update_files.py). While a build runs the row shows progress, not the button; a failed update keeps every change
// and says so, with Try again. A toast belongs to where it was said: moving to the picture view takes 'Saved…' away.

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'

let root = new URL('.', import.meta.url)
while (!existsSync(new URL('package.json', root))) root = new URL('..', root)
const html = readFileSync(new URL('templates/deck-maker/index.html', root), 'utf8')
const logicSrc = /<script id="deck-logic">([\s\S]*?)<\/script>/.exec(html)![1]
const sphereDir = new URL('templates/shared/agent-sphere/', root)
const engine = `(function (window) {\n${['finish.js', 'agent-view.js', 'extra.js', 'roles.js'].map(f => readFileSync(new URL(f, sphereDir), 'utf8')).join('\n')}\n})(globalThis);\n`
const logicRun = engine + logicSrc
type Fx = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const S = vm.runInNewContext(`${logicRun}; DeckSlide`) as Fx
const plain = (v: unknown) => JSON.parse(JSON.stringify(v))
const BY = 'human:ann', AT = '2026-12-06T10:00:00.000Z'

// ── an invented deck, built; the person's changes on it ──
const slide = (type: string, title: string, more: Fx = {}) => ({ type, section: 'The story', title, status: 'from_source', blocks: [], claims: [], requirements: [], ...more })
const deck = (meta: Fx = {}): Fx => ({
  meta: { client: 'Copperell Home', project: 'Refill launch', built_at: '2026-12-06T09:00:00', ...meta },
  order: ['s01', 's02', 's03'], appendix_ids: [], appendix_count: 0,
  slides: {
    s01: slide('title', 'Refill, made to stay', { blocks: [{ kind: 'text', text: 'A response to the brief.' }] }),
    s02: slide('insight', 'People keep jars', { blocks: [{ kind: 'bullets', text: 'They keep the jar for a year.' }], notes: 'Say it plainly.' }),
    s03: slide('close', 'Thank you'),
  },
})
const words = (id: string, part = 's02.title', after = 'People keep their jars') => ({ id, part, op: 'words', before: 'People keep jars', after, base_sha: 'abcdefabcdef', note: '', by: BY, at: AT })
const doc = (over: Fx = {}): Fx => ({
  inputs: { prompt: { client: 'Copperell Home', project: 'Refill launch', text: 'A launch deck for the refill jar.' } },
  run: { state: 'done', stages: [], gate: null, approvals: { storyline: { decision: 'approve' }, territories: { decision: 'approve' }, idea: { decision: 'approve' } } },
  evidence: {}, deck: deck(), validation: { errors: 0 }, intake: { questions: [], answers: {}, verified: {} },
  ...over,
})

test('the changes newer than the files: counted by the ids the last build took in (deck.meta.built_review), never by words', () => {
  assert.deepEqual(plain(S.unbuilt(doc())), { total: 0, edits: 0, rewrites: 0, appendix: 0, pictures: 0, answers: 0, stamped: false, notApplied: 0 }, 'no change of the person\'s: nothing to update')
  const review = { edits: [words('ed_1'), words('ed_2', 's02.notes', 'Open on the jar.')], rewrites: [{ id: 'rw_1', part: 's02.b0' }],
    appendix: [{ id: 'ax_1', slide: 's02', title: 'People keep jars', to: 'appendix', by: BY, at: AT }] }
  assert.deepEqual(plain(S.unbuilt(doc({ review }))), { total: 4, edits: 2, rewrites: 1, appendix: 1, pictures: 0, answers: 0, stamped: false, notApplied: 0 }, 'a deck built before the stamp: every change counts')
  const built = doc({ review, deck: deck({ built_review: { edits: ['ed_1'], rewrites: ['rw_1'], appendix: [] } }) })
  assert.deepEqual(plain(S.unbuilt(built)), { total: 2, edits: 1, rewrites: 0, appendix: 1, pictures: 0, answers: 0, stamped: true, notApplied: 0 })
  // a line written again is one change: its ask and the entry the page records for it share an id
  const rw = doc({ review: { edits: [{ ...words('rw_2'), op: 'rewrite', by: 'agent:deck' }], rewrites: [{ id: 'rw_2', part: 's02.title' }] }, deck: deck({ built_review: { edits: [], rewrites: [], appendix: [] } }) })
  assert.equal(S.unbuilt(rw).total, 1)
  const all = doc({ review, deck: deck({ built_review: { edits: ['ed_1', 'ed_2'], rewrites: ['rw_1'], appendix: ['ax_1'] } }) })
  assert.equal(S.unbuilt(all).total, 0, 'all in the files: nothing to update')
  assert.equal(S.unbuilt({ review: { edits: 'junk' }, deck: 7 }).total, 0, 'junk in the document never throws')
})

// ── the page, on a stub DOM, with a host that has the deck builder (or not) ──
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r)) }
const middleware = (configured: boolean) => (url: string) =>
  Promise.resolve(String(url).endsWith('/middleware') ? { ok: true, json: () => Promise.resolve({ configured }) } : { ok: false, json: () => Promise.resolve(null) })
const reply = (state: string, extra: Fx = {}) => ({ ok: true, status: 200, data: { api: 'napkin.middleware/1', task: 'build_deck', job: { id: 'job_1', state, ...extra }, change: null } })
function mount(data: Fx, opts: { mw?: boolean; replies?: unknown[]; save?: unknown } = {}) {
  const writes: { obj: Fx; action: string }[] = [], calls: Fx[] = [], handlers: Record<string, ((e: unknown) => void)[]> = {}
  const app = { innerHTML: '' }
  const cls = new Set<string>()
  const toastEl = { textContent: '', classList: { add: (c: string) => { cls.add(c) }, remove: (c: string) => { cls.delete(c) } }, _t: 0 }
  const els: Fx = { app, toast: toastEl }
  const docu = { getElementById: (id: string) => els[id] ?? null, addEventListener: (t: string, f: (e: unknown) => void) => { (handlers[t] ||= []).push(f) },
    createElement: () => ({ id: '', textContent: '' }), head: { appendChild() {} }, title: '', querySelector: () => ({ focus() {} }) }
  const replies = opts.replies || [reply('running')]
  const winOn: Record<string, ((e: unknown) => void)[]> = {}
  const win = { __CLAN__: { data }, addEventListener: (t: string, f: (e: unknown) => void) => { (winOn[t] ||= []).push(f) },
    clan: { patchData: (obj: Fx, o: { action: string }) => { writes.push({ obj, action: o.action }); return Promise.resolve(opts.save ?? undefined) },
      apiProxy: (kind: string, p: { task: string; input: Fx }) => {   // the build's own calls are recorded and answered in turn; the deck's files are not on this host
        if (!['build_deck', 'job_status', 'cancel_job', 'cancel_deck', 'sync_deck'].includes(p.task)) return Promise.reject(new Error('no file'))
        calls.push(plain({ kind, task: p.task, input: p.input }))
        return Promise.resolve(replies[Math.min(calls.length - 1, replies.length - 1)])
      } } }
  const timers: (() => void)[] = []
  const fakeTimeout = (fn: () => void, ms: number) => { if (ms < 3000) timers.push(fn); return timers.length }   // polls wait here; the toast's own timer never fires
  const src = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).pop()!
  const ctx = vm.createContext({ window: win, document: docu, navigator: { userAgent: 'Mac' }, fetch: opts.mw === undefined ? undefined : middleware(opts.mw),
    Promise, atob, TextDecoder, Uint8Array, setTimeout: fakeTimeout, clearTimeout: () => {}, Date })
  vm.runInContext(logicRun, ctx)
  vm.runInContext(src, ctx)
  const click = (attrs: Record<string, string>) => handlers.click.forEach(h => h({ target: { closest: () => ({ dataset: attrs, id: '' }) } }))
  const poll = () => { const t = timers.splice(0); t.forEach(f => f()) }
  const message = (m: unknown) => (winOn.message || []).forEach(f => f({ data: m, source: undefined }))
  const clickId = (id: string) => handlers.click.forEach(h => h({ target: { closest: () => ({ dataset: {}, id }) } }))
  return { app, writes, calls, click, clickId, poll, message, toastEl, toastOn: () => cls.has('on') }
}
const booth = (h: string) => /<aside class="side booth" id="booth"[^>]*>([\s\S]*?)<\/aside><\/main>/.exec(h)?.[1] ?? ''
/** The row's state and what it holds: from its opening tag to the Booth's next block (the main button's, always drawn after it). */
const row = (h: string) => /<div class="bupd[^"]*" data-update-files="(\w+)"[^>]*>([\s\S]*?)<div class="(?:bneeds|bact)"/.exec(booth(h))
const rowState = (h: string) => row(h)?.[1] ?? null
const rowText = (h: string) => row(h)?.[2] ?? ''
// each change on its own line: the count is net, by line (an edit and its undo on one line that end as built are no change)
const LINES: [string, string][] = [['s02.title', 'People keep their jars'], ['s01.title', 'Refill, made to last'], ['s03.title', 'Thank you, Copperell']]
const edited = (n = 1, stamp: Fx | null = { edits: [], rewrites: [], appendix: [] }) => doc({ review: { edits: Array.from({ length: n }, (_, i) => words('ed_' + (i + 1), ...LINES[i % LINES.length])) }, deck: deck(stamp ? { built_review: stamp } : {}) })

test('the row shows only while there are changes newer than the files; one button, no price; the whole deck only', async () => {
  const none = mount(doc(), { mw: true })
  await settle()
  assert.equal(rowState(none.app.innerHTML), null, 'no change: no row')
  const built = mount(edited(1, { edits: ['ed_1'], rewrites: [], appendix: [] }), { mw: true })
  await settle()
  assert.equal(rowState(built.app.innerHTML), null, 'the change is in the files: no row')
  const one = mount(edited(1), { mw: true })
  await settle()
  assert.equal(rowState(one.app.innerHTML), 'ready')
  const t = rowText(one.app.innerHTML)
  assert.ok(t.startsWith('<p class="bupd-h">1 change of yours is not in the downloads yet</p>'), t)
  assert.ok(t.includes('The PowerPoint, the web deck and the client copy still hold the last build.'))
  assert.ok(t.includes('<button type="button" class="btn go" data-update-files-go="1">Update the files</button>'))
  assert.equal((t.match(/<button/g) || []).length, 1, 'ONE button')
  assert.doesNotMatch(t, /\$|USD|cost/i, 'no price on the button or the row')
  const two = mount(edited(2), { mw: true })
  await settle()
  assert.ok(rowText(two.app.innerHTML).startsWith('<p class="bupd-h">2 changes of yours are not in the downloads yet</p>'))
  // the row sits in the whole-deck Booth, under its title row; a picked slide's view carries the same count and action as one line at its foot
  assert.ok(booth(one.app.innerHTML).indexOf('data-update-files') > booth(one.app.innerHTML).indexOf('class="bst"'))
  one.click({ sel: 'slide:s02' })
  assert.equal(rowState(one.app.innerHTML), null, 'not the whole-deck row')
  assert.ok(booth(one.app.innerHTML).endsWith('<div class="bupd-foot" data-update-files-foot="ready"><span class="note">1 change not in the downloads yet</span><span aria-hidden="true">·</span><button type="button" class="btn sm go" data-update-files-go="1">Update the files</button></div></section>'), booth(one.app.innerHTML).slice(-400))
  // no deck builder here: the button says why it cannot be pressed
  const off = mount(edited(1), { mw: false })
  await settle()
  assert.ok(rowText(off.app.innerHTML).includes('data-update-files-go="1" disabled title="Updating the files needs the deck builder, and this workspace is not connected to it.">Update the files</button>'))
  // the Booth keeps its one width (a wider one would rescale the big slide)
  assert.equal((html.match(/grid-template-columns:208px minmax\(0,1fr\) \d+px/g) || []).length, 1)
  assert.match(html, /\.review\{display:grid;grid-template-columns:208px minmax\(0,1fr\) 340px;/)
})

test('Update the files asks the deck builder for the usual build (build_deck), writes nothing, keeps the person on the deck and shows progress', async () => {
  const m = mount(edited(2), { mw: true, replies: [reply('queued'), reply('running')] })
  await settle()
  m.click({ updateFilesGo: '1' })
  assert.equal(rowState(m.app.innerHTML), 'running', 'at once: progress, not the button')
  await settle()
  assert.deepEqual(m.calls, [{ kind: 'middleware', task: 'build_deck', input: {} }], 'the same run as Build deck: the engine reads the document (approvals, review) itself')
  assert.equal(m.writes.length, 0, 'nothing written: the sign-offs, the picture approvals and the edits stand as they are')
  const h = m.app.innerHTML
  assert.equal(rowState(h), 'running')
  assert.ok(rowText(h).startsWith('<p class="bupd-h">Putting your 2 changes into the files…</p>'), rowText(h))
  assert.equal(rowText(h).includes('<button'), false, 'no button while it builds')
  assert.match(h, /<main class="review/, 'the person stays on the deck')
  assert.match(m.toastEl.textContent, /Updating the files with your changes\./)
  // pressed again while it builds: nothing more is asked
  m.click({ updateFilesGo: '1' })
  await settle()
  assert.equal(m.calls.length, 1)
  m.poll(); await settle()
  assert.deepEqual(m.calls.map(c => c.task), ['build_deck', 'job_status'], 'the job is followed by its id as every build is')
})

test('a build under way (the document says building) shows the row\'s progress with its step, not the button', async () => {
  const d = edited(1)
  d.run = { ...d.run, state: 'building', stages: [{ id: 'inputs', status: 'done' }, { id: 'final', status: 'now' }, { id: 'render', status: 'next' }] }
  const m = mount(d, { mw: true })
  await settle()
  m.click({ go: 'review' })
  assert.equal(rowState(m.app.innerHTML), 'running')
  assert.equal(rowText(m.app.innerHTML).includes('data-update-files-go'), false, 'no Update the files while it builds')
  assert.ok(rowText(m.app.innerHTML).includes('data-stop-build-go="1">Stop</button>'), 'Stop is there (Review A, item 7)')
})

test('a failed update keeps every change and says so in plain words, with Try again', async () => {
  const m = mount(edited(2), { mw: true, replies: [reply('failed', { error: { type: 'engine', message: 'the PowerPoint could not be drawn' } }), reply('queued')] })
  await settle()
  m.click({ updateFilesGo: '1' })
  await settle()
  const h = m.app.innerHTML
  assert.equal(rowState(h), 'failed')
  const t = rowText(h)
  assert.ok(t.startsWith('<p class="bupd-h">The files could not be updated</p><p class="note">Your 2 changes are kept: the slides show them and nothing was lost. The downloads still hold the last build.</p>'), t)
  assert.ok(t.includes('What stopped it: the PowerPoint could not be drawn'))
  assert.ok(t.includes('<button type="button" class="btn go" data-update-files-go="1">Try again</button>'))
  assert.equal(m.writes.length, 0, 'the edits are never touched')
  m.click({ updateFilesGo: '1' })
  await settle()
  assert.deepEqual(m.calls.map(c => c.task), ['build_deck', 'build_deck'], 'Try again asks again')
  // a document whose last run failed says the same, with the run's own words
  const f = edited(1)
  f.run = { ...f.run, state: 'failed', error: { stage: 'final', message: 'The deck builder stopped', retryable: true } }
  const n = mount(f, { mw: true })
  await settle()
  n.click({ go: 'review' })
  assert.equal(rowState(n.app.innerHTML), 'failed')
  assert.ok(rowText(n.app.innerHTML).includes('Your change is kept: the slides show it and nothing was lost.'))
})

test('a toast belongs to where it was said: moving to the picture view (or another slide) takes it away; one said by the move stays', async () => {
  const m = mount(edited(1), { mw: true })
  await settle()
  m.click({ updateFilesGo: '1' })   // any toast said on the whole deck
  await settle()
  assert.ok(m.toastOn())
  m.click({ act: 'notes' })   // drawn again in the same place: it stays
  assert.ok(m.toastOn(), 'no move: the toast stays')
  m.click({ picopen: 's02.picture' })   // the picture view
  assert.equal(m.toastOn(), false, 'moved to the picture view: the toast is gone')
  // a toast the moving action says itself is kept (the cover cannot move: said, and the slide view opened)
  const c = mount(doc(), { mw: true })
  await settle()
  c.click({ slide: 's01' })
  c.click({ act: 'appendix' })
  await settle()
  assert.ok(c.toastOn() && c.toastEl.textContent === 'The cover stays at the front of the deck.')
  c.click({ slide: 's02' })
  assert.equal(c.toastOn(), false, 'another slide: gone')
  // the saved-words toast no longer sends the person back to the whole deck: Update the files is at the foot of the view they are in
  assert.match(html, /toast\('Saved\. The slide shows your words now\.'\)/)
  assert.doesNotMatch(html, /go back to the whole deck and press Update the files/)
})

test('UX review 4: a slide or part view and the Downloads fold carry Update the files with the whole deck\'s count and action', async () => {
  const m = mount(edited(2), { mw: true, replies: [reply('queued'), reply('running')] })
  await settle()
  m.click({ sel: 'slide:s02' })
  const foot = (h: string) => /<div class="bupd-foot[^"]*" data-update-files-foot="(\w+)"[^>]*>([\s\S]*?)<\/div>/.exec(booth(h))
  assert.equal(foot(m.app.innerHTML)![1], 'ready')
  assert.ok(foot(m.app.innerHTML)![2].startsWith('<span class="note">2 changes not in the downloads yet</span>'))
  // the Downloads fold says it too, shut and open, with the same button
  assert.match(m.app.innerHTML, /<span class="pfold-sum">\d+ of \d+ ready · 2 changes not in them yet<\/span>/)
  assert.ok(m.app.innerHTML.includes('<div class="u-row u-mb" data-update-files-dl="ready"><span class="note u-grow">2 changes not in these files yet.</span><button type="button" class="btn tall" data-update-files-go="1">Update the files</button></div>'))
  // the foot's button is the same action: the usual build, the person stays where they are
  m.click({ updateFilesGo: '1' })
  assert.equal(foot(m.app.innerHTML)![1], 'running')
  assert.ok(m.app.innerHTML.includes('data-update-files-dl="running"'))
  await settle()
  assert.deepEqual(m.calls.map(c => c.task), ['build_deck'])
  assert.match(m.app.innerHTML, /data-booth-view="slide"/, 'still the slide view')
  // nothing waiting: no foot, no line in Downloads
  const none = mount(doc(), { mw: true })
  await settle()
  none.click({ sel: 'slide:s02' })
  assert.equal(foot(none.app.innerHTML), null)
  assert.equal(none.app.innerHTML.includes('data-update-files-dl'), false)
})

test('Review A item 2: a second tab mid-build picks the running job up from the host (clan:jobs) and follows it to the end', async () => {
  const d = edited(1)
  d.run = { ...d.run, state: 'building', stages: [{ id: 'final', status: 'now' }] }
  const m = mount(d, { mw: true, replies: [reply('running'), reply('done')] })
  await settle()
  assert.deepEqual(m.calls, [], 'no job id of its own: nothing to poll yet')
  m.message({ type: 'clan:jobs', jobs: ['job_7'] })
  await settle()
  assert.deepEqual(m.calls, [{ kind: 'middleware', task: 'job_status', input: { job_id: 'job_7' } }], 'the host’s running job, polled as this tab’s own')
  m.poll(); await settle()
  assert.equal(m.calls.length, 2, 'and followed until it is done')
  m.message({ type: 'clan:jobs', jobs: ['job_7'] })
  m.message({ type: 'not jobs', jobs: ['job_8'] })
  await settle()
  assert.equal(m.calls.length, 3, 'heard again once it ended: one more look, never a loop')
  // junk ids are never polled
  const j = mount(d, { mw: true })
  await settle()
  j.message({ type: 'clan:jobs', jobs: ['../x y', 7, null] })
  await settle()
  assert.deepEqual(j.calls, [])
})

test('a Build deck whose save the host refused goes back to Start with a plain line, and asks the deck builder nothing', async () => {
  const d = doc({ run: { state: 'draft', stages: [], gate: null, approvals: {} }, deck: { order: [], slides: {} } })
  const m = mount(d, { mw: true, save: { ok: false, error: 'the document is read-only' } })
  await settle()
  m.clickId('build')
  await settle()
  assert.deepEqual(m.calls, [], 'not started')
  assert.match(m.toastEl.textContent, /^Not (started|saved)/)
  assert.equal(/<main class="build/.test(m.app.innerHTML), false, 'not left on Build with nothing running')
})

// ── Stop (Review A, item 7; the middleware's cancel_job / cancel_deck, wp/deck-build-robust) ──
const env = (task: string, job: Fx, extra: Fx = {}) => ({ ok: true, status: 200, data: { api: 'napkin.middleware/1', task, job, change: null, ...extra } })
const building = () => { const d = edited(1); d.run = { ...d.run, state: 'building', stages: [{ id: 'final', status: 'now' }] }; return d }

test('Stop with no job id here: cancel_deck {}, Stopping until the run leaves building, then Stopped with Continue where it stopped', async () => {
  const d = building()
  const m = mount(d, { mw: true, replies: [env('cancel_deck', { id: 'job_9', state: 'cancelled' }), env('job_status', { id: 'job_9', state: 'cancelled' }), env('job_status', { id: 'job_9', state: 'cancelled' })] })
  await settle()
  assert.deepEqual(m.calls, [], 'deck-simple-page: the read of the engine on load waits a moment (a second tab gets its job from the host first)')
  m.click({ go: 'review' })
  assert.ok(rowText(m.app.innerHTML).includes('data-stop-build-go="1">Stop</button>'))
  m.click({ stopBuildGo: '1' })
  assert.ok(rowText(m.app.innerHTML).includes('data-stop-build="stopping"'), 'Stopping at once')
  await settle()
  assert.deepEqual(m.calls[0], { kind: 'middleware', task: 'cancel_deck', input: {} }, 'no job id: by the document')
  assert.match(m.toastEl.textContent, /^Stopping\./)
  m.poll(); await settle()
  assert.deepEqual(m.calls.map(c => c.task), ['cancel_deck', 'job_status'], 'stopping: no read of the engine beside the stop')
  assert.ok(rowText(m.app.innerHTML).includes('Stopping. The step under way finishes first'), 'still building: still Stopping, still polling')
  // the engine ends the step under way: the run is failed, stopped by a person
  d.run = { ...d.run, state: 'failed', stages: [{ id: 'final', status: 'failed' }], error: { kind: 'stopped', stage: 'final', message: 'Stopped by a person', retryable: true } }
  m.poll(); await settle()
  assert.equal(m.calls.length, 3)
  m.poll(); await settle()
  assert.equal(m.calls.length, 3, 'the run left building: polling ends')
  m.click({ go: 'build' })
  const h = m.app.innerHTML
  assert.ok(h.includes('<h1 class="sm u-mb">Stopped</h1><p class="note">Stopped. What was finished is kept.</p>'), 'the stop message')
  assert.ok(/data-continue-row data-stopped><button type="button" class="btn tall go" data-continue="1">Continue where it stopped<\/button>/.test(h), 'and Continue where it stopped')
})

test('Stop while this page follows a job: cancel_job {job_id}; a 409 job_state names the running job, which is followed', async () => {
  const m = mount(edited(1), { mw: true, replies: [reply('running'), env('cancel_job', { id: 'job_1', state: 'cancelled' })] })
  await settle()
  m.click({ updateFilesGo: '1' })
  await settle()
  m.click({ stopBuildGo: '1' })
  await settle()
  assert.deepEqual(m.calls.at(-1), { kind: 'middleware', task: 'cancel_job', input: { job_id: 'job_1' } })
  // already building elsewhere: the middleware's 409 carries the job to read
  const busy = { ok: false, status: 409, error: { type: 'job_state', message: 'a build of this document is still running', job_id: 'job_5' } }
  const a = mount(edited(1), { mw: true, replies: [busy, reply('running')] })
  await settle()
  a.click({ updateFilesGo: '1' })
  await settle()
  a.poll(); await settle()
  assert.deepEqual(a.calls.map(c => [c.task, c.input.job_id]), [['build_deck', undefined], ['job_status', 'job_5']], 'polls that job, never Building with no job')
  assert.equal(/still running/.test(a.toastEl.textContent), false, 'not said as a failure')
})

test('a spend-limit stop: the cap is off for now, so it shows Continue where it stopped like any other stop, and Continue builds', async () => {
  const d = doc({ run: { state: 'failed', stages: [{ id: 'final', status: 'failed' }], gate: null, approvals: {}, error: { kind: 'cost_cap', stage: 'final', message: 'This deck has reached its spending limit.', retryable: false } } })
  const m = mount(d, { mw: true })
  await settle()
  m.click({ go: 'build' })
  const h = m.app.innerHTML
  assert.ok(h.includes('The deck reached its spend limit'))
  assert.equal(/Ask for more spend|data-spend-ask/.test(h), false)
  assert.ok(h.includes('data-continue="1">Continue where it stopped</button>'))
  m.click({ continue: '1' })
  await settle()
  assert.deepEqual(m.calls[0], { kind: 'middleware', task: 'build_deck', input: {} }, 'Continue is build_deck: it picks up from the last finished step')
})
