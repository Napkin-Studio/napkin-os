// Checks on what is drawn. Layout checks read the text layout the renderer uses; pixel checks read rendered frames.
// Each issue: { check, id, level: 'error' | 'warn', msg, fix }. An error means the card should not go out as it is.
import { quote } from './text.js'
import { holdOf } from './timeline.js'

// Safe areas, as fractions of the frame: [left, top, right, bottom] margins. Broadcast title-safe is 90 % of the
// frame; social (9:16 feeds) keeps clear of the platform's own buttons and captions at the top and bottom.
export const SAFE = { broadcast: [0.05, 0.05, 0.05, 0.05], social: [0.06, 0.12, 0.06, 0.22], none: [0, 0, 0, 0] }
const READ_WPS = 3.3, READ_BASE = 0.4        // about 200 words a minute, plus the time to find the text

/** The window when a text layer is fully revealed and not yet leaving. */
export function textHold(L, T) {
  const unitsDur = L.reveal !== 'none' && L.enter ? Math.max(0, T.units.length - 1) * L.stagger : 0
  return holdOf(L, unitsDur)
}

/** Checks that need only the layout (no pixels). */
export function layoutChecks(spec, R, cmaps) {
  const out = [], S = spec.short
  for (const L of spec.layers) {
    if (L.type === 'logo3d' && L.text && cmaps.get(L.font)) {
      const miss = [...new Set([...L.text].filter((ch) => /\S/.test(ch) && !cmaps.get(L.font).has(ch.codePointAt(0))))]
      if (miss.length) out.push({ check: 'font_missing', id: L.id, level: 'error', msg: `${quote(L.id)}: ${L.font} has no ${miss.slice(0, 8).map((c) => quote(c, 4)).join(' ')}: 3D letters can only be made from glyphs the font has; those are left blank`, fix: 'Use letters the font has, or a 2D text layer' })
    }
    if (L.type !== 'text') continue
    const T = R.text.get(L.id), q = quote(L.id)
    if (T.cut) out.push({ check: 'text_cut', id: L.id, level: 'error', msg: `${q} doesn't fit its box even at ${Math.round(T.px)} px: it was cut to ${quote(T.lines.map((l) => l.s).join(' '), 60)}`, fix: 'Shorten the words, widen the box (w, h) or allow more lines (maxLines)' })
    else if (T.shrunk) out.push({ check: 'text_shrunk', id: L.id, level: 'warn', msg: `${q} was set at ${Math.round(T.px)} px, not the ${Math.round(L.size * S)} px asked for, to fit its box`, fix: 'Shorten it or widen the box to keep the size' })
    if (T.px < S * 0.022) out.push({ check: 'text_small', id: L.id, level: T.px < S * 0.016 ? 'error' : 'warn', msg: `${q} is ${Math.round(T.px)} px on a ${S} px short side (${(T.px / S * 100).toFixed(1)} %): too small to read on a phone`, fix: 'Keep type at least 2.2 % of the short side (24 px at 1080p)' })
    if (T.hyphen) out.push({ check: 'text_hyphenated', id: L.id, level: 'warn', msg: `${q} has a word too long for its line: it was split with a hyphen`, fix: 'Check the break reads well, or widen the box' })
    const cm = cmaps.get(L.font)
    if (cm) {
      const miss = [...new Set([...L.text].filter((ch) => /[\p{L}\p{N}\p{P}\p{S}]/u.test(ch) && !cm.has(ch.codePointAt(0))))]
      if (miss.length) out.push({ check: 'font_fallback', id: L.id, level: 'warn', msg: `${q}: ${L.font} has no ${miss.slice(0, 8).map((c) => quote(c, 4)).join(' ')}${miss.length > 8 ? ` and ${miss.length - 8} more` : ''}: this machine's fallback font draws them, and the look may not match`, fix: 'Check those characters on the rendered card' })
    }
    const [a, b] = textHold(L, T), need = READ_BASE + T.words / READ_WPS
    if (b - a < need - 1e-6) out.push({ check: 'read_time', id: L.id, level: 'warn', msg: `${q} is fully on screen for ${Math.max(0, b - a).toFixed(1)} s; ${T.words} word${T.words === 1 ? '' : 's'} need about ${need.toFixed(1)} s to read`, fix: `Hold it at least ${need.toFixed(1)} s (end later, or a shorter enter or exit)` })
  }
  if (Object.keys(spec.palette).length) {
    const pal = Object.values(spec.palette).map((c) => c.slice(0, 3).join(',')), ok = new Set([...pal, '255,255,255', '0,0,0'])
    for (const L of spec.layers) for (const c of [L.color, ...(L.colors || [])]) if (c && c[3] > 0 && !ok.has(c.slice(0, 3).join(','))) { out.push({ check: 'off_palette', id: L.id, level: 'warn', msg: `${quote(L.id)} uses rgb(${c.slice(0, 3).join(', ')}), which is not in the palette`, fix: 'Use a palette colour' }); break }
  }
  return out
}

/** WCAG relative luminance of an sRGB colour 0–255. */
export const lum = (r, g, b) => { const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b) }
export const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)

/** Contrast of a text layer against what is behind it. M is the layer's glyphs alone (drawn white on nothing:
 *  its alpha is exactly where the letters are), B the frame without the layer. Each glyph pixel's background is B
 *  there. When B is mostly transparent under the letters (an overlay card), the background is the footage, unknown
 *  here: the result says so and gives the cases against white and against black. */
export function contrastOf(M, B, box, W, L) {
  const [x0, y0, x1, y1] = box.map(Math.round), lt = lum(...L.color)
  const rs = []; let clear = 0, n = 0
  for (let y = Math.max(0, y0); y < y1; y++) {
    if (y * W * 4 >= M.length) break
    for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) {
      const i = (y * W + x) * 4
      if (M[i + 3] < 200) continue          // not inside a letter (edges are anti-aliased, and not the letter's colour)
      n++
      if (B[i + 3] < 200) { clear++; continue }
      rs.push(ratio(lt, lum(B[i], B[i + 1], B[i + 2])))
    }
  }
  if (!n) return null
  if (clear / n > 0.5) return { unknown: true, white: ratio(lt, 1), black: ratio(lt, 0), n }
  rs.sort((a, b) => a - b)
  return { p10: rs[Math.floor(rs.length * 0.1)], median: rs[Math.floor(rs.length / 2)], n }
}

/** Photosensitive flashes (WCAG 2.3.1 general flash): a flash is a pair of opposing changes in relative luminance
 *  of at least 0.1 where the darker state is below 0.8, over a quarter or more of the frame. More than 3 in any one
 *  second fails. frames: per frame, the mean luminance of the whole frame and of its four quarters. */
export function flashes(frames, fps) {
  const regions = frames.length ? frames[0].length : 0, worst = { count: 0, at: 0 }
  for (let r = 0; r < regions; r++) {
    // the turning points of the luminance curve, keeping only swings of at least 0.1 with a dark side under 0.8
    const ev = []; let lo = frames[0][r], hi = frames[0][r], dir = 0, last = frames[0][r]
    for (let f = 1; f < frames.length; f++) {
      const v = frames[f][r]
      if (dir >= 0 && v < hi - 0.1 && Math.min(v, hi) < 0.8) { ev.push(f); dir = -1; lo = v; hi = v }
      else if (dir <= 0 && v > lo + 0.1 && Math.min(v, lo) < 0.8) { ev.push(f); dir = 1; hi = v; lo = v }
      hi = Math.max(hi, v); lo = Math.min(lo, v); last = v
    }
    void last
    // a flash is two opposing changes: count pairs in any 1 s window
    for (let i = 0; i < ev.length; i++) {
      let j = i; while (j < ev.length && ev[j] - ev[i] < fps) j++
      const count = Math.floor((j - i) / 2)
      if (count > worst.count) { worst.count = count; worst.at = ev[i] / fps; worst.region = r }
    }
  }
  return worst
}

/** Contrast of text as it is actually drawn. A is the rendered frame (RGBA) cropped to a region, M the layer's glyph
 *  mask over the same region (alpha = where its letters are), rw × rh the region's size, r the ring's width in px.
 *  The letters' colour is read from A inside the glyphs; their background from A in a thin ring around them. So
 *  everything that changes what a viewer sees counts: opacity, colour alpha, blend modes, layers drawn on top, a
 *  plate, a halo shadow; and nothing that is invisible does. `over` composites A onto a solid colour first (for a
 *  transparent card: over white and over black, or over the real footage, done by the caller). */
export function ringContrast(A, M, rw, rh, r, over = null) {
  // the glyphs' core: pixels the letters cover fully (small text has few; then nearly fully)
  const n = rw * rh, core = new Uint8Array(n)
  let any = 0
  for (const cut of [250, 200]) { any = 0; for (let i = 0; i < n; i++) { core[i] = M[i * 4 + 3] >= cut ? 1 : 0; any += core[i] } if (any >= 12) break }
  if (!any) return null
  // the ring: pixels within r of a glyph, not touched by the glyph at all (anti-aliased edges excluded)
  const near = dilate(core, rw, rh, r)
  const pix = (i) => {
    const a = A[i * 4 + 3] / 255
    if (!over) return [A[i * 4], A[i * 4 + 1], A[i * 4 + 2], a]
    return [A[i * 4] * a + over[0] * (1 - a), A[i * 4 + 1] * a + over[1] * (1 - a), A[i * 4 + 2] * a + over[2] * (1 - a), 1]
  }
  const gl = [], bl = []; let clear = 0, ringN = 0
  for (let i = 0; i < n; i++) {
    if (core[i]) { const p = pix(i); gl.push(lum(p[0], p[1], p[2])) }
    else if (near[i] && M[i * 4 + 3] === 0) { const p = pix(i); ringN++; if (p[3] < 0.8) { clear++; continue } bl.push(lum(p[0], p[1], p[2])) }
  }
  if (!ringN) return null
  if (clear / ringN > 0.5) return { unknown: true }
  // the letters' colour: their purest pixels, at the end of the range away from the background (anti-aliasing and
  // hinting blend the rest with it). Text faded into its background has no such pixels and still reads as faded.
  gl.sort((a, b) => a - b); bl.sort((a, b) => a - b)
  const bm = bl[Math.floor(bl.length / 2)], gm = gl[Math.floor(gl.length / 2)]
  const g = gm >= bm ? gl[Math.floor((gl.length - 1) * 0.9)] : gl[Math.floor((gl.length - 1) * 0.1)]
  const rs = bl.map((b) => ratio(g, b)).sort((a, b) => a - b)
  // p10 is reported as the worst parts: a fifth of the edge below the bar (not a passing confetti piece) is a warning
  return { p10: rs[Math.floor(rs.length * 0.2)], median: rs[Math.floor(rs.length / 2)], n: gl.length }
}
function dilate(src, w, h, r) {                  // square dilation, separable: rows then columns
  const a = new Uint8Array(w * h), b = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) { let last = -1e9; for (let x = 0; x < w; x++) { if (src[y * w + x]) last = x; if (x - last <= r) a[y * w + x] = 1 } last = 1e9; for (let x = w - 1; x >= 0; x--) { if (src[y * w + x]) last = x; if (last - x <= r) a[y * w + x] = 1 } }
  for (let x = 0; x < w; x++) { let last = -1e9; for (let y = 0; y < h; y++) { if (a[y * w + x]) last = y; if (y - last <= r) b[y * w + x] = 1 } last = 1e9; for (let y = h - 1; y >= 0; y--) { if (a[y * w + x]) last = y; if (last - y <= r) b[y * w + x] = 1 } }
  return b
}

/** The flash grid: GW × GH cells, each the mean relative luminance and the mean linear R, G, B of its pixels. */
export const GW = 32, GH = 18
const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }
/** Cells from an RGBA image of any size (w × h). Returns Float32Array(GW*GH*4): lum, R, G, B per cell. */
export function flashCells(D, w, h) {
  const out = new Float32Array(GW * GH * 4), cnt = new Float32Array(GW * GH)
  for (let y = 0; y < h; y++) {
    const cy = Math.min(GH - 1, Math.floor(y * GH / h))
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, c = cy * GW + Math.min(GW - 1, Math.floor(x * GW / w)), a = D[i + 3] / 255
      const r = lin(D[i]) * a, g = lin(D[i + 1]) * a, b = lin(D[i + 2]) * a
      out[c * 4] += 0.2126 * r + 0.7152 * g + 0.0722 * b; out[c * 4 + 1] += r; out[c * 4 + 2] += g; out[c * 4 + 3] += b; cnt[c]++
    }
  }
  for (let c = 0; c < GW * GH; c++) for (let k = 0; k < 4; k++) out[c * 4 + k] /= cnt[c] || 1
  return out
}

/** Photosensitive flashes, WCAG 2.3.1, on the cell grid.
 *  - General flash: opposing changes in relative luminance of at least 0.1, the darker state below 0.8.
 *  - Red flash: opposing changes in (R − G − B) × 320 (clipped at 0) of more than 20, with a saturated red
 *    (R / (R + G + B) ≥ 0.8) on one side.
 *  A cell flashes too often when it has more than 3 flashes (pairs of opposing changes) in any one second. The card
 *  fails when, in any second, the cells that flash too often cover more than a quarter of any 10° field of view
 *  (taken as a third of the frame's width by a third of its height: WCAG's 341 × 256 on 1024 × 768).
 *  frames: an array of flashCells() results. */
export function flashCheck(frames, fps) {
  const N = frames.length, C = GW * GH, worst = { count: 0, at: 0, kind: 'general', area: 0 }
  if (N < 2) return worst
  const events = (val, swing, dark) => {          // per cell: frame indices of opposing changes
    const ev = Array.from({ length: C }, () => [])
    for (let c = 0; c < C; c++) {
      let lo = val(0, c), hi = lo, dir = 0
      for (let f = 1; f < N; f++) {
        const v = val(f, c)
        if (dir >= 0 && v < hi - swing && dark(Math.min(v, hi), f, c)) { ev[c].push(f); dir = -1; lo = hi = v }
        else if (dir <= 0 && v > lo + swing && dark(Math.min(v, lo), f, c)) { ev[c].push(f); dir = 1; lo = hi = v }
        hi = Math.max(hi, v); lo = Math.min(lo, v)
      }
    }
    return ev
  }
  const L = (f, c) => frames[f][c * 4]
  const redV = (f, c) => Math.max(0, frames[f][c * 4 + 1] - frames[f][c * 4 + 2] - frames[f][c * 4 + 3]) * 320
  const sat = (f, c) => { const r = frames[f][c * 4 + 1], s = r + frames[f][c * 4 + 2] + frames[f][c * 4 + 3]; return s > 0 && r / s >= 0.8 }
  const kinds = [
    ['general', events(L, 0.1, (v) => v < 0.8)],
    ['red', events(redV, 20, (v, f, c) => sat(f, c) || sat(f - 1, c))],
  ]
  const fw = Math.max(1, Math.round(GW / 3)), fh = Math.max(1, Math.round(GH / 3)), need = 0.25 * fw * fh
  for (const [kind, ev] of kinds) {
    // events per cell as prefix counts, so a one-second window costs one subtraction per cell
    const cum = Array.from({ length: C }, (_, c) => { const a = new Int32Array(N + 1); let k = 0, j = 0; const e = ev[c]; for (let f = 0; f < N; f++) { while (j < e.length && e[j] === f) { k++; j++ } a[f + 1] = k } return a })
    const starts = [...new Set(ev.flat())].sort((a, b) => a - b)
    const sat2 = new Int32Array((GW + 1) * (GH + 1))
    for (const s of starts) {
      const e = Math.min(N, s + fps); let maxCount = 0
      sat2.fill(0)
      for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
        const c = y * GW + x, k = Math.floor((cum[c][e] - cum[c][s]) / 2), bad = k > 3 ? 1 : 0
        if (k > maxCount) maxCount = k
        sat2[(y + 1) * (GW + 1) + x + 1] = bad + sat2[y * (GW + 1) + x + 1] + sat2[(y + 1) * (GW + 1) + x] - sat2[y * (GW + 1) + x]
      }
      if (maxCount <= 3) continue
      // the largest share of any field of view that flashes too often (summed-area table)
      let area = 0
      for (let y = 0; y + fh <= GH; y++) for (let x = 0; x + fw <= GW; x++) {
        const n = sat2[(y + fh) * (GW + 1) + x + fw] - sat2[y * (GW + 1) + x + fw] - sat2[(y + fh) * (GW + 1) + x] + sat2[y * (GW + 1) + x]
        if (n > area) area = n
      }
      if (area > need && maxCount > worst.count) Object.assign(worst, { count: maxCount, at: s / fps, kind, area: area / (fw * fh) })
    }
  }
  return worst
}
