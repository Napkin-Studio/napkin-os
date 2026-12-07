// A relaid size composed in this browser (owner, 2026-12-07; make.browserPreview): the master's layers drawn as the size
// places them, with the shared compositor (layers/compose.ts, the relay's layercompose.py arithmetic), and the type laid
// over it by the browser's own type overlay (TypeOverlay, as Edit type shows it). Shown at once after a hide, a show, a
// move or Reset to plan while the relay makes the real file, and on a size out of date by the master's layers alone. It
// shows only when every layer it draws is in this browser; until then the size's own picture stays.

import { useEffect, useRef, useState } from 'react'
import type { FormatSet, Size } from '../contracts/types'
import { getBlob } from '../lib/blobs'
import { compose } from '../layers/compose'
import { sizeComposeSteps, type MasterStack } from './relayout'
import { TypeOverlay } from './TypeEditor'

/** The layers' pixels, decoded once in this browser. */
const bitmaps = new Map<string, Promise<ImageBitmap | null>>()
function bitmapOf(sha: string): Promise<ImageBitmap | null> {
  let p = bitmaps.get(sha)
  if (!p) {
    p = getBlob(sha).then((b) => (b && typeof createImageBitmap !== 'undefined' ? createImageBitmap(b) : null)).catch(() => null)
    bitmaps.set(sha, p)
    // A layer not here yet may arrive later: asked again next time.
    void p.then((bm) => { if (!bm) bitmaps.delete(sha) })
  }
  return p
}

export function SizeCompose({ ms, size, set, w, h, typed = true }: {
  ms: MasterStack
  size: Size
  set: FormatSet
  /** The picture's box on the screen (CSS pixels). */
  w: number
  h: number
  /** The type laid over it (the browser's overlay). */
  typed?: boolean
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [ready, setReady] = useState(false)
  const placed = size.placed?.stack_id === ms.stack.id ? size.placed : undefined
  const key = JSON.stringify([placed, size.delivery, ms.stack.id, ms.layers.map((l) => [l.id, l.rank, l.asset, l.box, l.rotation, l.opacity, l.visible, !!l.text?.as_type])])
  const [fill, setFill] = useState('#FFFFFF')

  useEffect(() => {
    let alive = true
    const c = ref.current
    const ctx = c?.getContext?.('2d')
    if (!c || !ctx) return
    const px = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
    // As sharp as it is shown, never past the size itself or the relay's 2048 px preview.
    const k = Math.min(1, (w * px) / size.delivery.width, 2048 / Math.max(size.delivery.width, size.delivery.height))
    const out = { w: Math.max(1, Math.round(size.delivery.width * k)), h: Math.max(1, Math.round(size.delivery.height * k)) }
    const { steps, fill: ground } = sizeComposeSteps(ms, size, out)
    void Promise.all([...new Set(steps.map((s) => s.asset))].map(async (a) => [a, await bitmapOf(a)] as const)).then((got) => {
      if (!alive) return
      const by = new Map(got.filter((g): g is readonly [string, ImageBitmap] => !!g[1]))
      if (c.width !== out.w || c.height !== out.h) { c.width = out.w; c.height = out.h }
      const missing = compose(ctx, steps, out, (a) => by.get(a))
      setFill(ground)
      setReady(missing === 0)
      c.dataset.drawn = String(Number(c.dataset.drawn ?? 0) + 1)
    })
    return () => { alive = false }
    // key stands for the size's placement and the master's layers
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, w, h])

  return (
    <div className="cb-composed" data-composed={size.id} data-ready={ready ? '' : undefined} aria-hidden="true">
      <canvas ref={ref} className="cb-compose" style={{ background: fill, visibility: ready ? 'visible' : 'hidden' }} />
      {ready && typed && <TypeOverlay size={size} set={set} box={{ x: 0, y: 0, w, h }} />}
    </div>
  )
}
