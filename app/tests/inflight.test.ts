// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// At most one read of a kind in flight (features/phase-0b-gens.clan).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { coalesced } from '../src/shell/inflight.ts'

function gate() {
  let open!: () => void
  const p = new Promise<void>(r => { open = r })
  return { p, open }
}

test('one read runs at a time, with one follow-up shared by every call made meanwhile', async () => {
  const owner = {}
  let calls = 0
  const first = gate()
  const ask = async () => { calls += 1; if (calls === 1) await first.p; return calls }
  const a = coalesced(owner, 'x', ask)
  const b = coalesced(owner, 'x', ask)
  const c = coalesced(owner, 'x', ask)
  assert.equal(calls, 1)
  first.open()
  assert.equal(await a, 1)
  assert.equal(await b, 2)
  assert.equal(await c, 2)
  assert.equal(calls, 2)
  // Afterwards a call starts a fresh read.
  assert.equal(await coalesced(owner, 'x', ask), 3)
})

test('reads of different kinds and owners stay apart', async () => {
  let calls = 0
  const ask = async () => ++calls
  await Promise.all([coalesced({}, 'x', ask), coalesced({}, 'x', ask)])
  const o = {}
  await Promise.all([coalesced(o, 'x', ask), coalesced(o, 'y', ask)])
  assert.equal(calls, 4)
})

test('a failed read lets the follow-up run', async () => {
  const owner = {}
  let calls = 0
  const ask = async () => { calls += 1; if (calls === 1) throw new Error('blip'); return calls }
  const a = coalesced(owner, 'x', ask)
  const b = coalesced(owner, 'x', ask)
  await assert.rejects(a, /blip/)
  assert.equal(await b, 2)
})
