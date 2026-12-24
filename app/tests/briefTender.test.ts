// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The Brief Maker's tender switch (features/brief-tender-switch): the switch on the ask rides with the first draft
// only when a person touched it; the tender part is drawn under the sheet from data.tender, each row the tender's own
// words; a group with nothing says "Not stated in the tender"; a person can turn the part off and back on; the
// Text-only PDF carries it after the brief; the two-page sheet does not. The tender here is made up.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'

let root = new URL('.', import.meta.url)
while (!root.pathname.endsWith('/app/')) root = new URL('..', root)
const html = readFileSync(new URL('templates/brief-maker/index.html', root), 'utf8')

function fn(name: string): string {
  const at = html.indexOf(`function ${name}(`)
  assert.ok(at >= 0, `${name} is in the page`)
  let depth = 0
  for (let i = html.indexOf('{', at); i < html.length; i++) {
    if (html[i] === '{') depth++
    else if (html[i] === '}' && --depth === 0) return html.slice(at, i + 1)
  }
  throw new Error('unbalanced')
}

type Patch = { patch: unknown; opts: Record<string, unknown> }

function page() {
  const patches: Patch[] = []
  const ctx: Record<string, unknown> = {
    patch: (p: unknown, opts: Record<string, unknown>) => { patches.push({ patch: p, opts }); return Promise.resolve() },
  }
  vm.createContext(ctx)
  vm.runInContext(
    `var TENDER_PICK=null; var TENDER_NONE='Not stated in the tender';\n` +
    ['esc', 'arr', 'withTender', 'tenderPickNote', 'tenderSource', 'tenderGroupsHtml', 'tenderCount', 'tenderHtml', 'setTender',
      'tenderExportHtml'].map(fn).join('\n'), ctx)
  return { patches, run: (src: string) => vm.runInContext(src, ctx) }
}

const MATS = { mat_1: { kind: 'prompt', name: 'prompt' }, mat_2: { kind: 'client_brief', name: 'stored-9f.pdf', label: 'Tap Wise RFT.pdf' } }
const row = (kind: string, label: string, words: string, material_id = 'mat_2') => ({ kind, label, words, cap: 'cap_0123456789abcdef', material_id })
const TENDER = {
  on: true, set_by: 'material', built_at: '2026-12-24T10:00:00Z', handler: 'draft_brief@1.0', partial: false,
  groups: [
    { id: 'marking', label: 'How we get marked', rows: [
      row('criterion', 'Award criterion', '8.1 Creative approach and campaign idea: 25% (250 marks)'),
      row('pass_mark', 'Pass mark', 'Pass mark: tenderers must score at least 60% of the marks available under EACH quality sub-criterion (8.1 to 8.4).'),
    ], missing: [] },
    { id: 'pass_fail', label: 'Pass or fail', rows: [], missing: [
      { kind: 'pass_fail', label: 'Pass or fail', ask: 'Are there pass or fail requirements to meet before marking, such as turnover, insurance, past work or documents to send? — Not stated in the tender: ask the buyer.' },
    ] },
    { id: 'dates', label: 'Key dates', rows: [row('submission_deadline', 'Submission deadline', 'Deadline for receipt of tenders: 12:00 noon on Friday 19 February 2027.', 'mat_1')], missing: [] },
    { id: 'contract', label: 'The contract', rows: [
      row('value', 'Value or ceiling', 'The maximum budget for the initial term is EUR 480,000 excluding VAT, inclusive of all agency fees, production and expenses.'),
    ], missing: [] },
    { id: 'submit', label: 'How to submit', rows: [], missing: [] },
  ],
}

test('the switch is on the ask, and under the sheet the tender part has its own section', () => {
  assert.match(html, /<input type="checkbox" id="tenderSw"[^>]*\/><span>This is a tender<\/span>/)
  assert.match(html, /<section class="tpart" id="tenderPart" hidden/)
  const article = html.slice(html.indexOf('<article class="sheet a4" id="sheet"'), html.indexOf('</article>', html.indexOf('<article class="sheet a4" id="sheet"')))
  assert.ok(!article.includes('tenderPart'), 'the tender part is not on the sheet')
})

test('the switch rides with the first draft only when a person touched it', () => {
  const p = page()
  assert.deepEqual(JSON.parse(p.run(`JSON.stringify(withTender({prompt:'x'}))`) as string), { prompt: 'x' }, 'untouched: the middleware decides')
  assert.deepEqual(JSON.parse(p.run(`TENDER_PICK=true; JSON.stringify(withTender({prompt:'x'}))`) as string), { prompt: 'x', tender: true })
  assert.deepEqual(JSON.parse(p.run(`TENDER_PICK=false; JSON.stringify(withTender({prompt:'x'}))`) as string), { prompt: 'x', tender: false })
  assert.deepEqual(JSON.parse(p.run(`TENDER_PICK=true; JSON.stringify(withTender({prompt:'x', redraft:true}))`) as string), { prompt: 'x', redraft: true },
    'a draft made again does not carry it: the choice stored in the brief stands')
  assert.match(fn('withClient'), /return withTender\(input\); \}$/, 'it rides with the draft, as the client does')
  assert.match(p.run(`tenderPickNote(null)`) as string, /turns on by itself when what you send reads as a tender/)
  assert.match(p.run(`tenderPickNote(true)`) as string, /^On\. Every bid fact is kept/)
  assert.match(p.run(`tenderPickNote(false)`) as string, /^Off\./)
})

test('each row is a plain label, the tender’s own words and where they came from', () => {
  const p = page()
  const h = p.run(`tenderHtml(${JSON.stringify(TENDER)}, ${JSON.stringify(MATS)}, false)`) as string
  assert.ok(h.includes('<h3>Tender</h3>') && h.includes('4 bid facts, in the tender’s own words'))
  for (const g of TENDER.groups) assert.ok(h.includes(`<h4>${g.label}</h4>`), g.label)
  assert.ok(h.indexOf('How we get marked') < h.indexOf('Pass or fail') && h.indexOf('The contract') < h.indexOf('How to submit'), 'in order')
  assert.ok(h.includes('<dt>Award criterion</dt><dd>8.1 Creative approach and campaign idea: 25% (250 marks)<span class="tsrc">From Tap Wise RFT.pdf</span></dd>'))
  assert.ok(h.includes('inclusive of all agency fees, production and expenses.'), 'what the figure covers is there, word for word')
  assert.ok(h.includes('<span class="tsrc">From what you typed</span>'), 'the typed ask is named as such')
  assert.ok(h.includes('Turned on because what you sent reads as a tender.'), 'the page says the material turned it on')
  assert.ok(h.includes('Bid rules are kept here, not in Mandatories or Budget &amp; scope.'))
  assert.ok(h.includes('<button type="button" class="sp-btn" data-tender="off">This is not a tender</button>'))
})

test('a group with nothing says so, and a missing fact carries its question for the buyer', () => {
  const p = page()
  const h = p.run(`tenderHtml(${JSON.stringify(TENDER)}, ${JSON.stringify(MATS)}, false)`) as string
  const submit = h.slice(h.indexOf('<h4>How to submit</h4>'))
  assert.ok(submit.startsWith('<h4>How to submit</h4><p class="tnone">Not stated in the tender</p></div>'), submit.slice(0, 120))
  const pf = h.slice(h.indexOf('<h4>Pass or fail</h4>'), h.indexOf('<h4>Key dates</h4>'))
  assert.ok(pf.includes('<div class="trow miss"><dt>Pass or fail</dt><dd>Not stated in the tender<span class="tsrc">Ask the buyer: Are there pass or fail requirements'))
  assert.ok(!pf.includes('ask the buyer.'), 'the question is printed once, without its tail')
})

test('a brief that is no tender shows nothing; one turned off shows one line and a way back', () => {
  const p = page()
  assert.equal(p.run(`tenderHtml(undefined, {}, false)`), '')
  assert.equal(p.run(`tenderHtml({on:false, set_by:'person'}, {}, false)`), '', 'never built: nothing to show')
  const off = p.run(`tenderHtml(${JSON.stringify({ ...TENDER, on: false, set_by: 'person' })}, ${JSON.stringify(MATS)}, false)`) as string
  assert.ok(off.includes('The tender part is hidden') && off.includes('data-tender="on">Show it</button>'))
  assert.ok(!off.includes('Award criterion'), 'the rows are not shown while it is off')
})

test('a locked brief shows the part without the switch', () => {
  const p = page()
  const h = p.run(`tenderHtml(${JSON.stringify(TENDER)}, ${JSON.stringify(MATS)}, true)`) as string
  assert.ok(h.includes('Award criterion') && !h.includes('data-tender'))
  const off = p.run(`tenderHtml(${JSON.stringify({ ...TENDER, on: false, set_by: 'person' })}, ${JSON.stringify(MATS)}, true)`) as string
  assert.ok(!off.includes('data-tender'))
})

test('turning it off writes the person’s choice and nothing else', () => {
  const p = page()
  p.run(`TENDER_PICK=true; setTender(false)`)
  assert.deepEqual(JSON.parse(JSON.stringify(p.patches[0].patch)), { tender: { on: false, set_by: 'person' } }, 'the rows stay as built')
  assert.equal(p.patches[0].opts.actor, 'human')
  assert.equal(p.run(`TENDER_PICK`), null, 'the stored choice is the one that stands from now on')
  p.run(`setTender(true)`)
  assert.deepEqual(JSON.parse(JSON.stringify(p.patches[1].patch)), { tender: { on: true, set_by: 'person' } })
})

test('words from a tender never become markup', () => {
  const p = page()
  const t = { on: true, set_by: 'person', groups: [{ id: 'marking', label: 'How we get marked', rows: [row('criterion', 'Award criterion', '<img src=x onerror=alert(1)> 40%')], missing: [] }] }
  const mats = { mat_2: { kind: 'other', name: '"><script>x</script>.pdf' } }
  for (const h of [p.run(`tenderHtml(${JSON.stringify(t)}, ${JSON.stringify(mats)}, false)`), p.run(`tenderExportHtml(${JSON.stringify(t)}, ${JSON.stringify(mats)})`)] as string[]) {
    assert.ok(!h.includes('<img') && !h.includes('<script>'), h)
    assert.ok(h.includes('&lt;img src=x onerror=alert(1)&gt; 40%'))
  }
})

test('the Text-only PDF carries the tender part after the brief; the two-page sheet does not', () => {
  const p = page()
  const h = p.run(`tenderExportHtml(${JSON.stringify(TENDER)}, ${JSON.stringify(MATS)})`) as string
  assert.ok(h.startsWith('<section class="tender"><h2>Tender</h2>'))
  assert.ok(h.includes('8.1 Creative approach and campaign idea: 25% (250 marks)') && h.includes('Not stated in the tender'))
  assert.ok(!h.includes('<button'), 'no controls in a document')
  assert.equal(p.run(`tenderExportHtml(${JSON.stringify({ ...TENDER, on: false })}, {})`), '', 'off: not exported')
  assert.equal(p.run(`tenderExportHtml(undefined, {})`), '')
  const plain = fn('buildPlainExportHTML')
  assert.ok(plain.includes("+body+boards+tenderExportHtml(get('tender'), get('materials'))"), 'after the brief and its pictures')
  assert.match(html, /\.tender\{page-break-before:always;break-before:page;/, 'on a page of its own')
  for (const name of ['buildSheetExportHTML', 'buildGridExportHTML']) assert.ok(!/tender/i.test(fn(name)), `${name} is unchanged`)
})
