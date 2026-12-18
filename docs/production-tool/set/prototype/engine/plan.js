// The plan compiler. A plan says WHAT (a 26 m stage facing the crowd, 20 shops along the street, tables near
// food at 1 per 15 m²); the compiler works out HOW (positions, rotations, counts) and checks the result.
// Output: parts (for batch.js), crowd spots (for crowd.js), paths, footprints, and issues — each issue is
// { check, id, ids?, msg, fix?, level: 'error' | 'warn' | 'info' }.
import * as G from './geom.js'
import { Matrix4 as THREE_M4 } from 'three'
import { Parts, PartError, poseMove, motionPeriod } from './batch.js'
import * as K from './prefabs.js'
import { prepare, prepareSteps, prepareInternal, pinOf, SCHEMAS, RESERVED_ID } from './validate.js'
import { cleanText, quote } from './text.js'
/** Plan text in a message: always quoted (an id, a name, a field), so it can't read as part of the sentence. */
const Q = (s) => quote(s), QL = (L, n = 3) => L.slice(0, n).map(Q).join(', ') + (L.length > n ? ` and ${L.length - n} more` : '')

const DIR = { south: 0, north: Math.PI, east: Math.PI / 2, west: -Math.PI / 2 }
/** A count the kind's schema lets be 0 (a wheel with no gondolas, a zone with nobody in it) is not a size. */
const zeroOk = (kind, k) => { const f = SCHEMAS[kind]?.[k]; return !!(f?.count && (f.lo ?? 0) === 0) }
const SIZE_KEYS = ['w', 'd', 'h', 'span', 'r', 'n', 'rows', 'cols', 'width', 'storeys', 'gondolas', 'a', 'thick', 'hub_h', 'arm', 'pivot_h', 'per_m2', 'count', 'every', 'panel']
const LEVEL = {
  invalid_size: 'error', invalid_number: 'error', invalid_field: 'error', invalid_site: 'error', build_failed: 'error', too_many: 'error', relation_conflict: 'error', proposal_refused: 'error', unknown_kind: 'error', dup_id: 'error', unknown_ref: 'error', relation_cycle: 'error', invalid_camera: 'error', pinned_moved: 'error', stale_proposal: 'error',
  overlap: 'warn', out_of_site: 'warn', blocked_path: 'warn', path_narrowed: 'info', entrance_blocked: 'warn', fire_lane: 'warn', crowd_density: 'warn', motion_envelope: 'warn', low_clearance: 'warn',
  camera_inside: 'warn', camera_occluded: 'warn', near_clip: 'warn', camera_path_collides: 'warn', rule_unsatisfiable: 'warn',
  artwork_cut: 'warn', text_overflow: 'warn', font_missing: 'warn', artwork_distorted: 'warn', artwork_lowres: 'warn', artwork_empty: 'warn', artwork_unreadable: 'error', sign_empty: 'warn',
  artwork_small: 'info', slot_skipped: 'info', text_hyphenated: 'info', budget_calls: 'warn', budget_tris: 'warn', budget_texture: 'warn', artwork_soft: 'warn', font_fallback: 'warn', crowd_hidden: 'warn',
}
const RULE_KINDS = ['path', 'crowd_zone', 'queue', 'walk', 'seated', 'table_rule', 'tree_scatter']
const GEN_KINDS = ['stall_grid', 'shop_row', 'stall_row', 'row', 'pole_row', 'fence', 'banner_row', 'bunting']
export const KNOWN_KINDS = new Set([...Object.keys(K.STRUCTURES), ...RULE_KINDS, ...GEN_KINDS])
const FIRE_LANE = 4, STAND_AISLE = 1.2, LANE_RUN = 6, CAM_CLEAR = 1.6, SWEEP_MARGIN = 0.5, BUNTING_CLEAR = 4, MAX_PIECES = 20000, MAX_PARTS = 400000, MAX_PARTS_PINNED = 520000, ITEM_PARTS = 100000, GEN_PARTS = 250000
const REL_DIRS = ['east_of', 'west_of', 'north_of', 'south_of']

/** Compile a plan. Synchronous; for a big plan in the page use compileAsync, which gives the main thread back
 *  every few milliseconds (no task over 50 ms). Both run the same steps (compileSteps). */
export function compile(plan, opts) { const g = compileSteps(plan, opts); let r; while (!(r = g.next()).done); return r.value }
/** opts.stale(): true once a newer build has started; the compile then stops at its next slice and returns null. */
export async function compileAsync(plan, opts = {}, sliceMs = 8) {
  const g = compileSteps(plan, opts); let r, t = performance.now()
  const prof = globalThis.__compileProf
  for (;;) {
    const a = prof ? performance.now() : 0; r = g.next(); if (prof) { const ms = performance.now() - a; if (ms > 8) prof.push([Math.round(ms), globalThis.__cstage]) }
    if (r.done) break
    if (performance.now() - t > sliceMs) { await yieldToMain(); t = performance.now(); if (opts.stale?.()) { g.return(); return null } }
  }
  return r.value
}
export const yieldToMain = () => new Promise((res) => { if (typeof MessageChannel !== 'undefined') { const ch = new MessageChannel(); ch.port1.onmessage = () => res(); ch.port2.postMessage(0) } else setTimeout(res, 0) })

export function* compileSteps(plan0, { atlas, mode = 'full', images = {}, seed = 7, rules = true, checks = true } = {}) {
  const T0 = performance.now(), P = new Parts(), issues = [], items = new Map(), paths = new Map(), spots = [], spotsOf = new Map()
  const issue = (check, id, msg, extra = {}) => issues.push({ check, id, msg, level: LEVEL[check] || 'warn', ...extra })
  // the gate: bad values refuse their own item; keys in a fixed order (same document → same scene)
  const V = yield* prepareSteps(plan0, { internal: OWN_COPIES.has(plan0) }), plan = V.plan; for (const i of V.issues) issues.push(i)
  const tooMany = (it, n, what) => { if (n <= MAX_PIECES) return false; issue('too_many', it.id, `${Q(it.id)}: ${n.toLocaleString('en')} ${what} is more than ${MAX_PIECES.toLocaleString('en')} in one item: it is left out`, { fix: 'Check the spacing or the count' }); return true }
  const site = plan.site, siteBox = { cx: 0, cz: 0, hw: site.w / 2, hd: site.d / 2, yaw: 0 }, siteMax = Math.max(site.w, site.d)
  const grid = new G.FootGrid(8), fenceGrid = new G.FootGrid(8)
  const boxes = mode !== 'full'
  const allowed = new Set(); const allow = (a, b) => { allowed.add(a + '|' + b); allowed.add(b + '|' + a) }

  // ── 0. one pass of validation: duplicate ids, unknown kinds, sizes that aren't sizes ──
  const seen = new Map(), all = [], raws = new Map()
  const valid = (it) => {
    const who = it.id || it.kind
    for (const k of SIZE_KEYS) if (k in it && !(Number.isFinite(it[k]) && (it[k] > 0 || (it[k] === 0 && zeroOk(it.kind, k))))) { issue('invalid_size', who, `${Q(who)}: ${k} = ${it[k]} must be a number above 0${zeroOk(it.kind, k) ? ' (or 0)' : ''}`, { fix: 'Give it a real size' }); return false }
    for (const k of ['stall', 'size']) if (it[k] && !it[k].every((v) => Number.isFinite(v) && v > 0)) { issue('invalid_size', who, `${Q(who)}: ${k} must be positive numbers`); return false }
    if (it.at && !(it.at.length === 2 && it.at.every(Number.isFinite))) { issue('invalid_size', who, `${Q(who)}: its position is not a number`); return false }
    if ('yaw' in it && !Number.isFinite(it.yaw)) { issue('invalid_size', who, `${Q(who)}: its rotation is not a number`); return false }
    const big = Math.max(it.w || 0, it.d || 0, it.span || 0, (it.r || 0) * 2)
    if (big > siteMax * 1.5) { issue('invalid_size', who, `${Q(who)}: ${big.toExponential(1)} m is bigger than the ${site.w} × ${site.d} m site`, { fix: 'Check the units' }); issue('out_of_site', who, `${Q(who)} can't fit on the site`); return false }
    const z = it.zone; if (z?.poly) {
      if (!z.poly.every((p) => p.length === 2 && p.every(Number.isFinite))) { issue('invalid_size', who, `${Q(who)}: a corner of its area is not a number`); return false }
      if (!G.simplePoly(z.poly)) { issue('invalid_size', who, `${Q(who)}: its area's edges cross each other`, { fix: 'Redraw the area' }); return false }
    }
    return true
  }
  for (const raw of plan.items || []) {
    if (raw.id && seen.has(raw.id)) { const n = seen.get(raw.id) + 1; seen.set(raw.id, n); issue('dup_id', `${raw.id}#${n}`, `Two items are called ${Q(raw.id)}: the second is left out`, { fix: 'Rename one' }); continue }
    if (raw.id) seen.set(raw.id, 1)
    if (!KNOWN_KINDS.has(raw.kind)) { issue('unknown_kind', raw.id || String(raw.kind), `${raw.id ? Q(raw.id) : 'An item'}: there is no kit piece ${Q(String(raw.kind))}`, { fix: `Use one of: ${Object.keys(K.STRUCTURES).join(', ')}` }); continue }
    if (!valid(raw)) continue
    const it = { ...raw }; if (Number.isFinite(it.yaw)) it.yaw = ((it.yaw % 360) + 360) % 360
    all.push(it); raws.set(it, raw)
  }
  const byId = new Map(all.filter((x) => x.id).map((x) => [x.id, x]))
  // every reference an item makes is to an item in the plan: the ones placement uses are said where they're used
  // (on, attach, hang, rel, along, a fence's gaps); the rest (a crowd's face, a queue's stall, inside…) are said here
  const PLACED_BY = /^(on|attach|hang|rel\.|along|gaps)/
  for (const it of all) for (const [field, val] of V.refs?.get(raws.get(it)) || []) {
    if (PLACED_BY.test(field)) continue
    const root = String(val).split('.')[0]
    if (!byId.has(root)) issue('unknown_ref', it.id || it.kind, `${Q(it.id || it.kind)}: ${Q(field)} refers to ${Q(val)}, which is not in the plan: it is ignored`, { ids: [it.id || it.kind, val], field, level: 'warn', fix: 'Fix the name, or remove the field' })
  }
  // the glyph check for every sign's characters, in short steps before anything is drawn
  if (atlas?.warmGlyphs && !boxes) {
    globalThis.__cstage = 'glyphs'; const texts = []
    const walkArt = (v, d = 0) => { if (!v || typeof v !== 'object' || d > 4) return; if (typeof v.text === 'string') texts.push(v.text); if (typeof v.sub === 'string') texts.push(v.sub); for (const x of Object.values(v)) if (x && typeof x === 'object') walkArt(x, d + 1) }
    for (const it of all) { walkArt(it.art); walkArt(it.sign); walkArt(it.wrap); if (Array.isArray(it.names)) texts.push(...it.names) }
    yield* atlas.warmGlyphs(texts)
  }

  // ── 1. paths (other items refer to them) ──
  for (const it of all.filter((x) => x.kind === 'path')) {
    let pts = it.shape ? G.shapePoints(it) : (it.points || [])
    pts = pts.filter((p, i) => i === 0 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > 1e-6)   // drop repeated points
    if (pts.length < 2) { issue('invalid_size', it.id, `Path ${Q(it.id)} has no length (its points are all the same)`, { fix: 'Give it two different points' }); continue }
    const loop = it.loop || it.shape === 'circle' || it.shape === 'lemniscate'
    const p = { id: it.id, width: it.width || 6, S: G.samplePath(pts, { curve: it.curve, loop }), pts: loop ? [...pts, pts[0]] : pts, it }
    if (!pts.every(([x, z]) => G.inBox(siteBox, x, z, 0.01))) issue('out_of_site', it.id, `Path ${Q(it.id)} leaves the site`, { fix: 'Bring its points inside' })
    paths.set(it.id, p)
  }

  // ── placement helpers ──
  const pathOf = (ref, who) => { const p = paths.get(ref); if (!p) { const t = byId.get(ref); issue('unknown_ref', who, t ? `${Q(who)} refers to ${Q(ref)} as a path, but it is a ${t.kind.replace(/_/g, ' ')}` : `${Q(who)} refers to path ${Q(ref)}, which is not in the plan`, { ids: [who, ref] }) } return p }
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
    const src = images[a.image]; if (!src) { issue('unknown_ref', a.owner || id, `${Q(a.owner || id)}: no image ${Q(a.image)}`); return null }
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
    const k = P.mark(), lim0 = P.limit, base0 = P.base
    try { return placeStructure0(it, x, z, yaw, extra) } catch (e) {
      P.undo(k); P.limit = lim0; P.base = base0
      issue(e instanceof PartError && e.kind === 'many' ? 'too_many' : 'build_failed', it.id, `${Q(it.id)} is left out: ${e instanceof PartError ? e.message : `it could not be built (${Q(String(e.message), 120)})`}`, { fix: 'Check its sizes and counts' })
      return null
    }
  }
  function placeStructure0(it, x, z, yaw, extra) {
    const fn = K.STRUCTURES[it.kind]; const id = it.id, y0 = extra.y0 ?? 0
    const dry = new Parts(); dry.sid = id; dry.limit = ITEM_PARTS; const info0 = fn(dry, it, null, { yaw })
    const artFor = {}; for (const [slot, wh] of Object.entries(info0.surfaces || {})) if (wh) artFor[slot] = art(it, slot, wh[0], wh[1], id)
    if (it.art?.face?.tiles && atlas) { const n = it.art.face.tiles.length, [w, h] = info0.surfaces.face; artFor.tiles = it.art.face.tiles.map((a, i) => a && imageArt(a, w / n * 0.96, h * 0.9, `${id}.tile${i}`)) }
    P.sid = id; P.base = P.list.length; P.limit = Math.min(P.limit, P.list.length + ITEM_PARTS); P.push(x, y0, z, yaw)
    let info
    if (boxes) { info = info0; for (const f of info.foots) P.box(f.hw * 2, info.over ? 0.6 : info.h, f.hd * 2, f.x, (info.over ? 0.6 : info.h) / 2, f.z, 'matte', it.tint ?? 0xd8d0c2) }
    else info = fn(P, it, artFor, { yaw })
    P.pop(); P.limit = lim0Of(P); P.base = 0
    const rec = { id, kind: it.kind, it, pos: { x, z, yaw, y: y0 }, h: info.h, y0, foots: info.foots.map((f) => worldFoot(f, x, z, yaw)), info, pinned: !!pinOf(it), ...extra }
    rec.solids = (info.solids || info.foots.map((f) => ({ ...f, y0: 0, y1: info.h }))).map((s) => ({ ...worldFoot(s, x, z, yaw), y0: y0 + s.y0, y1: y0 + s.y1 }))
    if (it.closed) rec.closed = true
    if (info.opening) { const [ox, oz] = G.rot(info.opening.x, info.opening.z, yaw); rec.opening = { x: x + ox, z: z + oz, width: info.opening.width, yaw } }
    if (info.counters) rec.counters = info.counters.map((c) => { const [ox, oz] = G.rot(c.x, c.z, yaw); return { x: x + ox, z: z + oz, yaw: yaw + (c.face || 0) } })
    if (it.boarding) rec.counters = [{ x: it.boarding[0], z: it.boarding[1], yaw: G.yawToward(it.boarding[0] - x, it.boarding[1] - z) }]
    items.set(id, rec); for (const f of rec.foots) grid.add(f, id)
    return rec
  }
  let genLimit = Infinity; const lim0Of = () => genLimit
  const anchorOf = (ref) => {
    const [hid, slot] = String(ref).split('.'); const host = items.get(hid); if (!host) return null
    const a = host.info.anchors?.[slot] || { x: 0, z: slot === 'back' ? -(host.info.foots[0]?.hd || 0) : slot === 'front' ? host.info.foots[0]?.hd || 0 : 0, y: slot === 'roof' ? host.h : 0 }
    const [ox, oz] = G.rot(a.x, a.z, host.pos.yaw); return { host, x: host.pos.x + ox, z: host.pos.z + oz, y: host.y0 + a.y, yaw: host.pos.yaw }
  }

  // ── 2. structures and generators. Relations (on, attach, hang, east_of…) are placed after their hosts. ──
  // every host an item is placed from: on / attach / hang, and every direction in rel (east_of a, north_of b)
  const hostIds = (it) => [it.on, it.attach, it.hang, ...(it.rel ? REL_DIRS.map((d) => it.rel[d]) : [])].filter((v) => typeof v === 'string').map((v) => v.split('.')[0])
  const hostId = (it) => hostIds(it)[0]
  // relation cycles: k1 east_of k2, k2 east_of k1 → none of them can be placed
  const cyc = new Set(), state = new Map()
  const visit = (it, stack) => {
    if (state.get(it.id) === 2) return; if (state.get(it.id) === 1) { const loop = stack.slice(stack.indexOf(it.id)); if (!loop.some((x) => cyc.has(x))) { loop.forEach((x) => cyc.add(x)); issue('relation_cycle', loop[0], `${loop.map(Q).join(' and ')} are placed relative to each other in a circle, so none can be placed`, { ids: loop, fix: `Give ${Q(loop[0])} a position` }) } return }
    state.set(it.id, 1); for (const h of hostIds(it)) { const t = byId.get(h); if (t) visit(t, [...stack, it.id]) } state.set(it.id, 2)
  }
  for (const it of all) if (it.id) visit(it, [])
  let auto = 0
  const order = all.filter((it) => !RULE_KINDS.includes(it.kind) && !cyc.has(it.id))
  // what an item needs built before it: its hosts, and for a fence the items its gaps are cut for (a gate placed
  // east_of something is built late; the fence that opens for it waits for it)
  const gapIds = (it) => it.kind === 'fence' && Array.isArray(it.gaps) ? it.gaps.map((g) => g?.item).filter((v) => typeof v === 'string') : []
  const depIds = (it) => [...hostIds(it), ...gapIds(it)]
  const isDeferred0 = (it) => hostIds(it).length && !it.at
  const late = new Set(order.filter(isDeferred0).map((x) => x.id))
  for (let grew = true; grew;) { grew = false; for (const it of order) if (!late.has(it.id) && depIds(it).some((g) => late.has(g))) { late.add(it.id); grew = true } }
  const deferred0 = order.filter((it) => late.has(it.id))
  // deferred items in dependency order: a host (or a gate) is always placed before what is placed from (or opens for) it
  const deferred = [], done = new Set(); const pending = [...deferred0]; const inDef = new Set(deferred0.map((x) => x.id))
  while (pending.length) { const i = pending.findIndex((it) => depIds(it).every((h) => !inDef.has(h) || done.has(h))); const [it] = pending.splice(i < 0 ? 0 : i, 1); deferred.push(it); done.add(it.id) }
  // explicit structures first, then generators (rows and grids fill around what's already placed), then relations
  // (explicit structures in plan order, except that a host always comes before what is placed on, at or from it:
  //  an item with its own at, on a deck listed after it, is placed once the deck is)
  const explicit0 = order.filter((x) => !inDef.has(x.id) && K.STRUCTURES[x.kind]), inEx = new Set(explicit0.map((x) => x.id)), exDone = new Set(), explicit = []
  { const exById = new Map(explicit0.map((x) => [x.id, x])), put = (x, seen) => { if (exDone.has(x.id) || seen.has(x.id)) return; seen.add(x.id); for (const h of depIds(x)) if (inEx.has(h)) put(exById.get(h), seen); exDone.add(x.id); explicit.push(x) }
    for (const x of explicit0) put(x, new Set()) }
  const gens = order.filter((x) => !inDef.has(x.id) && !K.STRUCTURES[x.kind])
  // Pinned items, and everything they are placed from, are never left out by the part cap (up to a hard ceiling):
  // a cap that drops the items built last could otherwise drop a pin because something else grew
  const pinKeep = new Set(), byIdAll = new Map(all.filter((x) => typeof x.id === 'string').map((x) => [x.id, x]))
  { const st = all.filter((x) => pinOf(x) && typeof x.id === 'string').map((x) => x.id); while (st.length) { const id = st.pop(); if (pinKeep.has(id)) continue; pinKeep.add(id); const x = byIdAll.get(id); if (x) for (const r of REFS(x)) if (!pinKeep.has(r)) st.push(r) } }
  for (const it of [...explicit, ...gens, ...deferred]) {
    yield
    globalThis.__cstage = 'item ' + it.id
    if (!it.id) { do it.id = `${it.kind}_${++auto}`; while (byId.has(it.id) || items.has(it.id)); byId.set(it.id, it) }
    if (P.list.length > (pinKeep.has(it.id) ? MAX_PARTS_PINNED : MAX_PARTS)) { issue('too_many', it.id, `${Q(it.id)} is left out: the set already has ${P.list.length.toLocaleString('en')} parts (most is ${MAX_PARTS.toLocaleString('en')})`, { fix: 'Fewer or simpler items' }); continue }
    const missing = hostIds(it).find((h) => !byId.has(h)); if (missing) { issue('unknown_ref', it.id, `${Q(it.id)} is placed relative to ${Q(missing)}, which is not in the plan`); continue }
    for (const h of hostIds(it)) allow(it.id, h)
    // a host must be a structure that stands somewhere (a stage, deck, tent, wall…). A fence, row or grid is many
    // pieces with no one place: it can't carry, hold or place another item. Said, and only this item is left out.
    if (K.STRUCTURES[it.kind]) {
      const fields = [['on', it.on], ['attach', it.attach], ['hang', it.hang], ...(it.rel ? REL_DIRS.map((d) => [`rel.${d}`, it.rel[d]]) : [])].filter(([, v]) => typeof v === 'string')
      const bad = fields.map(([f, v]) => [f, v, items.get(v.split('.')[0])]).find(([, , r]) => !r || !r.pos || !r.info || !r.foots?.length)
      if (bad) {
        const [f, v, r] = bad, k = byId.get(v.split('.')[0])?.kind
        issue('unknown_ref', it.id, r || !k || K.STRUCTURES[k] ? `${Q(it.id)}: ${f} names ${Q(v)}, which was left out, so ${Q(it.id)} can't be placed` : `${Q(it.id)}: ${f} names ${Q(v)}, a ${k}: a ${k} is many pieces with no one place, so it can't ${f === 'on' ? 'carry' : f === 'hang' ? 'hold up' : f === 'attach' ? 'hold' : 'place'} another item`, { ids: [it.id, v.split('.')[0]], field: f, fix: f.startsWith('rel') ? 'Place it with at, or relative to a structure' : 'Give it its own at, or put it on a structure' })
        continue
      }
    }
    if (K.STRUCTURES[it.kind]) {
      const k0 = P.mark(), had0 = new Set(items.keys())
      try {
      let at = it.at, yaw = null, y0 = 0
      if (it.on) { const hr = items.get(hostId(it)); if (hr) { y0 = hr.y0 + hr.h; if (!at) { at = [hr.pos.x, hr.pos.z]; yaw = hr.pos.yaw } } }
      else if (!at && (it.attach || it.hang)) { const a = anchorOf(it.attach || it.hang); if (a) { const [ox, oz] = G.rot(it.x_off || 0, 0, a.yaw); at = [a.x + ox, a.z + oz]; yaw = a.yaw; if (it.hang) y0 = a.y; else if (it.kind === 'led_wall' && it.lift == null) it.lift = a.host.info.anchors?.front?.y ?? 0 } }
      else if (!at && it.rel) {
        // each direction sets one axis (east/west → x, north/south → z); an axis no direction sets comes from the first host
        const gap = it.rel.gap_m ?? 2, dry = K.STRUCTURES[it.kind](new Parts(), it, null).foots?.[0] ?? { hw: 0, hd: 0 }; let x = null, z = null, first = null
        for (const dir of REL_DIRS) { const ref = it.rel[dir]; if (typeof ref !== 'string') continue; const t = items.get(ref.split('.')[0]); if (!t?.foots?.length) continue; first ||= t; const tb = t.foots.map(G.footBounds).reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])])
          if (dir === 'east_of') x = tb[2] + gap + dry.hw; if (dir === 'west_of') x = tb[0] - gap - dry.hw; if (dir === 'south_of') z = tb[3] + gap + dry.hd; if (dir === 'north_of') z = tb[1] - gap - dry.hd }
        if (first) at = [x ?? first.pos.x, z ?? first.pos.z]
      }
      if (!at) { issue('invalid_size', it.id, `${Q(it.id)} has no position`, { fix: 'Place it' }); continue }
      placeStructure(it, at[0], at[1], yaw ?? resolveYaw(it, at[0], at[1]), { y0 })
      } catch (e) {
        // whatever goes wrong placing one structure leaves out that structure alone
        P.undo(k0); for (const key of [...items.keys()]) if (!had0.has(key)) items.delete(key)
        issue('build_failed', it.id, `${Q(it.id)} is left out: it could not be placed (${Q(String(e?.message ?? e), 120)})`, { fix: 'Check how it is placed' })
      }
    } else {
      const k = P.mark(), had = new Set(items.keys()); genLimit = P.list.length + GEN_PARTS; P.limit = genLimit; P.base = P.list.length
      try {
        if (it.kind === 'stall_grid') yield* stallGrid(it)
        else if (it.kind === 'shop_row') yield* alongRow(it, 'shop')
        else if (it.kind === 'stall_row') yield* alongRow(it, 'stall')
        else if (it.kind === 'row') yield* lineRow(it)
        else if (it.kind === 'pole_row') yield* poleRow(it)
        else if (it.kind === 'fence') yield* fence(it)
        else if (it.kind === 'banner_row') yield* bannerRow(it)
        else if (it.kind === 'bunting') yield* bunting(it)
      } catch (e) {
        P.undo(k); for (const key of [...items.keys()]) if (!had.has(key)) items.delete(key)
        issue(e instanceof PartError && e.kind === 'many' ? 'too_many' : 'build_failed', it.id, `${Q(it.id)} is left out: ${e instanceof PartError ? e.message : `it could not be built (${Q(String(e.message), 120)})`}`, { fix: 'Check its sizes and counts' })
      }
      genLimit = Infinity; P.limit = Infinity; P.base = 0
    }
  }

  function* stallGrid(it) {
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
        const pid = `${it.id}:aisle${r / 2}`; paths.set(pid, { id: pid, width: aisle, S: G.samplePath(pts), pts, it: { id: pid, kind: 'path', aisle: true, group: it.id } })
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
  /** Shops or stalls along a path. Checks frontage first; skips slots that would sit on any path (its own
   *  included, where it loops or crosses itself) or on an earlier slot, and says how many it placed. */
  function* alongRow(it, piece) {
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
    const step = avail / per; let k = 0, placed = 0; const skipped = [], skipWhy = []; const mine = []
    const names = it.names || []
    for (let i = 0; i < per; i++) for (const side of sides) { yield
      if (k >= n) break
      const id = `${it.id}/${k}`
      const q = G.atLength(p.S, from + step * (i + 0.5)); const nx = -q.tz * side, nz = q.tx * side
      const o = p.width / 2 + (it.setback ?? 1) + d / 2; const x = q.x + nx * o, z = q.z + nz * o
      const yaw = G.yawToward(q.x - x, q.z - z)
      const foot = { cx: x, cz: z, hw: w / 2, hd: d / 2, yaw }
      const onPath = [...paths.values()].find((pp) => G.distToPolyline(pp.pts, x, z) < pp.width / 2 + Math.hypot(w, d) / 2 && pp.S.some((s) => G.distToBox(foot, s.x, s.z) < pp.width / 2 - 0.05))
      const onSlot = mine.find((f) => G.overlapDepth(f, foot) > 0.05)
      const onThing = grid.near(x, z, Math.hypot(w, d) / 2).find((e) => G.overlapDepth(e.f, foot) > 0.05)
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
  /** n pieces on a straight line from → to, facing one way (a row of stalls, a shop terrace). */
  function* lineRow(it) {
    if (!Array.isArray(it.from) || !Array.isArray(it.to)) { issue('invalid_number', it.id, `${Q(it.id)}: a row needs from: [x, z] and to: [x, z]`); return }
    const [ax, az] = it.from, [bx, bz] = it.to, n = it.n || 2, [w, d] = it.size || [4, 3], yaw = resolveYaw(it, (ax + bx) / 2, (az + bz) / 2)
    if (tooMany(it, n, 'pieces')) return
    for (let k = 0; k < n; k++) { const t = (k + 0.5) / n; placeStructure({ kind: it.piece || 'stall', id: `${it.id}/${k}`, w, d, h: it.h, storeys: it.storeys }, ax + (bx - ax) * t, az + (bz - az) * t, yaw, { group: it.id }) }
    items.set(it.id, { id: it.id, kind: 'row', group: true, it })
  }
  function* poleRow(it) {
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
  function* fence(it) {
    P.sid = it.id || 'fence'; const panel = it.panel || 2.5, thick = it.thick || 0.1
    const gaps = fenceGaps(it)
    const wrapImgs = it.wrap?.images, wrapH = it.wrap?.h || 0.75, wrapText = !boxes && atlas && it.wrap && !wrapImgs ? atlas.text(`${it.id}.wrap`, panel - 0.05, wrapH, it.wrap) : null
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
      if (wrapImgs && atlas && !boxes) { const a = wrapImgs[n % wrapImgs.length]; art = a && imageArt(a, q.len - 0.05, wrapH, `${it.id}.wrap${n}`) }
      P.push(q.x, 0, q.z, q.yaw); if (boxes) P.box(q.len, 1.1, 0.06, 0, 0.55, 0, 'matte', 0xb7bcc2); else K.fencePanel(P, q.len, art, wrapH); P.pop(); n++
      const pf = { cx: q.x, cz: q.z, hw: q.len / 2, hd: thick / 2, yaw: q.yaw }; panels.push(pf); fenceGrid.add(pf, it.id)
    }
    items.set(it.id, { id: it.id, kind: 'fence', it, panels: n, line: panels, gaps })
  }
  /** A fence's gaps, each as { at, width }: a gate's gap ({ item }) is centred on its opening and reaches past the
   *  whole structure (an arch's legs stand outside its opening) by 0.3 m, and at least a metre past the opening. */
  function fenceGaps(it) { return (it.gaps || []).map((g) => g.item ? (() => { const r = items.get(g.item)
    if (!r) { issue('unknown_ref', it.id, `${Q(it.id)}: the gap for ${Q(g.item)} is not made: ${byId.has(g.item) ? 'it was left out' : 'it is not in the plan'}`, { ids: [it.id, g.item], fix: 'Fix that item, or give the gap as { at, width }' }); return null }
    if (!r.opening) { issue('invalid_field', it.id, `${Q(it.id)}: the gap for ${Q(g.item)} is not made: a ${r.kind ?? 'thing'} has no opening to line up with (gates and arches do)`, { ids: [it.id, g.item], level: 'warn', fix: 'Give the gap as { at, width }' }); return null }
    const o = r.opening, ext = Math.max(0, ...(r.foots || []).flatMap((f) => G.corners(f).map(([cx, cz]) => Math.hypot(cx - o.x, cz - o.z))))
    // the gate must stand on the fence's line: a gap cut where the fence isn't would be a gap in nothing
    const pts = Array.isArray(it.points) ? it.points : [], segs = pts.length < 2 ? [] : pts.slice(1).map((b, i) => [pts[i], b]).concat(it.loop && pts.length > 2 ? [[pts[pts.length - 1], pts[0]]] : [])
    const off = Math.min(Infinity, ...segs.map(([a, b]) => { const ax = a[0], az = a[1], dx = b[0] - ax, dz = b[1] - az, L2 = dx * dx + dz * dz || 1, u = Math.max(0, Math.min(1, ((o.x - ax) * dx + (o.z - az) * dz) / L2)); return Math.hypot(o.x - ax - u * dx, o.z - az - u * dz) }))
    if (off > Math.max(1, o.width / 2)) { issue('invalid_field', it.id, `${Q(it.id)}: the gap for ${Q(g.item)} is not made: ${Q(g.item)} stands ${off.toFixed(1)} m off the fence's line`, { ids: [it.id, g.item], field: 'gaps', level: 'warn', fix: `Move ${Q(g.item)} onto the fence's line, or give the gap as { at, width }` }); return null }
    return { at: [o.x, o.z], width: Math.max(o.width + 2, 2 * (ext + 0.3)) } })() : g).filter(Boolean) }
  /** Banners hung along fences, every so many metres. */
  function* bannerRow(it) {
    const cell = !boxes && atlas && it.art ? (it.art.image ? imageArt(it.art, it.w || 3, it.h || 1.2, `${it.id}.art`) : atlas.text(`${it.id}.art`, it.w || 3, it.h || 1.2, it.art)) : null
    P.sid = it.id; let n = 0
    for (const fid of [].concat(it.along)) { yield
      const f = byId.get(fid); if (!f) { issue('unknown_ref', it.id, `${Q(it.id)} hangs on ${Q(fid)}, which is not in the plan`); continue }
      if (!Array.isArray(f.points) || f.points.length < 2) continue
      const S = G.samplePath(f.loop ? [...f.points, f.points[0]] : f.points), L = S[S.length - 1].s
      if (tooMany(it, Math.floor(L / (it.every || 20)), 'banners')) return
      for (let s = (it.every || 20) / 2; s < L; s += it.every || 20) { const q = G.atLength(S, s); P.push(q.x, 0, q.z, Math.atan2(q.tx, q.tz) - Math.PI / 2); P.plane(it.w || 3, it.h || 1.2, 0, 0.6 + (it.h || 1.2) / 2, 0.06, 'surface', 0xffffff, cell); P.pop(); n++ }
    }
    items.set(it.id, { id: it.id, kind: 'banner_row', it, banners: n })
  }
  /** Bunting: strings of little flags across a path, from the shops on one side to the other, every so many
   *  metres. Each string hangs from the fronts of the two shops it joins (or from posts) and sags in the middle;
   *  the lowest point has to clear the path by 4 m, or it's flagged. */
  function* bunting(it) {
    const p = pathOf(it.along, it.id); if (!p) return; P.sid = it.id
    const L = p.S[p.S.length - 1].s, every = it.every || 8, top = it.h || 5.5, sag = it.sag ?? 0.6, cols = it.colors || [0xE41E2B, 0xffffff, 0xE41E2B, 0x1d1f24]
    if (tooMany(it, Math.floor(L / every), 'bunting strings')) return
    const row = it.from_row ? [...items.values()].filter((r) => r.group === it.from_row && r.along === p.id) : []
    let strings = 0, low = Infinity
    for (let s = (it.from ?? 0) + every / 2; s < (it.to ?? L); s += every) { yield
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
    if (low < BUNTING_CLEAR) issue('low_clearance', it.id, `${Q(it.id)} hangs down to ${low.toFixed(1)} m over path ${Q(p.id)}; ${BUNTING_CLEAR} m is needed for vehicles`, { ids: [it.id, p.id], fix: 'Raise it, or less sag' })
    items.set(it.id, { id: it.id, kind: 'bunting', it, strings })
  }

  // ── 3. keep-outs: every eye-level camera has a clear circle and a clear cone in front ──
  const cams = []
  for (const c of plan.cameras || []) {
    const name = c.name || 'camera', ok3 = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)
    if (c.attach) {
      const m = /^(.+)\.gondola\[(\d+)\]$/.exec(c.attach), host = m && items.get(m[1]), n = host?.it?.gondolas ?? 12
      const why = !host ? `rides ${Q(c.attach)}, but there is no ${Q(m ? m[1] : c.attach)} in the plan` : host.kind !== 'wheel' ? `rides ${Q(m[1])}, which is a ${host.kind.replace(/_/g, ' ')}: only a wheel's gondolas can carry a camera` : +m[2] >= n ? `rides gondola ${m[2]}, but ${Q(m[1])} has ${n} (numbered from 0)` : null
      if (why) { issue('invalid_camera', name, `Camera ${Q(name)} can't be used: it ${why}`, { ids: [name, m ? m[1] : c.attach], fix: "Attach it to one of a wheel's gondolas" }); continue }
      cams.push({ ...c, attached: true, hostId: m[1] }); continue
    }
    if (c.plan) { cams.push(c); continue }
    const fov = c.fov ?? 45
    const why = !ok3(c.pos) || !ok3(c.look) ? 'its position or target is not a number' : Math.hypot(c.pos[0] - c.look[0], c.pos[1] - c.look[1], c.pos[2] - c.look[2]) < 1e-6 ? 'it looks at the point it stands on' : !(Number.isFinite(fov) && fov > 0 && fov < 170) && !c.plan ? `its field of view (${fov}°) must be between 0 and 170°` : null
    if (why) { issue('invalid_camera', name, `Camera ${Q(name)} can't be used: ${why}`, { fix: 'Fix the camera' }); continue }
    cams.push(c)
  }
  const eyeCams = cams.filter((c) => !c.plan && !c.attached && c.pos[1] < 4)
  const inCamCone = (x, z, reach = 7) => eyeCams.some((c) => {
    // the clear cone is at most 30 % of the way to what the camera looks at: a booth shot keeps its visitors
    const dx = x - c.pos[0], dz = z - c.pos[2], d = Math.hypot(dx, dz); if (d < CAM_CLEAR) return true; if (d > Math.min(reach, 0.3 * Math.hypot(c.look[0] - c.pos[0], c.look[2] - c.pos[2]))) return false
    const lx = c.look[0] - c.pos[0], lz = c.look[2] - c.pos[2], L = Math.hypot(lx, lz) || 1
    return (dx * lx + dz * lz) / (d * L) > Math.cos(((c.fov || 45) * 0.9) * Math.PI / 180)
  })
  const onPathSlow = (x, z, margin = 0) => { for (const p of paths.values()) { const n = G.nearestOnPath(p.S, x, z); if (n.d < p.width / 2 + margin) return p.id } return null }
  // the path pieces near each 8 m cell (each piece's reach is its half-width plus 6 m): built once, when the rules start
  let PIX = null; const PC = 8, PM = 6
  const pathIndex = () => {
    if (PIX) return PIX; PIX = new Map()
    for (const p of paths.values()) { const S = p.S, r = p.width / 2 + PM; for (let i = 0; i < S.length - 1; i++) { const a = S[i], b = S[i + 1]
      for (let cx = Math.floor((Math.min(a.x, b.x) - r) / PC); cx <= Math.floor((Math.max(a.x, b.x) + r) / PC); cx++) for (let cz = Math.floor((Math.min(a.z, b.z) - r) / PC); cz <= Math.floor((Math.max(a.z, b.z) + r) / PC); cz++) { const key = cx + ',' + cz; let L = PIX.get(key); if (!L) PIX.set(key, L = []); L.push(p, i) } } }
    return PIX
  }
  const onPath = (x, z, margin = 0) => {
    if (margin > PM) return onPathSlow(x, z, margin)
    const L = pathIndex().get(Math.floor(x / PC) + ',' + Math.floor(z / PC)); if (!L) return null
    for (let j = 0; j < L.length; j += 2) { const p = L[j], a = p.S[L[j + 1]], b = p.S[L[j + 1] + 1], vx = b.x - a.x, vz = b.z - a.z, L2 = vx * vx + vz * vz || 1, t = Math.max(0, Math.min(1, ((x - a.x) * vx + (z - a.z) * vz) / L2))
      if (Math.hypot(x - a.x - vx * t, z - a.z - vz * t) < p.width / 2 + margin) return p.id }
    return null
  }
  const sweeps = [...items.values()].filter((r) => r.info?.sweep)
  const inSweep = (x, z, m = SWEEP_MARGIN) => sweeps.find((r) => r.foots.some((f) => G.inBox(f, x, z, m)))

  // ── 4. rules: trees, tables, crowds ──
  const treeList = []
  // every rule item draws from its own random stream (seeded by the document seed, its kind and its id), so changing
  // one scatter's or crowd's count can't move the trees or people of another (a pinned one above all)
  let R = G.rng(seed)
  const streamOf = (it) => { R = G.rng((seed ^ parseInt(fnv(`${it.kind}:${it.id ?? ''}`), 16)) >>> 0); return R }
  globalThis.__cstage = 'rules'
  if (rules) yield* (function* () {
  // a scatter keeps clear of structures, paths, cameras and its own trees, not of another scatter's: so each is
  // placed on its own, whatever the others ask for (the trees join the shared grid once every scatter is placed)
  let own = null; const treeFoots = []
  const putTree = (x, z, h, r) => { P.push(x, 0, z, R() * 6); K.tree(P, h, [0x46612f, 0x52703a, 0x3d5628][Math.floor(R() * 3)]); P.pop(); const f = { cx: x, cz: z, hw: 0.5, hd: 0.5, yaw: 0 }; own.add(f, 'tree'); treeFoots.push(f); treeList.push({ x, z, r: r ?? h * 0.36, h, cy: h * 0.68, id: P.sid }) }
  for (const it of all.filter((x) => x.kind === 'tree_scatter')) {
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
      if (grid.hit(x, z, it.keep_clear ?? 3) || own.hit(x, z, it.keep_clear ?? 3) || onPath(x, z, 2) || inCamCone(x, z, 14)) continue
      putTree(x, z, 5 + R() * 3); placed++
    }
    // (a scatter that runs out of room says so: it isn't silently smaller than asked)
    const want = it.n ?? 100
    if (placed < want) issue('rule_unsatisfiable', it.id || 'trees', `${Q(it.id || 'trees')}: ${placed.toLocaleString('en')} of ${want.toLocaleString('en')} trees placed; there was no room left for the rest (each keeps ${it.keep_clear ?? 3} m clear of things, paths and cameras' views)`, { placed, want, level: placed < want * 0.9 ? 'warn' : 'info', fix: 'Ask for fewer, give them a bigger area, or a smaller keep_clear' })
  }
  for (const f of treeFoots) grid.add(f, 'tree')
  const tablePlaces = []
  for (const it of all.filter((x) => x.kind === 'table_rule')) {
    const poly = G.zonePoly(it.zone), area = G.polyArea(poly), per = it.per_m2 || 15
    const want = Math.min(200000, it.count ?? Math.min(it.max ?? Infinity, Math.floor(area / per)))
    // the cells looked at: the area's bounds on the site only, and at most a million of them (a huge area is walked
    // on a coarser lattice: tables still land on free ground, just further apart)
    const b0 = G.polyBounds(poly), b = [Math.max(b0[0], -site.w / 2), Math.max(b0[1], -site.d / 2), Math.min(b0[2], site.w / 2), Math.min(b0[3], site.d / 2)]
    const nAll = Math.max(0, (b[2] - b[0]) / 3.6) * Math.max(0, (b[3] - b[1]) / 3.0), coarse = Math.max(1, Math.sqrt(nAll / 1e6))
    const clear = it.keep_clear ?? 1.5; P.sid = it.id || 'tables'; let got = 0; const rej = {}; const tgrid = new G.FootGrid(8); let freeCells = 0, cells = 0
    let nCell = 0
    for (let z = b[1] + 1.5; z < b[3]; z += 3.0 * coarse) for (let x = b[0] + 1.5; x < b[2]; x += 3.6 * coarse) {
      if ((++nCell & 255) === 0) yield
      const why = !G.inPoly(poly, x, z) ? 'outside' : grid.hit(x, z, clear + 1) ? 'near ' + grid.hit(x, z, clear + 1) : onPath(x, z, clear + 0.4) ? 'path ' + onPath(x, z, clear + 0.4) : inCamCone(x, z) ? 'camera' : null
      if (why !== 'outside') cells++
      if (why) { rej[why] = (rej[why] || 0) + 1; continue }
      freeCells++
      if (got >= want || tgrid.hit(x, z, 0.5) || !G.inBox(siteBox, x, z)) continue
      P.push(x, 0, z, 0); boxes ? null : K.table(P); P.pop(); tgrid.add({ cx: x, cz: z, hw: 1.1, hd: 0.9, yaw: 0 }, it.id || 'table'); tablePlaces.push({ x, z, seats: it.seats ?? 4 }); got++
    }
    for (const t of tablePlaces) grid.add({ cx: t.x, cz: t.z, hw: 1.1, hd: 0.9, yaw: 0 }, 'table')
    const clearArea = cells ? area * freeCells / cells : 0
    if (got < want) issue('rule_unsatisfiable', it.id || 'tables', `${Q(it.id || 'tables')}: placed ${got} of ${want} tables. ${want} at 1 per ${per} m² need ${want * per} m²; the area is ${Math.round(area)} m², ${Math.round(clearArea)} m² of it ${clear} m clear of paths and structures`, { placed: got, wanted: want, need_m2: want * per, area_m2: Math.round(area), clear_m2: Math.round(clearArea), fix: 'A bigger area, or fewer tables', rejected: rej })
    items.set(it.id || 'tables', { id: it.id || 'tables', kind: 'table_rule', it, placed: got, wanted: want })
  }
  const spot = (x, z, face, kind, extra) => spots.push({ x, z, face, kind, appear: 0, ...extra })
  const free = (x, z) => G.inBox(siteBox, x, z) && !grid.hit(x, z, 0.35) && !inCamCone(x, z) && !inSweep(x, z)
  const fillZone = function* (it, poly, n, dens, face, mood) {
    const b = G.polyBounds(poly); let freeN = 0, sweepN = 0; const S = 600; const hitBy = new Set()
    for (let i = 0; i < S; i++) { const x = b[0] + R() * (b[2] - b[0]), z = b[1] + R() * (b[3] - b[1]); if (!G.inPoly(poly, x, z)) continue; const sw = inSweep(x, z); if (sw) { sweepN++; hitBy.add(sw.id) } else if (free(x, z) && !(it.keep_paths_clear && onPath(x, z))) freeN++ }
    const boxA = (b[2] - b[0]) * (b[3] - b[1]), freeA = freeN / S * boxA
    // rides: the part of the zone a ride sweeps through is kept clear, and said so
    if (sweepN && n) { const moved = Math.round(n * sweepN / Math.max(1, sweepN + freeN)); issue('motion_envelope', it.id, `${Q(it.id)} reaches into the sweep of ${[...hitBy].map(Q).join(' and ')}: ${Math.round(sweepN / S * boxA)} m² kept clear; ${moved} people stand elsewhere in the zone instead`, { ids: [it.id, ...hitBy], people: moved, fix: 'Fence the ride, or redraw the zone' }) }
    const cap = Math.floor(freeA * dens)
    if (n > cap) issue('crowd_density', it.id, freeA < 1 ? `${Q(it.id)} has no area to stand in (${Math.round(freeA)} m²): left out ${n} people` : `${Q(it.id)}: ${n} people on ${Math.round(freeA)} m² is ${(n / freeA).toFixed(1)} per m² (limit ${dens}): placed ${cap}, left out ${n - cap}`, { placed: cap, wanted: n, left_out: n - cap, fix: 'A bigger zone, or fewer people' })
    n = Math.min(n, cap); let got = 0, tries = 0
    while (got < n && tries++ < n * 30) {
      if ((tries & 1023) === 0) yield
      const x = b[0] + R() * (b[2] - b[0]), z = b[1] + R() * (b[3] - b[1])
      if (!G.inPoly(poly, x, z) || !free(x, z) || (it.keep_paths_clear && onPath(x, z))) continue
      spot(x, z, face ? G.yawToward(face[0] - x, face[1] - z) + (R() - 0.5) * 0.5 : R() * G.TAU, mood || 'stand'); got++
    }
    return got
  }
  const queueAt = (recs, total, lenRange) => {
    let got = 0; const nC = recs.reduce((a, r) => a + r.counters.length, 0), per = total != null ? Math.ceil(total / Math.max(1, nC)) : null   // n: 0 is nobody, not 'pick a length'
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
    yield; globalThis.__cstage = 'rules: ' + (it.id || it.kind); streamOf(it)
    const s0 = spots.length
    try {
    if (it.kind === 'crowd_zone') {
      const poly = G.zonePoly(it.zone), b = G.polyBounds(poly), dens = it.density_max ?? 4, face = it.face ? (Array.isArray(it.face) ? it.face : centreOf(it.face)) : null
      const n = it.n ?? 0; let got = 0
      if (it.queue) got += queueAt([...items.values()].filter((r) => r.counters?.some((c) => c.x > b[0] - 5 && c.x < b[2] + 5 && c.z > b[1] - 5 && c.z < b[3] + 5)), Math.round(n * 0.25))
      if (it.seated) for (const t of tablePlaces) { if (!G.inPoly(poly, t.x, t.z)) continue; for (let s = 0; s < t.seats && got < n; s++) { const side = s % 2 ? 1 : -1; spot(t.x + (Math.floor(s / 2) - 0.5) * 0.9, t.z + side * 0.62, side > 0 ? Math.PI : 0, 'seated'); got++ } }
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
        const inside = (l) => { for (let k = 1; k <= 8; k++) { const px = x + dx * l * k / 8, pz = z + dz * l * k / 8; if (G.nearestOnPath(p.S, px, pz).d > p.width / 2 - 0.3) return false } return true }
        while (len > 0.5 && !inside(len)) len *= 0.7
        if (len <= 0.5) len = 0
        spot(x, z, G.yawToward(dx, dz), len ? 'walk' : 'stand', { dx, dz, len }); got++
      }
      const key = `walk:${it.id || it.along}`; const wr = items.get(key) || items.set(key, { id: it.id || key, kind: 'walk', placed: 0, wanted: 0 }).get(key); wr.placed += got; wr.wanted += it.n
    }
    if (it.kind === 'seated') for (const t of tablePlaces) for (let s = 0; s < t.seats; s++) { const side = s % 2 ? 1 : -1; spot(t.x + (Math.floor(s / 2) - 0.5) * 0.9, t.z + side * 0.62, side > 0 ? Math.PI : 0, 'seated') }
    } finally { if (it.id && spots.length > s0) spotsOf.set(it.id, [s0, spots.length]) }
  }
  })()

  for (const r of items.values()) if (['walk', 'queue'].includes(r.kind) && r.wanted && r.placed < r.wanted) issue('rule_unsatisfiable', r.id, `${Q(r.id)}: placed ${r.placed} of ${r.wanted} people (left out ${r.wanted - r.placed}: no free ground ${r.kind === 'walk' ? 'on the path' : 'at the counters'})`, { placed: r.placed, wanted: r.wanted, left_out: r.wanted - r.placed })

  // ── 5. checks ──
  yield
  const solids0 = []
  globalThis.__cstage = 'checks'
  if (checks) yield* (function* () {
  const structs = [...items.values()].filter((r) => r.foots?.length)
  const fences = [...items.values()].filter((r) => r.kind === 'fence')
  const unitOf = (r) => r.group || r.id
  const ok = (a, b) => allowed.has(a + '|' + b)
  // inside the site
  // (a gate stands on the boundary by definition: it's out of site only if its centre is)
  for (const r of structs) if (r.it.entrance ? !G.inBox(siteBox, r.pos.x, r.pos.z, 0.05) : r.foots.some((f) => !G.corners(f).every(([x, z]) => G.inBox(siteBox, x, z, 0.05)))) issue('out_of_site', r.id, `${Q(r.id)} is outside the ${site.w} × ${site.d} m site`, { fix: 'Move it in' })
  // areas (crowds, tables) are on the site: one wholly or partly off it is said (its people are kept on the site)
  for (const r of items.values()) if ((r.kind === 'crowd_zone' || r.kind === 'table_rule') && r.it?.zone) {
    const poly = G.zonePoly(r.it.zone), out = poly.map(([x, z]) => Math.hypot(Math.max(0, Math.abs(x) - site.w / 2), Math.max(0, Math.abs(z) - site.d / 2)))
    const b = G.polyBounds(poly), off = b[0] > site.w / 2 || b[2] < -site.w / 2 || b[1] > site.d / 2 || b[3] < -site.d / 2
    if (off) issue('out_of_site', r.id, `${Q(r.id)}'s area is wholly outside the ${site.w} × ${site.d} m site: nobody can stand there`, { fix: 'Check the area\'s position and units' })
    else if (Math.max(...out) > 0.5) issue('out_of_site', r.id, `${Q(r.id)}'s area reaches ${Math.max(...out).toFixed(1)} m beyond the ${site.w} × ${site.d} m site: only the part on the site is used`, { fix: 'Bring the area inside' })
  }
  // overlaps between structures (relations, declared hosts and overlap_ok are fine). One finding per pair of units.
  // candidates come from the footprint grid (not every pair), so a 2,000-stall plan stays fast. Two pieces of one
  // generated group (a grid whose pitch is narrower than its stalls) overlap too, and are reported on the group.
  const pinnedUnit = (u) => !!(pinOf(byId.get(u)) || items.get(u)?.pinned)
  const pairs = new Map(), inGroup = new Map(); let nPair = 0
  yield; globalThis.__cstage = 'checks: overlaps'
  for (const a of structs) for (const fa of a.foots) {
    if ((++nPair & 255) === 0) yield
    for (const e of grid.near(fa.cx, fa.cz, Math.hypot(fa.hw, fa.hd) + 0.5)) {
      const b = items.get(e.tag); if (!b?.foots || b === a || a.id > b.id) continue
      const ua = unitOf(a), ub = unitOf(b), fb = e.f
      if (a.it.overlap_ok || b.it.overlap_ok || a.it.inside === b.id || b.it.inside === a.id || ok(a.id, b.id) || ok(ua, ub)) continue
      const dep = G.overlapDepth(fa, fb); if (!(dep > 0.05)) continue
      if (ua === ub) { if (!(inGroup.get(ua)?.depth >= dep)) inGroup.set(ua, { a: a.id, b: b.id, depth: dep, n: (inGroup.get(ua)?.n || 0) + 1 }); else inGroup.get(ua).n++; continue }
      const k = ua < ub ? ua + '|' + ub : ub + '|' + ua
      if (!(pairs.get(k)?.depth >= dep)) pairs.set(k, { a: ua < ub ? ua : ub, b: ua < ub ? ub : ua, depth: dep })
    }
  }
  const mover = (a, b) => pinnedUnit(a) && pinnedUnit(b) ? null : pinnedUnit(a) ? b : a
  for (const v of pairs.values()) { const m = mover(v.a, v.b); issue('overlap', v.a, `${Q(v.a)} and ${Q(v.b)} overlap by ${v.depth.toFixed(2)} m`, { ids: [v.a, v.b], depth: +v.depth.toFixed(2), fix: m ? `Move ${Q(m)} ${Math.ceil((v.depth + 0.3) * 10) / 10} m` : `Both are pinned: unpin one to move it` }) }
  for (const [u, v] of inGroup) issue('overlap', u, `Pieces of ${Q(u)} overlap each other: ${Q(v.a)} and ${Q(v.b)} by ${v.depth.toFixed(2)} m${v.n > 1 ? ` (${v.n} pairs)` : ''}`, { ids: [u, v.a, v.b], depth: +v.depth.toFixed(2), pairs: v.n, fix: `Space ${Q(u)}'s pieces at least ${Math.ceil((v.depth + 0.3) * 10) / 10} m further apart, or make them smaller` })
  yield; globalThis.__cstage = 'checks: fences'
  // structures across a fence line (a gate gap is the way through)
  // each fence piece asks the footprint grid what stands near it (not every structure against every fence)
  for (const fz of fences) {
    yield
    const across = new Set()
    let nP = 0
    for (const pf of fz.line) for (const e of ((++nP & 63) === 0 ? (yield, grid.near(pf.cx, pf.cz, Math.hypot(pf.hw, pf.hd) + 0.5)) : grid.near(pf.cx, pf.cz, Math.hypot(pf.hw, pf.hd) + 0.5))) {
      const r = items.get(e.tag); if (!r?.foots || r === fz || across.has(r) || ok(r.id, fz.id) || ok(unitOf(r), fz.id)) continue
      if (G.overlapDepth(pf, e.f) > 0.02) across.add(r)
    }
    for (const r of structs) if (across.has(r)) issue('overlap', r.id, `${Q(unitOf(r))} stands across fence ${Q(fz.id)}`, { ids: [unitOf(r), fz.id], fix: `Move ${Q(unitOf(r))} to one side of the fence` })
  }
  // declared containment must really contain
  for (const r of structs) { const h = r.it.inside || r.it.on; if (h) { const host = items.get(h); if (host?.foots && !r.foots.every((f) => host.foots.some((hf) => G.contains(hf, f)))) issue('overlap', r.id, `${Q(r.id)} is meant to be ${r.it.on ? 'on' : 'inside'} ${Q(h)} but sticks out`, { ids: [r.id, h] }) } }
  // fences and paths. Where a fence's line crosses a path's centre line, the panels left there (after its gaps) must
  // keep out of the path, or the path is blocked; the fix names a gap that really clears it, worked out on the same
  // panel layout the fence is built from (geom.fencePanels), so applying it makes the issue go. A fence that runs
  // along inside a path, crossing nothing, narrows it: said as narrowing (a warning only if what's left is too narrow).
  function* fencesOnPath(p) {
    const hw = p.width / 2, S = p.S
    // this path's pieces by 8 m cell, for distances from fence panels
    const IX = new Map(), C8 = 8
    for (let i = 0; i < S.length - 1; i++) { const a = S[i], b = S[i + 1]; for (let x = Math.floor((Math.min(a.x, b.x) - hw) / C8); x <= Math.floor((Math.max(a.x, b.x) + hw) / C8); x++) for (let z = Math.floor((Math.min(a.z, b.z) - hw) / C8); z <= Math.floor((Math.max(a.z, b.z) + hw) / C8); z++) { const k = x + ',' + z; let L = IX.get(k); if (!L) IX.set(k, L = []); L.push(i) } }
    const near = (a, b, m = 0) => { const out = new Set(); for (let x = Math.floor((Math.min(a[0], b[0]) - m) / C8); x <= Math.floor((Math.max(a[0], b[0]) + m) / C8); x++) for (let z = Math.floor((Math.min(a[1], b[1]) - m) / C8); z <= Math.floor((Math.max(a[1], b[1]) + m) / C8); z++) for (const i of IX.get(x + ',' + z) || []) out.add(i); return out }
    const distTo = (a, b) => { let best = Infinity; for (const i of near(a, b)) best = Math.min(best, G.segDist(a, b, [S[i].x, S[i].z], [S[i + 1].x, S[i + 1].z])); return best }
    const ends = (q) => [[q.x - q.ux * q.len / 2, q.z - q.uz * q.len / 2], [q.x + q.ux * q.len / 2, q.z + q.uz * q.len / 2]]
    const blocks = (q) => { const [a, b] = ends(q); return distTo(a, b) < hw - 0.25 }
    for (const fz of fences) {
      yield
      if (ok(fz.id, p.id) || fz.it?.on_path_ok || !Array.isArray(fz.it?.points)) continue
      const fit = fz.it, gaps = fz.gaps || [], layout = G.fencePanels(fit.points, fit.loop, fit.panel || 2.5), pts = fit.loop ? [...fit.points, fit.points[0]] : fit.points
      // where the fence line crosses the centre line (each crossing once)
      const xs = []
      for (let i = 0; i < pts.length - 1; i++) for (const j of near(pts[i], pts[i + 1])) {
        const h = G.segHit(pts[i], pts[i + 1], [S[j].x, S[j].z], [S[j + 1].x, S[j + 1].z]); if (!h || xs.some((x) => Math.hypot(x.x - h.x, x.z - h.z) < 0.5)) continue
        const fx = pts[i + 1][0] - pts[i][0], fz2 = pts[i + 1][1] - pts[i][1], L = Math.hypot(fx, fz2) || 1, sin = Math.abs((fx * S[j].tz - fz2 * S[j].tx) / L)
        xs.push({ x: h.x, z: h.z, j, reach: Math.min(hw / Math.max(sin, 0.05), 200) })
      }
      const nearX = (x, q) => Math.hypot(q.x - x.x, q.z - x.z) < x.reach + q.len
      // A crossing is "across" only if, around it, the fence reaches both edges of the path (it parts the two sides):
      // a divider laid nearly along the middle crosses the centre line too, but leaves a lane each side of it, and
      // is judged as running along the path (below), not as a wall across it.
      // (offsets measured from the line of the path where it is crossed)
      const spans = (x) => {
        const a = S[x.j], b = S[x.j + 1], L = Math.hypot(b.x - a.x, b.z - a.z) || 1, tx = (b.x - a.x) / L, tz = (b.z - a.z) / L
        let lo = Infinity, hi = -Infinity
        for (const q of layout) { if (!nearX(x, q) || G.inGap(gaps, q.x, q.z, q)) continue; for (const [px, pz] of ends(q)) { const o = tx * (pz - x.z) - tz * (px - x.x); lo = Math.min(lo, o); hi = Math.max(hi, o) } }
        return lo <= -(hw - 0.3) && hi >= hw - 0.3
      }
      for (let i = xs.length - 1; i >= 0; i--) if (!spans(xs[i])) xs.splice(i, 1)
      // what is left open at each crossing: the panels in the path there, as spans across its width (offsets from
      // its centre line), and the widest clear stretch between them. None at all: blocked. Some, but less than
      // the path: narrowed there (a gap that is too small is a narrowing, not "no gap").
      const openAt = (x) => {
        const a = S[x.j], b = S[x.j + 1], L = Math.hypot(b.x - a.x, b.z - a.z) || 1, tx = (b.x - a.x) / L, tz = (b.z - a.z) / L, iv = []
        for (const q of layout) { if (!nearX(x, q) || G.inGap(gaps, q.x, q.z, q) || !blocks(q)) continue; const os = ends(q).map(([px, pz]) => tx * (pz - x.z) - tz * (px - x.x)); iv.push([Math.max(-hw, Math.min(...os) - (fit.thick || 0.1) / 2), Math.min(hw, Math.max(...os) + (fit.thick || 0.1) / 2)]) }
        if (!iv.length) return hw * 2
        iv.sort((u, v) => u[0] - v[0]); let open = 0, at = -hw
        for (const [lo, hi] of iv) { open = Math.max(open, lo - at); at = Math.max(at, hi) }
        return Math.max(open, hw - at)
      }
      const MIN_OPEN = 0.9   // narrower than a person: no way through
      const opens = new Map(xs.map((x) => [x, openAt(x)]))
      const blockedAt = xs.filter((x) => opens.get(x) < MIN_OPEN)
      const narrowAt = xs.filter((x) => opens.get(x) >= MIN_OPEN && opens.get(x) < p.width - 0.5)
      if (blockedAt.length) {
        // the gap that clears each crossing: grown until no panel near it is left in the path
        const fixes = blockedAt.map((x) => {
          const at = [+x.x.toFixed(1), +x.z.toFixed(1)]; let w = Math.ceil(2 * x.reach + 1)
          while (w < 2 * x.reach + 400 && layout.some((q) => nearX(x, q) && !G.inGap([...gaps, { at, width: w }], q.x, q.z, q) && blocks(q))) w += 0.5
          return { at, width: w }
        })
        const x0 = blockedAt[0]
        issue('blocked_path', fz.id, `Fence ${Q(fz.id)} runs across path ${Q(p.id)} at (${x0.x.toFixed(1)}, ${x0.z.toFixed(1)})${blockedAt.length > 1 ? ` and ${blockedAt.length - 1} more place${blockedAt.length > 2 ? 's' : ''}` : ''}: there is no gap where the path goes through`, { ids: [fz.id, p.id], path: p.id, at: fixes[0].at, gaps: fixes, fix: `Give ${Q(fz.id)} ${fixes.length > 1 ? 'gaps' : 'a gap'} there (gaps: [${fixes.map((g) => `{ at: [${g.at[0]}, ${g.at[1]}], width: ${g.width} }`).join(', ')}]), or move the path` })
      }
      if (narrowAt.length) {
        const x0 = narrowAt[0], left = Math.min(...narrowAt.map((x) => opens.get(x))), need = Math.min(FIRE_LANE, p.width)
        issue('path_narrowed', fz.id, `Fence ${Q(fz.id)} crosses path ${Q(p.id)} at (${x0.x.toFixed(1)}, ${x0.z.toFixed(1)})${narrowAt.length > 1 ? ` and ${narrowAt.length - 1} more place${narrowAt.length > 2 ? 's' : ''}` : ''} through a gap that leaves ${left.toFixed(1)} m of its ${p.width} m clear`, { ids: [fz.id, p.id], path: p.id, at: [+x0.x.toFixed(1), +x0.z.toFixed(1)], clear: +left.toFixed(1), level: left < need ? 'warn' : 'info', fix: `Widen the gap in ${Q(fz.id)} to at least ${Math.ceil(2 * x0.reach + 1)} m` })
      }
      // panels inside the path away from any crossing: the fence runs along inside it
      let along = 0, closest = Infinity
      for (const q of layout) { if (G.inGap(gaps, q.x, q.z, q) || xs.some((x) => nearX(x, q))) continue; const [a, b] = ends(q), d = distTo(a, b); if (d < hw - 0.25) { along += q.len; closest = Math.min(closest, d) } }
      if (along > 0) {
        const left = hw + closest, need = Math.min(FIRE_LANE, p.width)
        issue('path_narrowed', fz.id, `Fence ${Q(fz.id)} runs along inside path ${Q(p.id)} for ${along.toFixed(0)} m: ${left.toFixed(1)} m of its ${p.width} m is left clear beside it`, { ids: [fz.id, p.id], path: p.id, clear: +left.toFixed(1), level: left < need ? 'warn' : 'info', fix: `Move ${Q(fz.id)} ${(hw - closest).toFixed(1)} m out to the path's edge, or mark the path narrower` })
      }
    }
  }
  yield; globalThis.__cstage = 'checks: paths'
  // paths blocked by structures (arches stand over paths: only their legs count; a grid's own aisles are its own)
  for (const p of paths.values()) {
    yield
    const hits = new Map()
    for (const s of p.S) for (const e of grid.near(s.x, s.z, p.width / 2)) {
      const tag = e.tag, r = items.get(tag); if (!r?.foots || (p.it.group && r.group === p.it.group)) continue
      const intrude = p.width / 2 - G.distToBox(e.f, s.x, s.z); if (intrude > 0.25 && !(hits.get(tag)?.intrude >= intrude)) hits.set(tag, { ...s, intrude })
    }
    yield* fencesOnPath(p)
    const byGroup = new Map()
    for (const [tag, s] of hits) { const r = items.get(tag); if (!r || r.it.on_path_ok || ok(tag, p.id)) continue; const k = unitOf(r); if (!byGroup.has(k)) byGroup.set(k, []); byGroup.get(k).push({ tag, s }) }
    for (const [k, L] of byGroup) {
      const worst = L.reduce((a, b) => (b.s.intrude > a.s.intrude ? b : a)), dep = Math.min(worst.s.intrude, p.width)
      issue('blocked_path', k, `${L.length > 1 ? `${L.length} of ${Q(k)}` : Q(k)} ${L.length > 1 ? 'take' : 'takes'} ${dep.toFixed(2)} m of path ${Q(p.id)}'s ${p.width} m, near (${worst.s.x.toFixed(0)}, ${worst.s.z.toFixed(0)})`, { ids: [k, p.id], path: p.id, depth: +dep.toFixed(2), parts: L.map((x) => x.tag), fix: `Move ${Q(k)} ${(dep + 0.3).toFixed(1)} m off the path, or move the path` })
    }
  }
  // fire lanes: a gap people would use, narrower than a lane, between two separate things (or between the two sides
  // of one row that face each other). Measured from every side of every footprint: rays go straight out from points
  // half a metre apart along each side, and the first thing each meets within a lane's width is what lines that lane
  // with it. So a neighbour turned 6° (or any angle), a curve of stalls and a mixed layout are measured the same way
  // as a grid. A lane is as long as the run of rays that find the same pair (gaps in the run narrower than a lane
  // don't break it); the narrowest point of the run is what's said.
  // The width needed depends on the site: an emergency lane (4 m) on an outdoor site; an aisle (1.2 m) on a stand
  // (site.use 'stand', which a site 30 m or less across is taken to be unless it says otherwise).
  yield; globalThis.__cstage = 'checks: fire lanes'
  const onStand = site.use === 'stand', LANE = onStand ? STAND_AISLE : FIRE_LANE
  const laneNeed = onStand ? `an aisle on a stand needs ${STAND_AISLE} m (site.use is ${Q(site.use)})` : `an emergency lane needs ${FIRE_LANE} m`
  const LX = [], LZ = [], LA = [], LG = [], LP = []; let nLane = 0
  // 2D ray against a footprint: the distance along (dx, dz) to where it enters f, or Infinity
  // (a ray that starts inside a footprint returns -1: if that is what the unit stands on or in, a deck, a raised
  // floor, a tent, or its own on / inside host, it is not a side of a lane and is passed over, so rows on a deck or
  // in a tent are measured against each other as on the ground; anything else touching or overlapping it closes
  // the lane there, as before)
  const ray2 = (ox, oz, dx, dz, f) => {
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
  const hostsOf = (r) => { const it = r.it || {}, u = items.get(unitOf(r))?.it || {}; return [it.on, it.inside, u.on, u.inside] }
  const floorOf = (a, b) => FLOORS.has(b.kind) || hostsOf(a).includes(b.id)
  // Units with a front (where people stand): the gap behind two of them back to back is a service gap, not a lane
  const FRONTED = new Set(['stall', 'shop', 'stage', 'toilet_block'])
  const backOf = (r, dx, dz) => FRONTED.has(r.kind) && Math.sin(r.pos.yaw) * dx + Math.cos(r.pos.yaw) * dz < -0.7
  // (the step yields by work done, rays × candidates, not by units: one big unit with many neighbours is many rays)
  let laneWork = 0
  for (const a of structs) { if (a.info?.small || a.info?.over) continue
    nLane++
    for (const fa of a.foots) {
      const cand = []
      for (const e of grid.near(fa.cx, fa.cz, Math.hypot(fa.hw, fa.hd) + LANE)) { const b = items.get(e.tag); if (b?.foots && b !== a && !b.info?.small && !b.info?.over) cand.push({ f: e.f, b }) }
      if (!cand.length) continue
      for (const [nx, nz] of EDGES) {
        const [wx, wz] = G.rot(nx, nz, fa.yaw), half = nx ? fa.hd : fa.hw, n = Math.max(2, Math.ceil(2 * half / 0.5))
        // canonical lane direction (a line has two normals: fold to one) and its tangent
        let ang = Math.atan2(wz, wx); if (ang < 0) ang += Math.PI; if (ang >= Math.PI) ang -= Math.PI
        const tx = -Math.sin(ang), tz = Math.cos(ang)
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
  const find = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i] } return i }
  const laneKey = (x, z) => (x + 32768) * 65536 + (z + 32768), LH = new Map(); for (let i = 0; i < nS; i++) { const k = laneKey(Math.floor(LX[i] / SC2), Math.floor(LZ[i] / SC2)); let c = LH.get(k); if (!c) LH.set(k, c = []); c.push(i) }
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
    const far = (k) => { let best = k, d = -1; for (const j of list) { const e = (LX[j] - LX[k]) ** 2 + (LZ[j] - LZ[k]) ** 2; if (e > d) { d = e; best = j } } return [best, Math.sqrt(d)] }
    const [e1] = far(list[0]), [, len] = far(e1), run = len + 0.5
    if (run < LANE_RUN) continue
    let w = list[0]; for (const j of list) if (LG[j] < LG[w]) w = j
    const a = LP[2 * w], b = LP[2 * w + 1], ua = unitOf(a), ub = unitOf(b), gap = LG[w]
    // one issue per run, naming the pair of pieces where it is narrowest; one per pair of pieces, the worst
    const pair = a.id < b.id ? [a.id, b.id] : [b.id, a.id], k = pair[0] + '|' + pair[1]
    if (!(worstLane.get(k)?.gap <= gap)) worstLane.set(k, { u1: ua < ub ? ua : ub, u2: ua < ub ? ub : ua, gap, run, pair })
  }
  // more than 50 narrow lanes (a big grid): one issue that lists them, narrowest first, so the list stays readable
  if (worstLane.size > 50) {
    const L = [...worstLane.values()].sort((p, q) => p.gap - q.gap || (p.pair[0] + p.pair[1] < q.pair[0] + q.pair[1] ? -1 : 1)), w = L[0], ids = [...new Set(L.flatMap((l) => [l.u1, l.u2]))]
    issue('fire_lane', w.u1, `${L.length.toLocaleString('en')} lanes are too narrow (on ${ids.length.toLocaleString('en')} units): the narrowest, between ${Q(w.pair[0])} and ${Q(w.pair[1])}, is ${w.gap.toFixed(2)} m wide for ${w.run.toFixed(0)} m; ${laneNeed}`,
      { ids: ids.slice(0, 200), count: L.length, gap: +w.gap.toFixed(2), need: LANE, fix: 'Space the units out (a wider pitch or aisle), or group them into blocks with full-width lanes between' })
    worstLane.clear()
  }
  for (const { u1, u2, gap, run, pair } of worstLane.values()) {
    const m = u1 === u2 ? null : mover(u2, u1)
    if (u1 === u2) issue('fire_lane', u1, `The lane between ${pair[0] !== u1 && pair[1] !== u1 ? `${Q(pair[0])} and ${Q(pair[1])}, two pieces of ${Q(u1)},` : `the two sides of ${Q(u1)}`} is ${gap.toFixed(2)} m wide for ${run.toFixed(0)} m; ${laneNeed}`, { ids: [u1], gap: +gap.toFixed(2), need: LANE, fix: pinnedUnit(u1) ? `${Q(u1)} is pinned: unpin it to widen the lane` : `Move one side of ${Q(u1)} ${(LANE - gap).toFixed(1)} m out (a bigger setback or a wider path)` })
    else issue('fire_lane', u1, `The lane between ${Q(u1)} and ${Q(u2)} is ${gap.toFixed(2)} m wide for ${run.toFixed(0)} m; ${laneNeed}`, { ids: [u1, u2], gap: +gap.toFixed(2), need: LANE, fix: m ? `Move ${Q(m)} ${(LANE - gap).toFixed(1)} m` : `Both are pinned: unpin one to widen the lane` })
  }
  yield; globalThis.__cstage = 'checks: entrances'
  // entrances: the way in must be clear for 25 m and must meet a path
  for (const r of structs) if (r.it.entrance && r.opening) {
    const o = r.opening, inward = r.it.inward ?? -1, dx = Math.sin(o.yaw) * inward, dz = Math.cos(o.yaw) * inward
    const lane = { cx: o.x + dx * 13, cz: o.z + dz * 13, hw: o.width * 0.35, hd: 12, yaw: o.yaw }
    const blockers = [...new Set(structs.filter((s) => s !== r && s.foots.some((f) => G.overlapDepth(f, lane) > 0.1)).map(unitOf))]
    if (blockers.length) issue('entrance_blocked', r.id, `The way in through ${Q(r.id)} runs into ${QL(blockers)} within 25 m`, { ids: [r.id, ...blockers], fix: 'Leave a clear lane from the gate to a path' })
    const near = [...paths.values()].some((p) => G.nearestOnPath(p.S, o.x + dx * 4, o.z + dz * 4).d < p.width / 2 + 2)
    if (!near) issue('entrance_blocked', r.id, `No path starts at ${Q(r.id)}`, { ids: [r.id], fix: 'Start a path at the gate' })
  }
  yield; globalThis.__cstage = 'checks: cameras'
  // cameras: on the site, not under the ground or inside something, not touching a surface, not staring into something close
  const solids = structs.flatMap((r) => r.solids.map((s) => ({ ...s, r }))); solids0.push(...solids)
  const insideOf = (x, y, z) => solids.find((s) => y >= s.y0 && y < s.y1 && G.inBox(s, x, z))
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
  const boxOf = (W, r, flat = false) => { const m = W.elements, f = flat ? 0 : 1, hx = 0.5 * (Math.abs(m[0]) + Math.abs(m[4]) + f * Math.abs(m[8])), hy = 0.5 * (Math.abs(m[1]) + Math.abs(m[5]) + f * Math.abs(m[9])), hz = 0.5 * (Math.abs(m[2]) + Math.abs(m[6]) + f * Math.abs(m[10])); return { cx: m[12], cz: m[14], hw: hx, hd: hz, yaw: 0, y0: m[13] - hy, y1: m[13] + hy, r } }
  const Wm = P.top.clone()
  // The built world, for the camera checks: every part that doesn't move, as a box, unless it lies wholly inside a
  // solid of its own structure (that solid already stands for it). So what sticks out of a structure's solids (an
  // arch's top truss, a stage's speaker stacks, a tent's ridge) counts, and so do fences, wraps, poles, bunting,
  // banners and tables. One index serves both the shot checks (what blocks a view) and the move checks.
  // Kept as numbers (packed arrays), not one object per part: a plan of 100,000 parts made that many boxes and as
  // many string keys every build, and the garbage cost a 50-70 ms collection now and then at the start of the next
  // build. A box object is made only when a check reads that part (partBox).
  const PC = 16, cellKey = (x, z) => (x + 32768) * 65536 + (z + 32768)
  const PBx = [], PBz = [], PBw = [], PBd = [], PB0 = [], PB1 = [], PBo = [], owners = [], PG = new Map(), PBlo = [Infinity, Infinity], PBhi = [-Infinity, -Infinity]
  const needWorld = cams.some((c) => !c.plan) || (plan.camera_paths || []).length
  if (needWorld) {
    const ownerIx = new Map(); let k = 0
    // (only a structure's solids are in the solid list; another record's solids, a fence's, stand for nothing here)
    const structSet = new Set(structs), grown = new Map()
    const inOwn = (cx, cz, hw, hd, y0, y1, rec) => {
      if (!structSet.has(rec) || !rec.solids?.length) return false
      let G2 = grown.get(rec); if (!G2) grown.set(rec, G2 = rec.solids.map((sd) => ({ ...sd, hw: sd.hw + 0.01, hd: sd.hd + 0.01 })))
      for (const sd of G2) if (y0 >= sd.y0 - 0.01 && y1 <= sd.y1 + 0.01 && G.inBox(sd, cx - hw, cz - hd) && G.inBox(sd, cx + hw, cz - hd) && G.inBox(sd, cx + hw, cz + hd) && G.inBox(sd, cx - hw, cz + hd)) return true
      return false
    }
    for (const p of P.list) {
      if ((++k & 4095) === 0) yield
      if (p.move != null) continue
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
  const PBobj = []
  /** Part k as a box: { cx, cz, hw, hd, yaw, y0, y1, r (its owner), rec, part }. */
  const partBox = (k) => PBobj[k] || (PBobj[k] = { cx: PBx[k], cz: PBz[k], hw: PBw[k], hd: PBd[k], yaw: 0, y0: PB0[k], y1: PB1[k], r: owners[PBo[k]].r, rec: owners[PBo[k]].rec, part: true })
  /** The part boxes within d (in x, z) of a point. */
  const partsNear = (x, z, d) => { const out = new Set(); for (let i = Math.floor((x - d) / PC); i <= Math.floor((x + d) / PC); i++) for (let j = Math.floor((z - d) / PC); j <= Math.floor((z + d) / PC); j++) for (const b of PG.get(cellKey(i, j)) || []) out.add(b); return [...out].map(partBox) }
  for (const c of cams) {
    if (c.plan || c.attached) continue
    yield; globalThis.__cstage = 'camera ' + c.name
    const [x, y, z] = c.pos
    if (Math.hypot(x, z) > 3 * siteMax) { issue('out_of_site', c.name, `Camera ${Q(c.name)} is ${Math.round(Math.hypot(x, z))} m from the site`, { fix: 'Bring it closer' }); continue }
    if (y < 0) { issue('camera_inside', c.name, `Camera ${Q(c.name)} is under the ground (y ${y})`, { fix: 'Raise it' }); continue }
    const inside = insideOf(x, y, z)
    if (inside) { issue('camera_inside', c.name, `Camera ${Q(c.name)} is inside ${Q(inside.r.id)}`, { ids: [c.name, inside.r.id], fix: 'Move it out' }); continue }
    const lookD = Math.hypot(c.look[0] - x, c.look[1] - y, c.look[2] - z), withinC = Math.max(1, Math.min(12, lookD * 0.5))
    const occ = occlusion(c, [...solids, ...partsNear(x, z, withinC + 1)], treeList)
    if (y < 0.3 || occ.nearest < 0.3) issue('near_clip', c.name, y < 0.3 ? `Camera ${Q(c.name)} is at ground level (y ${y}): the ground clips` : `Camera ${Q(c.name)} is ${occ.nearest.toFixed(2)} m from ${Q(occ.nearestBy)}: it will clip`, { fix: 'Move it back' })
    if (occ.frac > 0.3) issue('camera_occluded', c.name, `${Math.round(occ.frac * 100)} % of camera ${Q(c.name)}'s view is blocked within ${occ.within} m (${QL(occ.by, 2)})${c.aspect ? '' : ', judged on a 16:9 frame because the camera names no aspect'}`, { ids: [c.name, ...occ.by], fix: c.aspect ? 'Move the camera or the obstruction' : 'Move the camera or the obstruction, or give the camera its aspect (9/16 for Reels)' })
    if (movers.length && occ.frac <= 0.3) {
      const look = Math.hypot(c.look[0] - x, c.look[1] - y, c.look[2] - z), within = Math.max(1, look * 0.5)
      const near = movers.filter((g) => Math.hypot(g.piv[0] - x, g.piv[1] - y, g.piv[2] - z) - g.reach < within)
      if (near.length) {
        const TT = Math.min(240, Math.max(...near.map((g) => motionPeriod(g.mv.motion)))), minP = Math.min(...near.map((g) => motionPeriod(g.mv.motion)))
        const NS = Math.min(480, Math.max(24, Math.ceil(TT / (minP / 12)))), dt = TT / NS, fr = []; const who = new Set()
        for (let k = 0; k < NS; k++) {
          yield
          const posed = []; for (const g of near) for (const p of g.ps) { const b = boxOf(poseMove(g.mv, p.m, k * dt, Wm), g.r, p.prim === 'plane'); if (Math.hypot(b.cx - x, b.cz - z) - Math.hypot(b.hw, b.hd) < within) posed.push(b) }
          const o = occlusion(c, posed, [], { within }); fr.push(o.frac); if (o.frac > 0.3) o.by.forEach((b) => who.add(b))
        }
        const hit = fr.map((f) => f > 0.3), n = hit.filter(Boolean).length
        if (n) {
          const wins = []; for (let k = 0; k < NS; k++) if (hit[k]) { if (wins.length && wins[wins.length - 1][1] === +(k * dt).toFixed(2)) wins[wins.length - 1][1] = +((k + 1) * dt).toFixed(2); else wins.push([+(k * dt).toFixed(2), +((k + 1) * dt).toFixed(2)]) }
          const worst = Math.round(Math.max(...fr) * 100), whoL = QL([...who], 2)
          issue('camera_occluded', c.name, n === NS ? `${worst} % of camera ${Q(c.name)}'s view is blocked by ${whoL} as it moves, the whole time` : `Camera ${Q(c.name)}'s view is blocked by ${whoL} (up to ${worst} %) part of the time: t = ${wins.slice(0, 4).map(([a2, b2]) => `${a2}–${b2} s`).join(', ')}${wins.length > 4 ? ` and ${wins.length - 4} more` : ''} of every ${+TT.toFixed(1)} s`, { ids: [c.name, ...who], windows: wins, period: +TT.toFixed(2), share: +(n / NS).toFixed(2), fix: 'Move the camera, or time the shot outside those moments' })
        }
      }
    }
  }
  yield; globalThis.__cstage = 'checks: camera paths'
  // what a camera can fly into: every structure's solids, every ride's sweep, and every built part that isn't a
  // structure's (fence panels, poles, bunting strings and flags, banners, trees, tables): the built world itself,
  // so no kind of thing can be left out of the check. A structure counts by its solids (an open tent can be entered).
  const moves = plan.camera_paths || [], riders = cams.filter((c) => c.attached)
  if (moves.length || riders.length) {
    const OB = [...solids, ...sweeps.flatMap((r) => r.foots.map((f) => ({ ...f, y0: 0, y1: r.y0 + r.h, r, sweep: true })))]
    for (const tr of treeList) OB.push({ cx: tr.x, cz: tr.z, hw: tr.r, hd: tr.r, yaw: 0, y0: tr.cy - tr.r, y1: tr.cy + tr.r, r: { id: tr.id || 'trees' } })
    // (the built parts come from the shared part index, PG, whose cells are the same 16 m: index OB.length + k is
    // part k, read through ob())
    const SC = PC, SG = new Map(), nOB = OB.length, ob = (j) => (j < nOB ? OB[j] : partBox(j - nOB)); let lo = [...PBlo], hi = [...PBhi]
    for (let i = 0; i < OB.length; i++) {
      if ((i & 4095) === 0) yield
      const fb = G.footBounds(OB[i]); lo = [Math.min(lo[0], fb[0]), Math.min(lo[1], fb[1])]; hi = [Math.max(hi[0], fb[2]), Math.max(hi[1], fb[3])]
      for (let x = Math.floor(fb[0] / SC); x <= Math.floor(fb[2] / SC); x++) for (let z = Math.floor(fb[1] / SC); z <= Math.floor(fb[3] / SC); z++) { const key = cellKey(x, z); let L = SG.get(key); if (!L) SG.set(key, L = []); L.push(i) }
    }
    const inCell = (x, z, out) => { for (const j of SG.get(cellKey(x, z)) || []) out.add(j); for (const k of PG.get(cellKey(x, z)) || []) out.add(nOB + k); return out }
    // the cells a straight piece of a move crosses (clipped to where there is anything: a key 50 km out costs nothing)
    const cellsOn = (a, b) => {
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
  })()
  // the art's issues: once per (check, surface), by set lookup (5000 signs × 5000 issues was a 200 ms loop); the same
  // finding on many signs (one missing font across a pole row) is said once, naming how many and which
  yield; globalThis.__cstage = 'checks: art issues'
  if (atlas) {
    const have = new Set(issues.map((i) => i.check + '|' + i.id)), groups = new Map(); let k = 0
    for (const a of atlas.issues) {
      if ((++k & 1023) === 0) yield
      const key = a.check + '|' + a.id; if (have.has(key)) continue; have.add(key)
      const g = a.check + '|' + a.msg; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(a)
    }
    for (const list of groups.values()) {
      const a = list[0], lvl = a.level || a.extra?.level
      if (list.length <= 50) { for (const b2 of list) issue(b2.check, b2.id, b2.msg, { fix: b2.fix, ...(b2.extra || {}), ...(lvl ? { level: lvl } : {}) }); continue }
      const ids = list.map((b2) => b2.id)
      issue(a.check, a.id, `${a.msg} (on ${ids.length.toLocaleString('en')} surfaces: ${QL(ids, 3)})`, { fix: a.fix, ...(a.extra || {}), ids: ids.slice(0, 200), count: ids.length, ...(lvl ? { level: lvl } : {}) })
    }
  }
  for (let k = 0; k < issues.length; k++) { if ((k & 1023) === 1023) yield; const i = issues[k]; i.msg = cleanText(i.msg); if (i.fix) i.fix = cleanText(i.fix); i.id = String(i.id); if (i.ids) i.ids = i.ids.map((x) => String(x)) }   // ids are data: exactly as written
  return { parts: P, items, paths, spots, spotsOf, issues, cams, site, trees: treeList, solids: solids0, plan, ms: performance.now() - T0 }
}

/** A camera riding a wheel's gondola, at time t: pos and look are relative to the gondola (wheel.gondola[i]). The
 *  one place this is worked out: the checks (compile) and the renders and budgets (run.js) both use it. */
export function gondolaPeriod(it) { const spin = it.spin ?? (it.turn_s_per_rev ? 2 * Math.PI / it.turn_s_per_rev : 0.06); return Math.abs(2 * Math.PI / (spin || 0.06)) }
export function gondolaCam(c, t, rec) {
  const m = /^(.+)\.gondola\[(\d+)\]$/.exec(c.attach || ''); if (!m || !rec) return null
  const it = rec.it, R0 = (it.r ?? 14) - 1.2, cy = it.hub_h ?? (it.r ?? 14) + 2.5, n = it.gondolas ?? 12, spin = it.spin ?? (it.turn_s_per_rev ? 2 * Math.PI / it.turn_s_per_rev : 0.06)
  const a = 2 * Math.PI * (+m[2]) / n + t * spin, ly = cy + Math.sin(a) * R0, lz = Math.cos(a) * R0
  const toW = (px, py, pz) => { const [ox, oz] = G.rot(px, lz + pz, rec.pos.yaw); return [rec.pos.x + ox, ly + py, rec.pos.z + oz] }
  return { ...c, pos: toW(...c.pos), look: toW(...c.look) }
}

/** A cheap occlusion test: a 9 × 5 fan of rays from the camera against solids and tree crowns. A ray is blocked
 *  when it hits something within 12 m (or half the way to the target). Also returns the nearest surface straight
 *  ahead (for near_clip). A solid the camera stands in (an open tent) is skipped. */
export function occlusion(c, solids, trees, opts = {}) {
  const [px, py, pz] = c.pos, [lx, ly, lz] = c.look, fwd = norm([lx - px, ly - py, lz - pz])
  const upRef = Math.abs(fwd[1]) > 0.999 ? [0, 0, -1] : [0, 1, 0]
  const right = norm(cross(fwd, upRef)), up = cross(right, fwd)
  const look = Math.hypot(lx - px, ly - py, lz - pz), within = opts.within ?? Math.max(1, Math.min(12, look * 0.5)), fov = (c.fov || 45) * Math.PI / 180, asp = c.aspect || 16 / 9
  // skip only what surrounds the camera rather than stands between it and the view: any box right over or under
  // the spot it stands on (the box it is in, the floor or deck under it, the roof or canopy over it: the inside of
  // where it stands). What stands beside it is judged like anything else, the structure it shoots from included: a
  // tent's walls and a wheel's legs a step away block a view as surely as another structure's
  const reach = (s) => G.distToBox(s, px, pz) < within
  const live = solids.filter((s) => reach(s) && !G.inBox(s, px, pz))
  trees = trees.filter((tr) => Math.hypot(tr.x - px, tr.z - pz) - tr.r < within)
  let hit = 0, tot = 0, nearest = Infinity, nearestBy = null; const by = new Set()
  for (let i = 0; i < 9; i++) for (let j = 0; j < 5; j++) {
    const sx = Math.tan(fov / 2) * asp * (i / 4 - 1), sy = Math.tan(fov / 2) * (j / 2 - 1)
    const d = norm([fwd[0] + right[0] * sx + up[0] * sy, fwd[1] + right[1] * sx + up[1] * sy, fwd[2] + right[2] * sx + up[2] * sy]); tot++
    let best = Infinity, who = null
    for (const s of live) { const t = rayBox(c.pos, d, s); if (t < best) { best = t; who = s.r.group || s.r.id } }
    for (const tr of trees) { const t = raySphere(c.pos, d, [tr.x, tr.cy, tr.z], tr.r); if (t < best) { best = t; who = tr.id || 'trees' } }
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
 *  The rules (a pin is a person's; Claude never undoes it):
 *   - A proposal must name the version it was made against (a plan with no version is version 0); an older, newer
 *     or missing version is refused whole. A proposal that isn't { base_version, set, add, remove } is refused whole.
 *   - `pinned` and `id` are never changed by a proposal (only a person pins, unpins or renames), and an added item
 *     can't reuse an id or arrive pinned.
 *   - A pinned item's fields are refused: `pinned: true` locks everything but its look (art, sign, colours);
 *     `pinned: ['pos', 'size', 'rot']` locks those fields and everything that places them (on, rel, along…).
 *     A pin that is neither true nor a list ("true", 1) is read as true.
 *   - Then the result is built, and every part each pinned item makes (each pole of a pinned row, each panel of a
 *     pinned fence, each flag of pinned bunting) is compared with before. A change that alters any of them, by any
 *     route (the riser it stands on, the path its row follows, the gate its fence opens for, the grid whose aisle
 *     its bunting hangs over, something new in a slot it fills) is found and refused.
 *   - Removing something another item is placed from is refused (it would orphan it).
 *  Everything else applies; each refusal is an issue. The input plan is never modified (undo = keep it). */
// what a pin leaves free: how a thing looks, never where it is or how big. A fence's wrap, a shop's awning, a pole
// row's banner and flag are its dressing (a change that would still move a built part is caught by the build check)
const LOOK_FIELDS = new Set(['art', 'sign', 'names', 'color', 'colors', 'tint', 'flags', 'awning', 'awnings', 'wrap', 'banner', 'flag', 'label', 'note', 'title', 'mood'])
const PLACE_FIELDS = ['at', 'on', 'attach', 'hang', 'rel', 'along', 'from', 'to', 'points', 'zone', 'side', 'setback', 'offset', 'lift', 'x_off', 'gap', 'from_row', 'shape', 'loop', 'curve', 'inside', 'center', 'gaps']
const PIN_FIELDS = { pos: PLACE_FIELDS, at: PLACE_FIELDS, rot: ['yaw', 'face'], rot_deg: ['yaw', 'face'], yaw: ['yaw', 'face'],
  size: ['w', 'd', 'h', 'span', 'r', 'size', 'stall', 'n', 'rows', 'cols', 'pitch', 'aisle', 'back', 'storeys', 'width', 'panel', 'every', 'deck', 'hull', 'arm', 'pivot_h', 'thick'] }
const REFS = (it) => [it.on, it.attach, it.hang, it.along, it.from_row, it.for, it.inside, it.face?.toward, it.face?.path, ...(it.rel ? Object.values(it.rel) : []), ...[].concat(it.along || []), ...(Array.isArray(it.gaps) ? it.gaps : []).map((g) => g?.item)].filter((v) => typeof v === 'string').map((v) => v.split(/[.:]/)[0])

const fnv = (str) => { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) } return (h >>> 0).toString(16) }
/** The plan as the pin check sees it: first every unnamed pinned item is named by its place among the unnamed items
 *  (a proposal can't reorder, remove or rename those: set and remove need an id, add appends); then the plan is
 *  validated exactly as a build would (an item a change makes invalid is gone, and so is what's placed from it);
 *  then the look fields of what's left are dropped (a sign, a colour, flags: a pinned item's look stays editable,
 *  and a valid look can't move anything). */
const UNNAMED = (k) => `unnamed[${k}]`
function pinView(plan) {
  let u = 0
  const named = (Array.isArray(plan?.items) ? plan.items : []).map((x) => {
    if (!x || typeof x !== 'object' || Array.isArray(x)) return x
    if (typeof x.id === 'string' && RESERVED_ID.test(x.id)) return null   // (refused in the real build too: it can't pose as an unnamed pin here)
    if (typeof x.id !== 'string' || !x.id) { const k = u++; if (pinOf(x)) return { ...x, id: UNNAMED(k) } }
    return x
  })
  // (a pinned item keeps its look here: a look change that moves or removes one of its built parts, a wrap that
  // raises the posts, a banner that takes the lamps off, is seen and refused; one that only adds dressing is not)
  const V = prepareInternal({ ...plan, items: named }).plan; OWN_COPIES.add(V); return V
}
// the engine's own copies of a plan (with unnamed pins named), which may use the reserved ids
const OWN_COPIES = new WeakSet()
/** What every pinned item is, as built, from one full build without art: for `pinned: true` (and any pinned item
 *  whose kind has no placed record: a path, an area, a generator) every part it makes (its matrix to the millimetre),
 *  the line of a path, the outline of an area and how many it placed; for a list of locks, those parts of its
 *  placement. A generator: compile steps (pinPrints runs it in one go; the async version a slice at a time). */
function* pinPrintsSteps(plan) {
  const V = pinView(plan)
  const its = V.items.filter((x) => x && typeof x === 'object' && typeof x.id === 'string')
  const pins = new Map(its.filter((x) => pinOf(x)).map((x) => [x.id, { how: pinOf(x), kind: x.kind }]))
  if (!pins.size) return new Map()
  const C = yield* compileSteps(V, { rules: [...pins.values()].some((p) => RULE_KINDS.includes(p.kind)), checks: false })
  // each part is hashed from its id and its matrix to the millimetre (numbers hashed as integers, not printed:
  // printing them was most of the cost); a pin's parts are compared as a sorted list of those hashes
  const parts = new Map([...pins.keys()].map((id) => [id, []])), W = new THREE_M4()
  const hashPart = (sid, e) => { let h = 2166136261; for (let i = 0; i < sid.length; i++) { h ^= sid.charCodeAt(i); h = Math.imul(h, 16777619) } for (let i = 0; i < 16; i++) { const q = Math.round(e[i] * 1000) | 0; h ^= q & 0xffff; h = Math.imul(h, 16777619); h ^= q >>> 16; h = Math.imul(h, 16777619) } return h >>> 0 }
  let k = 0
  for (const p of C.parts.list) {
    if ((++k & 8191) === 0) yield
    const sid = String(p.sid ?? ''), cut = sid.indexOf('/'), root = cut < 0 ? sid : sid.slice(0, cut), L = parts.get(root); if (!L) continue
    const m = p.move != null ? W.copy(C.parts.moves.get(p.move).pivot).multiply(p.m) : p.m
    L.push(hashPart(sid, m.elements))
  }
  const out = new Map(), f = (v) => (+(v || 0)).toFixed(3); out.parts = C.parts.list.length
  for (const [id, { how }] of pins) {
    yield
    const recs = [...C.items.values()].filter((r) => (r.id === id || r.group === id) && r.pos).sort((a, b) => (a.id < b.id ? -1 : 1))
    if (how === true || !recs.length) {
      const L = parts.get(id).sort((x, y) => x - y), rec = C.items.get(id), extra = []
      const path = C.paths.get(id); if (path) extra.push('path ' + path.width + ' ' + path.S.map((q) => `${f(q.x)},${f(q.z)}`).join(';'))
      const zone = rec?.it?.zone; if (zone) extra.push('zone ' + G.zonePoly(zone).map(([x, z]) => `${f(x)},${f(z)}`).join(';') + ` placed ${rec.placed ?? ''}`)
      // a crowd's people: where each stands and which way it faces, not its mood (a stall added inside a pinned crowd moves them)
      const sr = C.spotsOf?.get(id); if (sr) { const q = []; for (let i = sr[0]; i < sr[1]; i++) { const p = C.spots[i]; q.push(`${f(p.x)},${f(p.z)},${f(p.face)}`) } extra.push('people ' + fnv(q.join(';'))) }
      out.set(id, { parts: L, extra: fnv(extra.join('|')), absent: !L.length && !extra.length && !C.items.has(id) })
      continue
    }
    const what = how.map((k2) => ({ at: 'pos', rot_deg: 'rot', yaw: 'rot' }[k2] || k2))
    out.set(id, recs.map((r) => [what.includes('pos') ? `${f(r.pos.x)},${f(r.pos.z)},${f(r.y0)},${f(r.it?.lift)}` : '', what.includes('rot') ? f(r.pos.yaw) : '', what.includes('size') ? r.foots.map((q) => `${f(q.hw)}x${f(q.hd)}`).join('+') + `h${f(r.h)}` : ''].join('|')).join(';'))
  }
  return out
}
export function pinPrints(plan) { const g = pinPrintsSteps(plan); let r; while (!(r = g.next()).done); return r.value }
// A pin moved if its placement changed (a list of locks), or, for a whole pin, if any part it had is gone or moved
// (parts compared by id and matrix to the millimetre), or its line, area or count changed. Parts it gains (flags, a
// banner face) are its look and are allowed.
const keptAll = (a, b) => { let j = 0; for (const h of a) { while (j < b.length && b[j] < h) j++; if (j >= b.length || b[j] !== h) return false; j++ } return true }
// Only a pin whose own look the proposal changes may gain parts; any other pin must come out exactly as it was
// (two moves that free a pinned row's slot add a shop to it: that is a change to the pin, and refused).
const samePrint = (a, b) => a.absent === b.absent && a.extra === b.extra && a.parts.length === b.parts.length && a.parts.every((h, i) => h === b.parts[i])
const movedPins = (A, B, dressed = new Set()) => [...A.keys()].filter((id) => {
  const a = A.get(id), b = B.get(id)
  if (typeof a === 'string' || typeof b === 'string' || !a || !b) return a !== b
  if (!dressed.has(id)) return !samePrint(a, b)
  if (a.absent) return false
  return b.absent || a.extra !== b.extra || !keptAll(a.parts, b.parts)
})
const nameOfPin = (id) => (/^unnamed\[\d+\]$/.test(id) ? `an unnamed pinned ${id.replace(/\D/g, '') === '0' ? 'item' : 'item'}` : Q(id))

/** The whole proposal check as steps (applyProposal runs them in one go; applyProposalAsync a slice at a time, so
 *  the page is never blocked for more than a few milliseconds however big the plan). */
const MAX_PROPOSAL_BUILDS = 160   // builds one proposal check may use (each ≈ one compile of the plan)
function* proposalSteps(plan, patch) {
  const refuse = (msg, check = 'stale_proposal') => ({ plan, stale: check === 'stale_proposal', applied: 0, issues: [{ check, id: 'proposal', msg, level: 'error' }] })
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return refuse('There is no plan to apply the proposal to: nothing was applied', 'proposal_refused')
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return refuse('A proposal must be { base_version, set, add, remove }: nothing was applied', 'proposal_refused')
  if (patch.base_version == null) return refuse('The proposal says no version: nothing was applied. Ask again, naming the version it was made against')
  const version = plan.version ?? 0
  if (patch.base_version !== version) return refuse(`The proposal was made against version ${Q(JSON.stringify(patch.base_version) ?? String(patch.base_version), 20)}; the plan is version ${version}${plan.version == null ? ' (it has no version yet)' : ''}. Nothing was applied: ask again`)
  const shapeBad = patch.set != null && (typeof patch.set !== 'object' || Array.isArray(patch.set)) ? 'set must be { id: { field: value } }'
    : patch.add != null && !Array.isArray(patch.add) ? 'add must be a list of items' : patch.remove != null && !Array.isArray(patch.remove) ? 'remove must be a list of ids' : null
  if (shapeBad) return refuse(`The proposal can't be read: ${shapeBad}. Nothing was applied`, 'proposal_refused')
  const issues = [], err = (check, id, msg) => issues.push({ check, id, msg, level: 'error' })
  const items0 = Array.isArray(plan.items) ? plan.items : []
  const byId0 = new Map(items0.filter((x) => x && typeof x.id === 'string').map((x) => [x.id, x]))
  const locked = (it) => { const p = pinOf(it); return p === true ? null : Array.isArray(p) ? new Set(p.flatMap((k) => PIN_FIELDS[k] || [k])) : new Set() }
  // 1. the static rules, change by change
  let changes = []
  for (const [id, ch0] of Object.entries(patch.set || {})) {
    const it = byId0.get(id); if (!it) { err('unknown_ref', id, `No item ${Q(id)}`); continue }
    if (!ch0 || typeof ch0 !== 'object' || Array.isArray(ch0)) { err('proposal_refused', id, `${Q(id)}: a change must be { field: value }`); continue }
    const ch = { ...ch0 }
    if ('id' in ch) { err('proposal_refused', id, `${Q(id)}: an item's id can't be changed by a proposal (to replace it, remove it and add a new one)`); delete ch.id }
    if ('kind' in ch) { err('proposal_refused', id, `${Q(id)}: an item's kind can't be changed by a proposal (remove it and add a new one)`); delete ch.kind }
    if ('pinned' in ch) { err('pinned_moved', id, `${Q(id)}: only a person can pin or unpin; the change to pinned was refused`); delete ch.pinned }
    const L = locked(it), bad = Object.keys(ch).filter((k) => L === null ? !LOOK_FIELDS.has(k) : L.has(k))
    if (bad.length) { err('pinned_moved', id, `${Q(id)} is pinned: the change to ${QL(bad, 6)} was refused`); for (const k of bad) delete ch[k] }
    if (Object.keys(ch).length) changes.push({ kind: 'set', id, ch })
  }
  const removing = new Set()
  for (const id of patch.remove || []) {
    const it = typeof id === 'string' && byId0.get(id); if (!it) { err('unknown_ref', String(id).slice(0, 80), `No item ${Q(String(id))}`); continue }
    if (pinOf(it)) { err('pinned_moved', id, `${Q(id)} is pinned: removal refused`); continue }
    removing.add(id)
  }
  for (const id of removing) {
    const users = items0.filter((x) => x && x.id !== id && !removing.has(x.id) && REFS(x).includes(id)).map((x) => x.id)
    if (users.length) { err('proposal_refused', id, `${Q(id)} can't be removed: ${QL(users)} ${users.length > 1 ? 'are' : 'is'} placed from it`); continue }
    changes.push({ kind: 'remove', id })
  }
  const newIds = new Set()
  for (const a0 of patch.add || []) {
    if (!a0 || typeof a0 !== 'object' || Array.isArray(a0)) { err('proposal_refused', 'add', 'An added item must be an object'); continue }
    let a; try { a = structuredClone(a0) } catch { err('proposal_refused', 'add', 'An added item must be plain data'); continue }
    if (typeof a.id !== 'string' || !a.id || byId0.has(a.id) || newIds.has(a.id)) { err('dup_id', typeof a.id === 'string' && a.id ? a.id : 'add', typeof a.id === 'string' && a.id ? `An item called ${Q(a.id)} already exists: the new one was refused` : 'An added item needs an id'); continue }
    if (RESERVED_ID.test(a.id)) { err('proposal_refused', a.id, `${Q(a.id)} is a name the engine keeps for unnamed pinned items: the new item was refused; give it another id`); continue }
    if ('pinned' in a) { err('pinned_moved', a.id, `${Q(a.id)}: only a person can pin; it was added unpinned`); delete a.pinned }
    newIds.add(a.id); changes.push({ kind: 'add', item: a })
  }
  const applyAll = (list) => {
    const next = structuredClone(plan); if (!Array.isArray(next.items)) next.items = []
    const byId = new Map(next.items.filter((x) => x && typeof x.id === 'string').map((x) => [x.id, x]))
    for (const c of list) { if (c.kind === 'set') Object.assign(byId.get(c.id), structuredClone(c.ch)); if (c.kind === 'remove') next.items = next.items.filter((x) => x?.id !== c.id); if (c.kind === 'add') next.items.push(structuredClone(c.item)) }
    next.version = version + 1; return next
  }
  // 2. the result is built and every pinned item compared with before. A change of look only (signs, colours,
  //    flags) can't move anything and needs no build. Each other change that moves a pin on its own is refused and
  //    names the pin; if what's left still moves one together, changes are kept one at a time, in order, while
  //    nothing moves. So a big proposal is never refused whole for one bad change.
  // a look change must still leave the item valid (a colour it can't take, flags on a kind without them): such a
  // change is refused, not passed through as harmless, since a refused item takes with it what's placed from it
  {
    const errs = (p) => new Map(prepare(p).issues.filter((i) => i.level === 'error').map((i) => [String(i.id), i.msg]))
    const looks0 = changes.filter((c) => c.kind === 'set' && Object.keys(c.ch).every((k) => LOOK_FIELDS.has(k)))
    if (looks0.length) {
      // only the changed items are validated (before and after), not the whole plan: a look field is checked by
      // the item's own schema, so the rest of the plan can't change the answer
      const mini = (after) => ({ ...plan, items: looks0.map((c) => (after ? { ...byId0.get(c.id), ...structuredClone(c.ch) } : byId0.get(c.id))) })
      const was = errs(mini(false)), now = errs(mini(true))
      for (const c of looks0) {
        const m = now.get(c.id); if (m == null || was.has(c.id)) continue
        err('proposal_refused', c.id, `${Q(c.id)}: the change to ${QL(Object.keys(c.ch), 6)} was refused, as it would make the item invalid (${m})`)
        changes.splice(changes.indexOf(c), 1)
      }
    }
  }
  const before = yield* pinPrintsSteps(plan)
  let keep = changes
  // (a look change on an unpinned item is light only while the plan is well under the part cap: near it, flags or
  //  awnings could push a pin out, so it is built and tested like any other change)
  const nearCap = (before.parts || 0) > 0.85 * MAX_PARTS
  // (a look change on a pinned item is built and tested too: a wrap that raises a fence's posts, a banner that takes a
  //  pole_row's lamps, moves or removes its parts, and is refused; flags and art it only adds are allowed)
  //  It is tested last, on its own, once the other changes are settled: it touches only its own item, so the other
  //  changes are checked as before, and a proposal costs one build more, not a bisection more.
  const isLook = (c) => c.kind === 'set' && Object.keys(c.ch).every((k) => LOOK_FIELDS.has(k))
  const pinLooks = changes.filter((c) => isLook(c) && pinOf(byId0.get(c.id)))
  const lookOnly = (c) => isLook(c) && !nearCap && !pinOf(byId0.get(c.id))
  const heavy = changes.filter((c) => !lookOnly(c) && !pinLooks.includes(c))
  changes = changes.filter((c) => !pinLooks.includes(c)); keep = changes
  const moves = function* (list) { return movedPins(before, yield* pinPrintsSteps(applyAll(list)), new Set(list.filter((c) => c.kind === 'set' && pinOf(byId0.get(c.id)) && Object.keys(c.ch).some((k) => LOOK_FIELDS.has(k))).map((c) => c.id))) }
  // (looks can't move a pin, so a test of the whole proposal is a test of its heavy changes: with only one, its
  //  culprit is known without another build; and once every heavy change is refused, nothing is left to test)
  const all = before.size && heavy.length ? yield* moves(changes) : []
  if (all.length) {
    const looks = changes.filter(lookOnly), name = (c) => Q(c.id || c.item?.id), verb = (c) => (c.kind === 'add' ? 'Adding' : c.kind === 'remove' ? 'Removing' : 'Changing')
    // 1. the changes that move a pin on their own, found by halving (a group that moves nothing is cleared whole):
    //    one bad change among n costs about 2·log2(n) builds, so a big proposal is never refused whole for one bad change
    let builds = 0
    const test = function* (list) { builds++; return yield* moves(list) }
    const bad = new Set()
    const find = function* (list, w0) {
      if (!list.length) return
      const w = w0 ?? (yield* test(list)); if (!w.length) return
      if (list.length === 1) { bad.add(list[0]); err('pinned_moved', list[0].id || list[0].item?.id, `${verb(list[0])} ${name(list[0])} would move, change or remove pinned ${w.map(nameOfPin).join(', ')}: refused`); return }
      if (builds > MAX_PROPOSAL_BUILDS) return
      const m = list.length >> 1; yield* find(list.slice(0, m)); yield* find(list.slice(m))
    }
    yield* find(heavy, all)
    // 2. what's left moves nothing alone but may together: keep the longest run, in order, that moves nothing; refuse
    //    the change that breaks it; go on from there (each step a binary search: about log2(n) builds)
    let kept = [...looks], rest = heavy.filter((c) => !bad.has(c))
    while (rest.length && builds <= MAX_PROPOSAL_BUILDS) {
      if (!(yield* test([...kept, ...rest])).length) { kept.push(...rest); rest = []; break }
      let lo = 0, hi = rest.length - 1   // the longest clean prefix is lo..hi long (the whole of rest is not clean)
      while (lo < hi && builds <= MAX_PROPOSAL_BUILDS) { const mid = (lo + hi + 1) >> 1; if ((yield* test([...kept, ...rest.slice(0, mid)])).length) hi = mid - 1; else lo = mid }
      const c = rest[lo], w = yield* test([...kept, ...rest.slice(0, lo + 1)])
      kept.push(...rest.slice(0, lo))
      err('pinned_moved', c.id || c.item?.id, `${verb(c)} ${name(c)}, together with the changes before it, would move pinned ${(w.length ? w : ['a pin']).map(nameOfPin).join(', ')}: refused`)
      rest = rest.slice(lo + 1)
    }
    // past the build limit (a proposal of thousands of interacting changes): what wasn't cleared is refused, and said
    for (const c of rest) err('pinned_moved', c.id || c.item?.id, `${verb(c)} ${name(c)} was not applied: the proposal is too big to check against the pins in one go (${heavy.length} changes to where or how big things are); send it in parts`)
    keep = kept
  }
  // 3. the look changes of pinned items, on what was kept: each may dress its own item (add flags, a banner, art) but
  //    not move or remove a part of it. Tested together; if that moves something, one at a time.
  if (pinLooks.length) {
    if (!before.size || !(yield* moves([...keep, ...pinLooks])).length) keep = [...keep, ...pinLooks]
    else for (const c of pinLooks) {
      const w = yield* moves([...keep, c])
      if (w.length) err('pinned_moved', c.id, `Changing ${Q(c.id)}'s ${QL(Object.keys(c.ch), 6)} would move or remove parts of pinned ${w.map(nameOfPin).join(', ')}: refused (a look change may add to a pinned item, not move it)`)
      else keep = [...keep, c]
    }
  }
  const next = applyAll(keep)
  return { plan: next, issues: issues.map((i) => ({ ...i, id: String(i.id), msg: cleanText(i.msg) })), applied: keep.length }
}
/** Apply Claude's proposal (see the rules above), in one go. For tools and tests; the page uses applyProposalAsync. */
export function applyProposal(plan, patch) { const g = proposalSteps(plan, patch); let r; while (!(r = g.next()).done); return r.value }
/** The same, a slice at a time (no task over sliceMs + one step). */
export async function applyProposalAsync(plan, patch, sliceMs = 8) {
  const g = proposalSteps(plan, patch); let r, t = performance.now()
  for (;;) { r = g.next(); if (r.done) return r.value; if (performance.now() - t > sliceMs) { await yieldToMain(); t = performance.now() } }
}
