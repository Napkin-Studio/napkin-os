// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Package 68 (owner, 2026-12-06: "are you using clan fields??? it for sure needs a source"): the Deck's Built from shows each source of
// a line as Brief shows its sources, from the document's own clan lineage. Each ref is a card in its tool's identity (the brief's manila
// tab, Research's ink band, a document the person attached, their prompt); Attach a source lists the document's real sources under the
// refs the deck engine reads (brief:<field>, f_, fi_, doc:<key>#l<n>, prompt:<n>); every figure on a line says what backs it. The page
// takes the OS's fields and the source cards at their markers, as Brief Maker does (make_deck_maker.rs splices them).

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
const DS = vm.runInNewContext(`${engine}${logicSrc}; DeckSources`) as Fx
const DB = vm.runInNewContext(`${engine}${logicSrc}; DeckBooth`) as Fx
const plain = (v: unknown) => JSON.parse(JSON.stringify(v))

// ── an invented deck: a carried brief and research (one finding checked, one not, one rejected, a fact), a document the person
// attached, a prompt; a slide whose lines cite each kind ──
const doc = (over: Fx = {}): Fx => ({
  inputs: { prompt: { client: 'Copperell Home', project: 'Refill launch', text: 'A launch deck for the refill jar. Refills cost 40% less than a new jar.' },
    documents: [{ name: 'Wave 3 Tracker.pdf', text: 'Wave 3 tracker\n\nRefill buyers: 3 in 5 keep the jar.\nRepeat purchase up 18% since spring.' }] },
  upstream: {
    doc_brief: { title: 'Refill launch brief', single_minded_proposition: 'The jar you keep.', audience: 'Households who keep things.', desired_response: { do: 'Buy a refill', feel: 'Thrifty' }, smp: 'old key, ignored when the new one is filled' },
    doc_research: { campaign: { name: 'Refill research' }, projection: {
      pins: { f_AB12: { key: 'consumer.refill.share', value: 62, unit: '%', confidence: 'medium', market: 'IE' } },
      findings: { fi_OK1: { status: 'verified', statement: 'Refills are bought by people who already own the jar.' },
        fi_NO2: { status: 'proposed', statement: 'Glass reads as premium to under-35s.' },
        fi_BAD: { status: 'rejected', statement: 'A rejected finding is never a source.' } } } },
  },
  evidence: { 'req:r1': { kind: 'requirement', text: 'Make refills the habit' } },
  deck: { meta: {}, order: ['s02'], slides: { s02: { type: 'insight', title: 'People keep jars', claims: [], blocks: [
    { kind: 'text', text: 'The jar you keep.', refs: ['brief:single_minded_proposition'] },
    { kind: 'text', text: 'Glass feels premium.', refs: ['fi_NO2'] },
    { kind: 'text', text: '62% already refill.', refs: ['f_AB12'] },
    { kind: 'text', text: 'Repeat purchase up 18%.', refs: ['doc:wave_3_tracker_pdf#l4'] },
    { kind: 'text', text: 'Refills cost 40% less.', refs: ['prompt:2'] },
    { kind: 'text', text: 'Made to stay, 7 days a week.' },
    { kind: 'text', text: 'Makes refills the habit.', refs: ['req:r1', 'f_GONE'] },
  ] } } },
  ...over,
})

test('the document’s real sources, under the refs the deck engine reads, in the order Attach a source lists them', () => {
  const cat = DS.catalog(doc()) as Fx[]
  const refs = cat.map(c => c.ref)
  // the brief's fields as the engine names them (an older key yields to the filled new one), a record's parts too
  assert.deepEqual(plain(refs.filter(r => r.startsWith('brief:'))), ['brief:audience', 'brief:smp', 'brief:desired_response', 'brief:desired_response.do', 'brief:desired_response.feel'])
  assert.equal(cat.find(c => c.ref === 'brief:smp')!.text, 'The jar you keep.')
  // Research: the fact with its figure, the findings with their checked state; a rejected finding is never offered
  const fact = cat.find(c => c.ref === 'f_AB12')!
  assert.deepEqual(plain([fact.kind, fact.tool, fact.title, fact.text, fact.numbers, fact.state]), ['fact', 'research', 'Refill share', '62% (IE)', ['62'], { label: 'Medium confidence', tone: 'plain' }])
  assert.deepEqual(plain(cat.find(c => c.ref === 'fi_OK1')!.state), { label: 'Checked by a person', tone: 'ok' })
  assert.deepEqual(plain(cat.find(c => c.ref === 'fi_NO2')!.state), { label: 'Needs a check', tone: 'warn' }, 'an unchecked finding keeps asking for a check (Contract 5 §1)')
  assert.equal(refs.includes('fi_BAD'), false)
  // the document: keyed as engine/deck/server.py doc_args keys it ('Wave 3 Tracker.pdf' is read as words, so wave_3_tracker_pdf), with its lines
  assert.deepEqual(plain(refs.filter(r => r.startsWith('doc:'))), ['doc:wave_3_tracker_pdf', 'doc:wave_3_tracker_pdf#l1', 'doc:wave_3_tracker_pdf#l3', 'doc:wave_3_tracker_pdf#l4'])
  assert.deepEqual(plain(cat.find(c => c.ref === 'doc:wave_3_tracker_pdf')!.numbers), ['3', '5', '18'], 'the whole file licenses every figure it states (refs.Resolver.numbers)')
  // the prompt, numbered as refs.prompt_sentences numbers it
  assert.deepEqual(plain(cat.filter(c => c.kind === 'prompt').map(c => [c.ref, c.text])), [['prompt:1', 'A launch deck for the refill jar.'], ['prompt:2', 'Refills cost 40% less than a new jar.']])
  assert.deepEqual(plain(DS.sentences('One. Two!\nThree? 5.2 stays whole')), ['One.', 'Two!', 'Three?', '5.2 stays whole'])
  // the engine's document keys: a name's folder and odd characters out, words-only kinds read as text, twins numbered
  const two = DS.docsOf({ inputs: { documents: [{ name: 'brief.txt', text: 'a' }, { name: 'Brief.TXT', text: 'b' }, { name: 'notes', text: 'c' }, { name: 'folder/Q&A (final).docx', text: 'd' }, { name: 'skipped.pdf' }] },
    run: { documents: [{ name: 'skipped.pdf', read: false, why: 'password' }] } })
  assert.deepEqual(plain(two.map((d: Fx) => d.key)), ['brief', 'brief_2', 'notes', 'q_a_final_docx'], 'a file the deck could not read is no source')
  for (const junk of [null, 4, { upstream: 'x', projection: [1], inputs: { documents: 'x' } }]) assert.doesNotThrow(() => DS.catalog(junk))
})

test('source cards render for each ref kind, each in its tool’s identity, and a card opens where it came from', () => {
  const d = doc()
  const cards = DS.cardsFor(d, ['brief:single_minded_proposition', 'fi_NO2', 'f_AB12', 'doc:wave_3_tracker_pdf#l4', 'prompt:2', 'req:r1', 'f_GONE']) as Fx[]
  assert.deepEqual(plain(cards.map(c => [c.ref, c.kind, c.tool, c.title])), [
    ['brief:single_minded_proposition', 'brief', 'brief', 'Single minded proposition'],
    ['fi_NO2', 'finding', 'research', 'A finding'],
    ['f_AB12', 'fact', 'research', 'Refill share'],
    ['doc:wave_3_tracker_pdf#l4', 'doc', 'doc', 'Wave 3 Tracker.pdf, line 4'],
    ['prompt:2', 'prompt', 'prompt', '“Refills cost 40% less than a…”'],
    ['req:r1', 'req', 'brief', 'A requirement'],
    ['f_GONE', 'fact', 'research', 'Not in this deck any more'],
  ])
  assert.equal(cards[6].missing, true, 'a ref nothing here holds is said plainly, never skipped')
  const h = cards.map(c => DS.cardHtml(c)) as string[]
  // the brief: the manila tab with the brief's mark (shared/source-card.html's nsrc-brief)
  assert.ok(h[0].startsWith('<div class="nsrc nsrc-brief dsrc" data-src-card="brief:single_minded_proposition" data-src-tool="brief"><span class="nsrc-tab" aria-hidden="true"><svg'), h[0])
  assert.ok(h[0].includes('Brief</span><button type="button" class="nsrc-main" data-src-open="brief:single_minded_proposition" title="Where this came from"><span class="nsrc-t">Single minded proposition</span><span class="dsrc-x">The jar you keep.</span></button></div>'))
  // Research: the ink band; an unchecked finding says so and offers the check
  assert.ok(h[1].includes('<div class="nsrc nsrc-research dsrc" data-src-card="fi_NO2" data-src-tool="research"><button type="button" class="nsrc-main" data-src-open="fi_NO2" title="Where this came from"><span class="nsrc-band"><svg'))
  assert.ok(h[1].includes('<span class="nsrc-foot"><span class="nsrc-chip changed">Needs a check</span><button type="button" class="nsrc-open" data-src-open="fi_NO2">Check it</button></span>'))
  assert.equal(DS.cardHtml(DS.cardOf(d, 'fi_OK1')).includes('Check it'), false, 'a checked finding asks nothing')
  assert.ok(DS.cardHtml(DS.cardOf(d, 'fi_OK1')).includes('<span class="nsrc-chip ok">Checked by a person</span>'))
  // a document the person attached, and their prompt: the same frame, their own kicker
  assert.ok(h[3].includes('<div class="nsrc nsrc-doc dsrc" data-src-card="doc:wave_3_tracker_pdf#l4" data-src-tool="doc">') && h[3].includes('Document</span><span class="nsrc-t">Wave 3 Tracker.pdf, line 4</span><span class="dsrc-x">Repeat purchase up 18% since spring.</span>'))
  assert.ok(h[4].includes('<div class="nsrc nsrc-prompt dsrc" data-src-card="prompt:2" data-src-tool="prompt">') && h[4].includes('Your prompt</span><span class="nsrc-t">“Refills cost 40% less than a…”</span><span class="dsrc-x">Refills cost 40% less than a new jar.</span>'))
  assert.ok(h[5].includes('<span class="dsrc-x">Make refills the habit</span>'), 'what the build spelled out (a requirement) from its evidence')
  // shown inside the provenance frame: not a way in again
  assert.equal(DS.cardHtml(cards[0], { inert: true }).includes('data-src-open'), false)
  // no ids in the words a person reads
  for (const c of h) assert.equal(/\b(?:fi?_[A-Z0-9]+|brief:|doc:|prompt:|req:)/.test(c.replace(/<[^>]*>/g, ' ')), false, c)
  // a hostile name is escaped
  const bad = DS.cardHtml({ ref: 'doc:x', kind: 'doc', tool: 'doc', title: '<img src=x onerror=alert(1)>', text: '"q"' })
  assert.equal(bad.includes('<img'), false)
})

test('every figure on a line says what backs it: its own source, one on the slide, a source the deck holds, the person’s word, or nothing', () => {
  const d = doc()
  const rows = (pid: string, text: string, data = d) => plain((DS.figures(data, pid, text) as Fx[]).map(r => [r.figure, r.state, r.cards.map((c: Fx) => c.ref)]))
  assert.deepEqual(rows('s02.b2', '62% already refill.'), [['62', 'cited', ['f_AB12']]])
  assert.deepEqual(rows('s02.b3', 'Repeat purchase up 18%.'), [['18', 'cited', ['doc:wave_3_tracker_pdf#l4']]])
  assert.deepEqual(rows('s02.b4', 'Refills cost 40% less.'), [['40', 'cited', ['prompt:2']]])
  // a figure the line does not cite but another line of the slide does
  assert.deepEqual(rows('s02.b5', 'Made to stay, 62 days.'), [['62', 'slide', ['f_AB12']]])
  // not cited anywhere on the slide, but stated by a source the deck holds: the line of the document, not the whole file
  assert.deepEqual(rows('s02.b0', 'The jar you keep, 5 in 10.'), [['5', 'stated', ['doc:wave_3_tracker_pdf#l3']], ['10', 'none', []]])
  // nothing states it: none; vouched: the person's word
  assert.deepEqual(rows('s02.b5', 'Made to stay, 7 days a week.'), [['7', 'none', []]])
  assert.deepEqual(rows('s02.b5', 'Made to stay, 7 days a week.', { ...d, intake: { verified: { 's02.b5': { by: 'human', at: 't' } } } }), [['7', 'vouched', []]])
  // the part's model: a typed figure nothing states is held in Needs you; the built line's own figure is not
  const typed = { ...d, review: { edits: [{ id: 'ed_1', part: 's02.b5', op: 'words', before: 'Made to stay, 7 days a week.', after: 'Made to stay, 9 days a week.', base_sha: 'x', note: '', by: 'human:ann', at: 't' }] } }
  const m = DB.model(typed, DB.parseRef('part:s02.b5'))
  assert.deepEqual(plain(m.unsourced), ['9'])
  assert.deepEqual(plain(DB.model(d, DB.parseRef('part:s02.b5')).unsourced), [], 'a figure the deck built is the deck’s own check, not the person’s')
  // Attach a source: the document's sources not on the line, grouped by tool, those that state the figure the line needs first
  const typed2 = { ...d, review: { edits: [{ ...typed.review.edits[0], after: 'Made to stay: 18 months.' }] } }
  const groups = DS.attachList(typed2, 's02.b5', ['18']) as Fx[]
  assert.deepEqual(plain(groups.map(g => g.head)), ['The brief', 'Research', 'Documents you attached', 'Your prompt'])
  const docs = groups.find(g => g.tool === 'doc')!.items as Fx[]
  assert.deepEqual(plain(docs.slice(0, 2).map(c => [c.ref, c.states])), [['doc:wave_3_tracker_pdf', ['18']], ['doc:wave_3_tracker_pdf#l4', ['18']]], 'what states 18 first')
  assert.equal(groups.find(g => g.tool === 'research')!.items.some((c: Fx) => c.ref === 'fi_BAD'), false)
  assert.equal(DS.attachList(d, 's02.b0', []).flatMap((g: Fx) => g.items).some((c: Fx) => c.ref === 'brief:single_minded_proposition'), false, 'a source already on the line is not offered again')
})

test('the page takes the OS’s fields and the source cards at their markers, in its head, as Brief Maker does', () => {
  const head = html.slice(0, html.indexOf('</head>'))
  for (const m of ['<!-- @napkin:clan-fields -->', '<!-- @napkin:source-card -->']) {
    assert.equal(html.split(m).length, 2, `one ${m}`)
    assert.ok(head.includes(m), `${m} in the head`)
  }
  const rs = readFileSync(new URL('../crates/clan-sdk/examples/make_deck_maker.rs', root), 'utf8')
  assert.match(rs, /app_ui::inline_source_card\(\s*&dir\.join\(".."\),\s*&app_ui::inline_fields\(/, 'the packer splices both')
})

// Owner, 2026-12-06: "if a cite doesn't have the fact or if it's deduced it should show up". A brief field with no words in it that a
// line cites is shown, but marked in Brief's own words for a point nobody said, so it cannot pass as what backs the line.
test('a cited brief field with no words in it is shown as assumed, not as a source', () => {
  const d = doc()
  d.upstream.doc_brief.audience = ''
  d.evidence['brief:audience'] = { kind: 'brief field', text: 'This brief field is empty: nothing given states it.' }
  const empty = plain(DS.cardOf(d, 'brief:audience'))
  assert.equal(empty.state.tone, 'warn')
  assert.match(empty.state.label, /^Assumed: nothing given states it/)
  assert.match(DS.cardHtml(DS.cardOf(d, 'brief:audience')), /nsrc-chip changed[^>]*>Assumed: nothing given states it/)
  const filled = plain(DS.cardOf(d, 'brief:single_minded_proposition'))
  assert.equal(filled.state, null, 'a field with words is a plain source')
})

test('UAT G5 (95): the engine’s brief refs (brief:smp, an objective’s kind) resolve to the carried brief, never “Not in this deck any more”', () => {
  const d = doc()
  d.upstream.doc_brief.objectives = { attitudinal: 'Seen as current', behavioural: 'Pick up a can' }
  d.upstream.doc_brief.tone_and_world = 'Local and warm'
  const cards = plain(DS.cardsFor(d, ['brief:smp', 'brief:tone_world_assets', 'brief:objectives.behavioural', 'brief:audience.primary', 'brief:single_minded_proposition'])) as Fx[]
  assert.deepEqual(cards.map(c => [c.ref, c.title, c.text, !!c.missing]), [
    ['brief:smp', 'Single minded proposition', 'The jar you keep.', false],
    ['brief:tone_world_assets', 'Tone and world', 'Local and warm', false],
    ['brief:objectives.behavioural', 'Objectives · behavioural', 'Pick up a can', false],
    ['brief:audience.primary', 'Audience', 'Households who keep things.', false],   // a part of a field written as one text: the field
    ['brief:single_minded_proposition', 'Single minded proposition', 'The jar you keep.', false],   // the older name, attached before
  ])
  assert.equal(plain(DS.cardOf(d, 'brief:nothing_here')).missing, true, 'a field the brief does not hold is still said plainly')
})

test('UAT G5 (95): a slide’s Built from reads its list items’ refs (the objective slide cites per bullet)', () => {
  const L = vm.runInNewContext(`${engine}${logicSrc}; DeckLogic`) as Fx
  const sl = { type: 'objective', blocks: [{ kind: 'bullets', items: [{ text: 'Seen as current', refs: ['brief:objectives.attitudinal', 'req:r1'] }, { text: 'Pick up a can', refs: ['brief:objectives.behavioural'] }, 'plain'] }], claims: [] }
  assert.deepEqual(plain(L.refsOf(sl)), ['brief:objectives.attitudinal', 'req:r1', 'brief:objectives.behavioural'])
})

test('UAT G5 (81): a research statement keyed by its own words is titled with its words, not its key', () => {
  const d = doc()
  d.upstream.doc_research.projection.pins.f_TXT1 = { key: 'competitor.dominant_code_zero_sugar_positioned_as_no_comp_f35b29', value: 'Dominant code: zero sugar positioned as no compromise.', unit: 'text', confidence: 'medium' }
  const c = plain(DS.cardOf(d, 'f_TXT1'))
  assert.equal(c.title, 'Dominant code: zero sugar positioned as no compromise.')
  assert.doesNotMatch(c.title, /f35b29|_/)
  assert.equal(DS.cardOf(d, 'f_AB12').title, 'Refill share', 'a figure keeps the name of what it measures')
})

test('G3 63: a source attached that does not state the typed figure does not back it; History says a source was attached', () => {
  const d = doc()
  const typed = { id: 'ed_1', part: 's02.b5', op: 'words', before: 'Made to stay, 7 days a week.', after: 'Made to stay, and 9 in 10 say so.', base_sha: 'x', note: '', by: 'human:ann', at: 't1' }
  const attach = { id: 'ed_2', part: 's02.b5', op: 'words', before: typed.after, after: typed.after, refs: ['brief:single_minded_proposition'], base_sha: 'y', note: '', by: 'human:ann', at: 't2' }
  const data = { ...d, review: { edits: [typed, attach] } }
  const m = DB.model(data, DB.parseRef('part:s02.b5'))
  assert.deepEqual(plain(m.numbers.map((r: Fx) => [r.figure, r.state])), [['9', 'none'], ['10', 'none']], 'the check is never loosened')
  assert.deepEqual(plain(m.unsourced), ['9', '10'], 'still in Needs you')
  assert.match(m.history[0].did, /^Attached a source/)
  assert.equal(m.history[0].source, true, 'no before and after: the words did not change')
  assert.equal(m.history[1].did, 'Changed the words')
})
