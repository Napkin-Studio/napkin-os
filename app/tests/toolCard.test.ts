// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The plate's card and How <Tool> works (src/frame/toolCardModel.ts, howItWorks.ts; features/os-bar-portals.clan).

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CARD_ROWS, findRows, plateDot, shownRows, toolCardOf, type CardDoc, type ToolCardInput } from '../src/frame/toolCardModel.ts'
import { HOW_IT_WORKS } from '../src/frame/howItWorks.ts'
import { TOOL_ORDER } from '../src/frame/tools.ts'

const noop = () => {}
const d = (path: string, updatedAt: string, over: Partial<CardDoc> = {}): CardDoc => ({ path, title: path, updatedAt, ...over })
const input = (over: Partial<ToolCardInput> = {}): ToolCardInput => ({
  tool: 'brief', client: 'Copperell Home', current: 'b1', docs: [], ago: iso => `at ${iso}`, onOpen: noop, onNew: noop, onAll: noop, onHow: noop, ...over,
})

test('a brief\'s card: its name and line, this client\'s briefs newest first, This one, a need in amber, a failure in red', () => {
  const opened: string[] = []
  const c = toolCardOf(input({
    onOpen: p => { opened.push(p) },
    docs: [d('b1', '2026-11-26', { locked: true }), d('b2', '2026-11-30', { needsYou: true }), d('b3', '2026-11-20', { failed: true }), d('b4', '2026-11-28')],
  }))
  assert.equal(c.name, 'Brief')
  assert.equal(c.description, 'Client notes, calls and research, turned into a one-page brief.')
  assert.equal(c.listTitle, 'Briefs for Copperell Home')
  assert.deepEqual(c.rows.map(r => [r.path, r.current, r.state, r.tone]), [
    ['b2', false, 'Needs your call', 'needs'], ['b4', false, 'Draft', null], ['b1', true, 'Locked', null], ['b3', false, 'Failed', 'bad'],
  ])
  assert.equal(c.rows[0].when, 'at 2026-11-30')
  c.rows[0].open()
  assert.deepEqual(opened, ['b2'])
  assert.equal(c.newLabel, 'New brief for Copperell Home')
  assert.equal(c.allLabel, 'All briefs for Copperell Home')
  assert.equal(c.howLabel, 'How Brief works')
  assert.equal(c.find, false)
  assert.equal(c.picker, null)
})

test('more than five: a find field, and All says how many', () => {
  const docs = Array.from({ length: 7 }, (_, i) => d(`p${i}`, `2026-11-2${i}`, { title: i % 2 ? `Copperell Refill ${i}` : `Spring film ${i}` }))
  const c = toolCardOf(input({ tool: 'prod', docs, current: 'p6' }))
  assert.equal(CARD_ROWS, 5)
  assert.equal(c.find, true)
  assert.equal(c.allLabel, 'All 7 productions for Copperell Home')
  assert.equal(c.listTitle, 'Productions for Copperell Home')
  assert.equal(c.newLabel, 'New production for Copperell Home')
  assert.deepEqual(findRows(c.rows, 'refill').map(r => r.path), ['p5', 'p3', 'p1'])
  assert.deepEqual(findRows(c.rows, '  ').length, 7, 'an empty find lists them all')
  // The open one is always listed, even when five newer ones would push it off.
  const old = toolCardOf(input({ tool: 'prod', docs, current: 'p0' }))
  assert.deepEqual(shownRows(old.rows).map(r => r.path), ['p6', 'p5', 'p4', 'p3', 'p0'])
  assert.ok(shownRows(old.rows).at(-1)!.current)
})

test('Territories cannot start empty: New Territories from… picks one of the client\'s briefs or research', () => {
  const started: string[] = []
  const c = toolCardOf(input({
    tool: 'territories', current: 't1', docs: [d('t1', '2026-11-26')], onNew: noop,
    sources: { briefs: [d('b1', '2026-11-25'), d('b2', '2026-11-27')], research: [d('r1', '2026-11-24')] },
    onNewFrom: p => { started.push(p) },
  }))
  assert.equal(c.newLabel, 'New Territories from…')
  assert.equal(c.pickLabel, 'New Territories from…')
  assert.equal(c.onNew, null, 'never an empty one')
  assert.deepEqual(c.picker?.briefs.map(r => r.path), ['b2', 'b1'])
  c.picker!.research[0].open()
  assert.deepEqual(started, ['r1'], 'picking a source starts from it')
  assert.equal(c.listTitle, 'Territories for Copperell Home')
  assert.equal(c.allLabel, 'All Territories for Copperell Home')
})

test('Ideation starts empty or from a source: New Ideation for the client, and New from a brief or research… beside it', () => {
  const started: string[] = []
  let fresh = 0
  const c = toolCardOf(input({
    tool: 'ideation', current: 'i1', docs: [d('i1', '2026-11-26')], onNew: () => { fresh++ },
    sources: { briefs: [d('b1', '2026-11-25')], research: [d('r1', '2026-11-24')] },
    onNewFrom: p => { started.push(p) },
  }))
  assert.equal(c.name, 'Ideation')
  assert.equal(c.newLabel, 'New Ideation for Copperell Home')
  c.onNew!()
  assert.equal(fresh, 1, 'an empty board')
  assert.equal(c.pickLabel, 'New from a brief or research…')
  c.picker!.briefs[0].open()
  assert.deepEqual(started, ['b1'], 'or one made from a source')
  assert.equal(c.listTitle, 'Ideation for Copperell Home')
  assert.equal(c.allLabel, 'All boards for Copperell Home')
  assert.equal(HOW_IT_WORKS.ideation.steps.map(s => s[0]).join(' '), 'Capture Push Group Build')
})

test('every tool has a card line and a short How it works: a lead, four steps, and where the work goes next', () => {
  for (const tool of TOOL_ORDER) {
    const c = toolCardOf(input({ tool }))
    assert.ok(c.description.length > 20 && c.description.length <= 90, `${tool}: one line`)
    const h = HOW_IT_WORKS[tool]
    assert.equal(h.steps.length, 4, `${tool}: four steps`)
    assert.ok(h.lead && h.next, `${tool}: a lead and what comes next`)
    for (const [name, line] of h.steps) assert.ok(name.length <= 12 && line.length <= 110, `${tool}: ${name} is short`)
  }
  assert.match(HOW_IT_WORKS.deck.next, /nothing is made from it/)
})

test('the plate\'s amber dot: another of this client\'s documents in the tool needs you or failed; the open one never counts', () => {
  const at = '2026-12-01T10:00:00Z'
  assert.equal(plateDot({ tool: 'brief', current: 'a', docs: [d('a', at, { needsYou: true }), d('b', at)] }), null, 'the open one\'s need is on the line, not the plate')
  assert.equal(plateDot({ tool: 'brief', current: 'a', docs: [d('a', at), d('b', at, { needsYou: true })] }), '1 other brief needs you')
  assert.equal(plateDot({ tool: 'brief', current: 'a', docs: [d('b', at, { needsYou: true }), d('c', at, { needsYou: true })] }), '2 other briefs need you')
  assert.equal(plateDot({ tool: 'deck', current: null, docs: [d('b', at, { failed: true })] }), '1 other deck failed')
  assert.equal(plateDot({ tool: 'prod', current: 'a', docs: [d('b', at, { needsYou: true }), d('c', at, { failed: true, needsYou: true })] }), '1 other production needs you, 1 failed', 'a failure is counted once, as a failure')
  assert.equal(plateDot({ tool: 'research', current: 'a', docs: [d('b', at, { running: true }), d('c', at, { locked: true })] }), null, 'working or locked is not a need')
})
