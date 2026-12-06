// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Review D (UX and accessibility), page side. Owner rules: no price on any button or anywhere people read; plain agency words, no engine
// jargon, no ids. These read the Deck page's own source and its pure logic.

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
type Fx = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = vm.createContext({})
vm.runInContext(engine + logicSrc, ctx)
const L = vm.runInContext('DeckLogic', ctx) as Fx
const P = vm.runInContext('DeckProd', ctx) as Fx

/** The page's string literals, comments taken out (a comment is for us; a string may be read by a person). */
function strings(src: string): string[] {
  const code = src.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/[^\n]*/g, '$1')
  return [...code.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g)].map(m => m[1] ?? m[2] ?? '')
}

test('blocker 1: no price in any string the page can show (a $ amount, a money format, cents)', () => {
  const said = strings(html)
  const money = said.filter(t => /[$£€]\s?\d+(?:[.,]\d+)/.test(t) || /^\s*[$£€]\s*$/.test(t) || /\b(?:cents?|USD)\b/.test(t) || /already paid/i.test(t))
  assert.deepEqual(money, [], 'no amount in what people read')
  assert.equal(/'\$'\s*\+|toFixed\(2\)/.test(html.replace(/\/\*[\s\S]*?\*\//g, '')), false, 'no money formatting left')
})

test('the picture limit: Allow more pictures (one time), its line, and the engine’s line without its amounts', () => {
  const offer = L.pictureLimit({ report: { pictures: { raise_offer: { from_usd: 2, to_usd: 3 } } }, run: {} })
  assert.deepEqual([offer.state, offer.line, offer.button], ['offer', 'Pictures stopped at this deck’s limit.', 'Allow more pictures (one time)'])
  assert.equal(L.pictureLimit({ report: { pictures: {} }, run: { picture_cap_raise: { by: 'human:ann', at: 't', usd: 1, from_usd: 2, to_usd: 3 } } }).line,
    'More pictures allowed, once. The deck builds again to make the pictures still missing.')
  assert.equal(L.pictureLimit({ report: { pictures: { cap_raise_line: 'Picture limit raised once, from $2.00 to $3.00, by ann' } }, run: {} }).line, 'Picture limit raised once, by ann.')
  assert.match(html, /toast\('More pictures allowed, once\./)
})

test('picture notes in agency words: no hash, allow-list, .clan, opt-in, model or vendor names', () => {
  const p = P.prodView({ production: { card: 'x', picks: [{ slot: 's02.picture', key: 'kv_000001', by: 'claude', from: 'https', eligible: [{ key: 'kv_000001' }] }], fetch: { on: false, allow_list_empty: true }, look: { on: false } } })
  const said = [p.fetchLine, p.lookLine, p.slots[0].by, p.slots[0].chosen.reach[1]].join(' ')
  assert.equal(/hash|allow-list|\.clan|opt-in|Ollama|Haiku|Claude|Anthropic|Runway|Gemini|Magnific|rules/i.test(said), false, said)
  const src = P.sourceView({ inputs: { documents: ['prod.clan'], production: { name: 'prod.clan', sha256: 'a'.repeat(64), fetch: true, look: false } } })
  assert.equal(/hash|allow-list|opt-in|Ollama|Haiku|Claude|Anthropic/i.test(src.fetchNote + src.lookNote), false)
  for (const v of ['Gemini 3 Pro on Runway', 'Magnific', 'Working on it on Runway', 'Tie broken by Claude', 'Picked by the rules']) assert.equal(html.includes(v), false, v)
})

test('the Documents list says what the build read, in plain words (run.documents note and why)', () => {
  const data = (docs: Fx[]) => ({ run: { documents: docs } })
  assert.equal(L.docLine(data([]), 'plan.pdf'), null, 'before a build: nothing said')
  assert.deepEqual(JSON.parse(JSON.stringify(L.docLine(data([{ name: 'plan.pdf', read: true, note: 'Only the first 40 of 300 pages of plan.pdf were read.' }]), 'plan.pdf'))),
    { read: true, line: 'Only the first 40 of 300 pages of plan.pdf were read.' })
  assert.equal(L.docLine(data([{ name: 'plan.pdf', read: true }]), 'plan.pdf').line, 'Read.')
  assert.equal(L.docLine(data([{ name: 'scan.pdf', read: false, why: 'scan.pdf could not be read and was left out.' }]), 'scan.pdf').line, 'scan.pdf could not be read and was left out.')
  assert.equal(L.docLine(data([{ name: 'old.doc', read: false, why: 'it is an old Word file' }]), 'old.doc').line, 'Could not read old.doc: it is an old Word file.')
  assert.equal(L.docLine(data([{ name: 'x.pdf', read: false, why: 'ValueError: inputs.prompt.text is empty' }]), 'x.pdf').line, 'x.pdf could not be read and was left out.', 'never a program error')
})

test('a stopped run is not a failure: Stopped, what was finished is kept, Build again; a spend-limit stop has no Try again', () => {
  const stopped = L.runView({ state: 'failed', stages: [{ id: 'final', status: 'failed' }], error: { kind: 'stopped', stage: 'final', message: 'x', retryable: true } }, null)
  assert.deepEqual([stopped.kind, stopped.title, stopped.lede, stopped.stopped, stopped.retryable, stopped.costCap], ['failed', 'Stopped', 'Stopped. What was finished is kept.', true, true, false])
  const cap = L.runView({ state: 'failed', stages: [{ id: 'final', status: 'failed' }], error: { kind: 'cost_cap', stage: 'final', message: 'This deck has reached its spending limit.', retryable: false } }, null)
  assert.deepEqual([cap.costCap, cap.retryable, cap.stopped], [true, false, false])
})

test('major 2: what the checks found, in plain words by kind; an unknown kind loses its ids and code words', () => {
  const said = (check: string, msg: string) => L.plainCheck(check, msg)
  assert.equal(said('placeholder', 'human-only content is not a labelled placeholder'), 'A part only a person can fill is waiting for you.')
  assert.equal(said('empty_slot', 'empty bullets block (dropped at render)'), 'A part of this slide is empty.')
  assert.equal(said('requirement_map', 'req_03 (Show the timeline): no line of the work carries it'), 'Something the brief asks for is not answered on any slide yet.')
  assert.equal(said('unverified_fig', 'f_ab12cd (market_size) is low-confidence research and is used unchecked'), 'A figure here comes from research nobody has checked yet: check it, or take it out.')
  const odd = said('some_new_check', 'f_ab12cd (market_size) on s07 points at brief:audience')
  assert.equal(/f_ab12cd|market_size|s07|brief:/.test(odd), false, odd)
  // Checks on a slide read the same words
  const rows = L.checksFor('s02', { blocks: [] }, { findings: { s02: [{ check: 'placeholder', message: 'human-only content is not a labelled placeholder' }] } })
  assert.equal(rows[0].text, 'A part only a person can fill is waiting for you.')
  // a needs-you line keeps its slide's title, never a bare slide id
  const nd = { deck: { order: ['s07'], slides: { s07: { type: 'insight', title: 'Why now', blocks: [] } }, meta: { needs_you: [
    { kind: 'check', text: 'Why now: req_03 (Show the timeline): no line of the work carries it', slide: 's07', check: 'requirement_map' },
    { kind: 'check', text: 's07: empty bullets block (dropped at render)', check: 'empty_slot' }] } } }
  const texts = L.needsGroups(nd).groups.flatMap((g: Fx) => g.items.map((x: Fx) => x.text))
  assert.deepEqual(JSON.parse(JSON.stringify(texts)), ['Why now: something the brief asks for is not answered on any slide yet.', 'A part of this slide is empty.'])
})

test('major 3: no error the page shows names a type, a status, the API, the host or a setting', () => {
  for (const v of ['No host bridge', 'Building runs through the host', 'not a candidate for this slot', "' [' + e.type", 'Not a \' + MW_API', 'Empty reply from the host', 'The host could not complete the call'])
    assert.equal(html.includes(v), false, v)
  assert.match(html, /function hostErr\(res\) \{/)
  assert.match(html, /What stopped it: ' \+ esc\(plainError\(/)
  assert.match(html, /return 'Export failed: ' \+ plainError\(m, false\);/)
  assert.equal(L.exportFailed('Traceback (most recent call last): KeyError: x').includes('Traceback'), false)
})
