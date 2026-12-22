// A check, ported from prototype/engine/plan.js (compileSteps, step 5). The body is the prototype's; it reads the
// compile's state from ctx.
import type { Json } from '../../types'
import type { Ctx } from '../context'
import * as G from '../geom'
import { Q } from '../words'
import { laneGrowFix, laneMoveFix } from './fixes'
import { FIRE_LANE, STAND_AISLE, LANE_RUN } from '../constants'

export function* fireLanes(ctx: Ctx): Generator<void, void, void> {
  const { issue, items, site, grid, stage, structs, unitOf, ok, pinnedUnit, mover, outsized } = ctx
  // fire lanes: a gap people would use, narrower than a lane, between two separate things (or between the two sides
  // of one row that face each other). Measured from every side of every footprint: rays go straight out from points
  // half a metre apart along each side, and the first thing each meets within a lane's width is what lines that lane
  // with it. So a neighbour turned 6° (or any angle), a curve of stalls and a mixed layout are measured the same way
  // as a grid. A lane is as long as the run of rays that find the same pair (gaps in the run narrower than a lane
  // don't break it); the narrowest point of the run is what's said.
  // The width needed depends on the site: an emergency lane (4 m) on an outdoor site; an aisle (1.2 m) on a stand
  // (site.use 'stand', which a site 30 m or less across is taken to be unless it says otherwise).
  yield; stage('checks: fire lanes')
  const onStand = site.use === 'stand', LANE = onStand ? STAND_AISLE : FIRE_LANE
  const laneNeed = onStand ? `an aisle on a stand needs ${STAND_AISLE} m (site.use is ${Q(site.use)})` : `an emergency lane needs ${FIRE_LANE} m`
  const LX: Json[] = [], LZ: Json[] = [], LA = [], LG = [], LP = []
  // 2D ray against a footprint: the distance along (dx, dz) to where it enters f, or Infinity
  // (a ray that starts inside a footprint returns -1: if that is what the unit stands on or in, a deck, a raised
  // floor, a tent, or its own on / inside host, it is not a side of a lane and is passed over, so rows on a deck or
  // in a tent are measured against each other as on the ground; anything else touching or overlapping it closes
  // the lane there, as before)
  const ray2 = (ox: Json, oz: Json, dx: Json, dz: Json, f: Json) => {
    const [lx, lz] = G.toLocal(f, ox, oz), [vx, vz] = G.rot(dx, dz, -f.yaw); let t0 = 0, t1 = Infinity
    if (Math.abs(lx) < f.hw && Math.abs(lz) < f.hd) return -1
    for (const [p, v, h] of [[lx, vx, f.hw], [lz, vz, f.hd]]) {
      if (Math.abs(v) < 1e-9) { if (p < -h || p > h) return Infinity; continue }
      let u0 = (-h - p) / v, u1 = (h - p) / v; if (u0 > u1) [u0, u1] = [u1, u0]; t0 = Math.max(t0, u0); t1 = Math.min(t1, u1); if (t0 > t1) return Infinity
    }
    return t0
  }
  const EDGES = [[1, 0], [-1, 0], [0, 1], [0, -1]]
  const FLOORS = new Set(['deck', 'tent'])
  const hostsOf = (r: Json) => { const it = r.it || {}, u = items.get(unitOf(r))?.it || {}; return [it.on, it.inside, u.on, u.inside] }
  const floorOf = (a: Json, b: Json) => FLOORS.has(b.kind) || hostsOf(a).includes(b.id)
  // Units with a front (where people stand): the gap behind two of them back to back is a service gap, not a lane
  const FRONTED = new Set(['stall', 'shop', 'stage', 'toilet_block'])
  const backOf = (r: Json, dx: Json, dz: Json) => FRONTED.has(r.kind) && Math.sin(r.pos.yaw) * dx + Math.cos(r.pos.yaw) * dz < -0.7
  // (an open canopy's edge is no side of a lane: people walk in under it, as under an arch)
  const walkUnder = (r: Json) => r.info?.over || r.posts
  // (the step yields by work done, rays × candidates, not by units: one big unit with many neighbours is many rays)
  let laneWork = 0
  for (const a of structs) { if (a.info?.small || walkUnder(a)) continue
    for (const fa of a.foots) {
      const cand = []
      for (const e of grid.near(fa.cx, fa.cz, Math.hypot(fa.hw, fa.hd) + LANE)) { const b = items.get(e.tag); if (b?.foots && b !== a && !b.info?.small && !walkUnder(b)) cand.push({ f: e.f, b }) }
      if (!cand.length) continue
      for (const [nx, nz] of EDGES) {
        const [wx, wz] = G.rot(nx, nz, fa.yaw), half = nx ? fa.hd : fa.hw, n = Math.max(2, Math.ceil(2 * half / 0.5))
        // canonical lane direction (a line has two normals: fold to one) and its tangent
        let ang = Math.atan2(wz, wx); if (ang < 0) ang += Math.PI; if (ang >= Math.PI) ang -= Math.PI
        for (let k = 0; k <= n; k++) {
          const along = -half + 2 * half * k / n, [ox, oz] = G.rot(nx ? nx * fa.hw : along, nz ? nz * fa.hd : along, fa.yaw)
          const px = fa.cx + ox + wx * 0.01, pz = fa.cz + oz + wz * 0.01
          if ((laneWork += cand.length + 4) > 6000) { laneWork = 0; yield }
          let best = Infinity, who = null
          for (const c of cand) { let t = ray2(px, pz, wx, wz, c.f); if (t < 0) { if (floorOf(a, c.b)) continue; t = 0 } if (t < best) { best = t; who = c.b } }
          if (!(best > 0.3 && best < LANE)) continue
          const b = who, ua = unitOf(a), ub = unitOf(b); if (ok(a.id, b.id) || ok(ua, ub)) continue
          // Every gap between two units is measured the same way, the pieces of one row included: the same layout
          // gets the same answer however the plan wrote it (six shops one by one, or a shop_row of six). The one
          // exception, also whatever the form: two fronted units back to back (the ray leaves a's back, reaches b's)
          if (backOf(a, wx, wz) && backOf(b, -wx, -wz)) continue
          // a lane is a line (its direction, and its centre's offset across it), whoever stands either side: six
          // stalls in a row facing six across a street make one 30 m lane, and the same units written one by one or
          // as rows make the same lanes
          const mx = px + wx * best / 2, mz = pz + wz * best / 2
          LX.push(mx); LZ.push(mz); LA.push(ang); LG.push(best); LP.push(a, b)
        }
      }
    }
  }
  // Samples join into one lane when they are neighbours on it: their directions within 40°, within 0.5 m of the
  // line square to their mean direction, and less than a lane's width apart along it. Chained, that follows a straight line (as a grid's
  // aisle) and a curve alike (a street bent round a circle: each stall faces its own way, but its neighbour's lane
  // runs on from its own), so the same street is measured the same whatever its shape. A run is as long as the
  // farthest two of its samples are apart.
  const worstLane = new Map(), nS = LX.length, par = new Int32Array(nS), SC2 = Math.max(LANE, 1)
  for (let i = 0; i < nS; i++) par[i] = i
  const find = (i: Json) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i] } return i }
  const laneKey = (x: Json, z: Json) => (x + 32768) * 65536 + (z + 32768), LH = new Map(); for (let i = 0; i < nS; i++) { const k = laneKey(Math.floor(LX[i] / SC2), Math.floor(LZ[i] / SC2)); let c = LH.get(k); if (!c) LH.set(k, c = []); c.push(i) }
  const DA = 40 * Math.PI / 180, DX = 0.5   // (40°: a street round a 14 m circle turns about 27° from stall to stall)
  for (let i = 0; i < nS; i++) {
    const cx = Math.floor(LX[i] / SC2), cz = Math.floor(LZ[i] / SC2)
    for (let gx = cx - 1; gx <= cx + 1; gx++) for (let gz = cz - 1; gz <= cz + 1; gz++) for (const j of LH.get(laneKey(gx, gz)) || []) {
      if (j <= i) continue
      if ((laneWork += 1) > 20000) { laneWork = 0; yield }
      let da = Math.abs(LA[i] - LA[j]); if (da > Math.PI / 2) da = Math.PI - da; if (da > DA) continue
      // measured across their mean direction: on a curve the chord between two neighbours is square to the mean of
      // their two directions, so a street bent round a tight circle chains as a straight one does
      let am = LA[j]; if (am - LA[i] > Math.PI / 2) am -= Math.PI; else if (LA[i] - am > Math.PI / 2) am += Math.PI; am = (am + LA[i]) / 2
      const dx = LX[j] - LX[i], dz = LZ[j] - LZ[i], tm = [-Math.sin(am), Math.cos(am)]
      if (Math.abs(dx * tm[1] - dz * tm[0]) > DX) continue
      if (Math.abs(dx * tm[0] + dz * tm[1]) >= LANE) continue
      const ri = find(i), rj = find(j); if (ri !== rj) par[Math.max(ri, rj)] = Math.min(ri, rj)
    }
  }
  const comps = new Map(); for (let i = 0; i < nS; i++) { const r = find(i); let c = comps.get(r); if (!c) comps.set(r, c = []); c.push(i) }
  yield
  for (const list of comps.values()) {
    if ((laneWork += list.length) > 20000) { laneWork = 0; yield }
    const far = (k: Json) => { let best = k, d = -1; for (const j of list) { const e = (LX[j] - LX[k]) ** 2 + (LZ[j] - LZ[k]) ** 2; if (e > d) { d = e; best = j } } return [best, Math.sqrt(d)] }
    const [e1] = far(list[0]), [, len] = far(e1), run = len + 0.5
    if (run < LANE_RUN) continue
    let w = list[0]; for (const j of list) if (LG[j] < LG[w]) w = j
    const a = LP[2 * w], b = LP[2 * w + 1], ua = unitOf(a), ub = unitOf(b), gap = LG[w]
    // one issue per run, naming the pair of pieces where it is narrowest; one per pair of pieces, the worst
    const pair = a.id < b.id ? [a.id, b.id] : [b.id, a.id], k = pair[0] + '|' + pair[1]
    if (!(worstLane.get(k)?.gap <= gap)) worstLane.set(k, { u1: ua < ub ? ua : ub, u2: ua < ub ? ub : ua, gap, run, pair , ang: LA[w], pa: a, pb: b })
  }
  // more than 50 narrow lanes (a big grid): one issue that lists them, narrowest first, so the list stays readable
  if (worstLane.size > 50) {
    const L = [...worstLane.values()].sort((p, q) => p.gap - q.gap || (p.pair[0] + p.pair[1] < q.pair[0] + q.pair[1] ? -1 : 1)), w = L[0], ids = [...new Set(L.flatMap((l) => [l.u1, l.u2]))]
    issue('fire_lane', w.u1, `${L.length.toLocaleString('en')} lanes are too narrow (on ${ids.length.toLocaleString('en')} units): the narrowest, between ${Q(w.pair[0])} and ${Q(w.pair[1])}, is ${w.gap.toFixed(2)} m wide for ${w.run.toFixed(0)} m; ${laneNeed}`,
      { ids: ids.slice(0, 200), count: L.length, gap: +w.gap.toFixed(2), need: LANE, fix: 'Space the units out (a wider pitch or aisle), or group them into blocks with full-width lanes between' })
    worstLane.clear()
  }
  for (const { u1, u2, gap, run, pair, ang, pa, pb } of worstLane.values()) {
    const m = u1 === u2 ? null : mover(u2, u1), stays = m && outsized(m, m === u1 ? u2 : u1)
    const fp = u1 === u2 ? laneGrowFix(ctx, u1, pa, pb, LANE, gap) : m && !stays ? laneMoveFix(ctx, m, unitOf(pa) === m ? pa : pb, unitOf(pa) === m ? pb : pa, ang, LANE, gap) : undefined
    const fpx = fp ? { fix_patch: fp } : {}
    const ex = [u1, u2].find((u) => ctx.byId.get(u)?.kind === 'existing')   // (nobody unpins a building that is already there)
    if (u1 === u2) issue('fire_lane', u1, `The lane between ${pair[0] !== u1 && pair[1] !== u1 ? `${Q(pair[0])} and ${Q(pair[1])}, two pieces of ${Q(u1)},` : `the two sides of ${Q(u1)}`} is ${gap.toFixed(2)} m wide for ${run.toFixed(0)} m; ${laneNeed}`, { ids: [u1], gap: +gap.toFixed(2), need: LANE, ...fpx, fix: pinnedUnit(u1) ? `${Q(u1)} is pinned: unpin it to widen the lane` : `Move one side of ${Q(u1)} ${(LANE - gap).toFixed(1)} m out (a bigger setback or a wider path)` })
    else issue('fire_lane', u1, `The lane between ${Q(u1)} and ${Q(u2)} is ${gap.toFixed(2)} m wide for ${run.toFixed(0)} m; ${laneNeed}`, { ids: [u1, u2], gap: +gap.toFixed(2), need: LANE, ...fpx, fix: stays ? (ex === (m === u1 ? u2 : u1) ? `${Q(ex)} is an existing building: move ${Q(m)} by hand` : `Unpin ${Q(m === u1 ? u2 : u1)} to move it: ${Q(m)} is far bigger and stays where it is`) : m ? `Move ${Q(m)} ${(LANE - gap).toFixed(1)} m` : ex ? `${Q(ex)} is an existing building and ${Q(ex === u1 ? u2 : u1)} can't be moved by a fix: move one by hand` : `Both are pinned: unpin one to widen the lane` })
  }
}
