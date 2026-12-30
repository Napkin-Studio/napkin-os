// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The web fetch shim on a page cached for every token (napkin-host Reach::Relative, features/slim-raw-copy.clan): the page's clan:// bases
// are `.`, the shim's base is empty, and the shim reads the token URL from the frame's own address. After a stale token is renewed, a
// call built from `./x` must go to the new token, not keep hitting the old path.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

function appRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  while (!existsSync(join(dir, 'src', 'shell', 'bridge'))) dir = dirname(dir)
  return dir
}
const src = readFileSync(join(appRoot(), 'src/shell/bridge/webShim.js'), 'utf8').replace(/^(\/\/[^\n]*\n)+/, '')

type Reply = { status: number, body?: unknown }

// A frame at `href` whose shim was composed with `base` ("" for the relative page). `dead` names token URLs the server refuses;
// the shell answers `clan:token?` with `renewed`.
function frame(href: string, base: string, dead: string[], renewed: string) {
  const calls: string[] = []
  const asked: unknown[] = []
  const listeners: ((e: unknown) => void)[] = []
  const parent = {
    postMessage(m: unknown) {
      asked.push(m)
      queueMicrotask(() => listeners.slice().forEach(l => l({ source: parent, data: { type: 'clan:token', origin: renewed } })))
    },
  }
  const fetch = (url: string): Promise<unknown> => {
    calls.push(url)
    const reply: Reply = dead.some(d => url.indexOf(d + '/') === 0) ? { status: 403, body: { code: 'sandbox_token' } } : { status: 200 }
    return Promise.resolve({ status: reply.status, clone: () => ({ json: () => Promise.resolve(reply.body ?? {}) }) })
  }
  const win: Record<string, unknown> = {
    fetch, parent,
    __CLAN__: { assets: { logo: '/assets/logo.png' } },
    addEventListener: (_: string, l: (e: unknown) => void) => listeners.push(l),
    removeEventListener: (_: string, l: (e: unknown) => void) => listeners.splice(listeners.indexOf(l), 1),
  }
  new Function('window', 'location', 'setTimeout', 'clearTimeout', src.replace('"__CLAN_ORIGIN__"', JSON.stringify(base)))(
    win, { href }, () => 0, () => {})
  return { calls, asked, win, fetch: win.fetch as (u: string) => Promise<{ status: number }> }
}

test('a relative page takes its base from its own address', async () => {
  const f = frame('https://napkin.test/s/tokA/document?v=3&theme=dark#x', '', [], '')
  await f.fetch('./data')
  await f.fetch('clan://localhost/patch-data')
  await f.fetch('http://clan.localhost/assets/a.png')
  await f.fetch('https://fonts.example/x.css')
  assert.deepEqual(f.calls, [
    'https://napkin.test/s/tokA/data',
    'https://napkin.test/s/tokA/patch-data',
    'https://napkin.test/s/tokA/assets/a.png',
    'https://fonts.example/x.css',
  ])
  assert.equal((f.win.__CLAN__ as { assets: Record<string, string> }).assets.logo, 'https://napkin.test/s/tokA/assets/logo.png')
})

test('after a stale token, a ./ call goes to the new token, then and later', async () => {
  const f = frame('https://napkin.test/s/tokA/document?v=3', '', ['https://napkin.test/s/tokA'], 'https://napkin.test/s/tokB')
  const r = await f.fetch('./data')
  assert.equal(r.status, 200)
  assert.equal(f.asked.length, 1, 'asked the shell once')
  await f.fetch('./data')
  assert.deepEqual(f.calls, [
    'https://napkin.test/s/tokA/data',
    'https://napkin.test/s/tokB/data',
    'https://napkin.test/s/tokB/data',
  ])
})

test('the origin page keeps the base it was given', async () => {
  const f = frame('https://napkin.test/s/tokA/document', 'https://napkin.test/s/tokA', ['https://napkin.test/s/tokA'], 'https://napkin.test/s/tokB')
  await f.fetch('clan://localhost/data')
  await f.fetch('https://napkin.test/s/tokA/data')
  await f.fetch('./data')
  assert.deepEqual(f.calls, [
    'https://napkin.test/s/tokA/data',
    'https://napkin.test/s/tokB/data',
    'https://napkin.test/s/tokB/data',
    'https://napkin.test/s/tokB/data',
  ])
})
