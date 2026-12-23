// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The Ideation page (feature ideation-board): what its board, Booth and bar say, and what each press writes, from the contract's own
// fixtures (app/templates/ideation/example/), with the carried research put where the host keeps it (data.projection). The page's pure
// blocks (layout, logic and the ones carried from Territories, which was removed) run alone. The carried modules have their own files:
// ideationWorld, ideationPictures, ideationFrames, ideationLookups and ideationExports.

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'
import { validate, type Schema } from './schemaCheck'
import { bundle as bundleCanvas, scan as scanCanvas, GLOBAL as CANVAS_GLOBAL } from '../scripts/canvas-engine.mjs'

let root = new URL('.', import.meta.url)
while (!existsSync(new URL('package.json', root))) root = new URL('..', root)
const dir = new URL('templates/ideation/', root)
const html = readFileSync(new URL('index.html', dir), 'utf8')
const block = (id: string) => { const s = new RegExp(`<script id="${id}">([\\s\\S]*?)</script>`).exec(html)?.[1]; assert.ok(s, `the page has its ${id} block`); return s }
const sphereDir = new URL('templates/shared/agent-sphere/', root)
const engine = `(function (window) {\n${['finish.js', 'agent-view.js', 'extra.js', 'roles.js'].map(f => readFileSync(new URL(f, sphereDir), 'utf8')).join('\n')}\n})(globalThis);\n`
const helper = /<script>([\s\S]*?var NapkinSource[\s\S]*?)<\/script>/.exec(readFileSync(new URL('templates/shared/source-card.html', root), 'utf8'))![1]
const blocks = ['ideation-layout', 'ideation-logic', 'ideation-world-logic', 'ideation-pictures-logic', 'ideation-exports-logic', 'ideation-lookups-logic'].map(block).join(';\n')

type Doc = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
type Ui = Record<string, unknown>
type Write = { action: string; leaves: [string, unknown][]; rationale: string; undo?: Doc; undoRest?: Doc[]; cites?: string[] }
type Act = { writes?: Write[]; look?: { path: string; value: unknown }[]; job?: { input: Doc; step: string; agent: string; what?: string; picture?: string }; toast?: string; ui?: Ui } | null
type Call = { path?: string; value?: unknown; patch?: Doc; opts: Doc }
type Box = { x: number; y: number; w: number; h: number }
type Wire = { x: number; y: number; w: number; a: string; colour: string }
type Plan = { cards: Record<string, Box>; scale: number; wires: Wire[]; W: number; H: number; fixed: Box[]; size: { w: number; h: number; head: number }; heads: Record<string, Box>; nodes: Box[]; cols: number }
// Production's canvas engine, the slice make_ideation inlines at the page's canvas-engine marker, built from the engine's own sources as
// the maker builds it (app/scripts/canvas-engine.mjs; it needs `npm ci --omit=dev` in production-tool/canvas-engine).
const canvas = await bundleCanvas()
const ctx = vm.createContext({})
vm.runInContext(`${canvas.code}\n${engine}${helper}\n${blocks};`, ctx)
// The same blocks with no engine (a page packed where it could not be built): the layout draws and places on its own.
const bare = vm.createContext({})
vm.runInContext(`${engine}${helper}\n${blocks};`, bare)
const L = vm.runInContext('IdeationLogic', ctx) as {
  TASKS: Record<string, string>
  view(d: Doc, ui?: Ui): string
  act(d: Doc, ui: Ui, e: Doc, env?: Doc): Act
  callOf(w: Write, d: Doc, doc?: string): Call
  commit(w: Write, d: Doc, clan: Doc, doc?: string): unknown
  lookCall(path: string, value: unknown): Call
  jobCall(input: Doc, clan: Doc): unknown
  barItems(d: Doc, ui?: Ui): Doc[]
  stepState(d: Doc, ui?: Ui): { at: string }
  heldBy(chain: Doc[], doc: string, path: string): boolean
  proposalAt(chain: Doc[], doc: string, path: string, current: unknown, ignored?: Doc): Doc | null
  pushAgent(i: Doc, kind: string): string
  doneWords(job: Doc, before: Doc, after: Doc, data?: Doc): { text: string; agent: string | null } | null
  assetNameOf(fileName: string, now: number): string
}
type Layout = {
  arrangeTree(items: Doc[], cols: number): { pos: Record<string, { col: number; row: number }>; joins: Doc[]; rows: number }
  plan(o: Doc): Plan
  overlaps(cards: Plan['cards'], skip?: Doc): string[][]
  drop(P: Plan, id: string, at: { x: number; y: number }): { x: number; y: number }
  engine(): boolean
  CARD_W: number
  GAP: number
}
const Lay = vm.runInContext('IdeationLayout', ctx) as Layout
const Bare = vm.runInContext('IdeationLayout', bare) as Layout

const eq = (a: unknown, b: unknown, m?: string) => assert.deepEqual(JSON.parse(JSON.stringify(a)), b, m)
const json = (rel: string) => JSON.parse(readFileSync(new URL(rel, dir), 'utf8')) as Doc
const DOC = 'doc_ideation_test'
const ENV = { me: { name: 'Aoife' }, now: '2026-12-04T12:00:00Z', rnd: (() => { let n = 0; return () => ((n++ * 7919) % 1000) / 1000 })() }

/** A fixture as the page meets it: the carried facts and findings under the host's projection. */
function doc(rel: string): Doc {
  const d = json(rel)
  if (d.upstream) {
    const pins: Doc = {}, findings: Doc = {}
    for (const f of json('example/facts.json').facts as Doc[]) pins[f.id] = { value: f.value, unit: f.unit, as_of: f.as_of, confidence: f.confidence }
    for (const f of json('example/findings.json').findings as Doc[]) findings[f.id] = { statement: f.statement, status: f.status, confidence: f.confidence, cites: f.cites }
    d.projection = { pins, findings }
  }
  return d
}
const FIX = { empty: 'example/states/empty.json', ideas: 'example/states/ideas.json', themed: 'example/states/themed.json', built: 'example/states/built.json', done: 'example/data.json' }

/** schema.json's definitions with $refs inlined and allOf left out, for the small checker (it reads no patternProperties: so each written
 *  value is checked against its own definition). */
const schemaJson = json('schema.json')
function def(name: string): Schema {
  const defs = schemaJson.definitions as Doc
  const walk = (n: unknown, depth = 0): unknown => {
    if (Array.isArray(n)) return n.map(x => walk(x, depth))
    if (n && typeof n === 'object') {
      const o = n as Doc
      if (typeof o.$ref === 'string') { assert.ok(depth < 12, 'a $ref cycle'); return walk(defs[o.$ref.split('/').pop()!], depth + 1) }
      const out: Doc = {}
      for (const [k, v] of Object.entries(o)) if (k !== 'allOf' && k !== 'anyOf') out[k] = walk(v, depth)
      return out
    }
    return n
  }
  return walk(defs[name]) as Schema
}
const ui0 = (more: Ui = {}): Ui => ({ docId: DOC, vw: 1100, vh: 760, more: [], ...more })
const pane = (h: string) => /data-pane="(\w+)"/.exec(h)?.[1]
const view = (h: string) => /<div class="nk" data-view="(\w+)"/.exec(h)?.[1]

// ── the layout ──────────────────────────────────────────────────────────────

test('a new board is {} (the host starts every document empty) or a spin-off’s upstream alone: it shows an empty board, and a card adds to it', () => {
  for (const d of [{}, { upstream: doc(FIX.ideas).upstream, projection: doc(FIX.ideas).projection }] as Doc[]) {
    const h = L.view(d, ui0())
    assert.doesNotMatch(h, /Opening the board/)
    assert.match(h, /data-act="add"/, 'the typing bar is there')
    const r = L.act(d, ui0(), { a: 'add', text: 'Two coffees, one ticket' }, ENV)!
    const { calls } = callsOf(r, d)
    assert.equal(calls.length, 1)
    assert.match(String(calls[0][0]), /^board\.ideas\.id_[0-9a-f]+$/)
  }
})

test('a card’s Said by, with nobody in the room named yet, says how to name them instead of an empty row', () => {
  const d = doc(FIX.empty)
  const r = L.act(d, ui0(), { a: 'add', text: 'Two coffees, one ticket' }, ENV)!
  const id = String((callsOf(r, d).calls[0] as unknown[])[0]).split('.').pop()!
  d.board.ideas[id] = { text: 'Two coffees, one ticket', kind: 'idea', by: 'person', state: 'live', at: ENV.now }
  d.board.people = {}
  assert.match(L.view(d, ui0({ sel: id })), /Nobody in the room is named yet/)
})

test('research alone arrived: the Booth says research arrived, never a brief', () => {
  const d = doc(FIX.ideas)
  const research = { upstream: { research: d.upstream.research }, projection: d.projection } as Doc
  const h = L.view(research, ui0())
  assert.match(h, /Research arrived, with no brief\. Nobody has read it for insights yet\./)
  assert.doesNotMatch(h, /A brief arrived/)
  const said = L.doneWords({ step: 'insights', agent: 'review' }, { ideas: 0, insights: 0, themes: 0, routes: 0 }, { ideas: 5, insights: 4, themes: 0, routes: 0 }, research)!
  assert.match(said.text, /^Found 4 insights in the research\./)
})

test('a picture’s asset name is flat: the host refuses a name with a slash ("invalid asset name", the live walk)', () => {
  for (const f of ['platform 4.png', '../../etc/passwd', '', 'Ünïcode café.jpeg']) {
    const n = L.assetNameOf(f, 1765000000000)
    assert.doesNotMatch(n, /\//, n)
    assert.match(n, /^board-[0-9a-z]+-[\w.-]+$/, n)
  }
  assert.equal(L.assetNameOf('platform 4.png', 1765000000000), 'board-' + (1765000000000).toString(36) + '-platform-4.png')
})

test('a picture card asks the Review agent what it shows; the picture goes with the request; the Booth offers it again until there is a caption', () => {
  const d = doc(FIX.ideas)
  const r = L.act(d, ui0(), { a: 'picture', text: '', name: 'platform-4', picture: 'board-abc-platform-4.png' }, ENV)!
  const add = callsOf(r, d).calls[0] as unknown[]
  const id = String(add[0]).split('.').pop()!
  eq(r.job, { input: { step: 'caption_picture', card: id }, step: 'caption_picture', agent: 'review', what: 'Describing the picture', picture: 'board-abc-platform-4.png' })
  // busy, or no agents here: the card is added and the caption waits, quietly
  const busy = { id: 'j1', state: 'running', step: 'push_idea', agent: 'core' }
  assert.equal(L.act(d, ui0({ job: busy }), { a: 'picture', name: 'p', picture: 'board-p.png' }, ENV)!.job, undefined)
  assert.equal(L.act(d, ui0({ mw: false }), { a: 'picture', name: 'p', picture: 'board-p.png' }, ENV)!.job, undefined)
  d.board.ideas[id] = { text: 'platform-4', kind: 'reference', by: 'person', state: 'live', at: ENV.now, picture: 'board-abc-platform-4.png' }
  const before = L.view(d, ui0({ sel: id }))
  assert.match(before, /What it shows/)
  assert.match(before, /data-act="caption"[^>]*>Describe the picture</)
  assert.equal(L.act(d, ui0(), { a: 'caption', id }, ENV)!.job!.picture, 'board-abc-platform-4.png')
  assert.match(L.act(d, ui0({ job: busy }), { a: 'caption', id }, ENV)!.toast!, /still working/)
  d.board.ideas[id].caption = 'A crowded platform at dusk.'
  const after = L.view(d, ui0({ sel: id }))
  assert.match(after, /A crowded platform at dusk\./)
  assert.doesNotMatch(after, /Describe the picture/)
  assert.equal(L.act(d, ui0(), { a: 'caption', id }, ENV), null, 'written once')
  assert.match(after, /aria-label="[^"]*The picture shows: A crowded platform at dusk\./)
})

test('thin areas: offered on the board once there are themes; one request to the Review agent; a thin card says where it came from', () => {
  assert.doesNotMatch(L.view(doc(FIX.ideas), ui0()), /data-act="thin"/, 'no themes yet: nothing to be thin against')
  assert.match(L.act(doc(FIX.ideas), ui0(), { a: 'thin' }, ENV)!.toast!, /Find the themes first/)
  const d = doc(FIX.themed)
  assert.match(L.view(d, ui0()), /data-act="thin"[^>]*>Find where the board is thin</)
  eq(L.act(d, ui0(), { a: 'thin' }, ENV)!.job!.input.step, 'thin_areas')
  const id = Object.keys(d.board.ideas)[0]
  Object.assign(d.board.ideas[id], { by: 'agent', agent: 'opposite', push: 'thin', parents: undefined })
  assert.match(L.view(d, ui0({ sel: id })), /Written by an agent, where the board was thin\./)
  assert.match(L.doneWords({ step: 'thin_areas', agent: 'review' }, { ideas: 5, insights: 0, themes: 3, routes: 0 }, { ideas: 8, insights: 0, themes: 3, routes: 0 }, d)!.text, /^Wrote 3 cards where the board was thin/)
  assert.match(L.doneWords({ step: 'thin_areas', agent: 'review' }, { ideas: 5, insights: 0, themes: 3, routes: 0 }, { ideas: 5, insights: 0, themes: 3, routes: 0 }, d)!.text, /not thin anywhere/)
})

test('the Booth says which model writes the ideas, as the app’s own two-way choice; nothing until the host has said', () => {
  const d = doc(FIX.ideas)
  assert.doesNotMatch(L.view(d, ui0()), /data-fable/, 'no word from the host yet')
  const on = L.view(d, ui0({ models: { client: { id: 'cli_0a1b2c3d', name: 'Linea' }, fable: { on: true } } }))
  assert.match(on, /Ideas written by/)
  assert.match(on, /class="seg" role="group" aria-label="Model for Linea’s ideas"><button type="button" data-fable="on" aria-pressed="true">Claude Fable 5\.2<\/button><button type="button" data-fable="off" aria-pressed="false">Claude Opus 5\.5</)
  assert.match(on, /Fable only with Linea’s agreement: AWS may keep prompts and answers for up to 30 days for review\. This applies to all of Linea’s boards\./)
  const off = L.view(d, ui0({ models: { client: { id: 'cli_0a1b2c3d', name: 'Linea' }, fable: { on: false, by: 'human:x', at: '2026-12-06T10:00:00Z' } } }))
  assert.match(off, /data-fable="on" aria-pressed="false">Claude Fable 5\.2<\/button><button type="button" data-fable="off" aria-pressed="true"/)
  assert.match(off, /Changed 6 Dec 2026\./)
  assert.match(L.view(d, ui0({ models: { client: { id: 'cli_0a1b2c3d', name: 'Linea' }, fable: { on: true } }, modelsBusy: true })), /data-fable="on" aria-pressed="true" disabled/)
  const none = L.view(d, ui0({ models: { client: null, fable: { on: true } } }))
  assert.match(none, /This board has no client, so it uses Fable 5\.2\./)
  assert.doesNotMatch(none, /data-fable/)
})

test('Back from a campaign’s own page returns to Greenlight, where it was opened from, never to the Campaigns step', () => {
  const d = doc(FIX.done)
  const id = (d.greenlit as Doc[])[0].territory_id
  const h = L.view(d, ui0({ view: 'greenlight', world: id }))
  assert.match(h, /class="backlink" data-w-back>← Greenlight</)
  assert.doesNotMatch(h, /data-step="campaigns">← Campaigns/)
  assert.match(L.view(d, ui0({ view: 'greenlight' })), /data-step="campaigns">← Campaigns</, 'on the Greenlight list itself, back is the step before')
})

test('arrangeTree puts a card’s builds in a row beside it, and builds on a build beneath that row, one column in', () => {
  const items = [
    { id: 'a' }, { id: 'b1', parent: 'a', batch: 'x' }, { id: 'b2', parent: 'a', batch: 'x' }, { id: 'b3', parent: 'a', batch: 'x' },
    { id: 'c1', parent: 'b1', batch: 'y' }, { id: 'd' }, { id: 'e', parent: 'a', batch: 'z' }
  ]
  const t = Lay.arrangeTree(items, 6)
  const p = t.pos
  assert.equal(p.b1.row, p.a.row, 'a batch sits in its parent’s row')
  eq([p.b1.col, p.b2.col, p.b3.col], [p.a.col + 1, p.a.col + 2, p.a.col + 3], 'one column each, to the right of the parent')
  assert.equal(p.c1.col, p.b1.col + 1, 'a build on a build goes one column in from it')
  assert.ok(p.c1.row > p.b1.row, 'beneath the row it was built on')
  assert.ok(p.e.row > p.c1.row, 'a second request on the same card is a row of its own, below the first family')
  const seen = new Set(Object.values(p).map(x => `${x.col}:${x.row}`))
  assert.equal(seen.size, items.length, 'no two cards share a cell')
})

test('Present: the board alone grows for the room when it fits, never past half as big again, and never smaller than outside Present', () => {
  const few = [{ id: 'a' }, { id: 'b' }, { id: 'c', parent: 'a' }]
  const vw = 1440 - 26, vh = 900 - 70
  const plain = Lay.plan({ mode: 'cards', vw, vh, items: few, insights: 2, lanes: [] })
  const shown = Lay.plan({ mode: 'cards', vw, vh, items: few, insights: 2, lanes: [], present: true })
  assert.equal(plain.scale, 1)
  assert.ok(shown.scale > 1 && shown.scale <= 1.5, `a few cards grow: ${shown.scale}`)
  eq(Lay.overlaps(shown.cards), [])
  const d = doc(FIX.done)
  const ideas = Object.entries(d.board.ideas as Doc).map(([id, i]) => ({ id, parent: (i.parents || [])[0], theme: i.theme }))
  const full = Lay.plan({ mode: 'cards', vw, vh, items: ideas, insights: insOf(d), lanes: [] })
  const fullShown = Lay.plan({ mode: 'cards', vw, vh, items: ideas, insights: insOf(d), lanes: [], present: true })
  assert.ok(fullShown.scale >= full.scale, 'with no typing bar to keep room for, a full board is never smaller in Present')
  eq(Lay.overlaps(fullShown.cards), [])
})

test('the board of cards: each insight heads the cards that grew from it, the room’s cards have their own group, groups wrap, nothing shrinks', () => {
  const d = doc(FIX.ideas), items = itemsOf(d), ins = insOf(d)
  const P = Lay.plan({ mode: 'cards', vw: 1440 - 316 - 26, vh: 900 - 70, items, insights: ins })
  assert.equal(P.scale, 1, 'never shrunk to fit: the board scrolls')
  for (const it of items) {
    const head = P.heads[it.group || '#room'], c = P.cards[it.id]
    assert.ok(head, `${it.id} has a group`)
    assert.ok(c.y > head.y && c.x >= head.x && c.x + c.w <= head.x + head.w + 0.5, `${it.id} sits under its group’s head`)
  }
  assert.ok(Object.keys(P.heads).includes('#room'), 'the room’s own cards')
  for (const id of ins) assert.ok(P.heads[id] && P.heads[id].h === P.size.head, `insight ${id} heads a group, as a card`)
  const kid = items.find(i => i.parent)!, par = P.cards[kid.parent!]
  assert.ok(P.cards[kid.id].y > par.y && P.cards[kid.id].x > par.x, 'a build sits under its card, a step in')
  // Fourteen insights: they fill the width and wrap; the board grows down and is never shrunk.
  const many = Array.from({ length: 14 }, (_, k) => 'in_x' + k)
  const cards = many.flatMap((g, k) => Array.from({ length: 1 + (k % 4) }, (_, n) => ({ id: `c${k}_${n}`, group: g })))
  for (const size of ['s', 'm', 'l']) for (const vw of [1280 - 340 - 26, 1440 - 316 - 26, 1920 - 26]) {
    const Q = Lay.plan({ mode: 'cards', vw, vh: 830, items: cards, insights: many, size })
    assert.equal(Q.scale, 1, `${size} at ${vw}: not shrunk`)
    assert.ok(Q.cols >= 3, `${size} at ${vw}: groups fill the width (${Q.cols} columns)`)
    assert.ok(Math.max(...Object.values(Q.heads).map(h => h.x + h.w)) <= vw, `${size} at ${vw}: nothing past the right edge`)
    eq(Lay.overlaps({ ...Q.cards, ...Object.fromEntries(Object.entries(Q.heads).map(([k, h]) => ['#' + k, h])) }), [], `${size} at ${vw}: no card over another or over an insight`)
    assert.ok(Q.H > 830, `${size} at ${vw}: the board grows down and scrolls`)
  }
  const sm = Lay.plan({ mode: 'cards', vw: 1098, vh: 830, items: cards, insights: many, size: 's' }), lg = Lay.plan({ mode: 'cards', vw: 1098, vh: 830, items: cards, insights: many, size: 'l' })
  assert.ok(lg.size.w > sm.size.w && lg.size.h > sm.size.h && lg.cols < sm.cols, 'large cards are bigger, so fewer to a row')
  // Zoomed out, the board is laid out wider (more columns), so Fit all fills the screen rather than leaving a strip; it is at most 100%.
  const fit = Lay.plan({ mode: 'cards', vw: 1098, vh: 830, items: cards, insights: many, size: 'm', fit: true })
  assert.ok(fit.scale < 1 && fit.scale >= 0.3, `Fit all zooms out: ${fit.scale}`)
  assert.ok((fit.H) * fit.scale <= 830 + 1, 'and the whole board fits the screen')
  assert.ok(fit.cols > Lay.plan({ mode: 'cards', vw: 1098, vh: 830, items: cards, insights: many, size: 'm' }).cols, 'with more columns than at 100%')
  const few = Lay.plan({ mode: 'cards', vw: 1098, vh: 830, items: cards.slice(0, 3), insights: many.slice(0, 2), size: 'm', fit: true })
  assert.equal(few.scale, 1, 'a board that fits already stays at 100%')
})

test('card size and zoom in the slim row: S, M, L kept on the board; the board of cards scrolls in its view', () => {
  const d = doc(FIX.ideas)
  const h = L.view(d, ui0())
  assert.match(h, /role="group" aria-label="Card size"><button type="button" data-size="s" aria-pressed="false"[^>]*>S<\/button><button type="button" data-size="m" aria-pressed="true"/)
  assert.match(h, /id="ibView" data-scroll="yes"><div class="sizer" style="width:\d+px;height:\d+px"><div class="scene" id="ibScene" data-size="m"/)
  d.board_look = { ...(d.board_look || {}), size: 'l' }
  assert.match(L.view(d, ui0()), /data-size="l" aria-pressed="true"/)
  assert.match(L.view(d, ui0()), /class="scene" id="ibScene" data-size="l"/)
})

test('the board never puts two cards on top of each other, at laptop and desktop sizes, with or without the Booth', () => {
  for (const rel of [FIX.ideas, FIX.themed, FIX.done]) {
    const d = doc(rel)
    const ideas = Object.entries(d.board.ideas as Doc).filter(([, i]) => i.state !== 'aside').map(([id, i]) => ({ id, parent: (i.parents || [])[0], also: (i.parents || []).slice(1), batch: i.batch, theme: i.theme }))
    for (const [vw, vh] of [[1280 - 340 - 26, 800 - 46 - 24], [1440 - 316 - 26, 900 - 70], [1920 - 340 - 26, 1080 - 70], [1920 - 26, 1080 - 70]]) {
      for (const mode of Object.keys(d.board.themes).length ? ['cards', 'themes'] : ['cards']) {
        const lanes = mode === 'themes' ? Object.keys(d.board.themes).concat(['new']) : []
        const plan = Lay.plan({ mode, vw, vh, items: ideas, insights: insOf(d), lanes })
        eq(Lay.overlaps(plan.cards), [], `${rel} ${mode} at ${vw}×${vh}`)
        assert.ok(plan.scale >= 0.6, 'smaller only when it would not fit, and never below 60%')
      }
    }
  }
  // Many builds on one card still fit their columns without overlapping.
  const many = [{ id: 'r' }].concat(Array.from({ length: 14 }, (_, i) => ({ id: 'k' + i, parent: 'r', batch: 'b' + Math.floor(i / 3) } as { id: string; parent?: string; batch?: string })))
  for (const cols of [2, 3, 5, 8]) {
    const t = Lay.arrangeTree(many, cols)
    assert.equal(new Set(Object.values(t.pos).map(x => `${x.col}:${x.row}`)).size, many.length, `${cols} columns`)
    assert.ok(Object.values(t.pos).every(x => x.col < cols), 'inside the columns there are')
  }
})

// ── the canvas engine: a moved card's lines, and where a dropped card lands ─────

/** The cards of a fixture as the page hands them to the layout (boardModel's items). */
/** The cards as the page hands them to the layout: each in the group of the insight its first card grew from (round two). */
const itemsOf = (d: Doc) => {
  const all = d.board.ideas as Doc
  const rootFrom = (id: string): string | null => { const seen = new Set<string>(); let c = id; while (all[c] && (all[c].parents || []).length && all[all[c].parents[0]] && !seen.has(c)) { seen.add(c); c = all[c].parents[0] } return all[c] ? all[c].from || null : null }
  return Object.entries(all).filter(([, i]) => i.state !== 'aside')
    .map(([id, i]) => ({ id, parent: (i.parents || [])[0] || null, also: (i.parents || []).slice(1), batch: i.batch || null, theme: i.theme || null, group: rootFrom(id), colour: 'var(--ink)' }))
}
/** The insights' ids, in order, as the page hands them to the layout. */
const insOf = (d: Doc) => ((d.focus && d.focus.insights) || []).map((x: Doc) => x.id)
/** Both ends of a line piece. */
const ends = (w: Wire) => { const r = (+w.a * Math.PI) / 180; return [[w.x, w.y], [w.x + w.w * Math.cos(r), w.y + w.w * Math.sin(r)]] }
/** Whether a point lies on a box's edge (within a pixel and a half). */
const onEdge = ([x, y]: number[], b: Box, t = 1.5) =>
  x >= b.x - t && x <= b.x + b.w + t && y >= b.y - t && y <= b.y + b.h + t && !(x > b.x + t && x < b.x + b.w - t && y > b.y + t && y < b.y + b.h - t)
const meets = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

test('the canvas engine the page inlines is the slice it uses, and reaches no WebAssembly, worker, fetch or eval', () => {
  eq(scanCanvas(canvas.code), [], 'nothing the frame forbids')
  assert.ok(canvas.bytes < 40 * 1024, `small: ${canvas.bytes} bytes`)
  assert.ok(vm.runInContext(`typeof ${CANVAS_GLOBAL}.linkRoute === 'function' && typeof ${CANVAS_GLOBAL}.nearestFree === 'function'`, ctx))
  assert.ok(Lay.engine(), 'the layout finds the engine')
  assert.ok(!Bare.engine(), 'and runs without it')
  assert.equal(html.split('<!-- @napkin:canvas-engine -->').length, 2, 'the page asks for it once')
  assert.ok(html.indexOf('<!-- @napkin:canvas-engine -->') < html.indexOf('<script id="ideation-layout">'), 'before the layout that reads it')
})

test('the lines follow a dragged card: each is the engine’s bound link, routed from the two cards’ boxes wherever the card is', () => {
  const d = doc(FIX.ideas), items = itemsOf(d), ins = insOf(d)
  const kid = items.find(i => i.parent && items.some(p => p.id === i.parent))!
  assert.ok(kid, 'the fixture has a card built on another')
  const base = { mode: 'cards', vw: 1440 - 316 - 26, vh: 900 - 70, items, insights: ins }
  const before = Lay.plan(base)
  const starts: number[][][] = []
  for (const at of [{ x: 640, y: 420 }, { x: 820, y: 120 }, { x: 300, y: 600 }]) {
    const p = Lay.plan({ ...base, moved: { [kid.id]: at } }), me = p.cards[kid.id], par = p.cards[kid.parent!]
    eq({ x: me.x, y: me.y }, at, 'the card is where it was put')
    eq(par, JSON.parse(JSON.stringify(before.cards[kid.parent!])), 'what it was built on stays')
    const pieces = p.wires.flatMap(ends)
    assert.ok(pieces.some(pt => onEdge(pt, me)), `a line reaches the card’s edge at ${at.x},${at.y}`)
    assert.ok(pieces.some(pt => onEdge(pt, par)), 'and leaves from the edge of what it was built on')
    assert.ok(!pieces.some(pt => Math.abs(pt[0] - (me.x + me.w / 2)) < 1 && Math.abs(pt[1] - (me.y + me.h / 2)) < 1), 'edge to edge, not centre to centre')
    // Nothing is stored: the same boxes give the same line.
    eq(Lay.plan({ ...base, moved: { [kid.id]: at } }).wires, JSON.parse(JSON.stringify(p.wires)))
    starts.push(pieces)
  }
  assert.notDeepEqual(starts[0], starts[1], 'the line moved with the card')
  // Without the engine the line still follows, straight from centre to centre (the page before the spike).
  const at = { x: 640, y: 420 }, p = Bare.plan({ ...base, moved: { [kid.id]: at } }), me = p.cards[kid.id]
  assert.ok(p.wires.flatMap(ends).some(pt => Math.abs(pt[0] - (me.x + me.w / 2)) <= 1 && Math.abs(pt[1] - (me.y + me.h / 2)) <= 1))
  // A card nobody moved keeps the tree’s lines exactly.
  eq(Bare.plan(base).wires, JSON.parse(JSON.stringify(before.wires)), 'the look of an untouched board is the layout’s own')
})

test('a drop never overlaps a card, the brief, the research or an insight, and stays on the board; a clear spot is kept as it was let go', () => {
  for (const rel of [FIX.ideas, FIX.themed, FIX.done]) {
    const d = doc(rel), items = itemsOf(d), ins = insOf(d)
    for (const [vw, vh] of [[1280 - 340 - 26, 800 - 46 - 24], [1440 - 316 - 26, 900 - 70], [1920 - 340 - 26, 1080 - 70]]) {
      const base = { mode: 'cards', vw, vh, items, insights: ins }
      const P = Lay.plan(base)
      for (const id of [items[0].id, items[items.length - 1].id]) {
        const me = P.cards[id]
        for (let y = -40; y < P.H + 40; y += 29) for (let x = -40; x < P.W + 40; x += 37) {
          const at = Lay.drop(P, id, { x, y }), box = { x: at.x, y: at.y, w: me.w, h: me.h }
          const where = `${rel} ${vw}×${vh} ${id} let go at ${x},${y}, landed ${at.x},${at.y}`
          assert.ok(at.x >= 0 && at.y >= 0 && at.x + me.w <= P.W + 0.5 && at.y + me.h <= P.H + 0.5, `on the board: ${where}`)
          for (const [k, c] of Object.entries(P.cards)) if (k !== id) assert.ok(!meets(box, c), `clear of ${k}: ${where}`)
          for (const f of P.fixed) assert.ok(!meets(box, f), `clear of the left column: ${where}`)
          // And as the page draws it after the drop (board_look.cards.<id> written, the plan made again): no two cards overlap.
          const again = Lay.plan({ ...base, moved: { [id]: at } })
          eq(Lay.overlaps(again.cards), [], where)
        }
      }
    }
  }
  // Let go somewhere clear: it stays exactly there.
  const d = doc(FIX.ideas), items = itemsOf(d), P = Lay.plan({ mode: 'cards', vw: 1440 - 316 - 26, vh: 900 - 70, items, insights: insOf(d) })
  const cw = P.cards[items[0].id].w, ch = P.cards[items[0].id].h
  const free = { x: Math.round(P.W - cw - 20), y: Math.round(P.H - ch - 40) }
  assert.ok(!Object.values(P.cards).some(c => meets({ ...free, w: cw, h: ch }, c)), 'the corner is clear in this fixture')
  eq(Lay.drop(P, items[0].id, free), free)
  // Let go on top of another card: the nearest clear place, a gap away.
  const other = P.cards[items[1].id], at = Lay.drop(P, items[0].id, { x: other.x + 10, y: other.y + 10 })
  assert.ok(!meets({ ...at, w: cw, h: ch }, other))
  assert.ok(Math.hypot(at.x - other.x - 10, at.y - other.y - 10) < 200, 'near where it was let go')
  // Without the engine a drop lands where it is let go, inside the board (the page before the spike).
  eq(Bare.drop(P, items[0].id, { x: other.x + 10, y: other.y + 10 }), { x: other.x + 10, y: other.y + 10 })
})

// ── the screens ─────────────────────────────────────────────────────────────

test('each fixture opens on its step, with the Booth on the step', () => {
  const cases: [string, string, string, RegExp][] = [
    [FIX.empty, 'board', 'cards', /No brief linked/],
    [FIX.ideas, 'board', 'cards', /Find the themes/],
    [FIX.themed, 'board', 'themes', /Group the 1 new card/],
    [FIX.built, 'campaigns', 'campaigns', /Developing the campaigns/],
    [FIX.done, 'greenlight', 'campaigns', /Developed, then chosen/]
  ]
  for (const [rel, step, layout, words] of cases) {
    const h = L.view(doc(rel), ui0())
    assert.equal(view(h), step, rel)
    assert.match(h, new RegExp(`data-layout="${layout}"`), rel)
    assert.equal(pane(h), step === 'greenlight' ? 'green' : 'board', rel)
    assert.match(h, words, rel)
  }
})

test('the board on its own says no brief is linked, and the Booth says Portals links one; with a brief, the insights step is offered', () => {
  const alone = L.view(doc(FIX.empty), ui0())
  assert.match(alone, /data-kind="brief" data-sel="brief" data-linked="no"/)
  assert.match(alone, /Portals › Made from › Link a brief…/)
  assert.doesNotMatch(alone, /data-act="insights"/)
  const brief = L.view(doc(FIX.empty), ui0({ sel: 'brief' }))
  assert.equal(pane(brief), 'source')
  assert.match(brief, /Portals › Made from › Link a brief…/)
  // A brief arrives (upstream, as a link or a spin-off writes it): Find the insights.
  const d = doc(FIX.empty), up = doc(FIX.ideas)
  d.upstream = up.upstream; d.projection = up.projection
  const h = L.view(d, ui0())
  assert.match(h, /<button type="button" class="ib-primary" data-act="insights">Find the insights<\/button>/)
  const r = L.act(d, ui0(), { a: 'insights' }, ENV)!
  eq(r.job!.input, { step: 'insights', by: 'Aoife' })
})

test('the Booth shows one thing at a time: a card, several, an insight, the research, a theme, a campaign', () => {
  const ideas = doc(FIX.ideas), themed = doc(FIX.themed), built = doc(FIX.built)
  assert.equal(pane(L.view(ideas, ui0({ sel: 'id_f3d4cd6d' }))), 'card')
  assert.equal(pane(L.view(ideas, ui0({ sel: 'id_f3d4cd6d', more: ['id_9113c50a'] }))), 'cards')
  assert.equal(pane(L.view(ideas, ui0({ sel: 'in_driver' }))), 'source')
  const research = L.view(ideas, ui0({ sel: 'research' }))
  assert.equal(pane(research), 'source')
  assert.match(research, /<clan-field ref="f_TIRED0418">/, 'the research node through the OS’s fields')
  const card = L.view(ideas, ui0({ sel: 'id_2116e23e' }))
  assert.doesNotMatch(card, /<clan-cite refs="f_DRIVER0431">/, 'no sources records carried: the fact’s cite would only say so')
  const withSources = doc(FIX.ideas); withSources.projection.sources = { src_linea03: { publisher: 'Linea' } }; withSources.projection.pins.f_DRIVER0431.sources = ['src_linea03']
  assert.match(L.view(withSources, ui0({ sel: 'id_2116e23e' })), /<clan-cite refs="f_DRIVER0431"><\/clan-cite>/, 'what a card rests on carries the OS’s cite')
  assert.match(L.view(ideas, ui0({ sel: 'id_e9d1d90d' })), /<clan-cite refs="fi_NOTALK003"><\/clan-cite>/, 'a finding’s cite says it was worked out')
  assert.match(card, /Take it further/)
  assert.match(card, /Ask an agent/)
  assert.match(card, /Add as my own build/)
  for (const w of ['Same way', 'Opposite', 'Next door', 'Challenge']) assert.match(card, new RegExp(`>${w}<`))
  assert.equal(pane(L.view(themed, ui0({ sel: 'th_9def2717' }))), 'theme')
  assert.equal(pane(L.view(built, ui0({ sel: 't_started' }))), 'campaign')
  // A Booth with something in it has the way back; the step's own has none.
  assert.match(L.view(ideas, ui0({ sel: 'id_f3d4cd6d' })), /class="ib-back" data-sel="">← Board</)
  assert.doesNotMatch(L.view(ideas, ui0()), /class="ib-back"/)
})

test('by theme: a lane per theme, the room’s own as a dashed lane, the new cards in the tray, and “You placed” on a placed card', () => {
  const h = L.view(doc(FIX.themed), ui0())
  for (const id of ['th_6b45a09f', 'th_9def2717', 'th_3d9a1cd5', 'th_8b77086c', 'new']) assert.match(h, new RegExp(`data-lane="${id}"`))
  assert.match(h, /New since the themes were found/)
  assert.match(h, /data-act="file">Group this one</)
  assert.match(h, /<span class="card-tab">You placed<\/span>/, 'The car stays home and sulks: placed by Priya')
  assert.match(h, /data-sort="question"/)
})

test('every chip on the board says what it rests on in short words (Fact 2, Finding 1, Insight 4, Brief: proposition), never “source details missing”', () => {
  const label = /^Insight \d+ · (Human truth|Tension|What if|Borrowed|Yours|Insight)$|^(Fact|Finding|Insight|Find) \d+\??( · to confirm)?$|^Brief: [a-z]+\??$|^Source\??$/
  for (const rel of Object.values(FIX)) {
    const d = doc(rel)
    const sels = [undefined, 'brief', 'research', 'in_driver', 'id_2116e23e', 'id_e9d1d90d', 'th_9def2717', 't_passenger']
    for (const sel of sels) {
      const h = L.view(d, ui0({ sel }))
      assert.doesNotMatch(h, /source details missing/i, `${rel} ${sel}`)
      for (const m of h.matchAll(/<span class="ib-chip"[^>]*>([^<]*)<\/span>/g)) assert.match(m[1], label, `${rel} ${sel}: “${m[1]}”`)
      // The OS's cite only in the Booth's rows, and only for what the document carries a source record for (a finding says it was worked out).
      const board = h.slice(h.indexOf('<section class="boardcol"'), h.indexOf('<aside class="ib-booth"'))
      assert.doesNotMatch(board, /<clan-cite/, `${rel} ${sel}: no OS cite on the board`)
      for (const m of h.matchAll(/<clan-cite refs="([^"]+)">/g)) assert.match(m[1], /^fi_/, `${rel} ${sel}: no source record is carried for ${m[1]}`)
    }
  }
  // A finding nobody has verified carries the mark on its chip; the brief's proposition is short enough for a card.
  const h = L.view(doc(FIX.ideas), ui0())
  assert.match(h, /data-derived="yes"[^>]*>Finding 1 · to confirm</, 'on an insight, in words')
  assert.match(h, /data-derived="yes" title="To confirm: nobody has verified it\.[^"]*">Finding 1</, 'on a card, its colour and its title')
  assert.match(h, />Brief: proposition</)
})

test('no heading names the tool or the project, and no price is shown', () => {
  for (const rel of Object.values(FIX)) {
    const d = doc(rel)
    for (const u of [ui0(), ui0({ sel: 'id_f3d4cd6d' }), ui0({ sel: 'brief' })]) {
      const h = L.view(d, u)
      assert.doesNotMatch(h, /<h1[\s>]/, rel)
      const heads = [...h.matchAll(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/g)].map(m => m[2].replace(/<[^>]+>/g, ''))
      for (const t of heads) {
        assert.doesNotMatch(t, /Ideation|Territories/i, `${rel}: “${t}”`)
        assert.ok(!t.toLowerCase().includes(String(d.title).toLowerCase()), `${rel}: the project’s name in a heading: “${t}”`)
      }
      assert.doesNotMatch(h, /[$€£]\s?\d/, rel)
    }
  }
})

test('Greenlight is Territories’ screen, with Portals where Continue in was', () => {
  const h = L.view(doc(FIX.done), ui0())
  assert.match(h, /Ranked by the blind judge/)
  assert.match(h, /data-green="t_started"/)
  assert.match(h, /Portals, in the top bar/)
  assert.doesNotMatch(h, /Continue in/)
  // what goes: the host's spin-off carries the document whole; Deck and Production read the greenlit routes when nothing was sent
  // (engine/deck/from_territory.py, production-tool/web/src/canvas/adapter/own/bringRoutes.test.ts)
  const deck = readFileSync(new URL('../engine/deck/from_territory.py', root), 'utf8')
  assert.match(deck, /with none \(the document was continued in without sending\) the greenlit routes are what goes/)
})

// ── a person's writes (contract §4) ─────────────────────────────────────────

function callsOf(r: Act, d: Doc): { calls: unknown[][]; clan: Doc } {
  const calls: unknown[][] = []
  const clan = { patchData: (...a: unknown[]) => { calls.push(a); return Promise.resolve({ ok: true }) } }
  for (const w of r!.writes || []) L.commit(w, d, clan, DOC)
  return { calls, clan }
}

test('adding a card writes board.ideas.<id> whole, as add_idea, with its target, and never calls the middleware', () => {
  const d = doc(FIX.ideas)
  const r = L.act(d, ui0(), { a: 'add', text: '  Two coffees,   one ticket ', kind: 'line', who: 'pp_9025c58f' }, ENV)!
  assert.ok(!r.job, 'no agent step')
  const { calls } = callsOf(r, d)
  assert.equal(calls.length, 1)
  const [path, value, opts] = calls[0] as [string, Doc, Doc]
  assert.match(path, /^board\.ideas\.id_[0-9a-f]{8}$/)
  eq(value, { text: 'Two coffees, one ticket', kind: 'line', by: 'person', who: 'pp_9025c58f', state: 'live', at: '2026-12-04T12:00:00Z' })
  eq(validate(value, def('idea')), [])
  assert.equal(opts.action, 'add_idea')
  assert.equal(opts.actor, 'human')
  assert.equal(opts.pinned, true)
  assert.ok(opts.rationale.length > 0)
  eq(opts.targets, [`${DOC}#${path}`])
  assert.equal(L.act(d, ui0(), { a: 'add', text: '   ' }, ENV), null, 'nothing typed, nothing written')
})

test('a move sets theme and placed as move_idea, names both leaves in its targets, and can be undone', () => {
  const d = doc(FIX.themed)
  const r = L.act(d, ui0(), { a: 'move', id: 'id_ece76dc4', theme: 'th_9def2717' }, ENV)!
  const { calls } = callsOf(r, d)
  assert.equal(calls.length, 1, 'one decision')
  const [patch, opts] = calls[0] as [Doc, Doc]
  eq(patch.board.ideas, { id_ece76dc4: { theme: 'th_9def2717', placed: true } })
  assert.equal(opts.action, 'move_idea')
  eq(opts.targets, [`${DOC}#board.ideas.id_ece76dc4.theme`, `${DOC}#board.ideas.id_ece76dc4.placed`, `${DOC}#board.undo`])
  const undo = patch.board.undo as Doc[]
  assert.equal(undo.length, 3, 'pushed on the two that were there')
  eq(undo[2].writes, [{ path: 'board.ideas.id_ece76dc4.theme', before: 'th_8b77086c' }, { path: 'board.ideas.id_ece76dc4.placed', before: null }])
  for (const u of undo) eq(validate(u, def('undo_entry')), [])
  // The board is held by those leaves only: the server's rule reads the targets.
  const chain = [{ id: 'd_1', kind: 'edit', actor: 'human:aoife', action: 'move_idea', targets: opts.targets, fields_changed: ['board'] }]
  assert.equal(L.heldBy(chain, DOC, 'board.ideas.id_ece76dc4.theme'), true)
  assert.equal(L.heldBy(chain, DOC, 'board.ideas.id_e20e0bac.theme'), false)
})

test('naming a theme writes name and named_by as name_theme, with those leaves as its targets', () => {
  const d = doc(FIX.themed)
  const r = L.act(d, ui0(), { a: 'name_theme', id: 'th_9def2717', text: 'Somebody else drives' }, ENV)!
  const { calls } = callsOf(r, d)
  const [patch, opts] = calls[0] as [Doc, Doc]
  eq(patch.board.themes, { th_9def2717: { name: 'Somebody else drives', named_by: 'person' } })
  assert.equal(opts.action, 'name_theme')
  eq(opts.targets, [`${DOC}#board.themes.th_9def2717.name`, `${DOC}#board.themes.th_9def2717.named_by`, `${DOC}#board.undo`])
})

test('a kind is one leaf: set_kind on board.ideas.<id>.kind', () => {
  const d = doc(FIX.ideas)
  const r = L.act(d, ui0(), { a: 'kind', id: 'id_f3d4cd6d', kind: 'question' }, ENV)!
  const { calls } = callsOf(r, d)
  eq(calls[0].slice(0, 2), ['board.ideas.id_f3d4cd6d.kind', 'question'])
  assert.equal((calls[0][2] as Doc).action, 'set_kind')
  eq((calls[0][2] as Doc).targets, [`${DOC}#board.ideas.id_f3d4cd6d.kind`])
  assert.equal(L.act(d, ui0(), { a: 'kind', id: 'id_f3d4cd6d', kind: 'poem' }, ENV), null, 'not a kind')
})

test('undo writes each before back and drops the entry, as undo', () => {
  const d = doc(FIX.themed)
  const r = L.act(d, ui0(), { a: 'undo' }, ENV)!
  const { calls } = callsOf(r, d)
  const [patch, opts] = calls[0] as [Doc, Doc]
  assert.equal(opts.action, 'undo')
  eq(patch.board.themes.th_6b45a09f, { name: 'Friday is already the weekend', named_by: 'agent' })
  eq(patch.board.undo, d.board.undo.slice(0, 1))
  eq(opts.targets, [`${DOC}#board.themes.th_6b45a09f.name`, `${DOC}#board.themes.th_6b45a09f.named_by`, `${DOC}#board.undo`])
})

test('removing is set_aside, a card stays in the document; accepting a suggested source cites it', () => {
  const d = doc(FIX.ideas)
  const rm = L.act(d, ui0(), { a: 'remove', ids: ['id_582ae02e'] }, ENV)!
  const c1 = callsOf(rm, d).calls[0] as [Doc, Doc]
  eq(c1[0].board.ideas, { id_582ae02e: { state: 'aside' } })
  assert.equal(c1[1].action, 'set_aside')
  const ok = L.act(d, ui0(), { a: 'accept_source', id: 'id_cb3b16a2', cite: 'f_TIRED0418' }, ENV)!
  const c2 = callsOf(ok, d).calls[0] as [Doc, Doc]
  eq(c2[0].board.ideas.id_cb3b16a2, { rests_on: ['f_TIRED0418'], suggested: null })
  assert.equal(c2[1].action, 'accept_source')
  eq(c2[1].cites, [`${DOC}#facts[f_TIRED0418]`])
})

test('how the board looks is board_look: no targets, no reason, not pinned', () => {
  const c = L.lookCall('cards.id_ece76dc4', { x: 10, y: 20 })
  eq(c, { path: 'board_look.cards.id_ece76dc4', value: { x: 10, y: 20 }, opts: { actor: 'human', action: 'look', rationale: '', pinned: false } })
  eq(validate({ x: 10, y: 20 }, def('card_at')), [])
  const r = L.act(doc(FIX.ideas), ui0(), { a: 'add_person', text: 'Mo' }, ENV)!
  eq(r.look, [{ path: 'speaker', value: (r.writes![0].leaves[0][0] as string).split('.').pop() }])
  eq(validate(r.writes![0].leaves[0][1], def('person')), [])
})

// ── the agents (contract §5, §6) ────────────────────────────────────────────

test('a push calls run_ideation with step push_idea, the card, the kind and the words', () => {
  const d = doc(FIX.ideas)
  const r = L.act(d, ui0(), { a: 'push_idea', id: 'id_f3d4cd6d', kind: 'opposite', text: 'for radio' }, ENV)!
  assert.ok(!r.writes?.length, 'an agent writes it, not the page')
  eq(r.job!.input, { step: 'push_idea', card: 'id_f3d4cd6d', kind: 'opposite', instruction: 'for radio', by: 'Aoife' })
  assert.equal(r.job!.agent, 'opposite')
  const calls: unknown[][] = []
  L.jobCall(r.job!.input, { apiProxy: (...a: unknown[]) => { calls.push(a); return Promise.resolve({}) } })
  eq(calls, JSON.parse(JSON.stringify([['middleware', { task: 'run_ideation', input: r.job!.input }]])))
  assert.equal(L.TASKS.run, 'run_ideation')
  // Same way is the card's own agent (core for a person's card); Next door is next door; Challenge the Review agent.
  assert.equal(L.pushAgent({ by: 'person' }, 'same'), 'core')
  assert.equal(L.pushAgent({ by: 'agent', agent: 'feel' }, 'same'), 'feel')
  assert.equal(L.pushAgent({ by: 'person' }, 'next'), 'adjacent')
  assert.equal(L.pushAgent({ by: 'person' }, 'rival'), 'review')
  assert.equal(L.act(d, ui0(), { a: 'push_idea', id: 'id_f3d4cd6d', kind: 'words', text: '' }, ENV), null, 'own words need words')
  // The rest of the board's steps, by name.
  eq(L.act(d, ui0(), { a: 'combine', ids: ['id_f3d4cd6d', 'id_9113c50a'] }, ENV)!.job!.input, { step: 'combine_ideas', cards: ['id_f3d4cd6d', 'id_9113c50a'], by: 'Aoife' })
  eq(L.act(d, ui0(), { a: 'themes' }, ENV)!.job!.input, { step: 'find_themes', by: 'Aoife' })
  eq(L.act(doc(FIX.themed), ui0(), { a: 'file' }, ENV)!.job!.input, { step: 'file_ideas', by: 'Aoife' })
  eq(L.act(doc(FIX.themed), ui0(), { a: 'redesign', id: 'th_9def2717' }, ENV)!.job!.input, { step: 'redesign_theme', theme: 'th_9def2717', by: 'Aoife' })
  eq(L.act(doc(FIX.themed), ui0(), { a: 'build_campaigns' }, ENV)!.job!.input, { step: 'build_campaigns', by: 'Aoife' })
})

test('while a job runs, the Booth and the bar say which agent works and what it reads, in its colour; no second request goes', () => {
  const d = doc(FIX.ideas)
  const job = { id: 'j1', state: 'running', step: 'push_idea', stage: 'push_idea', agent: 'opposite', reading: '“A ticket for the one who always drives”', progress: { done: 1, total: 3 } }
  const h = L.view(d, ui0({ job }))
  // the agent at work as Brief and Research show theirs (NapkinRoles.side): its sphere, IDEA AGENT, what it is doing, how far it is
  assert.match(h, /class="ib-work" aria-live="polite"><div class="side-agent bt-side">/)
  assert.match(h, /class="nk-job-role">IDEA AGENT</)
  assert.match(h, /class="nk-job-do">The opposite pole: Taking the card further, from “A ticket for the one who always drives”</)
  assert.match(h, /class="nk-job-st">1 of 3</)
  assert.match(h, /data-act="stop"/)
  // the step waits while the agent works: no stale words, no primary
  assert.match(h, /The agents are working\. Keep adding cards: nothing you do waits for them\./)
  assert.doesNotMatch(h, /class="ib-primary"/)
  assert.doesNotMatch(L.view(d, ui0()), /The agents are working/, 'the step’s own words come back when the work is done')
  const bar = L.barItems(d, ui0({ job }))
  eq(bar.slice(0, 2), [{ kind: 'run', working: true }, { kind: 'mode', mode: 'working', label: 'The opposite pole is working' }])
  assert.match(L.act(d, ui0({ job }), { a: 'themes' }, ENV)!.toast!, /still working/)
  assert.ok(L.act(d, ui0({ job }), { a: 'add', text: 'Still typing' }, ENV)!.writes!.length, 'the room keeps typing while it works')
})

test('a proposal beside a card a person placed shows Accept and Ignore; accepting is the person’s move, citing it', () => {
  const d = doc(FIX.themed)
  const path = 'board.ideas.id_9113c50a.theme'
  const chain = [
    { id: 'd_PROP1', kind: 'edit', agent: 'run_ideation@1/review', action: 'propose', targets: [`${DOC}#${path}`], proposed_value: 'th_3d9a1cd5' },
    { id: 'd_MOVE1', kind: 'edit', actor: 'human:priya', action: 'move_idea', targets: [`${DOC}#${path}`, `${DOC}#board.ideas.id_9113c50a.placed`] }
  ]
  assert.equal(L.heldBy(chain, DOC, path), true)
  assert.equal(L.proposalAt(chain, DOC, path, 'th_9def2717')!.id, 'd_PROP1')
  const h = L.view(d, ui0({ chain, sel: 'id_9113c50a' }))
  assert.match(h, /Review agent would put this in “Two hours off”/)
  assert.match(h, /data-prop-ok="d_PROP1"/)
  assert.match(h, /data-prop-no="d_PROP1"/)
  const r = L.act(d, ui0({ chain }), { a: 'accept_proposal', decision: 'd_PROP1' }, ENV)!
  const c = callsOf(r, d).calls[0] as [Doc, Doc]
  assert.equal(c[1].action, 'move_idea')
  eq(c[0].board.ideas.id_9113c50a, { theme: 'th_3d9a1cd5', placed: true })
  eq(c[1].cites, ['d_PROP1'])
  assert.equal(c[1].reasoning.because[0].cites[0], 'd_PROP1')
  assert.doesNotMatch(L.view(d, ui0({ chain, sel: 'id_9113c50a', ignored: { d_PROP1: 1 } })), /data-prop-ok/, 'ignored here')
  // Ignore is the person's decision on board.dismissed, citing the proposal: after a reload it stays ignored.
  const ig = L.act(d, ui0({ chain }), { a: 'ignore_proposal', decision: 'd_PROP1' }, ENV)!
  const ic = callsOf(ig, d).calls[0] as [string, unknown, Doc]
  assert.equal(ic[0], 'board.dismissed')
  eq(ic[1], ['d_PROP1'])
  assert.equal(ic[2].action, 'ignore_proposal')
  eq(ic[2].cites, ['d_PROP1'])
  const reloaded = doc(FIX.themed)
  reloaded.board.dismissed = ['d_PROP1']
  assert.doesNotMatch(L.view(reloaded, ui0({ chain, sel: 'id_9113c50a' })), /data-prop-ok/, 'still ignored after a reload')
  assert.equal(L.act(d, ui0({ chain }), { a: 'ignore_proposal', decision: 'not an id' }, ENV), null)
})

// ── the frame ───────────────────────────────────────────────────────────────

test('What the room said: one page from the board, the cards by theme with who said each, set-aside cards left out, the campaigns; printed by the host', async () => {
  const X = vm.runInContext('IdeationExports', ctx) as { canRecap(d: Doc): { ok: boolean; why: string }; recapHtml(d: Doc, when?: string): string; runRecap(d: Doc, host: Doc, when?: string): Promise<Doc> }
  assert.equal(X.canRecap({}).ok, false)
  assert.match(X.canRecap({}).why, /Add a card first/)
  const d = doc(FIX.built)
  const ids = Object.keys(d.board.ideas)
  d.board.ideas[ids[0]].state = 'aside'
  const h = X.recapHtml(d, '5 December 2026')
  assert.match(h, /^<!doctype html>/)
  assert.match(h, /What the room said · 5 December 2026/)
  const esc = (v: unknown) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
  for (const th of Object.values(d.board.themes) as Doc[]) assert.ok(h.includes(esc(th.name)), `theme ${th.name}`)
  assert.ok(!h.includes(esc(d.board.ideas[ids[0]].text)), 'a card set aside is left out')
  assert.match(h, /The campaigns/)
  for (const r of d.territories as Doc[]) if (r.status !== 'killed') assert.ok(h.includes(esc(r.name)), r.name)
  assert.doesNotMatch(h, /<script/i, 'a printed page runs nothing')
  const sent: unknown[][] = []
  const r = await X.runRecap(d, { exportDoc: (...a: unknown[]) => { sent.push(a); return Promise.resolve({ ok: true }) } }, '5 December 2026')
  assert.equal(r.ok, true)
  assert.equal(sent[0][0], 'pdf')
  assert.match(String(sent[0][1]), /-what-the-room-said$/)
})

test('the bar sends Ideation’s own state for the bottom line, never the shell’s “Ready to lock” (Ideation has no lock)', () => {
  const st = (d: Doc) => L.barItems(d, ui0()).filter(i => i.kind === 'status')
  eq(st({}), [{ kind: 'status', label: 'No brief linked', tone: null, locked: false }])
  assert.equal(st(doc(FIX.ideas))[0].label, 'Brief linked')
  assert.match(st(doc(FIX.themed))[0].label, /^Board · \d+ themes$/)
  assert.match(st(doc(FIX.built))[0].label, /^Campaigns · \d+$|^Greenlight · \d+ greenlit$/)
  for (const rel of Object.values(FIX)) assert.equal(st(doc(rel)).length, 1, `${rel}: one state`)
})

test('the bar sends the files for Share ▾, the gate line and the state, and no buttons or actions', () => {
  for (const rel of Object.values(FIX)) {
    const items = L.barItems(doc(rel), ui0())
    assert.ok(items.every(i => ['run', 'mode', 'gate', 'status', 'export'].includes(i.kind)), rel)
    eq(items.filter(i => i.kind === 'export').map(i => i.id), ['board', 'board-client', 'json', 'export-window', 'recap'])
    assert.equal(items.filter(i => i.kind === 'export' && i.primary).length, 1)
    assert.equal(items.filter(i => i.kind === 'export' && i.client)[0].id, 'board-client')
  }
  const none = L.barItems(doc(FIX.built), ui0())
  assert.ok(none.filter(i => i.kind === 'export' && i.id !== 'recap').every(i => i.disabled), 'no route greenlit: each file says why it waits')
  assert.equal(none.filter(i => i.id === 'recap')[0].disabled, false, 'the recap never waits for a greenlit route')
  const done = L.barItems(doc(FIX.done), ui0())
  assert.ok(done.filter(i => i.kind === 'export').every(i => !i.disabled))
  const d = doc(FIX.done); d.greenlit = []
  const gate = L.barItems(d, ui0()).filter(i => i.kind === 'gate')
  assert.equal(gate.length, 1)
  assert.match(gate[0].label, /No route greenlit yet/)
})

test('the page carries the packer’s markers and Territories’ modules under Ideation’s names', () => {
  for (const m of ['<!-- @napkin:clan-fields -->', '<!-- @napkin:source-card -->', '<!-- @napkin:agent-sphere -->']) assert.equal(html.split(m).length, 2, m)
  assert.doesNotMatch(html, /\bTerritories(Logic|World|Pictures|Exports|Lookups)\b/)
  assert.match(html, /var TASK = 'fetch_ideation_file'/)
  assert.doesNotMatch(html, /run_territories/)
})

// UAT 2026-12-21 (feature uat-dec-mc-ideation). R16: a theme could not be selected (the board's scene carries data-size, and the click router's
// bare [data-size] caught every press on a theme's header), an emptied theme still counted as a campaign, and a theme could not be removed.
// R17: right after Build the Booth said the themes had changed, because an empty theme (which Build skips) counted as one with no campaign.
const S = L as unknown as { staleOf(d: Doc): boolean; themesWithCards(d: Doc): Doc[] }
const text = (h: string) => h.replace(/<svg[\s\S]*?<\/svg>/g, ' ').replace(/<[^>]*>/g, ' ').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ')
/** The built board with every card of one theme dragged into another: that theme is empty. */
function emptied(theme = 'th_8b77086c', into = 'th_6b45a09f', dropRoute = true): Doc {
  const d = doc(FIX.built)
  for (const i of Object.values(d.board.ideas) as Doc[]) if (i.theme === theme) { i.theme = into; i.placed = true }
  if (dropRoute) d.territories = d.territories.filter((t: Doc) => t.origin.theme !== theme)   // Build skips an empty theme
  d.board_look = { arrange: 'themes' }
  return d
}

test('an empty theme makes no campaign: it is not counted, and it does not make the campaigns stale right after Build (R16, R17)', () => {
  const built = emptied()
  eq(S.themesWithCards(built).map(t => t.id), ['th_6b45a09f', 'th_9def2717', 'th_3d9a1cd5'])
  assert.equal(S.staleOf(built), false, 'built from every theme with cards: nothing changed')
  const board = text(L.view(built, ui0({ view: 'board' })))
  assert.match(board, /3 themes\. Each one becomes one campaign\. 1 theme is empty, so it makes none: select it to remove it\./)
  assert.doesNotMatch(board, /4 themes\. Each one/); assert.doesNotMatch(board, /The themes changed after these campaigns were built/)
  assert.doesNotMatch(text(L.view(built, ui0({ view: 'campaigns' }))), /The themes changed after these campaigns were built/)
  // still stale when it should be: a campaign built from a theme that is now empty, or a theme with cards and no campaign
  assert.equal(S.staleOf(emptied('th_8b77086c', 'th_6b45a09f', false)), true)
  const d = doc(FIX.built); d.territories = d.territories.slice(1)
  assert.equal(S.staleOf(d), true)
  assert.equal(S.staleOf(doc(FIX.built)), false)
  // every theme empty: Build says so instead of asking the engine
  const none = doc(FIX.themed)
  for (const i of Object.values(none.board.ideas) as Doc[]) i.theme = null
  assert.match(L.act(none, ui0(), { a: 'build_campaigns' }, ENV)!.toast!, /Every theme is empty/)
})

test('a selected theme can be renamed and removed: remove_theme takes it off and puts its cards back with the new cards (R16)', () => {
  const d = doc(FIX.themed), th = 'th_9def2717'
  const p = L.view(d, ui0({ sel: th }))
  assert.equal(pane(p), 'theme'); assert.match(p, /id="ibTheme"/); assert.match(p, /data-act="remove_theme"[^>]*>Remove this theme/)
  const mates = (Object.entries(d.board.ideas) as [string, Doc][]).filter(([, i]) => i.theme === th)
  const r = L.act(d, ui0({ sel: th }), { a: 'remove_theme', id: th }, ENV)!
  const { calls } = callsOf(r, d)
  const [patch, opts] = calls[0] as [Doc, Doc]
  assert.equal(opts.action, 'remove_theme'); assert.equal(patch.board.themes[th], null)
  for (const [id, i] of mates) { assert.equal(patch.board.ideas[id].theme, null); if (i.placed) assert.equal(patch.board.ideas[id].placed, null) }
  assert.ok((opts.targets as string[]).includes(`${DOC}#board.themes.${th}`))
  assert.equal(r!.ui!.sel, null); assert.match((r as Doc).said.text, /Undo brings it back/)
  assert.equal(L.act(d, ui0(), { a: 'remove_theme', id: 'th_000000' }, ENV), null)
})

test('the page’s click router reads a board size or a picture only from its own button, never from the scene or a card that carries the attribute (R16)', () => {
  // The scene and a card carry data-size and data-pic for their CSS; a bare [data-size] / [data-pic] caught every press on a theme's or an
  // insight's header, so selecting a theme did nothing. Checked in a browser on the themed fixture; this keeps the router from going back.
  assert.match(html, /class="scene" id="ibScene" data-size="/)
  assert.match(html, /t\.closest\('button\[data-size\]'\)/); assert.match(html, /t\.closest\('button\[data-pic\]'\)/)
  assert.doesNotMatch(html, /t\.closest\('\[data-size\]'\)/); assert.doesNotMatch(html, /t\.closest\('\[data-pic\]'\)/)
})
