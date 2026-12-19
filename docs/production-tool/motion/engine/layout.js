// Text layout: the one place a text layer's size, lines and units are worked out. The renderer draws from it and
// the checks read it, so a check is always about what is drawn.
//
// The type is set at the size asked for; if the words don't fit the box at that size in maxLines lines, it shrinks,
// down to the smallest size a phone can read (or the layer's minSize); if they still don't fit, the last line is cut
// with an ellipsis and the layout says so (check text_cut). Lines break only where a reader would: between words
// (Thai and other scripts without spaces get their words from the browser's dictionary), never inside a character
// (an emoji with its skin tone, a letter with its marks). A word too long for any line is split between characters,
// with a hyphen in Latin, Greek and Cyrillic.
const GSEG = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter() : null
export const graphemes = (s) => (GSEG ? [...GSEG.segment(s)].map((x) => x.segment) : [...s])
const WSEG = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'word' }) : null
const HYPHEN_SCRIPT = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u
/** The pieces a line may break between: words with their trailing spaces. */
function tokens(text) {
  if (!WSEG) return text.split(/(?<= )/)
  const out = []
  for (const x of WSEG.segment(text)) { if (/^\s+$/.test(x.segment) && out.length) out[out.length - 1] += x.segment; else if (out.length && !x.isWordLike && !/\s$/.test(out[out.length - 1]) && /^\p{P}+$/u.test(x.segment)) out[out.length - 1] += x.segment; else out.push(x.segment) }
  return out
}
export const fontOf = (L, px) => `${L.weight} ${px}px "${L.font}"`

/** Greedy wrap of tokens at width maxW (px) and size px. Returns lines (strings), or null when a token alone is wider
 *  than the line and split is false. */
function wrap(g, L, toks, px, maxW, split) {
  g.font = fontOf(L, px); g.letterSpacing = `${L.tracking}em`
  const W = (s) => g.measureText(s).width
  const pieces = []; let hy = false
  for (const t of toks) {
    if (W(t.trimEnd()) <= maxW) { pieces.push({ s: t }); continue }
    if (!split) return null
    const gs = graphemes(t); let cur = ''
    for (const ch of gs) { if (cur && W(cur + ch + '-') > maxW) { pieces.push({ s: cur, cont: true }); cur = '' } cur += ch }
    if (cur) pieces.push({ s: cur })
  }
  const lines = []; let cur = ''
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i], next = cur + p.s
    if (cur && W(next.trimEnd()) > maxW) { lines.push(cur); cur = '' }
    cur += p.s
    if (p.cont) { const tail = [...cur].pop(), head = pieces[i + 1] ? [...pieces[i + 1].s][0] : ''; if (HYPHEN_SCRIPT.test(tail) && HYPHEN_SCRIPT.test(head || '')) { cur += '-'; hy = true } lines.push(cur); cur = '' }
  }
  if (cur) lines.push(cur)
  return { lines: lines.map((l) => l.trimEnd()).filter((l) => l), hyphen: hy }
}

/** Lay out a text layer for a frame of size W × H. Returns { px, lh, lines: [{ s, w, x, y }], w, h, shrunk, cut,
 *  hyphen, units } where x, y are relative to the box's top-left, and units are the pieces the reveal animates. */
export function layoutText(g, L, W, H, short) {
  const want = L.size * short, maxW = L.w * W, maxH = L.h * H
  const floor = Math.min(want, L.minSize ? L.minSize * short : Math.max(want * 0.5, short * 0.02))
  const toks = tokens(L.text)
  // fits: few enough lines, short enough, and every line as drawn no wider than the box (a single glyph wider than the
  // box, such as a W in a narrow box, cannot be split and must not pass)
  const fits = (px, split) => { const r = wrap(g, L, toks, px, maxW, split); return r && r.lines.length <= L.maxLines && r.lines.length * px * L.lineHeight <= maxH + 0.5 && r.lines.every((l) => g.measureText(l).width <= maxW + 0.5) ? r : null }
  let px = want, r = fits(px, false) || fits(px, true), shrunk = false, cut = false
  if (!r) {
    shrunk = true
    let lo = floor, hi = want, best = null
    for (const split of [false, true]) { if (best) break; lo = floor; hi = want; if (!fits(lo, split)) continue; for (let i = 0; i < 18; i++) { const m = (lo + hi) / 2; if (fits(m, split)) lo = m; else hi = m } best = fits(lo, split); px = lo }
    r = best
    if (!r) {                       // not even at the floor: keep maxLines lines and cut the last with an ellipsis
      px = floor; cut = true
      const all = wrap(g, L, toks, px, maxW, true) || { lines: [L.text], hyphen: false }
      const n = Math.max(1, Math.min(L.maxLines, Math.floor((maxH + 0.5) / (px * L.lineHeight)))), lines = all.lines.slice(0, n)
      g.font = fontOf(L, px); g.letterSpacing = `${L.tracking}em`
      let last = graphemes(lines[n - 1] || '')
      while (last.length && g.measureText(last.join('') + '…').width > maxW) last.pop()
      lines[n - 1] = last.join('').trimEnd() + '…'
      r = { lines, hyphen: all.hyphen }
    }
  }
  // balance: the narrowest width that keeps the same number of lines (titles read better with even lines)
  if (r.lines.length > 1 && !cut) {
    let lo = maxW * 0.4, hi = maxW, n = r.lines.length
    for (let i = 0; i < 14; i++) { const m = (lo + hi) / 2; const t = wrap(g, L, toks, px, m, r.hyphen); if (t && t.lines.length <= n) hi = m; else lo = m }
    const b = wrap(g, L, toks, px, hi, r.hyphen); if (b && b.lines.length === n) r = b
  }
  g.font = fontOf(L, px); g.letterSpacing = `${L.tracking}em`
  const lh = px * L.lineHeight, widths = r.lines.map((s) => g.measureText(s).width)
  const boxW = Math.max(...widths), boxH = r.lines.length * lh
  const lines = r.lines.map((s, i) => ({ s, w: widths[i], x: L.align === 'left' ? 0 : L.align === 'right' ? boxW - widths[i] : (boxW - widths[i]) / 2, y: i * lh + lh / 2 }))
  // reveal units, each with its own place: whole lines, words, or letters
  const units = []
  if (L.reveal === 'lines') lines.forEach((ln, i) => units.push({ s: ln.s, x: ln.x, y: ln.y, w: ln.w, line: i }))
  else if (L.reveal === 'words' || L.reveal === 'letters') {
    lines.forEach((ln, i) => {
      const parts = L.reveal === 'words' ? tokens(ln.s) : graphemes(ln.s)
      let acc = ''
      for (const p of parts) { const x0 = g.measureText(acc).width; acc += p; if (!p.trim()) continue; units.push({ s: p.trimEnd(), x: ln.x + x0, y: ln.y, w: g.measureText(p.trimEnd()).width, line: i }) }
    })
  }
  if (units.length > 400) units.length = 400
  return { px, lh, lines, w: boxW, h: boxH, shrunk, cut, hyphen: !!r.hyphen, units, words: toks.filter((t) => /[\p{L}\p{N}]/u.test(t)).length }
}

/** Where the anchor sits inside a box of w × h: the offset from the anchor point to the box's top-left. */
export function anchorOffset(anchor, w, h) {
  const ax = /left/.test(anchor) ? 0 : /right/.test(anchor) ? 1 : 0.5
  const ay = /^top/.test(anchor) ? 0 : /^bottom/.test(anchor) ? 1 : 0.5
  return [-ax * w, -ay * h]
}
