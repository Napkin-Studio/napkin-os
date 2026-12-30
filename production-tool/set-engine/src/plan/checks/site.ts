// A check, ported from prototype/engine/plan.js (compileSteps, step 5). The body is the prototype's; it reads the
// compile's state from ctx.
import type { Json } from '../../types'
import type { Ctx } from '../context'
import * as G from '../geom'
import { insideFix } from './fixes'
import { Q } from '../words'

// eslint-disable-next-line require-yield -- a check like the others
export function* siteChecks(ctx: Ctx): Generator<void, void, void> {
  const { issue, items, site, siteBox, structs } = ctx
  // inside the site
  // (a gate stands on the boundary by definition: it's out of site only if its centre is)
  for (const r of structs) if (r.it.entrance ? !G.inBox(siteBox, r.pos.x, r.pos.z, 0.05) : r.foots.some((f: Json) => !G.corners(f).every(([x, z]) => G.inBox(siteBox, x, z, 0.05)))) { const fp = insideFix(ctx, r); issue('out_of_site', r.id, `${Q(r.id)} is outside the ${site.w} × ${site.d} m site`, { fix: 'Move it in', ...(fp ? { fix_patch: fp } : {}) }) }
  // areas (crowds, tables) are on the site: one wholly or partly off it is said (its people are kept on the site)
  for (const r of items.values()) if ((r.kind === 'crowd_zone' || r.kind === 'table_rule') && r.it?.zone) {
    const poly = G.zonePoly(r.it.zone), out = poly.map(([x, z]) => Math.hypot(Math.max(0, Math.abs(x) - site.w / 2), Math.max(0, Math.abs(z) - site.d / 2)))
    const b = G.polyBounds(poly), off = b[0] > site.w / 2 || b[2] < -site.w / 2 || b[1] > site.d / 2 || b[3] < -site.d / 2
    if (off) issue('out_of_site', r.id, `${Q(r.id)}'s area is wholly outside the ${site.w} × ${site.d} m site: nobody can stand there`, { fix: 'Check the area\'s position and units' })
    else if (Math.max(...out) > 0.5) issue('out_of_site', r.id, `${Q(r.id)}'s area reaches ${Math.max(...out).toFixed(1)} m beyond the ${site.w} × ${site.d} m site: only the part on the site is used`, { fix: 'Bring the area inside' })
  }
}
