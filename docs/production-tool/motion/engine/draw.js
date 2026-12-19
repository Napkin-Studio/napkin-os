// Draw one frame of a prepared spec at time t onto a 2D context. Pure: the picture depends on (spec, t) only.
// Returns what was drawn where (text boxes, in pixels), for the checks.
import { stateAt, ease, MOVES } from './timeline.js'
import { css } from './spec.js'
import { anchorOffset, fontOf } from './layout.js'
import { drawParticles } from './particles.js'
import { drawLogo } from './three3d.js'

const OP = { normal: 'source-over', screen: 'screen', add: 'lighter', multiply: 'multiply', overlay: 'overlay' }

/** The pixel size of a layer's box, before its scale. */
export function boxOf(L, R, W, H, S) {
  switch (L.type) {
    case 'text': { const T = R.text.get(L.id); const p = L.plate ? L.plate.pad * S : 0; return [T.w + 2 * p, T.h + 2 * p] }
    case 'rect': case 'ellipse': case 'gradient': return [L.w * W, L.h * H]
    case 'image': { const im = R.images.get(L.src); const w = L.w * W; const h = L.h ? L.h * H : im ? w * im.height / im.width : w; return [w, h] }
    default: return [0, 0]
  }
}

export function drawFrame(g, spec, R, t, opts = {}) {
  const [W, H] = spec.size, S = spec.short
  g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; g.filter = 'none'
  g.clearRect(0, 0, W, H)
  // opts.mask = id: draw only that text layer's glyphs, opaque white, nothing else (no background, plate, shadow):
  // the exact pixels of its letters, whatever their colour or contrast
  if (spec.background && !opts.mask) { g.fillStyle = css(spec.background); g.fillRect(0, 0, W, H) }
  const drawn = []
  for (const L of spec.layers) {
    if (opts.skip && opts.skip.has(L.id)) continue
    if (opts.mask && L.id !== opts.mask) continue
    let s = stateAt(L, t, spec.duration); if (!s || s.opacity <= 0 || s.scale <= 0) continue
    if (opts.mask) s = { ...s, opacity: 1, blur: 0 }
    g.save()
    g.globalAlpha = s.opacity; g.globalCompositeOperation = opts.mask ? 'source-over' : OP[L.blend]
    if (s.blur > 0) g.filter = `blur(${(s.blur * S).toFixed(2)}px)`
    if (L.shadow && !opts.mask) { g.shadowColor = css(L.shadow.color); g.shadowBlur = L.shadow.blur * S; g.shadowOffsetX = L.shadow.x * S; g.shadowOffsetY = L.shadow.y * S }
    if (L.type === 'logo3d') { drawLogo(g, L, R.logos.get(L.id), s, W, H, S); g.restore(); continue }
    if (L.type === 'particles') { g.shadowColor = 'transparent'; drawParticles(g, L, R.particles.get(L.id), t, W, H, S, 1); g.restore(); continue }
    if (L.type === 'line') { drawLine(g, L, s, W, H, S); g.restore(); continue }
    const [bw, bh] = boxOf(L, R, W, H, S), [ox, oy] = anchorOffset(L.anchor, bw, bh)
    g.translate(s.x * W, s.y * H); g.rotate(s.rotate * Math.PI / 180); g.scale(s.scale * s.scaleX, s.scale * s.scaleY)
    if (s.clip) clipTo(g, s.clip, ox, oy, bw, bh)
    switch (L.type) {
      case 'rect': rect(g, L, ox, oy, bw, bh, S, s); break
      case 'ellipse': ellipse(g, L, ox, oy, bw, bh, S, s); break
      case 'gradient': gradient(g, L, ox, oy, bw, bh); break
      case 'image': image(g, L, R, ox, oy, bw, bh); break
      case 'text': drawn.push(text(g, opts.mask ? { ...L, plate: L.plate && { ...L.plate, color: [0, 0, 0, 0] }, color: [255, 255, 255, 1] } : L, R, s, ox, oy, t, S, opts.noGlyphs === L.id)); break
    }
    g.restore()
  }
  return drawn
}

function clipTo(g, c, x, y, w, h) {
  const k = Math.max(0, Math.min(1, c.k))
  g.beginPath()
  if (c.side === 'left') g.rect(x, y, w * k, h); else if (c.side === 'right') g.rect(x + w * (1 - k), y, w * k, h)
  else if (c.side === 'up') g.rect(x, y + h * (1 - k), w, h * k); else g.rect(x, y, w, h * k)
  g.clip()
}
function rect(g, L, x, y, w, h, S, s) {
  const r = Math.min(L.radius * S, w / 2, h / 2)
  const pw = w * s.progress                       // a bar that grows (progress) from its anchor side
  if (L.gradient) { const gr = g.createLinearGradient(x, y, x + w, y); for (const [o, c] of L.gradient) gr.addColorStop(o, css(c)); g.fillStyle = gr } else g.fillStyle = css(L.color)
  g.beginPath(); g.roundRect(x, y, pw, h, r)
  if (L.color[3] > 0 || L.gradient) g.fill()
  if (L.stroke) { g.shadowColor = 'transparent'; g.strokeStyle = css(L.stroke.color); g.lineWidth = L.stroke.width * S; g.stroke() }
}
function ellipse(g, L, x, y, w, h, S, s) {
  g.beginPath(); g.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * s.progress)
  if (s.progress < 1 && !L.stroke) g.lineTo(x + w / 2, y + h / 2)
  if (L.color[3] > 0) { g.fillStyle = css(L.color); g.fill() }
  if (L.stroke) { g.shadowColor = 'transparent'; g.strokeStyle = css(L.stroke.color); g.lineWidth = L.stroke.width * S; g.lineCap = 'round'; g.stroke() }
}
function gradient(g, L, x, y, w, h) {
  let gr
  if (L.kind === 'radial') { g.translate(x + w / 2, y + h / 2); g.scale(1, h / Math.max(1e-6, w)); gr = g.createRadialGradient(0, 0, 0, 0, 0, w / 2); for (const [o, c] of L.stops) gr.addColorStop(o, css(c)); g.fillStyle = gr; g.beginPath(); g.arc(0, 0, w / 2, 0, Math.PI * 2); g.fill(); return }
  const a = L.angle * Math.PI / 180, cx = x + w / 2, cy = y + h / 2, rx = Math.cos(a) * w / 2, ry = Math.sin(a) * h / 2
  gr = g.createLinearGradient(cx - rx, cy - ry, cx + rx, cy + ry); for (const [o, c] of L.stops) gr.addColorStop(o, css(c))
  g.fillStyle = gr; g.fillRect(x, y, w, h)
}
function image(g, L, R, x, y, w, h) {
  const im = R.images.get(L.src); if (!im) return
  let sx = 0, sy = 0, sw = im.width, sh = im.height, dx = x, dy = y, dw = w, dh = h
  if (L.fit === 'contain') { const k = Math.min(w / sw, h / sh); dw = sw * k; dh = sh * k; dx = x + (w - dw) / 2; dy = y + (h - dh) / 2 }
  else if (L.fit === 'cover') { const k = Math.max(w / sw, h / sh); const cw = w / k, ch = h / k; sx = (sw - cw) / 2; sy = (sh - ch) / 2; sw = cw; sh = ch }
  g.imageSmoothingQuality = 'high'; g.drawImage(im, sx, sy, sw, sh, dx, dy, dw, dh)
}
function drawLine(g, L, s, W, H, S) {
  const [x0, y0] = [L.from[0] * W, L.from[1] * H], [x1, y1] = [L.to[0] * W, L.to[1] * H]
  const dx = (s.x - L.x) * W, dy = (s.y - L.y) * H
  g.translate(dx, dy)
  g.strokeStyle = css(L.color); g.lineWidth = L.width * S * s.scale; g.lineCap = L.cap
  g.beginPath(); g.moveTo(x0, y0); g.lineTo(x0 + (x1 - x0) * s.progress, y0 + (y1 - y0) * s.progress); g.stroke()
}
/** Text: the plate, then the lines or, while a reveal runs, each unit on its own clock. Returns the drawn box. */
function text(g, L, R, s, ox, oy, t, S, noGlyphs = false) {
  const T = R.text.get(L.id), pad = L.plate ? L.plate.pad * S : 0
  if (L.plate) {
    const sh = [g.shadowColor, g.shadowBlur]; g.fillStyle = css(L.plate.color); g.beginPath(); g.roundRect(ox, oy, T.w + 2 * pad, T.h + 2 * pad, Math.min(L.plate.radius * S, (T.h + 2 * pad) / 2)); g.fill()
    g.shadowColor = 'transparent'; void sh
  }
  g.font = fontOf(L, T.px); g.letterSpacing = `${L.tracking}em`; g.textBaseline = 'middle'; g.textAlign = 'left'; g.fillStyle = css(L.color)
  const x0 = ox + pad, y0 = oy + pad
  if (noGlyphs) {}                     // the layer as background for its own letters: its plate only
  else if (L.reveal !== 'none' && s.unit < 1 && L.enter && T.units.length) {
    const en = L.enter, n = T.units.length
    T.units.forEach((u, i) => {
      const t0 = L.start + en.delay + i * L.stagger, k = en.dur > 0 ? (t - t0) / en.dur : t >= t0 ? 1 : 0
      if (k <= 0) return
      const m = MOVES[en.style](ease(en.ease || (en.style === 'pop' ? 'outBack' : 'studio'), Math.min(1, k)), en.dist)
      g.save(); g.globalAlpha *= m.opacity ?? 1
      const cx = x0 + u.x + u.w / 2, cy = y0 + u.y
      g.translate(cx + (m.dx || 0) * S, cy + (m.dy || 0) * S); if (m.scale != null) g.scale(m.scale, m.scale)
      if (m.clip) { const kk = m.clip.k; g.beginPath(); g.rect(-u.w / 2 - 2, -T.lh / 2, (u.w + 4) * kk, T.lh); g.clip() }
      g.fillText(u.s, -u.w / 2, 0); g.restore()
    })
    void n
  } else for (const ln of T.lines) g.fillText(ln.s, x0 + ln.x, y0 + ln.y)
  const m = g.getTransform()
  const corners = [[ox, oy], [ox + T.w + 2 * pad, oy], [ox, oy + T.h + 2 * pad], [ox + T.w + 2 * pad, oy + T.h + 2 * pad]].map(([x, y]) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f])
  const xs = corners.map((c) => c[0]), ys = corners.map((c) => c[1])
  // the size it is drawn at: the layout size through the transform (scale, scaleY, a parent's scale), the smaller axis
  const px = T.px * Math.min(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d)) / (g.__dpr || 1)
  return { id: L.id, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], opacity: s.opacity, px }
}
