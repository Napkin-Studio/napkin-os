// Images bigger than any atlas cell can use, shrunk without blocking the page (shared by the build and by
// Atlas.replace). Ported from the prototype's images.js. A canvas is made with document when there is one, else
// OffscreenCanvas (a worker).
import type { Json } from '../types'

/** A picture the atlas can draw: an <img>, a canvas, an ImageBitmap… (anything with a width and a height). */
export type Src = Json

const yieldToMain = (): Promise<void> => new Promise((res) => { if (typeof MessageChannel !== 'undefined') { const ch = new MessageChannel(); ch.port1.onmessage = () => res(); ch.port2.postMessage(0) } else setTimeout(res, 0) })

/** A new canvas of w × h px: a DOM canvas in a page, an OffscreenCanvas in a worker. */
export function newCanvas(w: number, h: number): Json {
  if (typeof document !== 'undefined') { const c = document.createElement('canvas'); c.width = w; c.height = h; return c }
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h)
  throw new Error('no canvas here: art needs a page or a worker with OffscreenCanvas')
}

/** Files bigger than any cell can use (a cell is ≤ 2016 px) are shrunk to 2048 px once per file. A file (Blob) is
 *  decoded and shrunk off the main thread; a canvas or image already in the page is shrunk a strip of rows at a
 *  time with the page free between strips (scaling a 16 k² image in one go blocks it for a second).
 *  The shrunk copy remembers its source size, so the resolution checks still judge the real file. */
export const MAX_SRC = 2048   // 4096 until 2026-12-30: one drawImage of a 4096 px picture into its cell was 445-1390 ms
const shrunk = new WeakMap<object, Src>()
/** A source's pixel size: an <img> by its file (naturalWidth), never by its width/height attributes. */
export const srcSize = (src: Src): [number, number] => typeof HTMLImageElement !== 'undefined' && src instanceof HTMLImageElement ? [src.naturalWidth, src.naturalHeight] : [src?.width, src?.height]
/** Why a source can't be drawn at all (null if it can): no picture, an image that hasn't loaded or is broken, a
 *  file that isn't a picture, or a size of 0 or not a number. Checked before any shrinking or drawing. */
export function unreadable(src: Src): string | null {
  if (!src || typeof src !== 'object') return 'there is no picture'
  if (src.__unreadable) return src.__unreadable
  if (typeof HTMLImageElement !== 'undefined' && src instanceof HTMLImageElement && (!src.complete || !src.naturalWidth)) return 'the picture has not loaded or is broken'
  const [w, h] = srcSize(src)
  if (!(Number.isFinite(w) && Number.isFinite(h)) || w < 1 || h < 1) return `it is ${Number.isFinite(w) ? w : '?'} × ${Number.isFinite(h) ? h : '?'} px`
  return null
}
/** What stands in for a map entry that can't be read (a file that isn't a picture): every surface using it reports
 *  artwork_unreadable; an entry no surface uses costs nothing. */
const unreadableEntry = (why: string): Src => Object.freeze({ width: 0, height: 0, __unreadable: why })
export async function shrinkOne(src: Src): Promise<Src> {
  const [w, h] = srcSize(src), s = MAX_SRC / Math.max(w, h), W = Math.max(1, Math.round(w * s)), H = Math.max(1, Math.round(h * s))
  // First choice: the browser scales a band of rows at a time (createImageBitmap with a crop and a resize: about
  // 5 ms each, with the page free between bands). One createImageBitmap of the whole image, or a drawImage from a
  // huge canvas, works on the main thread for 90-170 ms at 12000 × 6750.
  if (typeof createImageBitmap === 'function') {
    try {
      // the copy is CPU-backed: the atlas (CPU-backed pages) draws from it without a read back from the GPU
      const out = newCanvas(W, H), o = out.getContext('2d', { willReadFrequently: true }), BAND = 256
      for (let dy = 0; dy < H; dy += BAND) {
        const dh = Math.min(BAND, H - dy), sy = Math.min(h - 1, Math.round(dy / s)), sh = Math.max(1, Math.min(h - sy, Math.round((dy + dh) / s) - sy))
        const bm = await createImageBitmap(src, 0, sy, w, sh, { resizeWidth: W, resizeHeight: dh, resizeQuality: 'high' })
        o.drawImage(bm, 0, dy); bm.close?.(); await yieldToMain()
      }
      out.__srcPx = [w, h]; return out
    } catch { /* the strip-by-strip fallback below */ }
  }
  const c = newCanvas(W, H), g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'
  const rows = Math.max(1, Math.floor(4e6 / w))   // about 4 M source pixels per strip
  for (let y = 0; y < h; y += rows) {
    const sh = Math.min(rows, h - y), dy = Math.round(y * s), dh = Math.max(1, Math.round((y + sh) * s) - dy)
    g.drawImage(src, 0, y, w, sh, 0, dy, W, dh); await yieldToMain()
  }
  c.__srcPx = [w, h]; return c
}
export async function shrinkImages(images: Record<string, Src> | null | undefined): Promise<Record<string, Src>> {
  const out: Record<string, Src> = {}
  for (const [k, src] of Object.entries(images || {})) {
    // one entry that can't be read is that entry's problem alone: the surfaces using it say so, the build goes on
    try { out[k] = await shrinkEntry(src) } catch { out[k] = unreadableEntry('it could not be read as a picture') }
  }
  return out
}
async function shrinkEntry(src: Src): Promise<Src> {
  // a file (Blob) is decoded off the main thread, already shrunk if it's big; an <img> is decoded before use
  if (typeof Blob !== 'undefined' && src instanceof Blob) {
    const blob = src; if (shrunk.has(blob)) return shrunk.get(blob)
    let bm: Src
    try { bm = await createImageBitmap(blob) }   // decoded off the main thread; shrunk below in strips if it's big
    catch { const bad = unreadableEntry('the file is not a picture this browser can open'); shrunk.set(blob, bad); return bad }
    if (unreadable(bm) || !tooBig(bm)) { shrunk.set(blob, bm); return bm }
    const small = await shrinkOne(bm); bm.close?.(); shrunk.set(blob, small); return small
  }
  if (typeof HTMLImageElement !== 'undefined' && src instanceof HTMLImageElement && src.decode) { try { await src.decode() } catch { /* judged by unreadable() below */ } }
  // unreadable (broken, not loaded, a side of 0 or not a number): passed on as it is, never shrunk; the surface says so
  if (unreadable(src)) return src
  if (!tooBig(src)) return isSmallCanvas(src) ? await cpuCopy(src) : src
  if (!shrunk.has(src)) shrunk.set(src, await shrinkOne(src))
  return shrunk.get(src)
}
/** A canvas smaller than this on both sides is copied to a CPU-backed canvas before the build (F6, owner 2026-12-30). */
export const SMALL_COPY = 1024
/** A canvas (a page's own, or an OffscreenCanvas) under SMALL_COPY px a side. */
function isSmallCanvas(src: Src): boolean {
  const canvas = (typeof HTMLCanvasElement !== 'undefined' && src instanceof HTMLCanvasElement) || (typeof OffscreenCanvas !== 'undefined' && src instanceof OffscreenCanvas)
  if (!canvas) return false
  const [w, h] = srcSize(src); return w < SMALL_COPY && h < SMALL_COPY
}
/** A canvas the page drew may be GPU-backed: the first read of it (the transparency check, a draw into a CPU-backed
 *  atlas page) waits for the GPU process to draw it, in the middle of the art steps (round1 S2.6: 265-332 ms).
 *  So a small one is copied here, before the build, a task per picture, and read once, so that wait falls in a task
 *  of its own. Made fresh for every build (the person may redraw the canvas between builds), never cached. A copy
 *  that can't be read (a canvas tainted by another site's picture) is not made: the source is used as before. */
async function cpuCopy(src: Src): Promise<Src> {
  try {
    const [w, h] = srcSize(src), c = newCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true })
    g.drawImage(src, 0, 0); g.getImageData(0, 0, 1, 1)
    if (src.__srcPx) c.__srcPx = src.__srcPx
    await yieldToMain(); return c
  } catch { return src }
}
/** Too big to draw in one go (drawing it would block the page): more than MAX_SRC on a side. */
export const tooBig = (src: Src): boolean => { if (!src) return false; const [w, h] = srcSize(src); return w > MAX_SRC || h > MAX_SRC }
/** The shrunk copy, if it was made already (sync), else null. */
export const shrunkOf = (src: Src): Src | null => shrunk.get(src) || null
