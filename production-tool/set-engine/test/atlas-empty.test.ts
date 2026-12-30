// art/atlas.ts (features/set-engine-speed.clan, F5): a picture's transparency check reads each source once per
// atlas (one build), however many surfaces show it; a new atlas, and a replace, read it again. Against a stand-in
// canvas (the real one is in the browser suites); the check's own answer is held by the frozen rounds.
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { Atlas } from '../src/art/atlas'
import type { Json } from '../src/types'

let reads = 0
class FakeCanvas {
  width: number; height: number; ctx: Json
  constructor(w: number, h: number) {
    this.width = w; this.height = h
    const props: Json = {}
    this.ctx = new Proxy(props, {
      get: (o, k) => k === 'getImageData' ? (_x: number, _y: number, w2: number, h2: number) => { reads++; return { data: new Uint8ClampedArray(w2 * h2 * 4).fill(255) } }
        : k === 'measureText' ? () => ({ width: 10 }) : k in o ? o[k as string] : () => {},
      set: (o, k, v) => { o[k as string] = v; return true },
    })
  }
  getContext() { return this.ctx }
}
const g = globalThis as Json, before = g.OffscreenCanvas
beforeAll(() => { g.OffscreenCanvas = FakeCanvas })
afterAll(() => { g.OffscreenCanvas = before })

describe('a picture is read for transparency once per atlas', () => {
  test('one source on three surfaces: one read; a new atlas reads it again; a replace reads its art afresh', () => {
    const src = { width: 800, height: 450 }
    const a = new Atlas()
    reads = 0
    for (const id of ['w1.face', 'w2.face', 'w3.face']) expect(a.image(id, src, 4, 2.25)).toBeTruthy()
    expect(reads).toBe(1)
    expect(a.issues.filter((i) => i.check === 'artwork_empty')).toEqual([])
    const b = new Atlas(); b.image('w1.face', src, 4, 2.25)
    expect(reads).toBe(2)
    const r = a.replace('w1.face', src) as Json
    expect(r.ok).toBe(true)
    expect(reads).toBe(3)
  })

  test('a transparent picture is still said on every surface that shows it', () => {
    const src = { width: 300, height: 300 }
    const a = new Atlas(); reads = 0
    const prev = FakeCanvas.prototype.getContext
    FakeCanvas.prototype.getContext = function (this: FakeCanvas) { const c = prev.call(this); return new Proxy(c, { get: (o, k) => k === 'getImageData' ? (_x: number, _y: number, w: number, h: number) => { reads++; return { data: new Uint8ClampedArray(w * h * 4) } } : o[k as string] }) }
    try {
      a.image('x1.face', src, 2, 2); a.image('x2.face', src, 2, 2)
      expect(reads).toBe(1)
      expect(a.issues.filter((i) => i.check === 'artwork_empty').map((i) => i.id)).toEqual(['x1.face', 'x2.face'])
    } finally { FakeCanvas.prototype.getContext = prev }
  })
})
