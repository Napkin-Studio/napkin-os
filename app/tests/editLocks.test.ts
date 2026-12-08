// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// One person at a time on a part of a Brief (features/multi-user-sync.clan, edit locks; test plan L1–L6, L10):
// - the shell passes the agency's lock events for the frame's own document in, carrying who and where only;
// - the fields snippet's ClanLocks takes, beats (with whether the person typed), lets go, and hears what changed;
// - the Brief takes a part before the first keystroke, says who is writing a part it cannot edit, with Ask to release
//   and Take over in plain words, shows its own held part, lets go on Done and Cancel;
// - a page that lost its part sends the unsaved words to the picker as its own version (hold), never written, and keeps
//   them on the device when offline until they can go.
// Invented people and words only.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { lockEventForFrame, relayEditLocks, type EditLockEvent } from '../src/shell/editLocks'

function templates(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 6; i++) {
    const t = join(dir, 'templates')
    if (existsSync(join(t, 'shared', 'clan-fields.html'))) return t
    dir = dirname(dir)
  }
  return join(process.cwd(), 'templates')
}
const page = (rel: string) => readFileSync(join(templates(), rel), 'utf8')
const BM = page('brief-maker/index.html')
const CLF = page('shared/clan-fields.html')
const flush = () => new Promise(r => setTimeout(r, 0))

function balanced(src: string, start: number): number {
  let depth = 0
  for (let i = start; i < src.length; i++) {
    const c = src[i]
    if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); if (i < 0) break; continue }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i) + 1; continue }
    if (c === "'" || c === '"' || c === '`') {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++
      continue
    }
    if (c === '{') depth++
    else if (c === '}' && --depth === 0) return i + 1
  }
  throw new Error('unbalanced')
}
function fn(src: string, name: string): string {
  const at = src.indexOf(`function ${name}(`)
  assert.ok(at >= 0, `function ${name} is in the page`)
  return src.slice(at, balanced(src, src.indexOf('{', at)))
}

// ── 1. the shell passes this document's lock events in, who and where only ──

test('the shell passes in the lock events of the frame’s own document, stripped to who and where', async () => {
  let handler: ((p: EditLockEvent | null) => void) | null = null
  let off = 0
  const on = (_e: 'clan-edit-lock', cb: (p: EditLockEvent | null) => void) => { handler = cb; return Promise.resolve(() => { off++ }) }
  const told: Record<string, unknown>[] = []
  const stop = relayEditLocks(on, 'docs/brief.clan', e => told.push(e))
  handler!({ path: 'docs/other.clan', field: 'insight', state: 'taken', person: 'ann@wk', name: 'Ann', tab: 't1' })
  handler!({ path: 'docs/brief.clan', field: 'insight', state: 'taken_over', person: 'ben@wk', name: 'Ben', tab: 't2',
    from: { person: 'ann@wk', name: 'Ann', tab: 't1', value: 'Ann’s words' }, value: 'secret words', why: 'idle' })
  handler!({ path: 'docs/brief.clan', state: 'agent_waiting', fields: ['insight', 3], handler: 'draft_brief@1.0', name: 'Draft Brief agent', job_state: 'waiting' })
  handler!(null)
  assert.equal(told.length, 2, 'only this document’s')
  assert.deepEqual(told[0], { field: 'insight', state: 'taken_over', person: 'ben@wk', name: 'Ben', tab: 't2', why: 'idle',
    from: { person: 'ann@wk', name: 'Ann', tab: 't1' } })
  assert.ok(!JSON.stringify(told).includes('words'), 'never a field’s words')
  assert.deepEqual(told[1].fields, ['insight'])
  assert.equal(lockEventForFrame({ path: 'x' }), null, 'not a lock event')
  stop()
  handler!({ path: 'docs/brief.clan', field: 'insight', state: 'released', person: 'ben@wk', tab: 't2' })
  assert.equal(told.length, 2, 'nothing after it stops')
  await flush()
  assert.equal(off, 1)
})

test('the shell hook relays lock events beside other people’s writes, to the frame as clan:edit-lock', () => {
  const live = readFileSync(join(templates(), '..', 'src/shell/liveData.ts'), 'utf8')
  assert.match(live, /relayEditLocks\(host\.on as unknown as OnEditLock, docPath, editLockChanged\)/)
  const ex = readFileSync(join(templates(), '..', 'src/shell/appExport.ts'), 'utf8')
  assert.match(ex, /frame\?\.postMessage\(\{ type: 'clan:edit-lock', event \}, '\*'\)/)
})

// ── 2. ClanLocks, the fields snippet's lock client ───────────────────────────

type Reply = Record<string, unknown>
type Ev = { type: string; detail: Record<string, unknown> }

function loadLocks(answer: (op: string, body: Record<string, unknown>) => Reply) {
  const at = CLF.indexOf('var ClanLocks=(function(){')
  assert.ok(at > CLF.indexOf('var ClanFields=(function(){'), 'its own script, after the fields')
  const src = CLF.slice(at, CLF.indexOf('</script>', at))
  const listeners: Record<string, ((e: { source?: unknown; data?: unknown }) => void)[]> = {}
  const parent = { postMessage() {} }
  const events: Ev[] = []
  const window = {
    parent,
    addEventListener: (t: string, f: (e: { source?: unknown; data?: unknown }) => void) => { (listeners[t] ||= []).push(f) },
    dispatchEvent: (e: Ev) => { events.push(e); return true },
  }
  const posts: { op: string; body: Record<string, unknown>; keepalive: boolean }[] = []
  const fetch = (url: string, init: { body: string; keepalive?: boolean }) => {
    const op = url.split('/edit-lock/')[1]
    const body = JSON.parse(init.body) as Record<string, unknown>
    posts.push({ op, body, keepalive: !!init.keepalive })
    return Promise.resolve({ json: () => Promise.resolve(answer(op, body)) })
  }
  const timer = { started: 0, stopped: 0, ms: 0, tick: null as null | (() => unknown) }
  const setInterval = (f: () => unknown, ms: number) => { timer.started++; timer.ms = ms; timer.tick = f; return 7 }
  const clearInterval = () => { timer.stopped++ }
  class CE { type: string; detail: unknown; constructor(t: string, o?: { detail?: unknown }) { this.type = t; this.detail = o?.detail } }
  const L = new Function('window', 'navigator', 'fetch', 'setInterval', 'clearInterval', 'CustomEvent', `${src}; return ClanLocks;`)(
    window, { userAgent: 'test' }, fetch, setInterval, clearInterval, CE) as Record<string, (...a: unknown[]) => unknown> & { tab: string }
  const post = (m: unknown, source: unknown = parent) => (listeners.message || []).forEach(f => f({ source, data: m }))
  const fire = (t: string) => (listeners[t] || []).forEach(f => f({}))
  const named = (t: string) => events.filter(e => e.type === t)
  return { L, posts, events, named, timer, post, fire }
}

const you = { person: 'ann@wk', name: 'Ann', tab: 'x' }

test('a field taken before the first keystroke is held and beaten for, with whether the person typed', async () => {
  const c = loadLocks(op => op === 'take' ? { ok: true, held: true, you, beat_ms: 10000 } : { ok: true, lost: [], gone: [] })
  const r = await c.L.take('insight') as Reply
  assert.equal(r.held, true)
  assert.equal(c.L.holds('insight'), true)
  assert.equal(c.posts[0].op, 'take')
  assert.deepEqual(c.posts[0].body, { field: 'insight', tab: c.L.tab })
  assert.match(c.L.tab, /^tab_[a-z0-9]+$/)
  assert.equal(c.timer.started, 1)
  assert.equal(c.timer.ms, 10000, 'a heartbeat every 10 s')
  c.L.touch('insight')
  await c.timer.tick!()
  assert.deepEqual(c.posts[1].body, { fields: ['insight'], active: ['insight'], tab: c.L.tab })
  await c.timer.tick!()
  assert.deepEqual(c.posts[2].body.active, [], 'typed since the last beat only')
  await c.L.release('insight')
  assert.equal(c.posts[3].op, 'release')
  assert.equal(c.posts[3].keepalive, true)
  assert.equal(c.timer.stopped, 1, 'no beat with nothing held')
  assert.equal(c.L.holds('insight'), false)
})

test('a field someone holds is told: who, and whether Take over is open yet', async () => {
  const c = loadLocks(() => ({ ok: true, held: false, you,
    holder: { person: 'ben@wk', name: 'Ben', tab: 't2', mine: false, stale: false, can_take_over: false, take_over_in_ms: 90000 } }))
  await c.L.take('insight')
  assert.equal(c.L.holds('insight'), false)
  assert.deepEqual(c.L.holder('insight'), { field: 'insight', person: 'ben@wk', name: 'Ben', mine: false, stale: false, canTakeOver: false, inMs: 90000 })
  assert.equal(c.timer.started, 0)
})

test('a lost field is told with who took it; a field the server forgot is taken again, and a collision is lost too', async () => {
  let gone = false
  const c = loadLocks((op, b) => {
    if (op === 'take') return b.field === 'audience' && gone ? { ok: true, held: false, holder: { person: 'cat@wk', name: 'Cat' } } : { ok: true, held: true, you }
    if (op === 'beat') return gone ? { ok: true, lost: [], gone: ['audience'] } : { ok: true, lost: [{ field: 'insight', by: { person: 'ben@wk', name: 'Ben' } }], gone: [] }
    return { ok: true }
  })
  await c.L.take('insight'); await c.L.take('audience')
  await c.L.beat()
  assert.deepEqual(c.named('clan:edit-lock-lost')[0].detail, { field: 'insight', by: { person: 'ben@wk', name: 'Ben' } })
  assert.equal(c.L.holds('insight'), false)
  gone = true
  await c.L.beat(); await flush(); await flush()
  assert.equal(c.posts.filter(p => p.op === 'take' && p.body.field === 'audience').length, 2, 'taken again after a restart')
  assert.deepEqual(c.named('clan:edit-lock-lost')[1].detail, { field: 'audience', by: { person: 'cat@wk', name: 'Cat' } })
})

test('events: someone takes, another tab of mine, a take-over from this page, an ask to this page, an agent waiting', async () => {
  const c = loadLocks(() => ({ ok: true, held: true, you }))
  await c.L.take('insight')
  const tab = c.L.tab
  c.post({ type: 'clan:edit-lock', event: { field: 'audience', state: 'taken', person: 'ben@wk', name: 'Ben', tab: 'b1' } })
  assert.equal((c.L.holder('audience') as { name: string }).name, 'Ben')
  c.post({ type: 'clan:edit-lock', event: { field: 'job', state: 'taken', person: 'ann@wk', name: 'Ann', tab: 'other' } })
  assert.deepEqual(c.L.holder('job'), { field: 'job', person: 'ann@wk', name: 'Ann', mine: true, stale: false, canTakeOver: true, inMs: 0 }, 'You are editing this in another tab')
  c.post({ type: 'clan:edit-lock', event: { field: 'audience', state: 'released', person: 'ben@wk', tab: 'b1' } })
  assert.equal(c.L.holder('audience'), null)
  c.post({ type: 'clan:edit-lock', event: { field: 'insight', state: 'asked', person: 'ben@wk', name: 'Ben', tab: 'b1', to: { person: 'ann@wk', tab } } })
  assert.deepEqual(c.named('clan:edit-lock-asked')[0].detail, { field: 'insight', by: { person: 'ben@wk', name: 'Ben' } })
  c.post({ type: 'clan:edit-lock', event: { field: 'insight', state: 'taken_over', person: 'ben@wk', name: 'Ben', tab: 'b1', from: { person: 'ann@wk', tab } } })
  assert.deepEqual(c.named('clan:edit-lock-lost')[0].detail, { field: 'insight', by: { person: 'ben@wk', name: 'Ben' } })
  assert.equal((c.L.holder('insight') as { name: string }).name, 'Ben')
  c.post({ type: 'clan:edit-lock', event: { field: 'insight', state: 'taken', person: 'ann@wk', name: 'Ann', tab, after_ask: true } })
  assert.deepEqual(c.named('clan:edit-lock-granted')[0].detail, { field: 'insight', afterAsk: true })
  assert.equal(c.L.holds('insight'), true)
  c.post({ type: 'clan:edit-lock', event: { field: 'insight', fields: ['insight'], state: 'agent_waiting', name: 'Draft Brief agent', job_state: 'waiting' } })
  assert.deepEqual(c.named('clan:agent-wait')[0].detail, { state: 'agent_waiting', fields: ['insight'], name: 'Draft Brief agent', jobState: 'waiting' })
  // Only the shell above may say so.
  const before = c.events.length
  c.post({ type: 'clan:edit-lock', event: { field: 'x', state: 'taken', person: 'eve@wk', tab: 'e' } }, {})
  assert.equal(c.events.length, before)
  assert.ok(c.named('clan:edit-lock').length >= 6, 'every change asks the page to redraw')
})

test('leaving lets go of everything; a host alone beats for nothing', async () => {
  const c = loadLocks(() => ({ ok: true, held: true, you }))
  await c.L.take('insight')
  c.fire('pagehide')
  const last = c.posts[c.posts.length - 1]
  assert.equal(last.op, 'release')
  assert.deepEqual(last.body, { tab: c.L.tab })
  const solo = loadLocks(() => ({ ok: true, held: true, solo: true }))
  await solo.L.take('insight')
  assert.equal(solo.L.holds('insight'), true)
  assert.equal(solo.timer.started, 0, 'nobody else is here')
})

// ── 3. the Brief's part panel and editor, with the locks ───────────────────

class El {
  html = ''
  text = ''
  hidden = false
  contentEditable = 'inherit'
  attrs: Record<string, string> = {}
  classes = new Set<string>()
  kids: El[] = []
  scrollTop = 0
  focused = 0
  constructor(public tag = 'div', public parts: Record<string, El> = {}) {}
  get innerHTML() { return this.html }
  set innerHTML(v: string) { this.html = String(v); this.kids = []; this.text = String(v).replace(/<[^>]*>/g, '') }
  get textContent() { return this.text }
  set textContent(v: string) { this.text = String(v); this.kids = [] }
  get innerText() { return this.text }
  set innerText(v: string) { this.text = String(v) }
  get className() { return [...this.classes].join(' ') }
  set className(v: string) { this.classes = new Set(String(v).split(/\s+/).filter(Boolean)) }
  classList = {
    add: (...c: string[]) => c.forEach(x => this.classes.add(x)),
    remove: (...c: string[]) => c.forEach(x => this.classes.delete(x)),
    contains: (c: string) => this.classes.has(c),
    toggle: (c: string, on?: boolean) => { if (on ?? !this.classes.has(c)) this.classes.add(c); else this.classes.delete(c) },
  }
  setAttribute(k: string, v: string) { this.attrs[k] = v }
  getAttribute(k: string) { return this.attrs[k] ?? null }
  removeAttribute(k: string) { delete this.attrs[k] }
  appendChild(n: El) { this.kids.push(n); return n }
  querySelector(sel: string) { return this.parts[sel] ?? null }
  querySelectorAll() { return [] }
  addEventListener() {}
  contains(n: unknown) { return n === this || this.kids.includes(n as El) }
  focus() { this.focused++ }
  scrollIntoView() {}
  set spellcheck(_v: boolean) {}
}

const FIELDS = [
  { key: 'background', label: 'Background', type: 'text' },
  { key: 'insight', label: 'Insight', type: 'text' },
]
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
type Holder = { name: string; person?: string; mine?: boolean; stale?: boolean; canTakeOver?: boolean; inMs?: number } | null

/** A stand-in for the fields snippet's ClanLocks. */
function fakeLocks(o: { take?: Reply; holder?: Holder; takeOver?: Reply; ask?: Reply } = {}) {
  const calls: string[] = []
  let held = false
  let holder: Holder = o.holder ?? null
  return {
    calls,
    setHolder(h: Holder) { holder = h },
    take: (k: string) => { calls.push(`take:${k}`); const r = o.take ?? { ok: true, held: true }; if (r.held) held = true; else if (r.holder) holder = r.holder as Holder; return Promise.resolve(r) },
    takeOver: (k: string) => { calls.push(`takeOver:${k}`); const r = o.takeOver ?? { ok: true, held: true }; if (r.held) { held = true; holder = null } return Promise.resolve(r) },
    release: (k: string) => { calls.push(`release:${k}`); held = false; return Promise.resolve(null) },
    ask: (k: string) => { calls.push(`ask:${k}`); return Promise.resolve(o.ask ?? { ok: true, asked: true }) },
    touch: (k: string) => { calls.push(`touch:${k}`) },
    list: () => { calls.push('list'); return Promise.resolve({ ok: true }) },
    holder: () => holder,
    holds: () => held,
    me: () => 'ann@wk',
  }
}

function brief(o: { locks?: ReturnType<typeof fakeLocks>; post?: (route: string, body: Record<string, unknown>) => Promise<Reply> } = {}) {
  const data: Record<string, unknown> = { background: 'Pubs are quiet on Mondays.', insight: 'People want a reason to go out.' }
  const ids: Record<string, El> = { selPart: new El(), briefView: new El(), sideHint: new El(), stab: new El(), spSaved: new El(), spRat: new El('textarea') }
  const vals: Record<string, El> = {}, rows: Record<string, El> = {}
  for (const f of FIELDS) { vals[f.key] = new El(); rows[f.key] = new El('div', { '.val': vals[f.key] }) }
  const patches: unknown[][] = [], posts: [string, Record<string, unknown>][] = [], toasts: string[] = [], refreshed: string[] = []
  const store = new Map<string, string>()
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) } }
  const timers: number[] = []
  const locks = o.locks ?? fakeLocks()
  const env: Record<string, unknown> = {
    ClanLocks: locks,
    setTimeout: (_f: () => void, ms: number) => { timers.push(ms); return 1 }, clearTimeout: () => {},
    $: (id: string) => ids[id] ?? null,
    window: { localStorage: storage, getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
      clan: { patchData: (...a: unknown[]) => { patches.push(a); data[a[0] as string] = a[1]; return Promise.resolve({ ok: true }) }, setTitle: () => {},
        refreshData: (s: string) => { refreshed.push(s); return Promise.resolve(null) } } },
    document: { createElement: (t: string) => new El(t), createRange: () => { throw new Error('no ranges here') }, execCommand: () => true, querySelectorAll: () => [] },
    phase: 'doc', SEL: 'background', SEL_ITEM: null, PROV_INSPECT: false, HIST: null, EDIT: null,
    REGEN: {}, FIX: null, SAVED_T: null, REGEN_OPEN: null, REGEN_NOTE: '', REGEN_PRESETS: ['Shorter'], NEEDS_N: 0, READY_NUDGE: false, reduce: true,
    CHAIN: { state: 'ok' }, IC: { lock: '', unlock: '' }, WRITER: 'the Brief agent',
    AS_KINDS: ['prose'], AS_WORDS: { prose: 'Prose' }, TONES: ['plain'], TONE_WORDS: { plain: 'Plain' },
    get: (k: string) => data[k], esc, fieldOf: (k: string) => FIELDS.find(f => f.key === k) ?? null, headOf: (f: { label: string }) => f.label, partLabel: (f: { label: string }) => f.label,
    rowOf: (k: string) => rows[k] ?? null, docId: () => 'doc_1',
    valToText: (v: unknown) => (v == null ? '' : String(v)), short: (s: string) => String(s).slice(0, 48),
    approveLocked: () => false, docLocked: () => false, isLocked: () => false, isConf: () => false, isInternal: () => false, assumed: () => false, hasVal: (v: unknown) => v != null && v !== '',
    reopenedOf: () => null, reopenReason: () => '', canWrite: () => true,
    layoutItems: () => FIELDS.map(f => ({ key: f.key })), layoutIndex: (items: { key: string }[], k: string) => items.findIndex(i => i.key === k), layoutCanStep: () => [true, true],
    kindOf: () => 'prose', notesHtml: () => '', openQs: () => [], ownVerdictOf: () => null, crossVerdictsOf: () => [], proposalOf: () => null, noMiddleware: () => false,
    OSF: () => null, markItem: () => {}, bindNotes: () => {}, bindAnswers: () => {}, renderProv: () => {}, renderStructured: () => {},
    toast: (m: string) => { toasts.push(m) },
    hostPost: (route: string, body: Record<string, unknown>) => { posts.push([route, body]); return o.post ? o.post(route, body) : Promise.resolve({ ok: true, applied: false, contested: [route] }) },
    hostErrText: (r: { error?: string }) => (r && r.error) || 'That was not accepted.',
    select: () => {},
  }
  const names = ['renderSelPart', 'keepBtn', 'confBtn', 'intBtn', 'asmBooth', 'bindAsm', 'chipsHtml', 'regenHtml', 'lineCrumb', 'hintShown', 'isLine', 'canType',
    'draftKey', 'draftGet', 'draftPut', 'readNow', 'readSet', 'sameValue', 'draftFate', 'draftToPicker', 'heldWords', 'editText', 'editValue', 'startEdit',
    'editKeys', 'endEdit', 'cancelEdit', 'commitEdit', 'savedTick', 'shown', 'qPrio', 'qText',
    'lockTake', 'lockBlocked', 'lockBadgeOf', 'lockWaitHtml', 'lockAsk', 'lockTakeOver', 'lockLost', 'keepLostWords', 'lockAsked', 'lockGranted', 'agentWaitWords']
  const body = `var LOCK_WAIT=null, LOCK_T=null; ${names.map(n => fn(BM, n)).join('\n')}
    return { ${names.join(',')}, edit: function(){ return EDIT; }, wait: function(){ return LOCK_WAIT; } };`
  const T = new Function(...Object.keys(env), body)(...Object.values(env)) as Record<string, (...a: unknown[]) => unknown> & {
    edit(): null | { el: El; reason: string; taking?: boolean; locked?: boolean; asked?: string }; wait(): null | { key: string; asked: boolean } }
  return { T, ids, vals, rows, patches, posts, toasts, refreshed, store, data, locks, timers }
}

test('the part is taken before the first keystroke: no typing until it is this person’s, then it says so', async () => {
  const b = brief()
  b.T.startEdit(b.rows.background, FIELDS[0])
  const E = b.T.edit()!
  assert.deepEqual(b.locks.calls.slice(0, 1), ['take:background'])
  assert.equal(E.el.contentEditable, 'false', 'nothing can be typed yet')
  assert.equal(E.taking, true)
  assert.match(b.ids.selPart.innerHTML, /Checking that nobody else is writing this…/)
  await flush()
  assert.equal(E.el.contentEditable, 'plaintext-only')
  assert.equal(E.locked, true)
  assert.match(b.ids.selPart.innerHTML, /Others see that you are editing this part\./, 'your own held part shows')
  // Done with a change saves and lets go; the lock is let go only after the save.
  E.el.innerText = 'Pubs are quiet on Mondays, full on Fridays.'
  b.T.commitEdit()
  assert.ok(!b.locks.calls.includes('release:background'), 'held while the save is on its way')
  await flush()
  assert.ok(b.locks.calls.includes('release:background'))
  assert.equal(b.T.edit(), null)
})

test('Cancel lets go of the part', async () => {
  const b = brief()
  b.T.startEdit(b.rows.background, FIELDS[0]); await flush()
  b.T.cancelEdit()
  assert.ok(b.locks.calls.includes('release:background'))
})

test('someone got there first (L1): nothing was typed, so nothing is lost; the panel says who and offers Ask to release', async () => {
  const locks = fakeLocks({ take: { ok: true, held: false, holder: { name: 'Ann', person: 'ann@wk', mine: false, stale: false, canTakeOver: false, inMs: 90000 } } })
  const b = brief({ locks })
  b.T.startEdit(b.rows.background, FIELDS[0])
  await flush()
  assert.equal(b.T.edit(), null, 'the editor closed before anything was typed')
  const h = b.ids.selPart.innerHTML
  assert.match(h, /<p class="sp-lw-who">Ann is editing this\.<\/p>/)
  assert.match(h, /You can take over if Ann stops typing for 2 minutes\./)
  assert.match(h, /<button type="button" class="sp-btn" data-sp="ask">Ask to release<\/button>/)
  assert.match(h, /data-sp="takeover" disabled>Take over<\/button>/, 'Take over waits')
  assert.doesNotMatch(h, /data-sp="edit"/)
  assert.deepEqual(b.timers, [90300], 'the panel looks again when Take over opens')
})

test('a part someone holds, as this page heard, is not opened: the panel says who at once', () => {
  const b = brief({ locks: fakeLocks({ holder: { name: 'Ann', canTakeOver: false, inMs: 5000 } }) })
  b.T.startEdit(b.rows.background, FIELDS[0])
  assert.equal(b.T.edit(), null)
  assert.ok(!b.locks.calls.includes('take:background'))
  assert.match(b.ids.selPart.innerHTML, /Ann is editing this\./)
  assert.equal(b.T.lockBadgeOf('background'), ' <span class="lockbadge editing" title="Ann is editing this">Ann is editing</span>')
})

test('the same person in another tab, and a holder whose connection dropped, may be taken over at once (L4, L10)', () => {
  const mine = brief({ locks: fakeLocks({ holder: { name: 'Ann', mine: true, canTakeOver: true, inMs: 0 } }) })
  mine.T.startEdit(mine.rows.background, FIELDS[0])
  const h = mine.ids.selPart.innerHTML
  assert.match(h, /You are editing this in another tab\./)
  assert.doesNotMatch(h, /Ask to release/, 'nobody to ask')
  assert.match(h, /<button type="button" class="btn-primary" data-sp="takeover">Take over<\/button>/)
  assert.equal(mine.T.lockBadgeOf('background'), ' <span class="lockbadge editing" title="You are editing this in another tab">editing in another tab</span>')
  const gone = brief({ locks: fakeLocks({ holder: { name: 'Ann', stale: true, canTakeOver: true, inMs: 0 } }) })
  gone.T.startEdit(gone.rows.background, FIELDS[0])
  assert.match(gone.ids.selPart.innerHTML, /Ann’s connection dropped\. You can take over now\./)
})

test('Take over opens the editor and says what happens to the other person’s words (L3)', async () => {
  const locks = fakeLocks({ holder: { name: 'Ben', canTakeOver: true, inMs: 0 }, takeOver: { ok: true, held: true, from: { person: 'ben@wk', name: 'Ben' } } })
  const b = brief({ locks })
  b.T.startEdit(b.rows.background, FIELDS[0])
  await b.T.lockTakeOver(FIELDS[0])
  assert.ok(locks.calls.includes('takeOver:background'))
  assert.ok(b.T.edit(), 'writing now')
  assert.equal(b.T.edit()!.locked, true)
  assert.ok(b.toasts.some(t => t === 'You took over Background from Ben. Anything they had not saved is kept as a second version.'), b.toasts.join(' | '))
  // Not allowed yet: the server's words, and the panel stays.
  const no = brief({ locks: fakeLocks({ holder: { name: 'Ben', canTakeOver: false, inMs: 1 }, takeOver: { ok: false, held: false, error: 'Ben is editing this.' } }) })
  no.T.startEdit(no.rows.background, FIELDS[0])
  await no.T.lockTakeOver(FIELDS[0])
  assert.equal(no.T.edit(), null)
  assert.ok(no.toasts.includes('Ben is editing this.'))
})

test('Ask to release asks once and says what happens next; the holder is told where they write (L2)', async () => {
  const b = brief({ locks: fakeLocks({ holder: { name: 'Ben', canTakeOver: false, inMs: 0 } }) })
  b.T.startEdit(b.rows.background, FIELDS[0])
  await b.T.lockAsk(FIELDS[0])
  assert.deepEqual(b.T.wait(), { key: 'background', asked: true })
  assert.ok(b.toasts.includes('Asked Ben to release Background.'))
  const h = b.ids.selPart.innerHTML
  assert.match(h, /data-sp="ask" disabled>Asked<\/button>/)
  assert.match(h, /Ben has been asked\. The part is yours as soon as they finish\./)
  // When it passes to this person, the editor opens.
  b.locks.setHolder(null)
  b.T.lockGranted('background')
  assert.ok(b.T.edit())
  assert.ok(b.toasts.includes('Background is yours now.'))

  // The holder's side.
  const h2 = brief()
  h2.T.startEdit(h2.rows.background, FIELDS[0]); await flush()
  h2.T.lockAsked('background', { name: 'Ben' })
  assert.equal(h2.T.edit()!.asked, 'Ben')
  assert.match(h2.ids.selPart.innerHTML, /Ben asks to edit this part\. Done hands it over\./)
})

test('a page that lost its part sends the unsaved words to the picker as its own version, never written (L3, L10)', async () => {
  const b = brief()
  b.T.startEdit(b.rows.background, FIELDS[0]); await flush()
  b.T.edit()!.el.innerText = 'Mondays are slow, but quiz nights are full.'
  await b.T.lockLost('background', { name: 'Ben' })
  assert.equal(b.T.edit(), null)
  assert.equal(b.posts.length, 1)
  const [route, body] = b.posts[0]
  assert.equal(route, '/patch-data')
  assert.equal(body.hold, true, 'held as a second version even if nobody changed the part')
  assert.deepEqual(body.patch, { background: 'Mondays are slow, but quiz nights are full.' })
  assert.deepEqual(body.read, { background: 'Pubs are quiet on Mondays.' }, 'with what the words were written over')
  assert.equal(body.agent, 'human')
  assert.equal(b.data.background, 'Pubs are quiet on Mondays.', 'nothing written over the new holder')
  assert.ok(b.toasts.includes('Ben took over Background. Your unsaved words are kept as a second version: tap “two versions” to pick one.'))
  assert.ok(!b.store.has('napkin.brief.draft:doc_1:background'), 'the host holds them now')
  assert.deepEqual(b.refreshed, ['contested'])
})

test('lost with nothing typed adds no version (L6)', async () => {
  const b = brief()
  b.T.startEdit(b.rows.background, FIELDS[0]); await flush()
  await b.T.lockLost('background', { name: 'Ben' })
  assert.equal(b.posts.length, 0)
  assert.ok(b.toasts.includes('Ben is editing Background now.'))
})

test('lost while offline: the words stay on this device, held, and go to the picker when they can (L5)', async () => {
  let online = false
  const b = brief({ post: () => online ? Promise.resolve({ ok: true, applied: false, contested: ['background'] }) : Promise.reject(new Error('offline')) })
  b.T.startEdit(b.rows.background, FIELDS[0]); await flush()
  b.T.edit()!.el.innerText = 'Written on the train.'
  await b.T.lockLost('background', { name: 'Ben' })
  const kept = JSON.parse(b.store.get('napkin.brief.draft:doc_1:background') ?? 'null')
  assert.deepEqual(kept, { text: 'Written on the train.', reason: '', read: 'Pubs are quiet on Mondays.', held: true, lost: true })
  // Back online: the kept draft goes the same way (hold), and only then leaves the device.
  online = true
  await b.T.draftToPicker(FIELDS[0], kept)
  assert.equal(b.posts.length, 2)
  assert.equal(b.posts[1][1].hold, true)
  assert.ok(!b.store.has('napkin.brief.draft:doc_1:background'))
  assert.equal(b.patches.length, 0, 'never through a plain save')
})

test('the badge of two versions still shows beside who is writing; an agent waiting is said in plain words', () => {
  assert.match(fn(BM, 'fieldRow'), /versionsBadgeOf\(f\.key\)\+\s*\(typeof ClanLocks==='object'&&ClanLocks\?lockBadgeOf\(f\.key\):''\)\+/)
  const b = brief()
  assert.equal(b.T.agentWaitWords({ state: 'agent_waiting', fields: ['insight'], name: 'Draft Brief agent' }),
    'Draft Brief agent has a new version of Insight. It waits until whoever is writing it is done.')
  assert.equal(b.T.agentWaitWords({ state: 'agent_landed', fields: ['insight'], name: 'Draft Brief agent' }),
    'Draft Brief agent’s version of Insight is ready: tap “two versions” to pick one.')
  // The page listens for all of it, and only when the OS's locks are there.
  assert.match(BM, /if\(typeof ClanLocks==='object'&&ClanLocks\)\{\s*ClanLocks\.list\(\);/)
  assert.match(BM, /window\.addEventListener\('clan:edit-lock-lost', function\(e\)\{ var d=e\.detail\|\|\{\}; lockLost\(d\.field, d\.by\); \}\);/)
  assert.match(fn(BM, 'renderSelPart'), /else if\(a==='takeover'\) lockTakeOver\(f\);/)
})
