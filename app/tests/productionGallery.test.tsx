// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Production's page for a client, like Brief's, Research's and Deck's (features/prod-gallery.clan): a client's
// Production click stays in the shell, its projects are found by toolOfApp, blank films are left out, and the page
// says what Production is for.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { ClientRecord, LibraryItem } from '../src/host/types.ts'
import { ToolPage } from '../src/shell/landing/ToolPage.tsx'
import { itemsOfTool, newDocHref, PRODUCTION_APP_ID, PRODUCTION_PATH, toolById, toolHref } from '../src/shell/landing/tools.ts'
import { PRODUCTION_BLANK_FILES, PRODUCTION_UNTITLED, productionDataBlank, productionFilmBlank, visibleProductions } from '../src/shell/nui/productionBlank.ts'

const CLIENT = 'cli_0000000a'
const prod = toolById('prod')!
// The tests run bundled from a directory under tests/, so the repository is found from app/.
let app = new URL('.', import.meta.url)
while (!app.pathname.endsWith('/app/')) app = new URL('..', app)
const fixture = (name: string) => readFileSync(new URL(`../production-tool/contracts/examples/${name}.data.json`, app), 'utf8')
let seq = 0
const item = (app: string | null, over: Partial<LibraryItem> = {}): LibraryItem => ({
  path: `doc-${++seq}`, app_id: app, title: `Film ${seq}`, updated_at: '2026-12-04T10:00:00Z',
  client: { id: CLIENT, name: 'Client A' }, state: null, run: null, ...over,
})

test("a client's Production click stays in the shell; the desk's Production link still opens the tool", () => {
  assert.equal(toolHref(prod, CLIENT), null)
  assert.equal(toolHref(prod), PRODUCTION_PATH)
  assert.equal(toolHref(toolById('brief')!, CLIENT), null)
  // New still starts the film in the Production Tool, for the client (A40).
  assert.equal(newDocHref(prod, CLIENT), `${PRODUCTION_PATH}?client=${CLIENT}&new=1`)
})

test("Production's projects are found by the tool their app belongs to, as the client page groups them", () => {
  const film = item(PRODUCTION_APP_ID)
  const brief = item('ie.napkin.brief-maker')
  assert.deepEqual(itemsOfTool(prod, [film, brief, item(null)]), [film])
  assert.deepEqual(itemsOfTool(toolById('brief')!, [film, brief]), [brief])
})

test('the shared fixtures: a new blank film is blank, one shot is not (the rule Production keeps too)', () => {
  assert.equal(productionDataBlank(fixture('film-blank')), true)
  assert.equal(productionDataBlank(fixture('film-one-shot')), false)
})

test('the same rule over the YAML the SDK writes', () => {
  const head = "contract_version: '3'\napp: production-tool\nproject:\n  id: proj_x\n  title: Untitled project\n  created_at: 2026-12-04T10:00:00Z\n"
  const empty = 'assets: {}\nshots: {}\nscripts: {}\n'
  assert.equal(productionDataBlank(head + empty), true)
  assert.equal(productionDataBlank(head + 'upstream:\n  brief:\n    doc: d1\n' + empty), true, 'where it was spun off from is not work')
  assert.equal(productionDataBlank(head + 'assets:\n  ab12:\n    name: a.png\nshots: {}\n'), false, 'a picture is work')
  assert.equal(productionDataBlank(head + 'assets: {}\nscripts:\n  s1:\n    id: s1\n'), false, 'a script is work')
  assert.equal(productionDataBlank(head + 'assets: {}\nchecks:\n- c1\n'), false, 'a list at the margin is work')
  assert.equal(productionDataBlank(head + 'assets: {}\nnew_map:\n  x:\n    id: x\n'), false, 'a map this copy does not know of errs on showing')
  assert.equal(productionDataBlank(''), false, 'nothing read is not blank')
  assert.equal(productionDataBlank('not: [valid'), false)
})

test('a film is blank only with blank data and no file beside a blank film\'s (a canvas mark is work)', () => {
  const blank = fixture('film-blank')
  assert.equal(productionFilmBlank(blank, PRODUCTION_BLANK_FILES), true)
  assert.equal(productionFilmBlank(blank, PRODUCTION_BLANK_FILES + 1), false, 'the canvas file: a drawing or canvas text')
  assert.equal(productionFilmBlank(blank, undefined), false, 'a count it does not know')
  assert.equal(productionFilmBlank(fixture('film-one-shot'), PRODUCTION_BLANK_FILES), false)
})

test('blank films are left out, and an untitled film shows only once its read says it is not blank', () => {
  const named = item(PRODUCTION_APP_ID, { title: 'Summer ad' })
  const blank = item(PRODUCTION_APP_ID, { title: PRODUCTION_UNTITLED })
  const pictures = item(PRODUCTION_APP_ID, { title: PRODUCTION_UNTITLED })
  const reading = item(PRODUCTION_APP_ID, { title: PRODUCTION_UNTITLED })
  const shown = visibleProductions([named, blank, pictures, reading], { [blank.path]: true, [pictures.path]: false })
  assert.deepEqual(shown.map(i => i.path), [named.path, pictures.path])
})

test("Production's page: its line, its films as cards, and a New card", () => {
  const client: ClientRecord = { id: CLIENT, name: 'Client A', initials: 'CA', material: 'pearl', owner: 'human:t', created_at: '2026-11-01T00:00:00Z' }
  const films = [item(PRODUCTION_APP_ID, { title: 'Summer ad' }), item(PRODUCTION_APP_ID, { title: 'Winter ad' })]
  const html = renderToStaticMarkup(createElement(ToolPage, { client, tool: prod, items: films, onNew: () => {}, onOpenItem: () => {}, onBack: () => {} }))
  assert.match(html, /data-tool="prod"/)
  assert.match(html, /Script, storyboard and video for an ad, from a brief\./)
  assert.equal((html.match(/data-testid="work-item"/g) || []).length, 2)
  assert.match(html, /Summer ad/)
  assert.match(html, /data-testid="new-doc"/)
  assert.match(html, /\+ New production/)
})
