// The Orbit view (features/set-node.clan, Orbit): the set in 3D on a WebGL canvas, through set-engine's SetView. A free
// camera turns, slides and zooms around the site (set/orbitMath.ts); a click picks the item whose solid it hits first
// (the engine's SetView.pick), else what lies on the ground there (a path, a zone, a pole); a drag shows where the
// items would go by posing their built parts (SetView.pose: their instances' matrices, no rebuild), and the room
// writes the drag on release through the same path as the plan's. The scene is built again only when the room's
// compile gives a new result. Rendering is on demand: a frame when something changed, never a loop.
//
// Heavy (three comes with the engine): reached only through set/engineSet.ts, which is loaded by dynamic import.

import { SetView as EngineView } from '../../../set-engine/src/view/SetView'
import type { Built, PlanIn, SetView, ViewMode, ViewState, ViewStats } from './engine'
import { camOf, frameBox, ghostMatrix, groundAt, handleOf, newRig, orbitBy, panBy, screenOf, zoomAt, type Cam, type Rig, type V3 } from './orbitMath'
import { corners, inPoly, segDist } from './planView'
import { setFonts } from './views/fonts'
import type { SetItem, SetSite, Vec2 } from './model'

export class OrbitView implements SetView {
  readonly modes: readonly ViewMode[] = ['plan', 'orbit']
  private readonly canvas: HTMLCanvasElement
  private readonly toEngine: (plan: PlanIn) => Record<string, unknown>
  private readonly sv: EngineView
  private rig: Rig = newRig()
  private w = 800
  private h = 500
  private dpr = 1
  private site: SetSite = { w: 300, d: 220 } as SetSite
  private last: { plan: PlanIn; built: Built; state: ViewState } | null = null
  /** The compile result the scene shows, and the plan it was built from. */
  private shown: { built: Built; plan: PlanIn } | null = null
  private asked: Built | null = null
  private raf = 0
  private v = 0
  private subs = new Set<() => void>()
  private frames: number[] = []
  private cost = { calls: 0, tris: 0 }
  private dead = false
  private builds = 0
  private drawn = 0

  constructor(canvas: HTMLCanvasElement, toEngine: (plan: PlanIn) => Record<string, unknown>) {
    this.canvas = canvas
    this.toEngine = toEngine
    this.sv = new EngineView(canvas, Math.max(1, canvas.width), Math.max(1, canvas.height))
  }

  subscribe = (fn: () => void) => { this.subs.add(fn); return () => { this.subs.delete(fn) } }
  version = () => this.v
  private moved() { this.v++; for (const f of this.subs) f(); this.invalidate() }

  /** The camera the view shows (world metres, fov in degrees as the set's cameras store it): Shots' "+ Shot from
   *  this view" saves it. */
  camera(): Cam { return camOf(this.rig) }

  resize(w: number, h: number) {
    this.w = Math.max(1, w)
    this.h = Math.max(1, h)
    this.dpr = typeof devicePixelRatio === 'number' ? Math.min(1.5, Math.max(1, devicePixelRatio)) : 1
    this.sv.resize(Math.round(this.w * this.dpr), Math.round(this.h * this.dpr))
    this.moved()
  }

  private far() { return Math.max(this.site.w, this.site.d) * 3 }

  ground(px: number, py: number): Vec2 | null { return groundAt(this.camera(), px, py, this.w, this.h) }
  screen(x: number, z: number, y = 0): { x: number; y: number } | null { return screenOf(this.camera(), [x, y, z], this.w, this.h) }

  pick(px: number, py: number): string | null {
    if (!this.last) return null
    const { built, state, plan } = this.last
    const g = this.ground(px, py)
    // the drag handle of the one selected item: a ring on the ground just past it (set/SetViewport.tsx draws it)
    if (g && state.selected.length === 1) {
      const id = state.selected[0]!, h = handleOf(built.items.get(id))
      const tol = Math.max(0.6, this.rig.dist * 0.012)
      if (h && Math.abs(Math.hypot(g[0] - h.c[0], g[1] - h.c[1]) - h.r) <= tol) return id
    }
    const hit = this.sv.pick(px * this.dpr, py * this.dpr, this.camera(), state.hidden)
    const known = (id: string | null) => !!id && plan.items.some((i) => i.id === id)
    if (known(hit.id)) return hit.id
    if (!g) return null
    // on the ground: a path or fence, a zone, an item the engine built no solid for (a row of poles)
    const items = [...built.items.values()].filter((b) => !state.hidden.has(b.id)).reverse()
    const tol = Math.max(0.5, this.rig.dist * 0.01)
    const foot = items.find((b) => b.foots.some((f) => inPoly(corners(f), g[0], g[1])))
    if (foot) return foot.id
    const line = items.find((b) => b.line && b.line.some((p, i) => i > 0 && segDist(b.line![i - 1]!, p, g) <= (b.width ?? 0) / 2 + tol))
    if (line) return line.id
    return items.find((b) => b.poly && inPoly(b.poly, g[0], g[1]))?.id ?? null
  }

  frame(ids: readonly string[] | null, site: SetSite, built: Built) {
    this.site = site
    const pts: Vec2[] = []
    let top = 0
    for (const id of ids ?? []) {
      const b = built.items.get(id)
      if (!b) continue
      pts.push(...b.foots.flatMap(corners), ...(b.line ?? []), ...(b.poly ?? []))
      top = Math.max(top, b.h)
    }
    if (!pts.length) pts.push([-site.w / 2, -site.d / 2], [site.w / 2, site.d / 2])
    const B = pts.reduce((b, [x, z]) => [Math.min(b[0], x), Math.min(b[1], z), Math.max(b[2], x), Math.max(b[3], z)] as [number, number, number, number], [Infinity, Infinity, -Infinity, -Infinity] as [number, number, number, number])
    this.rig = frameBox(this.rig, B, top, this.w / this.h, this.far())
    this.moved()
  }

  orbit(dx: number, dy: number) { this.rig = orbitBy(this.rig, dx, dy); this.moved() }
  pan(dx: number, dy: number) { this.rig = panBy(this.rig, dx, dy, this.h); this.moved() }
  zoom(f: number, px: number, py: number) { this.rig = zoomAt(this.rig, f, this.ground(px, py), this.far()); this.moved() }

  stats(): ViewStats {
    const now = performance.now()
    this.frames = this.frames.filter((t) => now - t < 1000)
    const mb = (this.sv.last?.atlas.stats() as { mb?: number } | undefined)?.mb ?? 0
    return { fps: Math.min(60, this.frames.length || 60), calls: this.cost.calls, tris: this.cost.tris, mb: Math.round(mb) }
  }

  async snapshot(): Promise<Blob | null> { return null }

  dispose() {
    this.dead = true
    cancelAnimationFrame(this.raf)
    this.subs.clear()
    this.sv.dispose()
    this.sv.S.renderer.forceContextLoss()
  }

  draw(plan: PlanIn, built: Built, state: ViewState) {
    this.last = { plan, built, state }
    this.site = plan.site
    // the 3D view follows the compile: a new result is built into the scene (the engine drops a build overtaken by a
    // newer one); until it lands, the last one stays on screen
    if (built !== this.asked) {
      this.asked = built
      // the text art is drawn in the repo's Geist (set/views/fonts.ts): its fonts load before the first build
      const doc = this.toEngine(plan), mode = state.boxes ? 'boxes' : 'full'
      void setFonts().then(() => (this.dead ? null : this.sv.run(doc, { mode }))).then((r) => {
        if (!r) return
        if (this.dead || r.superseded || r.failed) return
        this.shown = { built, plan }
        this.canvas.dataset.builds = String(++this.builds)   // for the e2e: a build landed
        this.pose()
        this.invalidate()
      })
    }
    this.pose()
    this.invalidate()
  }

  /** The drag's preview and the hidden items, on the parts as built (no rebuild). */
  private pose() {
    if (!this.last || !this.shown) return
    const { state } = this.last, { plan, built } = this.shown
    const by = new Map<string, number[] | null>()
    for (const id of state.hidden) by.set(id, null)
    for (const [id, g] of state.ghost ?? []) {
      const it = plan.items.find((i) => i.id === id)
      const m = it && ghostMatrix(it as SetItem, g, built.items.get(id)?.foots ?? [])
      if (m) by.set(id, m)
    }
    this.sv.pose(by.size ? by : null)
  }

  private invalidate() {
    if (this.raf || this.dead) return
    this.raf = requestAnimationFrame(() => {
      this.raf = 0
      if (this.dead || !this.sv.last) return
      const r = this.sv.S.render(this.camera(), 10, 0) as { calls: number; tris: number }
      this.cost = { calls: r.calls, tris: r.tris }
      this.frames.push(performance.now())
      this.canvas.dataset.frames = String(++this.drawn)
    })
  }
}

export type { V3 }
