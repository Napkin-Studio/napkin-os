// art/images.ts (features/set-engine-speed.clan, F6 for small pictures, owner 2026-12-30): a canvas under 1,024 px
// a side is copied to a CPU-backed canvas before the build, read once, a fresh copy every build; anything else is
// passed on as before. Against a stand-in canvas (the browser suites hold the pixels).
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { shrinkImages, SMALL_COPY } from '../src/art/images'
import type { Json } from '../src/types'

const made: FakeCanvas[] = []
class FakeCanvas {
  width: number; height: number; drawn: Json[] = []; reads = 0; opts: Json = null; taint = false
  constructor(w: number, h: number) { this.width = w; this.height = h; made.push(this) }
  getContext(_k: string, opts?: Json) {
    this.opts ||= opts || {}
    return {
      drawImage: (src: Json, ...a: number[]) => { this.drawn.push([src, ...a]) },
      getImageData: () => { if (this.drawn.some(([s]) => s.taint)) throw new Error('SecurityError'); this.reads++; return { data: new Uint8ClampedArray(4) } },
    }
  }
}
const g = globalThis as Json, before = g.OffscreenCanvas
beforeAll(() => { g.OffscreenCanvas = FakeCanvas })
afterAll(() => { g.OffscreenCanvas = before })

describe('small canvases are copied to a CPU-backed canvas before the build', () => {
  test('under 1,024 px: a CPU-backed copy of the same size, drawn from the source and read once; bigger ones and non-canvases as they are', async () => {
    const small = new FakeCanvas(160, 160), edge = new FakeCanvas(SMALL_COPY, 200), mid = new FakeCanvas(1500, 800), bm = { width: 100, height: 100 }
    made.length = 0
    const out = await shrinkImages({ small, edge, mid, bm })
    expect(out.small).not.toBe(small)
    expect([out.small.width, out.small.height]).toEqual([160, 160])
    expect(out.small.opts).toEqual({ willReadFrequently: true })
    expect(out.small.drawn).toEqual([[small, 0, 0]])
    expect(out.small.reads).toBe(1)
    expect(out.edge).toBe(edge); expect(out.mid).toBe(mid); expect(out.bm).toBe(bm)
    expect(made).toHaveLength(1)
  })

  test('a fresh copy every build (a canvas redrawn between builds is never stale)', async () => {
    const small = new FakeCanvas(64, 32)
    const a = await shrinkImages({ k: small }), b = await shrinkImages({ k: small })
    expect(a.k).not.toBe(b.k); expect(a.k).not.toBe(small)
  })

  test('a copy that cannot be read (a tainted canvas) is not made: the source is used as before', async () => {
    const t = new FakeCanvas(50, 50); t.taint = true
    expect((await shrinkImages({ t })).t).toBe(t)
  })
})
