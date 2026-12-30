// A view of a set: compile a plan, fit its art to the texture budget and the cameras, build it into a scene, shoot
// its cameras, and report. Ported from the prototype's run.js (its window.runPlan / shoot / pixels / labels), as an
// object: no module state (the swaps live on the view), nothing on window (the dev harness puts it there).
//
// One change from run.js: run.js compiled the plan again for each texture-budget pass, with a new atlas. Compile
// now asks for art (art/requests.ts) and each pass re-draws the requests into a new atlas (art/resolve.ts), so the
// plan is compiled once. What is drawn, and every issue, is the same: compile's output never depended on the atlas.
import * as THREE from 'three'
import { Atlas, ArtSwaps } from '../art/atlas'
import { resolveArtSteps } from '../art/resolve'
import { shrinkImages } from '../art/images'
import type { Src } from '../art/images'
import { compileAsync, yieldToMain } from '../plan/compile'
import type { Compiled } from '../plan/compile'
import { gondolaCam, gondolaPeriod } from '../plan/cameras'
import { createScene } from '../render/scene'
import type { Scene } from '../render/scene'
import { createCrowd, createCrowdSteps } from '../render/crowd'
import { cleanText, quote } from '../text/clean'
import type { Issue, Json } from '../types'

/** What a camera may cost: draw calls, triangles, megabytes of art textures; refH is the reference height (px) the
 *  texel checks are judged at. */
export const BUDGET = { calls: 300, tris: 2e6, texMB: 256, refH: 1080 }

export interface RunOptions { mode?: 'full' | 'boxes' | string; images?: Record<string, Src>; crowdOpts?: Json }
export interface RunResult {
  name: string | null; buildMs?: number; compileMs?: number; passes?: number; people?: number; parts?: number; batches?: number
  atlas?: Json; census?: Json; counts?: Record<string, number>; issues: Issue[]; cams?: string[]; superseded?: boolean; failed?: boolean
}
/** Profiling lists a page may hand in (the dev harness reads the prototype's globals with them): each is asked for
 *  at the start of a build, and pushed to when given. */
export interface ViewHooks { phases?: () => [string, number][] | null | undefined; compileProf?: () => [number, string | undefined][] | null | undefined; loadProf?: () => [string, number][] | null | undefined }
export interface Last { C: Compiled; L: Json; atlas: Atlas; plan: Json; t0: number }

const crowdFactory: Json = createCrowd; crowdFactory.steps = createCrowdSteps

/** Run a generator a slice of a few milliseconds at a time; null if stale() turned true. */
async function stepped<T>(g: Generator<void, T, void>, stale: () => boolean, sliceMs = 8): Promise<T | null> {
  let t = performance.now()
  for (;;) {
    const r = g.next(); if (r.done) return r.value
    if (performance.now() - t > sliceMs) { await yieldToMain(); t = performance.now(); if (stale()) { g.return(null as unknown as T); return null } }
  }
}

/** What a camera sees at a pixel (SetView.pick): the nearest item's solid along the ray (a piece of a row or grid
 *  answers with the row's id), how far, where it was hit, and the ground point under the pixel (null above the
 *  horizon). */
export interface Pick { id: string | null; t: number; at: [number, number, number] | null; ground: [number, number] | null }

export class SetView {
  readonly S: Scene
  W: number
  H: number
  /** The art swapped in by a person (replaceArt), kept across rebuilds. */
  readonly swaps = new ArtSwaps()
  last: Last | null = null
  private gen = 0
  private rb: Json = null
  private roofOff = false
  private marksOff = false
  private posed: ReadonlyMap<string, THREE.Matrix4 | ArrayLike<number> | null> | null = null

  private readonly canvas: HTMLCanvasElement | OffscreenCanvas

  private readonly hooks: ViewHooks

  constructor(canvas: HTMLCanvasElement | OffscreenCanvas, W: number, H: number, hooks: ViewHooks = {}) {
    this.W = W; this.H = H; this.canvas = canvas; this.hooks = hooks
    this.S = createScene(canvas, W, H)
  }

  /** Load the set's fonts' tables for the glyph checks (Atlas.cmaps), once per page. */
  static async loadCmap(family: string, url: string): Promise<void> { await Atlas.loadCmap(family, url) }

  /** Compile, fit the art to the texture budget and the cameras, build. Async: the work is cut into slices of a few
   *  milliseconds, so the page never freezes. One build at a time is the one that counts: a build whose number is no
   *  longer the newest stops at its next step (it never touches the scene, and frees what it made) and resolves with
   *  { superseded: true }. Whatever happens inside, the call settles: a build that fails says so as an issue. */
  async run(plan: Json, opts: RunOptions = {}): Promise<RunResult> {
    try { return await this.run0(plan, opts) } catch (e) {
      console.error(e)
      return { name: typeof plan?.name === 'string' ? cleanText(plan.name, 80) : null, failed: true, issues: [{ check: 'build_failed', id: 'set', level: 'error', msg: `The set could not be built: ${quote(String((e as Json)?.message ?? e), 160)}`, fix: 'Report this plan: it is a bug in the Set engine' }] }
    }
  }

  private async run0(plan: Json, { mode = 'full', images = {}, crowdOpts = {} }: RunOptions = {}): Promise<RunResult> {
    const my = ++this.gen, stale = () => my !== this.gen, dropped = (): RunResult => ({ name: typeof plan?.name === 'string' ? cleanText(plan.name, 80) : null, superseded: true, issues: [] })
    const t0 = performance.now(), seq0 = this.swaps.seq(), ph = this.hooks.phases?.(); ph?.push(['start', t0])
    images = await shrinkImages(images && typeof images === 'object' ? images : {}); ph?.push(['shrunk', performance.now()])
    if (stale()) return dropped()
    const C = await compileAsync(plan, { art: true, mode, images, stale, prof: this.hooks.compileProf?.() })
    if (!C) return dropped()
    const base = C.issues.slice()
    let atlas: Atlas | null = null, passes = 0
    /** Draw the art into a new atlas; C.issues are compile's plus this atlas's. */
    const pass = async (o: { boost?: Record<string, number>; scale?: number; limitMB?: number }): Promise<boolean> => {
      atlas?.dispose()
      atlas = new Atlas(undefined, undefined, { ...o, swaps: this.swaps }); passes++
      const art = await stepped(resolveArtSteps(C.art, atlas, images, base), stale); if (!art) return false
      C.issues = [...base, ...art]; return true
    }
    if (!(await pass({ limitMB: mode === 'full' ? BUDGET.texMB : Infinity }))) return dropped()
    const A = () => atlas!
    if (mode === 'full') {
      // close-ups: a surface a camera sees bigger than its cell gets more pixels (up to what its file has)
      const boost = closeUps(C)
      let scale = 1
      if (Object.keys(boost).length || A().stats().mb > BUDGET.texMB) { if (!(await pass({ boost, limitMB: BUDGET.texMB }))) return dropped() }
      // the texture budget: if the art doesn't fit in 256 MB, every surface is drawn smaller until it does (each pass
      // aims at 90 % of the budget from what the last one measured), and that's said. If even the smallest surfaces
      // (4 % resolution) don't fit, that is said too, as an error: the numbers in the message are what was built.
      if (A().stats().mb > BUDGET.texMB) {
        const was = A().stats().mb
        for (let k = 0; k < 8 && A().stats().mb > BUDGET.texMB && scale > 0.04; k++) {
          scale = Math.max(0.04, scale * Math.min(0.9, Math.sqrt((BUDGET.texMB * 0.9) / A().stats().mb)))
          if (!(await pass({ boost, scale, limitMB: BUDGET.texMB }))) return dropped()
        }
        // it still doesn't fit: the last pass only measured its overflow, so it is drawn for real
        if (A().virtual) { if (!(await pass({ boost, scale }))) return dropped() }
        const now = A().stats().mb, fits = now <= BUDGET.texMB
        C.issues.push(fits
          ? { check: 'budget_texture', id: 'set', level: 'warn', msg: `The art needs ${was} MB of textures (budget ${BUDGET.texMB} MB): every surface was drawn at ${Math.round(scale * 100)} % resolution to fit (${now} MB)`, fix: 'Fewer distinct artworks, or smaller surfaces', scale: +scale.toFixed(3), mb: now }
          : { check: 'budget_texture', id: 'set', level: 'error', msg: `The art needs ${was} MB of textures (budget ${BUDGET.texMB} MB) and still needs ${now} MB with every surface at ${Math.round(scale * 100)} % resolution: it does not fit (${A().stats().cells.toLocaleString('en')} distinct artworks)`, fix: 'Fewer distinct artworks: repeat the same sign, or leave some surfaces plain', scale: +scale.toFixed(3), mb: now })
      }
      for (const s of softSurfaces(C)) C.issues.push(s)
    }
    const tc = performance.now(); ph?.push(['compiled', tc])
    await yieldToMain()
    if (stale()) { A().dispose(); return dropped() }
    const L: Json = await this.S.loadAsync(C, A(), { mode, images, crowdFactory, crowdOpts, stale, prof: this.hooks.loadProf?.() ?? undefined })
    if (!L) return dropped()
    const buildMs = performance.now() - t0; ph?.push(['loaded', performance.now()])
    this.last = { C, L, atlas: A(), plan, t0 }
    // art swapped in while this build ran went into the atlas that was on screen: put it into this one too
    for (const [id, src] of this.swaps.since(seq0)) { const r: Json = A().replace(id, src, { record: false }); if (r && r.pending) await r.done }
    const budgets = await this.budgetAll(C, stale); if (!budgets) return dropped()
    for (const b of budgets) C.issues.push(b)
    for (const i of C.issues) { i.msg = cleanText(i.msg); if (i.fix) i.fix = cleanText(i.fix); i.id = String(i.id) }   // (ids are data, kept exactly as written: only the text is cleaned)
    const counts: Record<string, number> = {}; for (const r of C.items.values()) counts[r.kind] = (counts[r.kind] || 0) + 1
    return { name: typeof plan?.name === 'string' ? cleanText(plan.name, 80) : null, buildMs: Math.round(buildMs), compileMs: Math.round(tc - t0), passes, people: C.spots.length, parts: C.parts.list.length, batches: L.batches, atlas: A().stats(), census: this.S.census(), counts, issues: C.issues, cams: C.cams.map((c: Json) => c.name) }
  }

  /** Every camera's cost, from where it will be: an attached camera (a gondola's) at eight moments of one turn, and
   *  the worst of them is what's said. */
  private async budgetAll(C: Compiled, stale: () => boolean): Promise<Issue[] | null> {
    const fixed = C.cams.filter((c: Json) => !c.attached && !c.attach), out = await this.S.budgetAsync(fixed, BUDGET, stale) as Json[] | null; if (!out) return null
    for (const c of C.cams.filter((x: Json) => x.attached || x.attach)) {
      const r = C.items.get(c.hostId); if (!r) continue
      const T = gondolaPeriod(r.it)
      let worst: Json = null
      for (let k = 0; k < 8; k++) {
        const rc = this.resolveCam(c, T * k / 8, C); if (!rc) break
        const meas = await this.S.budgetAsync([{ ...rc, attach: undefined, measureOnly: true }], BUDGET, stale); if (!meas) return null
        const v: Json = meas[0]; if (v && (!worst || v.tris > worst.tris || v.calls > worst.calls)) worst = { ...v, t: T * k / 8 }
      }
      if (!worst) continue
      if (worst.calls > BUDGET.calls) out.push({ check: 'budget_calls', id: c.name, level: 'warn', calls: worst.calls, msg: `Camera ${quote(c.name)} (riding ${quote(c.attach)}) will need about ${worst.calls} draw calls at worst (budget ${BUDGET.calls})`, fix: 'Fewer kinds of thing in view, or fewer art pages' })
      if (worst.tris > BUDGET.tris) out.push({ check: 'budget_tris', id: c.name, level: 'warn', tris: Math.round(worst.tris), msg: `Camera ${quote(c.name)} (riding ${quote(c.attach)}) will draw about ${(worst.tris / 1e6).toFixed(2)} M triangles at worst (budget ${BUDGET.tris / 1e6} M)`, fix: 'Fewer detailed structures in view (wheels, rides, trees), or another camera' })
    }
    return out
  }

  /** A camera at time t: attached cameras ride their host (wheel.gondola[i]), by the rule the checks use. A camera
   *  whose host isn't a wheel in the plan was refused at compile; here it is null. */
  resolveCam(c: Json, t: number, C: Compiled | undefined = this.last?.C): Json {
    if (!c.attach) return c
    const rec = C?.items.get(c.hostId ?? String(c.attach).split('.')[0]); if (!rec || rec.kind !== 'wheel') return null
    return gondolaCam(c, t, rec)
  }

  /** Render one camera of the last build at time t with the crowd's hype. */
  shoot(name: string, t = 10, hype = 0.6): Json {
    const last = this.last, c0 = last?.C.cams.find((c: Json) => c.name === name); if (!last || !c0) return null
    const c = this.resolveCam(c0, t); if (!c) return null; last.L.update(t); const t1 = performance.now(); const r: Json = this.S.render(c, t, hype); r.frameMs = +(performance.now() - t1).toFixed(1)
    r.issues = []
    if (r.crowd?.hidden) r.issues.push({ check: 'crowd_hidden', id: name, level: 'warn', msg: `Camera ${quote(name)}: ${r.crowd.hidden.toLocaleString('en')} of ${r.crowd.inView.toLocaleString('en')} people in view are not drawn (crowd triangle budget)`, hidden: r.crowd.hidden })
    return r
  }

  /** The canvas as RGBA bytes (after a shoot), read through a 2D canvas. */
  pixels(): Uint8ClampedArray {
    const { W, H } = this
    if (!this.rb) { const c = typeof document !== 'undefined' ? Object.assign(document.createElement('canvas'), { width: W, height: H }) : new OffscreenCanvas(W, H); this.rb = c.getContext('2d', { willReadFrequently: true }) }
    this.rb.clearRect(0, 0, W, H); this.rb.drawImage(this.canvas, 0, 0); return this.rb.getImageData(0, 0, W, H).data
  }
  /** FNV-1a of every 7th byte of pixels(). */
  hashPixels(): string { const d = this.pixels(); let h = 2166136261; for (let i = 0; i < d.length; i += 7) { h ^= d[i]; h = Math.imul(h, 16777619) } return (h >>> 0).toString(16) }
  /** Where each placed item's top lands on screen from a camera: [x, y, in front]. */
  labels(name: string): Record<string, Json> {
    const last = this.last; if (!last) return {}
    const c = last.C.cams.find((x: Json) => x.name === name); const out: Record<string, Json> = {}
    for (const r of last.C.items.values()) if (r.pos && r.h && !r.group) out[r.id] = this.S.project(r.pos.x, r.h + 1, r.pos.z, c)
    return out
  }
  /** Draw at a new size (the canvas's own pixels): the scene's renderer and cameras follow, and pixels() reads it. */
  resize(W: number, H: number): void { this.S.resize(W, H); this.W = this.S.size.W; this.H = this.S.size.H; this.rb = null }
  /** A preview of the last build with no rebuild: each plan item in `by` (its own parts and, for a row or grid, its
   *  pieces') drawn with that world matrix applied first (a Matrix4, or its 16 numbers column-major), or hidden
   *  (null); null puts the set back. Returns how many parts it posed. */
  pose(by: ReadonlyMap<string, THREE.Matrix4 | ArrayLike<number> | null> | null): number {
    this.posed = by
    const C = this.last?.C; if (!C || (!by?.size && !this.roofOff && !this.marksOff)) return this.S.pose(null)
    const sids = new Map<string, THREE.Matrix4 | null>()
    // roofs off: every tent's roof part is hidden (its walls, and what stands inside, are drawn as built)
    if (this.roofOff) for (const r of C.items.values()) if (r.kind === 'tent') sids.set(`${r.id}#roof`, null)
    // site marks off: every plain area's and keep-out's ground parts are hidden (plan/ground.ts; features/set-kit-more.clan)
    if (this.marksOff) for (const r of C.items.values()) if (r.kind === 'area' || r.kind === 'keep_out') sids.set(`${r.id}#mark`, null)
    for (const [id, m] of by ?? []) sids.set(id, m == null ? null : m instanceof THREE.Matrix4 ? m : new THREE.Matrix4().fromArray(m))
    for (const r of C.items.values()) if (typeof r.group === 'string' && sids.has(r.group) && !sids.has(r.id)) sids.set(r.id, sids.get(r.group)!)
    return this.S.pose(sids)
  }
  /** Draw the last build with or without the tents' roofs (issue #558: a marquee's inside can't be seen with its roof
   *  on). No rebuild; it holds until it is set back, across poses and builds (call it again after run()). Returns
   *  how many parts are posed. */
  roofs(off: boolean): number { this.roofOff = off; return this.pose(this.posed) }
  /** Draw the last build with or without its site marks: plain areas and keep-outs are shown in the room and left out
   *  of every still and film frame (features/set-kit-more.clan; set/views/studio.ts turns them off before each shot).
   *  Ground that says what it is (trackway, mats, its own colour) and water stay. Holds like roofs(). */
  marks(off: boolean): number { this.marksOff = off; return this.pose(this.posed) }
  /** What camera c sees at a pixel of the canvas (px, py in its own pixels): every solid of the last build (each
   *  structure's boxes, each tree) is tested along the ray, nearest first; ids in skip are passed through (hidden). */
  pick(px: number, py: number, c: Json, skip?: ReadonlySet<string>): Pick {
    const C = this.last?.C, cam: Json = this.S.setCamera(c)
    cam.updateMatrixWorld()
    const o = new THREE.Vector3((px / this.W) * 2 - 1, 1 - (py / this.H) * 2, -1).unproject(cam)
    const d = new THREE.Vector3((px / this.W) * 2 - 1, 1 - (py / this.H) * 2, 1).unproject(cam).sub(o).normalize()
    const ground: [number, number] | null = d.y < -1e-6 ? [o.x - (o.y / d.y) * d.x, o.z - (o.y / d.y) * d.z] : null
    let best: Pick = { id: null, t: Infinity, at: null, ground }
    if (!C) return best
    const test = (id: string, b: Json) => {
      const t = rayBox(o, d, b); if (t !== null && t < best.t) best = { id, t, at: [o.x + d.x * t, o.y + d.y * t, o.z + d.z * t], ground }
    }
    for (const r of C.items.values() as Iterable<Json>) {
      const id = typeof r.group === 'string' ? r.group : r.id; if (skip?.has(id) || !r.solids) continue
      for (const b of r.solids) test(id, b)
    }
    for (const tr of C.trees as Json[]) if (!skip?.has(tr.id)) test(tr.id, { cx: tr.x, cz: tr.z, hw: tr.r, hd: tr.r, yaw: 0, y0: 0, y1: tr.h ?? tr.r * 2.8 })
    return best
  }
  /** Swap a surface's art on the last build (the atlas's replace: the swap is kept for later builds). */
  replaceArt(surfaceId: string, src: Src): Json { return this.last ? this.last.atlas.replace(surfaceId, src) : false }
  /** Forget every art swap (a new project). */
  clearArtSwaps(): void { this.swaps.clear() }
  /** Free the scene's set and the renderer. */
  dispose(): void { this.gen++; const w = this.S.world; if (w) { this.S.scene.remove(w); this.S.freeSet(w) } this.S.renderer.dispose(); this.last = null }
}

/** Where a ray (origin o, unit direction d) first meets a solid (a turned box on the ground: centre cx, cz, half
 *  sizes hw, hd, turn yaw as geom.ts's rot, from y0 to y1), or null. Slabs in the box's own frame. */
function rayBox(o: THREE.Vector3, d: THREE.Vector3, b: Json): number | null {
  const c = Math.cos(-b.yaw || 0), s = Math.sin(-b.yaw || 0)
  const lx = (o.x - b.cx) * c + (o.z - b.cz) * s, lz = -(o.x - b.cx) * s + (o.z - b.cz) * c
  const dx = d.x * c + d.z * s, dz = -d.x * s + d.z * c
  let t0 = 0, t1 = Infinity
  for (const [p, v, lo, hi] of [[lx, dx, -b.hw, b.hw], [o.y, d.y, b.y0 ?? 0, b.y1 ?? 1], [lz, dz, -b.hd, b.hd]] as const) {
    if (Math.abs(v) < 1e-9) { if (p < lo || p > hi) return null; continue }
    let a = (lo - p) / v, e = (hi - p) / v; if (a > e) [a, e] = [e, a]
    t0 = Math.max(t0, a); t1 = Math.min(t1, e); if (t0 > t1) return null
  }
  return t0
}

/** Every textured surface, and how many screen pixels wide each eye camera shows it at the reference height. */
function surfaceViews(C: Compiled): Json[] {
  const out: Json[] = [], e = new THREE.Vector3(), sx = new THREE.Vector3(), q = new THREE.Quaternion()
  const cams = C.cams.filter((c: Json) => !c.plan && !c.attach && c.pos && c.look)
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
function closeUps(C: Compiled): Record<string, number> {
  const boost: Record<string, number> = {}
  for (const v of surfaceViews(C)) { const need = v.screenW / v.cellW; if (need > 1 / 0.75) boost[v.id] = Math.min(6, Math.max(boost[v.id] || 1, need * 1.05)) }
  return boost
}
/** After the close-up boost: surfaces a camera still shows with fewer than 0.75 texels per screen pixel. */
function softSurfaces(C: Compiled): Issue[] {
  const worst = new Map<string, Json>()
  for (const v of surfaceViews(C)) { const r = v.cellW / v.screenW; if (r < 0.75 && !(worst.get(v.id)?.r <= r)) worst.set(v.id, { ...v, r }) }
  return [...worst.values()].map((v) => ({ check: 'artwork_soft', id: v.id, level: 'warn', cam: v.cam, texelsPerPixel: +v.r.toFixed(2),
    msg: `Camera ${quote(v.cam)} shows ${quote(v.id)} ${Math.round(v.screenW)} px wide at ${BUDGET.refH}p; its art has ${v.cellW} px (${v.r.toFixed(2)} texels per pixel): it will look soft`,
    fix: v.srcW && v.srcW < v.screenW ? `Link a file at least ${Math.ceil(v.screenW)} px wide (this one is ${v.srcW} px)` : 'The texture budget limits it: move the camera back, or fewer artworks' }))
}
