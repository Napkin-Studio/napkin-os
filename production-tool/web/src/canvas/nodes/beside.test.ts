// A node made beside another keeps clear of every card there, the Brief card too (UAT 2026-11-21, F18: after Plan
// shots the Brief card sat on top of the new Storyboard node).
import { describe, expect, it } from 'vitest'
import type { CanvasElement } from '../core/canvasAdapter'
import { besideBox } from './make'
import { placeNode } from './nodes'
import { shownCards } from './shown'
import type { CanvasAdapter } from '../core/canvasAdapter'
import type { ProductionDocument } from '../../contracts/types'

const el = (id: string, kind: string, x: number, y: number, width: number, height: number) =>
  ({ id, type: 'rectangle', x, y, width, height, isDeleted: false, customData: { kind, id: `${kind}_1` } }) as unknown as CanvasElement

describe('besideBox', () => {
  it('goes below a Brief card that sits where it would land', () => {
    const script = el('s', 'script', 0, 0, 400, 360)
    const brief = el('b', 'brief', 440, 100, 280, 140)
    const box = besideBox([script, brief], script, 'storyboard')
    const overlaps = box.x < brief.x + brief.width && box.x + box.w > brief.x && box.y < brief.y + brief.height && box.y + box.h > brief.y
    expect(overlaps).toBe(false)
  })

  it('follows the flow, Script then Storyboard then Film, left to right (owner 2026-12-11)', () => {
    const script = el('s', 'script', 0, 0, 236, 250)
    const sb = el('b', 'storyboard', 1000, 0, 480, 194)
    const film = el('f', 'video', 2000, 0, 252, 268)
    // A storyboard right of its script, left of its film.
    expect(besideBox([script], script, 'storyboard').x).toBeGreaterThanOrEqual(script.x + script.width)
    const left = besideBox([film], film, 'storyboard')
    expect(left.x + left.w).toBeLessThanOrEqual(film.x)
    expect(left.w).toBe(480)
    // A script left of its storyboard; a film right of its storyboard.
    const sc = besideBox([sb], sb, 'script')
    expect(sc.x + sc.w).toBeLessThanOrEqual(sb.x)
    expect(besideBox([sb], sb, 'video').x).toBeGreaterThanOrEqual(sb.x + sb.width)
  })

  it('keeps clear of a card that draws taller than its element (its step foot), and of the new card\'s own foot', () => {
    const script = el('s', 'script', 0, 0, 236, 250)
    const sb = el('b', 'storyboard', 336, 220, 480, 194)
    shownCards.replace([{ elId: 'b', kind: 'storyboard', elHeight: 194, height: 290 }])
    try {
      // Right of the script, top-aligned: its 194-high element would end above the old one (at 220), but the new card
      // draws 290 tall too, so it goes below the old one as that draws (to 510).
      const box = besideBox([script, sb], script, 'storyboard')
      expect(box.y).toBeGreaterThanOrEqual(220 + 290)
      expect(box.h).toBe(194)
    } finally { shownCards.clear() }
  })
})

// + Node (final live test 2026-12-12, i2-00: a new Storyboard landed on the one there, its foot over the old card's head).
describe('placeNode', () => {
  const canvasOf = (els: CanvasElement[]) => ({ elements: () => els, visibleBounds: () => ({ minX: 0, minY: 0, maxX: 1000, maxY: 1000 }) }) as unknown as CanvasAdapter
  const doc = { boards: {} } as unknown as ProductionDocument
  const hit = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

  it('lands a new storyboard clear of the old one as both draw, foot and all', () => {
    // The old storyboard just under the middle of the view, its card drawing 290 tall over a 194-high element.
    const old = el('b', 'storyboard', 260, 560, 480, 194)
    shownCards.replace([{ elId: 'b', kind: 'storyboard', elHeight: 194, height: 290 }])
    try {
      const { box } = placeNode(canvasOf([old]), doc, 'storyboard')
      expect(box.h).toBe(194)
      expect(hit({ ...box, h: 290 }, { x: 260, y: 560, w: 480, h: 290 })).toBe(false)
    } finally { shownCards.clear() }
  })

  it('places as before when nothing is measured', () => {
    const old = el('b', 'storyboard', 260, 560, 480, 194)
    const { box } = placeNode(canvasOf([old]), doc, 'storyboard')
    expect(hit(box, { x: 260, y: 560, w: 480, h: 194 })).toBe(false)
  })
})
