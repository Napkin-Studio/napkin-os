// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The tour's state machine: next, back, skip, done, the picker's marks, Escape's order, the labels (features/guided-tours.clan).

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { IDLE, canBack, quickKey, reduce, step, viewOf, wrapFocus, type Action, type TourState } from '../src/tour/machine.ts'
import { FIXTURE } from './tourFixtures.ts'

const run = (actions: Action[], from: TourState = IDLE) => actions.reduce((s, a) => reduce(s, a, FIXTURE), from)
const label = (s: TourState) => viewOf(s, FIXTURE)?.label

test('the welcome tour: a card first, STEP x OF y, no Back onto the card, and it ends in the toast', () => {
  let s = run([{ t: 'welcome' }])
  assert.equal(s.mode, 'run')
  assert.equal(label(s), 'STEP 1 OF 4')
  assert.equal(viewOf(s, FIXTURE)?.step.card, true)
  s = run([{ t: 'next' }], s)
  assert.equal(label(s), 'STEP 2 OF 4')
  assert.equal(canBack(s, FIXTURE), false, 'the welcome card is not a step to return to')
  assert.equal(run([{ t: 'back' }], s).i, 1)
  s = run([{ t: 'next' }], s)
  assert.equal(canBack(s, FIXTURE), true)
  assert.equal(run([{ t: 'back' }], s).i, 1)
  s = run([{ t: 'next' }], s)
  assert.equal(viewOf(s, FIXTURE)?.nextLabel, 'Done')
  const end = step(s, { t: 'next' }, FIXTURE)
  assert.equal(end.state.mode, 'toast')
  assert.deepEqual(end.mark, { key: 'welcome', state: 'done' })
})

test('skipping the welcome marks it skipped; a closed toast is idle', () => {
  const r = step(run([{ t: 'welcome' }]), { t: 'skip' }, FIXTURE)
  assert.deepEqual(r.state, IDLE)
  assert.deepEqual(r.mark, { key: 'welcome', state: 'skipped' })
  assert.equal(run([{ t: 'welcome' }, { t: 'next' }, { t: 'next' }, { t: 'next' }, { t: 'next' }, { t: 'toastGone' }]).mode, 'idle')
})

test('a tool tour: Next, Done, the labels, and it ends on the end card', () => {
  let s = run([{ t: 'intro', tour: 'brief' }])
  assert.equal(s.mode, 'intro')
  s = run([{ t: 'quick' }], s)
  assert.equal(label(s), 'STEP 1 OF 3')
  const v = viewOf(s, FIXTURE)!
  assert.deepEqual([v.nextLabel, v.skipLabel, v.hasBack, v.pro], ['Next', 'Skip tour', false, false])
  s = run([{ t: 'next' }, { t: 'next' }], s)
  assert.equal(label(s), 'STEP 3 OF 3')
  assert.equal(viewOf(s, FIXTURE)?.nextLabel, 'Done')
  assert.equal(viewOf(s, FIXTURE)?.hasBack, true)
  const end = step(s, { t: 'next' }, FIXTURE)
  assert.equal(end.state.mode, 'end')
  assert.deepEqual(end.mark, { key: 'quick:brief', state: 'done' })
  assert.equal(run([{ t: 'closeEnd' }], end.state).mode, 'idle')
})

test('Become a pro: the picker, a chapter, its labels, and a finished chapter returns to the picker marked done', () => {
  let s = run([{ t: 'intro', tour: 'brief' }, { t: 'pro' }])
  assert.equal(s.mode, 'picker')
  s = run([{ t: 'pick', n: 0 }], s)
  assert.equal(label(s), 'PRO · REVIEW NOTES · 1 OF 1')
  const v = viewOf(s, FIXTURE)!
  assert.deepEqual([v.nextLabel, v.skipLabel, v.pro], ['Done · more chapters', 'Close', true])
  const fin = step(s, { t: 'next' }, FIXTURE)
  assert.equal(fin.state.mode, 'picker')
  assert.deepEqual(fin.mark, { key: 'pro:brief:review-notes', state: 'done' })
  const three = run([{ t: 'pick', n: 1 }], fin.state)
  assert.equal(label(three), 'PRO · MORE CONTROLS · 1 OF 3')
  assert.equal(viewOf(run([{ t: 'next' }], three), FIXTURE)?.hasBack, true)
})

test('Close in a chapter marks nothing; a chapter that does not exist is not picked', () => {
  const s = run([{ t: 'intro', tour: 'brief' }, { t: 'pro' }, { t: 'pick', n: 1 }])
  const r = step(s, { t: 'skip' }, FIXTURE)
  assert.equal(r.state.mode, 'idle')
  assert.equal(r.mark, null)
  assert.equal(run([{ t: 'intro', tour: 'brief' }, { t: 'pro' }, { t: 'pick', n: 9 }]).mode, 'picker')
})

test('Escape closes one thing at a time, in the mock’s order: picker, end card, then the tour, intro or menu', () => {
  // the picker opened from the end card: Escape closes the picker, and that is all
  const end = step(run([{ t: 'quick', tour: 'research' }, { t: 'next' }]), { t: 'next' }, FIXTURE).state
  assert.equal(end.mode, 'end')
  const picker = run([{ t: 'pro', tour: 'brief' }])
  assert.equal(run([{ t: 'esc' }], picker).mode, 'idle')
  assert.equal(run([{ t: 'esc' }], end).mode, 'idle')
  // a run: closed, and it counts as seen
  const r = step(run([{ t: 'quick', tour: 'brief' }]), { t: 'esc' }, FIXTURE)
  assert.equal(r.state.mode, 'idle')
  assert.deepEqual(r.mark, { key: 'quick:brief', state: 'skipped' })
  // an intro turned down is seen too; a menu closed is not a decision
  assert.deepEqual(step(run([{ t: 'intro', tour: 'brief' }]), { t: 'esc' }, FIXTURE).mark, { key: 'quick:brief', state: 'skipped' })
  const menu = step(run([{ t: 'menu', tour: 'brief' }]), { t: 'esc' }, FIXTURE)
  assert.deepEqual([menu.state.mode, menu.mark], ['idle', null])
  // nothing open: nothing happens
  assert.deepEqual(step(IDLE, { t: 'esc' }, FIXTURE), { state: IDLE, mark: null })
})

test('Help in a tool opens the menu, and again closes it; the menu offers the two ways in', () => {
  const m = run([{ t: 'menu', tour: 'brief' }])
  assert.equal(m.mode, 'menu')
  assert.equal(run([{ t: 'menu', tour: 'brief' }], m).mode, 'idle')
  assert.equal(run([{ t: 'quick' }], m).mode, 'run')
  assert.equal(run([{ t: 'pro' }], m).mode, 'picker')
})

test('actions that do not fit the mode change nothing', () => {
  assert.deepEqual(run([{ t: 'next' }]), IDLE)
  assert.deepEqual(run([{ t: 'back' }]), IDLE)
  assert.deepEqual(run([{ t: 'closeEnd' }]), IDLE)
  assert.equal(viewOf(IDLE, FIXTURE), null)
})

test('keys of what was seen', () => {
  assert.equal(quickKey('welcome'), 'welcome')
  assert.equal(quickKey('deck'), 'quick:deck')
})

test('Tab wraps inside the bubble', () => {
  assert.equal(wrapFocus(3, 2, false), 0)
  assert.equal(wrapFocus(3, 0, true), 2)
  assert.equal(wrapFocus(3, -1, false), 0)
  assert.equal(wrapFocus(3, -1, true), 2)
  assert.equal(wrapFocus(0, 0, false), -1)
})
