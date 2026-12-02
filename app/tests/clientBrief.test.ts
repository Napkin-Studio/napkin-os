// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Brief Maker's client mode (features/brief-client-mode): a brand director writes the brief they send to an
// agency. The switch on the start screen, the form drawn from the template (client-template.json, held in the
// page as script#clientTemplate), and the list of what an agency would flag and ask, from check_client_brief's
// reply. The page's own functions are lifted out of its script and run against just enough of a page.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'

let root = new URL('.', import.meta.url)
while (!root.pathname.endsWith('/app/')) root = new URL('..', root)
const html = readFileSync(new URL('templates/brief-maker/index.html', root), 'utf8')
const TEMPLATE = JSON.parse(readFileSync(new URL('templates/brief-maker/client-template.json', root), 'utf8'))

function fn(name: string): string {
  const at = html.indexOf(`function ${name}(`)
  assert.ok(at >= 0, `${name} is in the page`)
  assert.equal(html.indexOf(`function ${name}(`, at + 1), -1, `${name} is defined once`)
  let depth = 0
  for (let i = html.indexOf('{', at); i < html.length; i++) {
    if (html[i] === '{') depth++
    else if (html[i] === '}' && --depth === 0) return html.slice(at, i + 1)
  }
  throw new Error('unbalanced')
}
function line(start: string): string {
  const at = html.indexOf(start)
  assert.ok(at >= 0, start)
  return html.slice(at, html.indexOf('\n', at))
}
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

type Sec = { id: string; title: string; required: boolean; verdict: string; fix: string | null; written?: boolean }
const page = vm.runInNewContext(
  `${line('var CB_SAY=')}\n${fn('cbLine')}\n${fn('cbFormHtml')}\n${fn('cbGapsHtml')}\n${fn('cbPlainError')}\n` +
  '({cbLine, cbFormHtml, cbGapsHtml, cbPlainError})', { esc }) as {
  cbLine: (s: Sec | undefined, stale?: boolean) => string
  cbFormHtml: (tpl: unknown, sections: Record<string, string>, res: unknown, edited: Record<string, boolean>) => string
  cbGapsHtml: (res: unknown, answers: Record<string, string>, edited: Record<string, boolean>) => string
  cbPlainError: (m: string) => string
}

test('the page holds the same template as client-template.json, marked as a seed', () => {
  const m = /<script type="application\/json" id="clientTemplate">([\s\S]*?)<\/script>/.exec(html)
  assert.ok(m, 'script#clientTemplate is in the page')
  assert.deepEqual(JSON.parse(m![1]), TEMPLATE, 'copy client-template.json into script#clientTemplate')
  assert.match(TEMPLATE.source, /seed/)
  assert.ok(html.indexOf('id="clientTemplate"') < html.indexOf('<script>\n'), 'before the page script that reads it')
})

test('the switch is two pressed-state buttons in a labelled group, above the two sheets', () => {
  const at = html.indexOf('id="cbMode"')
  const group = html.slice(html.lastIndexOf('<div', at), html.indexOf('</div>', at))
  assert.match(group, /role="group"/)
  assert.match(group, /aria-label="Which brief you are writing"/)
  assert.match(group, /<button type="button" id="cbAgency" aria-pressed="true">The agency’s brief<\/button>/)
  assert.match(group, /<button type="button" id="cbClient" aria-pressed="false">Write the client’s brief/)
  assert.ok(at < html.indexOf('id="paperc"') && html.indexOf('id="paperc"') < html.indexOf('id="cbrief"'))
  assert.match(html, /<div class="paperc cbrief" id="cbrief" hidden><\/div>/)
  assert.match(html, /\.paperc\[hidden\],\.cbrief\[hidden\],\.cbmode\[hidden\]\{display:none\}/, 'hidden wins over the sheet\'s display:flex')
})

// just enough of a page for cbSync: elements by id, and the calls it makes
function syncPage(on: boolean, built = '') {
  const els: Record<string, { hidden: boolean; textContent: string; attrs: Record<string, string>; setAttribute: (k: string, v: string) => void; getAttribute: (k: string) => string | null }> = {}
  for (const id of ['cbMode', 'cbAgency', 'cbClient', 'paperc', 'cbrief', 'introH']) {
    const e = { hidden: false, textContent: '', attrs: {} as Record<string, string>,
      setAttribute(k: string, v: string) { this.attrs[k] = v }, getAttribute(k: string) { return this.attrs[k] ?? null } }
    els[id] = e
  }
  if (built) els.cbrief.attrs['data-built'] = built
  const calls: string[] = []
  const ctx = { CB: { on }, CB_TPL: TEMPLATE, $: (id: string) => els[id], cbBuild: () => calls.push('build'), cbPaint: () => calls.push('paint') }
  vm.runInNewContext(`${fn('cbSync')}; cbSync()`, ctx)
  return { els, calls }
}

test('the switch shows the agency sheet or the client form, never both, and says which is pressed', () => {
  const off = syncPage(false)
  assert.equal(off.els.paperc.hidden, false)
  assert.equal(off.els.cbrief.hidden, true)
  assert.equal(off.els.cbAgency.attrs['aria-pressed'], 'true')
  assert.equal(off.els.cbClient.attrs['aria-pressed'], 'false')
  assert.equal(off.els.introH.textContent, 'What’s the brief?')
  assert.deepEqual(off.calls, [], 'the form is not built until it is asked for')

  const on = syncPage(true)
  assert.equal(on.els.paperc.hidden, true)
  assert.equal(on.els.cbrief.hidden, false)
  assert.equal(on.els.cbAgency.attrs['aria-pressed'], 'false')
  assert.equal(on.els.cbClient.attrs['aria-pressed'], 'true')
  assert.equal(on.els.introH.textContent, 'The client’s brief')
  assert.deepEqual(on.calls, ['build', 'paint'])

  // built once: a redraw (a write landing) repaints the lines, never the boxes a person is typing in
  assert.deepEqual(syncPage(true, `${TEMPLATE.id}@${TEMPLATE.version}`).calls, ['paint'])
})

test('the form is one labelled box per section, in the template’s order, with what it asks and how to write it', () => {
  const h = page.cbFormHtml(TEMPLATE, { brand: 'Harbour Tonic <b>& co</b>' }, null, {})
  const ids = [...h.matchAll(/<textarea class="pta cbta" id="cb_([a-z_]+)"/g)].map(m => m[1])
  assert.deepEqual(ids, TEMPLATE.sections.map((s: { id: string }) => s.id))
  for (const s of TEMPLATE.sections) {
    assert.ok(h.includes(`<label for="cb_${s.id}">${esc(s.title)}</label>`), `${s.id} is labelled`)
    assert.ok(h.includes(`<p class="cbask" id="cb_${s.id}_ask">${esc(s.asks)}</p>`))
    assert.ok(h.includes(`aria-describedby="cb_${s.id}_ask cb_${s.id}_v"`))
    if (s.guidance) assert.ok(h.includes(`<summary>How to write it</summary><p>${esc(s.guidance)}</p>`))
  }
  const needed = TEMPLATE.sections.filter((s: { required: boolean }) => s.required).length
  assert.equal((h.match(/aria-required="true"/g) || []).length, needed)
  assert.equal((h.match(/>Needed</g) || []).length, needed)
  assert.ok(h.includes('>Harbour Tonic &lt;b&gt;&amp; co&lt;/b&gt;</textarea>'), 'what was written comes back, escaped')
  assert.doesNotMatch(h, /<b>& co/)
})

const RES = {
  summary: 'A clear brief with a thin audience.', scored: true,
  sections: [
    { id: 'brand', title: 'The brand', required: true, written: true, verdict: 'pass', fix: null },
    { id: 'audience', title: 'Who it is for', required: true, written: true, verdict: 'vague', fix: 'Picture one person.' },
    { id: 'judged', title: 'How it is judged', required: true, written: false, verdict: 'missing', fix: 'How will you judge the work?' },
    { id: 'tone', title: 'Tone', required: false, written: false, verdict: 'missing', fix: 'How should it sound?' },
  ],
  brief: [{ dimension: 'language', label: 'Plain language', verdict: 'vague', fix: 'Cut the jargon.' }],
  questions: [
    { id: 'q_budget', text: 'What is the budget, and does it include VAT and the media?', why: 'Scope depends on the money.', priority: 'important', section: 'budget' },
    { id: 'q_core_decision_makers', text: 'What is the decision <makers>?', why: '', priority: 'important', section: 'judged' },
  ],
  single_mindedness: { verdict: 'multiple', split_into: ['A launch brief', 'A loyalty brief'] },
}

test('the gap list names each section to fix, as a link to its box, with its fix line', () => {
  const h = page.cbGapsHtml(RES, {}, {})
  assert.ok(h.startsWith('<p class="cbg-sum">A clear brief with a thin audience.</p>'))
  assert.ok(h.includes('<a href="#cb_audience" data-go="audience">Who it is for</a> <span class="cbv-k cbv-vague">Could be sharper.</span> <span class="cbv-fix">Picture one person.</span>'))
  assert.ok(h.includes('<a href="#cb_judged" data-go="judged">How it is judged</a> <span class="cbv-k cbv-missing">Not written yet.</span>'))
  assert.doesNotMatch(h, /data-go="brand"/, 'a passing section is not listed')
  assert.doesNotMatch(h, /data-go="tone"/, 'an optional section left empty is not a gap')
  assert.ok(h.includes('<li><b>Plain language</b> Cut the jargon.</li>'))
  assert.ok(h.includes('This reads as more than one brief. Split it into: A launch brief; A loyalty brief.'))
})

test('the questions an agency would ask each have a labelled answer box; an answered one is gone', () => {
  const h = page.cbGapsHtml(RES, {}, {})
  assert.ok(h.includes('<h3 class="cbg-h">An agency would ask</h3><ol class="cbq">'))
  assert.ok(h.includes('<label class="sr" for="cbq_q_budget">Your answer to: What is the budget, and does it include VAT and the media?</label>'))
  assert.ok(h.includes('<textarea class="cbans" id="cbq_q_budget" data-q="q_budget" rows="2"></textarea>'))
  assert.ok(h.includes('<button type="button" class="bghost cbq-save" data-q="q_budget">Save answer</button>'))
  assert.ok(h.includes('What is the decision &lt;makers&gt;?'), 'escaped')
  const after = page.cbGapsHtml(RES, { q_budget: '€400k with media' }, {})
  assert.doesNotMatch(after, /data-q="q_budget"/)
  assert.ok(after.includes('1 answer saved. They go to the agency with the brief and are not asked again.'))
  const all = page.cbGapsHtml(RES, { q_budget: 'x', q_core_decision_makers: 'The CMO' }, {})
  assert.ok(all.includes('Nothing an agency would need to ask.') && all.includes('2 answers saved.'))
})

test('before any check the list says what Check it does; after an edit the lines say the check is stale', () => {
  assert.match(page.cbGapsHtml(null, {}, {}), /Check it to see what an agency would flag/)
  const h = page.cbGapsHtml(RES, {}, { audience: true })
  assert.ok(h.includes('You have changed the brief since this check.'))
  assert.ok(h.includes('<a href="#cb_audience" data-go="audience">Who it is for</a> <span class="cbv-k cbv-stale">Changed since the check.</span>'))
  assert.equal(page.cbLine({ id: 'x', title: 'x', required: true, verdict: 'unchecked', fix: null }), '<span class="cbv-k cbv-unchecked">Written. Check it to read it as an agency would.</span>')
  assert.equal(page.cbLine({ id: 'x', title: 'x', required: false, verdict: 'missing', fix: 'Say it.' }), '<span class="cbv-k cbv-missing">Optional, not written.</span> <span class="cbv-fix">Say it.</span>')
  assert.equal(page.cbLine(undefined), '')
})

test('the form shows each section’s line from the last check', () => {
  const h = page.cbFormHtml(TEMPLATE, {}, { sections: [{ id: 'audience', required: true, verdict: 'vague', fix: 'Picture one person.' }] }, {})
  assert.ok(h.includes('<p class="cbv" id="cb_audience_v"><span class="cbv-k cbv-vague">Could be sharper.</span> <span class="cbv-fix">Picture one person.</span></p>'))
  assert.ok(h.includes('<p class="cbv" id="cb_brand_v"></p>'))
})

test('the middleware’s refusals are plain words', () => {
  assert.equal(page.cbPlainError("unknown_task (400): task 'check_client_brief' is not declared by this document's pipeline"), 'The agents here cannot check a client’s brief yet.')
  assert.equal(page.cbPlainError('invalid_input (400): input.template.sections[0].capture_keys names vibes'), 'The check could not read this brief. Please try again.')
  assert.equal(page.cbPlainError('The middleware could not be reached: offline'), 'The middleware could not be reached: offline')
})

test('the check asks for the scorecard only on the press, and Send asks for none', () => {
  const check = fn('cbCheck'), send = fn('cbSend'), build = fn('cbBuild')
  assert.match(check, /cbCall\(true\)/)
  assert.match(send, /cbCall\(false\)/)
  assert.doesNotMatch(build, /addEventListener\('input'[^;]*cbCall/, 'typing never calls the middleware')
  assert.match(fn('cbCall'), /task:'check_client_brief'/)
  // Send puts the two files on the desk the way any client file is, in place of those sent before
  assert.match(fn('cbUpload'), /upload-asset\?name=/)
  assert.match(send, /patch\('reference_assets', keep\.concat\(added\)\)/)
})
