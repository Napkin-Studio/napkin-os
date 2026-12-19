// Particles as a closed form: where particle i is at time t is worked out from its seeded start, not stepped from
// the frame before. Frame 90 is the same whether frames 0–89 were drawn or not, on any worker, in any order.
import { rng } from './timeline.js'
import { css } from './spec.js'

const KIND = {
  //            speed (short sides/s)  drag   gravity scale  size×   spin    life×  look
  confetti: { v: 0.9, drag: 1.6, g: 0.55, s: 1, spin: 9, shape: 'paper' },
  sparkle: { v: 0.12, drag: 2.5, g: 0.0, s: 1.4, spin: 0, shape: 'star' },
  dust: { v: 0.03, drag: 0.4, g: 0.0, s: 0.6, spin: 0, shape: 'soft' },
  snow: { v: 0.05, drag: 0.6, g: 0.06, s: 0.7, spin: 0, shape: 'soft' },
  bubbles: { v: 0.08, drag: 0.5, g: -0.10, s: 1.3, spin: 0, shape: 'ring' },
  embers: { v: 0.15, drag: 0.8, g: -0.12, s: 0.5, spin: 0, shape: 'glow' },
}

/** The particles of layer L, built once: each one's seeded start values. */
export function seedParticles(L) {
  const R = rng(L.seed * 7919 + 17), k = KIND[L.kind], span = L.end - L.start
  const out = []
  for (let i = 0; i < L.count; i++) {
    const birth = L.burst ? L.start + R() * Math.min(0.12, span * 0.1) : L.start + R() * Math.max(0, span - Math.min(L.life, span) * 0.5)
    const dir = (L.direction + (R() - 0.5) * L.spread) * Math.PI / 180
    // vary (0–1) spreads speed, drag and size between particles: a burst fills its cone instead of leaving as one
    // even ring, because pieces that start fast or catch more air stop at different distances
    const v = L.vary, sp = k.v * L.speed * (1 - 0.85 * v + R() * 1.7 * v)
    const drag = k.drag * (1 - 0.7 * v + R() * 1.4 * v)
    out.push({ drag,
      birth, life: L.life * (0.6 + R() * 0.6),
      x: L.area[0] + R() * L.area[2], y: L.area[1] + R() * L.area[3],
      vx: Math.cos(dir) * sp, vy: Math.sin(dir) * sp,
      size: L.size * k.s * (1 - 0.7 * v + R() * 1.4 * v), color: L.colors[Math.floor(R() * L.colors.length)],
      spin: (R() - 0.5) * 2 * k.spin, phase: R() * Math.PI * 2, flip: 4 + R() * 8, sway: 0.01 + R() * 0.03, aspect: 0.4 + R() * 0.5,
    })
  }
  return out
}

/** Draw layer L's particles at time t on context g (W × H, short side S). */
export function drawParticles(g, L, P, t, W, H, S, opacity) {
  const k = KIND[L.kind], G = k.g * L.gravity
  for (const p of P) {
    const a = t - p.birth; if (a < 0 || a > p.life) continue
    // velocity decays with drag d: distance v(1 - e^-da)/d; gravity accumulates on top
    const dk = (1 - Math.exp(-p.drag * a)) / p.drag
    let x = p.x * W + p.vx * S * dk, y = p.y * H + p.vy * S * dk + 0.5 * G * S * a * a
    if (L.kind === 'snow' || L.kind === 'confetti') x += Math.sin(p.phase + a * 2.2) * p.sway * S
    const fadeIn = Math.min(1, a / 0.08), fadeOut = Math.min(1, (p.life - a) / Math.min(0.6, p.life * 0.35))
    let alpha = opacity * Math.max(0, Math.min(fadeIn, fadeOut)) * p.color[3]
    const r = p.size * S
    if (alpha <= 0.003 || x < -r * 3 || x > W + r * 3 || y < -r * 3 || y > H + r * 3) continue
    g.save(); g.translate(x, y)
    switch (k.shape) {
      case 'paper': {                      // a paper rectangle that turns and flips as it falls
        g.rotate(p.phase + p.spin * a)
        const f = Math.cos(p.phase + p.flip * a)
        g.scale(1, Math.max(0.08, Math.abs(f)))
        g.fillStyle = css(p.color, alpha * (0.75 + 0.25 * Math.abs(f)))
        g.fillRect(-r, -r * p.aspect, 2 * r, 2 * r * p.aspect)
        break
      }
      case 'star': {                       // a four-point twinkle
        const tw = 0.35 + 0.65 * Math.abs(Math.sin(p.phase + a * 5))
        g.fillStyle = css(p.color, alpha * tw)
        const q = r * tw * 1.8, w = r * 0.22
        g.beginPath(); g.moveTo(0, -q); g.quadraticCurveTo(w, -w, q, 0); g.quadraticCurveTo(w, w, 0, q); g.quadraticCurveTo(-w, w, -q, 0); g.quadraticCurveTo(-w, -w, 0, -q); g.fill()
        break
      }
      case 'soft': case 'glow': {
        const fl = k.shape === 'glow' ? 0.6 + 0.4 * Math.abs(Math.sin(p.phase + a * 11)) : 1
        const gr = g.createRadialGradient(0, 0, 0, 0, 0, r)
        gr.addColorStop(0, css(p.color, alpha * fl)); gr.addColorStop(1, css(p.color, 0))
        g.fillStyle = gr; g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.fill()
        break
      }
      case 'ring': {
        g.strokeStyle = css(p.color, alpha * 0.8); g.lineWidth = Math.max(1, r * 0.12)
        g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.stroke()
        g.fillStyle = css([255, 255, 255, 1], alpha * 0.5); g.beginPath(); g.arc(-r * 0.35, -r * 0.35, r * 0.18, 0, Math.PI * 2); g.fill()
        break
      }
    }
    g.restore()
  }
}
