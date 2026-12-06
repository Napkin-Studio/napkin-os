// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// LESSONS 1, built is not deployed: Ideation must be packed everywhere an app is packed (the image, the dev bundle, the e2e
// stack), the middleware image must carry what it reads, the image's checks must say so, and the makers it hands off to must
// accept it. Territories, which it replaced, was removed (features/territories-removal.clan): it is packed nowhere.

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'

let root = new URL('.', import.meta.url)
while (!existsSync(new URL('Cargo.toml', root))) root = new URL('..', root)
const at = (rel: string) => readFileSync(new URL(rel, root), 'utf8')

test('the packer for Ideation exists and is the one the image runs; Territories has none', () => {
  assert.ok(existsSync(new URL('crates/clan-sdk/examples/make_ideation.rs', root)))
  const docker = at('Dockerfile')
  assert.match(docker, /--example make_ideation/)
  assert.match(docker, /\/out\/apps\/ideation\.app\.clan/)
  assert.doesNotMatch(docker, /make_territories|territories\.app\.clan/, 'Territories was removed')
  assert.ok(!existsSync(new URL('crates/clan-sdk/examples/make_territories.rs', root)))
  // the image drops every example instance, so no sample board is installed for people
  assert.match(docker, /rm -f \/srv\/napkin\/seed\/\*\.example\.clan/)
})

test('every place that packs the tool apps packs Ideation', () => {
  assert.match(at('app/package.json'), /make_ideation -- public\/apps\/ideation\.app\.clan/)
  assert.match(at('app/e2e/stack.mjs'), /make_ideation', join\(seed, 'ideation\.app\.clan'\)/)
  for (const f of ['app/package.json', 'app/e2e/stack.mjs']) assert.doesNotMatch(at(f), /make_territories/, `${f} packs no Territories`)
})

test('CI and the local check both assert ideation.app.clan is in the image seed', () => {
  const ci = at('.github/workflows/ci.yml')
  assert.match(ci, /--entrypoint test napkin-web:ci -f \/srv\/napkin\/seed\/ideation\.app\.clan/)
  assert.match(ci, /--entrypoint test napkin-web:ci ! -f \/srv\/napkin\/seed\/ideation\.example\.clan/)
  assert.match(at('scripts/check.sh'), /napkin-web:check -f \/srv\/napkin\/seed\/ideation\.app\.clan/)
  for (const f of ['.github/workflows/ci.yml', 'scripts/check.sh']) assert.doesNotMatch(at(f), / -f \/srv\/napkin\/seed\/territories\.app\.clan/, `${f} expects no Territories in the seed`)
})

test('the middleware image carries Ideation\'s pipeline, schema, seed and sample', () => {
  const mw = at('server/Dockerfile')
  assert.match(mw, /COPY app\/templates\/ideation\/app\/pipeline\.yaml \.\.\/app\/templates\/ideation\/app\/pipeline\.yaml/)
  assert.match(mw, /COPY app\/templates\/ideation\/schema\.json app\/templates\/ideation\/seed\.json \.\.\/app\/templates\/ideation\//)
  assert.match(mw, /COPY app\/templates\/ideation\/example\/data\.json/)
})

test('Deck Maker and Production accept an Ideation board, and no longer a Territories document', () => {
  for (const maker of ['make_deck_maker.rs', 'make_production.rs']) {
    const src = at(`crates/clan-sdk/examples/${maker}`)
    assert.match(src, /IDEATION_APP_ID: &str = "ie\.napkin\.ideation"/, maker)
    assert.match(src, /IDEATION_APP_ID\.into\(\)/, `${maker} lists it in accepts`)
    assert.doesNotMatch(src, /TERRITORIES_APP_ID\.into\(\)/, `${maker} no longer accepts Territories`)
  }
})

test('a local walk opens Ideation: scripts/ideation-local.sh is the stack itself, with no Territories script behind it', () => {
  const walk = at('scripts/ideation-local.sh')
  assert.doesNotMatch(walk, /territories-local\.sh/)
  assert.ok(!existsSync(new URL('scripts/territories-local.sh', root)))
  assert.match(walk, /app\/dist\/apps\/ideation\.app\.clan/, 'the stack rebuilds when the Ideation app is missing')
})
