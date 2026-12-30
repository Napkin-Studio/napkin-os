// Ported from prototype/engine/plan.js (compileSteps). The body is the prototype's; it reads the compile's state from ctx.
import type { Json } from '../../types'
import type { Ctx } from '../context'
import { fenceGaps } from './fence-gaps'
import * as G from '../geom'
import * as K from '../../kit'
import { Q } from '../words'

export function* fence(ctx: Ctx, it: Json): Generator<void, void, void> {
  const { P, issue, items, fenceGrid, boxes, tooMany, imageArt, arts } = ctx
  P.sid = it.id || 'fence'; const panel = it.panel || 2.5, thick = it.thick || 0.1
  const gaps = fenceGaps(ctx, it)
  const wrapImgs = it.wrap?.images, wrapH = it.wrap?.h || 0.75, wrapText = !boxes && arts && it.wrap && !wrapImgs ? arts.text(`${it.id}.wrap`, panel - 0.05, wrapH, it.wrap) : null
  let n = 0; const panels = []
  if (!Array.isArray(it.points) || it.points.length < 2) { issue('invalid_number', it.id, `${Q(it.id)}: a fence needs two or more points`); return }
  const layout = G.fencePanels(it.points, it.loop, panel)
  if (tooMany(it, layout.length, 'fence panels')) return
  for (let i = 0; i < layout.length; i++) {
    // (a step yields by work: every 64 plain panels, but after every panel that draws a picture, since a first
    // draw of a big picture is milliseconds on its own)
    if ((i & 63) === 0 || wrapImgs) yield
    const q = layout[i]
    if (G.inGap(gaps, q.x, q.z, q)) continue
    let art = wrapText
    if (wrapImgs && arts && !boxes) { const a = wrapImgs[n % wrapImgs.length]; art = a && imageArt(a, q.len - 0.05, wrapH, `${it.id}.wrap${n}`) }
    P.push(q.x, 0, q.z, q.yaw); if (boxes) P.box(q.len, 1.1, 0.06, 0, 0.55, 0, 'matte', 0xb7bcc2); else K.fencePanel(P, q.len, art, wrapH); P.pop(); n++
    const pf = { cx: q.x, cz: q.z, hw: q.len / 2, hd: thick / 2, yaw: q.yaw }; panels.push(pf); fenceGrid.add(pf, it.id)
  }
  items.set(it.id, { id: it.id, kind: 'fence', it, panels: n, line: panels, gaps })
}
