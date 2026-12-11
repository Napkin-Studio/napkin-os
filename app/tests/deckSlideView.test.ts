// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Package 67 (owner, 2026-12-06): the slide view in the Booth acts on the whole slide. A click on the big slide's empty area or its
// title bar, a slide picked in the rail, or Why this slide opens it: a crumb back (← Deck › Slide 03), Make this slide again with a
// note, Move to appendix or Bring back, Built from (every source on the slide), Why this slide, Layout, the speaker notes written by
// hand, History. No keep-lock, no ask-first: each change is written as the person's (review.edits, review.appendix, look.layouts) and
// the deck builds again for what it draws. Esc, or a click outside the slide, goes back to the whole deck.

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'
import { validate, type Schema } from './schemaCheck'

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

// ── an invented deck: a cover, an insight with a sourced figure and an unsourced one, an audience slide drawn in a layout with two
// others it fits, a close; one appendix slide behind them ──
const slide = (type: string, title: string, more: Fx = {}) => ({ type, section: type === 'title' ? 'Opening' : 'The story', title, status: 'from_source', blocks: [], claims: [], requirements: [], ...more })
const deck = (): Fx => ({
  meta: { client: 'Copperell Home', project: 'Refill launch', built_at: '2026-12-06T09:00:00' },
  order: ['s01', 's02', 's03', 's04'], appendix_ids: ['s05'], appendix_count: 1,
  requirements: { R1: { id: 'R1', kind: 'objective', text: 'Make refills the habit', ref: 'brief:objectives' } },
  slides: {
    s01: slide('title', 'Refill, made to stay', { blocks: [{ kind: 'text', text: 'A response to the brief.' }] }),
    s02: slide('insight', 'People keep jars', { requirements: ['R1'],
      blocks: [{ kind: 'bullets', text: '3 in 5 shoppers keep a glass jar for a year.', refs: ['f_ab12cd'], basis: 'sourced' }, { kind: 'bullets', text: 'Refills up 20% in a year.', basis: 'sourced' }],
      claims: [{ text: '3 in 5 shoppers keep a glass jar for a year.', refs: ['f_ab12cd'], basis: 'sourced' }], notes: 'Say it plainly.' }),
    s03: slide('audience', 'People who keep things', { blocks: [{ kind: 'text', text: 'They buy once and keep.', refs: ['brief:audience'] }],
      layout: { id: 'big_statement', chosen_by: 'plan', alternatives: ['cards', 'quote_led', 'big_statement'] } }),
    s04: slide('close', 'Thank you'),
    s05: slide('proof', 'Why glass, why now', { blocks: [{ kind: 'text', text: 'Glass comes back.' }] }),
  },
})
const doc = (over: Fx = {}): Fx => ({
  inputs: { prompt: { client: 'Copperell Home', project: 'Refill launch', text: 'A launch deck for the refill jar.' } },
  run: { state: 'done', stages: [], gate: null, approvals: {} },
  evidence: { f_ab12cd: { kind: 'research finding', text: 'finding: 3 in 5 shoppers keep a glass jar for a year.' }, 'brief:audience': { kind: 'brief', text: 'People who keep things.' } },
  deck: deck(), validation: { errors: 0 }, intake: { questions: [], answers: {}, verified: {} },
  ...over,
})

// ── the logic ──
test('Move to appendix and Bring back: the person\'s move, the latest per slide winning; never the cover, never twice', () => {
  const d = doc()
  assert.deepEqual(plain(S.appendixPatch(d, 's03', 'appendix', BY, AT)), { review: { appendix: [{ id: 'ax_20261206100000000_1', slide: 's03', title: 'People who keep things', to: 'appendix', by: BY, at: AT }] } })
  assert.equal(S.appendixPatch(d, 's01', 'appendix', BY, AT), null, 'the cover stays at the front')
  assert.equal(S.appendixPatch(d, 's03', 'story', BY, AT), null, 'not moved: nothing to bring back')
  assert.equal(S.appendixPatch(d, 's03', 'appendix', 'Ann', AT), null, 'a person: human:<id>')
  assert.equal(S.appendixPatch(d, 's05', 'appendix', BY, AT), null, 'an appendix slide is not moved there again')
  // asked, not built yet: it waits; Bring back undoes the ask
  const asked = doc({ review: S.appendixPatch(d, 's03', 'appendix', BY, AT).review })
  assert.deepEqual(plain(S.appendixState(asked, 's03')), { presented: true, inAppendix: false, cover: false, moved: true, mine: true, canMove: false, canBring: true, waiting: true, refused: '' })
  const back = S.appendixPatch(asked, 's03', 'story', BY, AT).review.appendix
  assert.deepEqual(plain(back.map((m: Fx) => m.to)), ['story'], 'append only: the write names only its new move; the host adds it (append_keys)')
  // built: it sits behind the divider, by the person's hand; the build's refusal is said
  const built = doc({ review: { appendix: [{ id: 'ax1', slide: 's03', title: 'People who keep things', to: 'appendix', by: BY, at: AT }] } })
  built.deck.order = ['s01', 's02', 's04']; built.deck.appendix_ids = ['s03', 's05']
  const st = S.appendixState(built, 's03')
  assert.ok(st.inAppendix && !st.presented && st.canBring && !st.waiting)
  assert.equal(S.label(built, 's03'), 'Appendix A1')
  built.deck.meta.appendix_moves = { moved: [], back: [], refused: [{ slide: 's03', title: 'People who keep things', why: 'The deck is at its 15-slide limit' }] }
  assert.equal(S.appendixState(built, 's03').refused, 'The deck is at its 15-slide limit')
  // the document's schema takes the moves, and only well-formed ones
  const schema = JSON.parse(readFileSync(new URL('templates/deck-maker/schema.json', root), 'utf8')) as Schema
  const rv = (schema as Fx).properties.review as Schema
  assert.deepEqual(validate({ appendix: back }, rv), [])
  assert.notDeepEqual(validate({ appendix: [{ ...back[0], to: 'reserve' }] }, rv), [], 'the appendix is not the held-back reserve')
  assert.notDeepEqual(validate({ appendix: [{ ...back[0], by: 'Ann' }] }, rv), [])
})

test('Make this slide again: a slide_again entry with the note; the build\'s record says before and after; Undo takes back the latest', () => {
  const d = doc()
  const p = S.againPatch(d, 's02', '  Make it warmer  ', BY, AT)
  assert.deepEqual(plain(p), { review: { edits: [{ id: 'ed_20261206100000000_1', part: 's02', op: 'slide_again', before: 'People keep jars', after: '', base_sha: '', note: 'Make it warmer', by: BY, at: AT }] } })
  assert.equal(S.againPatch(d, 's09', '', BY, AT), null)
  const asked = doc({ review: p.review })
  assert.deepEqual(plain(S.againRows(asked, 's02')), { rows: [{ id: 'ed_20261206100000000_1', note: 'Make it warmer', by: BY, at: AT, status: 'waiting', message: '', before: {}, after: {}, undone: false }], undoable: '' })
  assert.equal(S.undoAgainPatch(asked, 's02', BY, AT), null, 'nothing written yet: nothing to undo')
  asked.deck.meta.slide_again = [{ id: 'ed_20261206100000000_1', slide: 's02', status: 'done', message: 'Written again', before: { b1: 'Old' }, after: { b1: 'New' }, applied: 1, undone: false }]
  assert.equal(S.againRows(asked, 's02').undoable, 'ed_20261206100000000_1')
  const u = [...p.review.edits, ...S.undoAgainPatch(asked, 's02', BY, '2026-12-06T11:00:00Z').review.edits]   // the log, as the host leaves it
  assert.deepEqual(plain(u[1]), { id: 'ed_20261206110000_2', part: 's02', op: 'undo', undoes: 'ed_20261206100000000_1', before: '', after: 'People keep jars', base_sha: '', note: 'Make this slide again, undone', by: BY, at: '2026-12-06T11:00:00Z' },
    'an undo names its entry and puts back its before, as every undo of review.edits does (slide_edit, slide_level); a whole slide names no version')
  const undone = doc({ review: { edits: u }, deck: asked.deck })
  assert.equal(S.againRows(undone, 's02').rows[0].undone, true)
  assert.equal(S.againRows(undone, 's02').undoable, '')
})

test('the speaker notes by hand: a words entry on sNN.notes with what was there; shown at once; Undo puts it back', () => {
  const d = doc()
  assert.deepEqual(plain(S.notesNow(d, 's02')), { text: 'Say it plainly.', mine: false, entry: '' })
  assert.equal(S.notesPatch(d, 's02', 'Say it plainly.', BY, AT), null, 'unchanged: nothing written')
  const p = S.notesPatch(d, 's02', 'Open on the jar.\nThen the figure.', BY, AT)
  assert.deepEqual(plain(p.review.edits), [{ id: 'ed_20261206100000000_1', part: 's02.notes', op: 'words', before: 'Say it plainly.', after: 'Open on the jar.\nThen the figure.', base_sha: '', note: '', by: BY, at: AT }])
  const mine = doc({ review: p.review })
  assert.deepEqual(plain(S.notesNow(mine, 's02')), { text: 'Open on the jar.\nThen the figure.', mine: true, entry: 'ed_20261206100000000_1' })
  const u = S.undoNotesPatch(mine, 's02', BY, AT).review.edits[0]   // the write names only its new entry (append_keys)
  assert.deepEqual(plain([u.part, u.op, u.undoes, u.before, u.after, u.base_sha]), ['s02.notes', 'undo', 'ed_20261206100000000_1', 'Open on the jar.\nThen the figure.', 'Say it plainly.', ''])
  assert.equal(S.notesNow(doc({ review: { edits: [...p.review.edits, u] } }), 's02').text, 'Say it plainly.')
})

test('Built from, Why this slide and Layout read the whole slide', () => {
  const d = doc()
  assert.deepEqual(plain(S.builtFrom(d, 's02')), { sources: [{ where: 'A research finding', text: '3 in 5 shoppers keep a glass jar for a year.' }], missing: 0, figures: 2, untraced: ['Refills up 20% in a year.'], cites: '' })
  assert.deepEqual(plain(S.whyOf(d, 's02')), { answers: ['Make refills the habit'], section: 'The story', beat: false, added: false })
  assert.deepEqual(plain(S.layoutOf(d, 's03')), { id: 'big_statement', name: 'Big statement', mine: false, swap: '', swapName: '', state: '', why: '', alternatives: [{ id: 'cards', name: 'Cards' }, { id: 'quote_led', name: 'Quote led' }] })
  assert.equal(S.layoutOf(d, 's04'), null, 'not laid out yet')
  // UAT RT3: a route slide's section is the removed tool's name; the Booth says what it is
  const routes = doc() as { deck: { slides: Record<string, { section?: string }> } }
  routes.deck.slides.s02.section = 'Territories'
  assert.equal((S.whyOf(routes, 's02') as { section: string }).section, 'The routes')
  assert.deepEqual(plain(S.layoutPatch('s03', 'cards')), { look: { layouts: { s03: 'cards' } } })
  assert.deepEqual(plain(S.layoutPatch('s03', null)), { look: { layouts: { s03: null } } })
  assert.equal(S.layoutPatch('s03', 'Not An Id'), null)
})

// ── the page, on a stub DOM ──
type Writes = { obj: Fx; action: string }[]
function mount(data: Fx, opts: { me?: unknown; mw?: boolean; els?: Fx } = {}) {
  const writes: Writes = []
  const handlers: Record<string, ((e: unknown) => void)[]> = {}
  const app = { innerHTML: '' }
  const toastEl = { textContent: '', classList: { add() {}, remove() {} }, _t: 0 }
  const els: Fx = { app, toast: toastEl, ...(opts.els || {}) }
  const focused: string[] = []
  const docu = { getElementById: (id: string) => els[id] ?? null, addEventListener: (t: string, f: (e: unknown) => void) => { (handlers[t] ||= []).push(f) },
    createElement: () => ({ id: '', textContent: '' }), head: { appendChild() {} }, title: '', querySelector: (q: string) => { focused.push(q); return { focus() {} } } }
  const win = { __CLAN__: { data }, addEventListener: () => {},
    clan: { patchData: (obj: Fx, o: { action: string }) => { writes.push({ obj, action: o.action }); return Promise.resolve() }, ...(opts.me !== undefined ? { me: () => Promise.resolve(opts.me) } : {}) } }
  const src = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).pop()!
  const ctx = vm.createContext({ window: win, document: docu, navigator: { userAgent: 'Mac' }, fetch: undefined, Promise, atob, TextDecoder, Uint8Array, setTimeout, clearTimeout, Date })
  vm.runInContext(logicRun, ctx)
  vm.runInContext(src, ctx)
  const click = (attrs: Record<string, string>) => handlers.click.forEach(h => h({ target: { closest: () => ({ dataset: attrs, id: '' }) } }))
  /** A click on no control: `hit` names what the target sits in (a selector it matches), as the browser's closest would find it. */
  const press = (hit: Record<string, Fx>) => handlers.click.forEach(h => h({ composedPath: () => hit._path || [], target: { closest: (sel: string) => {
    for (const k of Object.keys(hit)) if (k !== '_path' && sel.split(',').includes(k)) return hit[k]
    return null
  } } }))
  const key = (k: string, target: Fx = {}, mods: Fx = {}) => (handlers.keydown || []).forEach(h => h({ key: k, target, preventDefault() {}, ...mods }))
  return { app, writes, click, press, key, toastEl, focused }
}
const tick = () => new Promise(r => setTimeout(r, 0))
const booth = (h: string) => /<aside class="side booth" id="booth"[^>]*>([\s\S]*?)<\/aside><\/main>/.exec(h)?.[1] ?? ''
const view = (h: string) => /<section class="bview" data-booth-view="(\w+)"[^>]*>([\s\S]*?)<\/section>/.exec(booth(h))

test('a click on the big slide\'s empty area or its title bar opens the slide view; a click outside the slide or Esc goes back', () => {
  const m = mount(doc())
  assert.equal(view(m.app.innerHTML), null, 'the whole deck at first')
  m.press({ '#rslide': { id: 'rslide' }, 'main.review': {} })
  const v = view(m.app.innerHTML)!
  assert.equal(v[1], 'slide')
  assert.ok(v[2].startsWith('<div class="pcrumb"><button type="button" class="pback" data-booth="whole" title="Back to the whole deck. Esc goes back one step.">← Deck</button><span aria-hidden="true">›</span><span class="pname">Slide 04</span></div><h3>Thank you</h3>'))
  // a click outside the slide (the column around it, no control): back to the whole deck
  m.press({ 'main.review': {} })
  assert.equal(view(m.app.innerHTML), null)
  // the engine's own slide (#rstage) and the title bar open it too; a click in the Booth or the rail does not go back
  m.press({ '#rstage': { id: 'rstage' }, 'main.review': {} })
  assert.equal(view(m.app.innerHTML)?.[1], 'slide')
  m.press({ '#booth': {}, 'main.review': {} })
  m.press({ 'nav.rail': {}, 'main.review': {} })
  assert.equal(view(m.app.innerHTML)?.[1], 'slide')
  m.key('Escape')
  assert.equal(view(m.app.innerHTML), null, 'Esc lets go')
  m.press({ '.rhead': { className: 'u-row rhead' }, 'main.review': {} })
  assert.equal(view(m.app.innerHTML)?.[1], 'slide')
  // a part of the slide (package 65's data-part) is not the slide view's: a click whose path holds one changes nothing here
  m.key('Escape')
  m.press({ '#rstage': { id: 'rstage' }, 'main.review': {}, _path: [{ getAttribute: (n: string) => (n === 'data-part' ? 's04.b1' : null) }] })
  assert.equal(view(m.app.innerHTML), null, 'left to the part view')
  // a control is never a click on the slide: the stub's every-selector target (a button) changes nothing
  const n = mount(doc())
  n.click({})
  assert.equal(view(n.app.innerHTML), null)
})

test('the slide view: actions, Built from, Why this slide, Layout, notes and History; one Booth width', () => {
  const m = mount(doc())
  m.click({ slide: 's02' })
  const v = view(m.app.innerHTML)!
  assert.equal(v[1], 'slide')
  const b = v[2]
  assert.ok(b.includes('<div class="bv-acts" data-slide-acts data-tour="deck.slide-again"><button type="button" class="btn sm" data-slide-act="again" data-sid="s02" aria-expanded="false">Make this slide again…</button><button type="button" class="btn sm" data-slide-act="appendix" data-sid="s02" title="Builds the deck again; your hand edits are kept">Move to appendix</button></div>'))
  const order = ['data-slide-acts', '<h4>What it says</h4>', '<h4>Built from</h4>', '<h4>Why this slide</h4>', '<h4>Layout</h4>', '<h4>Speaker notes</h4>'].map(x => b.indexOf(x))
  assert.ok(order.every((x, i) => x > 0 && (i === 0 || x > order[i - 1])), order.join(','))
  assert.ok(b.includes('<p class="note" data-built-figures>2 figures on this slide; 1 with no source: “Refills up 20% in a year.”. Check it before the deck goes out.</p>'))
  assert.ok(b.includes('<span>Make refills the habit</span>') && b.includes('<p class="note" data-why-section>In the story: The story.</p>'))
  assert.ok(b.includes('<p class="bv-p" data-slide-notes>Say it plainly.</p>') && b.includes('data-slide-act="notes" data-sid="s02">Edit the notes</button>'))
  assert.equal(b.includes('<h4>History</h4>'), false, 'nothing done yet: no History')
  // the cover: no Move to appendix; a slide with a layout offers the others it fits
  m.click({ slide: 's01' })
  assert.equal(view(m.app.innerHTML)![2].includes('data-slide-act="appendix"'), false)
  m.click({ slide: 's03' })
  const l = view(m.app.innerHTML)![2]
  assert.ok(l.includes('<p class="bv-p" data-layout="big_statement">Drawn as <b>Big statement</b>.</p><div class="bv-acts" data-layout-alts><button type="button" class="btn sm" data-slide-act="layout" data-sid="s03" data-layout-id="cards">Cards</button>'))
  // the Booth keeps its one fixed width (a wider one would rescale the big slide)
  assert.match(html, /\.review\{display:grid;grid-template-columns:208px minmax\(0,1fr\) 340px;/)
  assert.equal((html.match(/grid-template-columns:208px minmax\(0,1fr\) \d+px/g) || []).length, 1)
})

test('Move to appendix writes the person\'s move; the head\'s button is the same; Bring back once moved', async () => {
  const m = mount(doc(), { me: { actor: 'human:ann', id: 'ann' } })
  m.click({ slide: 's03' })
  m.click({ slideAct: 'appendix', sid: 's03' })
  await tick()
  const w = m.writes.find(x => x.action === 'move to appendix s03')!
  assert.ok(w, m.writes.map(x => x.action).join())
  assert.deepEqual(plain(w.obj.review.appendix.map((x: Fx) => [x.slide, x.title, x.to, x.by])), [['s03', 'People who keep things', 'appendix', 'human:ann']])
  assert.match(m.toastEl.textContent, /^Moves to the appendix when the deck next builds\. Your hand edits are kept; Bring back undoes it\.$/, 'no deck builder here: said as waiting for the next build')
  // the head's Move to appendix (it was a 'not built yet' toast) moves the slide on screen
  const h = mount(doc(), { me: { actor: 'human:ann', id: 'ann' } })
  h.click({ slide: 's02' })
  h.click({ act: 'appendix' })
  await tick()
  assert.deepEqual(plain(h.writes.map(x => x.action)), ['move to appendix s02'])
  assert.doesNotMatch(html, /not built yet\. It stays where it is/)
  // the cover is not moved: nothing written, the person is told
  const c = mount(doc(), { me: { actor: 'human:ann', id: 'ann' } })
  c.click({ slide: 's01' })
  c.click({ act: 'appendix' })
  await tick()
  assert.equal(c.writes.length, 0)
  assert.equal(c.toastEl.textContent, 'The cover stays at the front of the deck.')
  // moved and built: the slide is in the appendix, Bring back in its view; pressing it writes the person's story entry
  const moved = doc({ review: { appendix: [{ id: 'ax1', slide: 's03', title: 'People who keep things', to: 'appendix', by: BY, at: AT }] } })
  moved.deck.order = ['s01', 's02', 's04']; moved.deck.appendix_ids = ['s03', 's05']
  const b = mount(moved, { me: { actor: 'human:ann', id: 'ann' } })
  b.click({ slide: 's03' })
  const v = view(b.app.innerHTML)![2]
  assert.ok(v.includes('<span class="pname">Appendix A1</span>') && v.includes('data-slide-act="bring" data-sid="s03" title="Builds the deck again; your hand edits are kept">Bring back</button>') && !v.includes('data-slide-act="appendix"'))
  assert.ok(v.includes('<h4>History</h4><div class="sv-hist" data-slide-history><div>Moved to the appendix<small>By ann · 6 Dec 2026</small></div></div>'))
  b.click({ slideAct: 'bring', sid: 's03' })
  await tick()
  assert.deepEqual(plain(b.writes[0].obj.review.appendix.map((x: Fx) => x.to)), ['story'], 'only the new move: the host appends it')
})

test('UX review 3: while a move waits for its build, the head over the slide and the slide view read ONE state and say the same', async () => {
  // asked, not built yet: the slide is still presented, the person's latest move is to the appendix
  const waiting = doc({ review: { appendix: [{ id: 'ax1', slide: 's03', title: 'People who keep things', to: 'appendix', by: BY, at: AT }] } })
  const m = mount(waiting, { me: { actor: 'human:ann', id: 'ann' } })
  m.click({ slide: 's03' })
  const h = m.app.innerHTML
  const head = /<div class="u-row rhead">([\s\S]*?)<div class="about"/.exec(h)![1]
  assert.ok(head.includes('<button type="button" class="btn sm" data-act="bring" title="Builds the deck again; your hand edits are kept">Bring back</button>'), head)
  assert.equal(head.includes('Move to appendix'), false, 'never Move to appendix over a slide the Booth offers to bring back')
  const v = view(h)![2]
  assert.ok(v.includes('data-slide-act="bring" data-sid="s03" title="Builds the deck again; your hand edits are kept">Bring back</button>'))
  assert.ok(v.includes('<p class="note" role="status" data-slide-state>Moves to the appendix when the deck next builds.</p>'), 'the Booth line, in the toast’s own words')
  // the head's Bring back is the slide view's: the person's story entry
  m.click({ act: 'bring' })
  await tick()
  assert.deepEqual(plain(m.writes.at(-1)!.obj.review.appendix.map((x: Fx) => x.to)), ['story'], 'only the new move: the host appends it')
  assert.equal(m.toastEl.textContent, 'Comes back into the presented story when the deck next builds. Your hand edits are kept.')
  // the cover: neither button, in the head or the Booth
  const c = mount(doc())
  c.click({ slide: 's01' })
  const ch = /<div class="u-row rhead">([\s\S]*?)<div class="about"/.exec(c.app.innerHTML)![1]
  assert.equal(/data-act="(appendix|bring)"/.test(ch), false)
  // the move's build is the usual one (startBuild after the write): no second path that could drop the hand edits
  assert.match(html, /if \(rebuild && mwOn\(\)\) thenBuild\(wrote\);/)
})

test('Make this slide again: the note box, then the person\'s ask with the note; off on a recorded run', async () => {
  const note = { innerText: 'Lead with the jar' }
  const m = mount(doc(), { me: { actor: 'human:ann', id: 'ann' }, els: { slAgainNote: note } })
  m.click({ slide: 's02' })
  m.click({ slideAct: 'again', sid: 's02' })
  const b = view(m.app.innerHTML)![2]
  assert.ok(b.includes('<div class="stack" data-again-box>') && b.includes('<div class="ined" id="slAgainNote" role="textbox"'), 'the note is written in place, as the beats are')
  assert.ok(b.includes('data-slide-act="again-go" data-sid="s02">Make it again</button>'))
  assert.ok(m.focused.includes('#slAgainNote'))
  m.click({ slideAct: 'again-go', sid: 's02' })
  await tick()
  const w = m.writes.find(x => x.action === 'make slide again s02')!
  assert.ok(w)
  const e = w.obj.review.edits[0]
  assert.deepEqual(plain([e.part, e.op, e.before, e.note, e.by]), ['s02', 'slide_again', 'People keep jars', 'Lead with the jar', 'human:ann'])
  assert.match(m.toastEl.textContent, /The deck builds again and writes this slide’s words afresh; History can undo it\./)
  // on a recorded run the button is off, with why, and nothing is written
  const r = mount(doc({ run: { state: 'done', stages: [], gate: null, approvals: {}, mode: 'replay' } }), { me: { actor: 'human:ann', id: 'ann' } })
  r.click({ slide: 's02' })
  assert.ok(view(r.app.innerHTML)![2].includes('data-slide-act="again" data-sid="s02" aria-expanded="false" disabled title="Writing a slide again needs the deck builder, and this deck is a saved example that does not change.">'))
  r.click({ slideAct: 'again-go', sid: 's02' })
  await tick()
  assert.equal(r.writes.length, 0)
})

test('the speaker notes are written by hand and logged; the view shows them at once; a layout pick is the person\'s look', async () => {
  const ed = { innerText: 'Open on the jar.' }
  const m = mount(doc(), { me: { actor: 'human:ann', id: 'ann' }, els: { slNotesEd: ed } })
  m.click({ slide: 's02' })
  m.click({ slideAct: 'notes', sid: 's02' })
  assert.ok(view(m.app.innerHTML)![2].includes('<div class="ined" id="slNotesEd" role="textbox" aria-label="Speaker notes: what the presenter says on this slide"'))
  m.key('Enter', { id: 'slNotesEd', innerText: 'Open on the jar.' }, { metaKey: true })
  await tick()
  const w = m.writes.find(x => x.action === 'speaker notes s02')!
  assert.deepEqual(plain(w.obj.review.edits.map((e: Fx) => [e.part, e.op, e.before, e.after])), [['s02.notes', 'words', 'Say it plainly.', 'Open on the jar.']])
  // the layout: the person's pick, then the deck's own again
  m.click({ slide: 's03' })
  m.click({ slideAct: 'layout', sid: 's03', layoutId: 'cards' })
  await tick()
  assert.deepEqual(plain(m.writes.find(x => x.action === 'layout s03: cards')!.obj), { look: { layouts: { s03: 'cards' } } })
})

test('Why this slide opens the slide view at Why this slide and Built from (the Evidence strip is not where it goes)', () => {
  const m = mount(doc())
  m.click({ slide: 's02' })
  m.click({ booth: 'whole' })
  assert.equal(view(m.app.innerHTML), null)
  m.click({ act: 'why' })
  assert.equal(view(m.app.innerHTML)?.[1], 'slide')
  assert.ok(m.focused.includes('#svWhy'))
  assert.equal(m.app.innerHTML.includes('id="revidence"'), false)
})

// ── Review D, items 7, 9, 12-15: menus close on Esc and a click outside; the Booth comes into view on a narrow screen; no smooth scroll
// for a person who asked for less motion; only steps not reached yet fade; why a button is off is in sight; the shortcut is the platform's ──
test('the Export menu closes on Esc and on a click outside it', () => {
  const m = mount(doc())
  m.click({ act: 'exportmenu' })
  assert.ok(m.app.innerHTML.includes('data-export-menu'))
  m.key('Escape')
  assert.equal(m.app.innerHTML.includes('data-export-menu'), false, 'Esc closes it')
  assert.ok(m.focused.includes('[data-act="exportmenu"]'), 'the keyboard goes back to Export')
  m.click({ act: 'exportmenu' })
  m.press({ 'main.review': {} })   // a click on nothing in particular, outside the menu
  assert.equal(m.app.innerHTML.includes('data-export-menu'), false, 'a click outside closes it')
})

test('the page’s small rules: narrow Booth, reduced motion, fading steps, visible reasons, platform shortcuts', () => {
  assert.match(html, /function boothIntoView\(\) \{[\s\S]{0,200}window\.innerWidth <= 1100/)
  assert.equal(/behavior: 'smooth'/.test(html), false, 'every smooth scroll asks reducedMotion() first')
  assert.match(html, /\.flow \.fl-st:not\(\.on\):not\(\.done\)\{opacity:\.45\}/, 'a finished step does not fade')
  assert.match(html, /data-why-off>' \+ esc\(RW_LIVE\)/)
  assert.equal(/recorded run/.test(html.replace(/\/\/[^\n]*/g, '')), false, 'no engine word for a saved example')
  assert.match(html, /var MOD = \/Mac\|iPhone\|iPad\/\.test/)
  assert.equal(/'[^'\n]*⌘↵/.test(html.split('<script>').pop()!.replace(/\/\/[^\n]*/g, '')), false, 'no Mac-only ⌘↵ in the page’s words')
  // a recorded run: Make this slide again is off, and says why in sight
  const r = mount(doc({ run: { state: 'done', stages: [], gate: null, approvals: {}, mode: 'replay' } }))
  r.click({ slide: 's02' })
  assert.ok(view(r.app.innerHTML)![2].includes('<p class="note u-small" data-why-off>Writing a slide again needs the deck builder, and this deck is a saved example that does not change.</p>'))
})

// ── G3 61/62/65: each change carries the slide's identity (deck.meta.slide_keys); a renumbering never orphans it ──
test('G3: edits, Make this slide again and moves follow their slide when the slides are renumbered; one not applied is listed with why', () => {
  const B = vm.runInNewContext(`${logicRun}; DeckBooth`) as Fx
  const d = doc()
  d.deck.meta.slide_keys = { s01: 'kcover', s02: 'kjars', s03: 'kkeep', s04: 'kclose' }
  const again = S.againPatch(d, 's03', 'shorter', BY, AT).review.edits[0]
  assert.equal(again.slide_key, 'kkeep', 'the ask names the slide by its identity too')
  const words = B.editPatch(d, 's02.b1', 'words', { before: 'Refills up 20% in a year.', after: 'Refills up 20% this year.' }, BY, AT, 'ed_w').review.edits[0]
  assert.equal(words.slide_key, 'kjars')
  assert.equal(S.appendixPatch(d, 's03', 'appendix', BY, AT).review.appendix[0].slide_key, 'kkeep')
  // the next build: a held-back slide came in at s02, so every slide after it moved down one
  const n = doc()
  n.deck.order = ['s01', 's02', 's03', 's04', 's05']
  n.deck.slides = { s01: d.deck.slides.s01, s02: slide('proof', 'Made at your request'), s03: d.deck.slides.s02, s04: d.deck.slides.s03, s05: d.deck.slides.s04 }
  n.deck.meta.slide_keys = { s01: 'kcover', s02: 'knew', s03: 'kjars', s04: 'kkeep', s05: 'kclose' }
  n.deck.meta.slide_again = [{ id: again.id, slide: 's04', status: 'done', message: 'Written again', before: {}, after: { b0: 'x' } }]
  const gone = { ...words, id: 'ed_gone', slide_key: 'kmovedout' }
  n.review = { edits: [again, words, gone] }
  n.deck.meta.slide_edits = { applied: [words.id], skipped: [{ id: 'ed_gone', part: 's02.b1', why: 'the slide it was made on is not in the deck now (moved out or held back): bring the slide back and the change is applied again' }] }
  assert.equal(B.partNow(n, 's03.b1').text, 'Refills up 20% this year.', 'the words are on the slide they were made on')
  assert.equal(B.partNow(n, 's02.b1').text, null, 'never on the slide that took its place')
  assert.equal(S.againRows(n, 's04').undoable, again.id, 'Make this slide again keeps its Undo')
  assert.ok(S.history(n, 's04').some((r: Fx) => /Made this slide again/.test(r.text)), 'and its History row')
  const na = plain(S.notApplied(n))
  assert.equal(na.length, 1)
  assert.equal(na[0].where, 'A slide no longer in the deck')
  assert.match(na[0].why, /not in the deck now/)
})

test('G3 62: an older Make this slide again (no slide_key) is found on the slide the build found it on', () => {
  const d = doc()
  d.review = { edits: [{ id: 'ed_old', part: 's04', op: 'slide_again', before: 'People who keep things', after: '', base_sha: '', note: 'lead with it', by: BY, at: AT }] }
  d.deck.meta.slide_again = [{ id: 'ed_old', slide: 's03', status: 'done', message: 'Written again', before: { b0: 'a' }, after: { b0: 'b' } }]
  assert.equal(S.againRows(d, 's03').undoable, 'ed_old')
  assert.equal(S.againRows(d, 's04').rows.length, 0)
  assert.ok(S.history(d, 's03').some((r: Fx) => /Made this slide again/.test(r.text)))
})

test('G3 57: a layout pick is a change until a build draws it, follows its slide, and a refused one says why', () => {
  const d = doc()
  d.deck.meta.slide_keys = { s01: 'kcover', s02: 'kjars', s03: 'kkeep', s04: 'kclose' }
  d.deck.meta.built_review = { edits: [], rewrites: [], appendix: [] }
  assert.deepEqual(plain(S.layoutPatch('s03', 'cards', d)), { look: { layouts: { s03: 'cards' }, layout_keys: { s03: 'kkeep' } } })
  d.look = { layouts: { s03: 'cards' }, layout_keys: { s03: 'kkeep' } }
  const l = S.layoutOf(d, 's03')
  assert.equal(l.state, 'waiting')
  assert.equal(l.mine, false, 'not drawn in it yet: never "your pick" on the layout it is drawn in')
  assert.equal(S.unbuilt(d).total, 1, 'counted as a change not in the files yet')
  d.deck.slides.s03.layout = { id: 'cards', chosen_by: 'person', alternatives: [] }
  assert.equal(S.layoutOf(d, 's03').state, '')
  assert.equal(S.unbuilt(d).total, 0)
  d.deck.slides.s03.layout = { id: 'big_statement', chosen_by: 'plan', alternatives: [] }
  d.deck.meta.layout_picks = { s03: { id: 'cards', status: 'refused', why: 'this slide\'s words do not fit that layout' } }
  assert.equal(S.layoutOf(d, 's03').state, 'refused')
  assert.equal(S.unbuilt(d).total, 0, 'a refused pick is said, not counted for ever')
  // renumbered: the slide is s04 now; s03 is another slide
  d.deck.meta.slide_keys = { s01: 'kcover', s02: 'kjars', s03: 'knew', s04: 'kkeep' }
  d.deck.slides.s04.layout = { id: 'big_statement', alternatives: [] }
  assert.equal(S.layoutOf(d, 's04').swap, 'cards')
  assert.equal(S.layoutOf(d, 's03').swap, '')
})

test('G3 66: Built from reads the refs a list point carries, and the footer\'s cites, so it never says no source on a sourced slide', () => {
  const d = doc()
  d.deck.slides.s03 = slide('objective', 'The goal', { footnotes: [1, 2], blocks: [{ kind: 'kv', items: [{ text: 'Cut water use 5%', refs: ['f_ab12cd'] }] }] })
  const bf = plain(S.builtFrom(d, 's03'))
  assert.equal(bf.sources.length, 1, 'the point\'s own source is the slide\'s')
  assert.equal(bf.cites, '[1] [2]')
})

test('G3 48: from 761 to 1100px Review keeps the Booth beside the slide; one column only below that', () => {
  const css = /@media \(min-width:761px\) and \(max-width:1100px\)\{([\s\S]*?)\n\}/.exec(html)
  assert.ok(css, 'a two-column Review between 761 and 1100px')
  assert.match(css![1], /main\.review\{grid-template-columns:minmax\(0,1fr\) minmax\(280px,320px\)\}/)
  assert.match(css![1], /main\.review > \.rail\{grid-column:1 \/ -1/)
  assert.ok(html.indexOf(css![0]) > html.indexOf('.start,.build,.review,.present{grid-template-columns:minmax(0,1fr)'), 'after the one-column rule, and more specific')
})

test('G3 72: pictures off says how to turn them on; no process words in why a place is empty', () => {
  assert.match(html, /making pictures is off\/\.test\(String\(pv\.line\)\) \? ' To have the deck make them, turn on ‘Make pictures when the deck is short’/)
  assert.ok(!html.includes('territory run'), 'no "territory run" said to the person')
})
