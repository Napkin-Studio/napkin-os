// The motion page's driver. window.MOTION:
//   load(spec)        check and prepare a spec; returns { ok, issues, frames, size, fps, duration }
//   frame(i)          draw frame i; returns { ms, drawn }
//   png()             the current frame as a PNG data: URL (with its alpha)
//   stats({cover})    the current frame, measured: the flash grid (checks.flashCells), how much is drawn, and with
//                     cover, how many pixels are not opaque (a stinger's cover window)
//   pixelChecks()     contrast, safe area and overlaps of text, read from rendered frames
import { prepare } from './spec.js'
import { maxScale } from './budget.js'
import { layoutText } from './layout.js'
import { seedParticles } from './particles.js'
import { buildLogo, warmLogo } from './three3d.js'
import { drawFrame } from './draw.js'
import { layoutChecks, textHold, ringContrast, flashCells, SAFE } from './checks.js'
import { cmapOf } from './cmap.js'
import { quote } from './text.js'

const canvas = document.createElement('canvas')
const g = canvas.getContext('2d', { alpha: true, willReadFrequently: true })
const cmaps = new Map()
let cur = null

async function fonts() {
  for (const [name, file] of [['Geist', '../fonts/Geist.ttf'], ['Geist Mono', '../fonts/GeistMono.ttf']]) {
    if (!cmaps.has(name)) cmaps.set(name, cmapOf(await (await fetch(file)).arrayBuffer()))
  }
}
async function decode(url) {
  const im = new Image(); im.decoding = 'sync'; im.src = url
  await im.decode()
  if (!im.naturalWidth || im.naturalWidth > 8192 || im.naturalHeight > 8192) throw new Error(`image is ${im.naturalWidth}×${im.naturalHeight}; at most 8192×8192`)
  return im
}

// an image drawn many times is rasterised once, no larger than it can ever be drawn (twice the frame's long side):
// an 8192 px SVG is not redrawn from its vector form on every frame
function raster(im, W, H, need) {
  const cap = Math.min(2 * Math.max(W, H), need || Infinity), k = Math.min(1, cap / Math.max(im.naturalWidth, im.naturalHeight))
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(im.naturalWidth * k)); c.height = Math.max(1, Math.round(im.naturalHeight * k))
  const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(im, 0, 0, c.width, c.height)
  c.naturalWidth = c.width; c.naturalHeight = c.height
  return c
}

async function load(raw) {
  if (cur) { for (const b of cur.R.logos.values()) b.dispose(); cur = null }
  await fonts()
  const P = prepare(raw)
  if (!P.ok) return { ok: false, issues: P.issues }
  const spec = P.spec, [W, H] = spec.size, issues = [...P.issues]
  canvas.width = W; canvas.height = H
  // every weight a text layer uses, loaded before anything is measured: a layout made with a fallback font would
  // not be the layout that gets drawn
  const want = new Set(spec.layers.filter((L) => L.type === 'text').map((L) => `${L.weight} 40px "${L.font}"`))
  await Promise.all([...want].map((f) => document.fonts.load(f)))
  await document.fonts.ready
  const R = { text: new Map(), images: new Map(), particles: new Map(), logos: new Map() }
  for (const [k, url] of Object.entries(spec.assets)) {
    // the largest it is ever drawn: its widest layer, at that layer's largest scale
    const need = Math.max(1, ...spec.layers.filter((L) => L.type === 'image' && L.src === k).map((L) => Math.max(L.w * W, (L.h || 0) * H) * maxScale(L)))
    try { R.images.set(k, raster(await decode(url), W, H, need)) } catch (e) { issues.push({ check: 'invalid_asset', id: k, level: 'error', msg: `Asset ${quote(k)} can't be decoded (${quote(e.message, 80)}): layers that use it are left out`, fix: 'Use a png, jpeg, webp or svg that opens' }) }
  }
  const keep = []
  for (const L of spec.layers) {
    try {
      if (L.type === 'image' && !R.images.has(L.src)) continue
      if (L.type === 'text') R.text.set(L.id, layoutText(g, L, W, H, spec.short))
      if (L.type === 'particles') R.particles.set(L.id, seedParticles(L))
      if (L.type === 'logo3d') {
        const B = await buildLogo(L); R.logos.set(L.id, B); warmLogo(B, W, H)   // shaders compiled now, not in frame 1
        if (B.badChars.length) issues.push({ check: 'logo_glyph', id: L.id, level: 'error', msg: `${quote(L.id)}: the letters ${B.badChars.slice(0, 8).map((c) => quote(c, 4)).join(' ')} do not extrude cleanly in 3D and would render broken`, fix: 'Try another weight, or set those letters as a 2D text layer' })
      }
      keep.push(L)
    } catch (e) { issues.push({ check: 'build_failed', id: L.id, level: 'error', msg: `${quote(L.id)} could not be built (${quote(String(e.message), 80)}): it is left out`, fix: 'Simplify the layer' }) }
  }
  spec.layers = keep
  issues.push(...layoutChecks(spec, R, cmaps))
  cur = { spec, R, frames: Math.max(1, Math.round(spec.duration * spec.fps)) }
  // a 3D logo's first draw onto the frame sets up the copy from WebGL; do it now, so no frame pays for it
  for (const L of spec.layers) if (L.type === 'logo3d') frame(Math.round((L.start + L.end) / 2 * spec.fps))
  return { ok: keep.length > 0, issues, frames: cur.frames, size: spec.size, fps: spec.fps, duration: spec.duration, cover: spec.cover, transparent: !spec.background, layers: keep.length }
}

function frame(i, opts) {
  if (!cur) return { ms: 0, drawn: [], error: 'no card is loaded' }
  const t0 = performance.now(), t = Math.min(i, cur.frames - 1) / cur.spec.fps
  const drawn = drawFrame(g, cur.spec, cur.R, t, opts)
  // Chromium records draw calls and rasterises them later; reading a pixel makes it draw now, so ms is the real cost
  g.getImageData(0, 0, 1, 1)
  return { ms: +(performance.now() - t0).toFixed(1), drawn }
}
const png = () => canvas.toDataURL('image/png')
// the flash grid is read from a 256 × 144 copy of the frame; a stinger's cover is counted on every pixel
const small = document.createElement('canvas'); small.width = 256; small.height = 144
const sg = small.getContext('2d', { willReadFrequently: true })
function stats(opts = {}) {
  sg.clearRect(0, 0, 256, 144); sg.imageSmoothingQuality = 'medium'; sg.drawImage(canvas, 0, 0, 256, 144)
  const d = sg.getImageData(0, 0, 256, 144).data
  let any = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 3) any++
  const out = { cells: Array.from(flashCells(d, 256, 144), (v) => +v.toFixed(5)), any: any / (256 * 144) }
  if (opts.cover) {
    const [W, H] = cur.spec.size, D = g.getImageData(0, 0, W, H).data; let open = 0
    for (let i = 3; i < D.length; i += 4) if (D[i] < 250) open++
    out.uncovered = open; out.pixels = W * H
  }
  return out
}

/** Read text from rendered frames. Each text layer is sampled at five moments across its hold (or its time on screen,
 *  if it never holds still): at each, its drawn box against the safe area, its drawn size, and its contrast as seen
 *  (checks.ringContrast). Every pair of text layers is tested for touching letters at every sampled moment. The worst
 *  of each check is reported once per layer. For a transparent card, compose gets each sample (the drawn region and
 *  the glyph mask) to measure contrast again over the real footage. */
const SAMPLES = [0.02, 0.25, 0.5, 0.75, 0.98]
function region(box, r, W, H) {
  const x0 = Math.max(0, Math.floor(box[0] - r)), y0 = Math.max(0, Math.floor(box[1] - r))
  const x1 = Math.min(W, Math.ceil(box[2] + r)), y1 = Math.min(H, Math.ceil(box[3] + r))
  return x1 > x0 && y1 > y0 ? [x0, y0, x1 - x0, y1 - y0] : null
}
const crop = document.createElement('canvas'), cg = crop.getContext('2d')
function regionPng(D, w, h) { crop.width = w; crop.height = h; cg.putImageData(new ImageData(new Uint8ClampedArray(D), w, h), 0, 0); return crop.toDataURL('image/png') }

function pixelChecks() {
  if (!cur) return { issues: [], texts: [] }
  const { spec, R } = cur, [W, H] = spec.size, S = spec.short, m = SAFE[spec.safe], texts = []
  const safe = [m[0] * W, m[1] * H, W - m[2] * W, H - m[3] * H], fps = spec.fps, last = cur.frames - 1
  const worst = new Map()                              // check|id -> issue, the worst one kept
  const put = (rank, i) => { const k = `${i.check}|${i.id}`, o = worst.get(k); if (!o || rank > o.rank) worst.set(k, { rank, i }) }
  // which frames to sample, and which layers at each
  const at = new Map()
  for (const L of spec.layers) {
    if (L.type !== 'text') continue
    let [a, b] = textHold(L, R.text.get(L.id)); if (!(b > a)) { a = L.start; b = L.end }
    for (const k of SAMPLES) { const f = Math.min(last, Math.max(0, Math.round((a + (b - a) * k) * fps))); if (!at.has(f)) at.set(f, new Set()); at.get(f).add(L.id) }
  }
  const pairs = new Set()
  for (const f of [...at.keys()].sort((x, y) => x - y)) {
    const t = f / fps, ids = at.get(f), drawn = frame(f).drawn, D = new Map(drawn.map((d) => [d.id, d]))
    const seen = []                                    // [id, d, reg, A] for the layers sampled here
    for (const id of ids) {
      const d = D.get(id), L = spec.layers.find((l) => l.id === id); if (!d) continue
      const q = quote(id), [x0, y0, x1, y1] = d.box, r = Math.max(2, Math.round(d.px * 0.06))   // the ring: the letters' immediate edge
      if (spec.safe !== 'none' && (x0 < safe[0] - 1 || y0 < safe[1] - 1 || x1 > safe[2] + 1 || y1 > safe[3] + 1)) {
        const off = x0 < 0 || y0 < 0 || x1 > W || y1 > H
        put(off ? 2 : 1, { check: off ? 'off_frame' : 'safe_area', id, level: off ? 'error' : 'warn', msg: off ? `${q} runs off the frame at ${t.toFixed(2)} s` : `${q} is outside the ${spec.safe} safe area at ${t.toFixed(2)} s (${spec.safe === 'social' ? 'the platform\'s buttons and captions can cover it' : 'it may be cut on some screens'})`, fix: 'Move it in, or make it smaller' })
      }
      const rel = d.px / S
      if (rel < 0.022) put(rel < 0.016 ? 2 : 1, { check: 'text_small', id, level: rel < 0.016 ? 'error' : 'warn', msg: `${q} is drawn at ${(rel * 100).toFixed(1)} % of the short side (${Math.round(d.px)} px) at ${t.toFixed(2)} s: hard to read on a phone`, fix: 'Make it bigger (size, or its scale)' })
      const reg = region(d.box, r, W, H); if (!reg) continue
      seen.push([id, d, reg, g.getImageData(...reg).data, L, r])
    }
    // contrast, as drawn: the frame's own pixels in the glyphs and in a ring around them
    for (const [id, d, reg, A, L, r] of seen) {
      frame(f, { mask: id })
      const M = g.getImageData(...reg).data, q = quote(id), big = d.px >= S * 0.045, need = big ? 3 : 4.5
      let c = ringContrast(A, M, reg[2], reg[3], r)
      if (c && c.unknown) {                            // a transparent card: the footage is behind, unknown here
        texts.push({ id, t, f, px: d.px, big, region: reg, mask: regionPng(M, reg[2], reg[3]), full: regionPng(A, reg[2], reg[3]) })
        const w = ringContrast(A, M, reg[2], reg[3], r, [255, 255, 255]), k = ringContrast(A, M, reg[2], reg[3], r, [0, 0, 0])
        const lo = Math.min(w?.median ?? 99, k?.median ?? 99)
        if (lo < need) put(0.5, { check: 'contrast_unknown', id, level: 'warn', msg: `${q} sits on the footage at ${t.toFixed(2)} s, unknown here: over white it would be ${(w?.median ?? 0).toFixed(1)}:1, over black ${(k?.median ?? 0).toFixed(1)}:1`, fix: 'Add a plate or a shadow, or check it over the real shot (compose does)' })
        continue
      }
      if (!c) continue
      if (c.p10 < need) put(c.median < need ? 3 + (need - c.median) : 1 + (need - c.p10) / 10, { check: 'contrast', id, level: c.median < need ? 'error' : 'warn', msg: `${q} has ${c.median.toFixed(1)}:1 contrast with what is around it at ${t.toFixed(2)} s (${c.p10.toFixed(1)}:1 at its worst parts); ${big ? 'large' : 'small'} text needs ${need}:1`, fix: 'Change the text or background colour, or add a plate' })
    }
    // text over text: any two layers drawn here whose boxes meet, then their letters
    for (let i = 0; i < drawn.length; i++) for (let j = i + 1; j < drawn.length; j++) {
      const a = drawn[i], b = drawn[j], key = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`
      if (pairs.has(key) || a.opacity < 0.3 || b.opacity < 0.3) continue
      const ix0 = Math.max(a.box[0], b.box[0]), iy0 = Math.max(a.box[1], b.box[1]), ix1 = Math.min(a.box[2], b.box[2]), iy1 = Math.min(a.box[3], b.box[3])
      const reg = region([ix0, iy0, ix1, iy1], 0, W, H); if (!reg || ix1 - ix0 <= 2 || iy1 - iy0 <= 2) continue
      frame(f, { mask: a.id }); const MA = g.getImageData(...reg).data
      frame(f, { mask: b.id }); const MB = g.getImageData(...reg).data
      let both = 0, mine = 0; for (let k = 3; k < MA.length; k += 4) { if (MA[k] >= 128) { mine++; if (MB[k] >= 128) both++ } }
      if (both > Math.max(4, mine * 0.002)) { pairs.add(key); const [p, o] = a.id < b.id ? [a.id, b.id] : [b.id, a.id]; put(1, { check: 'text_overlap', id: p, level: 'warn', msg: `${quote(p)} and ${quote(o)} overlap at ${t.toFixed(2)} s: their letters touch`, fix: 'Move one, or show them at different times' }) }
    }
  }
  return { issues: [...worst.values()].map((w) => w.i), texts }
}

window.MOTION = { load, frame, png, stats, pixelChecks, textBoxes: () => cur && [...cur.R.text.entries()].map(([id, T]) => ({ id, px: T.px, lines: T.lines.map((l) => l.s) })), get spec() { return cur?.spec } }
window.ready = true
