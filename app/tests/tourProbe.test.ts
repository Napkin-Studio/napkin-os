// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Guided tours: the frame probe in shared/clan-fields.html (docs/contracts/clan-fields.md §7). Lifted from the
// template between its @tour-probe markers and run against a small fake page: it answers only the parent,
// takes the first visible match (or the union), says null when nothing is visible, scrolls only when asked
// and only when the box is off screen, posts again only on a change, stops on clan:tour-stop, and never
// clicks, focuses or writes.

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

function templates(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 6; i++) {
    const t = join(dir, 'templates')
    if (existsSync(join(t, 'shared', 'clan-fields.html'))) return t
    dir = dirname(dir)
  }
  throw new Error('templates not found')
}
const CLF = readFileSync(join(templates(), 'shared', 'clan-fields.html'), 'utf8')
const PROBE = CLF.slice(CLF.indexOf('// @tour-probe-begin'), CLF.indexOf('// @tour-probe-end'))

interface Msg { type: string; seq?: number; rect?: { x: number; y: number; w: number; h: number } | null }
interface Ev { data: unknown; source: unknown }
interface Box { left: number; top: number; right: number; bottom: number }
class FakeEl {
  calls: string[] = []
  attrs: Record<string, string> = {}
  parentNode: FakeEl | null = null
  nodeType = 1
  constructor(public nodeName: string, public box: Box | null, parent: FakeEl | null = null, public open = true) { this.parentNode = parent }
  getClientRects() { return this.box ? [this.box] : [] }
  getBoundingClientRect() { const b = this.box || { left: 0, top: 0, right: 0, bottom: 0 }; return { ...b, width: b.right - b.left, height: b.bottom - b.top } }
  hasAttribute(k: string) { return k in this.attrs }
  scrollIntoView(o: unknown) { this.calls.push('scroll:' + JSON.stringify(o)); if (this.onScroll) this.onScroll() }
  onScroll: (() => void) | null = null
  click() { this.calls.push('click') }
  focus() { this.calls.push('focus') }
  setAttribute() { this.calls.push('write') }
}

function page(map: Record<string, FakeEl[]>, reduced = false) {
  const posted: Msg[] = []
  const handlers: Record<string, ((e: Ev) => void)[]> = {}
  const parent = { postMessage: (m: unknown) => posted.push(JSON.parse(JSON.stringify(m))) }
  const rafs: (() => void)[] = []
  class FakeMO { static last: FakeMO | null = null; disconnected = false; constructor(public cb: () => void) { FakeMO.last = this } observe() {} disconnect() { this.disconnected = true } }
  const win: Record<string, unknown> = {
    parent, innerWidth: 1000, innerHeight: 600,
    addEventListener: (t: string, h: (e: Ev) => void) => { (handlers[t] ||= []).push(h) },
  }
  const doc: Record<string, unknown> = {
    body: {}, documentElement: { clientWidth: 1000, clientHeight: 600 },
    querySelectorAll: (s: string) => { if (s === 'bad(') throw new Error('bad selector'); return map[s] || [] },
  }
  const ctx: Record<string, unknown> = {
    window: win, document: doc, JSON, Math, Array, Infinity,
    toShell: (m: unknown) => parent.postMessage(m), calm: () => reduced,
    requestAnimationFrame: (f: () => void) => { rafs.push(f); return rafs.length },
    cancelAnimationFrame: () => { rafs.length = 0 },
    MutationObserver: FakeMO,
  }
  vm.runInNewContext(PROBE, ctx)
  const send = (data: unknown, source: unknown = parent) => (handlers.message || []).forEach(h => h({ data, source }))
  const find = (o: Record<string, unknown> = {}) => send({ type: 'clan:tour-find', seq: 1, sel: ['.a'], union: false, scroll: false, ...o })
  const frame = () => { const f = rafs.splice(0); f.forEach(x => x()) }
  return { posted, send, find, frame, handlers, rafs, win, get observer() { return FakeMO.last } }
}
const box = (l: number, t: number, r: number, b: number): Box => ({ left: l, top: t, right: r, bottom: b })
const rects = (p: { posted: Msg[] }) => p.posted.filter((m: Msg) => m.type === 'clan:tour-rect')

test('the probe is found in the template', () => {
  assert.ok(PROBE.includes('clan:tour-find') && PROBE.length > 500)
})

test('answers a find with the first visible match, in frame pixels', () => {
  const hidden = new FakeEl('DIV', null), a = new FakeEl('DIV', box(10, 20, 110, 70)), b = new FakeEl('DIV', box(0, 0, 5, 5))
  const p = page({ '.a': [hidden, a, b] }); p.find()
  assert.deepEqual(rects(p), [{ type: 'clan:tour-rect', seq: 1, rect: { x: 10, y: 20, w: 100, h: 50 } }])
})

test('tries selectors in order; a bad selector is skipped', () => {
  const second = new FakeEl('DIV', box(1, 2, 3, 4)), first = new FakeEl('DIV', box(50, 50, 80, 90))
  const p = page({ '.b': [second], '.a': [first] }); p.find({ sel: ['bad(', '.none', '.a', '.b'] })
  assert.deepEqual(rects(p)[0].rect, { x: 50, y: 50, w: 30, h: 40 })
})

test('union boxes every visible match', () => {
  const p = page({ '.a': [new FakeEl('DIV', box(10, 10, 20, 20)), new FakeEl('DIV', null), new FakeEl('DIV', box(100, 50, 130, 90))], '.c': [new FakeEl('DIV', box(0, 5, 4, 8))] })
  p.find({ sel: ['.a', '.c'], union: true })
  assert.deepEqual(rects(p)[0].rect, { x: 0, y: 5, w: 130, h: 85 })
})

test('null when nothing matches, or the match is hidden, zero-sized or in a closed details', () => {
  const p0 = page({}); p0.find(); assert.equal(rects(p0)[0].rect, null)
  const hid = new FakeEl('DIV', box(0, 0, 10, 10)); hid.attrs.hidden = ''
  const inner = new FakeEl('DIV', box(0, 0, 10, 10)), outer = new FakeEl('DIV', box(0, 0, 10, 10)); inner.parentNode = hid
  const flat = new FakeEl('DIV', box(5, 5, 5, 20))
  const closed = new FakeEl('DETAILS', box(0, 0, 50, 50), null, false), body = new FakeEl('DIV', box(0, 0, 10, 10), closed)
  const summary = new FakeEl('SUMMARY', box(0, 0, 10, 10), closed)
  for (const el of [hid, inner, flat, body]) { const p = page({ '.a': [el] }); p.find(); assert.equal(rects(p)[0].rect, null) }
  const ps = page({ '.a': [summary] }); ps.find(); assert.ok(rects(ps)[0].rect)
  void outer
})

test('hears only its parent window', () => {
  const p = page({ '.a': [new FakeEl('DIV', box(0, 0, 10, 10))] })
  p.send({ type: 'clan:tour-find', seq: 1, sel: ['.a'], union: false, scroll: false }, {})
  p.send({ type: 'clan:tour-find', seq: 1, sel: ['.a'], union: false, scroll: false }, null)
  assert.equal(p.posted.length, 0)
})

test('ignores a find that is malformed', () => {
  const p = page({ '.a': [new FakeEl('DIV', box(0, 0, 10, 10))] })
  p.send({ type: 'clan:tour-find', seq: '1', sel: ['.a'] }); p.send({ type: 'clan:tour-find', seq: 1, sel: '.a' }); p.send(null)
  assert.equal(p.posted.length, 0)
})

test('scrolls only when asked and only when the box is off screen', () => {
  const on = new FakeEl('DIV', box(10, 10, 60, 60)), off = new FakeEl('DIV', box(10, 900, 60, 960))
  const p1 = page({ '.a': [off] }); p1.find({ scroll: false }); assert.deepEqual(off.calls, [])
  const p2 = page({ '.a': [on] }); p2.find({ scroll: true }); assert.deepEqual(on.calls, [])
  const p3 = page({ '.a': [off] }, false); off.onScroll = () => { off.box = box(10, 270, 60, 330) }; p3.find({ scroll: true })
  assert.deepEqual(off.calls, ['scroll:' + JSON.stringify({ block: 'center', inline: 'nearest', behavior: 'smooth' })])
  assert.equal(rects(p3)[0].rect!.y, 270, 'the box posted is the one after the scroll')
  const off2 = new FakeEl('DIV', box(10, 900, 60, 960)), p4 = page({ '.a': [off2] }, true); p4.find({ scroll: true })
  assert.match(off2.calls[0], /"behavior":"auto"/)
})

test('posts again only when the box changes, and stops on clan:tour-stop', () => {
  const el = new FakeEl('DIV', box(10, 10, 60, 60)), p = page({ '.a': [el] }); p.find()
  assert.equal(rects(p).length, 1)
  p.observer!.cb(); p.frame(); assert.equal(rects(p).length, 1, 'no change, no post')
  el.box = box(10, 30, 60, 80); p.observer!.cb(); p.observer!.cb(); p.frame()
  assert.equal(rects(p).length, 2); assert.equal(rects(p)[1].rect!.y, 30)
  el.box = null; p.handlers.scroll[0]({}); p.frame(); assert.equal(rects(p)[2].rect, null)
  p.send({ type: 'clan:tour-stop' }); assert.equal(p.observer!.disconnected, true)
  el.box = box(0, 0, 9, 9); p.handlers.resize[0]({}); p.frame(); assert.equal(rects(p).length, 3, 'stopped')
})

test('a newer find replaces the one before', () => {
  const a = new FakeEl('DIV', box(0, 0, 10, 10)), b = new FakeEl('DIV', box(20, 20, 40, 40)), p = page({ '.a': [a], '.b': [b] })
  p.find({ seq: 1 }); p.find({ seq: 2, sel: ['.b'] })
  assert.equal(p.observer!.disconnected, false)
  assert.deepEqual(rects(p).map(m => m.seq), [1, 2])
  b.box = box(20, 25, 40, 45); p.observer!.cb(); p.frame()
  assert.deepEqual(rects(p)[2], { type: 'clan:tour-rect', seq: 2, rect: { x: 20, y: 25, w: 20, h: 20 } })
})

test('never clicks, focuses or writes', () => {
  const el = new FakeEl('DIV', box(0, 0, 10, 10)), p = page({ '.a': [el] }); p.find({ scroll: true }); p.frame()
  assert.deepEqual(el.calls, [])
})
