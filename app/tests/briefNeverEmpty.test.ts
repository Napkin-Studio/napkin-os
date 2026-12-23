// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A brief never ends empty (features/brief-lost-drafts.clan, WP02; the owner's D8 of 4 Dec 2026): a thin ask is
// asked on intake's own question card, whose first question cannot be skipped and which has no "Skip, just draft";
// a job that ends `cancelled` with reason needs_ask takes the page back to the ask with the person's words and says
// what it needs. The brief's own functions are lifted out of its script and run on their own.

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

function templates(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 6; i++) {
    const t = join(dir, 'templates')
    if (existsSync(join(t, 'shared', 'clan-fields.html'))) return t
    dir = dirname(dir)
  }
  return join(process.cwd(), 'templates')
}
const BM = readFileSync(join(templates(), 'brief-maker/index.html'), 'utf8')

function balanced(src: string, start: number): number {
  let depth = 0
  for (let i = start; i < src.length; i++) {
    const c = src[i]
    if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); if (i < 0) break; continue }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i) + 1; continue }
    if (c === "'" || c === '"' || c === '`') {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++
      continue
    }
    if (c === '{') depth++
    else if (c === '}' && --depth === 0) return i + 1
  }
  throw new Error('unbalanced')
}
function fn(name: string): string {
  const at = BM.indexOf(`function ${name}(`)
  assert.ok(at >= 0, `function ${name} is in the page`)
  return BM.slice(at, balanced(BM, BM.indexOf('{', at)))
}
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
const ask = (() => {
  const ctx: Record<string, unknown> = { esc, WRITER: 'the Brief agent', arr: (v: unknown) => (Array.isArray(v) ? v : []) }
  vm.runInNewContext(`${fn('askNeeds')}\n${fn('askHtml')}\nthis.askHtml=askHtml;`, ctx)
  return ctx.askHtml as (qs: unknown[], name: string) => string
})()

const THIN = [
  { id: 'q_for', text: 'What is this brief for?', why: 'w', skippable: false },
  { id: 'q_who', text: 'Who is it for?', why: 'w', skippable: true },
]
const INTAKE = [{ id: 'q_budget', text: 'What is the budget?', why: 'w', skippable: true }]

test('a thin ask: its first question has no Skip, and there is no "Skip, just draft"', () => {
  const h = ask(THIN, 'The Knowledge agent')
  assert.match(h, /I need a little more to write a brief/)
  assert.doesNotMatch(h, /Skip, just draft/)
  assert.doesNotMatch(h, /data-skip="q_for"/)
  assert.match(h, /data-skip="q_who"/)
  assert.match(h, /id="askSend"/)
})

test('intake as before: every question skippable, and "Skip, just draft" stays', () => {
  const h = ask(INTAKE, 'The Strategy agent')
  assert.match(h, /A few quick questions before the plan/)
  assert.match(h, /id="askSkipAll"[^>]*>Skip, just draft/)
})

test('Send refuses an empty first question; Skip-all is wired only when it is drawn', () => {
  const r = fn('renderAsk')
  assert.match(r, /if\(!out\[q\.id\]&&q\.skippable===false&&!missing\) missing=/)
  assert.match(r, /if\(missing\)\{ toast\('Answer the first question: the brief needs it\.'\);/)
  assert.match(r, /var skipAll=box\.querySelector\('#askSkipAll'\);\s*if\(skipAll\)/)
})

test('a job that ends needs_ask goes back to the ask with the words kept and the reason said', () => {
  assert.match(fn('onJobReply'), /j\.endReason=typeof b\.job\.reason==='string'\?b\.job\.reason:null;/)
  assert.match(fn('startDraft'), /if\(j\.state==='cancelled'&&j\.endReason==='needs_ask'\)\{ needsAskBack\(j\); return; \}/)
  const back = fn('needsAskBack')
  assert.match(back, /forceIntake=true; setPhase\('intake'\); render\(\);/)
  assert.match(back, /pr\.value=said/)
  assert.match(back, /st\.textContent=j\.error\|\|NEEDS_ASK/)
  assert.match(BM, /var NEEDS_ASK='I need a little more to write a brief: what it is for, and the one thing the work must do\.';/)
})
