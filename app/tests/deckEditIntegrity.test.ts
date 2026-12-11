// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Review B (editing and data integrity), page side. Blocker 1, the stuck line: the page laid the newest entry on a part over the built
// deck whether or not the engine applied it, so one skipped edit made every later edit and Undo stale too. The engine now says what it
// did (deck.meta.slide_edits {applied, theirs, skipped}, built_review.skipped); the page lays over only entries the build applied or has
// not seen, takes base_sha from the built words once the newest entry was skipped, and says 'Not applied: <why>'. Blocker 2, lost
// updates: every write sent the whole review.edits, and the host's merge replaces arrays; now a write names only its new entry and the
// host appends it (append_keys). Major 3: a vouch carries the fingerprint of the words vouched for. Major 5: a refused save says so.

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
const ctx = vm.createContext({})
vm.runInContext(logicRun, ctx)
const DB = vm.runInContext('DeckBooth', ctx) as Fx
const SL = vm.runInContext('DeckSlide', ctx) as Fx
const L = vm.runInContext('DeckLogic', ctx) as Fx
const plain = (v: unknown) => JSON.parse(JSON.stringify(v))
const sha = (v: unknown) => DB.fingerprint(v).slice(0, 12)

// ── an invented deck: Harrow & Pike Tea, one line the person edits ──
const ORIG = 'Tea that keeps the evening slow.', REBUILT = 'Slow evenings, poured by Harrow & Pike.'
const deck = (line: string, meta: Fx = {}): Fx => ({
  meta: { client: 'Harrow & Pike', project: 'Evening blend', built_at: '2026-12-06T09:00:00', ...meta },
  order: ['s01', 's02'], appendix_ids: [], appendix_count: 0,
  slides: {
    s01: { type: 'title', title: 'Evening blend', blocks: [], claims: [], requirements: [] },
    s02: { type: 'insight', title: 'Evenings slow down', blocks: [{ kind: 'text', text: line }], claims: [], requirements: [], notes: 'Say it softly.' },
  },
})
const doc = (line: string, edits: Fx[], meta: Fx = {}): Fx => ({ run: { state: 'done', stages: [] }, evidence: {}, intake: { verified: {} }, deck: deck(line, meta), review: { edits } })
/** The document's log after a write: the host appends the patch's entries (append_keys), as napkin-host does. */
const appended = (d: Fx, patch: Fx): Fx => ({ ...d, review: { ...d.review, edits: [...(d.review?.edits || []), ...patch.review.edits] } })
const STALE = 'the line changed since this edit was made, so it was not applied: your words are kept in its History; edit it again'

test('blocker 1: an edit the rebuild skipped is never laid over the line; the next edit and its Undo are made on the built words', () => {
  // the person edits the line; a later Make this slide again writes it afresh, so the next build skips the hand edit (stale)
  const e1 = DB.editPatch(doc(ORIG, []), 's02.b0', 'words', { before: ORIG, after: 'Tea for the slow part of the evening.' }, 'human:ann', 't1', 'ed_1').review.edits[0]
  assert.equal(e1.base_sha, sha(ORIG))
  const rebuilt = doc(REBUILT, [e1], {
    slide_edits: { applied: [], skipped: [{ id: 'ed_1', part: 's02.b0', slide: 's02', why: 'edit ed_1 ' + STALE }] },
    built_review: { edits: [], rewrites: [], appendix: [], skipped: [{ id: 'ed_1', why: 'edit ed_1 ' + STALE }] },
  })
  const now = DB.partNow(rebuilt, 's02.b0')
  assert.equal(now.text, null, 'the slide holds what the build left there: the rebuilt words')
  assert.equal(now.last, null, 'Undo never names a skipped entry')
  assert.equal(DB.partValue(rebuilt, 's02.b0'), REBUILT)
  assert.equal(DB.partSha(rebuilt, 's02.b0'), sha(REBUILT), 'base_sha from deck.json once the newest entry was skipped')
  assert.equal(DB.undoPatch(rebuilt, 's02.b0', REBUILT, 'human:ann', 't2', 'ed_x'), null, 'nothing in force to undo')
  // the part view says so, in plain words, with no id
  const m = DB.model(rebuilt, DB.parseRef('part:s02.b0'))
  assert.equal(m.text, REBUILT)
  assert.match(m.skipped, /^The line changed since this edit was made: your words are kept in its History; edit it again\.$/)
  assert.equal(/ed_1/.test(m.skipped), false)
  assert.equal(m.history[0].skipped, m.skipped)
  assert.equal(m.history[0].undo, false)
  assert.equal(m.lastDid, '', 'no Saved line for a change that is not on the slide')
  // the next edit applies: made on the rebuilt words
  const e2 = DB.editPatch(rebuilt, 's02.b0', 'words', { before: REBUILT, after: 'Slow evenings, poured slowly.' }, 'human:ann', 't2', 'ed_2')
  assert.equal(e2.review.edits.length, 1, 'only the new entry: the host appends it')
  assert.deepEqual(plain([e2.review.edits[0].before, e2.review.edits[0].base_sha]), [REBUILT, sha(REBUILT)])
  const two = appended(rebuilt, e2)
  assert.equal(DB.partNow(two, 's02.b0').text, 'Slow evenings, poured slowly.')
  assert.equal(DB.model(two, DB.parseRef('part:s02.b0')).skipped, '', 'the newest entry is in force: no Not applied line')
  // and its Undo names it, putting back the rebuilt words (never the skipped edit's)
  const u = DB.undoPatch(two, 's02.b0', REBUILT, 'human:ann', 't3', 'ed_3').review.edits[0]
  assert.deepEqual(plain([u.undoes, u.after, u.base_sha]), ['ed_2', REBUILT, sha('Slow evenings, poured slowly.')])
  assert.equal(DB.partNow(appended(two, { review: { edits: [u] } }), 's02.b0').text, REBUILT)
})

test('blocker 1: a quiet skip is not a Not applied line; an older deck with no record lays every entry over, as before', () => {
  const e1 = { id: 'ed_1', part: 's02.b0', op: 'words', before: ORIG, after: 'Hand words.', base_sha: sha(ORIG), note: '', by: 'human:ann', at: 't1' }
  const quiet = doc(REBUILT, [e1], { slide_edits: { applied: [], skipped: [{ id: 'ed_1', part: 's02.b0', why: 'Make this slide again, asked after this change, wrote the slide again: the later ask stands', quiet: true }] } })
  const m = DB.model(quiet, DB.parseRef('part:s02.b0'))
  assert.deepEqual(plain([m.text, m.skipped, m.history[0].skipped, m.history[0].quiet]), [REBUILT, '', '', true])
  const old = doc(ORIG, [e1])
  assert.equal(DB.partNow(old, 's02.b0').text, 'Hand words.', 'no deck.meta.slide_edits: the page reads the log as it did')
  // an applied entry stays laid over (the deck holds the same words): the person's chip and Undo stand
  const applied = doc('Hand words.', [e1], { slide_edits: { applied: ['ed_1'], skipped: [] }, built_review: { edits: ['ed_1'], rewrites: [], appendix: [] } })
  assert.equal(DB.partNow(applied, 's02.b0').last.id, 'ed_1')
})

test('Update the files: a loud skip is not counted as built (nor as a change a build would put in); an edit and its undo count as none', () => {
  const e1 = { id: 'ed_1', part: 's02.b0', op: 'words', before: ORIG, after: 'Hand words.', base_sha: sha(ORIG), note: '', by: 'human:ann', at: 't1' }
  const meta = { slide_edits: { applied: [], skipped: [{ id: 'ed_1', part: 's02.b0', why: STALE }] }, built_review: { edits: [], rewrites: [], appendix: [], skipped: [{ id: 'ed_1', why: STALE }] } }
  const d = doc(REBUILT, [e1], meta)
  assert.deepEqual(plain([SL.unbuilt(d).total, SL.unbuilt(d).notApplied]), [0, 1], 'not in the files, and said on its line: building again would skip it again')
  // item 9: an edit and its undo that leave the line as built are no change; two edits on one line are one
  const e2 = { id: 'ed_2', part: 's02.b0', op: 'words', before: REBUILT, after: 'One.', base_sha: sha(REBUILT), note: '', by: 'human:ann', at: 't2' }
  const e3 = { id: 'ed_3', part: 's02.b0', op: 'words', before: 'One.', after: 'Two.', base_sha: sha('One.'), note: '', by: 'human:ann', at: 't3' }
  assert.equal(SL.unbuilt(doc(REBUILT, [e1, e2, e3], meta)).total, 1, 'two edits on one line: one change')
  const u3 = { id: 'ed_4', part: 's02.b0', op: 'undo', undoes: 'ed_3', before: 'Two.', after: 'One.', base_sha: sha('Two.'), note: '', by: 'human:ann', at: 't4' }
  const u2 = { id: 'ed_5', part: 's02.b0', op: 'undo', undoes: 'ed_2', before: 'One.', after: REBUILT, base_sha: sha('One.'), note: '', by: 'human:ann', at: 't5' }
  assert.equal(SL.unbuilt(doc(REBUILT, [e1, e2, e3, u3, u2], meta)).total, 0, 'every edit undone: the line is as built, nothing to update')
  // notes: a change and its undo are none; a notes change that holds is one
  const n1 = SL.notesPatch(doc(REBUILT, []), 's02', 'Say it slowly.', 'human:ann', '2026-12-06T10:00:00.000Z').review.edits[0]
  const withNote = doc(REBUILT, [n1])
  assert.equal(SL.unbuilt(withNote).total, 1)
  const nu = SL.undoNotesPatch(withNote, 's02', 'human:ann', '2026-12-06T10:01:00.000Z').review.edits[0]
  assert.equal(SL.unbuilt(appended(withNote, { review: { edits: [nu] } })).total, 0)
})

test('blocker 2: two overlapping saves and a stale tab: each write names only its own entry, and the host keeps all of them', () => {
  // the host's log, as napkin-host leaves it after a write with append_keys ['review.edits'] (crates/napkin-host tests: routes.rs)
  let host = doc(ORIG, [])
  const tabA = host, tabB = host   // both tabs opened the deck with an empty log
  const a1 = DB.editPatch(tabA, 's02.b0', 'words', { before: ORIG, after: 'A one.' }, 'human:ann', 't1', 'ed_a1')
  const a2 = DB.editPatch(appended(tabA, a1), 's01.title', 'words', { before: 'Evening blend', after: 'The evening blend' }, 'human:ann', 't2', 'ed_a2')
  // the second save lands before the first (out of order); the stale tab B, which never saw either, saves too
  const b1 = DB.editPatch(tabB, 's02.b0', 'words', { before: ORIG, after: 'B one.' }, 'human:bo', 't3', 'ed_b1')
  for (const p of [a2, a1, b1]) { assert.equal(p.review.edits.length, 1); host = appended(host, p) }
  assert.deepEqual(plain(host.review.edits.map((e: Fx) => e.id)), ['ed_a2', 'ed_a1', 'ed_b1'], 'no entry lost: a whole-log write would have kept only tab B’s')
  // tab B's entry was made on the words it saw, so the engine refuses it as stale rather than laying it over tab A's in silence
  assert.equal(host.review.edits[2].base_sha, sha(ORIG))
  // the same for the other logs the page writes: the asks to write a line again, the moves, a slide made again
  const rw = DB.rewritePatch(host, 's01.title', '', 'human:ann', 't4', 'rw_1')
  assert.deepEqual(plain(Object.keys(rw.review)), ['rewrites'])
  assert.equal(rw.review.rewrites.length, 1)
  assert.equal(SL.appendixPatch(doc(ORIG, []), 's02', 'appendix', 'human:ann', '2026-12-06T10:00:00.000Z').review.appendix.length, 1)
  assert.equal(SL.againPatch(host, 's02', '', 'human:ann', '2026-12-06T10:00:00.000Z').review.edits.length, 1)
})

test('base_sha is the part as the person saw it when they opened it to write, not when they pressed Done', () => {
  const d = doc(ORIG, [])
  const open = DB.partOpen(d, 's02.b0')
  assert.deepEqual(plain(open), { value: ORIG, sha: sha(ORIG) })
  // another tab changes the line while this one types
  const other = appended(d, DB.editPatch(d, 's02.b0', 'words', { before: ORIG, after: 'Other tab.' }, 'human:bo', 't1', 'ed_o'))
  const mine = DB.editPatch(other, 's02.b0', 'words', { before: ORIG, after: 'Mine.', open }, 'human:ann', 't2', 'ed_m').review.edits[0]
  assert.deepEqual(plain([mine.before, mine.base_sha]), [ORIG, sha(ORIG)], 'made on what was open: the engine refuses it as stale, never over the other tab’s words in silence')
  assert.equal(DB.editPatch(other, 's02.b0', 'words', { before: 'Other tab.', after: 'Mine.' }, 'human:ann', 't2', 'ed_n').review.edits[0].base_sha, sha('Other tab.'), 'without o.open: the words now')
})

test('major 3: a vouch carries the fingerprint of the words vouched for (sha); a bad one is left out', () => {
  assert.deepEqual(plain(L.verifyPatch('s02.b0', 't', sha('Up 12% in a year.'))), { intake: { verified: { 's02.b0': { by: 'human', at: 't', sha: sha('Up 12% in a year.') } } } })
  assert.deepEqual(plain(L.verifyPatch('s02.b0', 't', 'not hex')), { intake: { verified: { 's02.b0': { by: 'human', at: 't' } } } })
})

test('the engine’s caps on the page: speaker notes over 2,000 characters are not written; an empty line is refused', () => {
  const d = doc(ORIG, [])
  assert.equal(SL.NOTES_MAX, 2000)
  assert.equal(SL.notesPatch(d, 's02', 'x'.repeat(2001), 'human:ann', '2026-12-06T10:00:00.000Z'), null)
  assert.ok(SL.notesPatch(d, 's02', 'x'.repeat(2000), 'human:ann', '2026-12-06T10:00:00.000Z'))
  assert.equal(DB.editPatch(d, 's02.b0', 'words', { before: ORIG, after: '   ' }, 'human:ann', 't', 'ed_e'), null)
  assert.match(html, /if \(!after\) \{ toast\('A line needs words\. Write some, or press Esc to put back what was there\.'\)/, 'the existing message')
  assert.match(html, /Keep the speaker notes under 2,000 characters/)
})

// ── the page: a refused save is said, leaves PENDING, and is never toasted as Saved ──
function mount(data: Fx, reply: unknown) {
  const writes: { obj: Fx; o: Fx }[] = [], handlers: Record<string, ((e: unknown) => void)[]> = {}
  const app = { innerHTML: '' }, attrs: Record<string, string> = {}
  const toastEl = { textContent: '', classList: { add() {}, remove() {} }, setAttribute: (k: string, v: string) => { attrs[k] = v }, _t: 0 }
  const els: Fx = { app, toast: toastEl, slNotesEd: { innerText: 'Pour it slowly.' } }
  const docu = { getElementById: (id: string) => els[id] ?? null, addEventListener: (t: string, f: (e: unknown) => void) => { (handlers[t] ||= []).push(f) },
    createElement: () => ({ id: '', textContent: '' }), head: { appendChild() {} }, title: '', querySelector: () => ({ focus() {} }) }
  const win = { __CLAN__: { data }, addEventListener: () => {},
    clan: { me: () => Promise.resolve({ actor: 'human:ann', id: 'ann' }), patchData: (obj: Fx, o: Fx) => { writes.push({ obj, o }); return typeof reply === 'function' ? reply() : Promise.resolve(reply) } } }
  const src = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).pop()!
  const c = vm.createContext({ window: win, document: docu, navigator: { userAgent: 'Mac' }, fetch: undefined, Promise, atob, TextDecoder, Uint8Array, setTimeout, clearTimeout, Date })
  vm.runInContext(logicRun, c)
  vm.runInContext(src, c)
  const click = (a: Record<string, string>) => handlers.click.forEach(h => h({ target: { closest: () => ({ dataset: a, id: '' }) } }))
  return { app, writes, click, toastEl, attrs }
}
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r)) }

test('major 5: a save the host refuses (the 500-entry cap) says so in plain words, is never toasted as Saved, and sends append_keys', async () => {
  const m = mount(doc(ORIG, []), { ok: false, error: "'review.edits' holds 501 entries; at most 500" })
  m.click({ slide: 's02' })
  m.click({ slideAct: 'notes', sid: 's02' })
  m.click({ slideAct: 'notes-save', sid: 's02' })
  await settle()
  const w = m.writes.find(x => x.o.action === 'speaker notes s02')!
  assert.deepEqual(plain(w.o.append_keys), ['review.edits'], 'the host appends the entry to the log')
  assert.equal(w.obj.review.edits.length, 1)
  assert.equal(m.toastEl.textContent, 'Not saved: this deck holds as many changes as it can keep. Update the files, then ask Napkin to make room for more.')
  assert.equal(m.attrs.role, 'alert', 'an error is announced at once')
  // a lost write (the host never answered) says so too
  const n = mount(doc(ORIG, []), () => Promise.reject(new Error('network down')))
  n.click({ slide: 's02' }); n.click({ slideAct: 'notes', sid: 's02' }); n.click({ slideAct: 'notes-save', sid: 's02' })
  await settle()
  assert.match(n.toastEl.textContent, /^Not saved: the change did not reach the document/)
  // a good save: Saved, as before
  const g = mount(doc(ORIG, []), { ok: true })
  g.click({ slide: 's02' }); g.click({ slideAct: 'notes', sid: 's02' }); g.click({ slideAct: 'notes-save', sid: 's02' })
  await settle()
  assert.match(g.toastEl.textContent, /^Saved\./)
  assert.equal(g.attrs.role, 'status')
})

test('RT1 18: a supply card answered after the build is a change the files do not hold yet, so Update the files is offered', () => {
  const built = doc('Line as built.', [], { built_at: '2026-12-11T02:50:11' })
  assert.equal(SL.unbuilt(built).total, 0)
  const late = { ...built, intake: { ...built.intake, answers: { q_supply_team: { text: 'Maya Patel, account director', at: '2026-12-11T02:55:00.000Z' } } } }
  assert.deepEqual([SL.unbuilt(late).total, SL.unbuilt(late).answers], [1, 1])
  const early = { ...built, intake: { ...built.intake, answers: { q_supply_team: { text: 'Maya', at: '2026-12-11T02:40:00.000Z' }, q_x: { skipped: true, at: '2026-12-11T03:00:00.000Z' } } } }
  assert.equal(SL.unbuilt(early).total, 0, 'answered before the build (it is on the slides), or skipped: nothing to update')
})
