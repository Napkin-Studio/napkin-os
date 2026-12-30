// Sending part of an atlas page (a CPU-backed 2D canvas: art/atlas.ts) to its WebGL2 texture a band of rows at a
// time, one task per band, so no upload is one long task on the main thread (features/set-engine-speed.clan, F2-F3).
//
// Each band is read from the canvas as bytes (getImageData: about 1-2 ms for 2048 × 256 px on a CPU-backed canvas),
// its rows flipped into one reused buffer (the page is shown the right way up, as flipY would) and copied in with
// texSubImage2D. Before the next band goes in, the GPU must have taken the last: a full command buffer makes the main
// thread wait for the GPU process (105 ms on a busy machine), so a fence is waited for between tasks, until it is
// signalled, with a time cap so a GPU that never signals (a lost context) can't stall a build. The mip levels are made
// at the end, behind a fence of their own, so the next page's first band doesn't wait for them.
//
// The bytes are what createImageBitmap(…, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }) sent before:
// unpremultiplied RGBA as the canvas holds it. (A band cut with createImageBitmap from a GPU-backed canvas flushed
// and read the whole canvas back first: about 133 ms on the first band of every page.)
import type { Json } from '../types'

/** Rows per band: 2 MB of a 2048 px page. */
export const BAND = 256
/** How long one fence is waited for, between tasks, before the next band is sent anyway (as before the wait). */
export const FENCE_CAP_MS = 2000

export interface BandIO {
  /** A WebGL2 context (the few calls used here: getSyncParameter, fenceSync, deleteSync, flush, pixelStorei,
   *  texSubImage2D, generateMipmap, isContextLost). */
  gl: Json
  /** Bind the texture the bands go into (three's state cache: renderer.state.bindTexture). */
  bind: () => void
  /** The canvas's pixels in x, y, w × h (getImageData(…).data): unpremultiplied RGBA, top row first. */
  read: (x: number, y: number, w: number, h: number) => ArrayLike<number> & { subarray(a: number, b?: number): ArrayLike<number> }
  /** One task's pause (the page is free in between). */
  tick: () => Promise<void>
  /** True when the upload must stop now: a newer build started, a shot sent the cell whole, the texture was freed. */
  stop: () => boolean
  /** A clock in ms (performance.now by default; tests pass their own). */
  now?: () => number
}

/** Wait, a task at a time, until the GPU has passed `fence`, then delete it. False if stop() said so meanwhile; true
 *  when the fence is signalled, the context is lost (nothing to wait for) or FENCE_CAP_MS has passed. */
export async function waitFence(io: BandIO, fence: Json): Promise<boolean> {
  const { gl } = io, now = io.now || (() => performance.now()), t0 = now()
  try {
    for (;;) {
      if (io.stop()) return false
      if (gl.isContextLost?.()) return true
      const s = gl.getSyncParameter(fence, gl.SYNC_STATUS)
      if (s === gl.SIGNALED || s == null) return true   // null: the context went away under us
      if (now() - t0 >= FENCE_CAP_MS) return true
      await io.tick()
    }
  } finally { gl.deleteSync(fence) }
}

/** Send the canvas region x0..x1 × y0..y1 (canvas pixels; the canvas is H px tall) into the bound texture at the same
 *  place, flipped (canvas row y is texture row H - 1 - y), a band per task. Then, if `mips`, the mip levels are made
 *  again behind a fence. Returns false if stop() ended it (nothing more is sent; the caller decides what that means). */
export async function sendBands(io: BandIO, { x0, y0, x1, y1, H, mips }: { x0: number; y0: number; x1: number; y1: number; H: number; mips: boolean }): Promise<boolean> {
  const { gl } = io, W = x1 - x0, row = W * 4
  if (W <= 0 || y1 <= y0) return true
  const buf = new Uint8Array(row * Math.min(BAND, y1 - y0))   // one buffer for every band (texSubImage2D copies it at the call)
  let fence: Json = null
  for (let y = y0; y < y1; y += BAND) {
    const h = Math.min(BAND, y1 - y)
    if (fence && !(await waitFence(io, fence))) return false   // (waitFence deletes it)
    if (io.stop()) return false
    const src = io.read(x0, y, W, h), out = h * row === buf.length ? buf : buf.subarray(0, h * row)
    for (let r = 0; r < h; r++) out.set(src.subarray((h - 1 - r) * row, (h - r) * row) as ArrayLike<number>, r * row)
    io.bind()
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4); gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0); gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0); gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x0, H - y - h, W, h, gl.RGBA, gl.UNSIGNED_BYTE, out)
    fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush()
    await io.tick()
  }
  if (fence && !(await waitFence(io, fence))) return false
  if (io.stop()) return false
  if (mips) {
    io.bind(); gl.generateMipmap(gl.TEXTURE_2D)
    const f = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush()
    if (!(await waitFence(io, f))) return false
  }
  return true
}
