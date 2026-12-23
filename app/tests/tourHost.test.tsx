// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The tour's screens, rendered without a DOM (features/guided-tours.clan): the Help pill, the menu, the intro, the end card,
// the picker, the card, the bubble and the picture, from fixture tours of our own.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { IDLE, reduce, type Action, type TourState } from '../src/tour/machine.ts'
import { TourHost, TourView, type Handlers, type ViewProps } from '../src/tour/TourHost.tsx'
import { memorySeenStore } from '../src/tour/seen.ts'
import type { Rect, TourId } from '../src/tour/types.ts'
import { FIXTURE, FIXTURE_STILLS } from './tourFixtures.ts'

const noop = () => {}
const h: Handlers = { onHelp: noop, onQuick: noop, onPro: noop, onPick: noop, onNext: noop, onBack: noop, onSkip: noop, onCloseEnd: noop, onClosePicker: noop }
const ALL: TourId[] = ['welcome', 'brief', 'research', 'ideation', 'deck']
const at = (actions: Action[]): TourState => actions.reduce((s, a) => reduce(s, a, FIXTURE), IDLE)

function html(over: Partial<ViewProps> = {}): string {
  return renderToStaticMarkup(createElement(TourView, {
    here: 'brief', tours: ALL, content: FIXTURE, stills: FIXTURE_STILLS, on: true, state: IDLE, done: [], live: null,
    viewport: { w: 1280, h: 800 }, h, ...over,
  }))
}

test('tours off, or not offered here: nothing renders, not even the pill', () => {
  assert.equal(html({ on: false }), '')
  assert.equal(html({ tours: ['welcome'] }), '')
  // before the server has answered, TourHost shows nothing either
  assert.equal(renderToStaticMarkup(createElement(TourHost, { here: 'brief', mayStart: true, tours: ALL, store: memorySeenStore(), content: FIXTURE })), '')
})

test('the Help pill: bottom right, labelled, and a popup of the right kind', () => {
  const tool = html()
  assert.match(tool, /data-testid="tour-help"/)
  assert.match(tool, /aria-label="Help and tours"/)
  assert.match(tool, /aria-haspopup="menu"/)
  assert.match(tool, /aria-expanded="false"/)
  assert.match(html({ here: 'welcome' }), /aria-haspopup="dialog"/)
})

test('the menu: two rows with computed counts, and the pill stays', () => {
  const m = html({ state: at([{ t: 'menu', tour: 'brief' }]) })
  assert.match(m, /role="menu"/)
  assert.match(m, /Show me around<\/b><span>The basics, in 3 steps/)
  assert.match(m, /Become a pro at Brief Maker <span class="tour-protag">PRO<\/span><\/b><span>Every feature, in 2 short chapters/)
  assert.match(m, /aria-expanded="true"/)
  assert.match(m, /data-testid="tour-help"/)
  // a tour with no chapters offers only the basics
  const r = html({ here: 'research', state: at([{ t: 'menu', tour: 'research' }]) })
  assert.match(r, /The basics, in 1 step</)
  assert.doesNotMatch(r, /Become a pro/)
})

test('the intro: New to {name}? with its three buttons and its footnote', () => {
  const s = html({ state: at([{ t: 'intro', tour: 'brief' }]) })
  assert.match(s, /data-testid="tour-intro"/)
  assert.match(s, /role="dialog"[^>]*aria-labelledby="tour-intro-h"/)
  assert.match(s, /New to Brief Maker\?/)
  assert.match(s, /Here’s how to get the most out of it, in 3 quick steps\./)
  for (const b of ['Show me around', 'Become a pro', 'Not now']) assert.match(s, new RegExp(`>${b}<`))
  assert.match(s, /<b>Show me around<\/b>: the basics, 3 steps\./)
  assert.doesNotMatch(s, /tour-help/, 'the pill is out of the way while an intro is up')
})

test('the end card: ✓ BASICS DONE, the name, and the way on', () => {
  const s = html({ state: { mode: 'end', tour: 'brief', chapter: -1, i: 0 } })
  assert.match(s, /data-testid="tour-end"/)
  assert.match(s, /✓ BASICS DONE/)
  assert.match(s, /That’s the basics of Brief Maker/)
  assert.match(s, /Become a pro at Brief Maker →/)
  assert.match(s, /Back to work/)
  assert.match(s, /It’s always in <b>\? Help<\/b>, bottom right\./)
})

test('the picker: a row per chapter with its step count, ✓ Done for the finished', () => {
  const s = html({ state: at([{ t: 'pro', tour: 'brief' }]), done: ['review-notes'] })
  assert.match(s, /data-testid="tour-picker"/)
  assert.match(s, /Become a pro at Brief Maker/)
  assert.match(s, /Pick what you want to learn\. Each one takes about a minute\./)
  assert.match(s, /Let the reviewer check · 1 step</)
  assert.match(s, /Keep, hide, shape · 3 steps</)
  assert.equal((s.match(/✓ Done/g) ?? []).length, 1)
  assert.match(s, /Back to work/)
})

test('the welcome card, then a step with its real element: spotlight, bubble, labels', () => {
  const card = html({ here: 'welcome', state: at([{ t: 'welcome' }]) })
  assert.match(card, /STEP 1 OF 4/)
  assert.match(card, /Welcome to Test Studio/)
  assert.match(card, />Show me around</)
  assert.match(card, />Skip for now</)
  assert.match(card, /You can replay this anytime from <b>\? Help<\/b>, bottom right\./)
  const live: Rect = { x: 74, y: 377, w: 300, h: 90 }
  const s = html({ here: 'welcome', state: at([{ t: 'welcome' }, { t: 'next' }]), live })
  assert.match(s, /STEP 2 OF 4/)
  assert.match(s, /data-testid="tour-spot"[^>]*style="left:68px;top:371px;width:312px;height:102px"/)
  assert.match(s, /data-live="true"/)
  assert.doesNotMatch(s, /tour-picture/)
  assert.match(s, />Next</)
  assert.match(s, />Skip tour</)
  assert.doesNotMatch(s, />Back</, 'no Back onto the card')
})

test('the bubble is a dialog that names the step; the line break is kept; Back shows from step 2', () => {
  const s = html({ state: at([{ t: 'quick', tour: 'brief' }, { t: 'next' }]), live: null })
  assert.match(s, /role="dialog" aria-modal="true" aria-labelledby="tour-bubble-h" aria-describedby="tour-bubble-p"/)
  assert.match(s, /id="tour-bubble-h"[^>]*>Write the ask</)
  assert.match(s, /id="tour-bubble-p"[^>]*>Say what you need\.\nSecond line\./)
  assert.match(s, />Back</)
  assert.match(s, /role="status"[^>]*>STEP 2 OF 3\. Write the ask</)
})

test('the element is not on screen: the picture with the mock’s highlight scaled, and data-live false', () => {
  const s = html({ state: at([{ t: 'quick', tour: 'brief' }, { t: 'next' }]), live: null })
  assert.match(s, /data-testid="tour-picture"/)
  assert.match(s, /<img src="\/tours\/stills\/two\.jpg" alt="Screen two: the page"/)
  assert.match(s, /data-live="false"/)
  assert.match(s, /data-testid="tour-spot"[^>]*style="left:90px;top:350px;width:728px;height:210px"/)
  // at 1024x640 everything scales by 0.8
  const small = html({ state: at([{ t: 'quick', tour: 'brief' }, { t: 'next' }]), live: null, viewport: { w: 1024, h: 640 } })
  assert.match(small, /data-testid="tour-picture"[^>]*style="left:0;top:0;width:1024px;height:640px"/)
  assert.match(small, /data-testid="tour-spot"[^>]*style="left:71px;top:279px;width:585px;height:170px"/)
})

test('a picture is hidden, with its highlight, until it loads; the dim stays meanwhile', () => {
  const s = html({ state: at([{ t: 'quick', tour: 'brief' }, { t: 'next' }]), live: null })
  assert.match(s, /data-pic="loading"/)
  assert.match(s, /data-testid="tour-picture" data-loading="true"/)
  assert.doesNotMatch(s, /class="tour-dim" data-clear/)
})

test('a picture that is not in STILLS covers nothing: the page stays, dimmed, with the bubble in the middle; a step with no still is just dimmed', () => {
  const noStill = html({ state: at([{ t: 'quick', tour: 'brief' }, { t: 'next' }]), live: null, stills: {} })
  assert.doesNotMatch(noStill, /tour-picture|tour-panel|tour-spot/)
  assert.match(noStill, /class="tour-dim"/)
  assert.match(noStill, /data-side="center"/)
  const none = html({ state: at([{ t: 'quick', tour: 'brief' }, { t: 'next' }, { t: 'next' }]), live: null })
  assert.doesNotMatch(none, /tour-picture/)
  assert.doesNotMatch(none, /tour-spot/)
  assert.match(none, /class="tour-dim"/)
})

test('while the frame is asked, the bubble waits dimmed in the middle', () => {
  const s = html({ state: at([{ t: 'quick', tour: 'brief' }, { t: 'next' }]), live: 'pending' })
  assert.doesNotMatch(s, /tour-picture/)
  assert.match(s, /data-side="center"/)
})

test('the round highlight is marked, and a chapter shows PRO labels and the blue top edge', () => {
  const dial = html({ here: 'welcome', state: at([{ t: 'welcome' }, { t: 'next' }, { t: 'next' }]), live: { x: 66, y: 163, w: 360, h: 360 } })
  assert.match(dial, /tour-spot" data-testid="tour-spot" data-round="true"/)
  const pro = html({ state: at([{ t: 'pro', tour: 'brief' }, { t: 'pick', n: 1 }]), live: null })
  assert.match(pro, /PRO · MORE CONTROLS · 1 OF 3/)
  assert.match(pro, /data-pro="true"/)
  assert.match(pro, />Close</)
  const last = html({ state: at([{ t: 'pro', tour: 'brief' }, { t: 'pick', n: 0 }]), live: null })
  assert.match(last, />Done · more chapters</)
})

test('on a phone the bubble is a bottom sheet across the width', () => {
  const s = html({ state: at([{ t: 'quick', tour: 'brief' }]), live: { x: 20, y: 100, w: 200, h: 40 }, viewport: { w: 375, h: 667 } })
  assert.match(s, /data-sheet="true"/)
  assert.match(s, /style="left:0;right:0;bottom:0;width:auto"/)
})

test('the pill shows during the Help step only, then the toast', () => {
  const help = html({ here: 'welcome', state: at([{ t: 'welcome' }, { t: 'next' }, { t: 'next' }, { t: 'next' }]), live: { x: 1186, y: 718, w: 80, h: 40 } })
  assert.match(help, /data-testid="tour-help"/)
  const mid = html({ here: 'welcome', state: at([{ t: 'welcome' }, { t: 'next' }]), live: null })
  assert.doesNotMatch(mid, /tour-help/)
  const toast = html({ here: 'welcome', state: at([{ t: 'welcome' }, { t: 'next' }, { t: 'next' }, { t: 'next' }, { t: 'next' }]) })
  assert.match(toast, /role="status" class="tour-toast" data-testid="tour-toast">That’s the tour\. Click Help \(bottom right\) anytime to see it again\.</)
})

// UAT 2026-12-12: a document opened straight away (a link, ?open=, a reload inside it) never passes through the desk,
// so the shell's `booted` stayed false and no Help pill showed in Brief, Research, Ideation or Deck. Tours mount once the
// desk or a document is up.
test('tours mount once a document is open, not only once the desk has opened', async () => {
  const { readFileSync } = await import('node:fs')
  const app = readFileSync('src/App.tsx', 'utf8')
  assert.match(app, /const shellUp = booted \|\| \(screen === 'app' && !!running\)/)
  assert.match(app, /hasServer && !device && shellUp && <TourHost/)
  assert.match(app, /const tourMayStart = shellUp && /)
  assert.doesNotMatch(app, /&& booted && <TourHost/)
})
