// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Multi-user sync, step 0: the Deck's gate log. Every approve, edit or retry at a gate is a run.decisions entry (and an ask is a
// run.gate_requests entry too). Each page used to write the whole list back, built from what it had read, and the host's merge
// replaces arrays, so two people signing off at once lost one decision 30 times in 30 (baseline C2b). Now a write names only its
// new entry and the host appends it (append_keys ['run.decisions'], as review.edits), and the approver is the signed-in person
// (human:<id>), not 'You'. Documents written before hold the same array, so they read as they did.

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'
import { parseYaml } from './deckMakerYaml'

let root = new URL('.', import.meta.url)
while (!existsSync(new URL('package.json', root))) root = new URL('..', root)
const html = readFileSync(new URL('templates/deck-maker/index.html', root), 'utf8')
const logicSrc = /<script id="deck-logic">([\s\S]*?)<\/script>/.exec(html)![1]
const sphereDir = new URL('templates/shared/agent-sphere/', root)
const engine = `(function (window) {\n${['finish.js', 'agent-view.js', 'extra.js', 'roles.js'].map(f => readFileSync(new URL(f, sphereDir), 'utf8')).join('\n')}\n})(globalThis);\n`
const logicRun = engine + logicSrc
type Fx = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const L = vm.runInNewContext(`${logicRun}; DeckLogic`) as Fx
const plain = (v: unknown) => JSON.parse(JSON.stringify(v))
const fixture = (name: string) => parseYaml(readFileSync(new URL(`templates/deck-maker/example/states/${name}.yaml`, root), 'utf8')) as Fx

// ── the host's write, as napkin-host's patch_data does it: each dotted append key gets the document's array with the patch's
// items after it (ops/edit.rs nested_appends), then an RFC 7396 merge ──
const isRec = (v: unknown): v is Fx => v !== null && typeof v === 'object' && !Array.isArray(v)
function merge(t: unknown, p: unknown): unknown {
  if (!isRec(p)) return p
  const o: Fx = isRec(t) ? { ...t } : {}
  for (const k of Object.keys(p)) { if (p[k] === null) delete o[k]; else o[k] = merge(o[k], p[k]) }
  return o
}
function hostWrite(doc: Fx, patch: Fx, appendKeys: string[]): Fx {
  const p = plain(patch)
  for (const key of appendKeys) {
    const path = key.split('.')
    const parent = path.slice(0, -1).reduce((v: Fx | undefined, s) => (isRec(v) ? v[s] : undefined), p)
    const last = path[path.length - 1]
    if (!isRec(parent) || !(last in parent)) continue
    const have = path.reduce((v: unknown, s) => (isRec(v) ? v[s] : undefined), doc)
    parent[last] = [...(Array.isArray(have) ? have : []), ...(Array.isArray(parent[last]) ? parent[last] : [parent[last]])]
  }
  return merge(doc, p) as Fx
}
const RUN_LOGS = ['run.decisions', 'run.gate_requests']

test('two people at the same open gate: one approves, the other asks for an edit; both decisions are kept, in either order', () => {
  const doc = fixture('gate2')   // an older document: run.decisions already holds gate 1's approval, by 'Sai'
  const read = doc.run   // both pages read the same run
  const ann = { run: L.humanApproval(read, 'territories', 'human:ann@wk', '2026-12-08T10:00:00.000Z', { picked: 't2' }) }
  const bo = { run: L.gateRequest(read, 'territories', 'edit', 'human:bo@wk', '2026-12-08T10:00:00.050Z') }
  assert.equal(ann.run.decisions.length, 1, 'a write names only its own entry')
  assert.equal(bo.run.decisions.length, 1)
  for (const order of [[ann, bo], [bo, ann]]) {
    const after = order.reduce((d, w) => hostWrite(d, w, RUN_LOGS), doc)
    const got = after.run.decisions.map((d: Fx) => [d.gate, d.kind, d.by])
    assert.deepEqual(got[0], ['storyline', 'approve', 'Sai'], 'the older entry stays first')
    assert.equal(got.length, 3, 'no decision lost: a whole-list write kept only the last writer’s')
    assert.ok(got.some((g: string[]) => g[1] === 'approve' && g[2] === 'human:ann@wk'), 'Ann’s approval is kept')
    assert.ok(got.some((g: string[]) => g[1] === 'edit' && g[2] === 'human:bo@wk'), 'Bo’s edit is kept')
    assert.equal(after.run.gate_requests.length, 1, 'Bo’s ask is kept')
    assert.equal(after.run.approvals.territories.by, 'human:ann@wk')
    assert.equal(after.run.approvals.storyline.by, 'Sai', 'the earlier approval is kept')
  }
})

test('two people approve the same gate at once (two tabs, or two people): both decisions are in the log', () => {
  const doc = fixture('gate3')
  const before = doc.run.decisions.length
  const a = { run: L.humanApproval(doc.run, 'idea', 'human:ann@wk', 't1') }
  const b = { run: L.humanApproval(doc.run, 'idea', 'human:bo@wk', 't2') }
  const after = hostWrite(hostWrite(doc, a, RUN_LOGS), b, RUN_LOGS)
  assert.equal(after.run.decisions.length, before + 2)
  assert.deepEqual(plain(after.run.decisions.slice(-2).map((d: Fx) => d.by)), ['human:ann@wk', 'human:bo@wk'])
  // without append_keys (an old page, or the shape every page sent before): the host replaces the array and one is lost
  const lossy = (w: Fx) => ({ run: { ...w.run, decisions: [...doc.run.decisions, ...w.run.decisions] } })
  const old = hostWrite(hostWrite(doc, lossy(a), []), lossy(b), [])
  assert.equal(old.run.decisions.length, before + 1, 'the bug this fixes: the whole-list write drops the other person’s entry')
})

test('approveDeck and every gate ask carry only their new entries; the logs stay arrays, as older documents hold them', () => {
  const r = fixture('review-ready').run
  const d = L.approveDeck(r, 'human:ann@wk', 't')
  assert.deepEqual(plain(d.decisions), [{ gate: 'deck', kind: 'approve', by: 'human:ann@wk', at: 't' }])
  const doc = { run: r }
  const after = hostWrite(doc, { run: d }, RUN_LOGS)
  assert.deepEqual(plain(after.run.decisions.slice(0, r.decisions.length)), plain(r.decisions), 'the older entries are kept, unchanged')
  assert.equal(after.run.decisions.length, r.decisions.length + 1)
  const g3 = fixture('gate3').run
  const ask = L.gateRequest(g3, 'idea', 'retry', 'human:bo@wk', 't', { id: 'gr_1', note: 'braver' })
  assert.equal(ask.gate_requests.length, 1)
  assert.equal(ask.decisions.length, 1)
})

test('who approved, in words: the signed-in person by id, You where no shell answered, older words as written', () => {
  assert.equal(L.approverName('human:keith@wk'), 'keith@wk')
  assert.equal(L.approverName('human:you'), 'You')
  assert.equal(L.approverName('You'), 'You', 'an older document')
  assert.equal(L.approverName('Sai'), 'Sai')
  assert.equal(L.approverName(undefined), '')
  const rows = plain(L.historyRows({ approvals: { storyline: { by: 'human:keith@wk', at: 't0', decision: 'approve' }, territories: { by: 'You' } } }))
  assert.deepEqual(rows.map((x: Fx) => x.text), ['keith@wk approved the storyline', 'You approved the territories'])
  const ok = fixture('export-ready')
  ok.run.approvals.deck.by = 'human:aoife@wk'
  assert.equal(L.deckApproval(ok).by, 'aoife@wk')
})

// ── the page: Approve writes the signed-in person and asks the host to append ──
function mount(data: Fx, me: unknown) {
  const writes: { obj: Fx; o: Fx }[] = [], handlers: Record<string, ((e: unknown) => void)[]> = {}
  const app = { innerHTML: '' }
  const toastEl = { textContent: '', classList: { add() {}, remove() {} }, setAttribute() {}, _t: 0 }
  const els: Fx = { app, toast: toastEl }
  const docu = { getElementById: (id: string) => els[id] ?? null, addEventListener: (t: string, f: (e: unknown) => void) => { (handlers[t] ||= []).push(f) },
    createElement: () => ({ id: '', textContent: '' }), head: { appendChild() {} }, title: '' }
  const win = { __CLAN__: { data }, addEventListener: (t: string, f: (e: unknown) => void) => { (handlers['win:' + t] ||= []).push(f) },
    clan: { ...(me !== undefined ? { me: () => Promise.resolve(me) } : {}), patchData: (obj: Fx, o: Fx) => { writes.push({ obj, o }); return Promise.resolve({ ok: true }) } } }
  const src = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).pop()!
  const c = vm.createContext({ window: win, document: docu, navigator: { userAgent: 'Mac' }, fetch: undefined, Promise, atob, TextDecoder, Uint8Array, setTimeout, clearTimeout, Date })
  vm.runInContext(logicRun, c)
  vm.runInContext(src, c)
  const click = (a: Record<string, string>, id = '') => handlers.click.forEach(h => h({ target: { closest: () => ({ dataset: a, id }) } }))
  const fire = (t: string) => (handlers['win:' + t] || []).forEach(h => h({}))
  return { writes, click, fire }
}
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r)) }

test('Approve at a gate records the signed-in person (human:<id>) and sends append_keys for the run’s logs', async () => {
  const m = mount(fixture('gate2'), { actor: 'human:keith@wk', id: 'keith@wk', name: 'Keith' })
  m.fire('load')   // the page asks the shell who is signed in once it has loaded
  await settle()
  m.click({}, 'approve')
  await settle()
  const w = m.writes.find(x => /^approve /.test(String(x.o.action)))!
  assert.ok(w, 'Approve wrote')
  assert.equal(w.obj.run.approvals.territories.by, 'human:keith@wk', 'not You')
  assert.deepEqual(plain(w.obj.run.decisions.map((d: Fx) => [d.gate, d.kind, d.by])), [['territories', 'approve', 'human:keith@wk']], 'only the new entry')
  assert.deepEqual(plain(w.o.append_keys), ['run.decisions'], 'the host appends it to the log')
})

test('Edit at a gate sends both run logs as appends; with no shell to ask, the approver stays You', async () => {
  const m = mount(fixture('gate2'), undefined)
  m.fire('load')
  await settle()
  m.click({ edit: 'territories' })
  await settle()
  const w = m.writes.find(x => /^edit /.test(String(x.o.action)))!
  assert.ok(w, 'Edit wrote')
  assert.deepEqual(plain(w.o.append_keys), ['run.decisions', 'run.gate_requests'])
  assert.equal(w.obj.run.gate_requests.length, 1)
  assert.equal(w.obj.run.decisions[0].by, 'You', 'no clan.me: the page opened on its own')
})
