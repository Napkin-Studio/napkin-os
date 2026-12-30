// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// What starts by itself (features/guided-tours.clan).

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { autoStart } from '../src/tour/auto.ts'

test('someone who used the studio before gets nothing automatic', () => {
  assert.equal(autoStart('welcome', {}, true, true), null)
  assert.equal(autoStart('brief', {}, true, true), null)
})

test('on the desk, a new person who has not seen the welcome gets it; once offered, never again', () => {
  assert.equal(autoStart('welcome', {}, false, true), 'welcome')
  assert.equal(autoStart('welcome', { welcome: 'offered' }, false, true), null)
  assert.equal(autoStart('welcome', { welcome: 'skipped' }, false, true), null)
  assert.equal(autoStart('welcome', { welcome: 'done' }, false, true), null)
})

test('on a tool screen without quick:<tool>, the intro; the welcome does not count for it', () => {
  assert.equal(autoStart('brief', { welcome: 'done' }, false, true), 'intro')
  assert.equal(autoStart('brief', { 'quick:brief': 'offered' }, false, true), null)
  assert.equal(autoStart('brief', { 'quick:research': 'done' }, false, true), 'intro')
  assert.equal(autoStart('prod', {}, false, true), 'intro')
})

test('while the host says no, nothing starts', () => {
  assert.equal(autoStart('welcome', {}, false, false), null)
  assert.equal(autoStart('deck', {}, false, false), null)
})

test('when what was seen could not be read, nothing starts', () => {
  assert.equal(autoStart('welcome', null, false, true), null)
  assert.equal(autoStart('brief', null, false, true), null)
})
