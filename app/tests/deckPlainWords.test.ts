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

test('blocker 1: no price in any string the page can show (a $ amount, a money format, cents), but for the Deck page\'s estimate and cost so far', () => {
  // deck-simple-page (Sai, 2026-12-08, the approved mock): Start shows an estimate and each part's Write fresh price, Build the run's cost so far.
  // Those three, and only those, format money: everything else stays as blocker 1 left it.
  const said = strings(html)
  const money = said.filter(t => /[$£€]\s?\d+(?:[.,]\d+)/.test(t) || /^\s*[$£€]\s*$/.test(t) || /\b(?:cents?|USD)\b/.test(t) || /already paid/i.test(t))
  assert.deepEqual(money, ['$'], 'no amount in what people read but the cost so far (costSoFar)')
  const fmt = [...html.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/^.*(?:'\$'\s*\+|toFixed\(2\)).*$/gm)].map(m => m[0])
  assert.equal(fmt.length, 3)
  assert.ok(fmt[0].includes("line: 'About $' + usd.toFixed(2)") && fmt[1].includes("'$' + c.toFixed(2) + ' so far'") && fmt[2].includes('>Write fresh <small>~$'), fmt.join('\n'))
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

// Second plain-words pass: every check kind the engine can name reads as an agency sentence, numbers kept where they help.
const specPy = readFileSync(new URL('../engine/deck/spec.py', root), 'utf8')
/** A tuple of spec.py by its name, read from the source (the engine's own list, so a new kind fails here until the page says it). */
function specTuple(name: string): string[] {
  const m = new RegExp(`^${name} = \\(([\\s\\S]*?)\\)`, 'm').exec(specPy)
  assert.ok(m, name)
  return [...m[1].matchAll(/"([a-z0-9_]+)"/g)].map(x => x[1])
}
const GENERIC = 'A check found something to look at on this slide.'
function plainOk(id: string, out: string) {
  assert.ok(out && out.trim().length > 3, `${id}: empty`)
  assert.equal(/\b[a-z]+_[a-z0-9_]+\b/.test(out), false, `${id}: a snake_case word in "${out}"`)
  assert.equal(/\bchars\b/i.test(out), false, `${id}: 'chars' in "${out}"`)
  assert.equal(/\blayouts?\b/i.test(out), false, `${id}: 'layout' in "${out}"`)
  assert.equal(/[(]/.test(out), false, `${id}: an engine hint in parentheses in "${out}"`)
  assert.equal(/[“"'](?:[a-z]+_[a-z0-9_]+|(?:req|f|s|pin)_?\d\w*|brief:\w+)[”"']/.test(out), false, `${id}: a quoted id in "${out}"`)
  assert.equal(/\b(?:advisory|lean cap|budget \d|stage [a-z]|pitch.ready|fixture)\b/i.test(out), false, `${id}: an engine word in "${out}"`)
}

test('every check kind in spec.CHECKS (and the plan, render, critic and reserved names) has its own plain sentence', () => {
  const ids = [...new Set(['CHECKS', 'QA_RENDER_CHECKS', 'LAYOUT_CHECKS', 'RESERVED_CHECKS', 'CRITIC_CHECKS'].flatMap(specTuple))]
  assert.ok(specTuple('CHECKS').length > 40)
  for (const id of ids) {
    const out = L.plainCheck(id, '')
    plainOk(id, out)
    assert.notEqual(out, GENERIC, `${id} has no sentence of its own`)
  }
})

test('the engine’s real message formats read plainly (validate, layouts, qa_render, show_work, pitch_ready)', () => {
  // the four lines a live Deck showed in a slide's Checks fold
  assert.equal(L.plainCheck('slot_limit', "lead holds 474 chars, the layout's limit is 163"), 'This line is 474 characters; the slide fits about 163. Shorten it, or move part to the notes.')
  assert.equal(L.plainCheck('chain_links', 'chain insight_phrase "a new carton is a gamble" is not on the insight slide'),
    'A phrase the story depends on is not on the insight slide: “a new carton is a gamble”.')
  assert.equal(L.plainCheck('insight_shape', 'the second line of the insight has no tension (but, yet, while, even though, still, instead)'),
    'The insight’s second line has no tension: turn it with a word like but, yet or still.')
  assert.equal(L.plainCheck('role_words', '91 words on screen; an argument slide carries 35-70 (advisory: the plan moves the rest to the notes)'),
    'This slide has 91 words; a slide like this carries 35 to 70. The rest can go to the speaker notes.')
  const samples: [string, string][] = [
    ['slot_limit', "body holds 9 items, the layout's limit is 6"],
    ['slot_limit', "items holds 210 chars in an item, the layout's limit is 120"],
    ['slot_limit', "title holds 140 chars, the layout's limit at 4:3 is 90 (the words fit at 16:9: the layout ladder takes it, never a paid shorten)"],
    ['slot_limit', "the title takes 4 lines at 40 pt at 4:3, the layout's limit is 3"],
    ['slot_missing', 'big_number needs figure and the slide has nothing for it'],
    ['block_unbound', 'a table block has no slot in cards_split'],
    ['layout_unknown', 'kpi_row is not a layout that holds this slide; the rule’s choice is used'],
    ['text_on_image_fallback', 'the words are set beside the picture (image_left), not on it: no calm zone (best zone tl: 3.1:1 at the 10th percentile, s.d. 22)'],
    ['lean_words', '82 words on screen, lean budget 45 for insight (37 over)'],
    ['title_words', '16 title words, lean cap 12 for insight'],
    ['paragraph', 'text block has 58 words in one run, lean cap 30 for insight'],
    ['word_budget', '120 words on screen, budget 80 for insight'],
    ['role_words', '9 words on screen; a statement slide carries 12-30 (advisory: add a brief field that says more, never a repeated line)'],
    ['insight_shape', 'the insight truth is 5 sentences; the form is three (people..., but..., so...)'],
    ['insight_shape', "the third line of the insight does not say what it means for us (starts with 'so' or 'which means')"],
    ['insight_shape', "a number in the insight's three lines: numbers belong in the evidence, not the truth"],
    ['insight_shape', 'the insight truth cites no input: it reads as our own opinion'],
    ['insight_shape', 'the insight slide has no evidence line citing an input'],
    ['idea_single', '3 idea slides are presented and the brief asked for one route: recommend one idea'],
    ['idea_single', 'the idea is 40 words; one idea in 25 or fewer'],
    ['idea_single', 'the idea names 4 channels (TikTok, OOH, radio, print): an idea is one thought, not a channel list'],
    ['chain_links', 'chain idea_phrase "the jar" is under 3 words: quote a phrase long enough to be a real link'],
    ['chain_links', 'chain strategy_phrase: there is no proposition slide to hold "trust is earned"'],
    ['chain_links', 'chain proof_phrase "every jar counts" is on no measurement or execution slide: the proof does not cite the idea'],
    ['numbers_trace', '\'42\' in "42% of buyers switch every year" is in none of the inputs'],
    ['numbers_uncited', '\'42\' in "42% of buyers switch" is in the inputs but cited by no ref on this slide'],
    ['unknown_ref', 'f_ab12cd resolves to nothing in this run'],
    ['rejected_used', 'pin f_ab12cd was marked bad by a person'],
    ['proposed_used', 'f_ab12cd is proposed, not verified: shown as derived by the agent'],
    ['unverified_fig', 'f_ab12cd (market_size) is low-confidence research with no client document behind it: confirm with the client'],
    ['source_required', 'marked sourced but cites no input: "Sales doubled"'],
    ['bare_claim', 'claim with no source and no basis: "Everyone loves it"'],
    ['empty_slot', 'empty bullets block (dropped at render)'],
    ['placeholder', 'human-only slide carries no labelled placeholder'],
    ['internal_leak', 'TODO on screen: \'TODO\' in "TODO add the case"'],
    ['quote_source', 'quote with no source reads as a verbatim: "It changed my mornings"'],
    ['copy_number', '\'30\' in copy "30% off this week" is in none of the inputs'],
    ['imagery', "image prompt shows 'children' (p_kids, source brief)"],
    ['copy_spec', 'search headline is 41 characters: responsive search ads show up to 30 (Google Ads): "Fresh milk at your door"'],
    ['copy_spec', 'poster line has 14 words (rule of thumb: 7, read whole at distance): "Milk that"'],
    ['copy_spec', '90 spoken words for a 20-second spot (rule of thumb: 50)'],
    ['banned_phrase', "'game-changer' (p_ban, source brief)"],
    ['watch_word', "'cheap': reads as low quality (p_watch)"],
    ['style_pack_held', 'the Style Pack could not be read (bad_zip): the build went on and the pictures keep the style they were made in'],
    ['rule_broken', "req_04: the deck says 'free' (No price promises)"],
    ['requirement_map', 'req_03 (Show the timeline) is answered by no slide'],
    ['pitch_length', '22 presented slides; this deck never presents more than 18 (brief): move slides to the reserve'],
    ['pitch_length', '30 presented slides; an agency pitch presents at most 25 (move the rest behind the Appendix divider)'],
    ['pitch_length', '4 presented slides; a credentials deck presents at least 8: give the stages more to work from (a brief, documents or answers)'],
    ['pitch_cap', '14 presented slides; the deck aims at 10 (spec): move a slide to the reserve, or ask for more slides'],
    ['pitch_cap', '17 presented slides; a pitch aims at 10 and is usually at most 15 (advisory: asked-for routes and executions may rightly run longer; nothing is withheld for length)'],
    ['notes_unread', '3 points moved to the speaker notes: a deck sent to be read is not presented, so they go unread (choose a roomier layout or a denser level)'],
    ['objective_quant', 'the first three presented slides do not give the objective as a number and a from/to, versus or by-date (say what moves, from what, to what, by when)'],
    ['thin_evidence', '7 of 10 presented slides cite nothing and the deck is built from a prompt alone: a review draft; answer the questions or add a brief or research'],
    ['message_carried', 'req_02: its line "Milk is local" is on no presented slide'],
    ['action_title', 'title "Context" is a label: write the takeaway as a full sentence'],
    ['repeated_line', 'said on slide 3 too: "Milk is local"'],
    ['budget_spread', '6 paid channels on €40,000 gross (VAT, fees and production included): under €6,667 each before fees; rule of thumb: at most 3 under €50,000'],
    ['claim_fit', 'stale verdict (no slide titled "Old title"): run the fit judge again'],
    ['claim_fit', 'headline partly supported: the evidence covers one market only'],
    ['claim_fit', 'headline was partly supported and has been narrowed (was "Sales doubled"): run the fit judge again to confirm.'],
    ['weight_share', "'Creative approach' carries 40% of the weight but 10% of the presented words (a heavily weighted criterion)"],
    ['criteria_map', "scored criterion 'Value for money' (20%): no slide answers 'price'"],
    ['image_missing', 'picture names the picture a_1234 and the deck holds no such asset'],
    ['image_rights', 'picture holds a reference-only picture: it may never fill a slot'],
    ['image_flagged', 'picture was flagged by the guard (busy_background) and waits for a person'],
    ['image_unapproved', "picture is not approved by the deck's approver, so a client render does not draw it"],
    ['code_leak', 'an internal code on screen: \'R2-D2\' in "R2-D2 rollout"'],
    ['proposition_line', 'stage b wrote no single-minded proposition (proposition.line): run stage b again'],
    ['proposition_copied', "the proposition is the brief's key message read back: write the sharper thought"],
    ['q_no_hole', 'the largest empty rectangle is 38.5% of the slide (advisory above 30%)'],
    ['layout_repeat', 'three slides in a row use the cards family'],
    ['qa_internal', 'slide could not be checked: KeyError: shapes'],
    ['mock_text_overflow', 'the copy overflows the mock (pptx_frame)'],
  ]
  for (const [id, msg] of samples) plainOk(`${id} <- ${msg}`, L.plainCheck(id, msg))
  assert.equal(L.plainCheck('lean_words', '82 words on screen, lean budget 45 for insight (37 over)'), 'This slide has 82 words; it holds about 45. Cut some, or move them to the notes.')
  assert.equal(L.plainCheck('pitch_cap', samples.find(s => s[1].startsWith('17'))![1]), 'The deck shows 17 slides; a pitch like this usually shows at most 15.')
  assert.equal(L.plainCheck('weight_share', samples.find(s => s[0] === 'weight_share')![1]), 'A criterion worth 40% of the score gets only 10% of the deck’s words: “Creative approach”.')
  // an unknown kind whose message still holds engine words is said in general terms, never with them
  assert.equal(L.plainCheck('brand_new_check', "the hero slot holds 300 chars"), GENERIC)
})

test('needs you: a check item reads through the same mapper, the slide title kept; plain engine lines stay as written', () => {
  const nd = { deck: { order: ['s04', 's05'], slides: { s04: { type: 'insight', title: 'Why now', blocks: [] }, s05: { type: 'insight', title: 'The truth', blocks: [] } }, meta: { needs_you: [
    { kind: 'check', text: "Why now: lead holds 474 chars, the layout's limit is 163", slide: 's04', check: 'slot_limit' },
    { kind: 'check', text: 'The truth: the second line of the insight has no tension (but, yet, while, even though, still, instead)', slide: 's05', check: 'insight_shape' },
    { kind: 'check', text: 'the insight truth cites no input: it reads as our own opinion', check: 'insight_shape' },
    { kind: 'check', text: 'The words on slide 4 do not fit; shorten them or move one to the notes.', slide: 's04', check: 'words_fit' }] } } }
  const texts = JSON.parse(JSON.stringify(L.needsGroups(nd).groups.flatMap((g: Fx) => g.items.map((x: Fx) => x.text))))
  assert.ok(texts.includes('Why now: this line is 474 characters; the slide fits about 163. Shorten it, or move part to the notes.'), texts.join(' | '))
  assert.ok(texts.includes('The truth: the insight’s second line has no tension: turn it with a word like but, yet or still.'), texts.join(' | '))
  assert.ok(texts.includes('The insight has no source behind it, so it reads as our own opinion.'), texts.join(' | '))
  assert.ok(texts.includes('The words on slide 4 do not fit; shorten them or move one to the notes.'), texts.join(' | '))
})
