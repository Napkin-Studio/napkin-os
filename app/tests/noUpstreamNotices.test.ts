// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A changed source is said in the OS's Portals only (features/portals-update-feedback.clan, owner
// 2026-12-11): no app draws its own upstream notice or Update chip any more. Every template is read,
// so a new one cannot bring them back either.

import assert from 'node:assert/strict'
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

const GONE = ['data-kit-notice', 'data-prod-notice', 'data-agency-look-notice', 'data-up-changed', 'data-agency-update', 'data-bc-upd']

test('no template draws an upstream notice or its own Update chip: Portals carries them', () => {
  const dir = 'templates'
  const pages = readdirSync(dir).map(d => join(dir, d, 'index.html')).filter(p => existsSync(p))
  assert.ok(pages.length >= 4, `templates found: ${pages.length}`)
  for (const p of pages) {
    // A selector that strips a notice from an export (`[data-bc-upd]`, features/pdf-a4-fonts.clan) is
    // not a notice being drawn: only attributes in markup count.
    const html = readFileSync(p, 'utf8').replace(/\[data-[a-z-]+\]/g, '')
    for (const attr of GONE) assert.ok(!html.includes(attr), `${p} still has ${attr}`)
  }
})
