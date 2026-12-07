// The master's layers on one relaid size (features/delayering.clan, phase 2c). On the stage (the Layers toggle): each
// layer outlined on the size; a click picks the topmost under the pointer with the same handles as the Image editor (the
// shared layer stage, layers/LayerStage.ts on canvas-engine); dragging or scaling writes that size's placement (by
// person), and the size is composed again from the layers, free. In the Booth: "Layers on this size", each with its eye
// (hidden on this size alone) and Reset to plan; one layer picked, the Booth shows that layer alone.

import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import type { Size } from '../contracts/types'
import { getBlob } from '../lib/blobs'
import { LayersPanel, type PanelLayer } from '../layers/LayersPanel'
import { alphaFrom, handlesOf, LayerScene, type AlphaGrid, type Moved } from '../layers/LayerStage'
import { frontFirst } from '../layers/model'
import { KIND_WORDS } from '../layers/types'
import { boxOnSize, placedBy, sizeSpace, sizeStageLayers, type MasterStack } from './relayout'
import '../layers/layers.css'

export function SizeLayerStage({ ms, size, w, h, picked, onPick, onMoved }: {
  ms: MasterStack
  size: Size
  /** The picture's box on the screen (CSS pixels). */
  w: number
  h: number
  picked: string[]
  onPick(ids: string[]): void
  onMoved(moved: Moved[]): void
}) {
  const space = sizeSpace(size)
  const layers = useMemo(() => sizeStageLayers(ms, size), [ms, size])
  const [live, setLive] = useState(false)
  const pendingFor = useRef<{ asset: string; placed: string } | undefined>(undefined)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const overRef = useRef<HTMLCanvasElement>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  const scene = useMemo(() => {
    const bitmaps = new Map<string, ImageBitmap>()
    const alphas = new Map<string, AlphaGrid>()
    const loading = new Set<string>()
    const made: LayerScene = new LayerScene({
      newPath: () => new Path2D(),
      alphaOf: (a) => alphas.get(a),
      bitmap: (a) => {
        const b = bitmaps.get(a)
        if (b || loading.has(a)) return b
        loading.add(a)
        void getBlob(a).then((blob) => (blob ? createImageBitmap(blob) : Promise.reject(new Error('not here')))).then((bm) => {
          bitmaps.set(a, bm)
          const g = alphaFrom(bm)
          if (g) alphas.set(a, g)
          made.redraw()
        }).catch(() => loading.delete(a))
        return undefined
      },
    })
    return made
    // one scene per size and stack
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ms.stack.id, size.id])
  useEffect(() => () => scene.destroy(), [scene])
  const key = JSON.stringify(layers.map((l) => [l.id, l.asset, l.box, l.locked]))
  useEffect(() => {
    scene.keepOn(space)
    scene.sync(layers)
    // key stands for the layers
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, key])
  useEffect(() => { if (picked.join() !== scene.picked().join()) scene.pick(picked) }, [scene, picked])
  // The move is the size's placement now: the live layers give way to the size's picture, composed in the browser at once
  // (SizeCompose, with its type) until the relay's lands; or the new picture landed.
  const placedKey = JSON.stringify(size.placed ?? null)
  useEffect(() => {
    const p = pendingFor.current
    if (p === undefined) return
    if (p.placed !== placedKey || (size.asset !== p.asset && size.status !== 'making')) { pendingFor.current = undefined; setLive(false) }
  }, [placedKey, size.asset, size.status])

  useEffect(() => {
    let raf = 0
    const paint = () => {
      raf = 0
      const c = canvasRef.current
      const ctx = c?.getContext('2d')
      const k = Math.min(1, 2048 / Math.max(space.w, space.h))
      const pw = Math.max(1, Math.round(space.w * k)), ph = Math.max(1, Math.round(space.h * k))
      if (c && ctx) {
        if (c.width !== pw || c.height !== ph) { c.width = pw; c.height = ph }
        if (live || scene.busy()) scene.draw(ctx as never, space, { w: pw, h: ph })
        else {
          ctx.setTransform(1, 0, 0, 1, 0, 0) // the renderer leaves its own scale set
          ctx.clearRect(0, 0, pw, ph)
        }
      }
      const o = overRef.current
      const octx = o?.getContext('2d')
      if (!o || !octx) return
      const px = window.devicePixelRatio || 1
      const ow = Math.max(1, Math.round(w * px)), oh = Math.max(1, Math.round(h * px))
      if (o.width !== ow || o.height !== oh) { o.width = ow; o.height = oh }
      octx.setTransform(1, 0, 0, 1, 0, 0)
      octx.clearRect(0, 0, ow, oh)
      const s = ow / space.w
      octx.setTransform(s, 0, 0, s, 0, 0)
      octx.lineWidth = (1.5 * px) / s
      octx.strokeStyle = '#2F64F5'
      for (const pts of scene.outlines()) {
        octx.beginPath()
        pts.forEach((p, i) => (i ? octx.lineTo(p.x, p.y) : octx.moveTo(p.x, p.y)))
        octx.closePath()
        octx.stroke()
      }
      const f = scene.frame()
      if (f?.handles) {
        const hs = (8 * px) / s
        octx.fillStyle = '#FFFFFF'
        for (const hd of handlesOf(f.box, s / px, space)) {
          octx.fillRect(hd.x - hs / 2, hd.y - hs / 2, hs, hs)
          octx.strokeRect(hd.x - hs / 2, hd.y - hs / 2, hs, hs)
        }
      }
      const m = scene.marquee()
      if (m) {
        octx.fillStyle = 'rgba(47,100,245,0.08)'
        octx.fillRect(m.x, m.y, m.w, m.h)
      }
      o.dataset.drawn = String(Number(o.dataset.drawn ?? 0) + 1)
    }
    const ask = () => { if (!raf) raf = requestAnimationFrame(paint) }
    ask()
    const off = scene.onChange(() => { ask(); onPick(scene.picked()) })
    return () => { off(); cancelAnimationFrame(raf) }
    // onPick is the screen's setter
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, live, w, h, space.w, space.h])

  const at = (e: { clientX: number; clientY: number }) => {
    const r = hostRef.current!.getBoundingClientRect()
    return { p: { x: ((e.clientX - r.left) / r.width) * space.w, y: ((e.clientY - r.top) / r.height) * space.h }, zoom: r.width / space.w }
  }
  const done = (moved: Moved[]) => {
    if (!moved.length) return
    pendingFor.current = { asset: size.asset ?? '', placed: JSON.stringify(size.placed ?? null) }
    setLive(true)
    onMoved(moved)
  }
  const down = (e: ReactPointerEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    hostRef.current?.focus()
    ;(e.currentTarget as Element).setPointerCapture?.(e.pointerId)
    const { p, zoom } = at(e)
    scene.press(p, { shift: e.shiftKey || e.metaKey || e.ctrlKey, zoom, by: e.pointerType === 'touch' ? 'touch' : e.pointerType === 'pen' ? 'pen' : 'mouse' })
  }
  const move = (e: ReactPointerEvent) => { if (scene.busy()) scene.drag(at(e).p, { shift: e.shiftKey }) }
  const up = (e: ReactPointerEvent) => { if (scene.busy()) done(scene.release(at(e).p, { shift: e.shiftKey })) }
  const key2 = (e: ReactKeyboardEvent) => {
    const step = e.shiftKey ? 10 : 1
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key]
    if (e.key === 'Escape' && scene.picked().length) { e.preventDefault(); e.stopPropagation(); scene.clear(); return }
    if (!d || !scene.picked().length) return
    e.preventDefault()
    e.stopPropagation()
    // A nudge is a size pixel scaled to the screen: at least one size pixel per press.
    const k = Math.max(1, space.w / Math.max(1, w))
    scene.nudge(d[0]! * k, d[1]! * k)
  }
  const keyUp = (e: ReactKeyboardEvent) => { if (e.key.startsWith('Arrow')) done(scene.flushNudge()) }

  return (
    <div ref={hostRef} className="lyr-sizestage" tabIndex={0} aria-label="The layers on this size" data-layers-on={size.id}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={key2} onKeyUp={keyUp}>
      <canvas ref={canvasRef} className="lyr-stage" aria-hidden="true" data-live={live ? '' : undefined} />
      <div className="lyr-sizeboxes" aria-hidden="true">
        {layers.filter((l) => ms.layers.find((x) => x.id === l.id)?.kind !== 'background').map((l) => {
          const name = ms.layers.find((x) => x.id === l.id)?.name ?? ''
          return <span key={l.id} className={`lyr-sizebox ${picked.includes(l.id) ? 'on' : ''}`} data-layer={l.id} data-name={name}
            style={{ left: (l.box.x / space.w) * w, top: (l.box.y / space.h) * h, width: (l.box.w / space.w) * w, height: (l.box.h / space.h) * h }} />
        })}
      </div>
      <canvas ref={overRef} className="lyr-over" aria-hidden="true" />
    </div>
  )
}

/** "Layers on this size" in the Booth: the master's layers front first, each with its eye (this size alone) and, where the
 *  person placed it, Reset to plan. */
export function SizeLayersPanel({ ms, size, picked, onPick, onHide, onReset }: {
  ms: MasterStack
  size: Size
  picked: string[]
  onPick(id: string): void
  onHide(id: string, hidden: boolean): void
  onReset(id?: string): void
}) {
  const placed = size.placed?.stack_id === ms.stack.id ? size.placed : undefined
  const rows: PanelLayer[] = frontFirst(ms.layers).filter((l) => l.kind !== 'background').map((l) => ({
    id: l.id, name: l.name, kind: l.kind, asset: l.asset, visible: l.visible !== false && !placed?.layers[l.id]?.hidden, locked: false,
    asType: !!l.text?.as_type,
  }))
  const persons = Object.values(placed?.layers ?? {}).filter((v) => v.by === 'person').length
  const small = new Set(size.plan?.relayout?.small ?? [])
  const extra = (p: PanelLayer) => {
    const l = ms.layers.find((x) => x.id === p.id)
    if (!l) return null
    const by = placedBy(placed, l.id)
    const word = l.visible === false ? 'Off on every size' : by === 'person' ? (placed?.layers[l.id]?.hidden ? 'Hidden by you' : 'Placed by you')
      : placed?.layers[l.id]?.hidden ? 'Hidden by the plan' : by === 'plan' ? 'Placed by the plan' : 'Where the master has it'
    return (
      <>
        <span className="lyr-does">{word}</span>
        {small.has(l.id) && <span className="lyr-small">too small here</span>}
        {by === 'person' && <button type="button" className="btn xs ghost" onClick={() => onReset(l.id)}>Reset to plan</button>}
      </>
    )
  }
  return (
    <>
      <LayersPanel className="bsec lyr-panel lyr-onsize" title="Layers on this size" hint="this size only" layers={rows} picked={picked} extra={extra}
        onPick={(id) => onPick(id)} onVisible={(id, v) => onHide(id, !v)} />
      {persons > 1 && <div className="lyr-row2 lyr-again"><button type="button" className="btn xs ghost" onClick={() => onReset()}>Reset all to plan</button></div>}
    </>
  )
}

/** One layer picked on a size: the Booth shows it alone, with where it sits on this size. */
export function SizeLayerOne({ ms, size, id, onBack, onHide, onReset }: { ms: MasterStack; size: Size; id: string; onBack(): void; onHide(hidden: boolean): void; onReset(): void }) {
  const l = ms.layers.find((x) => x.id === id)
  if (!l) return null
  const placed = size.placed?.stack_id === ms.stack.id ? size.placed : undefined
  const box = boxOnSize(ms.stack, l, placed, sizeSpace(size))
  const by = placedBy(placed, l.id)
  const r = (x: number) => Math.round(x)
  return (
    <div className="bsec lyr-one" aria-label={`${l.name} on this size`}>
      <div className="sp-crumb"><button type="button" onClick={onBack}>← Size</button><span>›</span><b>{l.name}</b></div>
      <p className="faint">{KIND_WORDS[l.kind]} · {by === 'person' ? 'placed by you' : by === 'plan' ? 'placed by the plan' : 'where the master has it'}</p>
      {box && <p className="pt-mono lyr-where">x {r(box.x)} · y {r(box.y)} · w {r(box.w)} · h {r(box.h)}</p>}
      <p className="faint">Drag it on the picture to move it; a corner scales it. Its pixels stay the master's.</p>
      <div className="lyr-row2">
        <button type="button" className="btn sm" onClick={() => onHide(!placed?.layers[l.id]?.hidden)}>{placed?.layers[l.id]?.hidden ? 'Show on this size' : 'Hide on this size'}</button>
        {by === 'person' && <button type="button" className="btn sm" onClick={onReset}>Reset to plan</button>}
      </div>
    </div>
  )
}
