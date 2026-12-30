// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Asking where an element is, on the page or inside the tool's frame (features/guided-tours.clan):
// only clan:tour-find and clan:tour-stop go out; rects count only from the frame's own window and the latest seq,
// with the iframe's offset added; a frame that does not answer in 400 ms means "not on screen".

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { FIND_TIMEOUT_MS, Probe, boxOf, type Deps, type FrameLike } from '../src/tour/probe.ts'
import type { Rect, Target } from '../src/tour/types.ts'

function rig(opts: { frame?: boolean; page?: Rect | null } = {}) {
  const posted: { m: Record<string, unknown>; origin: string }[] = []
  const win = { postMessage: (m: unknown, origin: string) => { posted.push({ m: m as Record<string, unknown>, origin }) } }
  const frame: FrameLike | null = opts.frame === false ? null : { contentWindow: win, getBoundingClientRect: () => ({ left: 100, top: 50 }) }
  let hear: ((e: { source: unknown; data: unknown }) => void) | null = null
  let timer: (() => void) | null = null
  let tick: (() => void) | null = null
  let pageRect: Rect | null = opts.page ?? null
  const asked: { sel: readonly string[]; union: boolean }[] = []
  const deps: Deps = {
    frame: () => frame,
    listen: h => { hear = h; return () => { hear = null } },
    queryPage: (sel, union) => { asked.push({ sel, union }); return pageRect },
    after: (_ms, f) => { timer = f; return () => { timer = null } },
    every: (_ms, f) => { tick = f; return () => { tick = null } },
  }
  const probe = new Probe(deps)
  return {
    probe, posted, win, asked,
    say: (data: unknown, source: unknown = win) => hear?.({ source, data }),
    timeout: () => timer?.(),
    tick: () => tick?.(),
    movePage: (r: Rect | null) => { pageRect = r },
    listening: () => hear !== null,
  }
}
const inFrame: Target = { in: 'frame', sel: ['[data-tour="lock"]', '[data-clf-lock]'], union: true }
const seen = (xs: (Rect | null)[]) => (r: Rect | null) => { xs.push(r) }

test('a frame target posts clan:tour-find to the frame, and nothing else', () => {
  const r = rig()
  r.probe.watch(inFrame, () => {})
  assert.equal(r.posted.length, 1)
  assert.deepEqual(r.posted[0].m, { type: 'clan:tour-find', seq: 1, sel: ['[data-tour="lock"]', '[data-clf-lock]'], union: true, scroll: true })
  r.probe.stop()
  assert.deepEqual(r.posted.map(p => p.m.type), ['clan:tour-find', 'clan:tour-stop'])
  r.probe.stop()
  assert.equal(r.posted.length, 2, 'stop is said once')
})

test('the answer gets the iframe’s offset; one from another window, or an old seq, is ignored', () => {
  const r = rig()
  const got: (Rect | null)[] = []
  r.probe.watch(inFrame, seen(got))
  r.say({ type: 'clan:tour-rect', seq: 1, rect: { x: 10, y: 20, w: 30, h: 40 } }, { some: 'other window' })
  r.say({ type: 'clan:tour-rect', seq: 0, rect: { x: 1, y: 1, w: 1, h: 1 } })
  r.say({ type: 'clan:other', seq: 1 })
  assert.deepEqual(got, [])
  r.say({ type: 'clan:tour-rect', seq: 1, rect: { x: 10, y: 20, w: 30, h: 40 } })
  assert.deepEqual(got, [{ x: 110, y: 70, w: 30, h: 40 }])
  r.say({ type: 'clan:tour-rect', seq: 1, rect: { x: 12, y: 20, w: 30, h: 40 } })
  assert.deepEqual(got[1], { x: 112, y: 70, w: 30, h: 40 }, 'sent again on scroll or resize')
  r.say({ type: 'clan:tour-rect', seq: 1, rect: null })
  assert.equal(got[2], null)
})

test('a newer find makes the older one’s answers old', () => {
  const r = rig()
  const first: (Rect | null)[] = []
  const second: (Rect | null)[] = []
  r.probe.watch(inFrame, seen(first))
  r.probe.watch(inFrame, seen(second))
  assert.equal(r.posted.filter(p => p.m.type === 'clan:tour-find').map(p => p.m.seq).join(), '1,2')
  r.say({ type: 'clan:tour-rect', seq: 1, rect: { x: 1, y: 1, w: 1, h: 1 } })
  r.say({ type: 'clan:tour-rect', seq: 2, rect: { x: 2, y: 2, w: 2, h: 2 } })
  assert.deepEqual(first, [])
  assert.deepEqual(second, [{ x: 102, y: 52, w: 2, h: 2 }])
})

test('a frame that does not answer in 400 ms is not showing it: null, and a later answer still counts', () => {
  assert.equal(FIND_TIMEOUT_MS, 400)
  const r = rig()
  const got: (Rect | null)[] = []
  r.probe.watch(inFrame, seen(got))
  r.timeout()
  assert.deepEqual(got, [null])
  r.say({ type: 'clan:tour-rect', seq: 1, rect: { x: 5, y: 5, w: 5, h: 5 } })
  assert.deepEqual(got[1], { x: 105, y: 55, w: 5, h: 5 })
})

test('no frame open: null at once, and nothing is posted', () => {
  const r = rig({ frame: false })
  const got: (Rect | null)[] = []
  r.probe.watch(inFrame, seen(got))
  assert.deepEqual(got, [null])
  assert.equal(r.posted.length, 0)
})

test('a page target is read from the page itself and followed; the frame hears nothing', () => {
  const r = rig({ page: { x: 1, y: 2, w: 3, h: 4 } })
  const got: (Rect | null)[] = []
  r.probe.watch({ in: 'page', sel: ['#a', '#b'] }, seen(got))
  assert.deepEqual(got, [{ x: 1, y: 2, w: 3, h: 4 }])
  assert.deepEqual(r.asked[0], { sel: ['#a', '#b'], union: false })
  r.tick()
  assert.equal(got.length, 1, 'unchanged: not said again')
  r.movePage({ x: 9, y: 2, w: 3, h: 4 })
  r.tick()
  r.movePage(null)
  r.tick()
  assert.deepEqual(got.map(x => x?.x ?? null), [1, 9, null])
  r.probe.stop()
  assert.equal(r.posted.length, 0)
})

test('findRect answers once, with the first rect', async () => {
  const r = rig({ page: { x: 7, y: 7, w: 7, h: 7 } })
  assert.deepEqual(await r.probe.findRect({ in: 'page', sel: ['#a'] }), { x: 7, y: 7, w: 7, h: 7 })
  const f = rig()
  const p = f.probe.findRect(inFrame)
  f.say({ type: 'clan:tour-rect', seq: 1, rect: { x: 1, y: 1, w: 2, h: 2 } })
  assert.deepEqual(await p, { x: 101, y: 51, w: 2, h: 2 })
})

test('boxed together, a union is the smallest box that holds them all', () => {
  assert.deepEqual(boxOf([{ x: 10, y: 10, w: 10, h: 10 }, { x: 40, y: 5, w: 10, h: 10 }]), { x: 10, y: 5, w: 40, h: 15 })
  assert.equal(boxOf([]), null)
})
