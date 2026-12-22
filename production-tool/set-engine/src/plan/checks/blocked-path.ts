// A check, ported from prototype/engine/plan.js (compileSteps, step 5). The body is the prototype's; it reads the
// compile's state from ctx.
import type { Json } from '../../types'
import type { Ctx } from '../context'
import { fencesOnPath } from './fence-on-path'
import * as G from '../geom'
import { groundFeet, within } from '../shelter'
import { Q } from '../words'

export function* blockedPaths(ctx: Ctx): Generator<void, void, void> {
  const { issue, items, paths, grid, stage, structs, unitOf, ok, prototype } = ctx
  yield; stage('checks: paths')
  // paths blocked by structures (arches stand over paths: only their legs count; a grid's own aisles are its own)
  // (an aisle inside a marquee is inside it, not blocked by it: a drawn path by its line, a grid's own aisle, which
  //  runs on past its last stalls, by the grid's stalls)
  const inside = (r: Json, p: Json) => !prototype && r.kind === 'tent' && (p.it.aisle ? structs.every((s: Json) => s.group !== p.it.group || within(r, s.foots)) : p.S.every((s: Json) => G.inBox(r.foots[0], s.x, s.z)))
  for (const p of paths.values()) {
    yield
    const hits = new Map()
    for (const s of p.S) for (const e of grid.near(s.x, s.z, p.width / 2)) {
      const tag = e.tag, r = items.get(tag); if (!r?.foots || (p.it.group && r.group === p.it.group)) continue
      const intrude = p.width / 2 - Math.min(...groundFeet(r, e.f).map((f) => G.distToBox(f, s.x, s.z))); if (intrude > 0.25 && !(hits.get(tag)?.intrude >= intrude)) hits.set(tag, { ...s, intrude })
    }
    yield* fencesOnPath(ctx, p)
    const byGroup = new Map()
    for (const [tag, s] of hits) { const r = items.get(tag); if (!r || r.it.on_path_ok || ok(tag, p.id) || inside(r, p)) continue; const k = unitOf(r); if (!byGroup.has(k)) byGroup.set(k, []); byGroup.get(k).push({ tag, s }) }
    for (const [k, L] of byGroup) {
      const worst = L.reduce((a: Json, b: Json) => (b.s.intrude > a.s.intrude ? b : a)), dep = Math.min(worst.s.intrude, p.width)
      issue('blocked_path', k, `${L.length > 1 ? `${L.length} of ${Q(k)}` : Q(k)} ${L.length > 1 ? 'take' : 'takes'} ${dep.toFixed(2)} m of path ${Q(p.id)}'s ${p.width} m, near (${worst.s.x.toFixed(0)}, ${worst.s.z.toFixed(0)})`, { ids: [k, p.id], path: p.id, depth: +dep.toFixed(2), parts: L.map((x: Json) => x.tag), fix: `Move ${Q(k)} ${(dep + 0.3).toFixed(1)} m off the path, or move the path` })
    }
  }
}
