// render/bands.ts (features/set-engine-speed.clan, F2-F3): an atlas page goes to its texture a band of rows per
// task, as bytes, flipped, each band after the GPU took the last (a fence waited for between tasks, capped), and the
// mip levels behind a fence of their own. Here against a stand-in WebGL2 context; the real one is the browser probe.
import { describe, expect, test } from 'vitest'
import { BAND, FENCE_CAP_MS, sendBands } from '../src/render/bands'
import type { BandIO } from '../src/render/bands'
import type { Json } from '../src/types'

const SIGNALED = 0x9119, UNSIGNALED = 0x9118

/** A stand-in GL that logs every call; each fence signals after `waits` polls (Infinity: never). */
function fakeGL(waits = 0) {
  const log: Json[] = []
  let polls = 0
  const gl: Json = {
    SIGNALED, SYNC_STATUS: 0x9114, SYNC_GPU_COMMANDS_COMPLETE: 0x9117, TEXTURE_2D: 0x0de1, RGBA: 0x1908, UNSIGNED_BYTE: 0x1401, NONE: 0,
    UNPACK_FLIP_Y_WEBGL: 1, UNPACK_PREMULTIPLY_ALPHA_WEBGL: 2, UNPACK_COLORSPACE_CONVERSION_WEBGL: 3, UNPACK_ALIGNMENT: 4, UNPACK_ROW_LENGTH: 5, UNPACK_SKIP_PIXELS: 6, UNPACK_SKIP_ROWS: 7,
    pixelStorei: () => {},
    texSubImage2D: (_t: number, _l: number, x: number, y: number, w: number, h: number, _f: number, _ty: number, data: Uint8Array) => log.push(['tex', x, y, w, h, Array.from(data.subarray(0, w * h * 4))]),
    fenceSync: () => { polls = 0; log.push(['fence']); return { id: log.length } },
    getSyncParameter: () => (++polls > waits ? SIGNALED : UNSIGNALED),
    deleteSync: () => log.push(['delete']),
    flush: () => {},
    generateMipmap: () => log.push(['mips']),
    isContextLost: () => false,
  }
  return { gl, log, polls: () => polls }
}

/** A canvas of w × h px whose pixel (x, y) is [x, y, 0, 255] (mod 256, so a row's place shows in its bytes). */
function canvas(w: number, h: number) {
  return (x0: number, y0: number, W: number, H: number) => {
    const d = new Uint8ClampedArray(W * H * 4)
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) d.set([(x0 + x) & 255, (y0 + y) & 255, 0, 255], (y * W + x) * 4)
    expect(x0 + W).toBeLessThanOrEqual(w); expect(y0 + H).toBeLessThanOrEqual(h)
    return d
  }
}

function io(gl: Json, read: BandIO['read'], over: Partial<BandIO> = {}): BandIO & { ticks: number } {
  const o: Json = { gl, read, bind: () => {}, stop: () => false, ticks: 0 }
  o.tick = async () => { o.ticks++ }
  return Object.assign(o, over)
}

describe('an atlas page goes up a band of rows per task', () => {
  test('bands in order, each flipped into its texture rows, with a tick after each', async () => {
    const { gl, log } = fakeGL(), H = BAND * 2 + 10, o = io(gl, canvas(4, H))
    expect(await sendBands(o, { x0: 0, y0: 0, x1: 4, y1: H, H, mips: false })).toBe(true)
    const tex = log.filter((l) => l[0] === 'tex')
    // canvas rows 0..255 are texture rows H-256..H-1; the last band (10 rows) is texture rows 0..9
    expect(tex.map((t) => [t[1], t[2], t[3], t[4]])).toEqual([[0, H - BAND, 4, BAND], [0, H - 2 * BAND, 4, BAND], [0, 0, 4, 10]])
    for (const [, , ty, w, h, bytes] of tex) {
      // texture row ty + r holds canvas row H - 1 - (ty + r): the first bytes of the band are its bottom canvas row
      for (let r = 0; r < h; r++) expect(bytes[(r * w) * 4 + 1]).toBe((H - 1 - (ty + r)) & 255)
    }
    expect(o.ticks).toBeGreaterThanOrEqual(3)
    expect(log.filter((l) => l[0] === 'mips')).toHaveLength(0)
  })

  test('a cell: only its columns and rows, at the same place on the texture', async () => {
    const { gl, log } = fakeGL(), o = io(gl, canvas(64, 64))
    await sendBands(o, { x0: 8, y0: 20, x1: 24, y1: 30, H: 64, mips: false })
    const [t] = log.filter((l) => l[0] === 'tex')
    expect([t[1], t[2], t[3], t[4]]).toEqual([8, 64 - 30, 16, 10])
    expect(t[5][0]).toBe(8); expect(t[5][1]).toBe(29)   // first pixel: the cell's left column, its bottom row
  })

  test('each band waits, a task at a time, until the GPU took the last; the mip levels have a fence of their own', async () => {
    const { gl, log } = fakeGL(3), H = BAND * 3, o = io(gl, canvas(2, H))
    expect(await sendBands(o, { x0: 0, y0: 0, x1: 2, y1: H, H, mips: true })).toBe(true)
    const kinds = log.map((l) => l[0])
    // tex, fence, (wait) delete, tex, fence, delete, tex, fence, delete, mips, fence, delete
    expect(kinds).toEqual(['tex', 'fence', 'delete', 'tex', 'fence', 'delete', 'tex', 'fence', 'delete', 'mips', 'fence', 'delete'])
    // 3 bands + 4 fences waited (3 polls unsignalled each, a tick between polls)
    expect(o.ticks).toBeGreaterThanOrEqual(3 + 4 * 3)
  })

  test('a fence that never signals (a lost or stuck GPU) is given up after the time cap, and the upload goes on', async () => {
    const { gl, log } = fakeGL(Infinity), H = BAND * 2
    let t = 0
    const o = io(gl, canvas(2, H), { now: () => t }); o.tick = async () => { o.ticks++; t += 100 }
    expect(await sendBands(o, { x0: 0, y0: 0, x1: 2, y1: H, H, mips: true })).toBe(true)
    expect(log.filter((l) => l[0] === 'tex')).toHaveLength(2)
    expect(log.filter((l) => l[0] === 'mips')).toHaveLength(1)
    // every fence deleted; each waited about FENCE_CAP_MS / 100 ticks, never forever
    expect(log.filter((l) => l[0] === 'fence').length).toBe(log.filter((l) => l[0] === 'delete').length)
    expect(o.ticks).toBeLessThan(3 * (FENCE_CAP_MS / 100 + 2) + 4)
  })

  test('a lost context ends the wait at once', async () => {
    const { gl, log } = fakeGL(Infinity); gl.isContextLost = () => true
    const o = io(gl, canvas(2, BAND * 2))
    expect(await sendBands(o, { x0: 0, y0: 0, x1: 2, y1: BAND * 2, H: BAND * 2, mips: false })).toBe(true)
    expect(log.filter((l) => l[0] === 'tex')).toHaveLength(2)
  })

  test('stop() (a newer build, a shot that sent the cell whole, a freed texture) ends it mid-wait; nothing more is sent', async () => {
    const { gl, log } = fakeGL(5); let n = 0
    const o = io(gl, canvas(2, BAND * 4), { stop: () => ++n > 4 })
    expect(await sendBands(o, { x0: 0, y0: 0, x1: 2, y1: BAND * 4, H: BAND * 4, mips: true })).toBe(false)
    expect(log.filter((l) => l[0] === 'tex')).toHaveLength(1)
    expect(log.filter((l) => l[0] === 'mips')).toHaveLength(0)
    expect(log.filter((l) => l[0] === 'fence').length).toBe(log.filter((l) => l[0] === 'delete').length)
  })

  test('an empty region sends nothing', async () => {
    const { gl, log } = fakeGL()
    expect(await sendBands(io(gl, canvas(2, 2)), { x0: 1, y0: 0, x1: 1, y1: 2, H: 2, mips: true })).toBe(true)
    expect(log).toEqual([])
  })
})
