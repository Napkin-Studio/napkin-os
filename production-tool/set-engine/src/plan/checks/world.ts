// A check, ported from prototype/engine/plan.js (compileSteps, step 5). The body is the prototype's; it reads the
// compile's state from ctx.
import type { Json } from '../../types'
import type { Ctx } from '../context'
import * as G from '../geom'

export function* world(ctx: Ctx): Generator<void, void, void> {
  const { P, items, plan, cams, solids0, stage, structs } = ctx
  yield; stage('checks: cameras')
  // cameras: on the site, not under the ground or inside something, not touching a surface, not staring into something close
  const solids = structs.flatMap((r: Json) => r.solids.map((s: Json) => ({ ...s, r }))); solids0.push(...solids)
  const insideOf = (x: Json, y: Json, z: Json) => solids.find((s: Json) => y >= s.y0 && y < s.y1 && G.inBox(s, x, z))
  // moving parts (rides, wheels) are checked over time: each group's parts are posed at moments through its cycle
  // and the rays meet them where they are then, so a swing that crosses the shot part of the time says when
  const movers = []
  if (P.moves.size) {
    const byMove = new Map(); for (const p of P.list) if (p.move != null) { if (!byMove.has(p.move)) byMove.set(p.move, []); byMove.get(p.move).push(p) }
    for (const [mid, mv] of P.moves) {
      const ps = byMove.get(mid); if (!ps?.length) continue
      const e = mv.pivot.elements, piv = [e[12], e[13], e[14]]
      // reach: how far any part gets from the pivot (its centre plus half its diagonal), for a cheap distance cull
      let reach = 0; for (const p of ps) { const m = p.m.elements; reach = Math.max(reach, Math.hypot(m[12], m[13], m[14]) + 0.5 * Math.hypot(Math.hypot(m[0], m[1], m[2]), Math.hypot(m[4], m[5], m[6]), Math.hypot(m[8], m[9], m[10]))) }
      const owner = ps[0].sid, rec = items.get(owner) || items.get(String(owner).split('/')[0])
      movers.push({ mv, ps, piv, reach: reach * Math.max(1, Math.hypot(e[0], e[1], e[2])), r: { id: owner, group: rec?.group, foots: [] } })
    }
  }
  // (a plane, a sign's face, is flat: its matrix's third axis is a unit scale, not a thickness)
  const boxOf = (W: Json, r: Json, flat = false) => { const m = W.elements, f = flat ? 0 : 1, hx = 0.5 * (Math.abs(m[0]) + Math.abs(m[4]) + f * Math.abs(m[8])), hy = 0.5 * (Math.abs(m[1]) + Math.abs(m[5]) + f * Math.abs(m[9])), hz = 0.5 * (Math.abs(m[2]) + Math.abs(m[6]) + f * Math.abs(m[10])); return { cx: m[12], cz: m[14], hw: hx, hd: hz, yaw: 0, y0: m[13] - hy, y1: m[13] + hy, r } }
  const Wm = P.top.clone()
  // The built world, for the camera checks: every part that doesn't move, as a box, unless it lies wholly inside a
  // solid of its own structure (that solid already stands for it). So what sticks out of a structure's solids (an
  // arch's top truss, a stage's speaker stacks, a tent's ridge) counts, and so do fences, wraps, poles, bunting,
  // banners and tables. One index serves both the shot checks (what blocks a view) and the move checks.
  // Kept as numbers (packed arrays), not one object per part: a plan of 100,000 parts made that many boxes and as
  // many string keys every build, and the garbage cost a 50-70 ms collection now and then at the start of the next
  // build. A box object is made only when a check reads that part (partBox).
  const PC = 16, cellKey = (x: Json, z: Json) => (x + 32768) * 65536 + (z + 32768)
  const PBx: Json[] = [], PBz: Json[] = [], PBw: Json[] = [], PBd: Json[] = [], PB0: Json[] = [], PB1: Json[] = [], PBo: Json[] = [], owners: Json[] = [], PG = new Map(), PBlo = [Infinity, Infinity], PBhi = [-Infinity, -Infinity]
  const needWorld = cams.some((c: Json) => !c.plan) || (plan.camera_paths || []).length
  if (needWorld) {
    const ownerIx = new Map(); let k = 0
    // (only a structure's solids are in the solid list; another record's solids, a fence's, stand for nothing here)
    const structSet = new Set(structs), grown = new Map()
    const inOwn = (cx: Json, cz: Json, hw: Json, hd: Json, y0: Json, y1: Json, rec: Json) => {
      if (!structSet.has(rec) || !rec.solids?.length) return false
      let G2 = grown.get(rec); if (!G2) grown.set(rec, G2 = rec.solids.map((sd: Json) => ({ ...sd, hw: sd.hw + 0.01, hd: sd.hd + 0.01 })))
      for (const sd of G2) if (y0 >= sd.y0 - 0.01 && y1 <= sd.y1 + 0.01 && G.inBox(sd, cx - hw, cz - hd) && G.inBox(sd, cx + hw, cz - hd) && G.inBox(sd, cx + hw, cz + hd) && G.inBox(sd, cx - hw, cz + hd)) return true
      return false
    }
    for (const p of P.list) {
      if ((++k & 4095) === 0) yield
      if (p.move != null) continue
      // ground laid flat (an area, a keep-out, water: plan/ground.ts) is never in a camera's way
      if (p.tag === 'ground' || p.tag === 'mark') continue
      const sid = String(p.sid ?? '')
      let oi = ownerIx.get(sid)
      if (oi === undefined) {
        const root = sid.split('/')[0], rec = items.get(sid) || items.get(root) || null
        // (its owner record, so the shot check names it and skips the structure a camera stands inside, as for solids)
        oi = owners.length; owners.push({ rec, r: rec || { id: root || 'a part', foots: [] } }); ownerIx.set(sid, oi)
      }
      const rec = owners[oi].rec, e = p.m.elements, flat = p.prim === 'plane'
      // A slender part on a slant (a truss leg, an A-frame, a guy rope) is cut into short pieces along its length,
      // each boxed on its own: one box round a 12 m diagonal leg would fill the whole triangle under it
      const l0 = Math.hypot(e[0], e[1], e[2]), l1 = Math.hypot(e[4], e[5], e[6]), l2 = Math.hypot(e[8], e[9], e[10])
      let i = 0, L = l0; if (l1 > L) { i = 1; L = l1 } if (l2 > L) { i = 2; L = l2 }
      const thick = Math.max(i === 0 ? 0 : l0, i === 1 ? 0 : l1, i === 2 ? 0 : l2, 0.02)
      const slant = L > 0 ? Math.max(Math.abs(e[4 * i]), Math.abs(e[4 * i + 1]), Math.abs(e[4 * i + 2])) / L : 1
      const n = L > 4 * thick && L > 1 && slant < 0.98 ? Math.min(24, Math.ceil(L / Math.max(4 * thick, 0.5))) : 1
      // (a plane, a sign's face, is flat: its third axis is a unit scale, not a thickness)
      const f0 = i === 0 ? 1 / n : 1, f1 = i === 1 ? 1 / n : 1, f2 = flat ? 0 : i === 2 ? 1 / n : 1
      const hx = 0.5 * (Math.abs(e[0]) * f0 + Math.abs(e[4]) * f1 + Math.abs(e[8]) * f2), hy = 0.5 * (Math.abs(e[1]) * f0 + Math.abs(e[5]) * f1 + Math.abs(e[9]) * f2), hz = 0.5 * (Math.abs(e[2]) * f0 + Math.abs(e[6]) * f1 + Math.abs(e[10]) * f2)
      for (let q = 0; q < n; q++) {
        const t = n === 1 ? 0 : (q + 0.5) / n - 0.5, cx = e[12] + e[4 * i] * t, cy = e[13] + e[4 * i + 1] * t, cz = e[14] + e[4 * i + 2] * t
        let y0 = cy - hy, y1 = cy + hy
        if (inOwn(cx, cz, hx, hz, y0, y1, rec)) continue
        const hw = Math.max(hx, 0.03), hd = Math.max(hz, 0.03); if (y1 - y0 < 0.06) { y0 -= 0.03; y1 += 0.03 }
        const idx = PBx.length; PBx.push(cx); PBz.push(cz); PBw.push(hw); PBd.push(hd); PB0.push(y0); PB1.push(y1); PBo.push(oi)
        PBlo[0] = Math.min(PBlo[0], cx - hw); PBlo[1] = Math.min(PBlo[1], cz - hd); PBhi[0] = Math.max(PBhi[0], cx + hw); PBhi[1] = Math.max(PBhi[1], cz + hd)
        for (let x = Math.floor((cx - hw) / PC), x1 = Math.floor((cx + hw) / PC); x <= x1; x++) for (let z = Math.floor((cz - hd) / PC), z1 = Math.floor((cz + hd) / PC); z <= z1; z++) { const key = cellKey(x, z); let Lc = PG.get(key); if (!Lc) PG.set(key, Lc = []); Lc.push(idx) }
      }
    }
  }
  const PBobj: Json[] = []
  /** Part k as a box: { cx, cz, hw, hd, yaw, y0, y1, r (its owner), rec, part }. */
  const partBox = (k: Json) => PBobj[k] || (PBobj[k] = { cx: PBx[k], cz: PBz[k], hw: PBw[k], hd: PBd[k], yaw: 0, y0: PB0[k], y1: PB1[k], r: owners[PBo[k]].r, rec: owners[PBo[k]].rec, part: true })
  /** The part boxes within d (in x, z) of a point. */
  const partsNear = (x: Json, z: Json, d: Json) => { const out = new Set(); for (let i = Math.floor((x - d) / PC); i <= Math.floor((x + d) / PC); i++) for (let j = Math.floor((z - d) / PC); j <= Math.floor((z + d) / PC); j++) for (const b of PG.get(cellKey(i, j)) || []) out.add(b); return [...out].map(partBox) }
  Object.assign(ctx, { solids, insideOf, movers, boxOf, Wm, PC, cellKey, PG, PBlo, PBhi, partBox, partsNear })
}
