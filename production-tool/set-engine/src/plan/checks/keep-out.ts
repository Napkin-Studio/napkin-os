// A check (features/set-production-kit.clan, issue #563): nothing stands in a keep-out. A `keep_out` item is ground
// that must stay as it is (a protected lawn, a planted bed, a root zone); a structure, a piece of a row or a grid, a
// path, a fence, or an area of people or tables that reaches into it is said, one finding for each item and keep-out.
// An existing building is not placed by the plan, so it is never in the wrong.
import type { Json } from '../../types'
import type { Ctx } from '../context'
import * as G from '../geom'
import { moveBy } from './fixes'
import { Q, QL } from '../words'

/** How far into a keep-out still counts as beside it (m): the depth under which two footprints don't overlap. */
const SLACK = 0.05
/** Past this many items in one keep-out, one finding counts them. */
const MANY = 12

/** Whether two simple polygons share ground: a corner of one inside the other, or two edges that cross. */
export function polysTouch(a: readonly G.Pt[], b: readonly G.Pt[]): boolean {
  if (a.some(([x, z]) => G.inPoly(b as G.Pt[], x, z)) || b.some(([x, z]) => G.inPoly(a as G.Pt[], x, z))) return true
  return a.some((p, i) => b.some((q, j) => G.segsCross(p, a[(i + 1) % a.length], q, b[(j + 1) % b.length])))
}
const shrunk = (f: G.Foot): G.Pt[] => G.corners({ ...f, hw: Math.max(0.01, f.hw - SLACK), hd: Math.max(0.01, f.hd - SLACK) })

export function* keepOuts(ctx: Ctx): Generator<void, void, void> {
  const { issue, items, paths, site, stage, structs, unitOf, pinnedUnit } = ctx
  const outs = [...items.values()].filter((r: Json) => r.kind === 'keep_out' && r.poly?.length >= 3)
  if (!outs.length) return
  yield; stage('checks: keep-outs')
  const fences = [...items.values()].filter((r: Json) => r.kind === 'fence' && r.line?.length)
  const zones = [...items.values()].filter((r: Json) => (r.kind === 'table_rule' || (r.kind === 'crowd_zone' && r.it?.n !== 0)) && r.it?.zone)
  let n = 0
  for (const k of outs) {
    const b = G.polyBounds(k.poly), near = (f: G.Foot): boolean => { const r = Math.hypot(f.hw, f.hd); return f.cx + r >= b[0] && f.cx - r <= b[2] && f.cz + r >= b[1] && f.cz - r <= b[3] }
    const inIt = (f: G.Foot): boolean => near(f) && polysTouch(shrunk(f), k.poly)
    const feet = new Map<string, G.Foot[]>(), lines = new Set<string>(), areas = new Set<string>(), ways = new Set<string>()
    // a path is in it when its middle line is, or comes within half its width of it at a sample (1 m apart)
    for (const p of paths.values()) {
      const half = p.width / 2
      if (p.S.some((q: G.Sample) => q.x + half >= b[0] && q.x - half <= b[2] && q.z + half >= b[1] && q.z - half <= b[3] && (G.inPoly(k.poly, q.x, q.z) || G.distToPolyline([...k.poly, k.poly[0]], q.x, q.z) < half - SLACK))) ways.add(p.id)
    }
    for (const r of structs) {
      if ((++n & 255) === 0) yield
      if (r.kind === 'existing' || r.info?.hung || !r.foots.some(inIt)) continue
      const u = unitOf(r); feet.set(u, [...(feet.get(u) ?? []), ...r.foots])
    }
    for (const r of fences) if (r.line.some(inIt)) lines.add(r.id)
    for (const r of zones) if (polysTouch(G.zonePoly(r.it.zone), k.poly)) areas.add(r.id)
    const all = [...feet.keys(), ...ways, ...lines, ...areas]
    if (all.length > MANY) { issue('keep_out', k.id, `${all.length} items stand in the keep-out ${Q(k.id)}: ${QL(all.slice(0, 5))} and ${all.length - 5} more`, { ids: [k.id, ...all.slice(0, 199)], count: all.length, fix: 'Move them out, or redraw the keep-out' }); continue }
    for (const [u, fs] of feet) {
      // the shortest way out of the keep-out's bounds, if that keeps the item on the site and it stands at its own place
      const ub = fs.map(G.footBounds).reduce((a, c) => [Math.min(a[0], c[0]), Math.min(a[1], c[1]), Math.max(a[2], c[2]), Math.max(a[3], c[3])])
      const outs4: [number, number][] = [[b[2] - ub[0] + 0.1, 0], [-(ub[2] - b[0] + 0.1), 0], [0, b[3] - ub[1] + 0.1], [0, -(ub[3] - b[1] + 0.1)]]
      const onSite = ([dx, dz]: [number, number]): boolean => ub[0] + dx >= -site.w / 2 && ub[2] + dx <= site.w / 2 && ub[1] + dz >= -site.d / 2 && ub[3] + dz <= site.d / 2
      const way = outs4.filter(onSite).sort((p, q) => Math.hypot(...p) - Math.hypot(...q))[0], d = way ? Math.hypot(...way) : 0
      const fp = way && !pinnedUnit(u) ? moveBy(ctx, u, way[0], way[1], `Moved ${d.toFixed(1)} m out of the keep-out ${k.id}.`) : undefined
      issue('keep_out', u, `${Q(u)} stands in the keep-out ${Q(k.id)}`, { ids: [u, k.id], ...(fp ? { fix_patch: fp } : {}), fix: pinnedUnit(u) ? `${Q(u)} is pinned: unpin it to move it out, or redraw the keep-out` : fp ? `Move ${Q(u)} ${d.toFixed(1)} m out of it` : `Move ${Q(u)} out of it, or redraw the keep-out` })
    }
    for (const u of ways) issue('keep_out', u, `The path ${Q(u)} runs through the keep-out ${Q(k.id)}`, { ids: [u, k.id], fix: 'Take the path round the keep-out, or redraw the keep-out' })
    for (const u of lines) issue('keep_out', u, `The fence ${Q(u)} runs through the keep-out ${Q(k.id)}`, { ids: [u, k.id], fix: 'Take its line round the keep-out' })
    for (const u of areas) issue('keep_out', u, `${Q(u)}'s area reaches into the keep-out ${Q(k.id)}`, { ids: [u, k.id], fix: 'Draw the area clear of the keep-out' })
  }
}
