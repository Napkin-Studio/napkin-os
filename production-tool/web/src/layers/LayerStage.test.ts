// The layer stage's maths and gestures (features/delayering.clan design.base.stage) on the canvas engine's SelectTool:
// a click picks by alpha (the topmost visible, unlocked layer whose pixels are there, not its box), Shift adds, a
// marquee picks several, Esc clears; corners scale with the ratio kept (Shift frees it), the knob turns (Shift snaps 15
// degrees), arrows nudge; a layer may go partly or wholly off the picture.
import { describe, expect, it } from 'vitest'
import { cornerScale, cornersOf, frameOf, hitLayer, knobOf, LayerScene, localOf, onLayer, scaledAbout, turnedAbout, turnOf, type AlphaGrid, type StageLayer } from './LayerStage'
import { onPicture } from './model'

const path = () => ({ moveTo() {}, lineTo() {}, closePath() {} })
/** A grid that is opaque only in its left half: a layer whose right half is see-through. */
const leftHalf: AlphaGrid = { w: 4, h: 4, a: Uint8Array.from({ length: 16 }, (_, i) => (i % 4 < 2 ? 255 : 0)) }

const L = (id: string, rank: string, box: StageLayer['box'], extra: Partial<StageLayer> = {}): StageLayer => ({
  id, asset: `sha256:${id.padEnd(64, '0')}`, rank, box, rotation: 0, opacity: 1, visible: true, locked: false, ...extra,
})
const bg = L('bg', 'a0', { x: 0, y: 0, w: 1000, h: 800 }, { locked: true })
const bottle = L('bottle', 'a1', { x: 100, y: 100, w: 200, h: 400 })
const logo = L('logo', 'a2', { x: 150, y: 150, w: 200, h: 100 })

function stage(layers: StageLayer[] = [bg, bottle, logo], alpha: Record<string, AlphaGrid> = {}) {
  const s = new LayerScene({ bitmap: () => undefined, alphaOf: (a) => Object.entries(alpha).find(([id]) => a.startsWith(`sha256:${id}`))?.[1], newPath: path })
  s.sync(layers)
  return s
}

describe('picking', () => {
  it('a click takes the topmost visible, unlocked layer under it: by its pixels, not its box', () => {
    const layers = [bg, bottle, logo]
    // On the logo's opaque left half: the logo.
    expect(hitLayer(layers, { x: 180, y: 200 }, () => undefined)?.id).toBe('logo')
    expect(hitLayer(layers, { x: 180, y: 200 }, (a) => (a.includes('logo') ? leftHalf : undefined))?.id).toBe('logo')
    // On its see-through right half, over the bottle: the bottle.
    expect(hitLayer(layers, { x: 290, y: 200 }, (a) => (a.includes('logo') ? leftHalf : undefined))?.id).toBe('bottle')
    // The background is locked: a click there picks nothing.
    expect(hitLayer(layers, { x: 800, y: 700 }, () => undefined)).toBeUndefined()
    // A hidden layer is never picked on the picture.
    expect(hitLayer([bg, bottle, { ...logo, visible: false }], { x: 180, y: 200 }, () => undefined)?.id).toBe('bottle')
  })
  it('alpha is read in the layer\'s own turned box', () => {
    const turned = { ...logo, rotation: 180 }
    // Turned half way round, its opaque half is on the right.
    expect(onLayer(turned, { x: 330, y: 200 }, leftHalf)).toBe(true)
    expect(onLayer(turned, { x: 170, y: 200 }, leftHalf)).toBe(false)
    const u = localOf({ box: { x: 0, y: 0, w: 100, h: 100 }, rotation: 90 }, { x: 50, y: 10 })
    expect(u.x).toBeCloseTo(0.1)
    expect(u.y).toBeCloseTo(0.5)
  })
  it('the SelectTool picks on press, Shift adds, a click on nothing clears, Esc clears', () => {
    const s = stage([bg, bottle, logo], { logo: leftHalf })
    s.press({ x: 120, y: 450 })
    s.release({ x: 120, y: 450 })
    expect(s.picked()).toEqual(['bottle'])
    s.press({ x: 180, y: 200 }, { shift: true })
    s.release({ x: 180, y: 200 })
    expect(s.picked().sort()).toEqual(['bottle', 'logo'])
    s.press({ x: 900, y: 700 })
    s.release({ x: 900, y: 700 })
    expect(s.picked()).toEqual([])
    s.pick(['bg']) // from the panel: a locked layer picks there
    expect(s.picked()).toEqual(['bg'])
    s.clear()
    expect(s.picked()).toEqual([])
  })
  it('a marquee on empty picture picks what lies inside it', () => {
    const s = stage()
    s.press({ x: 50, y: 50 })
    s.drag({ x: 400, y: 600 })
    expect(s.marquee()).toEqual({ x: 50, y: 50, w: 350, h: 550 })
    s.release({ x: 400, y: 600 })
    expect(s.picked().sort()).toEqual(['bottle', 'logo'])
  })
})

describe('moving', () => {
  it('a drag on a picked layer moves it; pointer-up reports the one change; off the picture is fine', () => {
    const s = stage()
    s.press({ x: 120, y: 450 })
    s.drag({ x: -200, y: 450 })
    expect(s.release({ x: -200, y: 450 })).toEqual([{ id: 'bottle', box: { x: -220, y: 100, w: 200, h: 400 }, rotation: 0 }])
    // Wholly off the picture: still a layer, just not in the composite.
    expect(onPicture({ x: -220, y: 100, w: 200, h: 400 }, 1000, 800)).toBe(false)
    expect(s.scene.get('bottle')!.x).toBe(-220)
  })
  it('a locked layer picked from the panel never moves', () => {
    const s = stage()
    s.pick(['bg'])
    s.press({ x: 900, y: 700 })
    s.drag({ x: 950, y: 750 })
    expect(s.release({ x: 950, y: 750 })).toEqual([])
  })
  it('arrows nudge (the caller passes 1 or 10), shown at once, one report when flushed', () => {
    const s = stage()
    s.pick(['bottle'])
    s.nudge(1, 0)
    s.nudge(10, 0)
    expect(s.frame()!.box.x).toBeCloseTo(111)
    expect(s.flushNudge()).toEqual([{ id: 'bottle', box: { x: 111, y: 100, w: 200, h: 400 }, rotation: 0 }])
    expect(s.flushNudge()).toEqual([])
  })
  it('sync never moves a layer under a gesture, and follows the rows after it', () => {
    const s = stage()
    s.press({ x: 120, y: 450 })
    s.drag({ x: 130, y: 450 })
    s.sync([bg, { ...bottle, box: { ...bottle.box, x: 0 } }, logo])
    s.release({ x: 130, y: 450 })
    s.sync([bg, { ...bottle, box: { ...bottle.box, x: 0 } }, logo])
    expect(s.scene.get('bottle')!.x).toBe(0)
    s.sync([bg, logo])
    expect(s.scene.get('bottle')).toBeUndefined()
  })
})

describe('handles, with rotation', () => {
  it('the frame is the box round the turned corners; the knob sits above it', () => {
    const turned = { box: { x: 0, y: 0, w: 200, h: 100 }, rotation: 90 }
    const f = frameOf([turned])!
    expect(f.x).toBeCloseTo(50)
    expect(f.y).toBeCloseTo(-50)
    expect(f.w).toBeCloseTo(100)
    expect(f.h).toBeCloseTo(200)
    expect(cornersOf(turned)[0].x).toBeCloseTo(150)
    const k = knobOf(f, 2)
    expect(k.x).toBeCloseTo(100)
    expect(k.y).toBeLessThan(f.y)
  })
  it('a corner scales with the ratio kept, about the opposite corner; Shift frees it', () => {
    const frame = { x: 100, y: 100, w: 200, h: 400 }
    expect(cornerScale(frame, { x: 100, y: 100 }, { x: 500, y: 300 }, false)).toEqual({ kx: 2, ky: 2 })
    const free = cornerScale(frame, { x: 100, y: 100 }, { x: 500, y: 300 }, true)
    expect(free.kx).toBeCloseTo(2)
    expect(free.ky).toBeCloseTo(0.5)
    expect(scaledAbout({ box: frame, rotation: 0 }, { x: 100, y: 100 }, 2, 2)).toEqual({ x: 100, y: 100, w: 400, h: 800 })
    // A turned layer keeps its angle and its shape under a uniform scale.
    const turned = scaledAbout({ box: frame, rotation: 30 }, { x: 0, y: 0 }, 1.5, 1.5)
    expect(turned.w / turned.h).toBeCloseTo(0.5)
  })
  it('the knob turns about the frame\'s centre; Shift snaps one layer to 15 degree steps', () => {
    expect(turnOf({ x: 0, y: 0 }, { x: 0, y: -10 }, { x: 10, y: 0 }, false)).toBeCloseTo(90)
    expect(turnOf({ x: 0, y: 0 }, { x: 0, y: -10 }, { x: 10, y: -3 }, true) % 15).toBe(0)
    const t = turnedAbout({ box: { x: 0, y: 0, w: 10, h: 10 }, rotation: 0 }, { x: 100, y: 5 }, 180)
    expect(t.box.x).toBeCloseTo(190)
    expect(t.rotation).toBe(180)
  })
  it('on the stage: a corner drag scales the picked layer, the knob drag turns it, each reported once', () => {
    const s = stage()
    s.pick(['bottle'])
    // The se corner handle sits HANDLE_PAD outside the frame (zoom 1).
    s.press({ x: 306, y: 506 })
    s.drag({ x: 506, y: 906 })
    const scaled = s.release({ x: 506, y: 906 })
    expect(scaled).toHaveLength(1)
    expect(scaled[0].box.w / scaled[0].box.h).toBeCloseTo(0.5)
    expect(scaled[0].box.x).toBeCloseTo(100)
    // Shift frees the ratio.
    const f = s.frame()!.box
    s.press({ x: f.x + f.w + 6, y: f.y + f.h + 6 })
    s.drag({ x: f.x + f.w * 2, y: f.y + f.h }, { shift: true })
    const free = s.release({ x: f.x + f.w * 2, y: f.y + f.h }, { shift: true })
    expect(free[0].box.w / free[0].box.h).not.toBeCloseTo(0.5)
    // The knob, above the top middle.
    const g = s.frame()!.box
    const k = knobOf(g, 1)
    s.press(k)
    s.drag({ x: g.x + g.w + 400, y: g.y + g.h / 2 }, { shift: true })
    const turned = s.release({ x: g.x + g.w + 400, y: g.y + g.h / 2 }, { shift: true })
    expect(Math.abs(turned[0].rotation) % 15).toBe(0)
    expect(turned[0].rotation).not.toBe(0)
  })
})
