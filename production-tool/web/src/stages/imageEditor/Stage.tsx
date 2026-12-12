// The Image editor's stage (ui-behaviour 3.12): the frame at its locked ratio, zoomed and panned,
// with the edits drawn over it. Mask paint is translucent tool blue with marching ants ("Mask: blue
// paint marks what changes"); text sits in front and moves with Select; crop keeps the ratio. The
// pointer does what the tool says; Space held is the Hand.
//
// Input (features/image-editor-masks-layers.clan): the viewport takes the pointer, so a stroke can start
// on the margin when zoomed out (Text needs a point on the picture). A stroke belongs to the
// pointer that started it: another finger or pen is ignored, hover moves add nothing, and pointercancel
// drops the stroke. A press on the stage starts no text selection and no drag of one (the browser would
// cancel the pointer and drop the stroke: Firefox and Chromium both do when the page has a selection).
// Add or Subtract is the brush strip's; Alt held while pressing flips it for that stroke, and the cursor
// and the live stroke say which (Subtract: a red dashed ring, a red lasso). A press while Before shows
// goes back to After and paints (owner, 2026-10-16: in Before nothing painted, and Before stuck). The live stroke is drawn on its own canvas once per animation frame, so a move
// never redraws the committed masks. A running job never covers the stage: its area shows the pending
// stripes (a fill) or a progress edge (a whole-frame job), and its status and Cancel sit in its Edits row.

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { EditSession, MaskOp, Pt } from './edits'
import { edges, rasterize, RasterCache } from './mask'
import { compose, type Plan } from './compose'
import { cropRect, type ToolId } from './tools'
import { endsTyping, finishesTyping } from './textTool'
import { HANDLE_PAD } from '../../../../canvas-engine/src'
import { handlesOf, knobOf, type LayerScene, type Moved } from '../../layers/LayerStage'

const BLUE = [47, 100, 245]
const OVERLAY_MAX = 1100
/** Where a press belongs to the control under it, not to the stage. */
const UI = 'button, a, input, textarea, select, [data-ie-ui]'

export interface Brush { size: number; soft: number; mode: 'add' | 'sub' }

/** The picture's layers on the stage (features/delayering.clan): drawn live under the edits, picked and moved with
 *  Select (V) through the shared layer stage (layers/LayerStage.ts). */
export interface StageLayers {
  scene: LayerScene
  /** The stack's pixels (its w and h): the scene's units. */
  size: { w: number; h: number }
  /** The layers are the picture's base now (no Change or Upscale replaced them, no crop): drawn here, live. */
  live: boolean
  /** A gesture ended: what it moved (nothing for a click that only picked). */
  onRelease: (moved: Moved[]) => void
}

const TOOL_BLUE = '#2F64F5'

/** The marching ants on the rim's pixels only, then just the rim's box put back on the canvas (or all of it, once). */
function antsOn(ctx: CanvasRenderingContext2D, s: { img: ImageData; rim: Int32Array; box: [number, number, number, number] }, ants: number, all: boolean) {
  const d = s.img.data, w = s.img.width
  for (const i of s.rim) {
    const on = (((i % w) + ((i / w) | 0) + ants) & 7) < 4
    d[i * 4] = on ? 255 : 20; d[i * 4 + 1] = on ? 255 : 22; d[i * 4 + 2] = on ? 255 : 27
  }
  const [x0, y0, x1, y1] = s.box
  if (all) ctx.putImageData(s.img, 0, 0)
  else if (x1 >= 0) ctx.putImageData(s.img, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1)
}

type Live = { id: number; op: Extract<MaskOp, { t: 'brush' | 'lasso' }>; drawn: number }

export function Stage({ src, beforeSrc, plan, image, w, h, session, tool, brush, zoom, pan, onPan, before, onAfter, motion, onDrawn,
  onMaskOp, onAddText, onText, onCrop, pending, progress, settled, over, layers, children }: {
  /** The frame as saved, shown while the preview draws. */
  src?: string
  /** What Before shows: the version as saved while there are edits, else the version before it. */
  beforeSrc?: string
  plan: Plan
  image: (sha: string) => Promise<CanvasImageSource>
  w: number
  h: number
  session: EditSession
  tool: ToolId
  brush: Brush
  zoom: number
  pan: Pt
  onPan: (p: Pt) => void
  before: boolean
  /** A press on the stage while Before shows: show After again (the press then acts as usual). */
  onAfter?: () => void
  motion: boolean
  /** The picture drew (null) or could not (why): a failure keeps the last good picture on the stage. */
  onDrawn?: (error: string | null) => void
  onMaskOp: (op: MaskOp) => void
  onAddText: (p: Pt) => void
  onText: (id: string, patch: { text?: string; x?: number; y?: number }) => void
  onCrop: (r: { x: number; y: number; w: number; h: number }) => void
  /** A fill is running on this mask: its area shows the pending stripes. */
  pending?: string
  /** Masks whose fill came back (and not painted since): only their edge shows, never blue over the result (UAT
   *  round 1 IMG-20). */
  settled?: readonly string[]
  /** A whole-frame job is running: a progress edge along the top. */
  progress?: boolean
  /** Drawn over the picture, scaled and panned with it, never part of the edits (a size's type and safe area). */
  over?: ReactNode
  layers?: StageLayers
  children?: ReactNode
}) {
  const frame = useRef<HTMLDivElement>(null)
  const pic = useRef<HTMLCanvasElement>(null)
  const overlay = useRef<HTMLCanvasElement>(null)
  const liveCanvas = useRef<HTMLCanvasElement>(null)
  const cursorEl = useRef<HTMLDivElement>(null)
  // Alt held flips Add and Subtract while it is down (the cursor shows it before the press).
  const [alt, setAlt] = useState(false)
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Alt') { setAlt(e.type === 'keydown'); e.preventDefault() } }
    const blur = () => setAlt(false)
    window.addEventListener('keydown', key)
    window.addEventListener('keyup', key)
    window.addEventListener('blur', blur)
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('keyup', key); window.removeEventListener('blur', blur) }
  }, [])
  const modeFor = (altKey: boolean): Brush['mode'] => (altKey ? (brush.mode === 'add' ? 'sub' : 'add') : brush.mode)
  const [drawn, setDrawn] = useState(false)
  const liveStroke = useRef<Live | null>(null)
  const raf = useRef(0)
  const [redraw, setRedraw] = useState(0)
  const [cropDrag, setCropDrag] = useState<{ a: Pt; b: Pt } | null>(null)
  const drag = useRef<{ kind: 'pan' | 'text' | 'layer'; from: Pt; start: Pt; id?: string; pointer?: number } | null>(null)
  const [ants, setAnts] = useState(0)
  // Committed masks, drawn incrementally: a new stroke draws only itself (features/image-editor-masks-layers.clan).
  const [cache] = useState(() => new RasterCache())
  const shown = useRef<{ img: ImageData; rim: Int32Array; box: [number, number, number, number] } | null>(null)

  // The picture as the edits make it (no text or crop: those are drawn over it here). Live layers are drawn under it
  // by the layer stage, so a move shows as it is dragged; this canvas then holds only what is over them.
  const live = !!layers?.live
  const shownPlan = live ? { ...plan, steps: plan.steps.filter((x) => x.kind !== 'layers') } : plan
  const planKey = JSON.stringify(shownPlan)
  useEffect(() => {
    let alive = true
    const c = pic.current
    if (!c || before) return
    // A fill is cut by its own mask as sent (in the plan), so the stage and Apply draw the same picture.
    void compose(shownPlan, image, (key, ops, mw, mh) => cache.get(key, ops, mw, mh)).then((out) => {
      if (!alive) return
      c.width = out.width
      c.height = out.height
      c.getContext('2d')?.drawImage(out, 0, 0)
      setDrawn(true)
      onDrawn?.(null)
    }).catch((e) => {
      // The last good picture stays (or the frame as saved, before the first): never a blank, never a silent revert.
      if (alive) onDrawn?.(e instanceof Error ? e.message : 'something went wrong')
    })
    return () => { alive = false }
    // planKey stands for plan, which carries each fill's mask
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planKey, before])

  // The layers, live (the engine's Renderer), and the picked layers' outlines, handles, knob and marquee over everything.
  const layerCanvas = useRef<HTMLCanvasElement>(null)
  const layerOver = useRef<HTMLCanvasElement>(null)
  const layerRaf = useRef(0)
  const scene = layers?.scene
  const lsize = layers?.size
  useEffect(() => {
    if (!scene || !lsize) return
    scene.keepOn(lsize)
    const paint = () => {
      layerRaf.current = 0
      const c = layerCanvas.current
      const ctx = c?.getContext('2d')
      if (c && ctx && live && !before) {
        const k = Math.min(1, 2048 / Math.max(lsize.w, lsize.h))
        const pw = Math.max(1, Math.round(lsize.w * k)), ph = Math.max(1, Math.round(lsize.h * k))
        if (c.width !== pw || c.height !== ph) { c.width = pw; c.height = ph }
        scene.draw(ctx as never, lsize, { w: pw, h: ph })
      }
      const o = layerOver.current
      const octx = o?.getContext('2d')
      if (!o || !octx) return
      const fw = Math.max(1, frame.current?.offsetWidth ?? 0) * (window.devicePixelRatio || 1) * zoom
      const ow2 = Math.min(4096, Math.round(fw)), oh2 = Math.max(1, Math.round((ow2 * lsize.h) / lsize.w))
      if (o.width !== ow2 || o.height !== oh2) { o.width = ow2; o.height = oh2 }
      octx.setTransform(1, 0, 0, 1, 0, 0)
      octx.clearRect(0, 0, o.width, o.height)
      if (before) return
      const k = ow2 / lsize.w
      const px = (window.devicePixelRatio || 1)
      octx.setTransform(k, 0, 0, k, 0, 0)
      octx.lineWidth = (1.5 * px) / k
      octx.strokeStyle = TOOL_BLUE
      for (const pts of scene.outlines()) {
        octx.beginPath()
        pts.forEach((p, i) => (i ? octx.lineTo(p.x, p.y) : octx.moveTo(p.x, p.y)))
        octx.closePath()
        octx.stroke()
      }
      const f = scene.frame()
      if (f) {
        const { x, y, w, h } = f.box
        const pad = (HANDLE_PAD * px) / k
        if (scene.picked().length > 1) {
          octx.setLineDash([(5 * px) / k, (4 * px) / k])
          octx.strokeRect(x - pad, y - pad, w + pad * 2, h + pad * 2)
          octx.setLineDash([])
        }
        if (f.handles) {
          const hs = (8 * px) / k
          octx.fillStyle = '#FFFFFF'
          for (const hd of handlesOf(f.box, k / px, lsize)) {
            octx.fillRect(hd.x - hs / 2, hd.y - hs / 2, hs, hs)
            octx.strokeRect(hd.x - hs / 2, hd.y - hs / 2, hs, hs)
          }
          // The knob that turns them, on a short stem above the top middle (below it at the picture's top edge).
          const kn = knobOf(f.box, k / px, lsize)
          octx.beginPath()
          octx.moveTo(x + w / 2, kn.y < y ? y - pad : y + h + pad)
          octx.lineTo(kn.x, kn.y)
          octx.stroke()
          octx.beginPath()
          octx.arc(kn.x, kn.y, (5 * px) / k, 0, Math.PI * 2)
          octx.fill()
          octx.stroke()
        }
      }
      const m = scene.marquee()
      if (m) {
        octx.fillStyle = 'rgba(47,100,245,0.08)'
        octx.fillRect(m.x, m.y, m.w, m.h)
        octx.setLineDash([(4 * px) / k, (3 * px) / k])
        octx.strokeRect(m.x, m.y, m.w, m.h)
        octx.setLineDash([])
      }
      o.dataset.drawn = String(Number(o.dataset.drawn ?? 0) + 1)
    }
    const ask = () => { if (!layerRaf.current) layerRaf.current = requestAnimationFrame(paint) }
    ask()
    const off = scene.onChange(ask)
    return () => { off(); cancelAnimationFrame(layerRaf.current); layerRaf.current = 0 }
  }, [scene, lsize, live, before, zoom])
  /** The scene point under the pointer, and how many screen pixels one stack pixel is now. */
  const layerAt = (e: { clientX: number; clientY: number }) => {
    const r = frame.current!.getBoundingClientRect()
    const S = lsize!
    return { p: { x: ((e.clientX - r.left) / r.width) * S.w, y: ((e.clientY - r.top) / r.height) * S.h }, zoom: r.width / S.w }
  }

  // The masks, as overlay pixels: committed steps once per change.
  const ow = Math.min(w, OVERLAY_MAX)
  const oh = Math.max(1, Math.round((ow * h) / w))
  const masks = useMemo(() => session.edits.filter((e) => e.kind === 'mask' && !session.hidden.includes(e.id)), [session])
  const settledKey = (settled ?? []).join(' ')
  const { raster, paint } = useMemo(() => {
    cache.retain(new Set(session.edits.filter((e) => e.kind === 'mask' || e.kind === 'fill' || (e.kind === 'whole' && !!e.keepOps)).map((e) => e.id)))
    const done = new Set(settledKey.split(' ').filter(Boolean))
    const union = (ms: typeof masks) => {
      const drawn = ms.flatMap((m) => (m.kind === 'mask' ? [cache.get(m.id, m.ops, ow, oh)] : []))
      if (drawn.length === 1) return drawn[0]
      const out = new Uint8Array(ow * oh)
      for (const r of drawn) for (let i = 0; i < out.length; i++) if (r[i] > out[i]) out[i] = r[i]
      return out
    }
    const all = union(masks)
    // The blue only where a mask still waits for its fill; a settled one keeps its edge (the rim of `all`).
    return { raster: all, paint: done.size ? union(masks.filter((m) => !done.has(m.id))) : all }
  }, [cache, session.edits, masks, ow, oh, settledKey])
  const rim = useMemo(() => edges(raster, ow, oh), [raster, ow, oh])

  // Marching ants: the edge's dashes move, unless motion is reduced (and they wait while a stroke is drawn).
  useEffect(() => {
    if (!motion) return
    const t = setInterval(() => {
      // A stage taken off the page without unmounting (a test DOM torn down under a second editor) stops here: a state
      // set after that threw "window is not defined" in react-dom and failed the hook's production-tool suite.
      if (typeof window === 'undefined' || (overlay.current && !overlay.current.isConnected)) { clearInterval(t); return }
      if (!liveStroke.current) setAnts((a) => (a + 1) % 8)
    }, 140)
    return () => clearInterval(t)
  }, [motion])

  // The masks drawn once per change: blue paint and the rim. The ants then move only the rim's pixels.
  useEffect(() => {
    const c = overlay.current
    if (!c) return
    c.width = ow
    c.height = oh
    const ctx = c.getContext('2d')
    shown.current = null
    if (!ctx) return // no 2D canvas here (a test DOM): the masks are drawn nowhere
    ctx.clearRect(0, 0, ow, oh)
    if (before) return
    const img = ctx.createImageData(ow, oh)
    const d = img.data
    let n = 0
    for (let i = 0; i < raster.length; i++) if (rim[i]) n++
    const rims = new Int32Array(n)
    let k = 0, x0 = ow, y0 = oh, x1 = -1, y1 = -1
    for (let i = 0; i < raster.length; i++) {
      if (rim[i]) {
        rims[k++] = i
        const x = i % ow, y = (i / ow) | 0
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
        d[i * 4 + 3] = 255
      } else if (paint[i]) {
        d[i * 4] = BLUE[0]; d[i * 4 + 1] = BLUE[1]; d[i * 4 + 2] = BLUE[2]; d[i * 4 + 3] = Math.round(paint[i] * 0.38)
      }
    }
    shown.current = { img, rim: rims, box: [x0, y0, x1, y1] }
    antsOn(ctx, shown.current, ants, true)
    c.dataset.drawn = String(Number(c.dataset.drawn ?? 0) + 1) // a count the e2e timing reads
    // ants: drawn by the effect below from here on
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raster, paint, rim, ow, oh, before, redraw])
  useEffect(() => {
    const ctx = overlay.current?.getContext('2d')
    if (ctx && shown.current && !before) antsOn(ctx, shown.current, ants, false)
  }, [ants, before])

  // The live stroke, once per animation frame: a brush adds only its new segments (on its own canvas,
  // or, subtracting, out of the committed one); a lasso redraws its outline.
  const paintLive = () => {
    raf.current = 0
    const s = liveStroke.current
    const c = liveCanvas.current
    if (!s || !c) return
    if (c.width !== ow || c.height !== oh) { c.width = ow; c.height = oh }
    const op = s.op
    if (op.t === 'lasso') {
      const ctx = c.getContext('2d')
      if (!ctx) return
      ctx.clearRect(0, 0, ow, oh)
      ctx.beginPath()
      op.pts.forEach((p, i) => (i ? ctx.lineTo(p.x * ow, p.y * oh) : ctx.moveTo(p.x * ow, p.y * oh)))
      ctx.closePath()
      ctx.fillStyle = op.mode === 'add' ? `rgba(${BLUE.join(',')},0.3)` : 'rgba(229,72,77,0.22)'
      ctx.fill()
      ctx.setLineDash([5, 4])
      ctx.lineWidth = 1.4
      ctx.strokeStyle = op.mode === 'add' ? '#FFFFFF' : '#E5484D'
      ctx.stroke()
      return
    }
    const ctx = (op.mode === 'add' ? c : overlay.current)?.getContext('2d')
    if (!ctx) return
    ctx.save()
    ctx.globalCompositeOperation = op.mode === 'add' ? 'source-over' : 'destination-out'
    ctx.strokeStyle = ctx.fillStyle = `rgb(${BLUE.join(',')})`
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.lineWidth = op.r * 2 * ow
    const from = Math.max(0, s.drawn - 1)
    if (op.pts.length === 1 && s.drawn === 0) {
      ctx.beginPath()
      ctx.arc(op.pts[0].x * ow, op.pts[0].y * oh, op.r * ow, 0, Math.PI * 2)
      ctx.fill()
    } else if (op.pts.length - from > 1) {
      ctx.beginPath()
      ctx.moveTo(op.pts[from].x * ow, op.pts[from].y * oh)
      for (let i = from + 1; i < op.pts.length; i++) ctx.lineTo(op.pts[i].x * ow, op.pts[i].y * oh)
      ctx.stroke()
    }
    ctx.restore()
    s.drawn = op.pts.length
  }
  const schedule = () => { if (!raf.current) raf.current = requestAnimationFrame(paintLive) }
  useEffect(() => () => cancelAnimationFrame(raf.current), [])

  /** Where the pointer is, 0-1 of the picture (outside it on the margin). */
  const rel = (e: { clientX: number; clientY: number }): Pt => {
    const r = frame.current!.getBoundingClientRect()
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }
  }
  const clamp = (p: Pt): Pt => ({ x: Math.min(1, Math.max(0, p.x)), y: Math.min(1, Math.max(0, p.y)) })
  const at = (e: { clientX: number; clientY: number }): Pt => clamp(rel(e))
  const r = brush.size / 2 / w

  /** The stroke ends: kept (pointerup, or the pointer gone without one) or dropped (pointercancel). */
  const finish = (keep: boolean) => {
    const s = liveStroke.current
    if (!s) return
    liveStroke.current = null
    if (raf.current) { cancelAnimationFrame(raf.current); raf.current = 0 }
    const c = liveCanvas.current
    c?.getContext('2d')?.clearRect(0, 0, c.width, c.height)
    const ok = keep && (s.op.t !== 'lasso' || s.op.pts.length >= 3)
    if (ok) onMaskOp(s.op)
    // A dropped subtract drew out of the committed masks: draw them again.
    if (!ok || s.op.mode === 'sub') setRedraw((n) => n + 1)
  }

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || liveStroke.current) return // a second pointer during a stroke adds nothing
    if ((e.target as Element).closest?.(UI)) return
    if (before) onAfter?.()
    const raw = rel(e)
    const inside = raw.x >= 0 && raw.x <= 1 && raw.y >= 0 && raw.y <= 1
    if (tool === 'text' && !inside) return
    // Typing a text: this click finishes it (it saves on blur), and adds nothing.
    if (tool === 'text' && finishesTyping(document.activeElement)) {
      e.preventDefault()
      ;(document.activeElement as HTMLElement).blur()
      return
    }
    const p = clamp(raw)
    // The text tool: the mousedown's own default focus would come after the new text takes the keys, and take
    // them back (re-test 6c: "hide me" typed at once switched the tool to Hand). The text focuses itself below.
    if (tool === 'text') e.preventDefault()
    if (tool !== 'text') {
      // No text selection starts here, and one already on the page is let go: pressed inside a selection,
      // the browser drags it instead, cancels this pointer and the stroke is lost.
      e.preventDefault()
      window.getSelection()?.removeAllRanges()
    }
    ;(e.currentTarget as Element).setPointerCapture?.(e.pointerId)
    if (tool === 'select' && layers?.live && scene) {
      // Select picks and moves the picture's layers (the shared layer stage); a press off every layer marquees.
      const { p: sp, zoom: z } = layerAt(e)
      scene.press(sp, { shift: e.shiftKey || e.metaKey || e.ctrlKey, zoom: z, by: e.pointerType === 'pen' ? 'pen' : e.pointerType === 'touch' ? 'touch' : 'mouse' })
      drag.current = { kind: 'layer', from: raw, start: raw, pointer: e.pointerId }
      return
    }
    if (tool === 'hand') drag.current = { kind: 'pan', from: { x: e.clientX, y: e.clientY }, start: pan }
    else if (tool === 'brush') {
      liveStroke.current = { id: e.pointerId, drawn: 0, op: { t: 'brush', mode: modeFor(e.altKey), r, soft: brush.soft / 100, pts: [p] } }
      liveCanvas.current?.setAttribute('data-mode', 'brush')
      schedule()
    } else if (tool === 'lasso') {
      liveStroke.current = { id: e.pointerId, drawn: 0, op: { t: 'lasso', mode: modeFor(e.altKey), pts: [p] } }
      liveCanvas.current?.setAttribute('data-mode', 'lasso')
      schedule()
    } else if (tool === 'text') onAddText(p)
    else if (tool === 'crop') setCropDrag({ a: p, b: p })
  }
  const onMove = (e: React.PointerEvent) => {
    if (e.altKey !== alt) setAlt(e.altKey) // Alt went down or up while another window had the keys
    const raw = rel(e)
    const cur = cursorEl.current
    if (cur) {
      cur.style.display = ''
      cur.style.left = `${raw.x * 100}%`
      cur.style.top = `${raw.y * 100}%`
    }
    const s = liveStroke.current
    if (s) {
      if (e.pointerId !== s.id) return
      if (!(e.buttons & 1)) return finish(true) // the button came up where we did not hear it
      const pts = e.nativeEvent.getCoalescedEvents?.() ?? []
      for (const ev of pts.length ? pts : [e]) s.op.pts.push(clamp(rel(ev)))
      schedule()
      return
    }
    const p = clamp(raw)
    const dr = drag.current
    if (dr?.kind === 'layer' && scene) {
      if (e.pointerId !== dr.pointer) return
      scene.drag(layerAt(e).p, { shift: e.shiftKey })
      return
    }
    if (dr?.kind === 'pan') onPan({ x: dr.start.x + (e.clientX - dr.from.x) / zoom, y: dr.start.y + (e.clientY - dr.from.y) / zoom })
    else if (dr?.kind === 'text' && dr.id) onText(dr.id, { x: Math.min(0.98, Math.max(0, dr.start.x + p.x - dr.from.x)), y: Math.min(0.98, Math.max(0, dr.start.y + p.y - dr.from.y)) })
    if (cropDrag) setCropDrag({ ...cropDrag, b: p })
  }
  const onUp = (e: React.PointerEvent) => {
    const s = liveStroke.current
    if (s && e.pointerId !== s.id) return
    const dr = drag.current
    if (dr?.kind === 'layer' && scene && layers) {
      if (e.pointerId !== dr.pointer) return
      drag.current = null
      layers.onRelease(scene.release(layerAt(e).p, { shift: e.shiftKey }))
      return
    }
    drag.current = null
    if (s) finish(true)
    if (cropDrag) {
      if (Math.abs(cropDrag.b.x - cropDrag.a.x) > 0.02 || Math.abs(cropDrag.b.y - cropDrag.a.y) > 0.02) onCrop(cropRect(cropDrag.a, cropDrag.b))
      setCropDrag(null)
    }
  }
  const onCancel = (e: React.PointerEvent) => {
    if (liveStroke.current?.id === e.pointerId) finish(false)
    if (drag.current?.kind === 'layer' && scene) layers?.onRelease(scene.release(layerAt(e).p))
    drag.current = null
    setCropDrag(null)
  }
  const onLost = (e: React.PointerEvent) => { if (liveStroke.current?.id === e.pointerId) finish(true) }

  const kept = session.edits.find((e) => e.kind === 'crop' && !session.hidden.includes(e.id))
  const crop = cropDrag ? cropRect(cropDrag.a, cropDrag.b) : kept && kept.kind === 'crop' ? kept : undefined
  const texts = session.edits.filter((e) => e.kind === 'text' && !session.hidden.includes(e.id))
  // A text just placed takes the keys at once, in the same commit as the click that placed it (Playwright live
  // test 2026-11-18: focus stayed on the page, so typing "Lumo." switched to the Lasso and on; re-test 6c: a
  // focus on the next task still let keys typed straight away reach the tools). It starts empty, showing
  // "Your words" only as a placeholder, so the placeholder can never be applied.
  // Only a text never seen before takes the keys: when an empty text goes on Escape, the one before it becomes
  // the last again and must stay as it is (re-test N-B: it took the focus back, and the next key, V, replaced
  // "hash bv" with "v" while its row still said "hash bv").
  const textEls = useRef(new Map<string, HTMLDivElement>())
  const lastText = texts.at(-1)?.id
  const seenTexts = useRef(new Set(texts.map((t) => t.id)))
  useLayoutEffect(() => {
    if (!lastText || seenTexts.current.has(lastText)) return
    seenTexts.current.add(lastText)
    if (tool !== 'text') return
    const el = textEls.current.get(lastText)
    if (!el) return
    el.focus()
    const range = document.createRange()
    range.selectNodeContents(el)
    const sel = window.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(range)
  }, [lastText, tool])
  const pendingMask = pending ? session.edits.find((e) => e.id === pending) : undefined
  const pendingBox = useMemo(() => {
    if (!pendingMask || pendingMask.kind !== 'mask') return null
    const m = rasterize(pendingMask.ops, 64, Math.max(1, Math.round((64 * h) / w)))
    let x0 = 64, y0 = 999, x1 = -1, y1 = -1
    const mh = m.length / 64
    for (let y = 0; y < mh; y++) for (let x = 0; x < 64; x++) if (m[y * 64 + x] >= 128) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y) }
    return x1 < 0 ? null : { left: `${(x0 / 64) * 100}%`, top: `${(y0 / mh) * 100}%`, width: `${((x1 - x0 + 1) / 64) * 100}%`, height: `${((y1 - y0 + 1) / mh) * 100}%` }
  }, [pendingMask, w, h])
  const brushy = !before && tool === 'brush'

  return (
    <div className="ie-viewport" style={{ aspectRatio: `${w} / ${h}`, '--ie-ratio': w / h } as React.CSSProperties} data-tool={tool}
      onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onCancel} onLostPointerCapture={onLost}
      onDragStart={(e) => e.preventDefault()}
      onPointerLeave={() => { if (cursorEl.current) cursorEl.current.style.display = 'none' }}>
      <div ref={frame} className={`ie-frame tool-${tool}`} style={{ transform: `scale(${zoom}) translate(${pan.x}px, ${pan.y}px)` }}>
        {before ? beforeSrc && <img className="ie-pic" src={beforeSrc} alt="" draggable={false} />
          : src && !drawn && <img className="ie-pic" src={src} alt="" draggable={false} />}
        {layers && <canvas ref={layerCanvas} className="lyr-stage" hidden={before || !live} aria-hidden="true" data-layers="" />}
        <canvas ref={pic} className="ie-pic" hidden={before || !drawn} />
        {over}
        <canvas ref={overlay} className="ie-mask" aria-hidden="true" />
        {layers && <canvas ref={layerOver} className="lyr-over" aria-hidden="true" />}
        <canvas ref={liveCanvas} className="ie-live" aria-hidden="true" />
        {pendingBox && <div className="ie-pending pending" style={pendingBox} aria-hidden="true" />}
        {!before && texts.map((t) => t.kind === 'text' && (
          <div key={t.id} ref={(el) => { if (el) textEls.current.set(t.id, el); else textEls.current.delete(t.id) }} className="ie-text" style={{ left: `${t.x * 100}%`, top: `${t.y * 100}%`, fontSize: `${t.size * 100}cqh` }}
            contentEditable={tool === 'text'} suppressContentEditableWarning spellCheck={false} role="textbox" aria-label="Text on the frame" data-placeholder="Your words"
            onPointerDown={(e) => {
              if (tool === 'text') e.stopPropagation() // typing on it, not a new text
              if (tool !== 'select') return
              e.stopPropagation()
              ;(e.currentTarget as Element).setPointerCapture?.(e.pointerId)
              drag.current = { kind: 'text', from: at(e), start: { x: t.x, y: t.y }, id: t.id }
            }}
            onKeyDown={(e) => { if (endsTyping(e)) { e.preventDefault(); e.currentTarget.blur() } }}
            onBlur={(e) => onText(t.id, { text: e.currentTarget.textContent ?? '' })}>{t.text}</div>
        ))}
        {!before && crop && (
          <div className="ie-crop" style={{ left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.w * 100}%`, height: `${crop.h * 100}%` }} aria-label="The crop, kept at the frame's ratio" />
        )}
        {brushy && <div ref={cursorEl} className="ie-cursor" data-mode={modeFor(alt)} style={{ display: 'none', width: `${r * 200}%`, aspectRatio: '1' }} aria-hidden="true" />}
      </div>
      {progress && <div className="ie-progress" aria-hidden="true" />}
      {children}
    </div>
  )
}
