// The drawing under the plan (features/set-underlay.clan; issues #550, #551): one of the set's linked reference
// pictures laid on the ground in the room's Plan view, so a site plan can be traced at its real scale. It is saved in
// the set as `site.underlay` and only the Plan view draws it: no plan that leaves the room carries it (model.planSite),
// so it is never in Orbit, a shot, a still or a job. The Producer is told of it through the picture it already gets
// (refs.ts refsToSend, relay-api setPlan.refs[].sitePlan).
//
// The picture's own frame: pixels, x right and y down, the origin at its top left. On the ground it is `m_per_px`
// metres a pixel, its middle at `at`, turned by `yaw` as an item is (a bigger yaw is anticlockwise on the plan).
// Pure but for the writes at the end, each one document write and one undo step (model.changeSet).

import type { ProductionDocument, SetSite, SetSitePlan, SetUnderlay } from '../contracts/types'
import type { DocumentStore } from '../doc/types'
import { changeSet, fmt, type SetEntity, type Vec2 } from './model'

export type { SetUnderlay }

/** How see-through a new drawing is: the plan's items read over it, and it still reads under them. */
export const UNDERLAY_OPACITY = 0.6
/** The smallest and largest scale a person can set (set-plan.schema.json underlay m_per_px is above 0, at most 1000). */
const MPP_MIN = 1e-5, MPP_MAX = 1000

const rad = (deg: number) => (deg * Math.PI) / 180
/** A step in the drawing's own frame (metres right, metres down) as a step on the ground, as planView.ts turns an item. */
const turn = (x: number, z: number, yaw: number): Vec2 => { const c = Math.cos(yaw), s = Math.sin(yaw); return [x * c + z * s, -x * s + z * c] }
const r2 = (n: number) => Math.round(n * 100) / 100
const sig = (n: number) => Number(n.toPrecision(7))
const clampMpp = (n: number) => sig(Math.min(MPP_MAX, Math.max(MPP_MIN, n)))
const yawOf = (u: Pick<SetUnderlay, 'yaw'>) => rad(u.yaw ?? 0)

/** A picture just put under the plan: its middle on the site's, unturned, as big as fits the site (not to scale yet). */
export function fitUnderlay(ref: string, px: Vec2, site: Pick<SetSite, 'w' | 'd'>): SetUnderlay {
  const w = Math.max(1, Math.round(px[0])), h = Math.max(1, Math.round(px[1]))
  return { ref, px: [w, h], m_per_px: clampMpp(Math.min(site.w / w, site.d / h)), at: [0, 0], yaw: 0, opacity: UNDERLAY_OPACITY }
}

/** Where a pixel of the drawing lies on the ground. */
export function pxToGround(u: SetUnderlay, p: Vec2): Vec2 {
  const [x, z] = turn((p[0] - u.px[0] / 2) * u.m_per_px, (p[1] - u.px[1] / 2) * u.m_per_px, yawOf(u))
  return [u.at[0] + x, u.at[1] + z]
}

/** The pixel of the drawing over a ground point (it may lie outside the picture). */
export function groundToPx(u: SetUnderlay, g: Vec2): Vec2 {
  const [x, z] = turn(g[0] - u.at[0], g[1] - u.at[1], -yawOf(u))
  return [x / u.m_per_px + u.px[0] / 2, z / u.m_per_px + u.px[1] / 2]
}

/** The drawing's corners on the ground: top left, top right, bottom right, bottom left. */
export function underlayCorners(u: SetUnderlay): Vec2[] {
  return ([[0, 0], [u.px[0], 0], [u.px[0], u.px[1]], [0, u.px[1]]] as Vec2[]).map((p) => pxToGround(u, p))
}

/** Whether a ground point is on the drawing. */
export function onUnderlay(u: SetUnderlay, g: Vec2): boolean {
  const [x, y] = groundToPx(u, g)
  return x >= 0 && y >= 0 && x <= u.px[0] && y <= u.px[1]
}

/** The ground the drawing covers, in metres: its width and height. */
export const underlaySize = (u: SetUnderlay): Vec2 => [u.px[0] * u.m_per_px, u.px[1] * u.m_per_px]

/** The drawing's size and scale in words: "540 × 380 m". */
export const underlayWords = (u: SetUnderlay): string => { const [w, h] = underlaySize(u); return `${fmt(w)} × ${fmt(h)} m` }

/** Set the scale from a known length: two ground points clicked on the drawing and the real metres between them. The
 *  first point stays where it is on the ground; the drawing grows or shrinks around it. Null when the two clicks are
 *  the same spot or the length is not a number above 0. */
export function calibrate(u: SetUnderlay, a: Vec2, b: Vec2, metres: number): SetUnderlay | null {
  if (!(Number.isFinite(metres) && metres > 0)) return null
  const pa = groundToPx(u, a), pb = groundToPx(u, b)
  const d = Math.hypot(pb[0] - pa[0], pb[1] - pa[1])
  if (!(d >= 1)) return null
  const raw = metres / d
  if (raw < MPP_MIN || raw > MPP_MAX) return null
  const mpp = sig(raw)
  // the first point keeps its place: the middle moves so that pixel pa still lies on a
  const [x, z] = turn((pa[0] - u.px[0] / 2) * mpp, (pa[1] - u.px[1] / 2) * mpp, yawOf(u))
  return { ...u, m_per_px: mpp, at: [r2(a[0] - x), r2(a[1] - z)], cal: { a: [r2(pa[0]), r2(pa[1])], b: [r2(pb[0]), r2(pb[1])], m: sig(metres) } }
}

/** Set the scale from the drawing's whole width on the ground (the keyboard's way): its middle stays. A scale typed
 *  this way is the person's word for it, so the two clicked points are forgotten. Null when it is not above 0. */
export function withWidth(u: SetUnderlay, widthM: number): SetUnderlay | null {
  if (!(Number.isFinite(widthM) && widthM > 0)) return null
  const raw = widthM / u.px[0]
  if (raw < MPP_MIN || raw > MPP_MAX) return null
  const { cal: _clicks, ...rest } = u
  return { ...rest, m_per_px: sig(raw) }
}

/** Whether a person set the drawing's scale from a known length (two clicks). */
export const isCalibrated = (u: SetUnderlay): boolean => !!u.cal

/** What the Producer is told of the drawing (relay-api setPlan.refs[].sitePlan). */
export function sitePlanOf(u: SetUnderlay): SetSitePlan {
  return { mPerPx: u.m_per_px, px: [u.px[0], u.px[1]], at: [u.at[0], u.at[1]], yaw: u.yaw ?? 0, calibrated: isCalibrated(u) }
}

/** The set's drawing with its picture, or null: none set, or its reference is gone from the document. */
export function underlayOf(doc: ProductionDocument, set: Pick<SetEntity, 'site'>): { u: SetUnderlay; asset: string; name: string } | null {
  const u = set.site.underlay
  const r = u ? doc.refs?.[u.ref] : undefined
  if (!u || !r?.asset) return null
  return { u, asset: r.asset, name: r.label?.trim() || `${r.key}_${r.variant}` }
}

// ── writing: each is one undo step ──────────────────────────────────────────────────────────────────────

/** Put a picture under the plan (in place of any other). */
export function putUnderlay(store: DocumentStore, setId: string, u: SetUnderlay): Promise<boolean> {
  return changeSet(store, setId, (s) => { s.site = { ...s.site, underlay: structuredClone(u) } }, 'put a drawing under the plan')
}

/** Change the drawing (its scale, place, turn, opacity, shown, locked) as the person's step. */
export function changeUnderlay(store: DocumentStore, setId: string, next: SetUnderlay, words: string): Promise<boolean> {
  return changeSet(store, setId, (s) => {
    if (!s.site.underlay) return
    const u: SetUnderlay = { ...structuredClone(next), at: [r2(next.at[0]), r2(next.at[1])], yaw: r2((((next.yaw ?? 0) % 360) + 360) % 360) }
    if (u.opacity !== undefined) u.opacity = Math.min(1, Math.max(0, r2(u.opacity)))
    if (!u.hidden) delete u.hidden
    if (!u.locked) delete u.locked
    s.site = { ...s.site, underlay: u }
  }, words)
}

/** Take the drawing out from under the plan (the picture stays linked). */
export function removeUnderlay(store: DocumentStore, setId: string): Promise<boolean> {
  return changeSet(store, setId, (s) => {
    const { underlay: _gone, ...rest } = s.site
    s.site = rest
  }, 'remove the drawing under the plan')
}
