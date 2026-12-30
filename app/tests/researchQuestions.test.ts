// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The Research Tool answers the questions the prompt asks (features/research-questions):
// start_campaign's last stage, answer, runs after the report; the page shows the report
// meanwhile, with Your questions at its top (each answered or loading), Ask again for one
// that was not answered, and a follow-up box under the report.

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

function repo(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 6 && !existsSync(join(dir, 'server', 'napkin')); i++) dir = dirname(dir)
  return dir
}
function page(): string {
  return readFileSync(join(repo(), 'app', 'templates', 'campaign-research', 'index.html'), 'utf8')
}

// UAT 2026-12-10 (features/research-search-more): two functions named askAgain
// in one scope meant Search more ran the inspector's, which does nothing on the
// report. The report's Search more / Ask again reach the one that sends; the
// inspector's Ask again refills its box under a name of its own.
test('Search more and Ask again send the question; the inspector refills its box', () => {
  const p = page()
  assert.equal((p.match(/function askAgain\(/g) ?? []).length, 1, 'one askAgain')
  const send = p.slice(p.indexOf('function askAgain('), p.indexOf('function askBoxHtml('))
  assert.match(send, /sendAsk\(j\)/, 'askAgain sends the question again')
  assert.match(p, /case 'rq-again': askAgain\(/)
  assert.match(p, /function refillAsk\(id\)\{\s*var a=[^\n]*\$\('pv-askq'\)/)
  assert.match(p, /case 'pvq-again': refillAsk\(/)
})

test("the report's question actions are the page's buttons, not the chat's answers", () => {
  const p = page()
  for (const act of ['rq-again', 'rq-retry', 'rq-stop']) {
    assert.doesNotMatch(p, new RegExp(`class="ans" data-act="${act}"`), `${act} is not a chat answer button`)
    assert.match(p, new RegExp(`class="pv-btn" data-act="${act}"`), `${act} is a pv-btn`)
  }
  assert.doesNotMatch(p, /class="ans" data-act="rq-drop"/)
  assert.doesNotMatch(p, /'<div class="answers sm[^']*'(?=[^\n]*data-act="rq-)/, 'no question action sits in the chat answers row')
  assert.match(p, /\.rq-acts\{display:flex/)
})

test('the run has an answer stage after the report, as the middleware does', () => {
  const p = page()
  assert.match(p, /\{k:'report',[^}]*\},\s*\/\/[^\n]*\n[^\n]*\n\s*\{k:'answer',/, 'answer follows report')
  const doc = readFileSync(join(repo(), 'server', 'napkin', 'doc.py'), 'utf8')
  assert.match(doc, /STAGES = \[[^\]]*"report", "answer"\]/)
})

test('the report is shown while the questions are answered', () => {
  const p = page()
  assert.match(p, /function answeringNow\(\)\{ return jobActive\(\)&&CHAT\.job\.stage==='answer'&&isObj\(D\(\)\.report\); \}/)
  assert.match(p, /var working=!!\(CHAT\.job&&\(runBusy\(\)\|\|liveQuestion\(\)\)\);/, 'the run screen only while the run is busy')
})

test('Your questions holds the prompt questions; they are not also put under a lens', () => {
  const p = page()
  assert.match(p, /a\.asked_in==='prompt'/)
  assert.match(p, /asks\(\)\.filter\(inReport\)\.filter\(function\(a\)\{ return a\.asked_in!=='prompt'; \}\)/)
  assert.match(p, /<h2>Your questions<\/h2>/)
  assert.match(p, /data-act="rq-again"/, 'a question not answered can be asked again')
  assert.match(p, /if\(j\.askId\) input\.ask_id=j\.askId;/, 'asked again in place, by its id')
})

test('a follow-up is asked under the report, never as a new run', () => {
  const p = page()
  assert.match(p, /if\(can\) tail\+=askBoxHtml\('_follow', 'Ask a follow-up'\);/)
})

test('a run that ended with its last change refused keeps polling, so the refused part becomes a gap', () => {
  const p = page()
  assert.match(p, /else if\(j\.state==='done'&&isObj\(b\.change\)&&!j\.applied&&\(j\.after=\(j\.after\|\|0\)\+1\)<=8\) schedulePoll\(\);/)
})

test('a prompt question and a later one look the same: one busy element, one not-answered element, the agent in the sidebar', () => {
  const p = page()
  assert.match(p, /if\(a\.status==='pending'&&answeringNow\(\)\) return askBusyHtml\(a\.question\);/)
  assert.match(p, /return askBusyHtml\(askedQ\(j\),/, 'a later question uses the same busy element')
  assert.match(p, /return askNotHtml\(a\.question,/)
  assert.match(p, /if\(j\.error\) return askNotHtml\(askedQ\(j\),/)
  const side = p.slice(p.indexOf('function sideAgent(){'), p.indexOf('function goTo('))
  assert.match(side, /else if\(answeringNow\(\)&&promptAsks\(\)\.some\(/, 'the run answering the prompt shows the Research agent')
  assert.match(side, /job=\{role:'research', key:'ask\|'\+q0, q:q0, doing:askGist\(q0\)/)
  assert.match(side, /onGo:function\(\)\{ showAsk\(q0\); \}/, 'the side panel goes to its question')
  assert.match(side, /markNow\(ASK\.nowQ\)/, 'the question it names is marked on the page')
})

test('a partial answer is amber, lists what is missing with why, and offers Search more', () => {
  const p = page()
  assert.match(p, /var GAP_WORDS=\{no_source:'No source found', unconfirmed:'Sources found, but none confirms it', not_searched:'Not looked into yet'\};/)
  assert.match(p, /data-act="rq-again" data-id="'\+esc\(a\.id\)\+'">Search more<\/button>/)
  assert.doesNotMatch(p, /rq-attach|Add supporting material/, 'no file is added to a finished report (owner, 2026-12-03)')
  assert.doesNotMatch(p.slice(p.indexOf('function askAnswerHtml'), p.indexOf('function askBusyHtml')), /rq-warn/, 'not the error red')
  // never a claim about where information exists
  const words = p.slice(p.indexOf('var GAP_WORDS'), p.indexOf('function askGapsHtml')).toLowerCase()
  assert.ok(!/public|client's own|paid/.test(words))
})

test('an answer that lands off-screen says so, with Show', () => {
  const p = page()
  assert.match(p, /function askLanded\(\)\{/)
  assert.match(p, /toast\(\(off\.length>1\?off\.length\+' answers landed: ':'Answered: '\)\+clipT\(off\[0\], 60\), \{label:'Show', run:function\(\)\{ showAsk\(off\[0\]\); \}\}\);/)
})

test('the question the side panel names keeps its mark when the questions are drawn again', () => {
  const p = page()
  assert.match(p, /ASK\.nowQ=job&&job\.q\|\|null;\s*try\{ markNow\(ASK\.nowQ\); \}catch\(e\)\{\}/)
  const ra = p.slice(p.indexOf('function renderAsks(){'), p.indexOf('function askLanded(){'))
  assert.match(ra, /askLanded\(\);\s*\/\/[^\n]*\n[^\n]*\n\s*markNow\(ASK\.nowQ\);\s*\}/, 'after every redraw, not before it')
})

// An answer's chip (<clan-cite refs="f_a f_b">) opens cite:f_a,f_b. The side panel showed "not found" for it
// (UAT, 2026-12-03): it now lists the sources, then the facts and findings, each opening its own view.
test("an answer's source chip opens its sources and facts in the side panel", () => {
  const p = page()
  const src = p.slice(p.indexOf('  function citeIds(ref)'), p.indexOf('  function viewOtherHtml('))
  const make = new Function('pins', 'fnds', 'srcRecs', 'crumbHtml', 'rowSrc', 'rowFact', 'rowFind', 'arr',
    src + '\nreturn {citeIds:citeIds, viewCiteHtml:viewCiteHtml};')
  const P = { f_a: { sources: ['src_1'] }, f_b: { sources: ['src_1', 'src_2'] }, f_c: { sources: ['src_gone'] } }
  const v = make(() => P, () => ({ fi_x: {} }), () => ({ src_1: {}, src_2: {} }), () => '<crumb>',
    (s: string, n: number) => `<src ${s} ${n}>`, (id: string) => `<fact ${id}>`, (id: string) => `<find ${id}>`,
    (x: unknown) => (Array.isArray(x) ? x : []))
  const h: string = v.viewCiteHtml('cite:f_a,f_b,fi_x,f_c')
  assert.match(h, /Sources · 2<\/div><src src_1 2><src src_2 1>/, 'each source once, with how many facts')
  assert.match(h, /Facts · 3<\/div><fact f_a><fact f_b><fact f_c>/)
  assert.match(h, /Findings · 1<\/div><find fi_x>/)
  assert.match(v.viewCiteHtml('cite:f_gone'), /no longer in the document/)
  assert.match(p, /if\(\/\^cite:\/\.test\(ref\)\) return viewCiteHtml\(ref\);/, 'the panel opens it')
  assert.match(p, /if\(one\.length===1&&\(pins\(\)\[one\[0\]\]\|\|fnds\(\)\[one\[0\]\]\)\) ref=one\[0\];/, 'one fact opens itself')
})
