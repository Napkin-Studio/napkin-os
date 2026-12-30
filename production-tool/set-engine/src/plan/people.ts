// The rules: trees, tables, crowds, queues, walkers and seats. Ported from prototype/engine/plan.js (compileSteps,
// step 4); the body is the prototype's and reads the compile's state from ctx.
import type { Json } from '../types'
import type { Ctx } from './context'
import * as G from './geom'
import * as K from '../kit'
import { Q } from './words'
import { fnv } from './refs'
import { waterAt } from './ground'

/** The kinds people walk into: their footprint is a roof over open ground, not a solid (crowds, tables, queues). */
const WALK_IN: ReadonlySet<string | undefined> = new Set(['tent'])
/** How far in from a tent's edge its walls and poles keep people (m). */
const TENT_WALL = 0.6
/** A table's half width and half depth (the K.table prefab's footprint, as the table grid records it). */
const TABLE_HW = 1.1, TABLE_HD = 0.9
/** The least gap between two tables (m): the chairs and a way between them. */
const TABLE_GAP = 1.2
/** The fine search step for tables (m) when the coarse lattice cannot place them all. */
const TABLE_STEP = 0.5

export function* placeRules(ctx: Ctx): Generator<void, void, void> {
  const { P, issue, items, spots, spotsOf, site, siteBox, grid, boxes, all, tooMany, pathOf, centreOf, inCamCone, onPath, inSweep, treeList, seed, stage, prototype, waters } = ctx
  // ground covered by water (features/set-kit-more.clan): nobody, no table and no tree is placed on it. Only asked when
  // the plan has water, so a plan without any places exactly what it always has.
  const wet = waters?.length ? (x: number, z: number, m = 0): boolean => !!waterAt(waters, x, z, m) : null
  // every rule item draws from its own random stream (seeded by the document seed, its kind and its id), so changing
  // one scatter's or crowd's count can't move the trees or people of another (a pinned one above all)
  let R = G.rng(seed)
  const streamOf = (it: Json) => { R = G.rng((seed ^ parseInt(fnv(`${it.kind}:${it.id ?? ''}`), 16)) >>> 0); return R }
  stage('rules')
  // A tent (a marquee, a canopy) is where people sit and stand: its inside is open ground for crowds, seats, queues
  // and tables, and only a band along its walls (`wall` m in from its edge) is kept clear (UAT 2026-12-21 R36: a
  // 9.5 × 9 m terrace canopy with its diner zone inside gave "0 m² clear", 24 diners left out). Whatever stands inside
  // it (a stage, a bar, an LED wall) has its own footprint and stays solid; every other structure is solid throughout.
  // An open-sided canopy has no walls to keep clear of, inside or out: only its posts (rec.posts, plan/shelter.ts).
  const solidAt = (x: number, z: number, margin: number, wall = TENT_WALL): string | null => {
    const tag = grid.hit(x, z, margin)
    if (!tag || prototype || !WALK_IN.has(items.get(tag)?.kind)) return tag
    for (const e of grid.near(x, z, margin)) {
      const r = items.get(e.tag)
      if (r?.posts ? r.posts.every((p: G.Foot) => G.distToBox(p, x, z) >= wall) : WALK_IN.has(r?.kind) && G.inBox(e.f, x, z, -wall)) continue
      return e.tag
    }
    return null
  }
  // a scatter keeps clear of structures, paths, cameras and its own trees, not of another scatter's: so each is
  // placed on its own, whatever the others ask for (the trees join the shared grid once every scatter is placed)
  let own: Json = null; const treeFoots: Json[] = []
  const putTree = (x: Json, z: Json, h: Json, r?: Json) => { P.push(x, 0, z, R() * 6); K.tree(P, h, [0x46612f, 0x52703a, 0x3d5628][Math.floor(R() * 3)]); P.pop(); const f = { cx: x, cz: z, hw: 0.5, hd: 0.5, yaw: 0 }; own.add(f, 'tree'); treeFoots.push(f); treeList.push({ x, z, r: r ?? h * 0.36, h, cy: h * 0.68, id: P.sid }) }
  for (const it of all.filter((x: Json) => x.kind === 'tree_scatter')) {
    yield; streamOf(it); own = new G.FootGrid(8)
    P.sid = it.id || 'trees'; if (tooMany(it, it.points ? it.points.length : it.n ?? 100, 'trees')) continue
    if (it.points) { for (const [x, z] of it.points) { const cy = it.crown_y ?? 4.2; putTree(x, z, cy / 0.68, it.crown_r) } continue }
    let placed = 0, tries = 0
    while (placed < (it.n ?? 100) && tries++ < (it.n ?? 100) * 30) {
      if ((tries & 1023) === 0) yield
      let x, z
      if (it.ring) { const [cx, cz, r0, r1] = it.ring, a = R() * G.TAU, r = r0 + R() * (r1 - r0); x = cx + Math.cos(a) * r; z = cz + Math.sin(a) * r * (it.squash || 1) }
      else if (it.band) { x = (R() - 0.5) * site.w; z = (R() - 0.5) * site.d; const e = Math.min(site.w / 2 - Math.abs(x), site.d / 2 - Math.abs(z)); if (e < it.band[0] || e > it.band[1]) continue }
      else { const b = G.polyBounds(G.zonePoly(it.zone)); x = b[0] + R() * (b[2] - b[0]); z = b[1] + R() * (b[3] - b[1]); if (!G.inPoly(G.zonePoly(it.zone), x, z)) continue }
      if (grid.hit(x, z, it.keep_clear ?? 3) || own.hit(x, z, it.keep_clear ?? 3) || onPath(x, z, 2) || inCamCone(x, z, 14) || wet?.(x, z, 1)) continue
      putTree(x, z, 5 + R() * 3); placed++
    }
    // (a scatter that runs out of room says so: it isn't silently smaller than asked)
    const want = it.n ?? 100
    if (placed < want) issue('rule_unsatisfiable', it.id || 'trees', `${Q(it.id || 'trees')}: ${placed.toLocaleString('en')} of ${want.toLocaleString('en')} trees placed; there was no room left for the rest (each keeps ${it.keep_clear ?? 3} m clear of things, paths and cameras' views)`, { placed, want, level: placed < want * 0.9 ? 'warn' : 'info', fix: 'Ask for fewer, give them a bigger area, or a smaller keep_clear' })
  }
  for (const f of treeFoots) grid.add(f, 'tree')
  const tablePlaces: { x: number; z: number; seats: number }[] = []
  for (const it of all.filter((x: Json) => x.kind === 'table_rule')) {
    const poly = G.zonePoly(it.zone), area = G.polyArea(poly), per = it.per_m2 || 15
    const want = Math.min(200000, it.count ?? Math.min(it.max ?? Infinity, Math.floor(area / per)))
    // the cells looked at: the area's bounds on the site only, and at most a million of them (a huge area is walked
    // on a coarser lattice: tables still land on free ground, just further apart)
    const b0 = G.polyBounds(poly), b = [Math.max(b0[0], -site.w / 2), Math.max(b0[1], -site.d / 2), Math.min(b0[2], site.w / 2), Math.min(b0[3], site.d / 2)]
    const nAll = Math.max(0, (b[2] - b[0]) / 3.6) * Math.max(0, (b[3] - b[1]) / 3.0), coarse = Math.max(1, Math.sqrt(nAll / 1e6))
    const clear = it.keep_clear ?? 1.5; P.sid = it.id || 'tables'; const rej: Record<string, number> = {}; let freeCells = 0, cells = 0
    let nCell = 0
    // why a table can't stand at (x, z): outside the area, too near a structure (a tent's inside is open ground:
    // solidAt), on or too near a path, or in a camera's view
    const whyNot = (x: number, z: number): string | null => {
      if (!G.inPoly(poly, x, z)) return 'outside'
      const near = solidAt(x, z, clear + 1, TENT_WALL + TABLE_HW); if (near) return 'near ' + near
      const path = onPath(x, z, clear + 0.4); if (path) return 'path ' + path
      if (wet?.(x, z, TABLE_HW)) return 'water'
      return inCamCone(x, z) ? 'camera' : null
    }
    // the coarse lattice: 1.5 m in from the area's corner, 3.6 × 3.0 m apart (what the set has always placed)
    const coarseAt: [number, number][] = []
    const cgrid = new G.FootGrid(8)
    for (let z = b[1] + 1.5; z < b[3]; z += 3.0 * coarse) for (let x = b[0] + 1.5; x < b[2]; x += 3.6 * coarse) {
      if ((++nCell & 255) === 0) yield
      const why = whyNot(x, z)
      if (why !== 'outside') cells++
      if (why) { rej[why] = (rej[why] || 0) + 1; continue }
      freeCells++
      if (coarseAt.length >= want || cgrid.hit(x, z, 0.5) || !G.inBox(siteBox, x, z)) continue
      cgrid.add({ cx: x, cz: z, hw: TABLE_HW, hd: TABLE_HD, yaw: 0 }, 'table'); coarseAt.push([x, z])
    }
    // A small area beside a tent or a path gets only a few lattice cells, and all of them can fall in the keep-clear
    // (UAT 2026-12-21 R36b: 43 m² of open ground placed 0 of 3). When the lattice places fewer than asked, the area is
    // searched again on a fine step, each table a table's width and a way (keep_clear, at least TABLE_GAP) from the
    // next; the search that places more is kept (the lattice on a tie, so a set whose tables all fit is unchanged).
    let at = coarseAt, fineFree = 0, fineCells = 0
    if (!prototype && coarseAt.length < want) {
      const fineAt: [number, number][] = [], fgrid = new G.FootGrid(8)
      const step = Math.max(TABLE_STEP, Math.sqrt(Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]) / 4e5))
      const apart = TABLE_HW + Math.max(clear, TABLE_GAP)
      for (let z = b[1] + step / 2; z < b[3]; z += step) for (let x = b[0] + step / 2; x < b[2]; x += step) {
        if ((++nCell & 1023) === 0) yield
        const why = whyNot(x, z)
        if (why === 'outside') continue
        fineCells++
        if (why) continue
        fineFree++
        if (fineAt.length >= want || fgrid.hit(x, z, apart) || !G.inBox(siteBox, x, z)) continue
        fgrid.add({ cx: x, cz: z, hw: TABLE_HW, hd: TABLE_HD, yaw: 0 }, 'table'); fineAt.push([x, z])
      }
      if (fineAt.length > coarseAt.length) at = fineAt
    }
    for (const [x, z] of at) { P.push(x, 0, z, 0); if (!boxes) K.table(P); P.pop(); tablePlaces.push({ x, z, seats: it.seats ?? 4 }) }
    const got = at.length
    for (const t of tablePlaces) grid.add({ cx: t.x, cz: t.z, hw: TABLE_HW, hd: TABLE_HD, yaw: 0 }, 'table')
    const clearArea = fineCells ? area * fineFree / fineCells : cells ? area * freeCells / cells : 0
    if (got < want) issue('rule_unsatisfiable', it.id || 'tables', `${Q(it.id || 'tables')}: placed ${got} of ${want} tables. ${want} at 1 per ${per} m² need ${want * per} m²; the area is ${Math.round(area)} m², ${Math.round(clearArea)} m² of it ${clear} m clear of paths and structures`, { placed: got, wanted: want, need_m2: want * per, area_m2: Math.round(area), clear_m2: Math.round(clearArea), fix: 'A bigger area, or fewer tables', rejected: rej })
    items.set(it.id || 'tables', { id: it.id || 'tables', kind: 'table_rule', it, placed: got, wanted: want })
  }
  const spot = (x: Json, z: Json, face: Json, kind: Json, extra?: Json) => spots.push({ x, z, face, kind, appear: 0, ...extra })
  const free = (x: Json, z: Json) => G.inBox(siteBox, x, z) && !solidAt(x, z, 0.35) && !inCamCone(x, z) && !inSweep(x, z) && !wet?.(x, z, 0.2)
  const fillZone = function* (it: Json, poly: Json, n: Json, dens: Json, face: Json, mood: Json) {
    const b = G.polyBounds(poly); let freeN = 0, sweepN = 0; const S = 600; const hitBy = new Set()
    for (let i = 0; i < S; i++) { const x = b[0] + R() * (b[2] - b[0]), z = b[1] + R() * (b[3] - b[1]); if (!G.inPoly(poly, x, z)) continue; const sw = inSweep(x, z); if (sw) { sweepN++; hitBy.add(sw.id) } else if (free(x, z) && !(it.keep_paths_clear && onPath(x, z))) freeN++ }
    const boxA = (b[2] - b[0]) * (b[3] - b[1]), freeA = freeN / S * boxA
    // rides: the part of the zone a ride sweeps through is kept clear, and said so
    if (sweepN && n) { const moved = Math.round(n * sweepN / Math.max(1, sweepN + freeN)); issue('motion_envelope', it.id, `${Q(it.id)} reaches into the sweep of ${[...hitBy].map(Q).join(' and ')}: ${Math.round(sweepN / S * boxA)} m² kept clear; ${moved} people stand elsewhere in the zone instead`, { ids: [it.id, ...hitBy], people: moved, fix: 'Fence the ride, or redraw the zone' }) }
    const cap = Math.floor(freeA * dens)
    // The free ground is what is left of the zone once the structures, tables and paths in it are taken. Said as the
    // zone's own size, a 14 × 8 m bench area read as "23 m²", as if it had been made that small (UAT 2026-12-21).
    const zoneA = G.polyArea(poly), taken = !prototype && zoneA - freeA > zoneA * 0.1
    const size = it.zone?.poly ? '' : `${+(it.zone.w as number).toFixed(1)} × ${+(it.zone.d as number).toFixed(1)} m, `
    const ground = taken ? `the ${Math.round(freeA)} m² left free in its area (${size}${Math.round(zoneA)} m²; the rest is taken by what stands in it, paths or cameras' views)` : `${Math.round(freeA)} m²`
    if (n > cap) issue('crowd_density', it.id, freeA < 1 ? `${Q(it.id)} has no area to stand in (${Math.round(freeA)} m²): left out ${n} people` : `${Q(it.id)}: ${n} people on ${ground} is ${(n / freeA).toFixed(1)} per m² (limit ${dens}): placed ${cap}, left out ${n - cap}`, { placed: cap, wanted: n, left_out: n - cap, ...(prototype ? {} : { area_m2: Math.round(zoneA), clear_m2: Math.round(freeA) }), fix: taken ? 'A bigger zone, fewer people, or clear what stands in it' : 'A bigger zone, or fewer people' })
    n = Math.min(n, cap); let got = 0, tries = 0
    while (got < n && tries++ < n * 30) {
      if ((tries & 1023) === 0) yield
      const x = b[0] + R() * (b[2] - b[0]), z = b[1] + R() * (b[3] - b[1])
      if (!G.inPoly(poly, x, z) || !free(x, z) || (it.keep_paths_clear && onPath(x, z))) continue
      spot(x, z, face ? G.yawToward(face[0] - x, face[1] - z) + (R() - 0.5) * 0.5 : R() * G.TAU, mood || 'stand'); got++
    }
    return got
  }
  const queueAt = (recs: Json, total: Json, lenRange?: Json) => {
    let got = 0; const nC = recs.reduce((a: Json, r: Json) => a + r.counters.length, 0), per = total != null ? Math.ceil(total / Math.max(1, nC)) : null   // n: 0 is nobody, not 'pick a length'
    for (const r of recs) for (const c of r.counters) {
      const L = per ?? Math.round(lenRange[0] + R() * (lenRange[1] - lenRange[0]))   // len [0, 0] is no one
      // a snake: lanes of 10, 1 m apart, so a long queue doesn't run off across the site
      for (let i = 0; i < L && (total == null || got < total); i++) {
        const lane = Math.floor(i / 10), j = lane % 2 ? 9 - (i % 10) : i % 10, fx = Math.sin(c.yaw), fz = Math.cos(c.yaw)
        const x = c.x + fx * (0.8 + j * 0.75) + fz * lane * 1.0 + (R() - 0.5) * 0.15, z = c.z + fz * (0.8 + j * 0.75) - fx * lane * 1.0
        if (!free(x, z)) break; spot(x, z, c.yaw + Math.PI, 'queue'); got++
      }
    }
    return got
  }
  for (const it of all) {
    yield; stage('rules: ' + (it.id || it.kind)); streamOf(it)
    const s0 = spots.length
    try {
    if (it.kind === 'crowd_zone') {
      const poly = G.zonePoly(it.zone), b = G.polyBounds(poly), dens = it.density_max ?? 4, face = it.face ? (Array.isArray(it.face) ? it.face : centreOf(it.face)) : null
      const n = it.n ?? 0; let got = 0
      if (it.queue) got += queueAt([...items.values()].filter((r) => r.counters?.some((c: Json) => c.x > b[0] - 5 && c.x < b[2] + 5 && c.z > b[1] - 5 && c.z < b[3] + 5)), Math.round(n * 0.25))
      if (it.seated) for (const t of tablePlaces) { if (!G.inPoly(poly, t.x, t.z)) continue; for (let s = 0; s < t.seats && got < n; s++) { const side = s % 2 ? 1 : -1; spot(t.x + (Math.floor(s / 2) - 0.5) * 0.9, t.z + side * 0.62, side > 0 ? Math.PI : 0, 'seated'); got++ } }
      // and on the sofas, armchairs and lounge sets in it (features/set-kit-more.clan): each seat a person
      if (it.seated) for (const r of items.values()) if (r.seats) for (const c of r.seats) { if (got >= n) break; if (G.inPoly(poly, c.x, c.z)) { spot(c.x, c.z, c.face, 'seated'); got++ } }
      got += yield* fillZone(it, poly, Math.max(0, n - got), dens, face, it.mood)
      items.set(it.id, { id: it.id, kind: 'crowd_zone', it, placed: got, wanted: n })
    }
    if (it.kind === 'queue') {
      const recs = [...items.values()].filter((r) => r.counters && (!it.for || r.group === it.for || r.id === it.for))
      const got = queueAt(recs, it.n, [it.len?.[0] ?? 3, it.len?.[1] ?? 8]); items.set(`queue:${it.id || it.for}`, { id: it.id || `queue_${it.for}`, kind: 'queue', placed: got, wanted: it.n })
    }
    if (it.kind === 'walk') {
      const p = pathOf(it.along, it.id || 'walk'); if (!p) continue; const L = p.S[p.S.length - 1].s; let got = 0, tries = 0
      while (got < it.n && tries++ < it.n * 10) {
        if ((tries & 127) === 0) yield
        const q = G.atLength(p.S, R() * L), o = (R() - 0.5) * p.width * 0.7, x = q.x - q.tz * o, z = q.z + q.tx * o; if (!free(x, z)) continue
        const dir = R() < 0.5 ? 1 : -1, dx = q.tx * dir, dz = q.tz * dir
        // walkers go straight, so on a bend the walk is cut short before it would leave the path
        let len = 6 + R() * 10
        const inside = (l: Json) => { for (let k = 1; k <= 8; k++) { const px = x + dx * l * k / 8, pz = z + dz * l * k / 8; if (G.nearestOnPath(p.S, px, pz).d > p.width / 2 - 0.3) return false } return true }
        while (len > 0.5 && !inside(len)) len *= 0.7
        if (len <= 0.5) len = 0
        spot(x, z, G.yawToward(dx, dz), len ? 'walk' : 'stand', { dx, dz, len }); got++
      }
      const key = `walk:${it.id || it.along}`; const wr = items.get(key) || items.set(key, { id: it.id || key, kind: 'walk', placed: 0, wanted: 0 }).get(key); wr.placed += got; wr.wanted += it.n
    }
    if (it.kind === 'seated') for (const t of tablePlaces) for (let s = 0; s < t.seats; s++) { const side = s % 2 ? 1 : -1; spot(t.x + (Math.floor(s / 2) - 0.5) * 0.9, t.z + side * 0.62, side > 0 ? Math.PI : 0, 'seated') }
    } finally { if (it.id && spots.length > s0) spotsOf.set(it.id, [s0, spots.length]) }
  }
}
