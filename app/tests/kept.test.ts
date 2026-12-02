// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// What an app page asks to have back after a reload (an unsent edit, a hint
// already seen) is kept by the shell, per person and per tool: the page says
// `clan:keep {key, value}`, the shell stores it and posts `clan:kept {kept}` on
// every load. The frame is sandboxed; its own storage throws.

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { keepFrom, keptKey, keptMessage, MAX_KEY, MAX_KEYS, MAX_VALUE, readKept, writeKept } from '../src/shell/kept.ts'

function memory() {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, m }
}

test('what a page keeps is per person and per tool, and a null drops the key', () => {
  const s = memory()
  const sam = keptKey('Sam@WK', 'ie.napkin.brief-maker')
  assert.equal(sam, keptKey('sam@wk', 'ie.napkin.brief-maker'), 'the account name as the server records it')
  assert.deepEqual(readKept(sam, s), {}, 'nothing until the page asks')
  writeKept(sam, 'napkin.brief.draft:doc_1:background', '{"text":"Half-typed"}', s)
  writeKept(sam, 'napkin.brief.hinted', '1', s)
  assert.deepEqual(readKept(sam, s), { 'napkin.brief.draft:doc_1:background': '{"text":"Half-typed"}', 'napkin.brief.hinted': '1' })
  assert.deepEqual(readKept(keptKey('sam@wk', 'ie.napkin.campaign-research'), s), {}, 'another tool: its own')
  assert.deepEqual(readKept(keptKey('tia@tbwa', 'ie.napkin.brief-maker'), s), {}, 'another person: their own')
  writeKept(sam, 'napkin.brief.draft:doc_1:background', null, s)
  assert.deepEqual(readKept(sam, s), { 'napkin.brief.hinted': '1' })
})

test('the newest keys stay: an old unsent edit never fills the store', () => {
  const s = memory(), at = keptKey('sam@wk', 'brief')
  for (let i = 0; i < MAX_KEYS + 3; i++) writeKept(at, `k${i}`, String(i), s)
  const kept = readKept(at, s)
  assert.equal(Object.keys(kept).length, MAX_KEYS)
  assert.ok(!('k0' in kept) && !('k2' in kept), 'the oldest went')
  assert.equal(kept[`k${MAX_KEYS + 2}`], String(MAX_KEYS + 2))
  // writing a key again makes it the newest
  writeKept(at, 'k3', 'again', s)
  writeKept(at, 'new', 'x', s)
  assert.equal(readKept(at, s).k3, 'again')
  assert.ok(!('k4' in readKept(at, s)))
})

test('storage that refuses, or holds something else, keeps nothing and throws nothing', () => {
  const bad = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') } }
  assert.deepEqual(readKept('k', bad), {})
  assert.doesNotThrow(() => writeKept('k', 'a', 'b', bad))
  assert.deepEqual(readKept('k', null), {})
  assert.doesNotThrow(() => writeKept('k', 'a', 'b', null))
  for (const junk of ['not json', '[1,2]', '"words"', 'null']) {
    const s = memory()
    s.m.set('k', junk)
    assert.deepEqual(readKept('k', s), {}, junk)
  }
  const mixed = memory()
  mixed.m.set('k', '{"a":"1","b":2,"c":null}')
  assert.deepEqual(readKept('k', mixed), { a: '1' }, 'only strings come back')
})

test('only a well-formed clan:keep is heard; what the page hears on load', () => {
  assert.deepEqual(keepFrom({ type: 'clan:keep', key: 'a', value: 'b' }), { key: 'a', value: 'b' })
  assert.deepEqual(keepFrom({ type: 'clan:keep', key: 'a', value: null }), { key: 'a', value: null })
  assert.equal(keepFrom({ type: 'clan:keep', key: '', value: 'b' }), null)
  assert.equal(keepFrom({ type: 'clan:keep', key: 'a' }), null, 'no value is not a drop')
  assert.equal(keepFrom({ type: 'clan:keep', key: 'a', value: 7 }), null)
  assert.equal(keepFrom({ type: 'clan:keep', key: 'k'.repeat(MAX_KEY + 1), value: 'b' }), null, 'a key too long')
  assert.equal(keepFrom({ type: 'clan:keep', key: 'a', value: 'v'.repeat(MAX_VALUE + 1) }), null, 'a value too long')
  assert.deepEqual(keepFrom({ type: 'clan:keep', key: 'a', value: 'v'.repeat(MAX_VALUE) }), { key: 'a', value: 'v'.repeat(MAX_VALUE) })
  assert.equal(keepFrom({ type: 'clan:booth', open: false }), null)
  assert.equal(keepFrom(null), null)
  assert.deepEqual(keptMessage({ a: '1' }), { type: 'clan:kept', kept: { a: '1' } })
})

test('the shell posts what it kept on every load and stores what the page says', () => {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 6 && !existsSync(join(dir, 'src', 'shell')); i++) dir = dirname(dir)
  const rt = readFileSync(join(dir, 'src', 'shell', 'AppRuntime.tsx'), 'utf8')
  const onLoad = rt.slice(rt.indexOf('onLoad={() => {'))
  assert.match(onLoad.slice(0, onLoad.indexOf('}}')), /postKept\(\)/, 'posted on load')
  assert.match(rt, /keptKey\(person, manifest\.app\?\.app_id\)/, 'keyed by person and tool')
  assert.match(rt, /const keep = keepFrom\(e\.data\)\s*\n\s*if \(keep\) writeKept\(keptRef\.current, keep\.key, keep\.value\)/, 'stored when the page says')
  // only our own frame is heard
  const at = rt.indexOf('const keep = keepFrom(e.data)')
  assert.match(rt.slice(rt.lastIndexOf('const onMessage', at), at), /e\.source !== iframeRef\.current\.contentWindow\) return/)
})
