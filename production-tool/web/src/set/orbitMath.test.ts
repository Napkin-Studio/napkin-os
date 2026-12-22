import { describe, expect, it } from 'vitest'
import { apply, camOf, EL_MAX, EL_MIN, frameBox, ghostMatrix, groundAt, handleOf, newRig, orbitBy, panBy, screenOf, walkBy, zoomAt } from './orbitMath'
import { buildItem } from './planView'
import type { SetItem } from './model'

const W = 800, H = 500
const close = (a: readonly number[], b: readonly number[], eps = 1e-6) => a.forEach((x, i) => expect(Math.abs(x - b[i]!)).toBeLessThan(eps))

describe('the Orbit camera', () => {
  it('a ground point lands on screen where the ray under that pixel meets the ground', () => {
    const c = camOf({ ...newRig(), target: [10, 0, -5], dist: 80 })
    for (const p of [[0, 0], [25, -12], [-30, 18]] as const) {
      const s = screenOf(c, [p[0], 0, p[1]], W, H)!
      close(groundAt(c, s.x, s.y, W, H)!, p, 1e-6)
    }
    // the target is in the middle of the view
    const m = screenOf(c, [10, 0, -5], W, H)!
    close([m.x, m.y], [W / 2, H / 2], 1e-6)
  })

  it('above the horizon there is no ground, and behind the camera no screen point', () => {
    const c = camOf({ ...newRig(), el: 0.1 })
    expect(groundAt(c, W / 2, 0, W, H)).toBeNull()
    const back = [c.pos[0] * 2, 1, c.pos[2] * 2] as [number, number, number]
    expect(screenOf(c, back, W, H)).toBeNull()
  })

  it('a walk goes the way the camera faces, at its height, angle and distance', () => {
    for (const az of [0, 0.7, Math.PI / 2, -2.5]) {
      const r = { ...newRig(), target: [3, 2, 4] as [number, number, number], az, el: 0.4 }, was = camOf(r)
      const flat = Math.hypot(was.look[0] - was.pos[0], was.look[2] - was.pos[2])
      const fx = (was.look[0] - was.pos[0]) / flat, fz = (was.look[2] - was.pos[2]) / flat
      const ahead = camOf(walkBy(r, 0, 5)), aside = camOf(walkBy(r, 5, 0))
      close(ahead.pos, [was.pos[0] + fx * 5, was.pos[1], was.pos[2] + fz * 5])
      close(ahead.look, [was.look[0] + fx * 5, was.look[1], was.look[2] + fz * 5])
      close(aside.pos, [was.pos[0] - fz * 5, was.pos[1], was.pos[2] + fx * 5])
      // to the right on the screen
      expect(screenOf(was, [r.target[0] - fz, 2, r.target[2] + fx], W, H)!.x).toBeGreaterThan(W / 2)
    }
  })

  it('orbit keeps the elevation between the ground and straight down; zoom keeps the point under the pointer', () => {
    const r = newRig()
    expect(orbitBy(r, 0, 1e6).el).toBe(EL_MAX)
    expect(orbitBy(r, 0, -1e6).el).toBe(EL_MIN)
    const g = groundAt(camOf(r), 600, 380, W, H)!
    const z = zoomAt(r, 1.6, g, 1e4)
    close(groundAt(camOf(z), 600, 380, W, H)!, g, 1e-6)
    expect(z.dist).toBeCloseTo(r.dist / 1.6)
  })

  it('pan slides the ground with the pointer sideways', () => {
    const r = { ...newRig(), az: 0, dist: 100 }
    const a = groundAt(camOf(r), W / 2, H / 2, W, H)!
    const p = panBy(r, 40, 0, H)
    const b = groundAt(camOf(p), W / 2 + 40, H / 2, W, H)!
    close(b, a, 1e-6)
  })

  it('frame puts a box in view', () => {
    const r = frameBox(newRig(), [-9, -6, 9, 6], 10, W / H, 1e4)
    const c = camOf(r)
    for (const [x, z] of [[-9, -6], [9, -6], [9, 6], [-9, 6]] as const) {
      const s = screenOf(c, [x, 0, z], W, H)!
      expect(s.x).toBeGreaterThan(0); expect(s.x).toBeLessThan(W); expect(s.y).toBeGreaterThan(0); expect(s.y).toBeLessThan(H)
    }
  })
})

describe('a drag’s preview as a matrix (the engine poses the built parts with it)', () => {
  const tent: SetItem = { kind: 'tent', at: [10, 4], w: 6, d: 4, yaw: 0 } as SetItem
  const foots = buildItem({ ...tent, id: 't' }).foots

  it('a move translates by the new place', () => {
    close(apply(ghostMatrix(tent, { at: [13, 2] }, foots)!, [10, 1, 4]), [13, 1, 2])
  })

  it('a turn turns about the item’s place, the engine’s way (geom.ts rot)', () => {
    const m = ghostMatrix(tent, { yaw: 90 }, foots)!
    // a point 3 m east of the place: rot(3, 0, 90°) = (0, -3)
    close(apply(m, [13, 0, 4]), [10, 0, 1], 1e-9)
    close(apply(m, [10, 2, 4]), [10, 2, 4], 1e-9)
  })

  it('a size stretches in the item’s own frame about its place', () => {
    const m = ghostMatrix(tent, { w: 12 }, foots)!
    close(apply(m, [13, 0, 4]), [16, 0, 4], 1e-9)
    close(apply(m, [10, 0, 6]), [10, 0, 6], 1e-9)
  })

  it('nothing changed is no pose; the handle rings the footprint', () => {
    expect(ghostMatrix(tent, { at: [10, 4] }, foots)).toBeNull()
    const h = handleOf(buildItem({ ...tent, id: 't' }))!
    close(h.c, [10, 4])
    expect(h.r).toBeCloseTo(Math.hypot(6, 4) / 2 + 1.5)
  })
})
