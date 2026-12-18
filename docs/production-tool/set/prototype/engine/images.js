// Images bigger than any atlas cell can use, shrunk without blocking the page (shared by the build and by
// Atlas.replace). yieldToMain is defined here, not imported, so signs.js can use this without importing plan.js.
const yieldToMain = () => new Promise((res) => { if (typeof MessageChannel !== 'undefined') { const ch = new MessageChannel(); ch.port1.onmessage = () => res(); ch.port2.postMessage(0) } else setTimeout(res, 0) })
/** Files bigger than any cell can use (a cell is ≤ 2016 px) are shrunk to 4096 px once per file. A file (Blob) is
 *  decoded and shrunk off the main thread; a canvas or image already in the page is shrunk a strip of rows at a
 *  time with the page free between strips (scaling a 16 k² image in one go blocks it for a second).
 *  The shrunk copy remembers its source size, so the resolution checks still judge the real file. */
export const MAX_SRC = 4096, shrunk = new WeakMap()
export async function shrinkOne(src) {
  const w = src.width, h = src.height, s = MAX_SRC / Math.max(w, h), W = Math.max(1, Math.round(w * s)), H = Math.max(1, Math.round(h * s))
  // First choice: the browser scales a band of rows at a time (createImageBitmap with a crop and a resize: about
  // 5 ms each, with the page free between bands). One createImageBitmap of the whole image, or a drawImage from a
  // huge canvas, works on the main thread for 90-170 ms at 12000 × 6750.
  if (typeof createImageBitmap === 'function') {
    try {
      const out = document.createElement('canvas'); out.width = W; out.height = H; const o = out.getContext('2d'), BAND = 256
      for (let dy = 0; dy < H; dy += BAND) {
        const dh = Math.min(BAND, H - dy), sy = Math.min(h - 1, Math.round(dy / s)), sh = Math.max(1, Math.min(h - sy, Math.round((dy + dh) / s) - sy))
        const bm = await createImageBitmap(src, 0, sy, w, sh, { resizeWidth: W, resizeHeight: dh, resizeQuality: 'high' })
        o.drawImage(bm, 0, dy); bm.close?.(); await yieldToMain()
      }
      out.__srcPx = [w, h]; return out
    } catch {}
  }
  const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'
  const rows = Math.max(1, Math.floor(4e6 / w))   // about 4 M source pixels per strip
  for (let y = 0; y < h; y += rows) {
    const sh = Math.min(rows, h - y), dy = Math.round(y * s), dh = Math.max(1, Math.round((y + sh) * s) - dy)
    g.drawImage(src, 0, y, w, sh, 0, dy, W, dh); await yieldToMain()
  }
  c.__srcPx = [w, h]; return c
}
export async function shrinkImages(images) {
  const out = {}
  for (let [k, src] of Object.entries(images || {})) {
    // a file (Blob) is decoded off the main thread, already shrunk if it's big; an <img> is decoded before use
    if (typeof Blob !== 'undefined' && src instanceof Blob) {
      const blob = src; if (shrunk.has(blob)) { out[k] = shrunk.get(blob); continue }
      src = await createImageBitmap(blob)   // decoded off the main thread; shrunk below in strips if it's big
      if (!(src.width > MAX_SRC || src.height > MAX_SRC)) { shrunk.set(blob, src); out[k] = src; continue }
      const small = await shrinkOne(src); src.close?.(); shrunk.set(blob, small); out[k] = small; continue
    }
    if (typeof HTMLImageElement !== 'undefined' && src instanceof HTMLImageElement && src.decode) { try { await src.decode() } catch {} }
    const w = src?.width, h = src?.height
    if (!(w > MAX_SRC || h > MAX_SRC)) { out[k] = src; continue }
    if (!shrunk.has(src)) shrunk.set(src, await shrinkOne(src))
    out[k] = shrunk.get(src)
  }
  return out
}
/** Too big to draw in one go (drawing it would block the page): more than MAX_SRC on a side. */
export const tooBig = (src) => !!src && (src.width > MAX_SRC || src.height > MAX_SRC)
/** The shrunk copy, if it was made already (sync), else null. */
export const shrunkOf = (src) => shrunk.get(src) || null
