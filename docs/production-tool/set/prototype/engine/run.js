// The test page's driver: compile a plan, build it, render cameras, report. window.runPlan(plan, opts).
import * as THREE from 'three'
import { Atlas } from './signs.js'
import { compile, applyProposal, occlusion } from './plan.js'
import { createScene } from './scene.js'
import * as G from './geom.js'
import { buildPrompt } from './prompt.js'

let crowdFactory = null
try { const m = await import('./crowd.js'); crowdFactory = m.createCrowd } catch (e) { console.warn('crowd.js not ready', e.message) }

await document.fonts.load('700 40px Geist'); await document.fonts.load('600 20px "Geist Mono"')
const Q = new URLSearchParams(location.search), W = +(Q.get('w') || 1600), H = +(Q.get('h') || 900)
const canvas = document.getElementById('gl'); canvas.width = W; canvas.height = H; canvas.style.width = W + 'px'; canvas.style.height = H + 'px'
const S = createScene(canvas, W, H)
const longTasks = []; try { new PerformanceObserver((l) => { for (const e of l.getEntries()) longTasks.push({ start: e.startTime, ms: e.duration }) }).observe({ type: 'longtask', buffered: true }) } catch {}
let last = null

window.runPlan = (plan, { mode = 'full', images = {}, crowdOpts = {} } = {}) => {
  const t0 = performance.now(); const atlas = new Atlas()
  const C = compile(plan, { atlas, mode, images })
  const tc = performance.now()
  const L = S.load(C, atlas, { mode, images, crowdFactory, crowdOpts })
  const buildMs = performance.now() - t0
  last = { C, L, atlas, plan, t0 }
  const counts = {}; for (const r of C.items.values()) counts[r.kind] = (counts[r.kind] || 0) + 1
  return { name: plan.name, buildMs: Math.round(buildMs), compileMs: Math.round(tc - t0), people: C.spots.length, parts: C.parts.list.length, batches: L.batches, atlas: atlas.stats(), census: S.census(), counts, issues: C.issues, cams: C.cams.map((c) => c.name) }
}
/** A camera at time t: attached cameras ride their host (wheel.gondola[i]). */
function resolveCam(c, t) {
  if (!c.attach) return c
  const m = /^(\w+)\.gondola\[(\d+)\]$/.exec(c.attach); const r = m && last.C.items.get(m[1]); if (!r) return null
  const it = r.it, R0 = (it.r ?? 14) - 1.2, cy = it.hub_h ?? (it.r ?? 14) + 2.5, n = it.gondolas ?? 12, spin = it.spin ?? (it.turn_s_per_rev ? 2 * Math.PI / it.turn_s_per_rev : 0.06)
  const a = 2 * Math.PI * (+m[2]) / n + t * spin, ly = cy + Math.sin(a) * R0, lz = Math.cos(a) * R0
  const toW = (px, py, pz) => { const [ox, oz] = G.rot(px, lz + pz, r.pos.yaw); return [r.pos.x + ox, ly + py, r.pos.z + oz] }
  return { ...c, pos: toW(...c.pos), look: toW(...c.look) }
}
window.shoot = (name, t = 10, hype = 0.6) => {
  const c0 = last.C.cams.find((c) => c.name === name); if (!c0) return null
  const c = resolveCam(c0, t); last.L.update(t); const t1 = performance.now(); const r = S.render(c, t, hype); r.frameMs = +(performance.now() - t1).toFixed(1); return r
}
/** The canvas as RGBA bytes (after a shoot), read through a 2D canvas. */
const rb = document.createElement('canvas'); rb.width = W; rb.height = H; const rbx = rb.getContext('2d', { willReadFrequently: true })
window.pixels = () => { rbx.clearRect(0, 0, W, H); rbx.drawImage(canvas, 0, 0); return rbx.getImageData(0, 0, W, H).data }
window.hashPixels = () => { const d = window.pixels(); let h = 2166136261; for (let i = 0; i < d.length; i += 7) { h ^= d[i]; h = Math.imul(h, 16777619) } return (h >>> 0).toString(16) }
window.SET = { get last() { return last }, S, THREE, G, compile, applyProposal, occlusion, buildPrompt, resolveCam, longTasks, W, H }
window.labels = (name) => { const c = last.C.cams.find((x) => x.name === name); const out = {}; for (const r of last.C.items.values()) if (r.pos && r.h && !r.group) out[r.id] = S.project(r.pos.x, r.h + 1, r.pos.z, c); return out }
window.ready = true
