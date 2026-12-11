// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Where the bubble goes: beside the target with room, flipped at the edges, never over it, in the view,
// at 1280x800, 1024x640 and a phone; and how a picture scales (features/guided-tours.clan).

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PAD, fitStill, overlaps, padded, place, placeOnStill, scaleRect, stillBox, type Size } from '../src/tour/place.ts'
import type { Rect } from '../src/tour/types.ts'

const DESK: Size = { w: 1280, h: 800 }
const SMALL: Size = { w: 1024, h: 640 }
const PHONE: Size = { w: 375, h: 667 }
const BUBBLE: Size = { w: 340, h: 190 }
const box = (p: { x: number; y: number }, b: Size): Rect => ({ x: p.x, y: p.y, w: b.w, h: b.h })
const within = (r: Rect, v: Size) => r.x >= 0 && r.y >= 0 && r.x + r.w <= v.w && r.y + r.h <= v.h

test('the bubble sits beside the target, to the right first, and never over it', () => {
  const t: Rect = { x: 74, y: 300, w: 300, h: 90 }
  const p = place(t, DESK, BUBBLE)
  assert.equal(p.side, 'right')
  assert.equal(p.x, 74 + 300 + PAD + 14)
  assert.equal(overlaps(box(p, BUBBLE), padded(t)), false)
})

test('at the right edge it flips to the left; low and wide, it goes above; high and wide, below', () => {
  const right: Rect = { x: 1000, y: 300, w: 240, h: 80 }
  assert.equal(place(right, DESK, BUBBLE).side, 'left')
  const wideLow: Rect = { x: 60, y: 520, w: 1100, h: 60 }
  assert.equal(place(wideLow, DESK, BUBBLE).side, 'above')
  const wideHigh: Rect = { x: 60, y: 60, w: 1100, h: 60 }
  assert.equal(place(wideHigh, DESK, BUBBLE).side, 'below')
})

test('over a grid of targets, at both desktop sizes, the bubble stays in the view and off the target', () => {
  for (const view of [DESK, SMALL]) {
    for (let x = 20; x < view.w - 140; x += 130) {
      for (let y = 20; y < view.h - 60; y += 90) {
        const t: Rect = { x, y, w: 120, h: 40 }
        const p = place(t, view, BUBBLE)
        const b = box(p, BUBBLE)
        assert.ok(within(b, view), `in view at ${x},${y} (${view.w}x${view.h})`)
        assert.equal(overlaps(b, padded(t)), false, `off the target at ${x},${y} (${view.w}x${view.h})`)
      }
    }
  }
})

test('a tall target at 1024x640 is cleared too', () => {
  const t: Rect = { x: 96, y: 356, w: 716, h: 198 }
  const p = place(t, SMALL, BUBBLE)
  assert.equal(overlaps(box(p, BUBBLE), padded(t)), false)
  assert.ok(within(box(p, BUBBLE), SMALL))
})

test('with no target the bubble is centred', () => {
  const p = place(null, DESK, BUBBLE)
  assert.equal(p.side, 'center')
  assert.equal(p.x, (1280 - 340) / 2)
})

test('under 720 px wide it is a bottom sheet, and a top sheet when the target is down there', () => {
  assert.deepEqual(place({ x: 20, y: 100, w: 200, h: 40 }, PHONE, { w: 375, h: 200 }), { x: 0, y: 467, side: 'sheet-bottom', sheet: true })
  const low = place({ x: 20, y: 560, w: 200, h: 40 }, PHONE, { w: 375, h: 200 })
  assert.equal(low.side, 'sheet-top')
  assert.equal(low.sheet, true)
  assert.equal(place(null, { w: 719, h: 600 }, BUBBLE).sheet, true)
  assert.equal(place(null, { w: 720, h: 600 }, BUBBLE).sheet, false)
})

test('the picture scales to fit and its coordinates scale with it', () => {
  assert.equal(fitStill(DESK), 1)
  assert.equal(fitStill(SMALL), 0.8)
  assert.equal(fitStill({ w: 2000, h: 1200 }), 1, 'never larger than it is')
  assert.ok(Math.abs(fitStill(PHONE) - 375 / 1280) < 1e-9)
  assert.deepEqual(stillBox(SMALL), { scale: 0.8, x: 0, y: 0, w: 1024, h: 640 })
  const b = stillBox(PHONE)
  assert.equal(b.x, 0)
  assert.ok(b.y > 0, 'centred up and down')
  assert.deepEqual(scaleRect({ x: 100, y: 200, w: 300, h: 100 }, { scale: 0.8, x: 0, y: 0 }), { x: 80, y: 160, w: 240, h: 80 })
})

test('on a picture the bubble goes where the mock put it when that is clear, and is moved when it is not', () => {
  const r: Rect = { x: 96, y: 356, w: 716, h: 198 }
  const clear = placeOnStill(r, { x: 830, y: 356 }, 340, DESK, BUBBLE)
  assert.deepEqual([clear.x, clear.y], [830, 356])
  // at 1024x640 the mock's spot is scaled to 664 and runs out of the view: placed anew, off the highlight
  const small = placeOnStill(r, { x: 830, y: 356 }, 340, SMALL, BUBBLE)
  const hl = padded(scaleRect(r, stillBox(SMALL)))
  assert.equal(overlaps(box(small, BUBBLE), hl), false)
  assert.ok(within(box(small, BUBBLE), SMALL))
  assert.equal(placeOnStill(r, { x: 830, y: 356 }, 340, PHONE, { w: 375, h: 200 }).sheet, true)
})
