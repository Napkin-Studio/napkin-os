// The frame budget: what a frame costs to draw, estimated from the spec, so a card that would draw slowly is caught
// before it renders. Rates were measured at 1920 × 1080 in headless Chromium on the CPU (SwiftShader), the slowest
// place the engine runs; a frame of any card within the budget draws in under 100 ms there.
//   rates (ms at 1080p): a full-frame fill 0.6, a full-frame gradient 2.7, a full-frame image 12 (blending a picture with transparency), a full-frame blur
//   filter 28, a shadow 0.6 + 6 × its blur per full frame, a 3D logo 26 (it renders the whole frame), a particle
//   0.005 plus its area at the fill rate (2.7 for soft and glowing ones).
// The budget is 70 ms at 1080p and grows with the frame's area above it. At each moment the cost of every layer on
// screen is summed; a layer that would take any moment over the budget first loses its costly effect (a blur, a
// shadow), and if that is not enough it is left out. Either way there is a `budget` issue that says so.
import { quote } from './text.js'

const FULL = 1920 * 1080
const PSIZE = { confetti: 1, sparkle: 1.4, dust: 0.6, snow: 0.7, bubbles: 1.3, embers: 0.5 }
export const maxScale = (L) => {
  let m = Math.max(L.scale ?? 1, 1)
  for (const p of ['scale', 'scaleX', 'scaleY']) for (const k of L.animate?.[p] || []) m = Math.max(m, Math.abs(k[1]))
  if (L.enter?.style === 'pop' || L.exit?.style === 'pop') m *= 1.2
  return Math.min(m, 20)
}
const usesBlur = (L) => L.enter?.style === 'blur' || L.exit?.style === 'blur'

/** Estimated cost (ms) of drawing layer L, with or without its costly effects. */
export function layerCost(L, spec, effects = true) {
  const [W, H] = spec.size, S = spec.short, px = W * H, k = px / FULL, sc = maxScale(L) ** 2
  const frac = (w, h) => Math.min(1, w * h * sc)            // share of the frame it can cover
  let area = 0, rate = 0.6, fixed = 0.02
  switch (L.type) {
    case 'rect': case 'ellipse': area = frac(L.w, L.h); rate = L.gradient ? 2.7 : 0.6; break
    case 'gradient': area = frac(L.w, L.h); rate = 2.7; break
    case 'image': area = frac(L.w, L.h || L.w); rate = 12; break
    case 'line': area = Math.min(1, Math.hypot((L.to[0] - L.from[0]) * W, (L.to[1] - L.from[1]) * H) * L.width * S * sc / px); break
    case 'text': area = frac(L.w, L.h); rate = 0.3; fixed = 0.08 + (L.reveal === 'letters' ? 0.0015 * Math.min(400, L.text.length) : 0); break
    case 'logo3d': return 26 * k
    case 'particles': {
      const r = L.size * (PSIZE[L.kind] || 1) * 1.35 * S, each = Math.min(px, Math.PI * r * r) / px
      return L.count * (0.005 + each * k * (L.kind === 'dust' || L.kind === 'snow' || L.kind === 'embers' ? 2.7 : 0.6))
    }
  }
  let c = fixed + area * rate * k
  if (effects) {
    if (L.shadow) c += area * (0.6 + 6 * L.shadow.blur) * k
    if (usesBlur(L)) c += area * 28 * k
  }
  return c
}

/** Keep the card within the frame budget. Layers are taken in order; issues are pushed to `issues`. */
export function budget(spec, issues) {
  const [W, H] = spec.size, limit = 70 * Math.max(1, (W * H) / FULL)
  const kept = []                                        // [layer, cost]
  const worstWith = (L, c) => {                          // the most expensive moment while L is on screen
    let worst = 0
    for (const t of [L.start, ...kept.map(([o]) => o.start).filter((t) => t > L.start && t < L.end)]) {
      let sum = c; for (const [o, oc] of kept) if (o.start <= t && t < o.end) sum += oc
      worst = Math.max(worst, sum)
    }
    return worst
  }
  const out = []
  for (const L of spec.layers) {
    let c = layerCost(L, spec)
    if (worstWith(L, c) > limit && (L.shadow || usesBlur(L))) {
      const lean = layerCost(L, spec, false)
      if (worstWith(L, lean) <= limit) {
        const what = [L.shadow && 'shadow', usesBlur(L) && 'blur'].filter(Boolean).join(' and ')
        if (L.shadow) L.shadow = null
        if (L.enter?.style === 'blur') L.enter = { ...L.enter, style: 'fade' }
        if (L.exit?.style === 'blur') L.exit = { ...L.exit, style: 'fade' }
        issues.push({ check: 'budget', id: L.id, level: 'warn', msg: `${quote(L.id)}: its ${what} would make frames too slow to draw with everything else on screen; it is drawn without (a blur becomes a fade)`, fix: 'Use fewer or smaller blurred or shadowed layers at the same time' })
        c = lean
      }
    }
    if (worstWith(L, c) > limit && L.type === 'particles') {          // fewer pieces, rather than none
      const per = c / L.count, room = limit - worstWith(L, 0), n = Math.floor(room / per)
      if (n >= 1) {
        issues.push({ check: 'budget', id: L.id, level: 'warn', msg: `${quote(L.id)}: ${L.count} pieces of this size would make frames too slow to draw; it draws ${n}`, fix: 'Use fewer or smaller particles' })
        L.count = n; c = per * n
      }
    }
    if (worstWith(L, c) > limit) {
      issues.push({ check: 'budget', id: L.id, level: 'error', msg: `${quote(L.id)} would make frames too slow to draw (about ${Math.round(worstWith(L, c))} ms with what else is on screen, over ${Math.round(limit)} ms): it is left out`, fix: 'Use fewer, smaller or simpler layers at the same time (3D logos, large particles, gradients and blurs cost the most)' })
      continue
    }
    kept.push([L, c]); out.push(L)
  }
  spec.layers = out
  spec.cost = Math.round(Math.max(0, ...out.map((L) => worstWith(L, 0))))
}
