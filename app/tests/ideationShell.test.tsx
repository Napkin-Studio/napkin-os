// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Ideation in the shell (features/ideation-board.clan, docs/ideation/BUILD-PLAN.md §10): it took the dim "Idea · Soon"
// slot, sits beside Territories, may start empty, and its tool page says what each board holds (cards, themes,
// greenlit campaigns), read from the board's own data in either form the host serves it.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { ClientRecord, LibraryItem } from '../src/host/types.ts'
import { ToolPage } from '../src/shell/landing/ToolPage.tsx'
import { isRetired, toolById } from '../src/shell/landing/tools.ts'
import { boardCount, boardSub } from '../src/shell/nui/territoryCounts.ts'

// `npm test` runs from app/, and the bundled test does not sit where its source does.
const sample = readFileSync(resolve(process.cwd(), 'templates', 'ideation', 'example', 'data.json'), 'utf8')

// The shape the host writes shared/data.yaml in (serde_yaml: a list under its key at the key's own indent).
const YAML = `schema_version: 1
title: Rail weekend
greenlit:
- territory_id: t_one
  by: Aoife
- territory_id: t_two
  by: Aoife
board:
  ideas:
    id_a72070a9:
      text: 'Platform 4 is where Saturday starts'
      kind: line
      parents:
      - id_f3d4cd6d
      state: live
    id_f3d4cd6d:
      text: A ticket for the one who always drives
      state: live
    id_0b1c2d3e:
      text: Set aside
      state: aside
  themes:
    th_6b45a09f:
      name: The weekend starts sooner
      order: 0
  people: {}
board_look:
  cards:
    id_a72070a9: {x: 1, y: 2}
    id_99999999: {x: 3, y: 4}
territories: []
`

test('a board counts its live cards, its themes and its greenlit campaigns, from JSON or YAML', () => {
  const j = JSON.parse(sample) as { board: { ideas: Record<string, { state: string }>; themes: object }; greenlit: unknown[] }
  const live = Object.values(j.board.ideas).filter(i => i.state !== 'aside').length
  assert.deepEqual(boardCount(sample), { cards: live, themes: Object.keys(j.board.themes).length, greenlit: j.greenlit.length })
  assert.ok(live > 0 && live < Object.keys(j.board.ideas).length, 'the sample sets one aside: it is not counted')
  assert.deepEqual(boardCount(YAML), { cards: 2, themes: 1, greenlit: 2 }, 'board_look.cards and a parent id are not cards')
  assert.deepEqual(boardCount('board:\n  ideas: {}\n  themes: {}\ngreenlit: []\n'), { cards: 0, themes: 0, greenlit: 0 })
  assert.deepEqual(boardCount('title: x\n'), { cards: 0, themes: 0, greenlit: 0 })
  assert.deepEqual(boardCount('not: [valid'), { cards: 0, themes: 0, greenlit: 0 })
})

test('a board card says its cards, themes and greenlit, then when it was edited', () => {
  assert.equal(boardSub({ cards: 18, themes: 4, greenlit: 3 }, '3h ago'), '18 cards · 4 themes · 3 greenlit · edited 3h ago')
  assert.equal(boardSub({ cards: 1, themes: 0, greenlit: 0 }, 'just now'), '1 card · edited just now')
  assert.equal(boardSub({ cards: 0, themes: 0, greenlit: 0 }, '2d ago'), 'No cards yet · edited 2d ago')
  assert.equal(boardSub(undefined, '2d ago'), 'edited 2d ago', 'not read yet: only when')
})

const client: ClientRecord = { id: 'cli_00000001', name: 'Client A', created_at: '2025-03-01T00:00:00Z' } as ClientRecord
const board = (path: string, title: string): LibraryItem => ({
  path, app_id: 'ie.napkin.ideation', title, updated_at: new Date().toISOString(),
  client: { id: client.id, name: client.name }, state: { needs_you: 0, locked: false }, run: null,
} as LibraryItem)
const noop = () => {}

test('the Ideation page: its line without Pick or a crew, its boards with what they hold, and a New board that may start empty', () => {
  const tool = toolById('ideation')!
  const html = renderToStaticMarkup(createElement(ToolPage, {
    client, tool, items: [board('doc-1', 'Rail ideas')], onNew: noop, onOpenItem: noop, onBack: noop,
    boards: { 'doc-1': { cards: 12, themes: 3, greenlit: 1 } },
  }))
  assert.match(html, /data-tool="ideation"/)
  assert.match(html, /class="hero-sub" id="hero-sub">The room’s ideas on one board\./)
  const line = /id="hero-sub">([^<]*)</.exec(html)![1]
  assert.doesNotMatch(line, /\bPick\b|crew|from a brief/i, 'no Pick, no crew (the board replaced them)')
  assert.doesNotMatch(html, /Start from a brief|Opens the Brief/)
  assert.match(html, /Rail ideas<\/b><span class="home-st draft">Draft · 12 cards · 3 themes · 1 greenlit · edited /)
  assert.match(html, /data-testid="new-doc"[^>]*aria-label="New board for Client A"/)
  assert.match(html, /\+ New board<\/b><span>Start empty; link a brief or research later<\/span>/)
  assert.match(html, />Client A · Boards</)
})

test('Territories retires where Ideation is live: its page opens its documents, says Ideation replaced it, and starts nothing new', () => {
  const live = new Set(['brief', 'research', 'ideation', 'territories'])
  assert.equal(isRetired('territories', live), true)
  assert.equal(isRetired('territories', new Set(['brief', 'territories'])), false, 'without Ideation, Territories is as it was')
  assert.equal(isRetired('ideation', live), false)
  const tool = toolById('territories')!
  const html = renderToStaticMarkup(createElement(ToolPage, {
    client, tool, items: [{ ...board('doc-9', 'Old routes'), app_id: 'ie.napkin.territories' }], onNew: noop, onOpenItem: noop, onBack: noop, retired: true,
  }))
  assert.match(html, /Old routes/)
  assert.doesNotMatch(html, /data-testid="new-doc"/)
  assert.match(html, /data-testid="retired">Ideation replaced Territories\. These still open as they were; new work starts in Ideation\./)
})
