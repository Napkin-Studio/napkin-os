// The fix patches (ui-spec §10.2, owner O6): a check the engine can fix by itself says how, as a proposal without
// base_version ({ set, why }). The web applies it through applyProposalAsync, so a fix can never move a pin. Only
// items the plan itself names can be changed (a stall of a grid can't; its grid can), and only fields the item
// already places itself by: an item placed by rel, along or on gets no move patch.
import type { Json } from '../../types'
import type { Ctx } from '../context'
import * as G from '../geom'
import { underRoof } from '../shelter'
import { pinOf } from '../validate'

export type FixPatch = { set: Record<string, Record<string, Json>>; why: Record<string, string> }
const r2 = (v: number): number => Math.round(v * 100) / 100
const patch = (id: string, ch: Record<string, Json>, why: string): FixPatch => ({ set: { [id]: ch }, why: { [id]: why.slice(0, 280) } })

/** The plan's own item by id, if a fix may change it (it is in the plan and not pinned). */
function own(ctx: Ctx, id: string): Json {
  const it = ctx.byId.get(id)
  return it && typeof it.id === 'string' && !pinOf(it) && it.kind !== 'existing' ? it : null
}
/** Move an item that stands at its own `at`, or a row laid between its own two ends, by (dx, dz). */
export function moveBy(ctx: Ctx, id: string, dx: number, dz: number, why: string): FixPatch | undefined {
  const it = own(ctx, id), shift = (p: number[]): number[] => [r2(p[0] + dx), r2(p[1] + dz)]
  if (it?.kind === 'row' && Array.isArray(it.from) && Array.isArray(it.to) && Number.isFinite(dx) && Number.isFinite(dz)) return patch(id, { from: shift(it.from), to: shift(it.to) }, why)
  if (!it || !Array.isArray(it.at) || !Number.isFinite(dx) || !Number.isFinite(dz)) return undefined
  return patch(id, { at: shift(it.at) }, why)
}
/** overlap: the mover goes along the axis that parts the two units soonest (each unit's footprints taken whole, so
 *  a wheel's legs or an arch's feet are all cleared), away from the other, and 0.1 m more. Part way through a
 *  tent's wall it comes inside instead when that is the shorter move and it fits. `d` is how far, in metres. */
export function overlapFix(ctx: Ctx, mover: string, other: string): { patch?: FixPatch; d: number; into?: boolean } | undefined {
  const feet = (u: string): G.Foot[] => ctx.structs.filter((r: Json) => (r.group || r.id) === u).flatMap((r: Json) => r.foots)
  const fm = feet(mover), fo = feet(other); if (!fm.length || !fo.length) return undefined
  const span = (fs: G.Foot[], ax: number, az: number): [number, number] => {
    let lo = Infinity, hi = -Infinity
    for (const g of fs) { const c = g.cx * ax + g.cz * az, e = Math.abs(g.hw * (Math.cos(g.yaw) * ax - Math.sin(g.yaw) * az)) + Math.abs(g.hd * (Math.sin(g.yaw) * ax + Math.cos(g.yaw) * az)); lo = Math.min(lo, c - e); hi = Math.max(hi, c + e) }
    return [lo, hi]
  }
  let best: [number, number, number] | null = null
  for (const f of [...fm, ...fo]) for (const [ax, az] of [[Math.sin(f.yaw), Math.cos(f.yaw)], [Math.cos(f.yaw), -Math.sin(f.yaw)]]) {
    const [m0, m1] = span(fm, ax, az), [o0, o1] = span(fo, ax, az)
    // either way along the axis: past the other's far side, or back past its near side
    for (const [d, s] of [[o1 - m0, 1], [m1 - o0, -1]] as const) if (d >= 0 && (!best || d < best[2])) best = [ax * s, az * s, d]
  }
  if (!best) return undefined
  const d = best[2] + 0.1, t = ctx.prototype ? null : ctx.items.get(other)
  if (t?.kind === 'tent' && ctx.structs.every((r: Json) => (r.group || r.id) !== mover || underRoof(t, r))) {
    const f = t.foots[0], ax = [Math.cos(f.yaw), -Math.sin(f.yaw)], az = [Math.sin(f.yaw), Math.cos(f.yaw)]
    // how far along one of the tent's own axes brings the mover 0.1 m inside both its walls (null: too big for it)
    const inward = ([x, z]: number[], half: number): number | null => { const c = f.cx * x + f.cz * z, [m0, m1] = span(fm, x, z), lo = c - half + 0.1 - m0, hi = c + half - 0.1 - m1; return lo > hi ? null : Math.min(Math.max(0, lo), hi) }
    const ix = inward(ax, f.hw), iz = inward(az, f.hd)
    if (ix != null && iz != null && Math.hypot(ix, iz) > 0 && Math.hypot(ix, iz) < d) {
      const d2 = Math.hypot(ix, iz)
      return { patch: moveBy(ctx, mover, ax[0] * ix + az[0] * iz, ax[1] * ix + az[1] * iz, `Moved ${d2.toFixed(1)} m so it stands inside ${other}.`), d: d2, into: true }
    }
  }
  return { patch: moveBy(ctx, mover, best[0] * d, best[1] * d, `Moved ${d.toFixed(1)} m so it no longer overlaps ${other}.`), d }
}
/** out_of_site: bring the footprint inside the site, 0.5 m from its edge. */
export function insideFix(ctx: Ctx, r: Json): FixPatch | undefined {
  if (r.group) return undefined
  const b = r.foots.map(G.footBounds).reduce((a: number[], c: number[]) => [Math.min(a[0], c[0]), Math.min(a[1], c[1]), Math.max(a[2], c[2]), Math.max(a[3], c[3])])
  const hw = ctx.site.w / 2 - 0.5, hd = ctx.site.d / 2 - 0.5
  if (b[2] - b[0] > 2 * hw || b[3] - b[1] > 2 * hd) return undefined
  const dx = Math.max(0, -hw - b[0]) + Math.min(0, hw - b[2]), dz = Math.max(0, -hd - b[1]) + Math.min(0, hd - b[3])
  return moveBy(ctx, r.id, dx, dz, 'Brought inside the site, 0.5 m from its edge.')
}
/** fire_lane between two units: the unpinned one moves need − gap (and 5 cm) across the lane, away from the other. */
export function laneMoveFix(ctx: Ctx, mover: string, pm: Json, po: Json, ang: number, need: number, gap: number): FixPatch | undefined {
  const dx = Math.cos(ang), dz = Math.sin(ang), s = (pm.pos.x - po.pos.x) * dx + (pm.pos.z - po.pos.z) * dz >= 0 ? 1 : -1, d = need - gap + 0.05
  return moveBy(ctx, mover, dx * s * d, dz * s * d, `Moved ${d.toFixed(1)} m to open the lane to ${need} m.`)
}
/** fire_lane inside one generator: a grid's pitch (pieces side by side), aisle or back (rows facing or back to back)
 *  grows by need − gap. (A row along a path spreads its pieces over the frontage it has, so no one field widens
 *  its gaps reliably: it gets no patch.) */
export function laneGrowFix(ctx: Ctx, unit: string, a: Json, b: Json, need: number, gap: number): FixPatch | undefined {
  const it = own(ctx, unit); if (!it) return undefined
  const k = (r: Json): number => +String(r.id).slice(unit.length + 1), more = need - gap + 0.05, why = `Widened so the lane is ${need} m.`
  if (!String(a.id).startsWith(unit + '/') || !String(b.id).startsWith(unit + '/')) return undefined
  if (it.kind === 'stall_grid') {
    const cols = it.cols || 6, ra = Math.floor(k(a) / cols), rb = Math.floor(k(b) / cols), [sw] = it.stall || [4, 3]
    if (ra === rb) return patch(unit, { pitch: r2((it.pitch || sw + 1.5) + more) }, why)
    if (Math.abs(ra - rb) !== 1) return undefined
    return Math.min(ra, rb) % 2 === 0 ? patch(unit, { aisle: r2((it.aisle || 6) + more) }, why) : patch(unit, { back: r2((it.back ?? 1) + more) }, why)
  }
  return undefined
}
/** blocked_path by a fence: the gaps that clear each crossing, added to the fence's own. */
export function gapFix(ctx: Ctx, fenceId: string, gaps: { at: number[]; width: number }[], pathId: string): FixPatch | undefined {
  const it = own(ctx, fenceId); if (!it) return undefined
  return patch(fenceId, { gaps: [...(Array.isArray(it.gaps) ? it.gaps : []), ...gaps] }, `A gap where ${pathId} meets the fence.`)
}
/** low_clearance: bunting raised so its lowest point clears the path. */
export function raiseFix(ctx: Ctx, id: string, top: number, low: number, clear: number): FixPatch | undefined {
  const it = own(ctx, id); if (!it) return undefined
  return patch(id, { h: r2(top + (clear - low) + 0.05) }, `Raised so it clears the path by ${clear} m.`)
}
