// A check (features/set-kit-more.clan): water. A `water` item is ground covered by water as it is (a pond, a lake, a
// river, a moat). Nothing stands in it but a bridge, or a structure that says it floats (`afloat`): a structure, a
// piece of a row or a grid, or a fence in it is said, one finding for each item and water (in_water; no fix: nothing
// moves water, and the item is the person's to move). A path that runs over water no bridge's deck covers is said for
// each wet stretch (water_crossing), with a fix that adds a bridge across it, a metre longer each side.
// Runs only when the plan has water.
import type { Json } from '../../types'
import type { Ctx } from '../context'
import * as G from '../geom'
import type { WaterRec } from '../ground'
import { Q, QL } from '../words'
import type { FixPatch } from './fixes'

/** How far into water still counts as beside it (m), as for a keep-out. */
const SLACK = 0.05
/** Past this many items in one water, one finding counts them. */
const MANY = 12
/** A wet stretch of a path shorter than this is its edge brushing the bank, not a crossing (m). */
const MIN_RUN = 0.4
/** The step a path is walked at (m). */
const STEP = 0.5
/** A path this wide or wider is crossed by a vehicle bridge (m). */
const VEHICLE_W = 4

const r2 = (v: number): number => Math.round(v * 100) / 100

/** Whether a footprint (shrunk by SLACK) stands in a water. */
export function footInWater(f: G.Foot, w: WaterRec): boolean {
  const g = { ...f, hw: Math.max(0.01, f.hw - SLACK), hd: Math.max(0.01, f.hd - SLACK) }, c = G.corners(g)
  const b = G.polyBounds(c); if (b[2] < w.bounds[0] || b[0] > w.bounds[2] || b[3] < w.bounds[1] || b[1] > w.bounds[3]) return false
  if (w.poly) {
    const P = w.poly
    if (c.some(([x, z]) => G.inPoly(P, x, z)) || P.some(([x, z]) => G.inBox(g, x, z))) return true
    return c.some((p, i) => P.some((q, j) => G.segsCross(p, c[(i + 1) % 4], q, P[(j + 1) % P.length])))
  }
  const L = w.line as G.Pt[], half = w.half as number
  if (L.some(([x, z]) => G.inBox(g, x, z))) return true
  for (let i = 0; i < L.length - 1; i++) for (let k = 0; k < 4; k++) if (G.segDist(L[i], L[i + 1], c[k], c[(k + 1) % 4]) < half) return true
  return false
}

export function* waterChecks(ctx: Ctx): Generator<void, void, void> {
  const { issue, items, paths, waters, stage, structs, unitOf, byId } = ctx as Ctx & { waters: WaterRec[] }
  if (!waters?.length) return
  yield; stage('checks: water')
  const fences = [...items.values()].filter((r: Json) => r.kind === 'fence' && r.line?.length)
  let n = 0
  // ── in_water ──
  for (const w of waters) {
    const feet = new Set<string>(), lines = new Set<string>()
    for (const r of structs) {
      if ((++n & 255) === 0) yield
      if (r.kind === 'bridge' || r.kind === 'existing' || r.it?.afloat === true || r.info?.hung) continue
      if (r.group && byId.get(r.group)?.afloat === true) continue
      if (r.foots.some((f: G.Foot) => footInWater(f, w))) feet.add(unitOf(r))
    }
    for (const r of fences) if (r.line.some((f: G.Foot) => footInWater(f, w))) lines.add(r.id)
    const all = [...feet, ...lines]
    if (all.length > MANY) { issue('in_water', w.id, `${all.length} items stand in the water ${Q(w.id)}: ${QL(all.slice(0, 5))} and ${all.length - 5} more`, { ids: [w.id, ...all.slice(0, 199)], count: all.length, fix: 'Move them out of the water; only a bridge, or a structure that says it floats, may stand in it' }); continue }
    for (const u of feet) issue('in_water', u, `${Q(u)} stands in the water ${Q(w.id)}`, { ids: [u, w.id], fix: `Move ${Q(u)} out of the water. Only a bridge, or a structure that says it floats (afloat), may stand in it; nothing moves water` })
    for (const u of lines) issue('in_water', u, `The fence ${Q(u)} runs through the water ${Q(w.id)}`, { ids: [u, w.id], fix: 'Take its line round the water, or along the bank' })
  }
  // ── water_crossing ──
  // a bridge's deck (its span, not its ramps) carries a path over water
  const decks: G.Foot[] = structs.filter((r: Json) => r.kind === 'bridge').map((r: Json) => { const it = r.it ?? {}, w = it.w ?? (it.use === 'vehicle' ? 4 : 2), span = it.span ?? 10; return { cx: r.pos.x, cz: r.pos.z, hw: w / 2 + 0.01, hd: span / 2 + 0.01, yaw: r.pos.yaw } })
  const used = new Set<string>(byId.keys())
  for (const p of paths.values()) {
    // (a plan's own paths: a grid's aisles and other paths the engine lays for itself are not walked)
    if (byId.get(p.id)?.kind !== 'path') continue
    yield
    const runs: { a: G.Pt; b: G.Pt; w: WaterRec }[] = []
    let run: { a: G.Pt; b: G.Pt; w: WaterRec } | null = null
    const S = p.S as G.Sample[]
    const visit = (x: number, z: number): void => {
      const w = waters.find((v) => v.bounds[0] <= x && x <= v.bounds[2] && v.bounds[1] <= z && z <= v.bounds[3] && (v.poly ? G.inPoly(v.poly, x, z) : G.distToPolyline(v.line as G.Pt[], x, z) < (v.half as number)))
      const wet = !!w && !decks.some((f) => G.inBox(f, x, z))
      if (wet) { if (!run) run = { a: [x, z], b: [x, z], w: w as WaterRec }; else run.b = [x, z] } else if (run) { runs.push(run); run = null }
    }
    for (let i = 0; i < S.length - 1; i++) {
      const a = S[i], b = S[i + 1], L = Math.hypot(b.x - a.x, b.z - a.z), k = Math.max(1, Math.ceil(L / STEP))
      for (let j = i ? 1 : 0; j <= k; j++) visit(a.x + (b.x - a.x) * j / k, a.z + (b.z - a.z) * j / k)
    }
    if (run) runs.push(run)
    for (const r of runs) {
      const gap = Math.hypot(r.b[0] - r.a[0], r.b[1] - r.a[1]) + STEP; if (gap < MIN_RUN + STEP) continue   // (each end of a wet run is within half a step of the bank)
      const vehicle = p.width >= VEHICLE_W, span = Math.ceil((gap + 2) * 2) / 2, word = vehicle ? 'vehicle bridge' : 'footbridge'
      let k = 1, id = `${String(p.id).slice(0, 52)}_bridge${k}`; while (used.has(id)) id = `${String(p.id).slice(0, 52)}_bridge${++k}`
      used.add(id)
      const yaw = r2((G.yawToward(r.b[0] - r.a[0], r.b[1] - r.a[1]) * 180) / Math.PI)
      const bridge = { id, kind: 'bridge', use: vehicle ? 'vehicle' : 'pedestrian', span, w: vehicle ? 4 : r2(Math.max(2, p.width + 0.6)), h: 1.2, at: [r2((r.a[0] + r.b[0]) / 2), r2((r.a[1] + r.b[1]) / 2)], yaw, on_path_ok: true, name: vehicle ? 'Vehicle bridge' : 'Footbridge' }
      const fix_patch: { add: Json[]; why: FixPatch['why'] } = { add: [bridge], why: { [id]: `A ${word} ${span} m long across the ${gap.toFixed(1)} m of water where ${p.id} crosses ${r.w.id}.`.slice(0, 280) } }
      issue('water_crossing', p.id, `The path ${Q(p.id)} crosses ${gap.toFixed(1)} m of water (${Q(r.w.id)}) and no bridge covers it`, { ids: [p.id, r.w.id], gap: r2(gap), fix_patch, fix_words: 'add a bridge', fix: `A ${word} across the gap, 1 m longer each side (${span} m)` })
    }
  }
}
