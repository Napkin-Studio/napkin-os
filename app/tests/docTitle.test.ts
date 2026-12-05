// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A spin-off's first title says what it is after its source's name, never
// the source's title alone ("X from X" beside the lineage chip).

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { docTitle, spinoffTitle, tabTitle } from '../src/shell/docTitle.ts'

const BRIEF = 'ie.napkin.brief-maker', RESEARCH = 'ie.napkin.campaign-research'

test('a spin-off is called after its source, with what it is', () => {
  assert.equal(spinoffTitle('Ferryman Light campaign', BRIEF, RESEARCH), 'Ferryman Light campaign · Research')
  assert.equal(spinoffTitle('Ferryman Light · Great Britain', RESEARCH, BRIEF), 'Ferryman Light · Great Britain · Brief')
  assert.equal(spinoffTitle('Ferryman Light launch · Research', RESEARCH, BRIEF), 'Ferryman Light launch · Brief', 'never one kind after another')
})

test('a Territories spin-off is called after its source, from a brief or from research', () => {
  const T = 'ie.napkin.territories'
  assert.equal(spinoffTitle('Linea: Weekend by Rail', BRIEF, T), 'Linea: Weekend by Rail · Territories')
  assert.equal(spinoffTitle('Linea · Research', RESEARCH, T), 'Linea · Territories')
  assert.equal(spinoffTitle('Linea · Territories', BRIEF, T), 'Linea · Territories', 'never one kind after another')
  assert.deepEqual(docTitle('Territories', T, 'Territories'), { text: 'New territories', untitled: true })
})

test('an Ideation spin-off is called after its source; a new board is a New board', () => {
  const I = 'ie.napkin.ideation'
  assert.equal(spinoffTitle('Linea: Weekend by Rail', BRIEF, I), 'Linea: Weekend by Rail · Ideation')
  assert.equal(spinoffTitle('Linea · Research', RESEARCH, I), 'Linea · Ideation')
  assert.equal(spinoffTitle('Linea · Ideation', BRIEF, I), 'Linea · Ideation', 'never one kind after another')
  assert.deepEqual(docTitle('Ideation', I, 'Ideation'), { text: 'New board', untitled: true })
  assert.deepEqual(docTitle('Ideation', I), { text: 'New board', untitled: true }, 'with its app no longer installed, too')
  assert.deepEqual(docTitle('Rail weekend ideas', I, 'Ideation'), { text: 'Rail weekend ideas', untitled: false })
})

test('a source with no title of its own, or a tool with no word, is left to the host', () => {
  assert.equal(spinoffTitle('Brief Maker', BRIEF, RESEARCH), null)
  assert.equal(spinoffTitle('', BRIEF, RESEARCH), null)
  assert.equal(spinoffTitle('Ferryman', BRIEF, 'ie.napkin.some-other-app'), null)
})

test('a deck or a production says what it is, so two made from one source never share a name (os-bar-portals)', () => {
  const T = 'ie.napkin.territories', DECK = 'ie.napkin.deck-maker', PROD = 'ie.napkin.production'
  assert.equal(spinoffTitle('Copperell Refill · Territories', T, DECK), 'Copperell Refill · Deck')
  assert.equal(spinoffTitle('Copperell Refill · Territories', T, PROD), 'Copperell Refill · Production')
  assert.equal(spinoffTitle('Copperell Refill launch', BRIEF, DECK), 'Copperell Refill launch · Deck')
  assert.equal(spinoffTitle('Copperell Refill · Production', PROD, DECK), 'Copperell Refill · Deck', 'never one kind after another')
})

test('a new document is called by its tool\'s untitled word: the mock\'s "New brief", "New question"', () => {
  assert.deepEqual(docTitle('Brief Maker', BRIEF, 'Brief Maker', 'New brief'), { text: 'New brief', untitled: true })
  assert.deepEqual(docTitle('Research Tool', RESEARCH, 'Research Tool', 'New question'), { text: 'New question', untitled: true })
  assert.deepEqual(docTitle('', BRIEF), { text: 'New brief', untitled: true }, 'a tool no longer installed says the same')
  assert.deepEqual(docTitle('Window Open', BRIEF, 'Brief Maker', 'New brief'), { text: 'Window Open', untitled: false })
})

test('the browser tab names the tool first, then the document and its client (os-bar-portals)', () => {
  assert.equal(tabTitle('brief', 'Brief Maker', 'Copperell Refill launch', 'Copperell Home'), 'Brief · Copperell Refill launch · Copperell Home')
  assert.equal(tabTitle('prod', null, 'Copperell Refill · Production', null), 'Production · Copperell Refill · Production')
  assert.equal(tabTitle(null, 'Brand Clan', 'Copperell', 'Copperell Home'), 'Brand Clan · Copperell · Copperell Home', 'a tool the frame does not name keeps its own name')
  assert.equal(tabTitle(null, null, '', null), 'Napkin Studio')
})
