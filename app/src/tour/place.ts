// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Where the bubble goes, and how a picture fits: pure arithmetic, tested at 1280x800, 1024x640 and a phone.

import type { Rect } from './types'

export interface Size { w: number; h: number }
export type Side = 'right' | 'left' | 'below' | 'above' | 'sheet-bottom' | 'sheet-top' | 'center'
export interface Placed { x: number; y: number; side: Side; sheet: boolean }

/** The mock's pictures are 1280x800. */
export const STILL: Size = { w: 1280, h: 800 }
/** The highlight's padding around its element (the mock's). */
export const PAD = 6
/** Under this width the bubble is a bottom sheet. */
export const SHEET_BELOW = 720
const MARGIN = 12
const GAP = 14

export const padded = (r: Rect, pad = PAD): Rect => ({ x: r.x - pad, y: r.y - pad, w: r.w + pad * 2, h: r.h + pad * 2 })

export const overlaps = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
const inside = (r: Rect, view: Size) => r.x >= MARGIN && r.y >= MARGIN && r.x + r.w <= view.w - MARGIN && r.y + r.h <= view.h - MARGIN

/**
 * The bubble's top-left. Beside the target when there is room (right, left, below, above, in that order),
 * never over it; clamped into the view; a bottom sheet on a narrow screen (a top sheet if the target is down there).
 * With no target (null) the bubble is centred.
 */
export function place(target: Rect | null, view: Size, bubble: Size): Placed {
  const sheet = view.w < SHEET_BELOW
  if (sheet) {
    const w = view.w
    const bottom: Rect = { x: 0, y: view.h - bubble.h, w, h: bubble.h }
    if (target && overlaps(padded(target), bottom)) return { x: 0, y: 0, side: 'sheet-top', sheet: true }
    return { x: 0, y: Math.max(0, view.h - bubble.h), side: 'sheet-bottom', sheet: true }
  }
  if (!target) return { x: Math.round((view.w - bubble.w) / 2), y: Math.round(Math.max(MARGIN, (view.h - bubble.h) / 2)), side: 'center', sheet: false }
  const t = padded(target)
  const ys = (y: number) => clamp(y, MARGIN, Math.max(MARGIN, view.h - bubble.h - MARGIN))
  const xs = (x: number) => clamp(x, MARGIN, Math.max(MARGIN, view.w - bubble.w - MARGIN))
  const tries: { side: Side; r: Rect }[] = [
    { side: 'right', r: { x: t.x + t.w + GAP, y: ys(target.y), w: bubble.w, h: bubble.h } },
    { side: 'left', r: { x: t.x - GAP - bubble.w, y: ys(target.y), w: bubble.w, h: bubble.h } },
    { side: 'below', r: { x: xs(target.x), y: t.y + t.h + GAP, w: bubble.w, h: bubble.h } },
    { side: 'above', r: { x: xs(target.x), y: t.y - GAP - bubble.h, w: bubble.w, h: bubble.h } },
  ]
  for (const c of tries) if (inside(c.r, view) && !overlaps(c.r, t)) return { x: Math.round(c.r.x), y: Math.round(c.r.y), side: c.side, sheet: false }
  // No side fits whole: the one that leaves the least of the bubble over the target, clamped into view.
  let best = tries[0]
  let least = Infinity
  for (const c of tries) {
    const r = { ...c.r, x: xs(c.r.x), y: ys(c.r.y) }
    const o = overlap(r, t)
    if (o < least) { least = o; best = { side: c.side, r } }
  }
  const r = { x: xs(best.r.x), y: ys(best.r.y) }
  return { x: Math.round(r.x), y: Math.round(r.y), side: best.side, sheet: false }
}

function overlap(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  return w > 0 && h > 0 ? w * h : 0
}

/** The picture's scale, as large as fits without cutting it (never larger than it is). */
export function fitStill(view: Size, still: Size = STILL): number {
  return Math.min(1, view.w / still.w, view.h / still.h)
}

/** The picture's box in the view (centred), and its scale. */
export function stillBox(view: Size, still: Size = STILL): { scale: number; x: number; y: number; w: number; h: number } {
  const scale = fitStill(view, still)
  const w = still.w * scale
  const h = still.h * scale
  return { scale, x: Math.round((view.w - w) / 2), y: Math.round((view.h - h) / 2), w: Math.round(w), h: Math.round(h) }
}

/** The mock's rect on the scaled, centred picture, in view pixels. */
export function scaleRect(r: Rect, box: { scale: number; x: number; y: number }): Rect {
  return { x: Math.round(box.x + r.x * box.scale), y: Math.round(box.y + r.y * box.scale), w: Math.round(r.w * box.scale), h: Math.round(r.h * box.scale) }
}

/**
 * The bubble on a picture: where the mock put it (scaled), when that stays in view and off the highlight;
 * otherwise where `place` says.
 */
export function placeOnStill(r: Rect | undefined, b: { x: number; y: number } | undefined, bw: number, view: Size, bubble: Size): Placed {
  const box = stillBox(view)
  const rr = r ? scaleRect(r, box) : null
  if (view.w < SHEET_BELOW || !b) return place(rr, view, bubble)
  const spot = { x: Math.round(box.x + b.x * box.scale), y: Math.round(box.y + b.y * box.scale), w: bw, h: bubble.h }
  if (inside(spot, view) && !(rr && overlaps(spot, padded(rr)))) return { x: spot.x, y: spot.y, side: 'right', sheet: false }
  return place(rr, view, bubble)
}
