// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Package 53 (owner, 2026-12-06): each picture is approved by seeing where it is used. On Review's big slide every picture of the
// slide on screen has a frame with its state and Approve, Try again, Change, Replace and Remove beside it; Approve writes the person's
// yes (review.images, the decision the build stamps); the Booth and its Needs you count the pictures still to approve and open each
// one's slide; the rail and Present mark a picture not approved yet; the client-file line says how many are held back.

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
const L = vm.runInNewContext(`${logicRun}; DeckLogic`) as Fx
const plain = (v: unknown) => JSON.parse(JSON.stringify(v))

// ── an invented deck: a cover with one draft, an idea slide with two pictures (one stamped approved, one draft), an audience slide
// with a picture the person approved that is not built yet, and an execution slide whose slot holds a designed panel ──
const A = { cover: 'img_aaaaaaaaaaa1', idea1: 'img_aaaaaaaaaaa2', idea2: 'img_aaaaaaaaaaa3', aud: 'img_aaaaaaaaaaa4', panel: 'img_aaaaaaaaaaa5' }
const pic = (asset: string, status = 'made', more: Record<string, unknown> = {}) => ({ kind: 'image', image: { kind: 'photo', status, aspect: '16:9', basis: 'creative', asset, from: { kind: 'generated', key: 'j_' + asset.slice(4) }, ...more } })
const slide = (type: string, title: string, slots: Record<string, unknown>) => ({ type, section: type, title, status: 'drafted', blocks: [], claims: [], requirements: [], slots })
const STAMP = { asset: A.idea1, decision: 'approve', by: 'human:ann', at: '2026-12-05T09:00:00Z' }
const deck = (needs?: unknown[]) => ({
  meta: { client: 'Copperell Home', project: 'Refill launch', ...(needs ? { needs_you: needs } : {}) },
  order: ['s01', 's02', 's03', 's04'],
  slides: {
    s01: slide('title', 'Refill, made to stay', { picture: pic(A.cover) }),
    s02: slide('idea', 'The jar that comes back', { picture: pic(A.idea1, 'approved', { approval: STAMP }), picture_2: pic(A.idea2) }),
    s03: slide('audience', 'People who keep things', { picture: pic(A.aud) }),
    s04: slide('execution', 'In the shop window', { picture: pic(A.panel, 'made', { from: { kind: 'panel' } }) }),
  },
  assets: Object.fromEntries(Object.values(A).map(a => [a, { sha256: a.slice(4).padEnd(64, '0'), file: `assets/${a}.png`, mime: 'image/png', width: 1600, height: 900, rights: 'generated' }])),
})
const doc = (over: Record<string, unknown> = {}, needs?: unknown[]): Fx => ({
  inputs: { prompt: { client: 'Copperell Home', project: 'Refill launch', text: 'A launch deck for the refill jar.' } },
  run: { state: 'done', stages: [], gate: null, approvals: {} },
  deck: deck(needs), validation: { errors: 0 }, intake: { questions: [], answers: {}, verified: {} },
  review: { images: { s03: { picture: { asset: A.aud, decision: 'approve', by: 'human:ann', at: '2026-12-06T10:00:00Z' } } } },
  ...over,
})
/** Every picture approved: the cover and the idea's second picture approved here, beside the audience's yes already given. */
const ALL_YES = { review: { images: { s01: { picture: { asset: A.cover, decision: 'approve', by: 'human:ann', at: 't' } }, s02: { picture_2: { asset: A.idea2, decision: 'approve', by: 'human:ann', at: 't' } },
  s03: { picture: { asset: A.aud, decision: 'approve', by: 'human:ann', at: '2026-12-06T10:00:00Z' } } } } }

test('pictureApprovals: each picture on a presented slide with its state; panels apart; the count and the client-file line', () => {
  const pa = L.pictureApprovals(doc())
  assert.deepEqual(plain(pa.items.map((x: Fx) => [x.ref, x.state, x.where])), [
    ['s01.picture', 'draft', 'Slide 01'], ['s02.picture', 'approved', 'Slide 02'], ['s02.picture_2', 'draft', 'Slide 02'], ['s03.picture', 'asked', 'Slide 03']])
  assert.deepEqual(plain(pa.panels.map((x: Fx) => [x.ref, x.state, x.line])), [['s04.picture', 'panel', 'Designed panel']])
  const by = Object.fromEntries(pa.items.map((x: Fx) => [x.ref, x.line]))
  assert.equal(by['s01.picture'], 'Draft: not in the client file yet')
  assert.equal(by['s02.picture'], 'Approved by ann · 5 Dec 2026')
  assert.equal(by['s03.picture'], 'Approved by ann · 6 Dec 2026. In the client file from the next build.')
  assert.equal(pa.line, 'Pictures: 2 of 4 approved')
  assert.equal(pa.heldLine, '2 pictures are held back from the client file until approved.')
  // the build could not take a yes: the report says why, and the picture is a draft again
  const nt = L.pictureApprovals(doc({ report: { pictures: { approval: { approved: 1, of: 4, held: 3, not_taken: { 's03.picture': 'pictures on this deck are approved by bo' } } } } }))
  const s03 = nt.items.find((x: Fx) => x.ref === 's03.picture')
  assert.equal(s03.state, 'not_taken')
  assert.equal(s03.line, 'Draft: not in the client file yet. Your approval was not taken: pictures on this deck are approved by bo.')
  assert.equal(nt.line, 'Pictures: 1 of 4 approved')
  // a yes for another picture than the slot holds now is no yes for this one; a stamp for another asset is no stamp
  const moved = doc({ review: { images: { s03: { picture: { asset: 'img_ffffffffffff', decision: 'approve', by: 'human:ann', at: 't' } } } } })
  assert.equal(L.pictureApprovals(moved).items.find((x: Fx) => x.ref === 's03.picture').state, 'draft')
  const stale = doc()
  stale.deck.slides.s02.slots.picture.image.approval = { ...STAMP, asset: 'img_ffffffffffff' }
  assert.equal(L.pictureApprovals(stale).items.find((x: Fx) => x.ref === 's02.picture').state, 'draft')
  // a reference-only picture is never drawn, so it is not one to approve; junk never throws
  const ref = doc()
  ref.deck.assets[A.cover].rights = 'reference_only'
  assert.equal(L.pictureApprovals(ref).items.some((x: Fx) => x.ref === 's01.picture'), false)
  for (const junk of [undefined, null, 5, { deck: 5 }, { deck: { slides: { s01: { slots: 'x' } }, order: ['s01'] } }]) assert.equal(L.pictureApprovals(junk).total, 0)
})

test('pictureApprovePatch: the person\'s yes for the picture the slot holds now, the decision the build stamps; the first to approve is named', () => {
  const d = doc()
  assert.deepEqual(plain(L.pictureApprovePatch(d, ['s01.picture'], 'human:ann', '2026-12-06T11:00:00Z')), {
    review: { images: { s01: { picture: { asset: A.cover, decision: 'approve', by: 'human:ann', at: '2026-12-06T11:00:00Z' } } } },
    inputs: { pictures: { approval: { user: 'human:ann', by: 'human:ann', at: '2026-12-06T11:00:00Z', via: 'review' } } } })
  // a deck that names its approver: only that person's yes; the approver is not written again
  const named = doc({ inputs: { prompt: { text: 'x' }, pictures: { approval: { approver: 'named', user: 'human:ann' } } } })
  assert.deepEqual(plain(L.pictureApprovePatch(named, ['s01.picture', 's02.picture_2'], 'human:ann', 't')), {
    review: { images: { s01: { picture: { asset: A.cover, decision: 'approve', by: 'human:ann', at: 't' } }, s02: { picture_2: { asset: A.idea2, decision: 'approve', by: 'human:ann', at: 't' } } } } })
  assert.equal(L.pictureApprovePatch(named, ['s01.picture'], 'human:bo', 't'), null, 'another person than the approver')
  assert.equal(L.pictureApprover(named), 'human:ann')
  assert.equal(L.pictureApprovePatch(d, ['s01.picture'], 'person', 't'), null, 'a person: human:<id>')
  assert.equal(L.pictureApprovePatch(d, ['s01.picture'], 'human:ann', ''), null, 'when')
  assert.equal(L.pictureApprovePatch(d, ['s02.picture'], 'human:ann', 't'), null, 'approved already')
  assert.equal(L.pictureApprovePatch(d, ['s04.picture'], 'human:ann', 't'), null, 'a designed panel needs no yes')
  assert.equal(L.pictureApprovePatch(d, ['s09.picture'], 'human:ann', 't'), null, 'not on the deck')
})

test('Needs you: each picture still to approve is a line that opens its slide; the count is the one list\'s', () => {
  const needs = [{ kind: 'cover', text: 'Cover: who presents, and the date', slide: 's01' }]
  const ny = L.needsYou(doc({}, needs))
  assert.equal(ny.total, 3, 'the cover and the two drafts (the asked and the approved are not waiting)')
  const g = ny.top.top.find((x: Fx) => x.key === 'pictures')
  assert.equal(g.label, 'Pictures to approve')
  assert.deepEqual(plain(g.items), [
    { text: 'Refill, made to stay: draft picture, not approved yet', ref: 'slide:s01', where: 'Slide 01' },
    { text: 'The jar that comes back: draft picture 2 of 2, not approved yet', ref: 'slide:s02', where: 'Slide 02' }])
  // an older deck without the engine's list: the same lines, once each
  const old = L.needsYou(doc())
  assert.deepEqual(plain(old.rows.filter((r: Fx) => r.tag === 'Picture').map((r: Fx) => r.ref)), ['slide:s01', 'slide:s02'])
  // every picture approved: nothing about pictures needs you
  const done = doc(ALL_YES, needs)
  assert.equal(L.needsYou(done).total, 1)
})

// ── the page, on a stub DOM (as deckMaker.test.ts mounts it) ──
type Writes = { obj: Fx; action: string }[]
function mount(data: Fx, opts: { me?: unknown } = {}) {
  const writes: Writes = []
  const handlers: Record<string, ((e: unknown) => void)[]> = {}
  const app = { innerHTML: '' }
  const toastEl = { textContent: '', classList: { add() {}, remove() {} }, _t: 0 }
  const els: Record<string, unknown> = { app, toast: toastEl }
  const docu = { getElementById: (id: string) => els[id] ?? null, addEventListener: (t: string, f: (e: unknown) => void) => { (handlers[t] ||= []).push(f) },
    createElement: () => ({ id: '', textContent: '' }), head: { appendChild() {} }, title: '' }
  const win = { __CLAN__: { data }, addEventListener: () => {},
    clan: { patchData: (obj: Fx, o: { action: string }) => { writes.push({ obj, action: o.action }); return Promise.resolve() }, ...(opts.me !== undefined ? { me: () => Promise.resolve(opts.me) } : {}) } }
  const src = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).pop()!
  const ctx = vm.createContext({ window: win, document: docu, navigator: { userAgent: 'Mac' }, fetch: undefined, Promise, atob, TextDecoder, Uint8Array, setTimeout, clearTimeout, Date })
  vm.runInContext(logicRun, ctx)
  vm.runInContext(src, ctx)
  const click = (attrs: Record<string, string>) => handlers.click.forEach(h => h({ target: { closest: () => ({ dataset: attrs, id: '' }) } }))
  return { app, writes, click, toastEl }
}
const frames = (h: string) => /<div class="picdock"[\s\S]*?<\/div><\/div><\/div><\/div>(?=<div class="notes|<\/div>)/.exec(h)?.[0] ?? ''
const frameOf = (h: string, ref: string) => new RegExp(`<div class="picframe(?: docked)?" data-picframe="${ref.replace('.', '\\.')}"[\\s\\S]*?</div></div></div>`).exec(h)?.[0] ?? ''
const booth = (h: string) => /<section class="bbody" aria-label="[^"]*">([\s\S]*?)<\/section><\/aside><\/main>/.exec(h)?.[1] ?? ''

test('Review: every picture of the slide on screen has its frame in place, with its state and Approve, Try again, Change, Replace, Remove', () => {
  const m = mount(doc())
  m.click({ slide: 's02' })
  const h = m.app.innerHTML
  // package 57: this stub draws the sketch (no real slide to measure), so the frames are docked under the slide, never over it
  assert.equal(h.includes('rstage-wrap') || h.includes('class="picframes"'), false, 'no overlay on the sketched slide')
  assert.ok(frames(h).startsWith('<div class="picdock" data-picdock="s02"'))
  const one = frameOf(h, 's02.picture'), two = frameOf(h, 's02.picture_2')
  assert.ok(one.includes('data-pic-state="approved"') && one.includes('<p class="pf-state" data-pf-state>Approved by ann · 5 Dec 2026</p>'), one)
  assert.equal(one.includes('data-picapprove='), false, 'approved: no Approve')
  assert.ok(two.includes('data-pic-state="draft"') && two.includes('Draft: not in the client file yet'))
  assert.ok(two.includes('<button type="button" class="btn sm dark" data-picapprove="s02.picture_2">Approve</button>'))
  for (const act of ['try_again', 'change', 'replace', 'remove']) assert.ok(two.includes(`data-picframe-act="${act}" data-picref="s02.picture_2"`), act)
  assert.ok(two.includes('>Try again</button>') && two.includes('>Change</button>') && two.includes('>Replace</button>') && two.includes('>Remove</button>'))
  // two pictures on the slide and one still a draft: the slide's own Approve all; never one for the whole deck
  assert.ok(h.includes('<button type="button" class="btn sm dark pf-all" data-picapprove-all="s02">Approve all pictures on this slide</button>'))
  assert.doesNotMatch(html, /Approve all pictures(?! on this slide)/, 'no approve-everything button anywhere on the page')
  // one picture on the slide: no Approve all
  m.click({ slide: 's01' })
  assert.ok(frameOf(m.app.innerHTML, 's01.picture').includes('data-picapprove="s01.picture"'))
  assert.equal(m.app.innerHTML.includes('data-picapprove-all'), false)
  // a designed panel: says so, needs no yes, cannot be made again
  m.click({ slide: 's04' })
  const p = frameOf(m.app.innerHTML, 's04.picture')
  assert.ok(p.includes('data-pic-state="panel"') && p.includes('>Designed panel</p>') && !p.includes('data-picapprove'), p)
  assert.match(p, /data-picframe-act="try_again" data-picref="s04\.picture" disabled title="A designed panel is not a picture to make again">Try again/)
  assert.match(p, /data-picframe-act="change" data-picref="s04\.picture" disabled title="A designed panel is not a picture to make again">Change/)
  // a slide with no picture has no frames
  const plainDeck = doc()
  delete plainDeck.deck.slides.s03.slots
  const q = mount(plainDeck)
  q.click({ slide: 's03' })
  assert.equal(q.app.innerHTML.includes('data-picframes'), false)
})

test('Approve writes the person\'s yes for that picture and names the first approver; Approve all writes the slide\'s drafts only', async () => {
  const m = mount(doc(), { me: { actor: 'human:ann', id: 'ann', name: 'Ann' } })
  m.click({ slide: 's01' })
  m.click({ picapprove: 's01.picture' })
  await new Promise(r => setTimeout(r, 0))
  const w = m.writes.find(x => x.action === 'approve picture s01.picture')!
  assert.ok(w, m.writes.map(x => x.action).join())
  const yes = w.obj.review.images.s01.picture
  assert.deepEqual(plain({ ...yes, at: 't' }), { asset: A.cover, decision: 'approve', by: 'human:ann', at: 't' })
  assert.match(yes.at, /^\d{4}-\d{2}-\d{2}T/)
  assert.equal(w.obj.inputs.pictures.approval.user, 'human:ann')
  assert.match(m.toastEl.textContent, /Approved\. It goes into the client file when the deck builds again\./)
  // Approve all on a slide: every draft of that slide, nothing of another slide
  const two = doc()
  two.deck.slides.s02.slots.picture = pic(A.idea1)
  const n = mount(two, { me: { actor: 'human:ann', id: 'ann' } })
  n.click({ slide: 's02' })
  n.click({ picapproveAll: 's02' })
  await new Promise(r => setTimeout(r, 0))
  const all = n.writes.find(x => x.action === 'approve the 2 pictures on s02')!
  assert.deepEqual(Object.keys(all.obj.review.images), ['s02'])
  assert.deepEqual(Object.keys(all.obj.review.images.s02).sort(), ['picture', 'picture_2'])
  // another person on a deck whose approver is named: nothing is written, and they are told who approves
  const named = doc({ inputs: { prompt: { text: 'x' }, pictures: { approval: { approver: 'named', user: 'human:ann' } } } })
  const o = mount(named, { me: { actor: 'human:bo', id: 'bo' } })
  o.click({ slide: 's01' })
  o.click({ picapprove: 's01.picture' })
  await new Promise(r => setTimeout(r, 0))
  assert.equal(o.writes.length, 0)
  assert.match(o.toastEl.textContent, /Pictures on this deck are approved by ann/)
})

test('a frame\'s Remove is the picture\'s own free action; its Try again opens the send tray, so nothing is spent before Send', () => {
  const m = mount(doc())
  m.click({ slide: 's01' })
  m.click({ picframeAct: 'try_again', picref: 's01.picture' })
  assert.equal(m.writes.length, 0, 'Try again sends nothing by itself')
  assert.ok(m.app.innerHTML.includes('data-pic-panel'), 'the picture panel opens on the slide\'s tools')
  m.click({ picframeAct: 'remove', picref: 's01.picture' })
  const w = m.writes.find(x => x.action === 'picture remove s01.picture')!
  assert.equal(w.obj.review.pictures['s01.picture'].action, 'remove')
})

test('the Booth and its Needs you say Pictures: 2 of 4 approved and how many are held back; each draft opens its slide', () => {
  const m = mount(doc({}, [{ kind: 'cover', text: 'Cover: who presents, and the date', slide: 's01' }]))
  const b = booth(m.app.innerHTML)
  assert.ok(b.includes('<div class="bneeds-h">Needs you · 3</div><p class="note u-small" data-pic-approval>Pictures: 2 of 4 approved. 2 pictures are held back from the client file until approved.</p>'), b)
  assert.ok(b.includes('<section class="ngroup" data-need-group="pictures">'))
  assert.ok(b.includes('data-sel="slide:s02"><span>The jar that comes back: draft picture 2 of 2, not approved yet</span><small>Slide 02</small>'))
  // all approved: the line stays in the Booth, nothing about pictures needs you
  const done = doc(ALL_YES)
  const d = booth(mount(done).app.innerHTML)
  assert.ok(d.includes('<p class="note u-small" data-pic-approval>Pictures: 4 of 4 approved.</p>'), d)
  assert.equal(d.includes('data-need-group="pictures"'), false)
})

test('the rail and Present mark a slide whose picture is not approved yet; the downloads say how many are held back from the client file', () => {
  const m = mount(doc())
  m.click({ slide: 's01' })
  const h = m.app.innerHTML
  const thumbOf = (sid: string) => new RegExp(`<button class="thumb[^"]*" data-slide="${sid}"[\\s\\S]*?</button>`).exec(h)?.[0] ?? ''
  assert.ok(thumbOf('s01').includes('data-pic-draft'), 'a draft on the cover')
  assert.ok(thumbOf('s02').includes('>Draft picture</span>'), 'one of two still a draft')
  assert.equal(thumbOf('s03').includes('data-pic-draft'), false, 'approved, waiting for the build: no Draft')
  assert.equal(thumbOf('s04').includes('data-pic-draft'), false, 'a designed panel is not a draft')
  m.click({ go: 'present' })
  const p = m.app.innerHTML
  assert.ok(p.includes('<p class="note pdraft" data-pic-draft><span class="pill warn">Draft</span> A picture on this slide is not approved yet, so it stays out of the client file.</p>'), 'slide 1 on Present')
  assert.ok(p.includes('<p class="note u-small" data-pic-held>Pictures: 2 of 4 approved. 2 pictures are held back from the client file until approved. Approve each on its slide in Review.</p>'))
  m.click({ pres: '1' }); m.click({ pres: '1' })
  assert.equal(m.app.innerHTML.includes('class="note pdraft"'), false, 'slide 3: its picture is approved')
})

// ── package 57: a picture with no measured figure is docked under the big slide, never left over its words ──
test('the sketched big slide docks every picture frame in a strip under it, one labelled row per picture, with the same controls', () => {
  const m = mount(doc())
  m.click({ slide: 's01' })
  let h = m.app.innerHTML
  const slideAt = h.indexOf('id="rslide"'), dockAt = h.indexOf('<div class="picdock" data-picdock="s01"'), notesAt = h.indexOf('<div class="notes')
  assert.ok(slideAt > 0 && dockAt > slideAt, 'the dock comes after the slide')
  assert.ok(notesAt < 0 || dockAt < notesAt, 'and before the notes strip')
  assert.equal(h.slice(slideAt, dockAt).includes('picframe'), false, 'no frame inside or over the slide itself')
  const cover = frameOf(h, 's01.picture')
  assert.ok(cover.includes('class="picframe docked"') && cover.includes('<p class="pf-place" data-pf-place>Picture 1 · Cover</p>'), cover)
  assert.ok(cover.includes('Draft: not in the client file yet') && cover.includes('data-picapprove="s01.picture"'))
  for (const act of ['try_again', 'change', 'replace', 'remove']) assert.ok(cover.includes(`data-picframe-act="${act}" data-picref="s01.picture"`), act)
  m.click({ slide: 's02' })
  h = m.app.innerHTML
  assert.ok(frameOf(h, 's02.picture').includes('>Picture 1 · Slide 02</p>'))
  assert.ok(frameOf(h, 's02.picture_2').includes('>Picture 2 · Slide 02</p>'))
  assert.equal((h.match(/class="picframe docked"/g) || []).length, 2, 'one row per picture on the slide')
  assert.ok(h.includes('data-picapprove-all="s02"'), 'the slide\'s Approve all sits in the dock too')
  assert.ok(h.indexOf('data-picapprove-all="s02"') > h.indexOf('<div class="picdock" data-picdock="s02"'))
})

// placeFrames is a closure inside the page; run its source on a small tree (a column holding the stage wrap and the dock) with a measured figure
// for one picture and none for the other: the measured one sits on its figure, the other moves into the dock.
type N = Fx
function node(over: Fx = {}): N {
  const n: N = { parentNode: null, children: [] as N[], style: {}, hidden: false, tag: 'div', ...over, cls: new Set<string>(over.cls || []), attrs: over.attrs || {} }
  n.classList = { add: (c: string) => n.cls.add(c), remove: (c: string) => n.cls.delete(c), contains: (c: string) => n.cls.has(c) }
  n.getAttribute = (k: string) => (k in n.attrs ? n.attrs[k] : null)
  n.appendChild = (c: N) => { c.parentNode?.children.splice(c.parentNode.children.indexOf(c), 1); c.parentNode = n; n.children.push(c); return c }
  n.insertBefore = (c: N, ref: N | null) => { c.parentNode?.children.splice(c.parentNode.children.indexOf(c), 1); c.parentNode = n; n.children.splice(ref ? n.children.indexOf(ref) : n.children.length, 0, c); return c }
  const found = (sel: string): N[] => {
    const [, tag, cls, at, av] = /^(\w+)?((?:\.[\w-]+)*)(?:\[([\w-]+)(?:="([^"]*)")?\])?$/.exec(sel)!
    const hit = (x: N) => (!tag || x.tag === tag) && cls.split('.').filter(Boolean).every(c => x.cls.has(c)) && (!at || (at in x.attrs && (av === undefined || x.attrs[at] === av)))
    const out: N[] = []
    const walk = (x: N) => { for (const c of x.children) { if (hit(c)) out.push(c); walk(c) } }
    walk(n)
    return out
  }
  Object.defineProperty(n, 'firstChild', { get: () => n.children[0] ?? null })
  n.querySelector = (s: string) => found(s)[0] ?? null
  n.querySelectorAll = found
  return n
}
function dockPage(figures: Record<string, { left: number; top: number; width: number; height: number } | null>, host = true) {
  const box = node({ clientWidth: 960, clientHeight: 540, cls: ['rstage'] })
  const mk = (slot: string) => node({ cls: ['picframe'], attrs: { 'data-slot': slot, 'data-picframe': `s02.${slot}` } })
  const f1 = mk('picture'), f2 = mk('picture_2'), all = node({ tag: 'button', cls: ['pf-all'] })
  const over = node({ cls: ['picframes'] }), wrap = node({ cls: ['rstage-wrap'] }), dock = node({ cls: ['picdock'], attrs: { 'data-picdock': 's02' } }), col = node()
  dock.hidden = true
  over.appendChild(all); over.appendChild(f1); over.appendChild(f2); wrap.appendChild(box); wrap.appendChild(over); col.appendChild(wrap); col.appendChild(dock)
  const STAGE: Fx = { host: null }
  if (host) {
    const root = { querySelector: (s: string) => { const k = /data-slot="([^"]+)"/.exec(s)![1]; const r = figures[k]; return r ? { getBoundingClientRect: () => ({ ...r }) } : null } }
    const h = node({ shadowRoot: root, getBoundingClientRect: () => ({ left: 100, top: 50, width: 960, height: 540 }) })
    box.appendChild(h); STAGE.host = h
  }
  const src = /  function placeFrames\(\) \{[\s\S]*?\n  \}\n/.exec(html)![0]
  const ctx = vm.createContext({ stageBox: () => box, STAGE, THUMBS: { w: 1920, h: 1080 } })
  const placeFrames = vm.runInContext(`${src}; placeFrames`, ctx) as () => void
  return { f1, f2, all, over, dock, placeFrames }
}

test('placeFrames keeps a measured picture\'s frame on its figure and docks the one with no figure under the slide', () => {
  const figs: Record<string, { left: number; top: number; width: number; height: number } | null> = { picture: { left: 196, top: 104, width: 480, height: 270 }, picture_2: null }
  const p = dockPage(figs)
  p.placeFrames()
  assert.ok(p.f1.cls.has('placed') && !p.f1.cls.has('docked') && p.f1.parentNode === p.over, 'measured: on its picture')
  assert.deepEqual([p.f1.style.left, p.f1.style.top, p.f1.style.width, p.f1.style.height], ['10%', '10%', '50%', '50%'])
  assert.ok(p.f2.cls.has('docked') && !p.f2.cls.has('placed') && p.f2.parentNode === p.dock, 'no figure: docked, not floating over the slide')
  assert.equal(p.dock.hidden, false, 'the dock shows')
  assert.equal(p.all.parentNode, p.over, 'a frame is still over the slide: Approve all stays with it')
  // its figure appears on the next measure: the frame goes back onto its picture
  figs.picture_2 = { left: 100, top: 50, width: 96, height: 54 }
  p.placeFrames()
  assert.ok(p.f2.cls.has('placed') && !p.f2.cls.has('docked') && p.f2.parentNode === p.over)
  assert.equal(p.dock.hidden, true, 'an empty dock is hidden')
})

test('placeFrames with no drawn slide (no measure at all) docks every frame and Approve all with them', () => {
  const p = dockPage({}, false)
  p.placeFrames()
  assert.ok([p.f1, p.f2].every(f => f.cls.has('docked') && !f.cls.has('placed') && f.parentNode === p.dock), 'every frame is in the dock')
  assert.equal(p.all.parentNode, p.dock, 'Approve all moved to the dock')
  assert.equal(p.dock.children[0], p.all, 'first in it')
  assert.equal(p.over.children.length, 0, 'nothing is left over the slide')
  assert.equal(p.dock.hidden, false)
  // a figure with no size is no measure either
  const q = dockPage({ picture: { left: 0, top: 0, width: 0, height: 0 }, picture_2: null })
  q.placeFrames()
  assert.ok(q.f1.parentNode === q.dock && q.f2.parentNode === q.dock)
})
