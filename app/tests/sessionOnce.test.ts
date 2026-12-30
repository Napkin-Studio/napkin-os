// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// `/api/session`, asked once per page (host/session.ts; features/doc-open-speed.clan):
// the sign-in gate, the dogfood gate and the web host share one answer; one
// that is not a session (401 before sign-in, offline) is not kept.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { beforeEach, test } from 'node:test'

import { forgetSession, sessionReply } from '../src/host/session.ts'
import { productionOn, signedInUser } from '../src/host/http.ts'
import { loadDogfood } from '../src/dogfood/recorder.ts'

let asked = 0
function serve(reply: () => Response | Promise<Response>) {
  asked = 0
  globalThis.fetch = (async (input: string | URL) => {
    if (String(input) === '/api/session') { asked++; return reply() }
    throw new Error(`unexpected ${String(input)}`)
  }) as typeof fetch
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

beforeEach(() => forgetSession())

test('the gates and the web host share one /api/session request', async () => {
  serve(() => json({ tenant: 'T', sandbox_origin: null, quota: { used: 0, cap: 40 }, user: { username: 'ana@agency', agency: 'agency' }, production: true, dogfood: false }))
  const [gate, user, prod, dog] = await Promise.all([sessionReply(), signedInUser(), productionOn(), loadDogfood()])
  assert.equal(gate.status, 200)
  assert.equal(user?.username, 'ana@agency')
  assert.equal(prod, true)
  assert.equal(dog.on, false)
  // and later readers get the same answer without asking again
  assert.equal((await signedInUser())?.username, 'ana@agency')
  assert.equal(asked, 1)
})

test('a 401 before sign-in reaches the gate with its body, and is not kept', async () => {
  serve(() => json({ signin: true, password: false }, 401))
  const r = await sessionReply()
  assert.equal(r.status, 401)
  assert.deepEqual(r.body, { signin: true, password: false })
  assert.equal(await signedInUser(), null, 'the host reads no one from a refusal')
  assert.equal(asked, 2, 'the refusal was let go, so the host asked again')
})

test('offline, the page asks again once it is back', async () => {
  serve(() => Promise.reject(new TypeError('offline')))
  await assert.rejects(sessionReply())
  assert.equal(await signedInUser(), null)
  serve(() => json({ tenant: 'T', sandbox_origin: null, quota: { used: 0, cap: 40 } }))
  assert.equal((await sessionReply()).status, 200)
  assert.equal(asked, 1)
})

test('a body that is not JSON is no session', async () => {
  serve(() => new Response('<html>', { status: 200 }))
  const r = await sessionReply()
  assert.equal(r.body, undefined)
  assert.equal(await signedInUser(), null)
  assert.equal(asked, 2)
})

test('nothing else in the shell asks /api/session for itself', () => {
  for (const f of ['src/host/http.ts', 'src/shell/SignIn.tsx', 'src/dogfood/recorder.ts', 'src/shell/brand/brandApi.ts']) {
    const s = readFileSync(f, 'utf8')
    assert.doesNotMatch(s, /fetch\('\/api\/session'/, f)
    assert.match(s, /sessionReply\(\)/, f)
  }
})
