// The sign atlas: every sign, banner and logo is drawn into a few shared 2048² pages (shelf-packed), so 400
// sponsor logos cost the same draw calls as one. Text is fitted, not just drawn: it shrinks to fit, wraps to two
// lines, and only when it still can't fit is the sign flagged (artwork_cut). Glyphs the fonts lack are flagged
// (glyph_missing) instead of drawing boxes. Images are fitted cover / contain / stretch, and a crop that cuts the
// art's safe area is flagged.
import * as THREE from 'three'

const PAGE = 2048, PAD = 16   // padding filled with the cell's own background: protects mip levels 0–4 from a neighbour's colour
const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/

export class Atlas {
  constructor(font = 'Geist', mono = 'Geist Mono') {
    this.font = font; this.mono = mono; this.pages = []; this.canvases = []; this.rows = []; this.cells = 0; this.issues = []; this.cache = new Map()
    this.glyphCache = new Map(); this.byId = new Map(); this.uploadPx = 0; this._probe = document.createElement('canvas'); this._probe.width = 48; this._probe.height = 48
  }
  _page() {
    const c = document.createElement('canvas'); c.width = c.height = PAGE
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4
    this.canvases.push(c); this.pages.push(t); this.rows.push([]); return this.pages.length - 1
  }
  /** Find room for a w × h cell (pixels, padding added). */
  _alloc(w, h) {
    w = Math.min(PAGE - 2 * PAD, Math.ceil(w)); h = Math.min(PAGE - 2 * PAD, Math.ceil(h)); const W = w + 2 * PAD, H = h + 2 * PAD
    if (!this.pages.length) this._page()
    for (let p = 0; p < this.pages.length; p++) {
      const rows = this.rows[p]
      for (const r of rows) if (r.h >= H && r.h <= H * 1.35 && r.x + W <= PAGE) { const at = { p, x: r.x + PAD, y: r.y + PAD, w, h }; r.x += W; return at }
      const y = rows.length ? rows[rows.length - 1].y + rows[rows.length - 1].h : 0
      if (y + H <= PAGE) { rows.push({ y, h: H, x: W }); return { p, x: PAD, y: y + PAD, w, h } }
    }
    this._page(); return this._alloc(w, h)
  }
  _rect(c) { return { page: c.p, rect: [c.x / PAGE, 1 - (c.y + c.h) / PAGE, c.w / PAGE, c.h / PAGE], px: [c.w, c.h] } }
  /** Pixels per metre for a surface: sharp on small signs, capped on big ones. */
  static ppm(w, h) { return Math.min(140, 1100 / Math.max(w, h)) }

  /** Does the font stack draw this character (and not a missing-glyph box)? */
  hasGlyph(ch) {
    if (this.glyphCache.has(ch)) return this.glyphCache.get(ch)
    const cps = [...ch].filter((cp) => !/[\u200d\ufe0e\ufe0f\p{M}]/u.test(cp))
    if (cps.length > 1) { const ok = cps.every((cp) => this.hasGlyph(cp)); this.glyphCache.set(ch, ok); return ok }
    const c = this._probe.getContext('2d', { willReadFrequently: true })
    const sig = (s) => { c.clearRect(0, 0, 48, 48); c.font = `32px ${this.font}, sans-serif`; c.fillStyle = '#000'; c.fillText(s, 4, 36); return c.getImageData(0, 0, 48, 48).data.join('') }
    this._tofu ||= sig('\u0378')   // an unassigned code point: what "missing" looks like here
    const ok = /\s/.test(ch) || sig(ch) !== this._tofu
    this.glyphCache.set(ch, ok); return ok
  }

  /** A text sign: { text, sub, bg, fg } on a w × h metre surface. Returns { page, rect } and notes issues under id. */
  text(id, w, h, { text = '', sub = '', bg = '#E41E2B', fg = '#ffffff', align = 'center', min_px, blank_ok, copies = 1 } = {}) {
    copies = Math.max(1, Math.min(8, Math.round(copies) || 1))   // a wrapped label (a can) repeats its text round the surface
    text = clean(text); sub = clean(sub)
    if (!text.trim()) { if (!blank_ok) { this.issues.push({ check: 'sign_empty', id, msg: 'The sign has no text: nothing is drawn on it', fix: 'Give it a name, or remove the sign' }); return null } }
    const key = JSON.stringify([w.toFixed(2), h.toFixed(2), text, sub, bg, fg, min_px, copies]); if (this.cache.has(key)) return this.cache.get(key)
    const ppm = Atlas.ppm(w, h), W = w * ppm, H = h * ppm
    const cell = this._alloc(W, H); const c = this.canvases[cell.p].getContext('2d')
    // fill the cell and its padding (so mip levels don't bleed a neighbour's colour)
    c.fillStyle = bg; c.fillRect(cell.x - PAD, cell.y - PAD, cell.w + 2 * PAD, cell.h + 2 * PAD)
    const missing = [...new Set(splitGraphemes(text + sub))].filter((ch) => !this.hasGlyph(ch))
    if (missing.length) this.issues.push({ check: 'font_missing', id, msg: `No font here draws ${missing.slice(0, 6).join(' ')} (${missing.length} characters): add a font that covers them`, chars: missing })
    const rtl = RTL.test(text); c.direction = rtl ? 'rtl' : 'ltr'
    const cw = cell.w / copies, portrait = cell.h > cw * 1.2
    const fit = fitText(c, text, `700 %spx ${this.font}`, cw * 0.88, cell.h * (sub ? 0.62 : 0.86), portrait, min_px)
    if (fit.cut) this.issues.push({ check: 'text_overflow', id, msg: `"${text.slice(0, 40)}" can't fit ${w.toFixed(1)} × ${h.toFixed(1)} m even at ${Math.round(fit.size)} px on two lines`, size: fit.size, fix: 'Shorten the text or make the surface bigger' })
    c.fillStyle = fg; c.textAlign = align; c.textBaseline = 'middle'
    const top = cell.y + cell.h * (sub ? 0.36 : 0.5) - (fit.lines.length - 1) * fit.size * 0.55
    const f2 = sub && fitText(c, sub, `600 %spx ${this.mono}`, cw * 0.88, cell.h * 0.2, false)
    if (f2?.cut) this.issues.push({ check: 'text_overflow', id, msg: `Sub-line "${sub.slice(0, 30)}" is cut`, fix: 'Shorten it' })
    for (let k = 0; k < copies; k++) {
      const cx = cell.x + cw * (k + 0.5)
      c.font = `700 ${fit.size}px ${this.font}`
      fit.lines.forEach((ln, i) => c.fillText(ln, cx, top + i * fit.size * 1.1))
      if (f2) { c.font = `600 ${f2.size}px ${this.mono}`; c.fillText(f2.lines[0], cx, cell.y + cell.h * 0.8) }
    }
    this.pages[cell.p].needsUpdate = true; this.cells++
    const r = { ...this._rect(cell), fit, text, ppm }; this.cache.set(key, r); this.byId.set(id, { cell, r }); return r
  }

  /** An image (canvas or loaded image) on a w × h metre surface. fit: cover | contain | stretch. safe: the share of
   *  the art's width and height that must stay visible (logos: 0.9). */
  image(id, src, w, h, { fit = 'cover', safe = 0.9, bg = '#111111', key, owner } = {}) {
    const who = owner || id
    const ck = key && JSON.stringify([key, w.toFixed(2), h.toFixed(2), fit]); if (ck && this.cache.has(ck)) return this.cache.get(ck)
    const ppm = Atlas.ppm(w, h), cell = this._alloc(w * ppm, h * ppm)
    // the art is drawn into the cell at the surface's pixels per metre: a huge source is scaled down here, so
    // what reaches the GPU is what the surface needs, never the source's size
    if (src.width * 4 < cell.w && src.height * 4 < cell.h) this.issues.push({ check: 'artwork_lowres', id: who, msg: `The art is ${src.width} × ${src.height} px; this ${w.toFixed(1)} × ${h.toFixed(1)} m surface needs about ${cell.w} × ${cell.h}`, fix: 'Link a bigger file' })
    if (isEmpty(src)) this.issues.push({ check: 'artwork_empty', id: who, msg: 'The art is fully transparent: nothing would show', fix: 'Link the right file' })
    this._draw(cell, src, w, h, fit, safe, bg, who)
    this.pages[cell.p].needsUpdate = true; this.cells++; this.uploadPx += cell.w * cell.h
    const r = { ...this._rect(cell), srcPx: [src.width, src.height] }; if (ck) this.cache.set(ck, r); this.byId.set(who, { cell, r, w, h, fit, safe, bg }); this.byId.set(id, this.byId.get(who)); return r
  }
  _draw(cell, src, w, h, fit, safe, bg, who) {
    const c = this.canvases[cell.p].getContext('2d'), ia = src.width / src.height, sa = w / h
    c.fillStyle = bg; c.fillRect(cell.x - PAD, cell.y - PAD, cell.w + 2 * PAD, cell.h + 2 * PAD)
    c.imageSmoothingQuality = 'high'
    if (fit === 'stretch') {
      c.drawImage(src, cell.x, cell.y, cell.w, cell.h)
      if (Math.abs(Math.log(ia / sa)) > 0.15) this.issues.push({ check: 'artwork_distorted', id: who, msg: `Art is stretched ${(Math.max(ia / sa, sa / ia) * 100 - 100).toFixed(0)} %`, fix: 'Use cover or contain' })
    } else if (fit === 'tile') {
      // repeat at the surface's height; a copy cut off at the end is a cut logo
      const tw = cell.h * ia, n = cell.w / tw, part = n - Math.floor(n)
      c.save(); c.beginPath(); c.rect(cell.x, cell.y, cell.w, cell.h); c.clip(); for (let x = 0; x < cell.w; x += tw) c.drawImage(src, cell.x + x, cell.y, tw, cell.h); c.restore()
      if (part > 0.02 && part < 0.98) this.issues.push({ check: 'artwork_cut', id: who, msg: `Tiled ${n.toFixed(2)} times: the last copy is cut at ${Math.round(part * 100)} %`, fix: 'Tile a whole number of times (size the surface or the art)' })
    } else if (fit === 'contain') {
      const s = Math.min(cell.w / src.width, cell.h / src.height); const dw = src.width * s, dh = src.height * s
      c.drawImage(src, cell.x + (cell.w - dw) / 2, cell.y + (cell.h - dh) / 2, dw, dh)
      if ((dw * dh) / (cell.w * cell.h) < 0.35) this.issues.push({ check: 'artwork_small', id: who, msg: `Art fills only ${Math.round(100 * dw * dh / cell.w / cell.h)} % of the surface`, fix: 'Make art at this surface\'s ratio (Make for this…)' })
    } else {
      const vis = ia > sa ? sa / ia : ia / sa
      const s = Math.max(cell.w / src.width, cell.h / src.height); const dw = src.width * s, dh = src.height * s
      c.save(); c.beginPath(); c.rect(cell.x, cell.y, cell.w, cell.h); c.clip(); c.drawImage(src, cell.x + (cell.w - dw) / 2, cell.y + (cell.h - dh) / 2, dw, dh); c.restore()
      if (vis < safe) this.issues.push({ check: 'artwork_cut', id: who, msg: `Cover crop shows ${Math.round(vis * 100)} % of the art's ${ia > sa ? 'width' : 'height'} (safe area ${Math.round(safe * 100)} %)`, fix: 'Use contain, or make art at this surface\'s ratio' })
    }
  }
  /** Swap one surface's art in place (a dressing change): redraw its cell and re-upload that page only. */
  replace(id, src) {
    const e = this.byId.get(id); if (!e) return false
    this._draw(e.cell, src, e.w, e.h, e.fit, e.safe, e.bg, id); this.pages[e.cell.p].needsUpdate = true; return true
  }
  stats() { return { pages: this.pages.length, cells: this.cells, mb: +(this.pages.length * PAGE * PAGE * 4 * 1.33 / 1048576).toFixed(1), uploadPx: this.uploadPx } }
}

/** Fit text into maxW × maxH: shrink, then wrap to two lines (three on tall surfaces), else cut with an ellipsis. */
function fitText(c, text, fontT, maxW, maxH, tall, minAsk) {
  const minPx = minAsk ?? Math.max(10, Math.min(maxH * 0.16, maxW * 0.11))
  const width = (s, px) => { c.font = fontT.replace('%s', px); return c.measureText(s).width }
  const one = Math.min(maxH * 0.62, maxW / (width(text, 100) / 100))
  if (one >= Math.max(minPx, maxH * 0.3) || !text.includes(' ') && [...text].length < 3) return { size: Math.max(one, 1), lines: [text], cut: false }
  for (const n of tall ? [2, 3] : [2]) {
    const lines = splitLines(text, n, (s) => width(s, 100))
    const size = Math.min(maxH / (n * 1.15), Math.min(...lines.map((l) => maxW / (width(l, 100) / 100))))
    if (size >= minPx) return { size, lines, cut: false }
  }
  if (one >= minPx) return { size: one, lines: [text], cut: false }
  // cannot fit at a legible size: cut it
  let s = text; while (s.length > 1 && width(s + '…', minPx) > maxW) s = s.slice(0, -1)
  return { size: minPx, lines: [s + '…'], cut: true }
}
/** Split into n lines of similar width: at spaces when there are any, else between characters (CJK). */
function splitLines(text, n, w) {
  const words = text.includes(' ') ? text.split(' ') : [...text]; const join = text.includes(' ') ? ' ' : ''
  const total = w(text), lines = []; let cur = []
  for (const wd of words) {
    cur.push(wd)
    if (lines.length < n - 1 && w(cur.join(join)) >= total / n) { lines.push(cur.join(join)); cur = [] }
  }
  if (cur.length) lines.push(cur.join(join))
  return lines
}

/** Sign text is drawn as text, never interpreted: control characters and bidi overrides are removed (a U+202E
 *  would flip the sign), newlines become spaces (the fitter wraps), and runs of space collapse. */
export function clean(s) { return String(s ?? '').replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '').replace(/\n/g, ' ').replace(/ +/g, ' ').trim() }
const SEG = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter() : null
/** Characters as people see them (an emoji, a letter with its accents), for the font check. */
function splitGraphemes(s) { return SEG ? [...SEG.segment(s)].map((x) => x.segment).filter((g) => !/^\p{M}+$/u.test(g)) : [...s] }
/** Is the image fully transparent? (sampled small) */
function isEmpty(src) {
  try { const c = document.createElement('canvas'); c.width = c.height = 32; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(src, 0, 0, 32, 32); const d = g.getImageData(0, 0, 32, 32).data; for (let i = 3; i < d.length; i += 4) if (d[i]) return false; return true } catch { return false }
}
