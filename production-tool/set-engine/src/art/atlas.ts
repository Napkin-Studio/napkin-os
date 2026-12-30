// The sign atlas: every sign, banner and logo is drawn into a few shared 2048² pages (shelf-packed), so 400
// sponsor logos cost the same draw calls as one. Text is fitted, not just drawn: it shrinks to fit, wraps to two
// lines, and only when it still can't fit is the sign flagged (artwork_cut). Glyphs the fonts lack are flagged
// (glyph_missing) instead of drawing boxes. Images are fitted cover / contain / stretch, and a crop that cuts the
// art's safe area is flagged.
//
// Ported from the prototype's signs.js. One change of shape: the art a person swapped in (replace()) was kept in
// module globals (OVERRIDES, SEQ); here it is an ArtSwaps object, one per view, given to each Atlas it builds. So two
// views on one page never share swaps, and a test makes its own.
import { CanvasTexture, SRGBColorSpace, Texture } from 'three'
import { clean, quote } from '../text/clean'
import { tooBig, shrinkOne, unreadable, srcSize, newCanvas } from './images'  // (no cache here: a canvas can be redrawn between replaces)
import type { Src } from './images'
import type { Json } from '../types'
export { clean }

/** One swap: what replaced a picture. { src, small, ready, id: the surface replaced, seq } (see ArtSwaps). */
export interface ArtSwap { src: Src; small: Src | null; ready: Promise<void> | null; id: string; seq: number }

/** Art swapped in by replace() is kept here by what the person replaced: a picture (its image key) on an item. Every
 *  surface of that item showing that picture shows the new art, on screen at once and in every later build, whether
 *  or not it shared the replaced surface's cell (so a rebuild shows what was on screen, and a cache of the old picture
 *  can't bring it back), until the plan links other art there. A surface with no image key is a picture of its own.
 *  seq orders the swaps (the newest wins), so a build that was running when one happened can apply it afterwards. A
 *  file too big to draw in one go is kept with its shrunk copy (small, made once by the replace; ready resolves when
 *  it is there): builds draw the copy, as the live swap did. */
export class ArtSwaps {
  map = new Map<string, ArtSwap>()
  n = 0
  /** The newest swap's number (0: none yet). */
  seq(): number { return this.n }
  /** The swaps made after seq, oldest first: [surface id, the art it shows]. */
  since(seq: number): [string, Src][] { return [...this.map.values()].filter((o) => o.seq > seq).sort((a, b) => a.seq - b.seq).map((o) => [o.id, o.small || o.src]) }
  clear(): void { this.map.clear() }
}

/** A cell of the atlas: page p, top-left x, y (px), size w × h, and its padding. */
export interface Cell { p: number; x: number; y: number; w: number; h: number; pad: number }
export interface AtlasOptions { scale?: number; boost?: Record<string, number>; limitMB?: number; swaps?: ArtSwaps }

const PAGE = 2048, PAD = 16, MAX_GRAPHEMES = 500   // a sign shows at most 500 characters (a full menu board); the rest is left off and said   // padding filled with the cell's own background: protects mip levels 0–4 from a neighbour's colour
const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/

/** A source's own size in pixels (a big file shrunk before building remembers what it was). */
const dims = (src: Json) => src.__srcPx || srcSize(src)

/** Art swapped in by replace() is kept here by what the person replaced: a picture (its image key) on an item. Every
 *  surface of that item showing that picture shows the new art, on screen at once and in every later build, whether
 *  or not it shared the replaced surface's cell (so a rebuild shows what was on screen, and a cache of the old picture
 *  can't bring it back), until the plan links other art there. A surface with no image key is a picture of its own.
 *  { src, small, ready, id: the surface replaced, seq }: seq orders the swaps (the newest wins), so a build that was
 *  running when one happened can apply it afterwards. A file too big to draw in one go is kept with its shrunk copy
 *  (small, made once by the replace; ready resolves when it is there): builds draw the copy, as the live swap did. */
/** The item a surface belongs to. Surface ids are made in plan.js: `${item}.${slot}`, `${item}.tile${i}`,
 *  `${item}.wrap${n}`, `${item}.art`, `${item}/${k}.${slot}` (a row's k-th piece: the row is the item) and
 *  `${item}[${i}]` (a pole row's i-th banner). An item id never has '.', '/' or '#' but may have '[' and ']'
 *  (validate.js ID), so the item is everything before the first '.' or '/', and only a banner's own `[i]` (the one
 *  suffix with neither) is taken off the end: "wall[2].face" is item "wall[2]", never "wall". */
export const itemOf = (sid: Json) => { const s = String(sid), k = s.search(/[./]/); return k >= 0 ? s.slice(0, k) : s.replace(/\[\d+\]$/, '') }
/** A swap's key: the item (exactly) and the picture key; a surface with no picture key is keyed by its own id. */
const swapKey = (item: Json, sid: Json, key: Json) => JSON.stringify(key != null ? [String(item), key] : ['', String(sid)])

export class Atlas {
  limitPages: number; virtual: number; scale: number; boost: Record<string, number>; font: string; mono: string
  pages: Texture[]; canvases: Json[]; rows: { y: number; h: number; x: number }[][]; cells: number; issues: Json[]; cache: Map<string, Json>
  glyphCache: Map<string, boolean>; byId: Map<string, Json>; uploadPx: number; _probe: Json; swaps: ArtSwaps
  /** Each source's transparency, read once per atlas (one build): a picture on 400 surfaces is read once, not 400 times. */
  _empty = new WeakMap<object, boolean>()
  _batch?: Json; _tofu?: Json; disposed?: boolean; tickets?: Map<string, number>; onLive?: (p: number, cell: Cell) => void
  static _void: Json
  /** scale: pixels-per-metre multiplier for every surface (the texture budget lowers it); boost: id → extra
   *  multiplier for a surface a camera sees up close (a hero shot). */
  static cmaps: Record<string, Set<number>> = {}   // font family → Set of code points, filled by loadCmap()
  static async loadCmap(family: Json, url: Json) { const { cmapOf } = await import('./cmap'); Atlas.cmaps[family] = cmapOf(await (await fetch(url)).arrayBuffer()) }
  constructor(font = 'Geist', mono = 'Geist Mono', { scale = 1, boost = {}, limitMB = Infinity, swaps = new ArtSwaps() }: AtlasOptions = {}) {
    this.swaps = swaps
    // limitMB: past this many megabytes of pages the atlas only measures (its pages have no pixels): a build over
    // the texture budget is built again smaller, so drawing 800 MB of art first would only cost time and memory
    this.limitPages = Math.max(1, Math.floor(limitMB * 1048576 / (PAGE * PAGE * 4 * 1.33))) + 1; this.virtual = 0
    this.scale = scale; this.boost = boost; this.font = font; this.mono = mono; this.pages = []; this.canvases = []; this.rows = []; this.cells = 0; this.issues = []; this.cache = new Map()
    this.glyphCache = new Map(); this.byId = new Map(); this.uploadPx = 0; this._probe = newCanvas(48, 48)
  }
  _page() {
    if (this.pages.length >= this.limitPages) {
      Atlas._void ||= newCanvas(1, 1); this.virtual++
      this.canvases.push(Atlas._void); this.pages.push(new Texture()); this.rows.push([]); return this.pages.length - 1
    }
    // CPU-backed (willReadFrequently, set at the first getContext): the scene reads each page back in bands to upload
    // it (render/bands.ts), and reading a GPU-backed canvas flushes and copies the whole page back first (~133 ms)
    const c = newCanvas(PAGE, PAGE); c.getContext('2d', { willReadFrequently: true })
    const t = new CanvasTexture(c); t.colorSpace = SRGBColorSpace; t.anisotropy = 4
    this.canvases.push(c); this.pages.push(t); this.rows.push([]); return this.pages.length - 1
  }
  /** Find room for a w × h cell (pixels, padding added). */
  _alloc(w: number, h: number): Cell {
    w = Math.min(PAGE - 2 * PAD, Math.ceil(w)); h = Math.min(PAGE - 2 * PAD, Math.ceil(h))
    // the padding (filled with the cell's own background) protects mip levels from a neighbour's colour; a small
    // cell is blurred by its own mips first, so it needs less (a 30 × 12 px label with 16 px of padding is 85 % padding)
    const pad = Math.max(2, Math.min(PAD, Math.round(Math.min(w, h) / 6))), W = w + 2 * pad, H = h + 2 * pad
    if (!this.pages.length) this._page()
    for (let p = 0; p < this.pages.length; p++) {
      const rows = this.rows[p]
      for (const r of rows) if (r.h >= H && r.h <= H * 1.35 && r.x + W <= PAGE) { const at = { p, x: r.x + pad, y: r.y + pad, w, h, pad }; r.x += W; return at }
      const y = rows.length ? rows[rows.length - 1].y + rows[rows.length - 1].h : 0
      if (y + H <= PAGE) { rows.push({ y, h: H, x: W }); return { p, x: pad, y: y + pad, w, h, pad } }
    }
    this._page(); return this._alloc(w, h)
  }
  _rect(c: Json) { return { page: c.p, rect: [c.x / PAGE, 1 - (c.y + c.h) / PAGE, c.w / PAGE, c.h / PAGE], px: [c.w, c.h] } }
  /** Pixels per metre for a surface: sharp on small signs, capped on big ones. */
  static ppm(w: Json, h: Json) { return Math.min(140, 1100 / Math.max(w, h)) }
  /** This surface's pixels per metre: the base, times its close-up boost, times the budget scale; a cell is at most
   *  2,016 px a side. */
  _ppm(id: Json, w: Json, h: Json) { const b = this.boost[id] || 1; return Math.min(Atlas.ppm(w, h) * b, (PAGE - 2 * PAD) / Math.max(w, h)) * this.scale }

  /** Probe many characters at once: 64 to a canvas, one readback each (one readback per character costs ~0.3 ms;
   *  400 of them block the page). What the set's own font has is known from its table and never drawn. */
  probeGlyphs(chars: Json) {
    // eslint-disable-next-line no-misleading-character-class -- the class is deliberate (ported as is)
    const todo = [...new Set<string>(chars.flatMap((ch: Json) => [...(ch as string)].filter((cp) => !/[\u200d\ufe0e\ufe0f\p{M}]/u.test(cp))))].filter((cp) => !this.glyphCache.has(cp) && !/\s/.test(cp) && !Atlas.cmaps[this.font]?.has(cp.codePointAt(0)!))
    if (!todo.length) return
    // each character in a 64 px cell (wide glyphs can't reach the next one); the top-left 48 px is compared with
    // what an unassigned code point draws (the missing-glyph box)
    const N = 8, S = 64, cv = this._batch ||= newCanvas(N * S, N * S), c = cv.getContext('2d', { willReadFrequently: true })
    const tofu = this._tofuSig()
    for (let k = 0; k < todo.length; k += N * N) {
      const chunk = todo.slice(k, k + N * N)
      c.clearRect(0, 0, N * S, N * S); c.font = `32px ${this.font}, sans-serif`; c.fillStyle = '#000'
      chunk.forEach((ch, i) => c.fillText(ch, (i % N) * S + 4, Math.floor(i / N) * S + 36))
      const d = c.getImageData(0, 0, N * S, N * S).data
      chunk.forEach((ch, i) => {
        const x0 = (i % N) * S, y0 = Math.floor(i / N) * S; let same = true
        for (let y = 0; y < 48 && same; y++) { const o = ((y0 + y) * N * S + x0) * 4; for (let x = 3; x < 48 * 4; x += 4) if (d[o + x] !== tofu[y * 48 * 4 + x]) { same = false; break } }
        this.glyphCache.set(ch, !same)
      })
    }
  }
  /** Before the build: the glyph check for every character the plan's signs use, 48 characters a step (drawing a
   *  character no font has seen yet costs ~0.15 ms: a 400-character CJK menu board is 60 ms in one go). */
  *warmGlyphs(texts: Json) {
    // (12 new characters a step: the first time a script's fallback font is used, each glyph costs up to ~1 ms)
    const chars = new Set(); let k = 0
    for (const t of texts) { for (const g of splitGraphemes(clean(String(t).slice(0, MAX_GRAPHEMES * 8)))) chars.add(g); if ((++k & 127) === 0) yield }
    const L = [...chars]; for (let i = 0; i < L.length; i += 12) { this.probeGlyphs(L.slice(i, i + 12)); yield }
  }
  _tofuSig() {
    if (this._tofu) return this._tofu
    const c = this._probe.getContext('2d', { willReadFrequently: true }); c.clearRect(0, 0, 48, 48); c.font = `32px ${this.font}, sans-serif`; c.fillStyle = '#000'; c.fillText('\u0378', 4, 36)
    return (this._tofu = c.getImageData(0, 0, 48, 48).data)
  }
  /** Does the font stack draw this character (and not a missing-glyph box)? */
  hasGlyph(ch: string): boolean {
    if (this.glyphCache.has(ch)) return this.glyphCache.get(ch)!
    // eslint-disable-next-line no-misleading-character-class -- the class is deliberate (ported as is)
    const cps = [...ch].filter((cp) => !/[\u200d\ufe0e\ufe0f\p{M}]/u.test(cp))
    if (cps.length > 1) { const ok: boolean = cps.every((cp) => this.hasGlyph(cp)); this.glyphCache.set(ch, ok); return ok }
    if (cps.length === 1 && Atlas.cmaps[this.font]?.has(cps[0].codePointAt(0)!)) { this.glyphCache.set(ch, true); return true }
    if (cps.length === 1 && !/\s/.test(ch)) { this.probeGlyphs([ch]); if (this.glyphCache.has(cps[0])) { const ok = this.glyphCache.get(cps[0])!; this.glyphCache.set(ch, ok); return ok } }
    this.glyphCache.set(ch, true); return true   // a space, or only marks and joiners
  }
  /** Does the set's own font draw it? Drawn with two different fallbacks behind it: if the pixels differ, the set's
   *  font doesn't have the glyph and this machine's fallback drew it (another machine would draw it differently). */
  inSetFont(ch: string): boolean {
    const k = 'set:' + ch; if (this.glyphCache.has(k)) return this.glyphCache.get(k)!
    // eslint-disable-next-line no-misleading-character-class -- the class is deliberate (ported as is)
    const cps = [...ch].filter((cp) => !/[\u200d\ufe0e\ufe0f\p{M}\u{1F3FB}-\u{1F3FF}]/u.test(cp))
    let ok
    if (cps.length > 1) ok = cps.every((cp) => this.inSetFont(cp))
    else if (/\s/.test(ch) || !cps.length) ok = true
    else if (Atlas.cmaps[this.font]) ok = Atlas.cmaps[this.font].has(cps[0].codePointAt(0)!)   // the font's own table: exact
    else {
      // no table loaded: draw it with two different fallbacks behind the font; if the pixels differ, a fallback drew it
      const c = this._probe.getContext('2d', { willReadFrequently: true })
      const sig = (fb: Json) => { c.clearRect(0, 0, 48, 48); c.font = `32px ${this.font}, ${fb}`; c.fillStyle = '#000'; c.fillText(ch, 4, 36); return c.getImageData(0, 0, 48, 48).data.join('') }
      ok = sig('serif') === sig('monospace')
    }
    this.glyphCache.set(k, ok); return ok
  }

  /** A text sign: { text, sub, bg, fg } on a w × h metre surface. Returns { page, rect } and notes issues under id. */
  text(id: Json, w: Json, h: Json, { text = '', sub = '', bg = '#E41E2B', fg = '#ffffff', align = 'center', min_px, blank_ok, copies = 1, lang }: Json = {}): Json {
    copies = Math.max(1, Math.min(8, Math.round(copies) || 1))   // a wrapped label (a can) repeats its text round the surface
    text = clean(String(text).slice(0, MAX_GRAPHEMES * 8)); sub = clean(String(sub).slice(0, 400))
    const gs0 = graphemes(text)
    if (gs0.length > MAX_GRAPHEMES) { this.issues.push({ check: 'text_overflow', id, msg: `The sign's text is ${gs0.length > 4000 ? 'more than 4,000' : gs0.length.toLocaleString('en')} characters; a sign shows at most ${MAX_GRAPHEMES}: the rest is left off`, fix: 'Shorten the text, or split it over more signs' }); text = gs0.slice(0, MAX_GRAPHEMES).join('') }
    if (!text.trim()) { if (!blank_ok) { this.issues.push({ check: 'sign_empty', id, msg: 'The sign has no text: nothing is drawn on it', fix: 'Give it a name, or remove the sign' }); return null } }
    const key = JSON.stringify([w.toFixed(2), h.toFixed(2), text, sub, bg, fg, min_px, copies, align, lang, this.boost[id] || 1]); if (this.cache.has(key)) return this.cache.get(key)
    const ppm = this._ppm(id, w, h), W = w * ppm, H = h * ppm
    const cell = this._alloc(W, H); const c = this.canvases[cell.p].getContext('2d')
    // fill the cell and its padding (so mip levels don't bleed a neighbour's colour)
    c.fillStyle = bg; c.fillRect(cell.x - cell.pad, cell.y - cell.pad, cell.w + 2 * cell.pad, cell.h + 2 * cell.pad)
    // font_missing: characters the set's own font lacks. Worse if nothing here draws them (boxes); otherwise this
    // machine's fallback drew them, so the sign will look different on another machine.
    const chars = [...new Set(splitGraphemes(text + sub))]
    this.probeGlyphs(chars)
    const none = chars.filter((ch) => !this.hasGlyph(ch)), lack = chars.filter((ch) => !none.includes(ch) && !this.inSetFont(ch))
    if (none.length || lack.length) this.issues.push({ check: 'font_missing', id, chars: [...none, ...lack],
      msg: `${this.font} has no ${quote([...none, ...lack].slice(0, 6).join(' '), 40)} (${none.length + lack.length} characters): ` + (none.length ? `${none.length} draw as boxes here` + (lack.length ? `, ${lack.length} were drawn by this machine's fallback font` : '') : `this machine's fallback font drew them, so the sign will look different on another machine`),
      fix: 'Add a font for this script to the set', extra: none.length ? { level: 'error' } : undefined })
    const rtl = RTL.test(text); c.direction = rtl ? 'rtl' : 'ltr'
    const cw = cell.w / copies, portrait = cell.h > cw * 1.2
    const fit = fitText(c, text, `700 %spx ${this.font}`, cw * 0.88, cell.h * (sub ? 0.62 : 0.86), portrait, min_px, lang)
    if (fit.hyphen) this.issues.push({ check: 'text_hyphenated', id, msg: `${quote(text, 40)} is one long word: it was split across lines with a hyphen`, fix: 'Check the break, or give it a space' })
    if (fit.cut) this.issues.push({ check: 'text_overflow', id, msg: `${quote(text, 40)} can't fit ${w.toFixed(1)} × ${h.toFixed(1)} m even at ${Math.round(fit.size)} px on two lines`, size: fit.size, fix: 'Shorten the text or make the surface bigger' })
    c.fillStyle = fg; c.textAlign = align; c.textBaseline = 'middle'
    const top = cell.y + cell.h * (sub ? 0.36 : 0.5) - (fit.lines.length - 1) * fit.size * 0.55
    const f2 = sub && fitText(c, sub, `600 %spx ${this.mono}`, cw * 0.88, cell.h * 0.2, false, undefined, undefined)
    if (f2?.cut) this.issues.push({ check: 'text_overflow', id, msg: `Sub-line ${quote(sub, 30)} is cut`, fix: 'Shorten it' })
    for (let k = 0; k < copies; k++) {
      const cx = cell.x + cw * (k + 0.5)
      c.font = `700 ${fit.size}px ${this.font}`
      fit.lines.forEach((ln, i) => c.fillText(ln, cx, top + i * fit.size * 1.1))
      if (f2) { c.font = `600 ${f2.size}px ${this.mono}`; c.fillText(f2.lines[0], cx, cell.y + cell.h * 0.8) }
    }
    this.pages[cell.p].needsUpdate = true; this.cells++
    const r = { ...this._rect(cell), fit, text, ppm, id }; this.cache.set(key, r); this.byId.set(id, { cell, r }); return r
  }

  /** An image (canvas or loaded image) on a w × h metre surface. fit: cover | contain | stretch. safe: the share of
   *  the art's width and height that must stay visible (logos: 0.9). */
  image(id: Json, src: Json, w: Json, h: Json, { fit = 'cover', safe = 0.9, bg = '#111111', key, owner, item }: Json = {}): Json {
    // who: the name the surface answers to (issues, replace). The swap key and the shared cell are per item, the
    // item exactly as written (given, or read from the surface id): replacing one item's art never changes another's
    const who = owner || id, it = item != null ? String(item) : itemOf(id), sk = swapKey(it, id, key)
    // A swapped picture is drawn into the cell the plan's own file gets, exactly as the live swap drew it (a live
    // swap can't move or grow a cell: the surfaces' texture rectangles are fixed when the set is built). So every
    // cell, the page layout and so every frame are the same live and after a rebuild. A file too big to draw in one
    // go is drawn from its shrunk copy; if the copy isn't made yet, the plan's file is drawn now and the copy is
    // swapped in when it is ready.
    const ov = this.swaps.map.get(sk); let art = src
    if (ov) {
      if (ov.small) art = ov.small
      else if (!tooBig(ov.src)) art = ov.src
      else ov.ready?.then(() => { if (ov.small && this.swaps.map.get(sk) === ov && !this.disposed) this.replace(id, ov.small, { record: false }) })
    }
    // the same picture on the same item's surfaces (a fence's panels, a row's banners) shares one cell; two items
    // never share, so replacing one item's art never changes another's
    const ck = key && JSON.stringify([it, key, w.toFixed(2), h.toFixed(2), fit, this.boost[who] || 1, ...(art !== src ? [ov!.seq] : [])]); if (ck && this.cache.has(ck)) { const r = this.cache.get(ck); const e = this.byId.get(r.id); if (e) { this.byId.set(who, e); this.byId.set(id, e) } return r }
    // the art is drawn into the cell at the surface's pixels per metre: a huge source is scaled down here, so
    // what reaches the GPU is what the surface needs, never the source's size. And never more than the plan's file
    // has: blowing a small file up costs memory and adds nothing.
    const ppm = this._ppm(who, w, h), want = [w * ppm, h * ppm], size = this._cellSize(src, want, fit)
    const bad = unreadable(art)
    if (bad) {
      // no picture: the surface shows its background, and the issue names the surface and the file
      const cell = this._alloc(size[0], size[1]), c = this.canvases[cell.p].getContext('2d')
      c.fillStyle = bg; c.fillRect(cell.x - cell.pad, cell.y - cell.pad, cell.w + 2 * cell.pad, cell.h + 2 * cell.pad)
      this.issues.push({ check: 'artwork_unreadable', id: who, msg: `The art${key ? ' ' + quote(key, 40) : ''} for ${quote(who, 60)} can't be drawn: ${bad}. The surface shows its background colour`, fix: 'Link a picture file that opens', level: 'error' })
      this.pages[cell.p].needsUpdate = true; this.cells++
      const r = { ...this._rect(cell), srcPx: [0, 0], id: who, want: want.map(Math.round) }; this.byId.set(who, { cell, r, w, h, fit, safe, bg, key: key ?? null, sk, want }); this.byId.set(id, this.byId.get(who)); return r
    }
    const cell = this._alloc(size[0], size[1])
    this._checks(who, art, w, h, fit, want)
    this._draw(cell, art, w, h, fit, safe, bg, who)
    this.pages[cell.p].needsUpdate = true; this.cells++; this.uploadPx += cell.w * cell.h
    const r = { ...this._rect(cell), srcPx: dims(art), id: who, want: want.map(Math.round) }; if (ck) this.cache.set(ck, r); this.byId.set(who, { cell, r, w, h, fit, safe, bg, key: key ?? null, sk, want }); this.byId.set(id, this.byId.get(who)); return r
  }
  /** The cell a surface gets for the plan's file: what the surface wants, but never blown up past the file (a file
   *  that can't be read gets a small cell of its background). A swap draws into this same cell. */
  _cellSize(src: Json, want: Json, fit: Json) {
    if (unreadable(src)) return [Math.min(want[0], 64), Math.min(want[1], 64)]
    const up = this._upscale(src, want[0], want[1], fit); return up > 1 ? [want[0] / up, want[1] / up] : want
  }
  /** How much the source would be blown up to fill want-px with this fit (1 = not at all). */
  _upscale(src: Json, ww: Json, wh: Json, fit: Json) { const [sw, sh] = dims(src), sx = ww / sw, sy = wh / sh; return Math.max(1, fit === 'contain' ? Math.min(sx, sy) : fit === 'stretch' ? Math.max(sx, sy) : fit === 'tile' ? sy : Math.max(sx, sy)) }
  /** The art checks that depend on the file: too small for the surface (blown up more than 1.5 times), or empty. */
  _checks(who: Json, src: Json, w: Json, h: Json, fit: Json, want: Json) {
    const up = this._upscale(src, want[0], want[1], fit)
    if (up > 1.5) this.issues.push({ check: 'artwork_lowres', id: who, msg: `The art is ${dims(src).join(' × ')} px; this ${w.toFixed(1)} × ${h.toFixed(1)} m surface needs about ${Math.round(want[0])} × ${Math.round(want[1])} (${up.toFixed(1)}× short)`, fix: 'Link a bigger file', extra: { short: +up.toFixed(2) } })
    if (this._isEmpty(src)) this.issues.push({ check: 'artwork_empty', id: who, msg: 'The art is fully transparent: nothing would show', fix: 'Link the right file' })
  }
  /** isEmpty, once per source for this atlas (a canvas redrawn later is read again by the next build's atlas, and by
   *  replace, which forgets the source it is given). */
  _isEmpty(src: Json): boolean {
    if (!src || typeof src !== 'object') return isEmpty(src)
    let v = this._empty.get(src); if (v === undefined) this._empty.set(src, v = isEmpty(src)); return v
  }
  /** Draw art into its cell. Whatever happens (a file that fails to draw), the page's clip and state are put back,
   *  so one bad file can never blank the art drawn after it. */
  _draw(cell: Json, src: Json, w: Json, h: Json, fit: Json, safe: Json, bg: Json, who: Json) {
    const c = this.canvases[cell.p].getContext('2d')
    c.save()
    try { this._draw0(c, cell, src, w, h, fit, safe, bg, who) } catch (e) {
      c.restore(); c.save(); c.fillStyle = bg; c.fillRect(cell.x - cell.pad, cell.y - cell.pad, cell.w + 2 * cell.pad, cell.h + 2 * cell.pad)
      this.issues.push({ check: 'artwork_unreadable', id: who, msg: `The art for ${quote(who, 60)} could not be drawn (${quote(String((e as Json)?.message || e), 60)}). The surface shows its background colour`, fix: 'Link a picture file that opens', level: 'error' })
    } finally { c.restore() }
  }
  _draw0(c: Json, cell: Json, src: Json, w: Json, h: Json, fit: Json, safe: Json, bg: Json, who: Json) {
    const [sw, sh] = srcSize(src), ia = sw / sh, sa = w / h
    c.clearRect(cell.x - cell.pad, cell.y - cell.pad, cell.w + 2 * cell.pad, cell.h + 2 * cell.pad)   // a redrawn cell starts clean, as in a new page
    c.fillStyle = bg; c.fillRect(cell.x - cell.pad, cell.y - cell.pad, cell.w + 2 * cell.pad, cell.h + 2 * cell.pad)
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
      const s = Math.min(cell.w / sw, cell.h / sh); const dw = sw * s, dh = sh * s
      c.drawImage(src, cell.x + (cell.w - dw) / 2, cell.y + (cell.h - dh) / 2, dw, dh)
      if ((dw * dh) / (cell.w * cell.h) < 0.35) this.issues.push({ check: 'artwork_small', id: who, msg: `Art fills only ${Math.round(100 * dw * dh / cell.w / cell.h)} % of the surface`, fix: 'Make art at this surface\'s ratio (Make for this…)' })
    } else {
      const vis = ia > sa ? sa / ia : ia / sa
      const s = Math.max(cell.w / sw, cell.h / sh); const dw = sw * s, dh = sh * s
      c.save(); c.beginPath(); c.rect(cell.x, cell.y, cell.w, cell.h); c.clip(); c.drawImage(src, cell.x + (cell.w - dw) / 2, cell.y + (cell.h - dh) / 2, dw, dh); c.restore()
      if (vis < safe) this.issues.push({ check: 'artwork_cut', id: who, msg: `Cover crop shows ${Math.round(vis * 100)} % of the art's ${ia > sa ? 'width' : 'height'} (safe area ${Math.round(safe * 100)} %)`, fix: 'Use contain, or make art at this surface\'s ratio' })
    }
  }
  /** Swap one surface's art in place (a dressing change): redraw its cell and re-upload that page only. */
  //  A file too big to draw in one go (over MAX_SRC, 2048 px, on a side) is shrunk first, a band at a time with the page free
  //  between bands: then the answer is { ok, pending: true, done } and `done` resolves with the issues once the
  //  new art is on the surface. The newest replace of a picture wins: an older one still shrinking is dropped.
  //  What is replaced is the picture: every surface of the item showing it (every cell it is in) gets the new art,
  //  as every later build will (see OVERRIDES). Art that can't be drawn is refused and changes nothing.
  replace(id: Json, src: Json, { record = true } = {}) {
    const e = this.byId.get(id); if (!e || !e.w) return false
    const bad = unreadable(src)
    if (bad) return { ok: false, issues: [{ check: 'artwork_unreadable', id, msg: `The new art for ${quote(id, 60)} can't be drawn: ${bad}. The old art stays`, level: 'error' }] }
    const sk = e.sk ?? swapKey(itemOf(e.r.id), e.r.id, e.key)
    let ov: ArtSwap | null = null; if (record) this.swaps.map.set(sk, ov = { src, small: null, ready: null, id, seq: ++this.swaps.n })
    const tickets = (this.tickets ||= new Map()), ticket = (tickets.get(sk) || 0) + 1; tickets.set(sk, ticket)
    const cells = new Set([e]); for (const x of this.byId.values()) if (x.w && x.sk === sk) cells.add(x)
    const put = (img: Json) => {
      if (img && typeof img === 'object') this._empty.delete(img)   // the new art is read afresh (a canvas can be redrawn between replaces)
      // the same checks as a first link: a new file can be smaller, empty, or a different shape. The art goes into
      // the cells the plan's file got (a rebuild draws it into the same cells: see image())
      const before = this.issues.length
      for (const x of cells) {
        const xid = x === e ? id : x.r.id
        this._checks(xid, img, x.w, x.h, x.fit, x.want || x.r.want || x.r.px)
        this._draw(x.cell, img, x.w, x.h, x.fit, x.safe, x.bg, xid); this._live(x.cell.p, x.cell); x.r.srcPx = dims(img)
      }
      return { ok: true, issues: this.issues.slice(before) }
    }
    if (!tooBig(src)) return put(src)
    // the shrunk copy is what the surface shows, and what every later build draws (never the file itself: drawing
    // a 9000 px file in one go blocks the page)
    const shrink = shrinkOne(src)
    if (ov) ov.ready = shrink.then((img) => { ov!.small = img }, () => { if (this.swaps.map.get(sk) === ov) this.swaps.map.delete(sk) })
    const done = shrink.then((img) => { return ticket === tickets.get(sk) ? put(img) : { ok: false, superseded: true, issues: [] } },
      () => ({ ok: false, issues: [{ check: 'artwork_unreadable', id, msg: `The new art for ${quote(id)} could not be read: it was not applied`, level: 'error' }] }))
    return { ok: true, pending: true, issues: [], done }
  }
  /** A page drawn on after it went up as a bitmap: point it back at its canvas and upload again. */
  /** A page was redrawn: a page the scene already uploaded in bands gets only the changed cell sent (onLive); any other
   *  is uploaded whole at the next frame. */
  _live(p: Json, cell: Json) { const t: Json = this.pages[p]; if (cell && t.__bandUploaded && this.onLive) { this.onLive(p, cell); return } if (t.image !== this.canvases[p]) { t.image?.close?.(); t.image = this.canvases[p]; t.flipY = true } t.needsUpdate = true }
  /** Free the GPU textures and bitmaps of this atlas (when its set is replaced). */
  dispose() { this.disposed = true; for (const t of this.pages as Json[]) { t.image?.close?.(); t.dispose() } }
  stats() { return { pages: this.pages.length, cells: this.cells, mb: +(this.pages.length * PAGE * PAGE * 4 * 1.33 / 1048576).toFixed(1), uploadPx: this.uploadPx } }
}

/** Fit text into maxW × maxH: shrink, then wrap to two lines (three on tall surfaces), else cut with an ellipsis.
 *  Lines break only where a reader would: between words (Thai and other scripts without spaces get their words from
 *  the browser's dictionary), never inside a character (an emoji with its skin tone, a letter with its marks). A
 *  single word too long for a line is split between characters; in Latin, Greek and Cyrillic it gets a hyphen. */
function fitText(c: Json, text: Json, fontT: Json, maxW: Json, maxH: Json, tall: Json, minAsk: Json, lang: Json) {
  const minPx = minAsk ?? Math.max(10, Math.min(maxH * 0.16, maxW * 0.11))
  const width = (s: Json, px: Json) => { c.font = fontT.replace('%s', px); return c.measureText(s).width }
  const one = Math.min(maxH * 0.62, maxW / (width(text, 100) / 100))
  const tokens = breakTokens(text, lang)
  if (one >= Math.max(minPx, maxH * 0.3) || tokens.length < 2 && graphemes(text).length < 3) return { size: Math.max(one, 1), lines: [text], cut: false }
  // whole words first; only if no wrap of whole words fits is a word split
  for (const split of [false, true]) for (const n of tall ? [2, 3] : [2]) {
    const { lines, hyphen } = splitLines(tokens, n, (s: Json) => width(s, 100), split)
    if (lines.length < 2) continue
    const size = Math.min(maxH / (lines.length * 1.15), Math.min(...lines.map((l) => maxW / (width(l, 100) / 100))))
    if (size >= minPx) return { size, lines, cut: false, hyphen }
  }
  if (one >= minPx) return { size: one, lines: [text], cut: false }
  // cannot fit at a legible size: cut it (at a character boundary)
  const gs = graphemes(text); let lo = 1, hi = gs.length
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (width(gs.slice(0, m).join('') + '…', minPx) <= maxW) lo = m; else hi = m - 1 }
  const k = lo
  return { size: minPx, lines: [gs.slice(0, k).join('') + '…'], cut: true }
}
const WORDS = new Map(); const wordSeg = (lang: Json) => { const k = lang || ''; if (!WORDS.has(k)) WORDS.set(k, typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(lang || undefined, { granularity: 'word' }) : null); return WORDS.get(k) }
const HYPHEN_SCRIPT = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u
/** The pieces a line may break between: { s, word } — words with their trailing spaces. Within a word, nothing. */
function breakTokens(text: Json, lang: Json) {
  const seg = wordSeg(lang); if (!seg) return text.split(/(?<= )/).map((s: Json) => ({ s }))
  const out = []
  for (const x of seg.segment(text)) { if (/^\s+$/.test(x.segment) && out.length) out[out.length - 1].s += x.segment; else out.push({ s: x.segment }) }
  return out
}
/** Split tokens into n lines of similar width. A token wider than a line's share is split between characters. */
function splitLines(tokens: Json, n: Json, w: Json, split = true) {
  const total = w(tokens.map((t: Json) => t.s).join('')), share = total / n
  const toks = []; let hyphen = false
  for (const t of tokens) {
    if (!split || w(t.s) <= share * 1.15 || graphemes(t.s).length < 4) { toks.push(t); continue }
    // one long word: cut it into pieces of about a line each, between characters
    const gs = graphemes(t.s); let cur = ''
    for (const g of gs) { if (cur && w(cur + g) > share) { toks.push({ s: cur, cont: true }); cur = '' } cur += g }
    if (cur) toks.push({ s: cur })
  }
  const lines = []; let cur = []
  for (let i = 0; i < toks.length; i++) {
    cur.push(toks[i])
    if (lines.length < n - 1 && w(cur.map((t) => t.s).join('')) >= share * 0.92 && i < toks.length - 1) {
      let ln = cur.map((t) => t.s).join('').trimEnd()
      const last = cur[cur.length - 1]
      if (last.cont) { const tail = [...ln].pop()!, head = [...toks[i + 1].s][0]; if (HYPHEN_SCRIPT.test(tail) && HYPHEN_SCRIPT.test(head)) { ln += '-'; hyphen = true } }
      lines.push(ln); cur = []
    }
  }
  if (cur.length) lines.push(cur.map((t) => t.s).join('').trimEnd())
  return { lines, hyphen }
}
const GSEG = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter() : null
const graphemes = (s: Json) => GSEG ? [...GSEG.segment(s)].map((x) => x.segment) : [...s]

const SEG = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter() : null
/** Characters as people see them (an emoji, a letter with its accents), for the font check. */
function splitGraphemes(s: Json) { return SEG ? [...SEG.segment(s)].map((x) => x.segment).filter((g) => !/^\p{M}+$/u.test(g)) : [...s] }
/** Is the image fully transparent? (sampled small) */
/** Fully transparent? Judged on a 256 px copy (smoothed, so a thin line or a small wordmark still leaves alpha:
 *  a 32 px sample missed a 40 px bar on a 2048 px canvas). */
function isEmpty(src: Json) {
  try {
    const [sw, sh] = srcSize(src), k = Math.min(1, 256 / Math.max(sw, sh)), W = Math.max(1, Math.round(sw * k)), H = Math.max(1, Math.round(sh * k))
    const c = newCanvas(W, H); const g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'low'; g.drawImage(src, 0, 0, W, H)
    const d = g.getImageData(0, 0, W, H).data; for (let i = 3; i < d.length; i += 4) if (d[i]) return false; return true
  } catch { return false }
}
