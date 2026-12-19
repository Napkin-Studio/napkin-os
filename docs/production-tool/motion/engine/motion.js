// The motion page's driver. window.MOTION:
//   load(spec)        check and prepare a spec; returns { ok, issues, frames, size, fps, duration }
//   frame(i)          draw frame i; returns { ms, drawn }
//   png()             the current frame as a PNG data: URL (with its alpha)
//   stats()           the current frame, measured small: mean luminance of the frame and its quarters, alpha cover
//   pixelChecks()     contrast, safe area and overlaps of text, read from rendered frames
import { prepare } from './spec.js'
import { layoutText } from './layout.js'
import { seedParticles } from './particles.js'
import { buildLogo } from './three3d.js'
import { drawFrame } from './draw.js'
import { layoutChecks, textHold, contrastOf, SAFE, lum } from './checks.js'
import { cmapOf } from './cmap.js'
import { quote } from './text.js'

const canvas = document.createElement('canvas')
const g = canvas.getContext('2d', { alpha: true, willReadFrequently: true })
const small = document.createElement('canvas'); small.width = 64; small.height = 36
const sg = small.getContext('2d', { willReadFrequently: true })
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
    try { R.images.set(k, await decode(url)) } catch (e) { issues.push({ check: 'invalid_asset', id: k, level: 'error', msg: `Asset ${quote(k)} can't be decoded (${quote(e.message, 80)}): layers that use it are left out`, fix: 'Use a png, jpeg, webp or svg that opens' }) }
  }
  const keep = []
  for (const L of spec.layers) {
    try {
      if (L.type === 'image' && !R.images.has(L.src)) continue
      if (L.type === 'text') R.text.set(L.id, layoutText(g, L, W, H, spec.short))
      if (L.type === 'particles') R.particles.set(L.id, seedParticles(L))
      if (L.type === 'logo3d') R.logos.set(L.id, await buildLogo(L))
      keep.push(L)
    } catch (e) { issues.push({ check: 'build_failed', id: L.id, level: 'error', msg: `${quote(L.id)} could not be built (${quote(String(e.message), 80)}): it is left out`, fix: 'Simplify the layer' }) }
  }
  spec.layers = keep
  issues.push(...layoutChecks(spec, R, cmaps))
  cur = { spec, R, frames: Math.max(1, Math.round(spec.duration * spec.fps)) }
  return { ok: keep.length > 0, issues, frames: cur.frames, size: spec.size, fps: spec.fps, duration: spec.duration, cover: spec.cover, transparent: !spec.background, layers: keep.length }
}

function frame(i, opts) {
  const t0 = performance.now(), t = Math.min(i, cur.frames - 1) / cur.spec.fps
  const drawn = drawFrame(g, cur.spec, cur.R, t, opts)
  return { ms: +(performance.now() - t0).toFixed(1), drawn }
}
const png = () => canvas.toDataURL('image/png')
function stats() {
  sg.clearRect(0, 0, 64, 36); sg.imageSmoothingQuality = 'medium'; sg.drawImage(canvas, 0, 0, 64, 36)
  const d = sg.getImageData(0, 0, 64, 36).data
  const q = [0, 0, 0, 0, 0], qn = [0, 0, 0, 0, 0]; let opaque = 0, any = 0
  for (let y = 0; y < 36; y++) for (let x = 0; x < 64; x++) {
    const i = (y * 64 + x) * 4, a = d[i + 3] / 255
    // luminance as it would look over black (an overlay's flashes are measured as drawn)
    const l = lum(d[i] * a, d[i + 1] * a, d[i + 2] * a)
    const k = 1 + (y < 18 ? 0 : 2) + (x < 32 ? 0 : 1)
    q[0] += l; qn[0]++; q[k] += l; qn[k]++
    if (d[i + 3] >= 250) opaque++; if (d[i + 3] > 3) any++
  }
  return { lum: q.map((v, k) => v / qn[k]), cover: opaque / (64 * 36), any: any / (64 * 36) }
}

/** Read text from rendered frames: for each text layer, at the middle of its hold, its drawn box against the safe
 *  area, against other text, and its contrast with what is behind it. */
function pixelChecks() {
  const { spec, R } = cur, [W, H] = spec.size, out = [], m = SAFE[spec.safe], texts = []
  const safe = [m[0] * W, m[1] * H, W - m[2] * W, H - m[3] * H]
  for (const L of spec.layers) {
    if (L.type !== 'text') continue
    const T = R.text.get(L.id), [a, b] = textHold(L, T), t = b > a ? (a + b) / 2 : a, f = Math.min(cur.frames - 1, Math.max(0, Math.round(t * spec.fps)))
    const A1 = frame(f), me = A1.drawn.find((d) => d.id === L.id)
    if (!me) continue
    const A = g.getImageData(0, 0, W, H).data
    const [x0, y0, x1, y1] = me.box, q = quote(L.id)
    texts.push({ id: L.id, t, box: me.box, color: L.color, big: T.px >= spec.short * 0.045, plate: !!L.plate, shadow: !!L.shadow })
    if (spec.safe !== 'none' && (x0 < safe[0] - 1 || y0 < safe[1] - 1 || x1 > safe[2] + 1 || y1 > safe[3] + 1)) {
      const off = x0 < 0 || y0 < 0 || x1 > W || y1 > H
      out.push({ check: off ? 'off_frame' : 'safe_area', id: L.id, level: off ? 'error' : 'warn', msg: off ? `${q} runs off the frame at ${t.toFixed(2)} s` : `${q} is outside the ${spec.safe} safe area at ${t.toFixed(2)} s (${spec.safe === 'social' ? 'the platform\'s buttons and captions can cover it' : 'it may be cut on some screens'})`, fix: 'Move it in, or make it smaller' })
    }
    for (const o of A1.drawn) {
      if (o.id === L.id || o.opacity < 0.3) continue
      const ix = Math.min(x1, o.box[2]) - Math.max(x0, o.box[0]), iy = Math.min(y1, o.box[3]) - Math.max(y0, o.box[1])
      if (ix > 2 && iy > 2 && L.id < o.id) out.push({ check: 'text_overlap', id: L.id, level: 'warn', msg: `${q} and ${quote(o.id)} overlap at ${t.toFixed(2)} s`, fix: 'Move one, or show them at different times' })
    }
    frame(f, { mask: L.id })
    const M = g.getImageData(0, 0, W, H).data
    texts[texts.length - 1].mask = canvas.toDataURL('image/png')
    frame(f, { noGlyphs: L.id })            // everything but this layer's letters (its plate stays: it is background)
    const B = g.getImageData(0, 0, W, H).data
    // the card without this text, as drawn: compose lays it over the real footage to measure the text's contrast
    if (!spec.background) texts[texts.length - 1].under = canvas.toDataURL('image/png')
    const c = contrastOf(M, B, me.box, W, L)
    if (!c) continue
    const big = T.px >= spec.short * 0.045, need = big ? 3 : 4.5
    if (c.unknown) {
      const worst = Math.min(c.white, c.black)
      if (worst < need && !L.plate && !L.shadow) out.push({ check: 'contrast_unknown', id: L.id, level: 'warn', msg: `${q} sits on the footage, unknown here: on white it would be ${c.white.toFixed(1)}:1, on black ${c.black.toFixed(1)}:1`, fix: 'Add a plate or a shadow, or check it over the real shot (compose does)' })
    } else if (c.p10 < need) out.push({ check: 'contrast', id: L.id, level: c.median < need ? 'error' : 'warn', msg: `${q} has ${c.median.toFixed(1)}:1 contrast with what is behind it (${c.p10.toFixed(1)}:1 at its worst parts); ${big ? 'large' : 'small'} text needs ${need}:1`, fix: 'Change the text or background colour, or add a plate' })
  }
  return { issues: out, texts }
}

window.MOTION = { load, frame, png, stats, pixelChecks, textBoxes: () => cur && [...cur.R.text.entries()].map(([id, T]) => ({ id, px: T.px, lines: T.lines.map((l) => l.s) })), get spec() { return cur?.spec } }
window.ready = true
