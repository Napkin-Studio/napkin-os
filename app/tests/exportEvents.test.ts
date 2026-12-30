// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A tab acts only on export events meant for it (features/pdf-export.clan).

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isMyExport, myTitle } from '../src/host/exportEvents.ts'

test("another tab's export is ignored", () => {
  assert.equal(isMyExport({ frame: 'theirs' }, 'mine'), false)
  assert.equal(isMyExport({ frame: 'theirs' }, null), false)
})

test("this tab's export is taken", () => {
  assert.equal(isMyExport({ frame: 'mine' }, 'mine'), true)
})

test('an export from a one-tab host (the desktop) carries no frame and is taken', () => {
  assert.equal(isMyExport({}, 'mine'), true)
  assert.equal(isMyExport(null, 'mine'), false)
})

test("another document's title change is not this tab's title (UAT G5, M-G5-1)", () => {
  assert.equal(myTitle({ title: 'Invitation to tender · Deck', path: 'doc-tender' }, 'doc-fizzwell'), null)
  assert.equal(myTitle({ title: 'Fizzwell Zero Launch', path: 'doc-fizzwell' }, 'doc-fizzwell'), 'Fizzwell Zero Launch')
  assert.equal(myTitle({ title: 'X', path: 'doc-a' }, null), null)
  assert.equal(myTitle('Desktop title', 'doc-a'), 'Desktop title')
  assert.equal(myTitle(null, 'doc-a'), null)
})

test('two tabs of one person on one document: only the tab whose frame asked claims the export (UAT RT3, tender PowerPoint)', async () => {
  const { claimMyExport, noteExportAsked, resetExportAsks } = await import('../src/host/exportEvents.ts')
  resetExportAsks()
  // both tabs hold the same frame name; the bystander tab never heard its frame ask, so it leaves the export alone
  assert.equal(claimMyExport({ frame: 'same' }, 'same', 1000), false)
  // the clicking tab's frame asked first: it claims the one export, once
  noteExportAsked(1000)
  assert.equal(claimMyExport({ frame: 'same' }, 'same', 2000), true)
  assert.equal(claimMyExport({ frame: 'same' }, 'same', 2100), false)
  // an ask long past is not a claim on a later export
  noteExportAsked(0)
  assert.equal(claimMyExport({ frame: 'same' }, 'same', 10 * 60_000), false)
  // another frame's export is never claimed, asked or not; the desktop (no frame) always is
  noteExportAsked(5000)
  assert.equal(claimMyExport({ frame: 'theirs' }, 'mine', 5100), false)
  assert.equal(claimMyExport({}, 'mine', 5100), true)
  resetExportAsks()
})

test('the bridge tells its shell before it asks for an export, and the shell records only its own frame\'s ask', async () => {
  const { readFileSync } = await import('node:fs')
  const appRoot = new URL('file://' + process.cwd() + '/')
  const bridge = readFileSync(new URL('src/shell/bridge/structuredEditBridge.js', appRoot), 'utf8')
  const ask = bridge.indexOf("type: 'clan:export-asked'"), call = bridge.indexOf("fetch(clanScheme + '/export'")
  assert.ok(ask > 0 && ask < call, 'posted before /export is called')
  const shell = readFileSync(new URL('src/shell/AppRuntime.tsx', appRoot), 'utf8')
  assert.ok(/e\.source !== frame \|\| \(e\.data as \{ type\?: string \}\)\?\.type !== 'clan:export-asked'\) return\s+noteExportAsked\(\)/.test(shell))
  const http = readFileSync(new URL('src/host/http.ts', appRoot), 'utf8')
  assert.ok(/clan-export-request' && !claimMyExport\(payload, openFrame\)/.test(http))
})
