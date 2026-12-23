// Live measurements and snapping while a person drags an item (ui-spec §2.3, §2.4): the grid snap (0.5 m, held off
// with Ctrl/Cmd), the axis lock, and the distances from the dragged footprint to its two nearest neighbours, red under
// the site's lane rule. Pure, so the numbers are tested without a view.

import type { BuiltItem, Foot } from './engine'
import type { SetSite, Vec2 } from './model'

export const GRID = 0.5

/** The lane a gap must leave (CONTRACT-c6 aisle rule): 4 m outdoors, 1.2 m on a stand. */
export const laneOf = (site: Pick<SetSite, 'use'>): number => (site.use === 'stand' ? 1.2 : 4)

export const snap = (v: number, step = GRID): number => Math.round(v / step) * step

/** A drag's offset: snapped to the grid unless held off, and locked to the larger axis with Shift. */
export function dragOffset(dx: number, dz: number, opts: { snap: boolean; lock: boolean; step?: number }): Vec2 {
  let x = dx, z = dz
  if (opts.lock) { if (Math.abs(x) >= Math.abs(z)) z = 0; else x = 0 }
  if (opts.snap) { x = snap(x, opts.step ?? GRID); z = snap(z, opts.step ?? GRID) }
  return [x + 0, z + 0]
}

/** A turn snapped to 15° (5° with Shift), in degrees 0..360. */
export function snapAngle(deg: number, fine: boolean): number {
  const s = fine ? 5 : 15
  return ((Math.round(deg / s) * s) % 360 + 360) % 360
}

type Box = [number, number, number, number]
function boxOf(f: Foot): Box {
  const c = Math.cos(f.yaw), s = Math.sin(f.yaw)
  const ex = Math.abs(f.hw * c) + Math.abs(f.hd * s), ez = Math.abs(f.hw * s) + Math.abs(f.hd * c)
  return [f.cx - ex, f.cz - ez, f.cx + ex, f.cz + ez]
}
const union = (bs: Box[]): Box => bs.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])])

export interface Gap {
  to: string
  /** The gap in metres (0 when they touch or overlap). */
  m: number
  /** The dimension line's ends, on the ground. */
  a: Vec2
  b: Vec2
  /** Under the lane rule. */
  short: boolean
}

/** The gaps from a footprint group to its nearest neighbours (bounds, edge to edge), nearest first. */
export function nearestGaps(mine: readonly Foot[], others: readonly BuiltItem[], lane: number, howMany = 2): Gap[] {
  if (!mine.length) return []
  const m = union(mine.map(boxOf))
  const out: Gap[] = []
  for (const o of others) {
    if (!o.foots.length) continue
    const b = union(o.foots.map(boxOf))
    const gx = Math.max(b[0] - m[2], m[0] - b[2], 0)
    const gz = Math.max(b[1] - m[3], m[1] - b[3], 0)
    const d = Math.hypot(gx, gz)
    // The line runs across the gap at the middle of the overlap on the other axis (or corner to corner).
    const midZ = (Math.max(m[1], b[1]) + Math.min(m[3], b[3])) / 2
    const midX = (Math.max(m[0], b[0]) + Math.min(m[2], b[2])) / 2
    let a: Vec2, e: Vec2
    if (gx > 0 && gz === 0) { const left = b[0] >= m[2]; a = [left ? m[2] : m[0], midZ]; e = [left ? b[0] : b[2], midZ] }
    else if (gz > 0 && gx === 0) { const down = b[1] >= m[3]; a = [midX, down ? m[3] : m[1]]; e = [midX, down ? b[1] : b[3]] }
    else { a = [b[0] >= m[2] ? m[2] : m[0], b[1] >= m[3] ? m[3] : m[1]]; e = [b[0] >= m[2] ? b[0] : b[2], b[1] >= m[3] ? b[1] : b[3]] }
    out.push({ to: o.id, m: d, a, b: e, short: d < lane })
  }
  return out.sort((p, q) => p.m - q.m).slice(0, howMany)
}

/** "6.2 m", or "3.4 m · lane needs 4 m" under the rule (ui-spec §2.4). */
export function gapWords(g: Pick<Gap, 'm' | 'short'>, lane: number): string {
  const v = `${(Math.round(g.m * 10) / 10).toLocaleString('en')} m`
  return g.short && g.m > 0 ? `${v} · lane needs ${lane} m` : v
}

/** A move in words for the drag tag: "Move 20 m north", "Move 3 m east, 1.5 m south". */
export function moveWords(dx: number, dz: number): string {
  const part = (v: number, pos: string, neg: string) => (Math.abs(v) < 1e-9 ? null : `${(Math.round(Math.abs(v) * 10) / 10).toLocaleString('en')} m ${v > 0 ? pos : neg}`)
  const parts = [part(dz, 'south', 'north'), part(dx, 'east', 'west')].filter(Boolean)
  return parts.length ? `Move ${parts.join(', ')}` : 'Move'
}
