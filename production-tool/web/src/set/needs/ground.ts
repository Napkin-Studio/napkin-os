// From a place on a picture to a place on the ground (features/producer-reads-all.clan). The model gives fractions of
// the picture it saw; every metre is worked out here, from the drawing's own scale (site.underlay; set/underlay.ts), so a
// measured position is a sum and never a guess. A picture with no scale gives no metres: only where on it a thing is.
import type { SetFinding, SetNeedFacts, SetSitePlan } from '../../contracts/types'
import type { Vec2 } from '../model'
import { pxToGround } from '../underlay'

const r1 = (n: number) => Math.round(n * 10) / 10

/** The ground under a point of a picture, its fractions across and down. */
export function toGround(p: SetSitePlan, [u, v]: readonly [number, number]): Vec2 {
  const [x, z] = pxToGround({ ref: '', px: p.px, m_per_px: p.mPerPx, at: p.at, yaw: p.yaw }, [u * p.px[0], v * p.px[1]])
  return [r1(x), r1(z)]
}

/** A part of a drawing (a rectangle of its fractions) as a drawing of its own, with its own place on the ground. */
export function cutPlan(p: SetSitePlan, [u1, v1, u2, v2]: readonly [number, number, number, number]): SetSitePlan {
  const at = pxToGround({ ref: '', px: p.px, m_per_px: p.mPerPx, at: p.at, yaw: p.yaw }, [((u1 + u2) / 2) * p.px[0], ((v1 + v2) / 2) * p.px[1]])
  const w = Math.max(1, Math.round((u2 - u1) * p.px[0]))
  return { ...p, mPerPx: ((u2 - u1) * p.px[0] * p.mPerPx) / w, px: [w, Math.max(1, Math.round((v2 - v1) * p.px[1]))], at: [Math.round(at[0] * 100) / 100, Math.round(at[1] * 100) / 100], part: true }
}

/** What a finding says of the thing, its places on the ground when its picture has a scale. */
export function factsOf(f: SetFinding, plan: SetSitePlan | undefined, picture: string | undefined): SetNeedFacts {
  const { kind, count, w, d, h, qty, unit } = f
  const out: SetNeedFacts = { ...(kind ? { kind } : {}), ...(count !== undefined ? { count } : {}), ...(w ? { w } : {}), ...(d ? { d } : {}), ...(h ? { h } : {}), ...(qty && unit ? { qty, unit } : {}) }
  if (!f.box && !f.line && !f.spots) return out
  if (!plan) {
    const at = f.box ? mid(f.box) : f.spots?.[0] ?? f.line![0]!
    if (picture) out.on = `${picture}: ${Math.round(at[0] * 100)}% across, ${Math.round(at[1] * 100)}% down`.slice(0, 200)
    return out
  }
  if (f.box) {
    out.at = toGround(plan, mid(f.box))
    // a size the source states stands; one read off the drawing fills in
    if (!out.w && !out.d) { out.w = r1((f.box[2] - f.box[0]) * plan.px[0] * plan.mPerPx) || undefined; out.d = r1((f.box[3] - f.box[1]) * plan.px[1] * plan.mPerPx) || undefined }
  }
  if (f.line && f.line.length > 1) out.points = f.line.map((p) => toGround(plan, p))
  if (f.spots) {
    if (f.spots.length === 1) out.at ??= toGround(plan, f.spots[0]!)
    else out.places = f.spots.map((p) => toGround(plan, p))
  }
  return JSON.parse(JSON.stringify(out)) as SetNeedFacts
}
const mid = (b: readonly [number, number, number, number]): [number, number] => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]

/** How a drawing is cut: overlapping parts as fractions, so nothing on a seam is lost. One part (the whole) when it is
 *  small; more columns and rows the more pixels there are to read. */
export function cutsOf(w: number, h: number, read = 1400): [number, number, number, number][] {
  if (Math.max(w, h) < 900) return []
  const n = (side: number) => Math.min(3, Math.max(side < 700 ? 1 : 2, Math.ceil(side / read)))
  const cols = n(w), rows = n(h)
  const span = (i: number, of: number): [number, number] => {
    if (of === 1) return [0, 1]
    const size = 1 / of, lap = size * 0.12
    return [Math.max(0, i * size - lap), Math.min(1, (i + 1) * size + lap)]
  }
  const out: [number, number, number, number][] = []
  for (let c = 0; c < cols; c++) for (let r = 0; r < rows; r++) { const [u1, u2] = span(c, cols), [v1, v2] = span(r, rows); out.push([u1, v1, u2, v2]) }
  return out
}

/** A part of a drawing in four overlapping parts, for when it was too much to read at once. None when it is small already. */
export function quarters([u1, v1, u2, v2]: readonly [number, number, number, number]): [number, number, number, number][] {
  const w = u2 - u1, h = v2 - v1
  if (Math.max(w, h) < LEAST_CUT) return []
  const half = (a: number, size: number): [number, number][] => [[a, a + size * 0.56], [a + size * 0.44, a + size]]
  return half(u1, w).flatMap(([a, b]) => half(v1, h).map(([c, d]): [number, number, number, number] => [a, c, b, d]))
}
/** A cut under this part of the drawing is as close as it helps to look. */
const LEAST_CUT = 0.3
