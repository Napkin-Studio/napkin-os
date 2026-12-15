// The layer compositor (features/delayering.clan): one for every tool. drawPlan() is pure and is the same
// arithmetic as the relay's layercompose.py draw_steps(); both are held to contracts/examples/layer-compose.json.
// compose() draws a plan on a canvas 2D context (the editor's stage, Apply, the Art Director's preview, export).
//
//   a stack alone   every visible layer by rank (the background first), its box scaled to the output
//   a size          (Size.placed) the size's own box per layer, hidden where it says; its remade background in
//                   place of the background layer; a layer it does not place goes by the rule: the background
//                   covers the size, any other keeps its place in the stack fitted whole and centred (contain)

import { hexOfBytes, sha256Sync } from '../../../clan-store/src/sha256'
import type { LayerStack, Placement, StackLayer } from './types'

export interface DrawStep { asset: string; x: number; y: number; w: number; h: number; rotation: number; opacity: number }
type Layerish = Pick<StackLayer, 'id' | 'rank' | 'asset' | 'box' | 'rotation' | 'opacity' | 'visible'> & { kind?: StackLayer['kind'] }

/** Three decimals, half up: the relay's q(). */
export const q = (x: number) => Math.floor(x * 1000 + 0.5) / 1000

const byRank = (a: Layerish, b: Layerish) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
const shows = (l: Layerish) => l.visible !== false && (l.opacity ?? 1) > 0

export function drawPlan(stack: Pick<LayerStack, 'w' | 'h'>, layers: Layerish[], out: { w: number; h: number },
  placement?: Pick<Placement, 'layers' | 'background'>, size?: { w: number; h: number }): DrawStep[] {
  const { w: sw, h: sh } = stack
  const sized = placement && size
  const space = sized ? size : { w: sw, h: sh }
  const kx = out.w / space.w, ky = out.h / space.h
  const steps: DrawStep[] = []
  for (const layer of [...layers].sort(byRank)) {
    if (!shows(layer)) continue
    let asset = layer.asset
    let box = layer.box
    if (sized) {
      const own = placement.layers?.[layer.id] ?? { by: 'plan' as const }
      if (own.hidden) continue
      if (layer.kind === 'background' && !own.box) {
        if (placement.background) {
          asset = placement.background
          box = { x: 0, y: 0, w: size.w, h: size.h }
        } else {
          const k = Math.max(size.w / sw, size.h / sh)
          box = { x: (size.w - sw * k) / 2, y: (size.h - sh * k) / 2, w: sw * k, h: sh * k }
        }
      } else if (own.box) {
        box = own.box
      } else {
        const k = Math.min(size.w / sw, size.h / sh)
        const ox = (size.w - sw * k) / 2, oy = (size.h - sh * k) / 2
        box = { x: ox + box.x * k, y: oy + box.y * k, w: box.w * k, h: box.h * k }
      }
    }
    steps.push({ asset, x: q(box.x * kx), y: q(box.y * ky), w: q(box.w * kx), h: q(box.h * ky), rotation: q(layer.rotation ?? 0), opacity: q(layer.opacity ?? 1) })
  }
  return steps
}

/** A hash of what the composite shows (every visible layer's rank, asset, box, rotation and opacity): when it
 *  differs from the stack's composed_from, the composite is stale. The relay's composed_from() agrees. */
export function composedFrom(layers: Layerish[]): string {
  const lines = [...layers].sort(byRank).filter(shows).map((l) =>
    [l.rank, l.asset, ...[l.box.x, l.box.y, l.box.w, l.box.h, l.rotation ?? 0, l.opacity ?? 1].map((n) => q(n).toFixed(3))].join('|'))
  return hexOfBytes(sha256Sync(new TextEncoder().encode(lines.join('\n')))).slice(0, 32)
}

/** What compose() draws from: a bitmap (or anything drawImage takes) by asset hash. */
export type SourceOf = (asset: string) => CanvasImageSource | undefined

/** Draw a plan on `ctx` (out.w x out.h, cleared first). A layer whose pixels are not loaded yet is skipped;
 *  the count of those is returned, so the caller can draw again when they arrive. */
export function compose(ctx: CanvasRenderingContext2D, steps: DrawStep[], out: { w: number; h: number }, sourceOf: SourceOf): number {
  let missing = 0
  ctx.save()
  ctx.clearRect(0, 0, out.w, out.h)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  for (const s of steps) {
    const src = sourceOf(s.asset)
    if (!src) { missing += 1; continue }
    ctx.save()
    ctx.globalAlpha = s.opacity
    ctx.translate(s.x + s.w / 2, s.y + s.h / 2)
    if (s.rotation) ctx.rotate((s.rotation * Math.PI) / 180)
    ctx.drawImage(src, -s.w / 2, -s.h / 2, s.w, s.h)
    ctx.restore()
  }
  ctx.restore()
  return missing
}
