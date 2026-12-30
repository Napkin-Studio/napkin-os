// Ported from prototype/engine/plan.js (compileSteps). The body is the prototype's; it reads the compile's state from ctx.
import type { Json } from '../../types'
import type { Ctx } from '../context'
import * as G from '../geom'

export function* stallGrid(ctx: Ctx, it: Json): Generator<void, void, void> {
  const { items, paths, tooMany, resolveYaw, placeStructure } = ctx
  const [sw, sd] = it.stall || [4, 3], cols = it.cols || 6, rows = it.rows || 2, pitch = it.pitch || sw + 1.5, aisle = it.aisle || 6, back = it.back ?? 1
  if (tooMany(it, rows * cols, 'stalls')) return
  const yaw0 = resolveYaw(it, it.at[0], it.at[1]); const names = it.names || []
  const zs = []; let z = 0
  for (let r = 0; r < rows; r++) { zs.push(z); z += r % 2 === 0 ? sd + aisle : sd + back }
  const off = (zs[zs.length - 1]) / 2; let k = 0
  for (let r = 0; r < rows; r++) { yield
    const lz = zs[r] - off
    if (r % 2 === 0 && r + 1 < rows) {
      const az = lz + sd / 2 + aisle / 2, L = cols * pitch / 2 + 2
      const pts = [[-L, az], [L, az]].map(([x, zz]) => { const [ox, oz] = G.rot(x, zz, yaw0); return [it.at[0] + ox, it.at[1] + oz] })
      const pid = `${it.id}:aisle${r / 2}`; paths.set(pid, { id: pid, width: aisle, S: G.samplePath(pts as G.Pt[]), pts, it: { id: pid, kind: 'path', aisle: true, group: it.id } })
    }
    for (let c = 0; c < cols; c++, k++) { yield
      const lx = (c - (cols - 1) / 2) * pitch; const [ox, oz] = G.rot(lx, lz, yaw0); const x = it.at[0] + ox, zz = it.at[1] + oz
      const ap = paths.get(`${it.id}:aisle${Math.floor(r / 2)}`)
      const yaw = ap ? (() => { const n = G.nearestOnPath(ap.S, x, zz); return G.yawToward(n.x - x, n.z - zz) })() : yaw0 + (r % 2 ? Math.PI : 0)
      const name = names.length ? names[k % names.length] : `Stall ${k + 1}`
      placeStructure({ kind: 'stall', id: `${it.id}/${k}`, w: sw, d: sd, h: it.h, color: it.color, flags: it.flags, art: it.sign ? { fascia: { ...it.sign, text: name } } : undefined }, x, zz, yaw, { group: it.id })
    }
  }
  items.set(it.id, { id: it.id, kind: 'stall_grid', group: true, pos: { x: it.at[0], z: it.at[1], yaw: yaw0 }, it })
}
