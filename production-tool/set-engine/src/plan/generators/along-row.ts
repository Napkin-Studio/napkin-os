// Ported from prototype/engine/plan.js (compileSteps). The body is the prototype's; it reads the compile's state from ctx.
import type { Json } from '../../types'
import type { Ctx } from '../context'
import * as G from '../geom'
import { groundFeet, within } from '../shelter'
import { Q } from '../words'

/** Shops or stalls along a path. Checks frontage first; skips slots that would sit on any path (its own
 *  included, where it loops or crosses itself) or on an earlier slot, and says how many it placed. */
export function* alongRow(ctx: Ctx, it: Json, piece: Json): Generator<void, void, void> {
  const { issue, items, grid, tooMany, pathOf, placeStructure, paths, prototype } = ctx
  const p = pathOf(it.along, it.id); if (!p) return
  const [w, d] = it.size || (piece === 'shop' ? [7, 6] : [4, 3]), L = p.S[p.S.length - 1].s
  const from = it.from ?? 0, to = it.to != null ? (it.to < 0 ? L + it.to : Math.min(it.to, L)) : L, avail = to - from
  const sides = it.side === 'left' ? [1] : it.side === 'right' ? [-1] : [1, -1]
  const gap = it.gap ?? (it.n ? 0 : 1.5)
  let n = it.n ?? Math.floor((avail + gap) / (w + gap)) * sides.length
  if (tooMany(it, n, `${piece}s`)) return
  let per = Math.ceil(n / sides.length)
  const need = per * w + (per - 1) * gap
  if (need > avail + 0.01) {
    const fit = Math.floor((avail + gap) / (w + gap))
    issue('rule_unsatisfiable', it.id, `${Q(it.id)}: ${per} per row need ${need.toFixed(0)} m of frontage; path ${Q(p.id)} gives ${avail.toFixed(0)} m. Placed ${fit * sides.length} of ${n}`, { need_m: need, have_m: avail, placed: fit * sides.length, wanted: n, fix: `Fewer per row (${fit}), a third row, or a longer path` })
    per = fit; n = fit * sides.length
  }
  const step = avail / per; let k = 0, placed = 0; const skipped = [], skipWhy = []; const mine: Json[] = []
  const names = it.names || []
  for (let i = 0; i < per; i++) for (const side of sides) { yield
    if (k >= n) break
    const id = `${it.id}/${k}`
    const q = G.atLength(p.S, from + step * (i + 0.5)); const nx = -q.tz * side, nz = q.tx * side
    const o = p.width / 2 + (it.setback ?? 1) + d / 2; const x = q.x + nx * o, z = q.z + nz * o
    const yaw = G.yawToward(q.x - x, q.z - z)
    const foot = { cx: x, cz: z, hw: w / 2, hd: d / 2, yaw }
    const onPath = [...paths.values()].find((pp) => G.distToPolyline(pp.pts, x, z) < pp.width / 2 + Math.hypot(w, d) / 2 && pp.S.some((s: Json) => G.distToBox(foot, s.x, s.z) < pp.width / 2 - 0.05))
    const onSlot = mine.find((f) => G.overlapDepth(f, foot) > 0.05)
    const onThing = grid.near(x, z, Math.hypot(w, d) / 2).find((e: Json) => {
      const r = prototype ? null : items.get(e.tag)   // (a tent it stands in, or an open canopy's roof, is not in its way)
      return r ? !within(r, [foot]) && groundFeet(r, e.f).some((f) => G.overlapDepth(f, foot) > 0.05) : G.overlapDepth(e.f, foot) > 0.05
    })
    if (it.avoid_paths !== false && (onPath || onSlot || onThing)) { skipped.push(id); skipWhy.push([id, onPath ? `path ${Q(onPath.id)}` : onSlot ? 'the slot before it' : Q(onThing.tag)]); k++; continue }
    const name = names.length ? names[k % names.length] : `${piece === 'shop' ? 'Pop-up' : 'Stall'} ${String(k + 1).padStart(2, '0')}`
    placeStructure({ kind: piece, id, w, d, h: it.h, storeys: it.storeys, flags: it.flags, color: it.colors ? it.colors[k % it.colors.length] : undefined, awning: it.awnings ? it.awnings[k % it.awnings.length] : undefined, art: it.sign ? { fascia: { ...it.sign, text: name } } : undefined }, x, z, yaw, { group: it.id, along: p.id, slotS: from + step * (i + 0.5) })
    mine.push(foot); placed++; k++
  }
  // skipped slots: one issue each, or, past 20 (a long row across busy ground), one for the row that counts them
  if (skipWhy.length > 20) {
    const by = new Map(); for (const [, w] of skipWhy) by.set(w, (by.get(w) || 0) + 1)
    const top = [...by].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([w, n]) => `${n.toLocaleString('en')} on ${w}`).join(', ')
    issue('slot_skipped', it.id, `${Q(it.id)}: ${skipWhy.length.toLocaleString('en')} slots skipped (${top}${by.size > 5 ? ', …' : ''})`, { ids: skipWhy.slice(0, 200).map(([i]) => i), count: skipWhy.length })
  } else for (const [id, w] of skipWhy) issue('slot_skipped', id, `${Q(id)} skipped: it would sit on ${w}`)
  items.set(it.id, { id: it.id, kind: it.kind, group: true, it, placed, skipped, wanted: it.n ?? n })
}
