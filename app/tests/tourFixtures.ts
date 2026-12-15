// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Small tours of our own for the tour engine's tests, so they never depend on the real content.
// Made-up names only.

import type { Still, Tour, TourId } from '../src/tour/types.ts'
import { frame, page, step } from './tourFixtureSteps.ts'

const tour = (id: TourId, name: string, quick: Tour['quick'], pro: Tour['pro'] = []): Tour => ({ id, name, quick, pro })

export const FIXTURE: Record<TourId, Tour> = {
  welcome: tour('welcome', 'Test Studio', [
    { id: 'hello', card: true, still: 'one', title: 'Welcome to Test Studio', text: 'A quick look around.' },
    step('list', 'Your list', 'Things are here.', { target: page('#list'), still: 'one', r: { x: 74, y: 377, w: 300, h: 90 }, b: { x: 420, y: 377 } }),
    step('circle', 'A circle', 'Click one.', { target: page('#circle'), still: 'one', r: { x: 66, y: 163, w: 360, h: 360 }, b: { x: 470, y: 210 }, round: true }),
    step('help', 'Help is here', 'Click Help.', { help: true, target: page('[data-testid="tour-help"]'), still: 'two', r: { x: 1186, y: 718, w: 80, h: 40 }, b: { x: 828, y: 567 } }),
  ]),
  brief: tour('brief', 'Brief Maker', [
    step('new', 'Start a brief', 'Click + New brief.', { target: page('#new'), still: 'one', r: { x: 361, y: 339, w: 272, h: 150 }, b: { x: 651, y: 339 } }),
    step('ask', 'Write the ask', 'Say what you need.\nSecond line.', { target: frame('#prompt'), still: 'two', r: { x: 96, y: 356, w: 716, h: 198 }, b: { x: 830, y: 356 } }),
    step('lock', 'Lock it', 'Frozen and safe.', { target: frame('[data-tour="lock"]') }),
  ], [
    { id: 'review-notes', title: 'Review notes', desc: 'Let the reviewer check', steps: [step('review', 'What it thinks', 'Each part gets a verdict.', { still: 'two' })] },
    { id: 'more-controls', title: 'More controls', desc: 'Keep, hide, shape', steps: [
      step('keep', 'Keep as is', 'One.', { still: 'one' }), step('shape', 'Shape a part', 'Two.', { still: 'one' }), step('look', 'Look', 'Three.', { still: 'one' }) ] },
  ]),
  research: tour('research', 'Research', [step('r1', 'Ask', 'One.')]),
  ideation: tour('ideation', 'Ideation', [step('i1', 'Capture', 'One.')], [{ id: 'themes', title: 'Themes', desc: 'Group ideas', steps: [step('t1', 'A theme', 'One.')] }]),
  deck: tour('deck', 'Deck Maker', [step('d1', 'Ask', 'One.')]),
  prod: tour('prod', 'Production', [step('p1', 'Canvas', 'One.')]),
}

export const FIXTURE_STILLS: Record<string, Still> = {
  one: { src: '/tours/stills/one.jpg', alt: 'Screen one: the list' },
  two: { src: '/tours/stills/two.jpg', alt: 'Screen two: the page' },
}
