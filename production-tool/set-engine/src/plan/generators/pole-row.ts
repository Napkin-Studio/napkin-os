// Ported from prototype/engine/plan.js (compileSteps). The body is the prototype's; it reads the compile's state from ctx.
import type { Json } from '../../types'
import type { Ctx } from '../context'
import * as G from '../geom'
import * as K from '../../kit'

export function* poleRow(ctx: Ctx, it: Json): Generator<void, void, void> {
  const { P, items, grid, boxes, tooMany, pathOf, resolveYaw, imageArt, arts } = ctx
  const guide = it.along ? pathOf(it.along, it.id) : it.points ? { width: 0, S: G.samplePath(it.points), pts: it.points } : null; if (!guide) return
  const L = guide.S[guide.S.length - 1].s; P.sid = it.id
  if (tooMany(it, it.n || Math.floor(L / (it.every || 10)), 'poles')) return
  const ss = it.n ? Array.from({ length: it.n }, (_, i) => it.n === 1 ? L / 2 : L * i / (it.n - 1)) : Array.from({ length: Math.floor(L / (it.every || 10)) }, (_, i) => (it.every || 10) * (i + 0.5))
  const c = G.polyBounds(guide.pts), mid = [(c[0] + c[2]) / 2, (c[1] + c[3]) / 2]
  let i = 0; const list = []
  for (const s of ss) for (const side0 of it.side === 'both' ? [1, -1] : [1]) { yield
    const q = G.atLength(guide.S, s), o = guide.width / 2 + (it.offset ?? (it.points ? 0 : 1))
    let side = side0; if (it.side === 'outer') { const nx = -q.tz, nz = q.tx; side = (nx * (q.x - mid[0]) + nz * (q.z - mid[1])) > 0 ? 1 : -1 }
    const x = q.x - q.tz * side * o, z = q.z + q.tx * side * o
    if (!it.points && grid.hit(x, z, 0.5)) continue
    const h = it.h || 6, yaw = Number.isFinite(it.yaw) ? it.yaw * Math.PI / 180 : typeof it.face === 'string' ? resolveYaw(it, x, z) : 0
    P.push(x, 0, z, yaw); if (boxes) P.box(0.2, h, 0.2, 0, h / 2, 0, 'matte', 0x777777); else K.pole(P, h, !it.banner && !it.flag)
    if (it.banner && !boxes) {
      const a = it.art?.[i], bw = it.banner.w, bh = it.banner.h
      const cell = a && arts ? (a.image ? imageArt({ fit: it.banner.fit, ...a }, bw, bh, `${it.id}[${i}]`) : arts.text(`${it.id}[${i}]`, bw, bh, a)) : null
      P.plane(bw, bh, 0, h - bh / 2 - 0.3, 0.12, 'surface', cell ? 0xffffff : 0xdddddd, cell)
    }
    if (it.flag && !boxes) K.flag(P, h, it.flag.w || 1.2, it.flag.h || 0.8, (it.flag.colors || [0xE41E2B, 0xffffff])[i % (it.flag.colors?.length || 2)])
    P.pop(); list.push({ x, z }); i++
  }
  items.set(it.id, { id: it.id, kind: 'pole_row', it, poles: list })
}
