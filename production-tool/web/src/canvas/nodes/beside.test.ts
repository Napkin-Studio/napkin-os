// A node made beside another keeps clear of every card there, the Brief card too (UAT 2026-11-21, F18: after Plan
// shots the Brief card sat on top of the new Storyboard node).
import { describe, expect, it } from 'vitest'
import type { CanvasElement } from '../core/canvasAdapter'
import { besideBox } from './make'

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
})
