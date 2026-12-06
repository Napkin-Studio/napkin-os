// A layer's pixels in the browser (features/delayering.clan, phase 2e): the pictures the per-layer actions send or make.
// Every one is drawn by the shared compositor (compose.ts), so what is sent is what the stage shows.
//
//   layersPng       some layers alone, at a size (Fill behind sends the background alone)
//   footprint       where a layer covers the picture, as a mask (Fill behind's hole), grown a little
//   onWhite         a layer flattened onto white (a transparent reference comes back with a drawn checkerboard)
//   clippedTo       new pixels kept only where the old layer was (Regenerate's result as a layer)
//   merged          two or more layers as one picture at the box round them (Merge down)

import { compose, drawPlan } from './compose'
import { frameOf } from './LayerStage'
import type { LayerBox, StackLayer } from './types'

export type ImageOf = (sha: string) => Promise<CanvasImageSource & { width: number; height: number }>

function canvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(w))
  c.height = Math.max(1, Math.round(h))
  return c
}

export function png(c: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not make the picture.'))), 'image/png'))
}

async function sources(layers: readonly StackLayer[], image: ImageOf) {
  const m = new Map<string, CanvasImageSource>()
  for (const l of layers) if (!m.has(l.asset)) m.set(l.asset, await image(l.asset))
  return m
}

/** Layers drawn alone (visible or not) at out, in a stack of w x h. */
export async function layersCanvas(layers: readonly StackLayer[], stack: { w: number; h: number }, out: { w: number; h: number }, image: ImageOf): Promise<HTMLCanvasElement> {
  const c = canvas(out.w, out.h)
  const src = await sources(layers, image)
  const shown = layers.map((l) => ({ ...l, visible: true, opacity: 1 }))
  compose(c.getContext('2d')!, drawPlan(stack, shown, out), out, (a) => src.get(a))
  return c
}

/** Where a layer covers the picture at w x h: 255 where its pixels are, grown by `grow` pixels (a hole a fill can
 *  cover: a seam at the edge would show the old object's fringe). */
export async function footprint(layer: StackLayer, stack: { w: number; h: number }, out: { w: number; h: number }, image: ImageOf, grow = Math.max(2, Math.round(out.w * 0.008))): Promise<Uint8Array> {
  const c = await layersCanvas([layer], stack, out, image)
  const data = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data
  const w = c.width, h = c.height
  let m: Uint8Array = new Uint8Array(w * h)
  for (let i = 0; i < m.length; i++) m[i] = data[i * 4 + 3] >= 24 ? 255 : 0
  if (grow > 0) m = dilate(m, w, h, grow)
  return m
}

/** A square dilation, rows then columns (pure). */
export function dilate(m: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const tmp = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    let last = -Infinity
    for (let x = 0; x < w; x++) if (m[y * w + x]) last = x; else if (x - last <= r) tmp[y * w + x] = 255
    for (let x = 0; x < w; x++) tmp[y * w + x] = tmp[y * w + x] || m[y * w + x]
    let next = Infinity
    for (let x = w - 1; x >= 0; x--) if (m[y * w + x]) next = x; else if (next - x <= r) tmp[y * w + x] = 255
  }
  const out = new Uint8Array(w * h)
  for (let x = 0; x < w; x++) {
    let last = -Infinity
    for (let y = 0; y < h; y++) if (tmp[y * w + x]) { last = y; out[y * w + x] = 255 } else if (y - last <= r) out[y * w + x] = 255
    let next = Infinity
    for (let y = h - 1; y >= 0; y--) if (tmp[y * w + x]) next = y; else if (next - y <= r) out[y * w + x] = 255
  }
  return out
}

/** A layer's own pixels laid on white, at their own size (at most `max` a side). */
export async function onWhite(layer: StackLayer, image: ImageOf, max = 2048): Promise<HTMLCanvasElement> {
  const src = await image(layer.asset)
  const k = Math.min(1, max / Math.max(src.width, src.height))
  const c = canvas(src.width * k, src.height * k)
  const ctx = c.getContext('2d')!
  ctx.fillStyle = '#FFFFFF'
  ctx.fillRect(0, 0, c.width, c.height)
  ctx.drawImage(src, 0, 0, c.width, c.height)
  return c
}

/** New pixels as a layer: drawn at the old layer's own size and kept only where the old layer was opaque. */
export async function clippedTo(fresh: string, old: StackLayer, image: ImageOf): Promise<HTMLCanvasElement> {
  const was = await image(old.asset)
  const now = await image(fresh)
  const c = canvas(was.width, was.height)
  const ctx = c.getContext('2d')!
  ctx.drawImage(now, 0, 0, c.width, c.height)
  ctx.globalCompositeOperation = 'destination-in'
  ctx.drawImage(was, 0, 0, c.width, c.height)
  return c
}

/** Layers as one, at the box round them as drawn (in the stack's pixels), drawn `scale` times sharper (at most 4096 a
 *  side). Bottom first, each with its own opacity and turn. */
export async function merged(layers: readonly StackLayer[], image: ImageOf, scale = 1): Promise<{ canvas: HTMLCanvasElement; box: LayerBox }> {
  const box = frameOf(layers)
  if (!box) throw new Error('Nothing to merge.')
  const k = Math.min(scale, 4096 / Math.max(box.w, box.h))
  const out = { w: Math.max(1, Math.round(box.w * k)), h: Math.max(1, Math.round(box.h * k)) }
  const c = canvas(out.w, out.h)
  const src = await sources(layers, image)
  const moved = layers.map((l) => ({ ...l, visible: true, box: { ...l.box, x: l.box.x - box.x, y: l.box.y - box.y } }))
  compose(c.getContext('2d')!, drawPlan({ w: box.w, h: box.h }, moved, out), out, (a) => src.get(a))
  return { canvas: c, box: { x: Math.round(box.x * 100) / 100, y: Math.round(box.y * 100) / 100, w: Math.round(box.w * 100) / 100, h: Math.round(box.h * 100) / 100 } }
}
