// The test page's driver: compile a plan, build it, render cameras, report. window.runPlan(plan, opts).
import * as THREE from 'three'
import { Atlas, artSeq, overridesSince, clearOverrides } from './signs.js'
import { compile, compileAsync, applyProposal, applyProposalAsync, occlusion, yieldToMain, gondolaCam, gondolaPeriod } from './plan.js'
import { createScene } from './scene.js'
import * as G from './geom.js'
import { buildPrompt } from './prompt.js'
import { cleanText, quote } from './text.js'
import { shrinkImages } from './images.js'

let crowdFactory = null
try { const m = await import('./crowd.js'); crowdFactory = m.createCrowd; crowdFactory.steps = m.createCrowdSteps } catch (e) { console.warn('crowd.js not ready', e.message) }

await document.fonts.load('700 40px Geist'); await document.fonts.load('600 20px "Geist Mono"')
await Atlas.loadCmap('Geist', '../fonts/Geist.ttf')
const Q = new URLSearchParams(location.search), W = +(Q.get('w') || 1600), H = +(Q.get('h') || 900)
const canvas = document.getElementById('gl'); canvas.width = W; canvas.height = H; canvas.style.width = W + 'px'; canvas.style.height = H + 'px'
const S = createScene(canvas, W, H)
const longTasks = []; try { new PerformanceObserver((l) => { for (const e of l.getEntries()) longTasks.push({ start: e.startTime, ms: e.duration }) }).observe({ type: 'longtask', buffered: true }) } catch {}
let last = null

export const BUDGET = { calls: 300, tris: 2e6, texMB: 256, refH: 1080 }
/** Compile, fit the art to the texture budget and the cameras, build. Async: the work is cut into slices of a few
 *  milliseconds, so the page never freezes (no main-thread task over 50 ms). */
/** One build at a time is the one that counts: each runPlan takes a number, and a build whose number is no longer
 *  the newest stops at its next step (it never touches the scene, and frees what it made). It resolves with
 *  { superseded: true }. So two quick edits can't leave the older one on screen, or both. */
let gen = 0
window.runPlan = async (plan, opts = {}) => {
  // whatever happens inside, the call settles: a build that fails says so as an issue, never hangs or throws
  try { return await runPlan0(plan, opts) } catch (e) {
    console.error(e)
    return { name: typeof plan?.name === 'string' ? cleanText(plan.name, 80) : null, failed: true, issues: [{ check: 'build_failed', id: 'set', level: 'error', msg: `The set could not be built: ${quote(String(e?.message ?? e), 160)}`, fix: 'Report this plan: it is a bug in the Set engine' }] }
  }
}
async function runPlan0(plan, { mode = 'full', images = {}, crowdOpts = {} } = {}) {
  const my = ++gen, stale = () => my !== gen, dropped = () => ({ name: typeof plan?.name === 'string' ? cleanText(plan.name, 80) : null, superseded: true, issues: [] })
  const t0 = performance.now(), ph = globalThis.__phases, seq0 = artSeq(); ph?.push(['start', t0])
  images = await shrinkImages(images && typeof images === 'object' ? images : {}); ph?.push(['shrunk', performance.now()])
  if (stale()) return dropped()
  let atlas = new Atlas(undefined, undefined, { limitMB: mode === 'full' ? BUDGET.texMB : Infinity }), C = await compileAsync(plan, { atlas, mode, images, stale }), passes = 1
  if (!C) return dropped()
  if (mode === 'full') {
    // close-ups: a surface a camera sees bigger than its cell gets more pixels (up to what its file has)
    const boost = closeUps(C, 1)
    let scale = 1
    if (Object.keys(boost).length || atlas.stats().mb > BUDGET.texMB) { atlas = new Atlas(undefined, undefined, { boost, limitMB: BUDGET.texMB }); C = await compileAsync(plan, { atlas, mode, images, stale }); passes++; if (!C) return dropped() }
    // the texture budget: if the art doesn't fit in 256 MB, every surface is drawn smaller until it does (each pass
    // aims at 90 % of the budget from what the last one measured), and that's said. If even the smallest surfaces
    // (4 % resolution) don't fit, that is said too, as an error: the numbers in the message are what was built.
    if (atlas.stats().mb > BUDGET.texMB) {
      const was = atlas.stats().mb
      for (let k = 0; k < 8 && atlas.stats().mb > BUDGET.texMB && scale > 0.04; k++) {
        scale = Math.max(0.04, scale * Math.min(0.9, Math.sqrt((BUDGET.texMB * 0.9) / atlas.stats().mb)))
        atlas = new Atlas(undefined, undefined, { boost, scale, limitMB: BUDGET.texMB }); C = await compileAsync(plan, { atlas, mode, images, stale }); passes++; if (!C) return dropped()
      }
      // it still doesn't fit: the last pass only measured its overflow, so it is drawn for real
      if (atlas.virtual) { atlas = new Atlas(undefined, undefined, { boost, scale }); C = await compileAsync(plan, { atlas, mode, images, stale }); passes++; if (!C) return dropped() }
      const now = atlas.stats().mb, fits = now <= BUDGET.texMB
      C.issues.push(fits
        ? { check: 'budget_texture', id: 'set', level: 'warn', msg: `The art needs ${was} MB of textures (budget ${BUDGET.texMB} MB): every surface was drawn at ${Math.round(scale * 100)} % resolution to fit (${now} MB)`, fix: 'Fewer distinct artworks, or smaller surfaces', scale: +scale.toFixed(3), mb: now }
        : { check: 'budget_texture', id: 'set', level: 'error', msg: `The art needs ${was} MB of textures (budget ${BUDGET.texMB} MB) and still needs ${now} MB with every surface at ${Math.round(scale * 100)} % resolution: it does not fit (${atlas.stats().cells.toLocaleString('en')} distinct artworks)`, fix: 'Fewer distinct artworks: repeat the same sign, or leave some surfaces plain', scale: +scale.toFixed(3), mb: now })
    }
    for (const s of softSurfaces(C)) C.issues.push(s)
  }
  const tc = performance.now(); ph?.push(['compiled', tc])
  await yieldToMain()
  if (stale()) return dropped()
  const L = await S.loadAsync(C, atlas, { mode, images, crowdFactory, crowdOpts, stale })
  if (!L) return dropped()
  const buildMs = performance.now() - t0; ph?.push(['loaded', performance.now()])
  last = { C, L, atlas, plan, t0 }
  // art swapped in while this build ran went into the atlas that was on screen: put it into this one too
  for (const [id, src] of overridesSince(seq0)) { const r = atlas.replace(id, src, { record: false }); if (r?.pending) await r.done }
  const budgets = await budgetAll(C, stale); if (!budgets) return dropped()
  for (const b of budgets) C.issues.push(b)
  for (const i of C.issues) { i.msg = cleanText(i.msg); if (i.fix) i.fix = cleanText(i.fix); i.id = String(i.id) }   // (ids are data, kept exactly as written: only the text is cleaned)
  const counts = {}; for (const r of C.items.values()) counts[r.kind] = (counts[r.kind] || 0) + 1
  return { name: typeof plan?.name === 'string' ? cleanText(plan.name, 80) : null, buildMs: Math.round(buildMs), compileMs: Math.round(tc - t0), passes, people: C.spots.length, parts: C.parts.list.length, batches: L.batches, atlas: atlas.stats(), census: S.census(), counts, issues: C.issues, cams: C.cams.map((c) => c.name) }
}
/** Every camera's cost, from where it will be: an attached camera (a gondola's) at eight moments of one turn,
 *  and the worst of them is what's said. */
async function budgetAll(C, stale) {
  const fixed = C.cams.filter((c) => !c.attached && !c.attach), out = await S.budgetAsync(fixed, BUDGET, stale); if (!out) return null
  for (const c of C.cams.filter((x) => x.attached || x.attach)) {
    const r = C.items.get(c.hostId); if (!r) continue
    const T = gondolaPeriod(r.it)
    let worst = null
    for (let k = 0; k < 8; k++) {
      const rc = resolveCam(c, T * k / 8, C); if (!rc) break
      const meas = await S.budgetAsync([{ ...rc, attach: undefined, measureOnly: true }], BUDGET, stale); if (!meas) return null
      const v = meas[0]; if (v && (!worst || v.tris > worst.tris || v.calls > worst.calls)) worst = { ...v, t: T * k / 8 }
    }
    if (!worst) continue
    if (worst.calls > BUDGET.calls) out.push({ check: 'budget_calls', id: c.name, level: 'warn', calls: worst.calls, msg: `Camera ${quote(c.name)} (riding ${quote(c.attach)}) will need about ${worst.calls} draw calls at worst (budget ${BUDGET.calls})`, fix: 'Fewer kinds of thing in view, or fewer art pages' })
    if (worst.tris > BUDGET.tris) out.push({ check: 'budget_tris', id: c.name, level: 'warn', tris: Math.round(worst.tris), msg: `Camera ${quote(c.name)} (riding ${quote(c.attach)}) will draw about ${(worst.tris / 1e6).toFixed(2)} M triangles at worst (budget ${BUDGET.tris / 1e6} M)`, fix: 'Fewer detailed structures in view (wheels, rides, trees), or another camera' })
  }
  return out
}
/** Every textured surface, and how many screen pixels wide each eye camera shows it at the reference height. */
function surfaceViews(C) {
  const out = [], e = new THREE.Vector3(), sx = new THREE.Vector3(), q = new THREE.Quaternion()
  const cams = C.cams.filter((c) => !c.plan && !c.attach && c.pos && c.look)
  for (const p of C.parts.list) {
    if (p.prim !== 'plane' || !p.art?.id || !p.art.px) continue
    p.m.decompose(e, q, sx)
    for (const c of cams) {
      const fx = c.look[0] - c.pos[0], fy = c.look[1] - c.pos[1], fz = c.look[2] - c.pos[2], fl = Math.hypot(fx, fy, fz)
      const dx = e.x - c.pos[0], dy = e.y - c.pos[1], dz = e.z - c.pos[2], d = Math.hypot(dx, dy, dz); if (d < 0.3) continue
      const cos = (dx * fx + dy * fy + dz * fz) / (d * fl), half = (c.fov || 45) * Math.PI / 360
      if (cos < Math.cos(Math.min(1.45, half * Math.max(1, c.aspect || 16 / 9) * 1.1))) continue   // not in view
      const f = (BUDGET.refH / 2) / Math.tan(half), screenW = Math.min(BUDGET.refH * (c.aspect || 16 / 9), Math.abs(sx.x) * f / (d * cos))
      out.push({ id: p.art.id, cam: c.name, screenW, cellW: p.art.px[0], srcW: p.art.srcPx?.[0] ?? null, want: p.art.want?.[0] ?? null })
    }
  }
  return out
}
function closeUps(C) {
  const boost = {}
  for (const v of surfaceViews(C)) { const need = v.screenW / v.cellW; if (need > 1 / 0.75) boost[v.id] = Math.min(6, Math.max(boost[v.id] || 1, need * 1.05)) }
  return boost
}
/** After the close-up boost: surfaces a camera still shows with fewer than 0.75 texels per screen pixel. */
function softSurfaces(C) {
  const worst = new Map()
  for (const v of surfaceViews(C)) { const r = v.cellW / v.screenW; if (r < 0.75 && !(worst.get(v.id)?.r <= r)) worst.set(v.id, { ...v, r }) }
  return [...worst.values()].map((v) => ({ check: 'artwork_soft', id: v.id, level: 'warn', cam: v.cam, texelsPerPixel: +v.r.toFixed(2),
    msg: `Camera ${quote(v.cam)} shows ${quote(v.id)} ${Math.round(v.screenW)} px wide at ${BUDGET.refH}p; its art has ${v.cellW} px (${v.r.toFixed(2)} texels per pixel): it will look soft`,
    fix: v.srcW && v.srcW < v.screenW ? `Link a file at least ${Math.ceil(v.screenW)} px wide (this one is ${v.srcW} px)` : 'The texture budget limits it: move the camera back, or fewer artworks' }))
}
/** A camera at time t: attached cameras ride their host (wheel.gondola[i]): plan.js gondolaCam, the same rule the
 *  checks use. A camera whose host isn't a wheel in the plan was refused at compile; here it is null. */
function resolveCam(c, t, C = last?.C) {
  if (!c.attach) return c
  const rec = C?.items.get(c.hostId ?? String(c.attach).split('.')[0]); if (!rec || rec.kind !== 'wheel') return null
  return gondolaCam(c, t, rec)
}
window.shoot = (name, t = 10, hype = 0.6) => {
  const c0 = last?.C.cams.find((c) => c.name === name); if (!c0) return null
  const c = resolveCam(c0, t); if (!c) return null; last.L.update(t); const t1 = performance.now(); const r = S.render(c, t, hype); r.frameMs = +(performance.now() - t1).toFixed(1)
  r.issues = []
  if (r.crowd?.hidden) r.issues.push({ check: 'crowd_hidden', id: name, level: 'warn', msg: `Camera ${quote(name)}: ${r.crowd.hidden.toLocaleString('en')} of ${r.crowd.inView.toLocaleString('en')} people in view are not drawn (crowd triangle budget)`, hidden: r.crowd.hidden })
  return r
}
/** The canvas as RGBA bytes (after a shoot), read through a 2D canvas. */
const rb = document.createElement('canvas'); rb.width = W; rb.height = H; const rbx = rb.getContext('2d', { willReadFrequently: true })
window.pixels = () => { rbx.clearRect(0, 0, W, H); rbx.drawImage(canvas, 0, 0); return rbx.getImageData(0, 0, W, H).data }
window.hashPixels = () => { const d = window.pixels(); let h = 2166136261; for (let i = 0; i < d.length; i += 7) { h ^= d[i]; h = Math.imul(h, 16777619) } return (h >>> 0).toString(16) }
window.SET = { get last() { return last }, S, THREE, G, compile, applyProposal, applyProposalAsync, occlusion, buildPrompt, resolveCam, longTasks, W, H, clearArtSwaps: clearOverrides }
window.labels = (name) => { const c = last.C.cams.find((x) => x.name === name); const out = {}; for (const r of last.C.items.values()) if (r.pos && r.h && !r.group) out[r.id] = S.project(r.pos.x, r.h + 1, r.pos.z, c); return out }
window.ready = true
