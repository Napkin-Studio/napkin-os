// The plan compiler. A plan says WHAT (a 26 m stage facing the crowd, 20 shops along the street, tables near
// food at 1 per 15 m²); the compiler works out HOW (positions, rotations, counts) and checks the result.
// Output: parts (render/batch.ts), crowd spots (render/crowd.ts), paths, footprints, issues and the art requests.
// Each issue is { check, id, ids?, msg, fix?, fix_patch?, level: 'error' | 'warn' | 'info' }.
// Ported from prototype/engine/plan.js. What changed (features/set-engine.clan):
//   - Compile never draws. Where a surface wants a sign or a picture it records a request (art/requests.ts) and
//     the part carries an empty handle; art/resolve.ts draws them later on the main thread. opts.atlas (the
//     prototype's way) still works: the requests are resolved against it at the end, in the order they were made.
//   - No module or window state: the stage a build is in goes to opts.trace, if given.
//   - The generators, the rules and each check live in their own files (generators/, people.ts, checks/) and read
//     the build's state from one context object.
import { ArtRequests } from '../art/requests'
import type { ArtRequest } from '../art/requests'
import { resolveArtSteps } from '../art/resolve'
import type { Atlas } from '../art/atlas'
import * as K from '../kit'
import { Parts, PartError } from '../kit/parts'
import { cleanText } from '../text/clean'
import type { Issue, Json } from '../types'
import { runChecks } from './checks'
import { DIR, DOOR_CLEAR, GEN_KINDS, GEN_PARTS, ITEM_PARTS, MAX_PARTS, MAX_PARTS_PINNED, MAX_PIECES, REL_DIRS, RULE_KINDS, SIZE_KEYS, SWEEP_MARGIN, CAM_CLEAR } from './constants'
import type { Ctx } from './context'
import * as G from './geom'
import { groundParts, waterRecord, type WaterRec } from './ground'
import { alongRow } from './generators/along-row'
import { bannerRow } from './generators/banner-row'
import { bunting } from './generators/bunting'
import { fence } from './generators/fence'
import { lineRow } from './generators/line-row'
import { poleRow } from './generators/pole-row'
import { stallGrid } from './generators/stall-grid'
import { placeRules } from './people'
import { OWN_COPIES, REFS } from './refs'
import { ISSUE_LEVEL as LEVEL, SCHEMAS } from './schema'
import { pinOf, prepareSteps } from './validate'
import { Q } from './words'

export const KNOWN_KINDS = new Set([...Object.keys(K.STRUCTURES), ...RULE_KINDS, ...GEN_KINDS])
/** A count the kind's schema lets be 0 (a wheel with no gondolas, a zone with nobody in it) is not a size. */
const zeroOk = (kind: string, k: string): boolean => { const f = SCHEMAS[kind]?.[k] as Json; return !!(f?.count && (f.lo ?? 0) === 0) }

export interface CompileOptions {
  /** 'full' (the default) builds every prefab; anything else builds boxes (the phase-1 view) and no art. */
  mode?: string
  /** The pictures the plan names, by key. Compile only asks whether a key is there; the art is drawn later. */
  images?: Record<string, Json>
  /** Record the art requests (C.art) and hand prefabs their handles. */
  art?: boolean
  /** The prototype's way: draw the art into this atlas at the end of the compile (implies art). */
  atlas?: Atlas | null
  seed?: number
  rules?: boolean
  checks?: boolean
  /** Told the stage the build is in (for profiling). */
  trace?: (stage: string) => void
  /** The prototype's rules for where people and tables stand (every tent solid; tables on the coarse lattice only),
   *  for the oracle that holds the port to the prototype (test/oracle). Off, the default: a tent's inside is open
   *  ground and a table area the lattice can't fill is searched finely (plan/people.ts; UAT 2026-12-21 R36, R36b);
   *  a tent holds what is inside it, an open canopy stands on its posts (plan/shelter.ts), and a fix moves the smaller
   *  item (checks/index.ts). */
  prototype?: boolean
  /** compileAsync only: every compile step over 8 ms is pushed here as [ms, stage] (the prototype's
   *  globalThis.__compileProf, which the acceptance rounds read through the harness). */
  prof?: [number, string | undefined][] | null
  /** compileAsync: true once a newer build has started; the compile then stops at its next slice and returns null. */
  stale?: () => boolean
}
export interface Compiled {
  parts: Parts
  items: Map<string, Json>
  paths: Map<string, Json>
  spots: Json[]
  spotsOf: Map<string, [number, number]>
  issues: Issue[]
  cams: Json[]
  site: Json
  trees: Json[]
  solids: Json[]
  plan: Json
  ms: number
  /** The art requests, in the order they were made (empty when art is off). */
  art: ArtRequest[]
  /** The water items (plan/ground.ts WaterRec), also in items: where the ground is wet (features/set-kit-more.clan). */
  waters: WaterRec[]
  form: 'list' | 'document'
}

/** Compile a plan. Synchronous; for a big plan in the page use compileAsync, which gives the main thread back
 *  every few milliseconds (no task over 50 ms). Both run the same steps (compileSteps). */
export function compile(plan: Json, opts?: CompileOptions): Compiled { const g = compileSteps(plan, opts); let r; while (!(r = g.next()).done); return r.value }
/** opts.stale(): true once a newer build has started; the compile then stops at its next slice and returns null. */
export async function compileAsync(plan: Json, opts: CompileOptions = {}, sliceMs = 8): Promise<Compiled | null> {
  const prof = opts.prof; let stageNow: string | undefined
  const g = compileSteps(plan, prof ? { ...opts, trace: (s) => { stageNow = s; opts.trace?.(s) } } : opts); let r, t = performance.now()
  for (;;) {
    const a = prof ? performance.now() : 0; r = g.next(); if (prof) { const ms = performance.now() - a; if (ms > 8) prof.push([Math.round(ms), stageNow]) }
    if (r.done) break
    if (performance.now() - t > sliceMs) { await yieldToMain(); t = performance.now(); if (opts.stale?.()) { g.return(null as unknown as Compiled); return null } }
  }
  return r.value
}
export const yieldToMain = (): Promise<void> => new Promise((res) => { if (typeof MessageChannel !== 'undefined') { const ch = new MessageChannel(); ch.port1.onmessage = () => { ch.port1.close(); res() }; ch.port2.postMessage(0) } else setTimeout(res, 0) })

export function* compileSteps(plan0: Json, { atlas = null, art: wantArt = false, mode = 'full', images = {}, seed = 7, rules = true, checks = true, trace, prototype = false }: CompileOptions = {}): Generator<void, Compiled, void> {
  const stage = (s: string): void => { trace?.(s) }
  const boxes0 = mode !== 'full'
  const arts: ArtRequests | null = (wantArt || atlas) && !boxes0 ? new ArtRequests() : null
  const T0 = performance.now(), P = new Parts(), issues: Issue[] = [], items = new Map<string, Json>(), paths = new Map<string, Json>(), spots: Json[] = [], spotsOf = new Map<string, [number, number]>()
  const issue = (check: string, id: Json, msg: string, extra: Json = {}): number => issues.push({ check, id, msg, level: LEVEL[check] || 'warn', ...extra })
  // the gate: bad values refuse their own item; keys in a fixed order (same document → same scene)
  const V = yield* prepareSteps(plan0, { internal: OWN_COPIES.has(plan0) }), plan = V.plan; for (const i of V.issues) issues.push(i)
  const tooMany = (it: Json, n: Json, what: Json) => { if (n <= MAX_PIECES) return false; issue('too_many', it.id, `${Q(it.id)}: ${n.toLocaleString('en')} ${what} is more than ${MAX_PIECES.toLocaleString('en')} in one item: it is left out`, { fix: 'Check the spacing or the count' }); return true }
  const site = plan.site, siteBox = { cx: 0, cz: 0, hw: site.w / 2, hd: site.d / 2, yaw: 0 }, siteMax = Math.max(site.w, site.d)
  const grid = new G.FootGrid(8), fenceGrid = new G.FootGrid(8)
  const boxes = boxes0
  const allowed = new Set(); const allow = (a: Json, b: Json) => { allowed.add(a + '|' + b); allowed.add(b + '|' + a) }

  // ── 0. one pass of validation: duplicate ids, unknown kinds, sizes that aren't sizes ──
  const seen = new Map(), all = [], raws = new Map()
  const valid = (it: Json) => {
    const who = it.id || it.kind
    for (const k of SIZE_KEYS) if (k in it && !(Number.isFinite(it[k]) && (it[k] > 0 || (it[k] === 0 && zeroOk(it.kind, k))))) { issue('invalid_size', who, `${Q(who)}: ${k} = ${it[k]} must be a number above 0${zeroOk(it.kind, k) ? ' (or 0)' : ''}`, { fix: 'Give it a real size' }); return false }
    for (const k of ['stall', 'size']) if (it[k] && !it[k].every((v: Json) => Number.isFinite(v) && v > 0)) { issue('invalid_size', who, `${Q(who)}: ${k} must be positive numbers`); return false }
    if (it.at && !(it.at.length === 2 && it.at.every(Number.isFinite))) { issue('invalid_size', who, `${Q(who)}: its position is not a number`); return false }
    if ('yaw' in it && !Number.isFinite(it.yaw)) { issue('invalid_size', who, `${Q(who)}: its rotation is not a number`); return false }
    const big = Math.max(it.w || 0, it.d || 0, it.span || 0, (it.r || 0) * 2)
    if (big > siteMax * 1.5) { issue('invalid_size', who, `${Q(who)}: ${big.toExponential(1)} m is bigger than the ${site.w} × ${site.d} m site`, { fix: 'Check the units' }); issue('out_of_site', who, `${Q(who)} can't fit on the site`); return false }
    const z = it.zone; if (z?.poly) {
      if (!z.poly.every((p: Json) => p.length === 2 && p.every(Number.isFinite))) { issue('invalid_size', who, `${Q(who)}: a corner of its area is not a number`); return false }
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

  // ── 1. paths (other items refer to them) ──
  for (const it of all.filter((x) => x.kind === 'path')) {
    let pts = it.shape ? G.shapePoints(it) : (it.points || [])
    pts = pts.filter((p: Json, i: Json) => i === 0 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > 1e-6)   // drop repeated points
    if (pts.length < 2) { issue('invalid_size', it.id, `Path ${Q(it.id)} has no length (its points are all the same)`, { fix: 'Give it two different points' }); continue }
    const loop = it.loop || it.shape === 'circle' || it.shape === 'lemniscate'
    const p = { id: it.id, width: it.width || 6, S: G.samplePath(pts, { curve: it.curve, loop }), pts: loop ? [...pts, pts[0]] : pts, it }
    if (!pts.every(([x, z]: Json) => G.inBox(siteBox, x, z, 0.01))) issue('out_of_site', it.id, `Path ${Q(it.id)} leaves the site`, { fix: 'Bring its points inside' })
    paths.set(it.id, p)
  }

  // ── 1b. ground that is not a crowd: a labelled area and a keep-out (nothing is built; the checks and the quantities read them) ──
  for (const it of all.filter((x) => x.kind === 'area' || x.kind === 'keep_out')) if (it.id && it.zone) { const poly = G.zonePoly(it.zone); items.set(it.id, { id: it.id, kind: it.kind, it, poly, area: G.polyArea(poly) }); P.sid = it.id; groundParts(P, it, poly, null); P.sid = null }
  // ground covered by water (features/set-kit-more.clan): a zone or a channel, drawn on the ground; the checks and the rules keep off it
  const waters: WaterRec[] = []
  for (const it of all.filter((x) => x.kind === 'water')) {
    if (!it.id) continue
    const w = waterRecord(it); if (!w) { issue('invalid_size', it.id, `Water ${Q(it.id)} has no area and no length (its points are all the same)`, { fix: 'Draw it again' }); continue }
    waters.push(w); items.set(it.id, w); P.sid = it.id; groundParts(P, it, null, w); P.sid = null
  }

  // ── placement helpers ──
  const pathOf = (ref: Json, who: Json) => { const p = paths.get(ref); if (!p) { const t = byId.get(ref); issue('unknown_ref', who, t ? `${Q(who)} refers to ${Q(ref)} as a path, but it is a ${t.kind.replace(/_/g, ' ')}` : `${Q(who)} refers to path ${Q(ref)}, which is not in the plan`, { ids: [who, ref] }) } return p }
  const nearestPath = (x: Json, z: Json) => { let best = null; for (const p of paths.values()) { const n = G.nearestOnPath(p.S, x, z); if (!best || n.d < best.n.d) best = { p, n } } return best }
  const resolveYaw = (it: Json, x: Json, z: Json) => {
    if (Number.isFinite(it.yaw)) return it.yaw * Math.PI / 180
    const f = it.face
    if (typeof f === 'string' && f in DIR) return DIR[f]
    if (f === 'path' || f?.path) { const np = f?.path ? { n: G.nearestOnPath(pathOf(f.path, it.id)?.S || [], x, z) } : nearestPath(x, z); if (np?.n?.x != null) return G.yawToward(np.n.x - x, np.n.z - z) }
    if (f?.toward) { const t = Array.isArray(f.toward) ? f.toward : centreOf(f.toward); if (t) return G.yawToward(t[0] - x, t[1] - z) }
    return 0
  }
  const centreOf = (id: Json) => { const t = items.get(id) || byId.get(id); return t ? (t.pos ? [t.pos.x, t.pos.z] : t.at) : null }
  const worldFoot = (f: Json, x: Json, z: Json, yaw: Json) => { const [ox, oz] = G.rot(f.x, f.z, yaw); return { cx: x + ox, cz: z + oz, hw: f.hw, hd: f.hd, yaw } }
  const fitOf = (a: Json) => (({ fill: 'cover', cover: 'cover', contain: 'contain', stretch: 'stretch', tile: 'tile' } as Record<string, string>)[a?.fit] || a?.fit)
  const imageArt = (a: Json, w: Json, h: Json, id: Json) => {
    const src = images[a.image]; if (!src) { issue('unknown_ref', a.owner || id, `${Q(a.owner || id)}: no image ${Q(a.image)}`); return null }
    return arts!.image(id, a.image, w, h, { fit: fitOf(a), safe: a.safe, key: a.image, owner: a.owner })
  }
  const art = (it: Json, slot: Json, w: Json, h: Json, id: Json) => {
    const a = it.art?.[slot]; if (!a || !arts) return null
    if (a.tiles) return null
    if (a.image) return imageArt(a, w, h, `${id}.${slot}`)
    // a can's label goes all the way round: repeat the text so one copy faces each third of the circle
    return arts.text(`${id}.${slot}`, w, h, it.kind === 'giant_can' && slot === 'label' ? { copies: 3, ...a } : a)
  }

  /** Place one structure: run its prefab (or its box, in phase 1), record its footprint, solids and anchors. */
  function placeStructure(it: Json, x: Json, z: Json, yaw: Json, extra = {}) {
    const k = P.mark(), lim0 = P.limit, base0 = P.base
    try { return placeStructure0(it, x, z, yaw, extra) } catch (e) {
      P.undo(k); P.limit = lim0; P.base = base0
      issue(e instanceof PartError && e.kind === 'many' ? 'too_many' : 'build_failed', it.id, `${Q(it.id)} is left out: ${e instanceof PartError ? e.message : `it could not be built (${Q(String((e as Json).message), 120)})`}`, { fix: 'Check its sizes and counts' })
      return null
    }
  }
  function placeStructure0(it: Json, x: Json, z: Json, yaw: Json, extra: Json) {
    const fn = K.STRUCTURES[it.kind]; const id = it.id, y0 = extra.y0 ?? 0
    const dry = new Parts(); dry.sid = id; dry.limit = ITEM_PARTS; const info0: Json = fn(dry, it, null, { yaw })
    const artFor: Json = {}; for (const [slot, wh] of Object.entries<Json>(info0.surfaces || {})) if (wh) artFor[slot] = art(it, slot, wh[0], wh[1], id)
    if (it.art?.face?.tiles && arts) { const n = it.art.face.tiles.length, [w, h] = info0.surfaces.face; artFor.tiles = it.art.face.tiles.map((a: Json, i: Json) => a && imageArt(a, w / n * 0.96, h * 0.9, `${id}.tile${i}`)) }
    P.sid = id; P.base = P.list.length; P.limit = Math.min(P.limit, P.list.length + ITEM_PARTS); P.push(x, y0, z, yaw)
    let info
    if (boxes) { info = info0; for (const f of info.foots) P.box(f.hw * 2, info.over ? 0.6 : info.h, f.hd * 2, f.x, (info.over ? 0.6 : info.h) / 2, f.z, 'matte', it.tint ?? 0xd8d0c2) }
    else info = fn(P, it, artFor, { yaw })
    P.pop(); P.limit = lim0Of(); P.base = 0
    const rec = { id, kind: it.kind, it, pos: { x, z, yaw, y: y0 }, h: info.h, y0, foots: info.foots.map((f: Json) => worldFoot(f, x, z, yaw)), info, pinned: !!pinOf(it), ...extra }
    rec.solids = (info.solids || info.foots.map((f: Json) => ({ ...f, y0: 0, y1: info.h }))).map((s: Json) => ({ ...worldFoot(s, x, z, yaw), y0: y0 + s.y0, y1: y0 + s.y1 }))
    if (it.closed) rec.closed = true
    if (info.posts && !prototype) rec.posts = info.posts.map((f: Json) => worldFoot(f, x, z, yaw))   // an open canopy (plan/shelter.ts)
    // a walled tent's openings, each a strip DOOR_CLEAR either side of its wall, its width along the strip's own x (checks/opening.ts)
    if (info.doors && !prototype) rec.doors = info.doors.map((o: Json) => { const [ox, oz] = G.rot(o.x, o.z, yaw); return { name: o.name, width: o.width, cx: x + ox, cz: z + oz, hw: o.width / 2, hd: DOOR_CLEAR, yaw: yaw + (o.along ? 0 : Math.PI / 2) } })
    if (info.opening) { const [ox, oz] = G.rot(info.opening.x, info.opening.z, yaw); rec.opening = { x: x + ox, z: z + oz, width: info.opening.width, yaw } }
    if (info.counters) rec.counters = info.counters.map((c: Json) => { const [ox, oz] = G.rot(c.x, c.z, yaw); return { x: x + ox, z: z + oz, yaw: yaw + (c.face || 0) } })
    if (info.seats) rec.seats = info.seats.map((c: Json) => { const [ox, oz] = G.rot(c.x, c.z, yaw); return { x: x + ox, z: z + oz, face: yaw + c.face } })
    if (it.boarding) rec.counters = [{ x: it.boarding[0], z: it.boarding[1], yaw: G.yawToward(it.boarding[0] - x, it.boarding[1] - z) }]
    items.set(id, rec); for (const f of rec.foots) grid.add(f, id)
    return rec
  }
  let genLimit = Infinity; const lim0Of = () => genLimit
  const anchorOf = (ref: Json) => {
    const [hid, slot] = String(ref).split('.'); const host = items.get(hid); if (!host) return null
    const a = host.info.anchors?.[slot] || { x: 0, z: slot === 'back' ? -(host.info.foots[0]?.hd || 0) : slot === 'front' ? host.info.foots[0]?.hd || 0 : 0, y: slot === 'roof' ? host.h : 0 }
    const [ox, oz] = G.rot(a.x, a.z, host.pos.yaw); return { host, x: host.pos.x + ox, z: host.pos.z + oz, y: host.y0 + a.y, yaw: host.pos.yaw }
  }

  // ── 2. structures and generators. Relations (on, attach, hang, east_of…) are placed after their hosts. ──
  // every host an item is placed from: on / attach / hang, and every direction in rel (east_of a, north_of b)
  const hostIds = (it: Json) => [it.on, it.attach, it.hang, ...(it.rel ? REL_DIRS.map((d) => it.rel[d]) : [])].filter((v) => typeof v === 'string').map((v) => v.split('.')[0])
  const hostId = (it: Json) => hostIds(it)[0]
  // relation cycles: k1 east_of k2, k2 east_of k1 → none of them can be placed
  const cyc = new Set(), state = new Map()
  const visit = (it: Json, stack: Json) => {
    if (state.get(it.id) === 2) return; if (state.get(it.id) === 1) { const loop = stack.slice(stack.indexOf(it.id)); if (!loop.some((x: Json) => cyc.has(x))) { loop.forEach((x: Json) => cyc.add(x)); issue('relation_cycle', loop[0], `${loop.map(Q).join(' and ')} are placed relative to each other in a circle, so none can be placed`, { ids: loop, fix: `Give ${Q(loop[0])} a position` }) } return }
    state.set(it.id, 1); for (const h of hostIds(it)) { const t = byId.get(h); if (t) visit(t, [...stack, it.id]) } state.set(it.id, 2)
  }
  for (const it of all) if (it.id) visit(it, [])
  let auto = 0
  const order = all.filter((it) => !RULE_KINDS.includes(it.kind) && !cyc.has(it.id))
  // what an item needs built before it: its hosts, and for a fence the items its gaps are cut for (a gate placed
  // east_of something is built late; the fence that opens for it waits for it)
  const gapIds = (it: Json) => it.kind === 'fence' && Array.isArray(it.gaps) ? it.gaps.map((g: Json) => g?.item).filter((v: Json) => typeof v === 'string') : []
  const depIds = (it: Json) => [...hostIds(it), ...gapIds(it)]
  const isDeferred0 = (it: Json) => hostIds(it).length && !it.at
  const late = new Set(order.filter(isDeferred0).map((x) => x.id))
  for (let grew = true; grew;) { grew = false; for (const it of order) if (!late.has(it.id) && depIds(it).some((g) => late.has(g))) { late.add(it.id); grew = true } }
  const deferred0 = order.filter((it) => late.has(it.id))
  // deferred items in dependency order: a host (or a gate) is always placed before what is placed from (or opens for) it
  const deferred = [], done = new Set(); const pending = [...deferred0]; const inDef = new Set(deferred0.map((x) => x.id))
  while (pending.length) { const i = pending.findIndex((it) => depIds(it).every((h) => !inDef.has(h) || done.has(h))); const [it] = pending.splice(i < 0 ? 0 : i, 1); deferred.push(it); done.add(it.id) }
  // explicit structures first, then generators (rows and grids fill around what's already placed), then relations
  // (explicit structures in plan order, except that a host always comes before what is placed on, at or from it:
  //  an item with its own at, on a deck listed after it, is placed once the deck is)
  const explicit0 = order.filter((x) => !inDef.has(x.id) && K.STRUCTURES[x.kind]), inEx = new Set(explicit0.map((x) => x.id)), exDone = new Set(), explicit: Json[] = []
  { const exById = new Map(explicit0.map((x) => [x.id, x])), put = (x: Json, seen: Json) => { if (exDone.has(x.id) || seen.has(x.id)) return; seen.add(x.id); for (const h of depIds(x)) if (inEx.has(h)) put(exById.get(h), seen); exDone.add(x.id); explicit.push(x) }
    for (const x of explicit0) put(x, new Set()) }
  const gens = order.filter((x) => !inDef.has(x.id) && !K.STRUCTURES[x.kind])
  // Pinned items, and everything they are placed from, are never left out by the part cap (up to a hard ceiling):
  // a cap that drops the items built last could otherwise drop a pin because something else grew
  const pinKeep = new Set(), byIdAll = new Map(all.filter((x) => typeof x.id === 'string').map((x) => [x.id, x]))
  { const st = all.filter((x) => pinOf(x) && typeof x.id === 'string').map((x) => x.id); while (st.length) { const id = st.pop(); if (pinKeep.has(id)) continue; pinKeep.add(id); const x = byIdAll.get(id); if (x) for (const r of REFS(x)) if (!pinKeep.has(r)) st.push(r) } }
  // what the generators read (the checks and the rules add theirs as they start)
  const ctx: Ctx = { P, issues, issue, items, paths, waters, spots, spotsOf, plan, site, siteBox, siteMax, grid, fenceGrid, boxes, allowed, allow, byId, all, tooMany, pathOf, nearestPath, resolveYaw, centreOf, worldFoot, fitOf, imageArt, art, placeStructure, anchorOf, arts, images, seed, stage, prototype }
  for (const it of [...explicit, ...gens, ...deferred]) {
    yield
    stage('item ' + it.id)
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
        for (const dir of REL_DIRS) { const ref = it.rel[dir]; if (typeof ref !== 'string') continue; const t = items.get(ref.split('.')[0]); if (!t?.foots?.length) continue; first ||= t; const tb = t.foots.map(G.footBounds).reduce((a: Json, b: Json) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])])
          if (dir === 'east_of') x = tb[2] + gap + dry.hw; if (dir === 'west_of') x = tb[0] - gap - dry.hw; if (dir === 'south_of') z = tb[3] + gap + dry.hd; if (dir === 'north_of') z = tb[1] - gap - dry.hd }
        if (first) at = [x ?? first.pos.x, z ?? first.pos.z]
      }
      if (!at) { issue('invalid_size', it.id, `${Q(it.id)} has no position`, { fix: 'Place it' }); continue }
      placeStructure(it, at[0], at[1], yaw ?? resolveYaw(it, at[0], at[1]), { y0 })
      } catch (e) {
        // whatever goes wrong placing one structure leaves out that structure alone
        P.undo(k0); for (const key of [...items.keys()]) if (!had0.has(key)) items.delete(key)
        issue('build_failed', it.id, `${Q(it.id)} is left out: it could not be placed (${Q(String((e as Json)?.message ?? e), 120)})`, { fix: 'Check how it is placed' })
      }
    } else {
      const k = P.mark(), had = new Set(items.keys()); genLimit = P.list.length + GEN_PARTS; P.limit = genLimit; P.base = P.list.length
      try {
        if (it.kind === 'stall_grid') yield* stallGrid(ctx, it)
        else if (it.kind === 'shop_row') yield* alongRow(ctx, it, 'shop')
        else if (it.kind === 'stall_row') yield* alongRow(ctx, it, 'stall')
        else if (it.kind === 'row') yield* lineRow(ctx, it)
        else if (it.kind === 'pole_row') yield* poleRow(ctx, it)
        else if (it.kind === 'fence') yield* fence(ctx, it)
        else if (it.kind === 'banner_row') yield* bannerRow(ctx, it)
        else if (it.kind === 'bunting') yield* bunting(ctx, it)
      } catch (e) {
        P.undo(k); for (const key of [...items.keys()]) if (!had.has(key)) items.delete(key)
        issue(e instanceof PartError && e.kind === 'many' ? 'too_many' : 'build_failed', it.id, `${Q(it.id)} is left out: ${e instanceof PartError ? e.message : `it could not be built (${Q(String((e as Json).message), 120)})`}`, { fix: 'Check its sizes and counts' })
      }
      genLimit = Infinity; P.limit = Infinity; P.base = 0
    }
  }

  // ── 3. keep-outs: every eye-level camera has a clear circle and a clear cone in front ──
  const cams = []
  for (const c of plan.cameras || []) {
    const name = c.name || 'camera', ok3 = (v: Json) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)
    if (c.attach) {
      const m = /^(.+)\.gondola\[(\d+)\]$/.exec(c.attach), host = m && items.get(m[1]), n = host?.it?.gondolas ?? 12
      const why = !host ? `rides ${Q(c.attach)}, but there is no ${Q(m ? m[1] : c.attach)} in the plan` : host.kind !== 'wheel' ? `rides ${Q(m[1])}, which is a ${host.kind.replace(/_/g, ' ')}: only a wheel's gondolas can carry a camera` : +m[2] >= n ? `rides gondola ${m[2]}, but ${Q(m[1])} has ${n} (numbered from 0)` : null
      if (why) { issue('invalid_camera', name, `Camera ${Q(name)} can't be used: it ${why}`, { ids: [name, m ? m[1] : c.attach], fix: "Attach it to one of a wheel's gondolas" }); continue }
      cams.push({ ...c, attached: true, hostId: m![1] }); continue
    }
    if (c.plan) { cams.push(c); continue }
    const fov = c.fov ?? 45
    const why = !ok3(c.pos) || !ok3(c.look) ? 'its position or target is not a number' : Math.hypot(c.pos[0] - c.look[0], c.pos[1] - c.look[1], c.pos[2] - c.look[2]) < 1e-6 ? 'it looks at the point it stands on' : !(Number.isFinite(fov) && fov > 0 && fov < 170) && !c.plan ? `its field of view (${fov}°) must be between 0 and 170°` : null
    if (why) { issue('invalid_camera', name, `Camera ${Q(name)} can't be used: ${why}`, { fix: 'Fix the camera' }); continue }
    cams.push(c)
  }
  const eyeCams = cams.filter((c) => !c.plan && !c.attached && c.pos[1] < 4)
  const inCamCone = (x: Json, z: Json, reach = 7) => eyeCams.some((c) => {
    // the clear cone is at most 30 % of the way to what the camera looks at: a booth shot keeps its visitors
    const dx = x - c.pos[0], dz = z - c.pos[2], d = Math.hypot(dx, dz); if (d < CAM_CLEAR) return true; if (d > Math.min(reach, 0.3 * Math.hypot(c.look[0] - c.pos[0], c.look[2] - c.pos[2]))) return false
    const lx = c.look[0] - c.pos[0], lz = c.look[2] - c.pos[2], L = Math.hypot(lx, lz) || 1
    return (dx * lx + dz * lz) / (d * L) > Math.cos(((c.fov || 45) * 0.9) * Math.PI / 180)
  })
  const onPathSlow = (x: Json, z: Json, margin = 0) => { for (const p of paths.values()) { const n = G.nearestOnPath(p.S, x, z); if (n.d < p.width / 2 + margin) return p.id } return null }
  // the path pieces near each 8 m cell (each piece's reach is its half-width plus 6 m): built once, when the rules start
  let PIX: Json = null; const PC = 8, PM = 6
  const pathIndex = () => {
    if (PIX) return PIX; PIX = new Map()
    for (const p of paths.values()) { const S = p.S, r = p.width / 2 + PM; for (let i = 0; i < S.length - 1; i++) { const a = S[i], b = S[i + 1]
      for (let cx = Math.floor((Math.min(a.x, b.x) - r) / PC); cx <= Math.floor((Math.max(a.x, b.x) + r) / PC); cx++) for (let cz = Math.floor((Math.min(a.z, b.z) - r) / PC); cz <= Math.floor((Math.max(a.z, b.z) + r) / PC); cz++) { const key = cx + ',' + cz; let L = PIX.get(key); if (!L) PIX.set(key, L = []); L.push(p, i) } } }
    return PIX
  }
  const onPath = (x: Json, z: Json, margin = 0) => {
    if (margin > PM) return onPathSlow(x, z, margin)
    const L = pathIndex().get(Math.floor(x / PC) + ',' + Math.floor(z / PC)); if (!L) return null
    for (let j = 0; j < L.length; j += 2) { const p = L[j], a = p.S[L[j + 1]], b = p.S[L[j + 1] + 1], vx = b.x - a.x, vz = b.z - a.z, L2 = vx * vx + vz * vz || 1, t = Math.max(0, Math.min(1, ((x - a.x) * vx + (z - a.z) * vz) / L2))
      if (Math.hypot(x - a.x - vx * t, z - a.z - vz * t) < p.width / 2 + margin) return p.id }
    return null
  }
  const sweeps = [...items.values()].filter((r) => r.info?.sweep)
  const inSweep = (x: Json, z: Json, m = SWEEP_MARGIN) => sweeps.find((r) => r.foots.some((f: Json) => G.inBox(f, x, z, m)))

  // ── 4. rules: trees, tables, crowds ──
  const treeList: Json[] = []
  Object.assign(ctx, { cams, eyeCams, inCamCone, onPath, onPathSlow, sweeps, inSweep, treeList })
  stage('rules')
  if (rules) yield* placeRules(ctx)

  for (const r of items.values()) if (['walk', 'queue'].includes(r.kind) && r.wanted && r.placed < r.wanted) issue('rule_unsatisfiable', r.id, `${Q(r.id)}: placed ${r.placed} of ${r.wanted} people (left out ${r.wanted - r.placed}: no free ground ${r.kind === 'walk' ? 'on the path' : 'at the counters'})`, { placed: r.placed, wanted: r.wanted, left_out: r.wanted - r.placed })

  // ── 5. checks ──
  yield
  const solids0: Json[] = []
  stage('checks')
  ctx.solids0 = solids0
  if (checks) yield* runChecks(ctx)
  // the art: drawn now into the atlas given (the prototype's way), or left to art/resolve.ts as requests
  if (atlas && arts) {
    yield; stage('checks: art issues')
    for (const a of yield* resolveArtSteps(arts.list, atlas, images, issues)) issues.push(a)
  }
  for (let k = 0; k < issues.length; k++) { if ((k & 1023) === 1023) yield; const i = issues[k]; i.msg = cleanText(i.msg); if (i.fix) i.fix = cleanText(i.fix); i.id = String(i.id); if (i.ids) i.ids = i.ids.map((x) => String(x)) }   // ids are data: exactly as written
  return { parts: P, items, paths, spots, spotsOf, issues, cams, site, trees: treeList, solids: solids0, plan, ms: performance.now() - T0, art: arts?.list ?? [], form: V.form, waters }
}
