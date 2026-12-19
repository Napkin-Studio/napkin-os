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
