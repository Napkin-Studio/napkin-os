// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Guided tours: every data-tour hook the content points at (FRAME_HOOKS) is in its template's source,
// as data-tour="<id>" (a hook built in a JS string is in the source literally).

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { FRAME_HOOKS } from '../src/tour/hooks'

function templates(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 6; i++) {
    const t = join(dir, 'templates')
    if (existsSync(join(t, 'shared', 'clan-fields.html'))) return t
    dir = dirname(dir)
  }
  throw new Error('templates not found')
}

// The template each tool's frame is built from.
const TEMPLATE: Record<keyof typeof FRAME_HOOKS, string> = {
  'brief-maker': 'brief-maker',
  'campaign-research': 'campaign-research',
  ideation: 'ideation',
  'deck-maker': 'deck-maker',
}

for (const [tool, ids] of Object.entries(FRAME_HOOKS)) {
  const src = readFileSync(join(templates(), TEMPLATE[tool as keyof typeof FRAME_HOOKS], 'index.html'), 'utf8')
  test(`${tool}: every tour hook is in the template`, () => {
    const missing = ids.filter(id => !src.includes(`data-tour="${id}"`))
    assert.deepEqual(missing, [], `${tool} lacks data-tour hooks: ${missing.join(', ')}`)
  })
  test(`${tool}: no data-tour hook the content does not know`, () => {
    const known = new Set<string>(ids)
    const found = [...src.matchAll(/data-tour="([^"]+)"/g)].map(m => m[1]).filter(id => !known.has(id))
    assert.deepEqual([...new Set(found)], [], `${tool} has hooks the content does not know`)
  })
}

test('the probe is in the shared fields script', () => {
  const clf = readFileSync(join(templates(), 'shared', 'clan-fields.html'), 'utf8')
  for (const t of ['clan:tour-find', 'clan:tour-rect', 'clan:tour-stop']) assert.ok(clf.includes(t), t)
})
