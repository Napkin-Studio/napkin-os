// A check, ported from prototype/engine/plan.js (compileSteps, step 5). The body is the prototype's; it reads the
// compile's state from ctx.
import type { Json } from '../../types'
import type { Ctx } from '../context'
import * as G from '../geom'
import { Q } from '../words'
import { gondolaCam, gondolaPeriod, rayBox } from '../cameras'

export function* cameraPaths(ctx: Ctx): Generator<void, void, void> {
  const { issue, items, plan, cams, treeList, stage, solids, PC, cellKey, PG, partBox, PBhi, PBlo, sweeps } = ctx
  yield; stage('checks: camera paths')
  // what a camera can fly into: every structure's solids, every ride's sweep, and every built part that isn't a
  // structure's (fence panels, poles, bunting strings and flags, banners, trees, tables): the built world itself,
  // so no kind of thing can be left out of the check. A structure counts by its solids (an open tent can be entered).
  const moves = plan.camera_paths || [], riders = cams.filter((c: Json) => c.attached)
  if (moves.length || riders.length) {
    const OB = [...solids, ...sweeps.flatMap((r: Json) => r.foots.map((f: Json) => ({ ...f, y0: 0, y1: r.y0 + r.h, r, sweep: true })))]
    for (const tr of treeList) OB.push({ cx: tr.x, cz: tr.z, hw: tr.r, hd: tr.r, yaw: 0, y0: tr.cy - tr.r, y1: tr.cy + tr.r, r: { id: tr.id || 'trees' } })
    // (the built parts come from the shared part index, PG, whose cells are the same 16 m: index OB.length + k is
    // part k, read through ob())
    const SC = PC, SG = new Map(), nOB = OB.length, ob = (j: Json) => (j < nOB ? OB[j] : partBox(j - nOB)); let lo = [...PBlo], hi = [...PBhi]
    for (let i = 0; i < OB.length; i++) {
      if ((i & 4095) === 0) yield
      const fb = G.footBounds(OB[i]); lo = [Math.min(lo[0], fb[0]), Math.min(lo[1], fb[1])]; hi = [Math.max(hi[0], fb[2]), Math.max(hi[1], fb[3])]
      for (let x = Math.floor(fb[0] / SC); x <= Math.floor(fb[2] / SC); x++) for (let z = Math.floor(fb[1] / SC); z <= Math.floor(fb[3] / SC); z++) { const key = cellKey(x, z); let L = SG.get(key); if (!L) SG.set(key, L = []); L.push(i) }
    }
    const inCell = (x: Json, z: Json, out: Json) => { for (const j of SG.get(cellKey(x, z)) || []) out.add(j); for (const k of PG.get(cellKey(x, z)) || []) out.add(nOB + k); return out }
    // the cells a straight piece of a move crosses (clipped to where there is anything: a key 50 km out costs nothing)
    const cellsOn = (a: Json, b: Json) => {
      const out = new Set(); let t0 = 0, t1 = 1; const d = [b[0] - a[0], b[2] - a[2]]
      for (const [o, v, mn, mx] of [[a[0], d[0], lo[0] - SC, hi[0] + SC], [a[2], d[1], lo[1] - SC, hi[1] + SC]]) {
        if (Math.abs(v) < 1e-12) { if (o < mn || o > mx) return out; continue }
        let u0 = (mn - o) / v, u1 = (mx - o) / v; if (u0 > u1) [u0, u1] = [u1, u0]; t0 = Math.max(t0, u0); t1 = Math.min(t1, u1); if (t0 > t1) return out
      }
      const ax = a[0] + d[0] * t0, az = a[2] + d[1] * t0, bx = a[0] + d[0] * t1, bz = a[2] + d[1] * t1
      let x = Math.floor(ax / SC), z = Math.floor(az / SC); const x1 = Math.floor(bx / SC), z1 = Math.floor(bz / SC), dx = bx - ax, dz = bz - az
      const sx = Math.sign(dx), sz = Math.sign(dz), tdx = dx ? SC / Math.abs(dx) : Infinity, tdz = dz ? SC / Math.abs(dz) : Infinity
      let tmx = dx ? (sx > 0 ? (x + 1) * SC - ax : ax - x * SC) / Math.abs(dx) : Infinity, tmz = dz ? (sz > 0 ? (z + 1) * SC - az : az - z * SC) / Math.abs(dz) : Infinity
      const add = () => inCell(x, z, out)
      add(); let guard = 0
      while ((x !== x1 || z !== z1) && guard++ < 100000) { if (tmx < tmz) { tmx += tdx; x += sx } else { tmz += tdz; z += sz } add() }
      return out
    }
    // camera moves are straight between keys (run.js and the renderer interpolate them that way), so each piece is
    // swept exactly, and the lowest point of a move is at one of its keys
    for (const cp of moves) {
      yield
      const keys = cp.keys, hit = new Map(); let ground = null, low = Infinity
      for (let i = 0; i < keys.length - 1; i++) {
        if ((i & 7) === 0) yield
        const a = keys[i].pos, b = keys[i + 1].pos, d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], ta = keys[i].t, dt = keys[i + 1].t - ta
        for (const j of cellsOn(a, b)) { const o = ob(j), u = rayBox(a, d, o); if (u <= 1) { const t = ta + dt * u, id = o.r.id; if (!hit.has(id) || t < hit.get(id).t) hit.set(id, { t, sweep: o.sweep }) } }
        low = Math.min(low, a[1], b[1])
        if (ground == null && (a[1] < 0.3 || b[1] < 0.3)) ground = a[1] < 0.3 ? ta : ta + dt * (a[1] - 0.3) / (a[1] - b[1])
      }
      for (const [id, { t, sweep }] of [...hit].sort((p, q) => p[1].t - q[1].t)) issue('camera_path_collides', cp.name, `Camera move ${Q(cp.name)} passes through ${sweep ? `the sweep of ${Q(id)} (where it moves)` : Q(id)} at t = ${t.toFixed(2)} s`, { ids: [cp.name, id], t: +t.toFixed(2), fix: 'Raise or reroute the move' })
      if (ground != null) issue('camera_path_collides', cp.name, `Camera move ${Q(cp.name)} ${low < 0 ? `goes ${(-low).toFixed(1)} m under the ground` : 'touches the ground'} (from t = ${ground.toFixed(2)} s)`, { ids: [cp.name, 'ground'], t: +ground.toFixed(2), fix: 'Keep every key at least 0.3 m up' })
    }
    // cameras riding a gondola: followed round a whole turn, against the ground and the world (not their own wheel)
    for (const c of riders) {
      yield
      const rec = items.get(c.hostId), T = gondolaPeriod(rec.it); let low = Infinity, lowT = 0, inside = null
      for (let k2 = 0; k2 < 72; k2++) {
        const t = T * k2 / 72, rc = gondolaCam(c, t, rec), [x, y, z] = rc.pos; if (y < low) { low = y; lowT = t }
        if (!inside) for (const j of inCell(Math.floor(x / SC), Math.floor(z / SC), new Set())) { const o = ob(j); if (o.r.id !== rec.id && y >= o.y0 && y < o.y1 && G.inBox(o, x, z)) { inside = { id: o.r.id, t }; break } }
      }
      if (low < 0.3) issue('camera_inside', c.name, `Camera ${Q(c.name)}, riding ${Q(c.attach)}, ${low < 0 ? `goes ${(-low).toFixed(1)} m under the ground` : 'touches the ground'} at t = ${lowT.toFixed(1)} s of each ${T.toFixed(0)} s turn`, { ids: [c.name, c.hostId], t: +lowT.toFixed(2), fix: 'Bring the camera closer to its gondola (its pos is relative to the gondola)' })
      if (inside) issue('camera_inside', c.name, `Camera ${Q(c.name)}, riding ${Q(c.attach)}, passes inside ${Q(inside.id)} at t = ${inside.t.toFixed(1)} s of each ${T.toFixed(0)} s turn`, { ids: [c.name, inside.id], t: +inside.t.toFixed(2), fix: 'Move the camera, or what it passes through' })
    }
  }
}
