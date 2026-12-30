// The studio that makes a set's stills (features/set-views.clan; CONTRACT-c9 "Shots"): one SetView from set-engine on
// its own square canvas, STILL_LONG pixels a side, so every aspect's frame (the engine draws a camera with its own
// aspect pillarboxed, centred) is cut from it at full size: 16:9 is 1600 × 900, 9:16 is 900 × 1600, 4:5 is
// 1280 × 1600, 1:1 is 1600 × 1600. A still is the set at T seconds with the crowd at HYPE, shot fresh (SetView.shoot):
// the same document and camera give the same pixels whatever was shot before (B5).
//
// Heavy: three comes in with the engine, so this module is reached only by dynamic import (views/send.ts, LookThrough),
// never statically (views/bundle.test.ts). One studio per page, built again only when the plan or its pictures change;
// every use goes through one queue, so a look-through preview and a send never draw over each other.

import { SetView } from '../../../../set-engine/src/view/SetView'
import { GEIST_URL, setFonts } from './fonts'
import { STILL_LONG, stillSize } from './shots'

/** The moment a still is taken: the engine's shot defaults (SetView.shoot), fixed so a still never depends on a clock. */
export const T = 10
export const HYPE = 0.6

export interface StillPixels { canvas: HTMLCanvasElement; w: number; h: number }
export interface Prepared { ok: boolean; why?: string; issues: number }

/** A camera for a preview: what the plan stores (pos, look, fov, aspect, plan). */
export type Cam = Record<string, unknown>

/** FNV-1a of every 7th byte, as the engine's hashPixels: the pixel hash the B5 test compares. */
export function hashBytes(d: Uint8ClampedArray): string {
  let h = 2166136261
  for (let i = 0; i < d.length; i += 7) { h ^= d[i]!; h = Math.imul(h, 16777619) }
  return (h >>> 0).toString(16)
}

export class Studio {
  private readonly gl: HTMLCanvasElement
  private view: SetView
  private key: string | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private disposed = false
  /** The browser took the canvas's WebGL context away (too many open, or the graphics driver restarted): nothing drawn
   *  from here on is a picture. holdStudio makes a new studio in place of a lost one. */
  lost = false

  private readonly side: number

  constructor(side = STILL_LONG) {
    this.side = side
    this.gl = Object.assign(document.createElement('canvas'), { width: side, height: side })
    this.view = new SetView(this.gl, side, side)
    this.gl.addEventListener('webglcontextlost', () => { this.lost = true; this.key = null })
  }

  /** Run one use of the studio after the ones before it. */
  private serial<T>(fn: () => Promise<T> | T): Promise<T> {
    const next = this.queue.then(fn, fn)
    this.queue = next.catch(() => undefined)
    return next
  }

  /** Build the plan (full: art, crowd) unless the last build was of the same key. */
  prepare(plan: unknown, images: Record<string, Blob>, key: string): Promise<Prepared> {
    return this.serial(async () => {
      if (this.disposed) return { ok: false, why: 'The studio was closed.', issues: 0 }
      if (this.lost) return { ok: false, why: 'The browser closed the 3D view.', issues: 0 }
      // The atlas draws its text in whatever is loaded when it runs: wait for the Set's fonts. Built without them (the
      // file failed), the key says so, and the next prepare that has them builds again.
      const fonts = await setFonts()
      key = fonts ? key : `${key}#fallback`
      if (key === this.key && this.view.last) return { ok: true, issues: 0 }
      if (fonts) await cmapOnce()
      const r = await this.view.run(plan as never, { images })
      if (r.failed) { this.key = null; return { ok: false, why: r.issues[0]?.msg ?? 'The set could not be built.', issues: r.issues.length } }
      if (r.superseded) return { ok: false, why: 'A newer build took over.', issues: 0 }
      this.key = key
      return { ok: true, issues: r.issues.length }
    })
  }

  /** The frame of an aspect within the square canvas: where the engine drew it (centred) and the still's size. */
  private frameOf(aspect: number) {
    const S = this.side
    const vw = Math.min(S, S * aspect), vh = vw / aspect
    return { sx: (S - vw) / 2, sy: (S - vh) / 2, sw: vw, sh: vh, ...stillSize(aspect) }
  }

  /** Cut an aspect's frame out of the GL canvas into a new 2D canvas at the still's size. */
  private cut(aspect: number): StillPixels {
    const f = this.frameOf(aspect)
    const scale = this.side / STILL_LONG
    const w = Math.round(f.w * scale), h = Math.round(f.h * scale)
    const c = Object.assign(document.createElement('canvas'), { width: w, height: h })
    const g = c.getContext('2d', { willReadFrequently: true })!
    g.imageSmoothingEnabled = false
    g.drawImage(this.gl, Math.round(f.sx), Math.round(f.sy), Math.round(f.sw), Math.round(f.sh), 0, 0, w, h)
    return { canvas: c, w, h }
  }

  /** One saved camera of the last build (by its id, the engine's name for it), at its aspect. Null: not in the build.
   *  `roofOff`: this shot is taken with the tents' roofs off (the camera's own roof_off, the person's choice per shot;
   *  issue #558). Every shot says it, so one shot's roofs never carry into the next. */
  shoot(camId: string, aspect: number, roofOff = false): Promise<StillPixels | null> {
    return this.serial(() => {
      if (this.disposed || this.lost || !this.view.last) return null
      this.view.roofs(roofOff)
      this.view.marks(true)   // site marks are the room's: never in a still or a film (features/set-kit-more.clan)
      const r = this.view.shoot(camId, T, HYPE)
      if (!r) return null
      return this.cut(aspect)
    })
  }

  /** The still as a PNG. */
  async png(camId: string, aspect: number, roofOff = false): Promise<{ blob: Blob; w: number; h: number } | null> {
    const px = await this.shoot(camId, aspect, roofOff)
    if (!px) return null
    const blob = await new Promise<Blob | null>((res) => px.canvas.toBlob(res, 'image/png'))
    return blob ? { blob, w: px.w, h: px.h } : null
  }

  /** The still's pixel hash (B5). */
  async hash(camId: string, aspect: number): Promise<string | null> {
    const px = await this.shoot(camId, aspect)
    if (!px) return null
    return hashBytes(px.canvas.getContext('2d')!.getImageData(0, 0, px.w, px.h).data)
  }

  /** A camera not saved yet (look-through while it moves), drawn into `target` at its aspect, letterboxed to fit. */
  preview(cam: Cam, aspect: number, target: HTMLCanvasElement): Promise<boolean> {
    return this.serial(() => {
      const last = this.view.last
      if (this.disposed || this.lost || !last) return false
      last.L.update(T)
      this.view.roofs(cam.roof_off === true)
      this.view.marks(true)
      this.view.S.render({ ...cam, aspect: cam.plan ? undefined : aspect }, T, HYPE)
      const f = this.frameOf(cam.plan ? 1 : aspect)
      const g = target.getContext('2d')
      if (!g) return false
      g.clearRect(0, 0, target.width, target.height)
      g.drawImage(this.gl, f.sx, f.sy, f.sw, f.sh, 0, 0, target.width, target.height)
      return true
    })
  }

  dispose(): void {
    this.disposed = true
    this.key = null
    // Three's dispose keeps the WebGL context until the canvas is collected, so each studio left one of 1600 × 1600
    // behind and the browser closed the oldest at 16 (#562): give it back now.
    void this.serial(() => { this.view.dispose(); this.view.S.renderer.forceContextLoss() })
  }
}

/** The set's art draws in Geist when the page has it (best effort: without it the canvas's fallback font draws). */
/** Geist's character table, so the atlas's font_missing check reads the font itself, not the pixels (as the harness). */
let cmap: Promise<void> | null = null
function cmapOnce(): Promise<void> {
  cmap ??= SetView.loadCmap('Geist', GEIST_URL).catch(() => { cmap = null })
  return cmap
}

let one: Studio | null = null
let users = 0

/** The page's studio (made on first use). Each user holds it until release(); the last release frees the GPU. */
export function holdStudio(): Studio {
  if (one?.lost) { one.dispose(); one = null }
  one ??= new Studio()
  users++
  return one
}

export function releaseStudio(): void {
  users = Math.max(0, users - 1)
  if (!users && one) { one.dispose(); one = null }
}
