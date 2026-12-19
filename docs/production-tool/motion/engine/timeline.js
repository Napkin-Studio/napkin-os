// Time: eases, keyframes, and the enter/exit presets. Everything here is a pure function of (layer, t): no state,
// no clock, no randomness, so any frame can be drawn alone, in any order, on any worker, and come out the same.

const B = (x1, y1, x2, y2) => {          // CSS cubic-bezier, solved by Newton then bisection
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx, cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by
  const X = (t) => ((ax * t + bx) * t + cx) * t, Y = (t) => ((ay * t + by) * t + cy) * t, dX = (t) => (3 * ax * t + 2 * bx) * t + cx
  return (x) => {
    if (x <= 0) return 0; if (x >= 1) return 1
    let t = x
    for (let i = 0; i < 8; i++) { const e = X(t) - x, d = dX(t); if (Math.abs(e) < 1e-7) return Y(t); if (Math.abs(d) < 1e-6) break; t -= e / d }
    let lo = 0, hi = 1; t = x
    for (let i = 0; i < 40; i++) { const v = X(t); if (Math.abs(v - x) < 1e-7) break; if (v < x) lo = t; else hi = t; t = (lo + hi) / 2 }
    return Y(t)
  }
}
const pow = (p) => [(k) => k ** p, (k) => 1 - (1 - k) ** p, (k) => (k < 0.5 ? 2 ** (p - 1) * k ** p : 1 - (-2 * k + 2) ** p / 2)]
const [inQuad, outQuad, inOutQuad] = pow(2), [inCubic, outCubic, inOutCubic] = pow(3), [inQuart, outQuart, inOutQuart] = pow(4)
const outBack = (k) => { const c = 1.70158; return 1 + (c + 1) * (k - 1) ** 3 + c * (k - 1) ** 2 }
const inBack = (k) => { const c = 1.70158; return (c + 1) * k ** 3 - c * k * k }
const inExpo = (k) => (k <= 0 ? 0 : 2 ** (10 * k - 10)), outExpo = (k) => (k >= 1 ? 1 : 1 - 2 ** (-10 * k))
const inOutExpo = (k) => (k <= 0 ? 0 : k >= 1 ? 1 : k < 0.5 ? 2 ** (20 * k - 10) / 2 : (2 - 2 ** (-20 * k + 10)) / 2)
// a damped spring: overshoots about 15 % near k = 0.31, then settles (within 0.3 % by k = 1)
const spring = (k) => (k >= 1 ? 1 : 1 - Math.exp(-6 * k) * Math.cos(10 * k))
export const EASES = {
  linear: (k) => k, inQuad, outQuad, inOutQuad, inCubic, outCubic, inOutCubic, inQuart, outQuart, inOutQuart,
  inExpo, outExpo, inOutExpo, inBack, outBack, spring,
  studio: B(0.2, 0.8, 0.2, 1), smooth: B(0.4, 0, 0.2, 1), snap: B(0.7, 0, 0.1, 1),
}
export const ease = (name, k) => { const f = EASES[name] || EASES.outCubic; const v = f(Math.min(1, Math.max(0, k))); return Number.isFinite(v) ? v : k }

/** A keyframed value at t. keys: [[t, v, ease?], …] sorted by t (validated). The ease on a key shapes the segment
 *  that ends at it. Before the first key and after the last, the end value holds. */
export function keyed(keys, t) {
  if (t <= keys[0][0]) return keys[0][1]
  const n = keys.length; if (t >= keys[n - 1][0]) return keys[n - 1][1]
  let i = 1; while (i < n && keys[i][0] < t) i++
  const [t0, v0] = keys[i - 1], [t1, v1, e] = keys[i]
  if (t1 <= t0) return v1
  return v0 + (v1 - v0) * ease(e || 'inOutCubic', (t - t0) / (t1 - t0))
}

/** What an enter (k from 0 to 1) or an exit (k from 1 to 0) does to a layer. dist is a fraction of the frame. */
export const MOVES = {
  fade: (k) => ({ opacity: k }),
  rise: (k, d = 0.04) => ({ opacity: k, dy: (1 - k) * d }),
  drop: (k, d = 0.04) => ({ opacity: k, dy: -(1 - k) * d }),
  'slide-left': (k, d = 0.08) => ({ opacity: Math.min(1, k * 2), dx: (1 - k) * d }),
  'slide-right': (k, d = 0.08) => ({ opacity: Math.min(1, k * 2), dx: -(1 - k) * d }),
  'slide-up': (k, d = 0.08) => ({ opacity: Math.min(1, k * 2), dy: (1 - k) * d }),
  'slide-down': (k, d = 0.08) => ({ opacity: Math.min(1, k * 2), dy: -(1 - k) * d }),
  scale: (k) => ({ opacity: k, scale: 0.85 + 0.15 * k }),
  pop: (k) => ({ opacity: Math.min(1, k * 3), scale: k }),
  // directions name the way the edge moves, as slide-* and ffmpeg's wipeleft do: wipe-left reveals from the right edge
  'wipe-left': (k) => ({ clip: { side: 'right', k } }),
  'wipe-right': (k) => ({ clip: { side: 'left', k } }),
  'wipe-up': (k) => ({ clip: { side: 'up', k } }),
  'wipe-down': (k) => ({ clip: { side: 'down', k } }),
  draw: (k) => ({ progress: k }),
  blur: (k) => ({ opacity: k, blur: (1 - k) * 0.02 }),
  none: () => ({}),
}
const DEFAULT_EASE = { pop: 'outBack', draw: 'inOutCubic' }

/** The state of a layer at t: position, scale, rotation, opacity, clip, progress, blur, and for text the share of
 *  each unit (word, letter, line) shown. null when the layer is not on screen at t. */
export function stateAt(L, t, D) {
  if (t < L.start || t >= L.end) return null
  const s = { x: L.x, y: L.y, scale: L.scale, scaleX: 1, scaleY: 1, rotate: L.rotate, opacity: L.opacity, progress: 1, clip: null, blur: 0, unit: 1 }
  for (const [p, keys] of Object.entries(L.animate || {})) s[p] = keyed(keys, t)
  const apply = (m) => {
    if (m.opacity != null) s.opacity *= m.opacity
    if (m.dx) s.x += m.dx; if (m.dy) s.y += m.dy
    if (m.scale != null) s.scale *= m.scale
    if (m.progress != null) s.progress = Math.min(s.progress, m.progress)
    if (m.blur) s.blur = Math.max(s.blur, m.blur)
    if (m.clip) s.clip = m.clip
  }
  const en = L.enter, ex = L.exit
  if (en && en.style !== 'none') {
    const t0 = L.start + en.delay, k = en.dur > 0 ? (t - t0) / en.dur : t >= t0 ? 1 : 0
    // text that reveals by unit runs its own clock per unit (draw.js); here the whole layer only fades with it
    const kk = ease(en.ease || DEFAULT_EASE[en.style] || 'studio', k)
    if (L.reveal && L.reveal !== 'none' && L.type === 'text') s.unit = Math.max(0, Math.min(1, k))
    else apply(MOVES[en.style](kk, en.dist))
  }
  if (ex && ex.style !== 'none') {
    const t1 = L.end - ex.dur, k = ex.dur > 0 ? 1 - (t - t1) / ex.dur : 1
    if (t >= t1) apply(MOVES[ex.style](ease(ex.ease || 'inCubic', Math.max(0, Math.min(1, k))), ex.dist))
  }
  s.opacity = Math.max(0, Math.min(1, s.opacity))
  return s
}

/** When a layer is fully in: from the end of its enter (or its reveal) to the start of its exit. The checks read
 *  text at the middle of this window, and count it as reading time. */
export function holdOf(L, unitsDur = 0) {
  const a = L.start + (L.enter && L.enter.style !== 'none' ? L.enter.delay + L.enter.dur : 0) + unitsDur
  const b = L.end - (L.exit && L.exit.style !== 'none' ? L.exit.dur : 0)
  return [a, b]
}

/** A seeded generator (mulberry32): particles and grain get the same numbers on every machine. */
export function rng(seed) {
  let a = (seed >>> 0) || 1
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
