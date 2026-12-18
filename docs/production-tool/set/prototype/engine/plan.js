// The plan compiler. A plan says WHAT (a 26 m stage facing the crowd, 20 shops along the street, tables near
// food at 1 per 15 m²); the compiler works out HOW (positions, rotations, counts) and checks the result.
// Output: parts (for batch.js), crowd spots (for crowd.js), paths, footprints, and issues — each issue is
// { check, id, ids?, msg, fix?, level: 'error' | 'warn' | 'info' }.
import * as G from './geom.js'
import { Parts } from './batch.js'
import * as K from './prefabs.js'

const DIR = { south: 0, north: Math.PI, east: Math.PI / 2, west: -Math.PI / 2 }
const SIZE_KEYS = ['w', 'd', 'h', 'span', 'r', 'n', 'rows', 'cols', 'width', 'storeys', 'gondolas', 'a', 'thick', 'hub_h', 'arm', 'pivot_h', 'per_m2', 'count', 'every', 'panel']
const LEVEL = {
  invalid_size: 'error', unknown_kind: 'error', dup_id: 'error', unknown_ref: 'error', relation_cycle: 'error', invalid_camera: 'error', pinned_moved: 'error', stale_proposal: 'error',
  overlap: 'warn', out_of_site: 'warn', blocked_path: 'warn', entrance_blocked: 'warn', fire_lane: 'warn', crowd_density: 'warn', motion_envelope: 'warn', low_clearance: 'warn',
  camera_inside: 'warn', camera_occluded: 'warn', near_clip: 'warn', camera_path_collides: 'warn', rule_unsatisfiable: 'warn',
  artwork_cut: 'warn', text_overflow: 'warn', font_missing: 'warn', artwork_distorted: 'warn', artwork_lowres: 'warn', artwork_empty: 'warn', sign_empty: 'warn',
  artwork_small: 'info', slot_skipped: 'info', budget_calls: 'warn', budget_tris: 'warn',
}
const RULE_KINDS = ['path', 'crowd_zone', 'queue', 'walk', 'seated', 'table_rule', 'tree_scatter']
const GEN_KINDS = ['stall_grid', 'shop_row', 'stall_row', 'row', 'pole_row', 'fence', 'banner_row', 'bunting']
export const KNOWN_KINDS = new Set([...Object.keys(K.STRUCTURES), ...RULE_KINDS, ...GEN_KINDS])
const FIRE_LANE = 4, LANE_RUN = 6, CAM_CLEAR = 1.6, SWEEP_MARGIN = 0.5, BUNTING_CLEAR = 4

export function compile(plan, { atlas, mode = 'full', images = {}, seed = 7 } = {}) {
  const T0 = performance.now(), R = G.rng(seed), P = new Parts(), issues = [], items = new Map(), paths = new Map(), spots = []
  const issue = (check, id, msg, extra = {}) => issues.push({ check, id, msg, level: LEVEL[check] || 'warn', ...extra })
  const site = plan.site, siteBox = { cx: 0, cz: 0, hw: site.w / 2, hd: site.d / 2, yaw: 0 }, siteMax = Math.max(site.w, site.d)
  const grid = new G.FootGrid(8)
  const boxes = mode !== 'full'
  const allowed = new Set(); const allow = (a, b) => { allowed.add(a + '|' + b); allowed.add(b + '|' + a) }

  // ── 0. one pass of validation: duplicate ids, unknown kinds, sizes that aren't sizes ──
  const seen = new Map(), all = []
  const valid = (it) => {
    const who = it.id || it.kind
    for (const k of SIZE_KEYS) if (k in it && !(Number.isFinite(it[k]) && it[k] > 0)) { issue('invalid_size', who, `${who}: ${k} = ${it[k]} must be a number above 0`, { fix: 'Give it a real size' }); return false }
    for (const k of ['stall', 'size']) if (it[k] && !it[k].every((v) => Number.isFinite(v) && v > 0)) { issue('invalid_size', who, `${who}: ${k} must be positive numbers`); return false }
    if (it.at && !(it.at.length === 2 && it.at.every(Number.isFinite))) { issue('invalid_size', who, `${who}: its position is not a number`); return false }
    if ('yaw' in it && !Number.isFinite(it.yaw)) { issue('invalid_size', who, `${who}: its rotation is not a number`); return false }
    const big = Math.max(it.w || 0, it.d || 0, it.span || 0, (it.r || 0) * 2)
    if (big > siteMax * 1.5) { issue('invalid_size', who, `${who}: ${big.toExponential(1)} m is bigger than the ${site.w} × ${site.d} m site`, { fix: 'Check the units' }); issue('out_of_site', who, `${who} can't fit on the site`); return false }
    const z = it.zone; if (z?.poly) {
      if (!z.poly.every((p) => p.length === 2 && p.every(Number.isFinite))) { issue('invalid_size', who, `${who}: a corner of its area is not a number`); return false }
      if (!G.simplePoly(z.poly)) { issue('invalid_size', who, `${who}: its area's edges cross each other`, { fix: 'Redraw the area' }); return false }
    }
    return true
  }
  for (const raw of plan.items || []) {
    if (raw.id && seen.has(raw.id)) { const n = seen.get(raw.id) + 1; seen.set(raw.id, n); issue('dup_id', `${raw.id}#${n}`, `Two items are called "${raw.id}": the second is left out`, { fix: 'Rename one' }); continue }
    if (raw.id) seen.set(raw.id, 1)
    if (!KNOWN_KINDS.has(raw.kind)) { issue('unknown_kind', raw.id || String(raw.kind), `${raw.id || 'An item'}: there is no kit piece "${raw.kind}"`, { fix: `Use one of: ${Object.keys(K.STRUCTURES).join(', ')}` }); continue }
    if (!valid(raw)) continue
    const it = { ...raw }; if (Number.isFinite(it.yaw)) it.yaw = ((it.yaw % 360) + 360) % 360
    all.push(it)
  }
  const byId = new Map(all.filter((x) => x.id).map((x) => [x.id, x]))

  // ── 1. paths (other items refer to them) ──
  for (const it of all.filter((x) => x.kind === 'path')) {
    let pts = it.shape ? G.shapePoints(it) : (it.points || [])
    pts = pts.filter((p, i) => i === 0 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > 1e-6)   // drop repeated points
    if (pts.length < 2) { issue('invalid_size', it.id, `Path ${it.id} has no length (its points are all the same)`, { fix: 'Give it two different points' }); continue }
    const loop = it.loop || it.shape === 'circle' || it.shape === 'lemniscate'
    const p = { id: it.id, width: it.width || 6, S: G.samplePath(pts, { curve: it.curve, loop }), pts: loop ? [...pts, pts[0]] : pts, it }
    if (!pts.every(([x, z]) => G.inBox(siteBox, x, z, 0.01))) issue('out_of_site', it.id, `Path ${it.id} leaves the site`, { fix: 'Bring its points inside' })
    paths.set(it.id, p)
  }

  // ── placement helpers ──
  const pathOf = (ref, who) => { const p = paths.get(ref); if (!p) issue('unknown_ref', who, `${who} refers to path "${ref}", which is not in the plan`); return p }
  const nearestPath = (x, z) => { let best = null; for (const p of paths.values()) { const n = G.nearestOnPath(p.S, x, z); if (!best || n.d < best.n.d) best = { p, n } } return best }
  const resolveYaw = (it, x, z) => {
    if (Number.isFinite(it.yaw)) return it.yaw * Math.PI / 180
    const f = it.face
    if (typeof f === 'string' && f in DIR) return DIR[f]
    if (f === 'path' || f?.path) { const np = f?.path ? { n: G.nearestOnPath(pathOf(f.path, it.id)?.S || [], x, z) } : nearestPath(x, z); if (np?.n?.x != null) return G.yawToward(np.n.x - x, np.n.z - z) }
    if (f?.toward) { const t = Array.isArray(f.toward) ? f.toward : centreOf(f.toward); if (t) return G.yawToward(t[0] - x, t[1] - z) }
    return 0
  }
  const centreOf = (id) => { const t = items.get(id) || byId.get(id); return t ? (t.pos ? [t.pos.x, t.pos.z] : t.at) : null }
  const worldFoot = (f, x, z, yaw) => { const [ox, oz] = G.rot(f.x, f.z, yaw); return { cx: x + ox, cz: z + oz, hw: f.hw, hd: f.hd, yaw } }
  const fitOf = (a) => ({ fill: 'cover', cover: 'cover', contain: 'contain', stretch: 'stretch', tile: 'tile' }[a?.fit] || a?.fit)
  const imageArt = (a, w, h, id) => {
    const src = images[a.image]; if (!src) { issue('unknown_ref', a.owner || id, `${a.owner || id}: no image "${a.image}"`); return null }
    return atlas.image(id, src, w, h, { fit: fitOf(a), safe: a.safe, key: a.image, owner: a.owner })
  }
  const art = (it, slot, w, h, id) => {
    const a = it.art?.[slot]; if (!a || !atlas) return null
    if (a.tiles) return null
    if (a.image) return imageArt(a, w, h, `${id}.${slot}`)
    // a can's label goes all the way round: repeat the text so one copy faces each third of the circle
    return atlas.text(`${id}.${slot}`, w, h, it.kind === 'giant_can' && slot === 'label' ? { copies: 3, ...a } : a)
  }

  /** Place one structure: run its prefab (or its box, in phase 1), record its footprint, solids and anchors. */
  function placeStructure(it, x, z, yaw, extra = {}) {
    const fn = K.STRUCTURES[it.kind]; const id = it.id, y0 = extra.y0 ?? 0
    const dry = new Parts(); dry.sid = id; const info0 = fn(dry, it, null)
    const artFor = {}; for (const [slot, wh] of Object.entries(info0.surfaces || {})) if (wh) artFor[slot] = art(it, slot, wh[0], wh[1], id)
    if (it.art?.face?.tiles && atlas) { const n = it.art.face.tiles.length, [w, h] = info0.surfaces.face; artFor.tiles = it.art.face.tiles.map((a, i) => a && imageArt(a, w / n * 0.96, h * 0.9, `${id}.tile${i}`)) }
    P.sid = id; P.push(x, y0, z, yaw)
    let info
    if (boxes) { info = info0; for (const f of info.foots) P.box(f.hw * 2, info.over ? 0.6 : info.h, f.hd * 2, f.x, (info.over ? 0.6 : info.h) / 2, f.z, 'matte', it.tint ?? 0xd8d0c2) }
    else info = fn(P, it, artFor)
    P.pop()
    const rec = { id, kind: it.kind, it, pos: { x, z, yaw, y: y0 }, h: info.h, y0, foots: info.foots.map((f) => worldFoot(f, x, z, yaw)), info, pinned: !!it.pinned, ...extra }
    rec.solids = (info.solids || info.foots.map((f) => ({ ...f, y0: 0, y1: info.h }))).map((s) => ({ ...worldFoot(s, x, z, yaw), y0: y0 + s.y0, y1: y0 + s.y1 }))
    if (it.closed) rec.closed = true
    if (info.opening) { const [ox, oz] = G.rot(info.opening.x, info.opening.z, yaw); rec.opening = { x: x + ox, z: z + oz, width: info.opening.width, yaw } }
    if (info.counters) rec.counters = info.counters.map((c) => { const [ox, oz] = G.rot(c.x, c.z, yaw); return { x: x + ox, z: z + oz, yaw: yaw + (c.face || 0) } })
    if (it.boarding) rec.counters = [{ x: it.boarding[0], z: it.boarding[1], yaw: G.yawToward(it.boarding[0] - x, it.boarding[1] - z) }]
    items.set(id, rec); for (const f of rec.foots) grid.add(f, id)
    return rec
  }
  const anchorOf = (ref) => {
    const [hid, slot] = String(ref).split('.'); const host = items.get(hid); if (!host) return null
    const a = host.info.anchors?.[slot] || { x: 0, z: slot === 'back' ? -(host.info.foots[0]?.hd || 0) : slot === 'front' ? host.info.foots[0]?.hd || 0 : 0, y: slot === 'roof' ? host.h : 0 }
    const [ox, oz] = G.rot(a.x, a.z, host.pos.yaw); return { host, x: host.pos.x + ox, z: host.pos.z + oz, y: host.y0 + a.y, yaw: host.pos.yaw }
  }

  // ── 2. structures and generators. Relations (on, attach, hang, east_of…) are placed after their hosts. ──
  const relOf = (it) => it.on || it.attach || it.hang || (it.rel && Object.values(it.rel).find((v) => typeof v === 'string'))
  const hostId = (it) => relOf(it) && String(relOf(it)).split('.')[0]
  // relation cycles: k1 east_of k2, k2 east_of k1 → neither can be placed
  const cyc = new Set()
  for (const it of all) {
    const path = []; let cur = it
    while (cur && hostId(cur) && !path.includes(cur.id)) { path.push(cur.id); cur = byId.get(hostId(cur)) }
    if (cur && path.includes(cur.id)) { const loop = path.slice(path.indexOf(cur.id)); if (!loop.some((x) => cyc.has(x))) { loop.forEach((x) => cyc.add(x)); issue('relation_cycle', loop[0], `${loop.join(' and ')} are placed relative to each other in a circle, so none can be placed`, { ids: loop, fix: `Give ${loop[0]} a position` }) } }
  }
  let auto = 0
  const order = all.filter((it) => !RULE_KINDS.includes(it.kind) && !cyc.has(it.id))
  const deferred = order.filter((it) => hostId(it) && !it.at)
  // explicit structures first, then generators (rows and grids fill around what's already placed), then relations
  const explicit = order.filter((x) => !deferred.includes(x) && K.STRUCTURES[x.kind]), gens = order.filter((x) => !deferred.includes(x) && !K.STRUCTURES[x.kind])
  for (const it of [...explicit, ...gens, ...deferred]) {
    it.id ||= `${it.kind}_${++auto}`
    const host = hostId(it); if (host) { if (!byId.has(host)) { issue('unknown_ref', it.id, `${it.id} is placed relative to "${host}", which is not in the plan`); continue } allow(it.id, host) }
    if (K.STRUCTURES[it.kind]) {
      let at = it.at, yaw = null, y0 = 0
      if (it.on) { const hr = items.get(hostId(it)); if (hr) { y0 = hr.y0 + hr.h; if (!at) { at = [hr.pos.x, hr.pos.z]; yaw = hr.pos.yaw } } }
      else if (!at && (it.attach || it.hang)) { const a = anchorOf(it.attach || it.hang); if (a) { const [ox, oz] = G.rot(it.x_off || 0, 0, a.yaw); at = [a.x + ox, a.z + oz]; yaw = a.yaw; if (it.hang) y0 = a.y; else if (it.kind === 'led_wall' && it.lift == null) it.lift = a.host.info.anchors?.front?.y ?? 0 } }
      else if (!at && it.rel) { const [dir, ref] = Object.entries(it.rel).find(([, v]) => typeof v === 'string'); const t = items.get(ref); if (t) { const gap = it.rel.gap_m ?? 2, dry = K.STRUCTURES[it.kind](new Parts(), it, null).foots[0]; const tb = G.footBounds(t.foots[0]); at = { east_of: [tb[2] + gap + dry.hw, t.pos.z], west_of: [tb[0] - gap - dry.hw, t.pos.z], south_of: [t.pos.x, tb[3] + gap + dry.hd], north_of: [t.pos.x, tb[1] - gap - dry.hd] }[dir] } }
      if (!at) { issue('invalid_size', it.id, `${it.id} has no position`, { fix: 'Place it' }); continue }
      placeStructure(it, at[0], at[1], yaw ?? resolveYaw(it, at[0], at[1]), { y0 })
    } else if (it.kind === 'stall_grid') stallGrid(it)
    else if (it.kind === 'shop_row') alongRow(it, 'shop')
    else if (it.kind === 'stall_row') alongRow(it, 'stall')
    else if (it.kind === 'row') lineRow(it)
    else if (it.kind === 'pole_row') poleRow(it)
    else if (it.kind === 'fence') fence(it)
    else if (it.kind === 'banner_row') bannerRow(it)
    else if (it.kind === 'bunting') bunting(it)
  }

  function stallGrid(it) {
    const [sw, sd] = it.stall || [4, 3], cols = it.cols || 6, rows = it.rows || 2, pitch = it.pitch || sw + 1.5, aisle = it.aisle || 6, back = it.back ?? 1
    const yaw0 = resolveYaw(it, it.at[0], it.at[1]); const names = it.names || []
    const zs = []; let z = 0
    for (let r = 0; r < rows; r++) { zs.push(z); z += r % 2 === 0 ? sd + aisle : sd + back }
    const off = (zs[zs.length - 1]) / 2; let k = 0
    for (let r = 0; r < rows; r++) {
      const lz = zs[r] - off
      if (r % 2 === 0 && r + 1 < rows) {
        const az = lz + sd / 2 + aisle / 2, L = cols * pitch / 2 + 2
        const pts = [[-L, az], [L, az]].map(([x, zz]) => { const [ox, oz] = G.rot(x, zz, yaw0); return [it.at[0] + ox, it.at[1] + oz] })
        const pid = `${it.id}:aisle${r / 2}`; paths.set(pid, { id: pid, width: aisle, S: G.samplePath(pts), pts, it: { id: pid, kind: 'path', aisle: true, group: it.id } })
      }
      for (let c = 0; c < cols; c++, k++) {
        const lx = (c - (cols - 1) / 2) * pitch; const [ox, oz] = G.rot(lx, lz, yaw0); const x = it.at[0] + ox, zz = it.at[1] + oz
        const ap = paths.get(`${it.id}:aisle${Math.floor(r / 2)}`)
        const yaw = ap ? (() => { const n = G.nearestOnPath(ap.S, x, zz); return G.yawToward(n.x - x, n.z - zz) })() : yaw0 + (r % 2 ? Math.PI : 0)
        const name = names.length ? names[k % names.length] : `Stall ${k + 1}`
        placeStructure({ kind: 'stall', id: `${it.id}/${k}`, w: sw, d: sd, h: it.h, color: it.color, flags: it.flags, art: it.sign ? { fascia: { ...it.sign, text: name } } : undefined }, x, zz, yaw, { group: it.id })
      }
    }
    items.set(it.id, { id: it.id, kind: 'stall_grid', group: true, pos: { x: it.at[0], z: it.at[1], yaw: yaw0 }, it })
  }
  /** Shops or stalls along a path. Checks frontage first; skips slots that would sit on any path (its own
   *  included, where it loops or crosses itself) or on an earlier slot, and says how many it placed. */
  function alongRow(it, piece) {
    const p = pathOf(it.along, it.id); if (!p) return
    const [w, d] = it.size || (piece === 'shop' ? [7, 6] : [4, 3]), L = p.S[p.S.length - 1].s
    const from = it.from ?? 0, to = it.to != null ? (it.to < 0 ? L + it.to : Math.min(it.to, L)) : L, avail = to - from
    const sides = it.side === 'left' ? [1] : it.side === 'right' ? [-1] : [1, -1]
    const gap = it.gap ?? (it.n ? 0 : 1.5)
    let n = it.n || Math.floor((avail + gap) / (w + gap)) * sides.length
    let per = Math.ceil(n / sides.length)
    const need = per * w + (per - 1) * gap
    if (need > avail + 0.01) {
      const fit = Math.floor((avail + gap) / (w + gap))
      issue('rule_unsatisfiable', it.id, `${it.id}: ${per} per row need ${need.toFixed(0)} m of frontage; path ${p.id} gives ${avail.toFixed(0)} m. Placed ${fit * sides.length} of ${n}`, { need_m: need, have_m: avail, placed: fit * sides.length, wanted: n, fix: `Fewer per row (${fit}), a third row, or a longer path` })
      per = fit; n = fit * sides.length
    }
    const step = avail / per; let k = 0, placed = 0; const skipped = []; const mine = []
    const names = it.names || []
    for (let i = 0; i < per; i++) for (const side of sides) {
      if (k >= n) break
      const id = `${it.id}/${k}`
      const q = G.atLength(p.S, from + step * (i + 0.5)); const nx = -q.tz * side, nz = q.tx * side
      const o = p.width / 2 + (it.setback ?? 1) + d / 2; const x = q.x + nx * o, z = q.z + nz * o
      const yaw = G.yawToward(q.x - x, q.z - z)
      const foot = { cx: x, cz: z, hw: w / 2, hd: d / 2, yaw }
      const onPath = [...paths.values()].find((pp) => G.distToPolyline(pp.pts, x, z) < pp.width / 2 + Math.hypot(w, d) / 2 && pp.S.some((s) => G.distToBox(foot, s.x, s.z) < pp.width / 2 - 0.05))
      const onSlot = mine.find((f) => G.overlapDepth(f, foot) > 0.05)
      const onThing = grid.near(x, z, Math.hypot(w, d) / 2).find((e) => G.overlapDepth(e.f, foot) > 0.05)
      if (it.avoid_paths !== false && (onPath || onSlot || onThing)) { skipped.push(id); issue('slot_skipped', id, `${id} skipped: it would sit on ${onPath ? `path ${onPath.id}` : onSlot ? 'the slot before it' : onThing.tag}`); k++; continue }
      const name = names.length ? names[k % names.length] : `${piece === 'shop' ? 'Pop-up' : 'Stall'} ${String(k + 1).padStart(2, '0')}`
      placeStructure({ kind: piece, id, w, d, h: it.h, storeys: it.storeys, flags: it.flags, color: it.colors ? it.colors[k % it.colors.length] : undefined, awning: it.awnings ? it.awnings[k % it.awnings.length] : undefined, art: it.sign ? { fascia: { ...it.sign, text: name } } : undefined }, x, z, yaw, { group: it.id, along: p.id, slotS: from + step * (i + 0.5) })
      mine.push(foot); placed++; k++
    }
    items.set(it.id, { id: it.id, kind: it.kind, group: true, it, placed, skipped, wanted: it.n || n })
  }
  /** n pieces on a straight line from → to, facing one way (a row of stalls, a shop terrace). */
  function lineRow(it) {
    const [ax, az] = it.from, [bx, bz] = it.to, n = it.n || 2, [w, d] = it.size || [4, 3], yaw = resolveYaw(it, (ax + bx) / 2, (az + bz) / 2)
    for (let k = 0; k < n; k++) { const t = (k + 0.5) / n; placeStructure({ kind: it.piece || 'stall', id: `${it.id}/${k}`, w, d, h: it.h, storeys: it.storeys }, ax + (bx - ax) * t, az + (bz - az) * t, yaw, { group: it.id }) }
    items.set(it.id, { id: it.id, kind: 'row', group: true, it })
  }
  function poleRow(it) {
    const guide = it.along ? pathOf(it.along, it.id) : it.points ? { width: 0, S: G.samplePath(it.points), pts: it.points } : null; if (!guide) return
    const L = guide.S[guide.S.length - 1].s; P.sid = it.id
    const ss = it.n ? Array.from({ length: it.n }, (_, i) => it.n === 1 ? L / 2 : L * i / (it.n - 1)) : Array.from({ length: Math.floor(L / (it.every || 10)) }, (_, i) => (it.every || 10) * (i + 0.5))
    const c = G.polyBounds(guide.pts), mid = [(c[0] + c[2]) / 2, (c[1] + c[3]) / 2]
    let i = 0; const list = []
    for (const s of ss) for (const side0 of it.side === 'both' ? [1, -1] : [1]) {
      const q = G.atLength(guide.S, s), o = guide.width / 2 + (it.offset ?? (it.points ? 0 : 1))
      let side = side0; if (it.side === 'outer') { const nx = -q.tz, nz = q.tx; side = (nx * (q.x - mid[0]) + nz * (q.z - mid[1])) > 0 ? 1 : -1 }
      const x = q.x - q.tz * side * o, z = q.z + q.tx * side * o
      if (!it.points && grid.hit(x, z, 0.5)) continue
      const h = it.h || 6, yaw = Number.isFinite(it.yaw) ? it.yaw * Math.PI / 180 : typeof it.face === 'string' ? resolveYaw(it, x, z) : 0
      P.push(x, 0, z, yaw); boxes ? P.box(0.2, h, 0.2, 0, h / 2, 0, 'matte', 0x777777) : K.pole(P, h, !it.banner && !it.flag)
      if (it.banner && !boxes) {
        const a = it.art?.[i], bw = it.banner.w, bh = it.banner.h
        const cell = a && atlas ? (a.image ? imageArt({ fit: it.banner.fit, ...a }, bw, bh, `${it.id}[${i}]`) : atlas.text(`${it.id}[${i}]`, bw, bh, a)) : null
        P.plane(bw, bh, 0, h - bh / 2 - 0.3, 0.12, 'surface', cell ? 0xffffff : 0xdddddd, cell)
      }
      if (it.flag && !boxes) K.flag(P, h, it.flag.w || 1.2, it.flag.h || 0.8, (it.flag.colors || [0xE41E2B, 0xffffff])[i % (it.flag.colors?.length || 2)])
      P.pop(); list.push({ x, z }); i++
    }
    items.set(it.id, { id: it.id, kind: 'pole_row', it, poles: list })
  }
  function fence(it) {
    P.sid = it.id || 'fence'; const pts = it.loop ? [...it.points, it.points[0]] : it.points, panel = it.panel || 2.5, thick = it.thick || 0.1
    const gaps = (it.gaps || []).map((g) => g.item ? (() => { const r = items.get(g.item); return r?.opening ? { at: [r.opening.x, r.opening.z], width: r.opening.width + 2 } : null })() : g).filter(Boolean)
    const wrapImgs = it.wrap?.images, wrapH = it.wrap?.h || 0.75, wrapText = !boxes && atlas && it.wrap && !wrapImgs ? atlas.text(`${it.id}.wrap`, panel - 0.05, wrapH, it.wrap) : null
    let n = 0; const panels = []
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, az] = pts[i], [bx, bz] = pts[i + 1], L = Math.hypot(bx - ax, bz - az), k = Math.max(1, Math.round(L / panel)), yaw = Math.atan2(bx - ax, bz - az) - Math.PI / 2
      for (let j = 0; j < k; j++) {
        const t = (j + 0.5) / k, x = ax + (bx - ax) * t, z = az + (bz - az) * t
        if (gaps.some((g) => Math.hypot(x - g.at[0], z - g.at[1]) < g.width / 2)) continue
        let art = wrapText
        if (wrapImgs && atlas && !boxes) { const a = wrapImgs[n % wrapImgs.length]; art = a && imageArt(a, L / k - 0.05, wrapH, `${it.id}.wrap${n}`) }
        P.push(x, 0, z, yaw); if (boxes) P.box(L / k, 1.1, 0.06, 0, 0.55, 0, 'matte', 0xb7bcc2); else K.fencePanel(P, L / k, art, wrapH); P.pop(); n++
        panels.push({ cx: x, cz: z, hw: L / k / 2, hd: thick / 2, yaw })
      }
    }
    items.set(it.id, { id: it.id, kind: 'fence', it, panels: n, line: panels })
  }
  /** Banners hung along fences, every so many metres. */
  function bannerRow(it) {
    const cell = !boxes && atlas && it.art ? (it.art.image ? imageArt(it.art, it.w || 3, it.h || 1.2, `${it.id}.art`) : atlas.text(`${it.id}.art`, it.w || 3, it.h || 1.2, it.art)) : null
    P.sid = it.id; let n = 0
    for (const fid of [].concat(it.along)) {
      const f = byId.get(fid); if (!f) { issue('unknown_ref', it.id, `${it.id} hangs on "${fid}", which is not in the plan`); continue }
      const S = G.samplePath(f.loop ? [...f.points, f.points[0]] : f.points), L = S[S.length - 1].s
      for (let s = (it.every || 20) / 2; s < L; s += it.every || 20) { const q = G.atLength(S, s); P.push(q.x, 0, q.z, Math.atan2(q.tx, q.tz) - Math.PI / 2); P.plane(it.w || 3, it.h || 1.2, 0, 0.6 + (it.h || 1.2) / 2, 0.06, 'surface', 0xffffff, cell); P.pop(); n++ }
    }
    items.set(it.id, { id: it.id, kind: 'banner_row', it, banners: n })
  }
  /** Bunting: strings of little flags across a path, from the shops on one side to the other, every so many
   *  metres. Each string hangs from the fronts of the two shops it joins (or from posts) and sags in the middle;
   *  the lowest point has to clear the path by 4 m, or it's flagged. */
  function bunting(it) {
    const p = pathOf(it.along, it.id); if (!p) return; P.sid = it.id
    const L = p.S[p.S.length - 1].s, every = it.every || 8, top = it.h || 5.5, sag = it.sag ?? 0.6, cols = it.colors || [0xE41E2B, 0xffffff, 0xE41E2B, 0x1d1f24]
    const row = it.from_row ? [...items.values()].filter((r) => r.group === it.from_row && r.along === p.id) : []
    let strings = 0, low = Infinity
    for (let s = (it.from ?? 0) + every / 2; s < (it.to ?? L); s += every) {
      const q = G.atLength(p.S, s), nx = -q.tz, nz = q.tx
      // ends: the nearest shop front on each side within 3 m along, else a post at the path edge
      const end = (side) => {
        const r = row.filter((r) => Math.abs(r.slotS - s) < every * 0.6 && ((r.pos.x - q.x) * nx + (r.pos.z - q.z) * nz) * side > 0).sort((a, b) => Math.abs(a.slotS - s) - Math.abs(b.slotS - s))[0]
        const reach = r ? Math.abs((r.pos.x - q.x) * nx + (r.pos.z - q.z) * nz) - (r.it.d || 6) / 2 : p.width / 2 + 0.6
        return { x: q.x + nx * side * reach, z: q.z + nz * side * reach, y: r ? Math.min(top, r.h - 0.3) : top, post: !r }
      }
      const a = end(1), b = end(-1)
      for (const e of [a, b]) if (e.post && !boxes) { P.push(e.x, 0, e.z, 0); K.pole(P, e.y + 0.3, false); P.pop() }
      if (!boxes) K.buntingString(P, [a.x, a.y, a.z], [b.x, b.y, b.z], sag, cols, it.flag || 0.35)
      low = Math.min(low, Math.min(a.y, b.y) - sag - (it.flag || 0.35)); strings++
    }
    if (low < BUNTING_CLEAR) issue('low_clearance', it.id, `${it.id} hangs down to ${low.toFixed(1)} m over path ${p.id}; ${BUNTING_CLEAR} m is needed for vehicles`, { ids: [it.id, p.id], fix: 'Raise it, or less sag' })
    items.set(it.id, { id: it.id, kind: 'bunting', it, strings })
  }

  // ── 3. keep-outs: every eye-level camera has a clear circle and a clear cone in front ──
  const cams = []
  for (const c of plan.cameras || []) {
    const name = c.name || 'camera', ok3 = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)
    if (c.attach) { cams.push({ ...c, attached: true }); continue }
    if (c.plan) { cams.push(c); continue }
    const fov = c.fov ?? 45
    const why = !ok3(c.pos) || !ok3(c.look) ? 'its position or target is not a number' : Math.hypot(c.pos[0] - c.look[0], c.pos[1] - c.look[1], c.pos[2] - c.look[2]) < 1e-6 ? 'it looks at the point it stands on' : !(Number.isFinite(fov) && fov > 0 && fov < 170) && !c.plan ? `its field of view (${fov}°) must be between 0 and 170°` : null
    if (why) { issue('invalid_camera', name, `Camera ${name} can't be used: ${why}`, { fix: 'Fix the camera' }); continue }
    cams.push(c)
  }
  const eyeCams = cams.filter((c) => !c.plan && !c.attached && c.pos[1] < 4)
  const inCamCone = (x, z, reach = 7) => eyeCams.some((c) => {
    // the clear cone is at most 30 % of the way to what the camera looks at: a booth shot keeps its visitors
    const dx = x - c.pos[0], dz = z - c.pos[2], d = Math.hypot(dx, dz); if (d < CAM_CLEAR) return true; if (d > Math.min(reach, 0.3 * Math.hypot(c.look[0] - c.pos[0], c.look[2] - c.pos[2]))) return false
    const lx = c.look[0] - c.pos[0], lz = c.look[2] - c.pos[2], L = Math.hypot(lx, lz) || 1
    return (dx * lx + dz * lz) / (d * L) > Math.cos(((c.fov || 45) * 0.9) * Math.PI / 180)
  })
  const onPath = (x, z, margin = 0) => { for (const p of paths.values()) { const n = G.nearestOnPath(p.S, x, z); if (n.d < p.width / 2 + margin) return p.id } return null }
  const sweeps = [...items.values()].filter((r) => r.info?.sweep)
  const inSweep = (x, z, m = SWEEP_MARGIN) => sweeps.find((r) => r.foots.some((f) => G.inBox(f, x, z, m)))

  // ── 4. rules: trees, tables, crowds ──
  const treeList = []
  const putTree = (x, z, h, r) => { P.push(x, 0, z, R() * 6); K.tree(P, h, [0x46612f, 0x52703a, 0x3d5628][Math.floor(R() * 3)]); P.pop(); grid.add({ cx: x, cz: z, hw: 0.5, hd: 0.5, yaw: 0 }, 'tree'); treeList.push({ x, z, r: r ?? h * 0.36, h, cy: h * 0.68 }) }
  for (const it of all.filter((x) => x.kind === 'tree_scatter')) {
    P.sid = it.id || 'trees'
    if (it.points) { for (const [x, z] of it.points) { const cy = it.crown_y ?? 4.2; putTree(x, z, cy / 0.68, it.crown_r) } continue }
    let placed = 0, tries = 0
    while (placed < (it.n || 100) && tries++ < (it.n || 100) * 30) {
      let x, z
      if (it.ring) { const [cx, cz, r0, r1] = it.ring, a = R() * G.TAU, r = r0 + R() * (r1 - r0); x = cx + Math.cos(a) * r; z = cz + Math.sin(a) * r * (it.squash || 1) }
      else if (it.band) { x = (R() - 0.5) * site.w; z = (R() - 0.5) * site.d; const e = Math.min(site.w / 2 - Math.abs(x), site.d / 2 - Math.abs(z)); if (e < it.band[0] || e > it.band[1]) continue }
      else { const b = G.polyBounds(G.zonePoly(it.zone)); x = b[0] + R() * (b[2] - b[0]); z = b[1] + R() * (b[3] - b[1]); if (!G.inPoly(G.zonePoly(it.zone), x, z)) continue }
      if (grid.hit(x, z, it.keep_clear ?? 3) || onPath(x, z, 2) || inCamCone(x, z, 14)) continue
      putTree(x, z, 5 + R() * 3); placed++
    }
  }
  const tablePlaces = []
  for (const it of all.filter((x) => x.kind === 'table_rule')) {
    const poly = G.zonePoly(it.zone), area = G.polyArea(poly), per = it.per_m2 || 15
    const want = it.count ?? Math.min(it.max ?? Infinity, Math.floor(area / per))
    const b = G.polyBounds(poly), clear = it.keep_clear ?? 1.5; P.sid = it.id || 'tables'; let got = 0; const rej = {}; const tgrid = new G.FootGrid(8); let freeCells = 0, cells = 0
    for (let z = b[1] + 1.5; z < b[3]; z += 3.0) for (let x = b[0] + 1.5; x < b[2]; x += 3.6) {
      const why = !G.inPoly(poly, x, z) ? 'outside' : grid.hit(x, z, clear + 1) ? 'near ' + grid.hit(x, z, clear + 1) : onPath(x, z, clear + 0.4) ? 'path ' + onPath(x, z, clear + 0.4) : inCamCone(x, z) ? 'camera' : null
      if (why !== 'outside') cells++
      if (why) { rej[why] = (rej[why] || 0) + 1; continue }
      freeCells++
      if (got >= want || tgrid.hit(x, z, 0.5)) continue
      P.push(x, 0, z, 0); boxes ? null : K.table(P); P.pop(); tgrid.add({ cx: x, cz: z, hw: 1.1, hd: 0.9, yaw: 0 }, it.id || 'table'); tablePlaces.push({ x, z, seats: it.seats ?? 4 }); got++
    }
    for (const t of tablePlaces) grid.add({ cx: t.x, cz: t.z, hw: 1.1, hd: 0.9, yaw: 0 }, 'table')
    const clearArea = cells ? area * freeCells / cells : 0
    if (got < want) issue('rule_unsatisfiable', it.id || 'tables', `${it.id || 'tables'}: placed ${got} of ${want} tables. ${want} at 1 per ${per} m² need ${want * per} m²; the area is ${Math.round(area)} m², ${Math.round(clearArea)} m² of it ${clear} m clear of paths and structures`, { placed: got, wanted: want, need_m2: want * per, area_m2: Math.round(area), clear_m2: Math.round(clearArea), fix: 'A bigger area, or fewer tables', rejected: rej })
    items.set(it.id || 'tables', { id: it.id || 'tables', kind: 'table_rule', it, placed: got, wanted: want })
  }
  const spot = (x, z, face, kind, extra) => spots.push({ x, z, face, kind, appear: 0, ...extra })
  const free = (x, z) => !grid.hit(x, z, 0.35) && !inCamCone(x, z) && !inSweep(x, z)
  const fillZone = (it, poly, n, dens, face, mood) => {
    const b = G.polyBounds(poly); let freeN = 0, sweepN = 0; const S = 600; const hitBy = new Set()
    for (let i = 0; i < S; i++) { const x = b[0] + R() * (b[2] - b[0]), z = b[1] + R() * (b[3] - b[1]); if (!G.inPoly(poly, x, z)) continue; const sw = inSweep(x, z); if (sw) { sweepN++; hitBy.add(sw.id) } else if (free(x, z) && !(it.keep_paths_clear && onPath(x, z))) freeN++ }
    const boxA = (b[2] - b[0]) * (b[3] - b[1]), freeA = freeN / S * boxA
    // rides: the part of the zone a ride sweeps through is kept clear, and said so
    if (sweepN && n) { const moved = Math.round(n * sweepN / Math.max(1, sweepN + freeN)); issue('motion_envelope', it.id, `${it.id} reaches into the sweep of ${[...hitBy].join(' and ')}: ${Math.round(sweepN / S * boxA)} m² kept clear; ${moved} people stand elsewhere in the zone instead`, { ids: [it.id, ...hitBy], people: moved, fix: 'Fence the ride, or redraw the zone' }) }
    const cap = Math.floor(freeA * dens)
    if (n > cap) issue('crowd_density', it.id, freeA < 1 ? `${it.id} has no area to stand in (${Math.round(freeA)} m²): left out ${n} people` : `${it.id}: ${n} people on ${Math.round(freeA)} m² is ${(n / freeA).toFixed(1)} per m² (limit ${dens}): placed ${cap}, left out ${n - cap}`, { placed: cap, wanted: n, left_out: n - cap, fix: 'A bigger zone, or fewer people' })
    n = Math.min(n, cap); let got = 0, tries = 0
    while (got < n && tries++ < n * 30) {
      const x = b[0] + R() * (b[2] - b[0]), z = b[1] + R() * (b[3] - b[1])
      if (!G.inPoly(poly, x, z) || !free(x, z) || (it.keep_paths_clear && onPath(x, z))) continue
      spot(x, z, face ? G.yawToward(face[0] - x, face[1] - z) + (R() - 0.5) * 0.5 : R() * G.TAU, mood || 'stand'); got++
    }
    return got
  }
  const queueAt = (recs, total, lenRange) => {
    let got = 0; const nC = recs.reduce((a, r) => a + r.counters.length, 0), per = total ? Math.ceil(total / Math.max(1, nC)) : null
    for (const r of recs) for (const c of r.counters) {
      const L = per ?? (Math.round(lenRange[0] + R() * (lenRange[1] - lenRange[0])) || 5)
      // a snake: lanes of 10, 1 m apart, so a long queue doesn't run off across the site
      for (let i = 0; i < L && (!total || got < total); i++) {
        const lane = Math.floor(i / 10), j = lane % 2 ? 9 - (i % 10) : i % 10, fx = Math.sin(c.yaw), fz = Math.cos(c.yaw)
        const x = c.x + fx * (0.8 + j * 0.75) + fz * lane * 1.0 + (R() - 0.5) * 0.15, z = c.z + fz * (0.8 + j * 0.75) - fx * lane * 1.0
        if (!free(x, z)) break; spot(x, z, c.yaw + Math.PI, 'queue'); got++
      }
    }
    return got
  }
  for (const it of all) {
    if (it.kind === 'crowd_zone') {
      const poly = G.zonePoly(it.zone), b = G.polyBounds(poly), dens = it.density_max ?? 4, face = it.face ? (Array.isArray(it.face) ? it.face : centreOf(it.face)) : null
      const n = it.n ?? 0; let got = 0
      if (it.queue) got += queueAt([...items.values()].filter((r) => r.counters?.some((c) => c.x > b[0] - 5 && c.x < b[2] + 5 && c.z > b[1] - 5 && c.z < b[3] + 5)), Math.round(n * 0.25))
      if (it.seated) for (const t of tablePlaces) { if (!G.inPoly(poly, t.x, t.z)) continue; for (let s = 0; s < t.seats && got < n; s++) { const side = s % 2 ? 1 : -1; spot(t.x + (Math.floor(s / 2) - 0.5) * 0.9, t.z + side * 0.62, side > 0 ? Math.PI : 0, 'seated'); got++ } }
      got += fillZone(it, poly, Math.max(0, n - got), dens, face, it.mood)
      items.set(it.id, { id: it.id, kind: 'crowd_zone', it, placed: got, wanted: n })
    }
    if (it.kind === 'queue') {
      const recs = [...items.values()].filter((r) => r.counters && (!it.for || r.group === it.for || r.id === it.for))
      const got = queueAt(recs, it.n, [it.len?.[0] ?? 3, it.len?.[1] ?? 8]); items.set(`queue:${it.id || it.for}`, { id: it.id || `queue_${it.for}`, kind: 'queue', placed: got, wanted: it.n })
    }
    if (it.kind === 'walk') {
      const p = pathOf(it.along, it.id || 'walk'); if (!p) continue; const L = p.S[p.S.length - 1].s; let got = 0, tries = 0
      while (got < it.n && tries++ < it.n * 10) {
        const q = G.atLength(p.S, R() * L), o = (R() - 0.5) * p.width * 0.7, x = q.x - q.tz * o, z = q.z + q.tx * o; if (!free(x, z)) continue
        const dir = R() < 0.5 ? 1 : -1, dx = q.tx * dir, dz = q.tz * dir
        // walkers go straight, so on a bend the walk is cut short before it would leave the path
        let len = 6 + R() * 10
        const inside = (l) => { for (let k = 1; k <= 8; k++) { const px = x + dx * l * k / 8, pz = z + dz * l * k / 8; if (G.nearestOnPath(p.S, px, pz).d > p.width / 2 - 0.3) return false } return true }
        while (len > 0.5 && !inside(len)) len *= 0.7
        if (len <= 0.5) len = 0
        spot(x, z, G.yawToward(dx, dz), len ? 'walk' : 'stand', { dx, dz, len }); got++
      }
      const key = `walk:${it.id || it.along}`; const wr = items.get(key) || items.set(key, { id: it.id || key, kind: 'walk', placed: 0, wanted: 0 }).get(key); wr.placed += got; wr.wanted += it.n
    }
    if (it.kind === 'seated') for (const t of tablePlaces) for (let s = 0; s < t.seats; s++) { const side = s % 2 ? 1 : -1; spot(t.x + (Math.floor(s / 2) - 0.5) * 0.9, t.z + side * 0.62, side > 0 ? Math.PI : 0, 'seated') }
  }

  for (const r of items.values()) if (['walk', 'queue'].includes(r.kind) && r.wanted && r.placed < r.wanted) issue('rule_unsatisfiable', r.id, `${r.id}: placed ${r.placed} of ${r.wanted} people (left out ${r.wanted - r.placed}: no free ground ${r.kind === 'walk' ? 'on the path' : 'at the counters'})`, { placed: r.placed, wanted: r.wanted, left_out: r.wanted - r.placed })

  // ── 5. checks ──
  const structs = [...items.values()].filter((r) => r.foots?.length)
  const fences = [...items.values()].filter((r) => r.kind === 'fence')
  const unitOf = (r) => r.group || r.id
  const ok = (a, b) => allowed.has(a + '|' + b)
  // inside the site
  // (a gate stands on the boundary by definition: it's out of site only if its centre is)
  for (const r of structs) if (r.it.entrance ? !G.inBox(siteBox, r.pos.x, r.pos.z, 0.05) : r.foots.some((f) => !G.corners(f).every(([x, z]) => G.inBox(siteBox, x, z, 0.05)))) issue('out_of_site', r.id, `${r.id} is outside the ${site.w} × ${site.d} m site`, { fix: 'Move it in' })
  // overlaps between structures (relations, declared hosts and overlap_ok are fine). One finding per pair of units.
  const pairs = new Map()
  for (let i = 0; i < structs.length; i++) for (let j = i + 1; j < structs.length; j++) {
    const a = structs[i], b = structs[j], ua = unitOf(a), ub = unitOf(b); if (ua === ub) continue
    if (a.it.overlap_ok || b.it.overlap_ok || a.it.inside === b.id || b.it.inside === a.id || ok(a.id, b.id) || ok(ua, ub)) continue
    for (const fa of a.foots) for (const fb of b.foots) {
      const dep = G.overlapDepth(fa, fb), k = ua < ub ? ua + '|' + ub : ub + '|' + ua
      if (dep > 0.05 && !(pairs.get(k)?.depth >= dep)) pairs.set(k, { a: ua, b: ub, depth: dep, pin: a.pinned ? ub : ua })
    }
  }
  for (const v of pairs.values()) issue('overlap', v.a, `${v.a} and ${v.b} overlap by ${v.depth.toFixed(2)} m`, { ids: [v.a, v.b], depth: +v.depth.toFixed(2), fix: `Move ${v.pin} ${Math.ceil((v.depth + 0.3) * 10) / 10} m` })
  // structures across a fence line (a gate gap is the way through)
  for (const fz of fences) for (const r of structs) {
    if (ok(r.id, fz.id) || ok(unitOf(r), fz.id)) continue
    if (fz.line.some((pf) => r.foots.some((f) => G.overlapDepth(pf, f) > 0.02))) issue('overlap', r.id, `${unitOf(r)} stands across fence ${fz.id}`, { ids: [unitOf(r), fz.id], fix: `Move ${unitOf(r)} to one side of the fence` })
  }
  // declared containment must really contain
  for (const r of structs) { const h = r.it.inside || r.it.on; if (h) { const host = items.get(h); if (host?.foots && !r.foots.every((f) => host.foots.some((hf) => G.contains(hf, f)))) issue('overlap', r.id, `${r.id} is meant to be ${r.it.on ? 'on' : 'inside'} ${h} but sticks out`, { ids: [r.id, h] }) } }
  // paths blocked by structures (arches stand over paths: only their legs count; a grid's own aisles are its own)
  for (const p of paths.values()) {
    const hits = new Map()
    for (const s of p.S) for (const e of grid.near(s.x, s.z, p.width / 2)) {
      const tag = e.tag, r = items.get(tag); if (!r?.foots || (p.it.group && r.group === p.it.group)) continue
      const intrude = p.width / 2 - G.distToBox(e.f, s.x, s.z); if (intrude > 0.25 && !(hits.get(tag)?.intrude >= intrude)) hits.set(tag, { ...s, intrude })
    }
    const byGroup = new Map()
    for (const [tag, s] of hits) { const r = items.get(tag); if (!r || r.it.on_path_ok || ok(tag, p.id)) continue; const k = unitOf(r); if (!byGroup.has(k)) byGroup.set(k, []); byGroup.get(k).push({ tag, s }) }
    for (const [k, L] of byGroup) {
      const worst = L.reduce((a, b) => (b.s.intrude > a.s.intrude ? b : a)), dep = Math.min(worst.s.intrude, p.width)
      issue('blocked_path', k, `${L.length > 1 ? `${L.length} of ${k}` : k} ${L.length > 1 ? 'take' : 'takes'} ${dep.toFixed(2)} m of path ${p.id}'s ${p.width} m, near (${worst.s.x.toFixed(0)}, ${worst.s.z.toFixed(0)})`, { ids: [k, p.id], path: p.id, depth: +dep.toFixed(2), parts: L.map((x) => x.tag), fix: `Move ${k} ${(dep + 0.3).toFixed(1)} m off the path, or move the path` })
    }
  }
  // fire lanes: two separate things side by side, with a gap people would use that's narrower than 4 m
  const units = new Map()
  for (const r of structs) { if (r.info?.small || r.info?.over) continue; const u = unitOf(r); if (!units.has(u)) units.set(u, { id: u, b: [Infinity, Infinity, -Infinity, -Infinity], square: true }); const U = units.get(u); for (const f of r.foots) { const fb = G.footBounds(f); U.b = [Math.min(U.b[0], fb[0]), Math.min(U.b[1], fb[1]), Math.max(U.b[2], fb[2]), Math.max(U.b[3], fb[3])] } if (Math.abs(Math.sin(2 * r.pos.yaw)) > 0.02) U.square = false }
  const UL = [...units.values()].filter((u) => u.square)
  for (let i = 0; i < UL.length; i++) for (let j = i + 1; j < UL.length; j++) {
    const a = UL[i].b, b = UL[j].b; if (ok(UL[i].id, UL[j].id)) continue
    const gx = Math.max(a[0] - b[2], b[0] - a[2]), gz = Math.max(a[1] - b[3], b[1] - a[3])
    const runZ = Math.min(a[3], b[3]) - Math.max(a[1], b[1]), runX = Math.min(a[2], b[2]) - Math.max(a[0], b[0])
    const lane = gx > 0.3 && gx < FIRE_LANE && runZ >= LANE_RUN ? gx : gz > 0.3 && gz < FIRE_LANE && runX >= LANE_RUN ? gz : null
    if (lane != null) issue('fire_lane', UL[i].id, `The lane between ${UL[i].id} and ${UL[j].id} is ${lane.toFixed(2)} m wide; an emergency lane needs ${FIRE_LANE} m`, { ids: [UL[i].id, UL[j].id], gap: +lane.toFixed(2), fix: `Move ${UL[j].id} ${(FIRE_LANE - lane).toFixed(1)} m` })
  }
  // entrances: the way in must be clear for 25 m and must meet a path
  for (const r of structs) if (r.it.entrance && r.opening) {
    const o = r.opening, inward = r.it.inward ?? -1, dx = Math.sin(o.yaw) * inward, dz = Math.cos(o.yaw) * inward
    const lane = { cx: o.x + dx * 13, cz: o.z + dz * 13, hw: o.width * 0.35, hd: 12, yaw: o.yaw }
    const blockers = [...new Set(structs.filter((s) => s !== r && s.foots.some((f) => G.overlapDepth(f, lane) > 0.1)).map(unitOf))]
    if (blockers.length) issue('entrance_blocked', r.id, `The way in through ${r.id} runs into ${blockers.slice(0, 3).join(', ')} within 25 m`, { ids: [r.id, ...blockers], fix: 'Leave a clear lane from the gate to a path' })
    const near = [...paths.values()].some((p) => G.nearestOnPath(p.S, o.x + dx * 4, o.z + dz * 4).d < p.width / 2 + 2)
    if (!near) issue('entrance_blocked', r.id, `No path starts at ${r.id}`, { ids: [r.id], fix: 'Start a path at the gate' })
  }
  // cameras: on the site, not under the ground or inside something, not touching a surface, not staring into something close
  const solids = structs.flatMap((r) => r.solids.map((s) => ({ ...s, r })))
  const insideOf = (x, y, z) => solids.find((s) => y >= s.y0 && y < s.y1 && G.inBox(s, x, z))
  for (const c of cams) {
    if (c.plan || c.attached) continue
    const [x, y, z] = c.pos
    if (Math.hypot(x, z) > 3 * siteMax) { issue('out_of_site', c.name, `Camera ${c.name} is ${Math.round(Math.hypot(x, z))} m from the site`, { fix: 'Bring it closer' }); continue }
    if (y < 0) { issue('camera_inside', c.name, `Camera ${c.name} is under the ground (y ${y})`, { fix: 'Raise it' }); continue }
    const inside = insideOf(x, y, z)
    if (inside) { issue('camera_inside', c.name, `Camera ${c.name} is inside ${inside.r.id}`, { ids: [c.name, inside.r.id], fix: 'Move it out' }); continue }
    const occ = occlusion(c, solids, treeList)
    if (y < 0.3 || occ.nearest < 0.3) issue('near_clip', c.name, y < 0.3 ? `Camera ${c.name} is at ground level (y ${y}): the ground clips` : `Camera ${c.name} is ${occ.nearest.toFixed(2)} m from ${occ.nearestBy}: it will clip`, { fix: 'Move it back' })
    if (occ.frac > 0.3) issue('camera_occluded', c.name, `${Math.round(occ.frac * 100)} % of camera ${c.name}'s view is blocked within ${occ.within} m (${occ.by.slice(0, 2).join(', ')})`, { ids: [c.name, ...occ.by], fix: 'Move the camera or the obstruction' })
  }
  // camera paths: sample the move and report the first time it passes through something
  for (const cp of plan.camera_paths || []) {
    const keys = cp.keys || []; if (keys.length < 2) continue; const hit = new Map()
    for (let t = keys[0].t; t <= keys[keys.length - 1].t + 1e-9; t += 0.05) {
      const k = keys.findIndex((q, i) => keys[i + 1] && t >= q.t && t <= keys[i + 1].t); const a = keys[k], b = keys[k + 1], u = (t - a.t) / ((b.t - a.t) || 1)
      const p = a.pos.map((v, i) => v + (b.pos[i] - v) * u); const s = insideOf(p[0], p[1], p[2]); if (s && !hit.has(s.r.id)) hit.set(s.r.id, t)
    }
    for (const [id, t] of hit) issue('camera_path_collides', cp.name, `Camera move ${cp.name} passes through ${id} at t = ${t.toFixed(1)} s`, { ids: [cp.name, id], t: +t.toFixed(2), fix: 'Raise or reroute the move' })
  }
  if (atlas) for (const a of atlas.issues) if (!issues.some((i) => i.id === a.id && i.check === a.check)) issue(a.check, a.id, a.msg, { fix: a.fix })

  return { parts: P, items, paths, spots, issues, cams, site, trees: treeList, solids, ms: performance.now() - T0 }
}

/** A cheap occlusion test: a 9 × 5 fan of rays from the camera against solids and tree crowns. A ray is blocked
 *  when it hits something within 12 m (or half the way to the target). Also returns the nearest surface straight
 *  ahead (for near_clip). A solid the camera stands in (an open tent) is skipped. */
export function occlusion(c, solids, trees) {
  const [px, py, pz] = c.pos, [lx, ly, lz] = c.look, fwd = norm([lx - px, ly - py, lz - pz])
  const upRef = Math.abs(fwd[1]) > 0.999 ? [0, 0, -1] : [0, 1, 0]
  const right = norm(cross(fwd, upRef)), up = cross(right, fwd)
  const look = Math.hypot(lx - px, ly - py, lz - pz), within = Math.max(1, Math.min(12, look * 0.5)), fov = (c.fov || 45) * Math.PI / 180, asp = 16 / 9
  // skip what the camera stands in: a solid around it, or the structure it's shooting from inside (an open tent's roof)
  const host = new Set(solids.filter((s) => s.r.foots.some((f) => G.inBox(f, px, pz)) && py < s.r.y0 + s.r.h).map((s) => s.r))
  const live = solids.filter((s) => !(py >= s.y0 && py < s.y1 && G.inBox(s, px, pz)) && !host.has(s.r))
  let hit = 0, tot = 0, nearest = Infinity, nearestBy = null; const by = new Set()
  for (let i = 0; i < 9; i++) for (let j = 0; j < 5; j++) {
    const sx = Math.tan(fov / 2) * asp * (i / 4 - 1), sy = Math.tan(fov / 2) * (j / 2 - 1)
    const d = norm([fwd[0] + right[0] * sx + up[0] * sy, fwd[1] + right[1] * sx + up[1] * sy, fwd[2] + right[2] * sx + up[2] * sy]); tot++
    let best = Infinity, who = null
    for (const s of live) { const t = rayBox(c.pos, d, s); if (t < best) { best = t; who = s.r.group || s.r.id } }
    for (const tr of trees) { const t = raySphere(c.pos, d, [tr.x, tr.cy, tr.z], tr.r); if (t < best) { best = t; who = 'a tree' } }
    if (best < within) { hit++; by.add(who) }
    if (Math.abs(i - 4) <= 1 && Math.abs(j - 2) <= 1 && best < nearest) { nearest = best; nearestBy = who }
  }
  return { frac: hit / tot, within: Math.round(within), by: [...by], nearest, nearestBy }
}
const norm = (v) => { const L = Math.hypot(...v) || 1; return v.map((x) => x / L) }
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
function rayBox(o, d, f) {
  const [ox, oz] = G.toLocal(f, o[0], o[2]), [dx, dz] = G.rot(d[0], d[2], -f.yaw)
  let t0 = 0, t1 = Infinity
  for (const [p, v, lo, hi] of [[ox, dx, -f.hw, f.hw], [o[1], d[1], f.y0, f.y1], [oz, dz, -f.hd, f.hd]]) {
    if (Math.abs(v) < 1e-9) { if (p < lo || p > hi) return Infinity; continue }
    let a = (lo - p) / v, b = (hi - p) / v; if (a > b) [a, b] = [b, a]; t0 = Math.max(t0, a); t1 = Math.min(t1, b); if (t0 > t1) return Infinity
  }
  return t0
}
function raySphere(o, d, c, r) {
  const L = [c[0] - o[0], c[1] - o[1], c[2] - o[2]], tc = L[0] * d[0] + L[1] * d[1] + L[2] * d[2]; if (tc < 0) return Infinity
  const d2 = L[0] ** 2 + L[1] ** 2 + L[2] ** 2 - tc * tc; return d2 > r * r ? Infinity : tc - Math.sqrt(r * r - d2)
}

/** Apply Claude's proposal to a plan: { base_version, set: { id: {…changes} }, add: [items], remove: [ids] }.
 *  A proposal made against an older version is stale and is refused whole. Pinned fields are never changed; an
 *  attempt is refused and reported, and the rest still applies. The input plan is never modified (undo = keep it). */
const PIN_FIELDS = { pos: ['at'], at: ['at'], rot_deg: ['yaw', 'face'], yaw: ['yaw', 'face'], size: ['w', 'd', 'h', 'span', 'r'] }
export function applyProposal(plan, patch) {
  if (patch.base_version != null && plan.version != null && patch.base_version !== plan.version) return { plan, stale: true, issues: [{ check: 'stale_proposal', id: 'proposal', msg: `The proposal was made against version ${patch.base_version}; the plan is now version ${plan.version}. Nothing was applied: ask again`, level: 'error' }] }
  const issues = [], next = structuredClone(plan), byId = new Map(next.items.filter((x) => x.id).map((x) => [x.id, x]))
  const locked = (it) => it.pinned === true ? ['at', 'yaw', 'face', 'w', 'd', 'h', 'span', 'r'] : Array.isArray(it.pinned) ? it.pinned.flatMap((p) => PIN_FIELDS[p] || [p]) : []
  for (const [id, ch0] of Object.entries(patch.set || {})) {
    const ch = { ...ch0 }, it = byId.get(id); if (!it) { issues.push({ check: 'unknown_ref', id, msg: `No item ${id}`, level: 'error' }); continue }
    const bad = Object.keys(ch).filter((k) => locked(it).includes(k))
    if (bad.length) { issues.push({ check: 'pinned_moved', id, msg: `${id} is pinned: the change to ${bad.join(', ')} was refused`, level: 'error' }); for (const k of bad) delete ch[k] }
    Object.assign(it, ch)
  }
  for (const id of patch.remove || []) { const it = byId.get(id); if (it?.pinned) issues.push({ check: 'pinned_moved', id, msg: `${id} is pinned: removal refused`, level: 'error' }); else next.items = next.items.filter((x) => x.id !== id) }
  next.items.push(...structuredClone(patch.add || []))
  next.version = (plan.version ?? 0) + 1
  return { plan: next, issues }
}
