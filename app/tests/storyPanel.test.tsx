// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The Decisions panel's story (features/decisions-panel-plain.clan): every line
// reads "[who] [did what]", names the parts it changed, never an id or
// "changed the document"; Cost shows only when the document records spend.

import './domFakes.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { StoryRow, StoryView } from '../src/host'
import { StoryViews } from '../src/shell/decisions/story/StoryViews.tsx'
import { beforeOf, changedOf, lineOf, stepLine, summaryOf } from '../src/shell/decisions/story/words.ts'
import { DecisionsDrawer } from '../src/shell/nui/DecisionsDrawer.tsx'

const you = { kind: 'person' as const, id: 'sam@agency', name: 'You', you: true }
const agent = (id: string) => ({ kind: 'agent' as const, id, name: id })
const part = (path: string, label: string) => ({ path, label })
const PARTS = [part('proposition', 'Single-minded proposition'), part('barrier', 'Barrier'), part('audience', 'Audience')]

const row = (over: Partial<StoryRow>): StoryRow => ({
  id: 'd', at: '2026-11-24T05:31:42Z', until: '2026-11-24T05:31:42Z', who: you, agent: 'human', action: 'edit', step: 'edit',
  n: 1, tally: {}, written: 0, parts: [], run: 0, ...over,
})

const ROWS: StoryRow[] = [
  row({ id: 'r1', step: 'start', action: 'edit brief_input', prompt: true, parts: [part('brief_input', 'Brief input')], tally: { start: 1 } }),
  row({ id: 'r2', at: '2026-11-24T05:32:03Z', who: agent('draft_brief'), agent: 'draft_brief@1.0/drafter', action: 'draft', step: 'draft', n: 9,
    tally: { extract: 1, draft: 3, flag: 1, rewrite: 1, pass: 1 }, written: 3, parts: PARTS }),
  row({ id: 'r3', at: '2026-11-24T05:35:32Z', step: 'answer', action: 'answer an open question', n: 3, repeats: 1, tally: { answer: 3 }, parts: [part('open_questions', 'Open questions')] }),
  row({ id: 'r4', at: '2026-11-24T05:41:09Z', step: 'lock', action: 'lock', kind: 'approve', tally: { lock: 1 } }),
  row({ id: 'r5', at: '2026-11-24T05:48:11Z', step: 'unlock', action: 'unlock_doc', kind: 'unlock', text: 'Brief unlocked to change it', tally: { unlock: 1 } }),
  row({ id: 'r6', at: '2026-11-24T05:53:14Z', who: agent('draft_brief'), agent: 'draft_brief@1.0/drafter', action: 'draft', step: 'rewrite', n: 5,
    tally: { flag: 2, rewrite: 2, pass: 1 }, written: 2, parts: PARTS.slice(0, 2), run: 1, flags: ['same_words'] }),
  row({ id: 'r7', at: '2026-11-24T05:53:27Z', step: 'lock', action: 'lock', kind: 'approve', tally: { lock: 1 } }),
]

const never = () => new Promise<never>(() => {})
const SOURCE = { getStory: never, getStoryRow: never, getStoryPart: never }

const STORY: StoryView = {
  document_id: 'doc', version: 'v1', lock: { can_lock: true, blockers: 0, locked: true }, todo: [], rows: ROWS,
  parts: [
    { path: 'proposition', label: 'Single-minded proposition', you: 0, agents: 3, flags: 2, last: agent('draft_brief'), last_at: '2026-11-24T05:53:14Z', now: 'Watch one tablet fizz.', confirm: true },
    { path: 'open_questions', label: 'Open questions', you: 3, agents: 1, flags: 0, last: you, last_at: '2026-11-24T05:35:42Z' },
  ],
  parts_total: 3, linked: { from: [], used: [{ document_id: 'gb', title: 'Copperell Home · Great Britain', at: '2026-11-24T05:45:44Z' }] },
}

test('every row reads who, then what, in plain words', () => {
  const lines = ROWS.map((r, i) => lineOf(r, 'brief', beforeOf(ROWS, i)))
  assert.deepEqual(lines.map(l => `${l.who} ${l.what}`), [
    'You wrote the ask',
    'Brief agent drafted the brief',
    'You answered 3 questions',
    'You locked the brief',
    'You unlocked the brief',
    'Brief agent fixed 2 parts',
    'You locked the brief again',
  ])
  assert.equal(lines[2].detail, '1 question was asked twice.')
  assert.equal(lines[4].detail, '')
  for (const l of lines) {
    assert.doesNotMatch(`${l.what} ${l.detail}`, /changed the document|d_[A-Z0-9]{8,}|sha256:/)
  }
})

test('a redraft after answers says so, and Changed names the parts', () => {
  const rows = [ROWS[2], row({ ...ROWS[1], id: 'x', run: 1 })]
  assert.equal(lineOf(rows[1], 'brief', beforeOf(rows, 1)).what, 'redrafted the brief with your answers')
  assert.deepEqual(changedOf(ROWS[1], 3), ['All 3 parts'])
  assert.deepEqual(changedOf(ROWS[5], 3), ['Single-minded proposition', 'Barrier'])
  assert.deepEqual(changedOf(ROWS[3], 3), ['The document'])
})

test('steps name the agent that did them', () => {
  const s = stepLine({ at: '2026-11-24T05:34:35Z', step: 'flag', agent: 'fix_parts@1.0/judge', who: agent('fix_parts'), n: 2, parts: ['Barrier', 'Insight'] }, 'brief')
  assert.equal(`${s.who} ${s.text}`, 'Review agent sent 2 parts back: barrier and insight')
  assert.ok(s.warn)
})

test('In short tells the story in a few sentences', () => {
  const s = summaryOf(STORY, 'brief')
  assert.match(s, /^You wrote the ask, the Brief agent drafted the brief and you answered 3 questions\./)
  assert.match(s, /You locked the brief again\.$/)
})

test('the panel shows its tabs, and Cost only when spend is recorded', () => {
  const html = renderToStaticMarkup(createElement(StoryViews, { source: SOURCE, noun: 'brief', initial: STORY }))
  assert.match(html, />What happened<.*>Parts<.*>Linked</s)
  assert.doesNotMatch(html, />Cost</)
  assert.match(html, /data-testid="story-summary"/)
  assert.equal(html.match(/data-testid="story-row"/g)?.length, ROWS.length)
  assert.match(html, /Changed<\/span><span class="st-fc">All 3 parts</)
  assert.doesNotMatch(html, />Graph</)

  const paid = { ...STORY, cost: { total: 6.87, calls: 21, estimated: true, by_model: [{ name: 'claude-opus-5-5', calls: 3, usd: 5 }], by_step: [], carried: [] } }
  assert.match(renderToStaticMarkup(createElement(StoryViews, { source: SOURCE, noun: 'brief', initial: paid })), />Cost</)
})

test('the drawer says the state in two words when the story is on', () => {
  const html = renderToStaticMarkup(createElement(DecisionsDrawer, {
    title: 'Copperell Refill', view: 'graph', onView: () => {}, onClose: () => {},
    groups: [{ key: 'doc', title: 'Copperell Refill', noun: 'brief', calls: [], locked: true, verify: async () => {}, approve: async () => {}, open: () => {} }],
    focus: { title: 'Copperell Refill', noun: 'brief', view: null, onShow: () => {}, story: SOURCE },
  }))
  assert.match(html, /data-testid="story-state"[^>]*><i aria-hidden="true"><\/i>Locked</)
  assert.doesNotMatch(html, />Graph</)
})
