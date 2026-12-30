// Ground that is drawn but never stands in the way (features/set-kit-more.clan): an area, a keep-out and water, laid
// on the ground as thin parts so the 3D view, the drag preview, hiding, phases and picking by id work on them as on
// any item. A zone is cut into triangles (three's ShapeUtils, earcut) and each triangle is one `prism` part whose
// matrix maps the unit triangle onto it; a water channel is a box along each stretch of its middle line and a disc at
// each bend. Plain areas and keep-outs are site marks (tag `mark`: SetView.marks hides them, so they never reach a
// still); ground that says what it is (trackway, mats, its own colour) and water are tagged `ground`. Both tags are
// left out of the camera checks' world (checks/world.ts).
import { Matrix4, ShapeUtils, Vector2 } from 'three'
import type { Parts } from '../kit/parts'
import type { Json } from '../types'
import * as G from './geom'

/** How thick a ground slab is, and where its top is (under the path ribbon, which starts at 0.02 m). */
export const GROUND = { t: 0.006, mark: 0.008, ground: 0.011, water: 0.014 } as const
const COLOUR = { mark: 0xb9c7a2, keep_out: 0xd9534f, trackway: 0x8b8f93, ground_mat: 0x6f7f5a, area: 0x9aa58a, water: 0x3f7fb5 }

/** Whether a ground item is a site mark: a plain area (no made_of, no colour of its own) or a keep-out. */
export const isMark = (it: Json): boolean => it.kind === 'keep_out' || (it.kind === 'area' && !it.made_of && it.color == null)

/** One triangle (a, b, c in x, z) as a prism part `t` thick whose top is at `top`. The prism primitive's triangle is
 *  (-0.5, -0.5), (0.5, -0.5), (0, 0.5) in its x-y, extruded along z (render/batch.ts prismGeo): its x-y goes onto the
 *  ground and its z goes up, so the top cap faces up (the corners are taken anticlockwise seen from above). */
export function triangleMatrix(a: G.Pt, b: G.Pt, c: G.Pt, top: number, t: number): Matrix4 {
  // seen from above (x east, z south, y up), the unit triangle's winding keeps the cap up when (b - a) × (c - a) < 0 in x, z
  if ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 0) [b, c] = [c, b]
  const ax = b[0] - a[0], az = b[1] - a[1], bx = c[0] - a[0] - 0.5 * ax, bz = c[1] - a[1] - 0.5 * az
  const ox = a[0] + 0.5 * ax + 0.5 * bx, oz = a[1] + 0.5 * az + 0.5 * bz
  return new Matrix4().set(
    ax, bx, 0, ox,
    0, 0, t, top - t / 2,
    az, bz, 0, oz,
    0, 0, 0, 1)
}
/** A simple polygon cut into triangles (index triples into poly). */
export function triangulate(poly: readonly G.Pt[]): number[][] {
  return ShapeUtils.triangulateShape(poly.map(([x, z]) => new Vector2(x, z)), [])
}
/** A polygon laid on the ground as prism parts. */
export function fillPoly(P: Parts, poly: readonly G.Pt[], mat: string, color: number, top: number): void {
  for (const [i, j, k] of triangulate(poly)) P.add('prism', mat, color, triangleMatrix(poly[i], poly[j], poly[k], top, GROUND.t))
}
/** A band `half` either side of a line of points (a channel): a box along each stretch, a disc at each bend. */
export function fillBand(P: Parts, pts: readonly G.Pt[], half: number, mat: string, color: number, top: number, loop = false): void {
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1], L = Math.hypot(bx - ax, bz - az); if (L < 1e-6) continue
    P.box(2 * half, GROUND.t, L, (ax + bx) / 2, top - GROUND.t / 2, (az + bz) / 2, mat, color, Math.atan2(bx - ax, bz - az))
  }
  for (let i = loop ? 0 : 1; i < (loop ? pts.length - 1 : pts.length - 1); i++) P.prim('disc', half, 1, half, pts[i][0], top + 0.0005, pts[i][1], mat, color)
}

/** A water item's record: where it is wet. A zone has its polygon; a channel its sampled middle line and half width. */
export interface WaterRec { id: string; kind: 'water'; it: Json; poly?: G.Pt[]; line?: G.Pt[]; half?: number; loop?: boolean; area: number; length?: number; bounds: [number, number, number, number] }
/** The water record of one item (null when it has neither a zone nor two points). */
export function waterRecord(it: Json): WaterRec | null {
  if (it.zone) { const poly = G.zonePoly(it.zone); return { id: it.id, kind: 'water', it, poly, area: G.polyArea(poly), bounds: G.polyBounds(poly) } }
  const pts: G.Pt[] = (it.points || []).filter((p: G.Pt, i: number, a: G.Pt[]) => i === 0 || Math.hypot(p[0] - a[i - 1][0], p[1] - a[i - 1][1]) > 1e-6)
  if (pts.length < 2) return null
  const loop = !!it.loop && pts.length >= 3, S = G.samplePath(pts, { curve: it.curve, loop, step: it.curve ? 1 : 1e9 })
  const line: G.Pt[] = S.map((q) => [q.x, q.z]), half = (it.width ?? 6) / 2, b = G.polyBounds(line)
  const length = S[S.length - 1].s
  return { id: it.id, kind: 'water', it, line, half, loop, area: length * half * 2, length, bounds: [b[0] - half, b[1] - half, b[2] + half, b[3] + half] }
}
/** The water at (x, z), or null. */
export function waterAt(waters: readonly WaterRec[], x: number, z: number, margin = 0): WaterRec | null {
  for (const w of waters) {
    const b = w.bounds; if (x < b[0] - margin || x > b[2] + margin || z < b[1] - margin || z > b[3] + margin) continue
    if (w.poly) { if (G.inPoly(w.poly, x, z) || (margin > 0 && G.distToPolyline([...w.poly, w.poly[0]], x, z) < margin)) return w }
    else if (w.line && G.distToPolyline(w.line, x, z) < (w.half as number) + margin) return w
  }
  return null
}
/** Lay a ground item's parts (area, keep-out, water). P.sid is the item's id. */
export function groundParts(P: Parts, it: Json, poly: G.Pt[] | null, water: WaterRec | null): void {
  const mark = isMark(it), tag0 = P.tag
  P.tag = mark ? 'mark' : 'ground'
  try {
    if (it.kind === 'water' && water) {
      const color = it.color ?? COLOUR.water
      if (water.poly) fillPoly(P, water.poly, 'water', color, GROUND.water)
      else if (water.line) fillBand(P, water.line, water.half as number, 'water', color, GROUND.water, water.loop)
    } else if (poly) {
      const color = it.kind === 'keep_out' ? COLOUR.keep_out : it.color ?? (it.made_of === 'trackway' ? COLOUR.trackway : it.made_of === 'ground_mat' ? COLOUR.ground_mat : COLOUR.mark)
      fillPoly(P, poly, mark ? 'mark' : 'ground', color, mark ? GROUND.mark : GROUND.ground)
    }
  } finally { P.tag = tag0 }
}
