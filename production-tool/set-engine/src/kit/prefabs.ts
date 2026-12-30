// Kit pieces with sizes. Each takes its parameters in metres and emits parts in its own frame: origin on the
// ground at the footprint's centre, front toward local +z. Each returns its footprint(s), height, and anchors
// (counters for queues, an opening for entrances). Ported from prototype/engine/prefabs.js as is, with types.
import { Matrix4, Quaternion, Vector3 } from 'three'
import type { ArtRef } from '../art/requests'
import type { Json } from '../types'
import type { Parts, V3 } from './parts'
import { C, Q, pennant } from './props'
import { legSolids, truss, trussCurve, type LocalSolid } from './truss'
import { CONTAINER, FURNITURE } from '../plan/schema'
import { outlineStrips } from '../plan/outline'
import { triangleMatrix, triangulate } from '../plan/ground'
import type { Pt } from '../plan/geom'

/** A footprint in the structure's own frame. */
export interface LocalFoot { x: number; z: number; hw: number; hd: number }
export interface PrefabInfo {
  foots: LocalFoot[]
  h: number
  solids?: LocalSolid[]
  anchors?: Record<string, { x: number; z: number; y: number }>
  /** The art surfaces it has, each [w, h] in metres (null: not built this time). */
  surfaces?: Record<string, [number, number] | null>
  over?: boolean
  opening?: { x: number; z: number; width: number }
  counters?: { x: number; z: number; face?: number }[]
  moving?: boolean
  sweep?: boolean
  closed?: boolean
  platform?: boolean
  small?: boolean
  hung?: boolean
  /** An open-sided tent's own ground: its corner posts and the cloth left at its sides (the rest of its edge is open). */
  posts?: LocalFoot[]
  /** A walled tent's openings (checks/opening.ts): where each is in its wall, how wide, and what the plan calls it. */
  doors?: Door[]
  /** Where people sit on it (a sofa's, an armchair's): a crowd zone that says seated puts people here (plan/people.ts). */
  seats?: { x: number; z: number; face: number }[]
}
/** One opening of a tent, in its own frame: centred at (x, z) on a wall that runs along x (`along`) or along z. */
export interface Door { name: string; x: number; z: number; width: number; along: boolean }
/** The art a prefab draws on its surfaces: one handle per slot, and a led wall's tiles. */
export type ArtFor = { [slot: string]: ArtRef | null | undefined } & { tiles?: (ArtRef | null | undefined)[] }
export type Prefab = (P: Parts, o: Json, art: ArtFor | null, ctx?: { yaw?: number }) => PrefabInfo

// ── structures ──
export const stage: Prefab = (P, o, art) => {
  const { w = 26, d = 15, h = 14, deck = Math.min(1.8, 0.9 + w * 0.03), towers = true, s = 0.6 } = o
  P.box(w, deck, d, 0, deck / 2, 0, 'deck', C.deck)
  P.box(w + 0.02, deck * 0.9, 0.05, 0, deck * 0.45, d / 2 + 0.01, 'matte', C.dark)
  const cx = w / 2 - s, cz = d / 2 - s
  for (const [x, z] of [[-cx, -cz], [cx, -cz], [-cx, cz], [cx, cz]]) truss(P, [x, 0, z], [x, h, z], s)
  for (const z of [-cz, cz, 0]) truss(P, [-cx, h, z], [cx, h, z], s)
  for (const x of [-cx, cx]) truss(P, [x, h, -cz], [x, h, cz], s)
  P.box(w + 1, 0.25, d + 1, 0, h + 0.55, 0, 'matte', C.roof, 0, 0)
  // LED wall at the back, art from the dressing
  const lw = w * 0.56, lh = Math.min(h * 0.5, lw * 0.5625)
  P.box(lw + 0.4, lh + 0.4, 0.3, 0, deck + 0.4 + lh / 2, -d / 2 + 1, 'matte', C.dark)
  if (art?.led) P.plane(lw, lh, 0, deck + 0.4 + lh / 2, -d / 2 + 1.16, 'glow', 0xffffff, art.led)
  // line arrays hang at the front corners
  for (const x of [-1, 1]) for (let k = 0; k < 6; k++) P.box(1.1, 0.42, 0.8, x * (cx - 1.6), h - 1.6 - k * 0.45, cz - 0.4, 'matte', C.dark, 0, -0.05 * k)
  // banner towers either side
  let hw = w / 2 + 0.5
  if (towers) {
    const tw = Math.max(2.4, w * 0.15), th = h * 0.9
    for (const x of [-1, 1]) {
      const tx = x * (w / 2 + tw / 2 + 1.2)
      truss(P, [tx - tw / 2 + s / 2, 0, cz - 1.5], [tx - tw / 2 + s / 2, th, cz - 1.5], s * 0.7); truss(P, [tx + tw / 2 - s / 2, 0, cz - 1.5], [tx + tw / 2 - s / 2, th, cz - 1.5], s * 0.7)
      truss(P, [tx - tw / 2 + s / 2, th, cz - 1.5], [tx + tw / 2 - s / 2, th, cz - 1.5], s * 0.7)
      if (art?.tower) P.plane(tw - s * 0.9, th - 1.2, tx, th / 2 + 0.2, cz - 1.5 + s * 0.4, 'surface', 0xffffff, art.tower)
    }
    hw = w / 2 + tw + 1.8
  }
  // what a camera can't be inside or see through: the deck, the roof, the back wall, the towers (the stage front is open)
  const tw = Math.max(2.4, w * 0.15), solids: LocalSolid[] = [{ x: 0, z: 0, hw: w / 2, hd: d / 2, y0: 0, y1: deck }, { x: 0, z: 0, hw: w / 2 + 0.5, hd: d / 2 + 0.5, y0: h + 0.4, y1: h + 0.7 },
    { x: 0, z: -d / 2 + 1, hw: lw / 2 + 0.2, hd: 0.15, y0: deck + 0.2, y1: deck + 0.6 + lh }]
  if (towers) for (const x of [-1, 1]) solids.push({ x: x * (w / 2 + tw / 2 + 1.2), z: cz - 1.5, hw: tw / 2, hd: 0.3, y0: 0, y1: h * 0.9 })
  return { foots: [{ x: 0, z: 0, hw, hd: d / 2 + 0.5 }], h: h + 0.7, solids, anchors: { back: { x: 0, z: -d / 2 - 0.4, y: 0 }, front: { x: 0, z: d / 2, y: deck }, roof: { x: 0, z: cz - 0.4, y: h - 0.5 } }, surfaces: { led: [lw, lh], tower: towers ? [tw - s * 0.9, h * 0.9 - 1.2] : null } }
}

export const arch: Prefab = (P, o, art) => {
  const { span = 18, h = 9, s = 0.6 } = o, hs = Math.min(h * 0.3, 3), half = span / 2
  for (const x of [-half, half]) truss(P, [x, 0, 0], [x, hs, 0], s)
  const L = Math.PI * Math.sqrt((half ** 2 + (h - hs) ** 2) / 2), n = Math.max(6, Math.ceil(L / 1.4)), pts: V3[] = []
  for (let i = 0; i <= n; i++) { const th = Math.PI * i / n; pts.push([-half * Math.cos(th), hs + (h - hs) * Math.sin(th), 0]) }
  trussCurve(P, pts, s, [0, 0, 1])
  const bw = Math.min(span * 0.72, 16), bh = Math.max(1.2, span * 0.08)
  if (art?.banner) P.plane(bw, bh, 0, h - s - bh / 2 - 0.3, s / 2 + 0.05, 'surface', 0xffffff, art.banner)
  // What it blocks: the two straight legs, then the curved truss as one short box per segment (a truss beam is
  // solid to a camera that tries to fly through it; the opening under the curve stays clear)
  const solids: LocalSolid[] = [-half, half].map((x) => ({ x, z: 0, hw: s, hd: s, y0: 0, y1: hs }))
  for (let i = 0; i < n; i++) {
    const [a, b] = [pts[i], pts[i + 1]]
    solids.push({ x: (a[0] + b[0]) / 2, z: 0, hw: Math.abs(b[0] - a[0]) / 2 + s / 2, hd: s / 2 + 0.05, y0: Math.min(a[1], b[1]) - s / 2, y1: Math.max(a[1], b[1]) + s / 2 })
  }
  return {
    foots: [{ x: -half, z: 0, hw: s, hd: s }, { x: half, z: 0, hw: s, hd: s }], h, over: true, solids,
    opening: { x: 0, z: 0, width: span - 2 * s }, surfaces: { banner: [bw, bh] },
  }
}

export const wheel: Prefab = (P, o) => {
  const { r = 14, n = 24, gondolas = 12, s = 0.4 } = o, spin = o.spin ?? (o.turn_s_per_rev ? 2 * Math.PI / o.turn_s_per_rev : 0.06), cy = o.hub_h ?? r + 2.5
  for (const z of [-1, 1]) for (const x of [-1, 1]) truss(P, [x * 2.2, 0, z * r * 0.42], [x * 0.6, cy, 0], 0.45)
  P.prim('cyl', 0.6, 5.2, 0.6, 0, cy, 0, 'metal', C.truss, 0); P.add('cyl', 'metal', C.truss, new Matrix4().compose(new Vector3(0, cy, 0), new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2), new Vector3(0.5, 5, 0.5)))
  // the ring and spokes turn about the hub (x axis)
  P.push(0, cy, 0); P.beginMove(P.sid + ':ring', { type: 'spin', axis: 'x', speed: spin })
  const ring: V3[] = []; for (let i = 0; i < n; i++) { const a = 2 * Math.PI * i / n; ring.push([0, Math.sin(a) * r, Math.cos(a) * r]) }
  for (const x of [-1.2, 1.2]) trussCurve(P, ring.map(([, y, z]) => [x, y, z]), s, [1, 0, 0], true)
  for (const [, y, z] of ring) for (const x of [-1.2, 1.2]) P.member([0, 0, 0], [x, y, z], 0.05)
  P.endMove()
  // gondolas ride the ring and stay upright
  P.beginMove(P.sid + ':cars', { type: 'orbit', speed: spin, cy: 0 })
  for (let i = 0; i < gondolas; i++) { const a = 2 * Math.PI * i / gondolas; P.box(1.7, 1.5, 1.7, 0, Math.sin(a) * (r - 1.2), Math.cos(a) * (r - 1.2), 'matte', i % 2 ? C.red : C.white) }
  P.endMove(); P.pop()
  // what stands still (and blocks a camera whatever the time): the two A-frames of legs and the hub. The ring and the
  // gondolas move: they are checked over time, where they are at each moment. The footprint is the whole sweep.
  const legs: LocalSolid[] = []; for (const z of [-1, 1]) for (const x of [-1, 1]) legs.push(...legSolids([x * 2.2, 0, z * r * 0.42], [x * 0.6, cy, 0]))
  return { foots: [{ x: 0, z: 0, hw: 3, hd: r + 1.5 }], h: cy + r + 1, moving: true, sweep: true, counters: [{ x: 3.5, z: 0, face: Math.PI / 2 }], solids: [...legs, { x: 0, z: 0, hw: 2.6, hd: 0.6, y0: cy - 0.6, y1: cy + 0.6 }] }
}

export const stall: Prefab = (P, o, art) => {
  // everything stays inside the declared w × d × h, so a booth-sized kiosk is exactly its size
  const { w = 4, d = 3, h = 2.6, color = C.white } = o, roofT = Math.min(0.15, h * 0.1), bodyH = h - roofT
  P.box(w, bodyH, d * 0.8, 0, bodyH / 2, -d * 0.1, 'matte', color)
  P.box(w, Math.min(1.05, bodyH * 0.45), d * 0.2, 0, Math.min(1.05, bodyH * 0.45) / 2, d * 0.4, 'matte', C.dark)
  P.box(w, roofT, d, 0, h - roofT / 2, 0, 'matte', 0xe9e5dd)
  const sw = w * 0.9, sh = Math.min(0.7, w * 0.18, bodyH * 0.25)
  if (art?.fascia) P.plane(sw, sh, 0, bodyH - sh / 2 - 0.05, d * 0.3 + 0.01, 'surface', 0xffffff, art.fascia)
  if (o.flags) for (const x of [-1, 1]) pennant(P, x * (w / 2 - 0.15), h, d / 2 - 0.15, x < 0 ? C.red : C.white, 0.25)
  return { foots: [{ x: 0, z: 0, hw: w / 2, hd: d / 2 }], h, counters: [{ x: 0, z: d / 2 + 0.6 }], surfaces: { fascia: [sw, sh] } }
}

export const shop: Prefab = (P, o, art) => {
  // h, when given, is the whole height: each storey is h / storeys (2.4–8 m a floor)
  const { w = 7, d = 6, storeys = 2, color = 0xd9d4cb, awning = C.red } = o, fh = o.h ? Math.min(8, Math.max(2.4, o.h / storeys)) : 3.2
  P.box(w, fh, d, 0, fh / 2, 0, 'matte', color)
  P.box(w * 0.8, fh * 0.55, 0.06, 0, fh * 0.42, d / 2 + 0.03, 'metal', C.glass)
  for (let k = 1; k < storeys; k++) { P.box(w, fh - 0.2, d - 2, 0, fh * k + (fh - 0.2) / 2, -1, 'matte', color); P.box(w, 1, 0.08, 0, fh * k + 0.5, d / 2 - 0.1, 'metal', 0x8d939b) }
  P.box(w + 0.2, 0.15, 1.6, 0, fh - 0.3, d / 2 + 0.75, 'cloth', awning, 0, 0.25)
  const sw = w * 0.9, sh = 0.85
  if (art?.fascia) P.plane(sw, sh, 0, fh - 0.75, d / 2 + 0.02, 'surface', 0xffffff, art.fascia)
  if (o.flags) for (const x of [-1, 0, 1]) pennant(P, x * (w / 2 - 0.3), fh * storeys - (storeys > 1 ? 0 : 0), storeys > 1 ? -1 + (d - 2) / 2 - 0.2 : d / 2 - 0.3, x ? C.red : C.white, 0.3)
  return { foots: [{ x: 0, z: 0.4, hw: w / 2, hd: d / 2 + 0.4 }], h: fh * storeys, surfaces: { fascia: [sw, sh] } }
}

export const toilets: Prefab = (P, o) => {
  const n = o.n ?? Math.max(1, Math.round((o.w || 14.5) / 1.45)), W = o.w || n * 1.45, pitch = W / n, D = o.d || 1.3, H = o.h || 2.5
  for (let i = 0; i < n; i++) { const x = -W / 2 + pitch * (i + 0.5); P.box(pitch - 0.12, H - 0.12, D, x, (H - 0.12) / 2, 0, 'matte', 0x2f6fb3); P.box(pitch - 0.1, 0.12, D, x, H - 0.06, 0, 'matte', 0xe8e8e8) }
  return { foots: [{ x: 0, z: 0, hw: W / 2, hd: D / 2 }], h: H, closed: true }
}

/** A platform others stand on (a bar tent on a deck). */
export const deck: Prefab = (P, o) => { const { w = 12, d = 8, h = 0.3 } = o; P.box(w, h, d, 0, h / 2, 0, 'deck', 0x6b5a48); return { foots: [{ x: 0, z: 0, hw: w / 2, hd: d / 2 }], h, platform: true } }
/** A small prop (stool, bin, plant): a box with a size. */
export const prop: Prefab = (P, o) => { const { w = 0.4, d = 0.4, h = 0.7 } = o; P.box(w, h, d, 0, h / 2, 0, 'matte', o.color ?? 0x444444); return { foots: [{ x: 0, z: 0, hw: w / 2, hd: d / 2 }], h, small: true } }
/** A swinging ship ride: an A-frame and a hull that swings on an arm about the pivot. */
export const ride: Prefab = (P, o) => {
  const { pivot_h = 14, arm = 12, swing_deg = 60, period_s = 8, hull = [10, 3, 5] } = o
  for (const z of [-1, 1]) for (const x of [-1, 1]) truss(P, [x * pivot_h * 0.45, 0, z * (hull[2] / 2 + 1)], [0, pivot_h, z * (hull[2] / 2 + 1)], 0.45)
  P.push(0, pivot_h, 0); P.beginMove(P.sid + ':swing', { type: 'swing', axis: 'z', amp: swing_deg * Math.PI / 180, period: period_s })
  for (const z of [-1, 1]) P.member([0, 0, z * (hull[2] / 2 + 0.5)], [0, -arm, z * (hull[2] / 2 + 0.5)], 0.12)
  P.box(hull[0], hull[1], hull[2], 0, -arm - hull[1] / 2 + 0.5, 0, 'matte', C.red); P.prim('prism', hull[0] * 0.25, hull[1], hull[2], hull[0] * 0.55, -arm - hull[1] / 2 + 0.5, 0, 'matte', C.red, 0)
  P.endMove(); P.pop()
  // the footprint covers the whole sweep, so crowds keep out of it at every moment
  const reach = Math.sin(swing_deg * Math.PI / 180) * (arm + hull[1]) + hull[0] / 2
  // the A-frames' legs stand still; the arm and hull are checked over time
  const frames: LocalSolid[] = []; for (const z of [-1, 1]) for (const x of [-1, 1]) frames.push(...legSolids([x * pivot_h * 0.45, 0, z * (hull[2] / 2 + 1)], [0, pivot_h, z * (hull[2] / 2 + 1)]))
  return { foots: [{ x: 0, z: 0, hw: Math.max(reach, pivot_h * 0.45), hd: hull[2] / 2 + 1.2 }], h: pivot_h + 1, moving: true, sweep: true, solids: frames }
}

// a tent's sides in its own frame: front +z, back -z; left and right as seen facing out of the front
const TENT_SIDE: Record<string, number> = { front: 0, back: Math.PI, left: Math.PI / 2, right: -Math.PI / 2 }
const COMPASS: Record<string, number> = { south: 0, north: Math.PI, east: Math.PI / 2, west: -Math.PI / 2 }
type Side = 'front' | 'back' | 'left' | 'right'
/** Half the ground a tent's post or its cloth takes (m). */
const POST = 0.1
export const tent: Prefab = (P, o, _art, ctx = {}) => {
  const { w = 12, d = 8, h = 5, color = C.white } = o, wh = h * 0.55, t = 0.06
  // a shade sail and a stretch tent are open on every side unless the plan says where they are closed
  const sail = o.form === 'sail', open = sail || o.form === 'stretch'
  const openings: Json[] = o.openings ?? (open ? ['front', 'back', 'left', 'right'].map((face) => ({ face, from: 0, to: 1 })) : [])
  // which wall each opening is in (a compass side is turned into the tent's own frame by how it stands), and where
  const yaw = ctx.yaw || 0, wallOf = (name: Json): Side | null => { const a = TENT_SIDE[name] ?? (COMPASS[name] != null ? COMPASS[name] - yaw : null); if (a == null) return null; const k = Math.round(((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) / (Math.PI / 2)) % 4; return (['front', 'left', 'back', 'right'] as const)[k] }
  const cuts: Record<Side, [number, number][]> = { front: [], back: [], left: [], right: [] }, doors: Door[] = []
  for (const op of openings) {
    const side = wallOf(typeof op === 'string' ? op : op.face ?? op.side); if (!side) continue
    const L = side === 'front' || side === 'back' ? w : d
    let a: number, b: number
    if (typeof op === 'object' && op.from != null && op.to != null) { const f = (v: number) => (Math.min(1, Math.max(0, v)) - 0.5) * L; a = f(Math.min(op.from, op.to)); b = f(Math.max(op.from, op.to)) } /* from / to: fractions along the wall, end to end */ else { const ow = typeof op === 'object' && op.w ? op.w : L * 0.6, c = typeof op === 'object' && op.at != null ? op.at : 0; a = c - ow / 2; b = c + ow / 2 }
    cuts[side].push([Math.max(-L / 2, a), Math.min(L / 2, b)])
    const c0 = Math.max(-L / 2, a), c1 = Math.min(L / 2, b), sg = side === 'front' || side === 'left' ? 1 : -1, m = (c0 + c1) / 2
    if (c1 - c0 > 0.01) doors.push(side === 'front' || side === 'back' ? { name: String(typeof op === 'string' ? op : op.face ?? op.side), x: m, z: sg * d / 2, width: c1 - c0, along: true } : { name: String(typeof op === 'string' ? op : op.face ?? op.side), x: sg * w / 2, z: m, width: c1 - c0, along: false })
  }
  // the four walls, each left open where it is cut, then the roof
  const cloth: LocalFoot[] = []; let openSides = 0
  for (const side of ['front', 'back', 'left', 'right'] as const) {
    const along = side === 'front' || side === 'back', L = along ? w : d, sgn = side === 'front' || side === 'left' ? 1 : -1; let kept = 0
    const iv = cuts[side].filter(([a, b]) => b > a).sort((p, q) => p[0] - q[0]); let at = -L / 2
    const wall = (a: number, b: number) => { if (b - a < 0.01) return; const m = (a + b) / 2; kept += b - a; cloth.push(along ? { x: m, z: sgn * (d / 2 - POST), hw: (b - a) / 2, hd: POST } : { x: sgn * (w / 2 - POST), z: m, hw: POST, hd: (b - a) / 2 }); if (along) P.box(b - a, wh, t, m, wh / 2, sgn * (d / 2 - t / 2), 'cloth', color); else P.box(t, wh, b - a, sgn * (w / 2 - t / 2), wh / 2, m, 'cloth', color) }
    for (const [a, b] of iv) { wall(at, a); at = Math.max(at, b) }
    wall(at, L / 2); if (kept <= L / 2 + 0.01) openSides++
  }
  // (the roof is tagged, so a view may draw the tent without it and show what stands inside: issue #558)
  if (sail) { // four posts, two high and two low, and one sheet slung between them
    for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) P.member([x * (w / 2 - POST), 0, z * (d / 2 - POST)], [x * (w / 2 - POST), z < 0 ? h : h * 0.8, z * (d / 2 - POST)], 0.06)
    P.tag = 'roof'; P.box(w, 0.05, Math.hypot(d, h * 0.2), 0, h * 0.9, 0, 'cloth', color, 0, Math.atan2(h * 0.2, d)); P.tag = null
  } else {
    if (o.form === 'stretch') for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) P.member([x * (w / 2 - POST), 0, z * (d / 2 - POST)], [x * (w / 2 - POST), wh, z * (d / 2 - POST)], 0.06)
    P.tag = 'roof'; P.prim('prism', w, h - wh, d, 0, wh + (h - wh) / 2, 0, 'cloth', color, 0); P.tag = null
  }
  // an open tent is seen into: its roof is two sloped sheets (a stair of thin boxes, each slope's band at its height),
  // not a block, so a camera standing under the ridge is in the air inside, and one outside sees the roof through
  // an opening
  let solids: LocalSolid[] | undefined
  if (sail) solids = [{ x: 0, z: 0, hw: w / 2, hd: d / 2, y0: h * 0.8, y1: h }]
  else if (openings.length) {
    solids = []; const N = 6, dh = (h - wh) / N, at = (y: number) => (w / 2) * (1 - (y - wh) / (h - wh))
    for (let k = 0; k < N; k++) { const y0 = wh + k * dh, y1 = y0 + dh, a = at(y1), b = at(y0) + t; for (const s of [-1, 1]) solids.push({ x: s * (a + b) / 2, z: 0, hw: (b - a) / 2, hd: d / 2, y0, y1: y1 + t }) }
  }
  const posts = openSides < 3 ? undefined : [...cloth, ...[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, z]) => ({ x: x * (w / 2 - POST), z: z * (d / 2 - POST), hw: POST, hd: POST }))]
  return { foots: [{ x: 0, z: 0, hw: w / 2, hd: d / 2 }], h, solids, ...(posts ? { posts } : doors.length ? { doors } : {}) }
}

export const ledWall: Prefab = (P, o, art) => {
  const { w = 8, h = 4.5, lift = 2, thick = 0.3 } = o
  if (lift > 0.3) for (const x of [-1, 1]) truss(P, [x * (w / 2 + 0.3), 0, 0], [x * (w / 2 + 0.3), lift + h + 0.4, 0], 0.4)
  P.box(w + 0.3, h + 0.3, thick, 0, lift + h / 2, 0, 'matte', C.dark)
  if (art?.face) P.plane(w, h, 0, lift + h / 2, thick / 2 + 0.01, 'glow', 0xffffff, art.face)
  if (art?.tiles) art.tiles.forEach((t, i) => { const tw = w / (art.tiles as unknown[]).length; if (t) P.plane(tw * 0.96, h * 0.9, -w / 2 + tw * (i + 0.5), lift + h / 2, thick / 2 + 0.01, 'glow', 0xffffff, t) })
  return { foots: [{ x: 0, z: 0, hw: w / 2 + (lift > 0.3 ? 0.5 : 0.15), hd: thick / 2 }], h: lift + h + 0.5, solids: [{ x: 0, z: 0, hw: w / 2 + 0.15, hd: thick / 2, y0: lift - 0.15, y1: lift + h + 0.15 }], surfaces: { face: [w, h] } }
}
export const banner: Prefab = (P, o, art) => {
  const { w = 3, h = 2, lift = 0.5 } = o
  if (o.d) P.box(w, lift + h, o.d, 0, (lift + h) / 2, -o.d / 2, 'matte', C.dark)
  else for (const x of [-1, 1]) P.member([x * w / 2, 0, 0], [x * w / 2, lift + h, 0], 0.05)
  if (art?.face) P.plane(w, h, 0, lift + h / 2, 0.03, 'surface', 0xffffff, art.face)
  const hd = o.d ? o.d / 2 : 0.05
  return { foots: [{ x: 0, z: o.d ? -o.d / 2 : 0, hw: w / 2, hd }], h: lift + h, solids: [{ x: 0, z: o.d ? -o.d / 2 : 0, hw: w / 2, hd, y0: o.d ? 0 : lift, y1: lift + h }], surfaces: { face: [w, h] } }
}
/** A speaker column hung from a host's roof: no footprint (it's in the air). */
export const lineArray: Prefab = (P, o) => { const n = o.boxes || 8; for (let k = 0; k < n; k++) P.box(1.1, 0.42, 0.8, 0, -0.3 - k * 0.45, 0, 'matte', C.dark, 0, -0.04 * k); return { foots: [], h: 0, hung: true } }
/** A giant drinks can: label art wraps the body; silver lid with a ring pull. r and h in metres. */
export const giantCan: Prefab = (P, o, art) => {
  const { r = 1.6, h = 6, color = C.red } = o, rim = Math.min(0.35, h * 0.06)
  P.prim('cyl', r * 0.92, rim, r * 0.92, 0, rim / 2, 0, 'metal', 0xc9ccd1)
  P.add('cyl32', art?.label ? 'surface' : 'matte', art?.label ? 0xffffff : color, new Matrix4().compose(new Vector3(0, rim + (h - 2 * rim) / 2, 0), Q(0, Math.PI, 0), new Vector3(r, h - 2 * rim, r)), { art: art?.label })
  P.prim('cyl', r * 0.92, rim, r * 0.92, 0, h - rim / 2, 0, 'metal', 0xc9ccd1)
  P.prim('cyl', r * 0.8, 0.04, r * 0.8, 0, h + 0.02, 0, 'metal', 0xb3b7bd)
  P.box(r * 0.35, 0.04, r * 0.22, 0, h + 0.06, r * 0.35, 'metal', 0x9aa0a8)
  return { foots: [{ x: 0, z: 0, hw: r, hd: r }], h: h + 0.1, surfaces: { label: [2 * Math.PI * r, h - 2 * rim] } }
}


// ── what is already there, and the production kit (features/set-production-kit.clan) ──

/** An existing building: a plain block of its footprint and height (its coping is inside the height). */
export const existing: Prefab = (P, o) => {
  if (Array.isArray(o.outline) && o.outline.length >= 3) return outlined(P, o)
  const { w = 20, d = 12, h = 8 } = o, cap = Math.min(0.25, h * 0.1)
  P.box(w, h - cap, d, 0, (h - cap) / 2, 0, 'matte', o.color ?? 0xb9b4aa); P.box(w, cap, d, 0, h - cap / 2, 0, 'matte', 0x8f8a82)
  return { foots: [{ x: 0, z: 0, hw: w / 2, hd: d / 2 }], h, closed: true }
}
/** An existing building on its own outline (features/set-kit-more.clan): a wall along each edge, a post at each
 *  corner and a flat roof over the whole shape. The checks read it as footprint strips (plan/outline.ts). */
function outlined(P: Parts, o: Json): PrefabInfo {
  const poly: Pt[] = o.outline, h = o.h ?? 8, cap = Math.min(0.25, h * 0.1), t = 0.3, color = o.color ?? 0xb9b4aa, n = poly.length
  // which way is in: the outline's turning sense (shoelace sign)
  let s2 = 0; for (let i = 0; i < n; i++) { const [x1, z1] = poly[i], [x2, z2] = poly[(i + 1) % n]; s2 += x1 * z2 - x2 * z1 }
  const inward = s2 > 0 ? 1 : -1
  for (let i = 0; i < n; i++) {
    const [ax, az] = poly[i], [bx, bz] = poly[(i + 1) % n], L = Math.hypot(bx - ax, bz - az); if (L < 1e-6) continue
    const nx = (-(bz - az) / L) * inward, nz = ((bx - ax) / L) * inward
    P.box(t, h - cap, L, (ax + bx) / 2 + nx * t / 2, (h - cap) / 2, (az + bz) / 2 + nz * t / 2, 'matte', color, Math.atan2(bx - ax, bz - az))
    P.box(t, h - cap, t, ax, (h - cap) / 2, az, 'matte', color)
  }
  for (const [i, j, k] of triangulate(poly)) P.add('prism', 'matte', 0x8f8a82, triangleMatrix(poly[i], poly[j], poly[k], h, cap))
  const foots = outlineStrips(poly)
  return { foots, h, solids: foots.map((f) => ({ ...f, y0: 0, y1: h })), closed: true }
}
/** A temporary bridge: a deck `span` long (along its own z) and `w` wide, `h` above the ground, a ramp at each end
 *  (1 in 8 for people, 1 in 6 for vehicles) and a rail each side. Its footprint is the deck and both ramps. */
export const bridge: Prefab = (P, o) => {
  const { span = 10, w = o.use === 'vehicle' ? 4 : 2, h = 1.2 } = o, run = h * (o.use === 'vehicle' ? 6 : 8), slope = Math.atan2(h, run), t = 0.2
  P.box(w, t, span, 0, h - t / 2, 0, 'deck', 0x6b6f76)
  for (const s of [-1, 1]) {
    P.box(w, t, Math.hypot(run, h), 0, h / 2 - t / 2, s * (span / 2 + run / 2), 'deck', 0x6b6f76, 0, s * slope)
    for (const z of [-span / 2 + 0.2, span / 2 - 0.2]) P.box(0.2, h - t, 0.2, s * (w / 2 - 0.1), (h - t) / 2, z, 'metal', C.truss)
    P.member([s * w / 2, h + 1.1, -span / 2], [s * w / 2, h + 1.1, span / 2], 0.04); for (const z of [-span / 2, 0, span / 2]) P.member([s * w / 2, h, z], [s * w / 2, h + 1.1, z], 0.04)
  }
  return { foots: [{ x: 0, z: 0, hw: w / 2, hd: span / 2 + run }], h: h + 1.1, solids: [{ x: 0, z: 0, hw: w / 2, hd: span / 2 + run, y0: 0, y1: h }] }
}
/** A length of truss: flown at `lift` on a leg at each end, or lying on the ground when lift is 0. */
export const trussRun: Prefab = (P, o) => {
  const { span = 12, lift = 0, s = 0.5 } = o, half = span / 2
  if (lift <= 0.3) { truss(P, [-half, s / 2, 0], [half, s / 2, 0], s); return { foots: [{ x: 0, z: 0, hw: half, hd: s / 2 }], h: s } }
  for (const x of [-half, half]) truss(P, [x, 0, 0], [x, lift, 0], s)
  truss(P, [-half, lift + s / 2, 0], [half, lift + s / 2, 0], s)
  const solids: LocalSolid[] = [...[-half, half].map((x) => ({ x, z: 0, hw: s, hd: s, y0: 0, y1: lift })), { x: 0, z: 0, hw: half + s / 2, hd: s / 2 + 0.05, y0: lift, y1: lift + s }]
  return { foots: [{ x: -half, z: 0, hw: s, hd: s }, { x: half, z: 0, hw: s, hd: s }], h: lift + s, over: true, solids }
}
/** A signage portal frame: two truss legs, a flat truss beam and a banner under it. People walk through it. */
export const portal: Prefab = (P, o, art) => {
  const { span = 8, h = 5, s = 0.5 } = o, half = span / 2
  for (const x of [-half, half]) truss(P, [x, 0, 0], [x, h - s, 0], s)
  truss(P, [-half - s / 2, h - s / 2, 0], [half + s / 2, h - s / 2, 0], s)
  const bw = Math.max(0.5, span - 2 * s - 0.4), bh = Math.max(0.6, Math.min(1.6, h * 0.25))
  if (art?.banner) P.plane(bw, bh, 0, h - s - bh / 2 - 0.1, s / 2 + 0.05, 'surface', 0xffffff, art.banner)
  const solids: LocalSolid[] = [...[-half, half].map((x) => ({ x, z: 0, hw: s, hd: s, y0: 0, y1: h - s })), { x: 0, z: 0, hw: half + s, hd: s / 2 + 0.05, y0: h - s, y1: h }]
  return { foots: [{ x: -half, z: 0, hw: s, hd: s }, { x: half, z: 0, hw: s, hd: s }], h, over: true, solids, opening: { x: 0, z: 0, width: span - 2 * s }, surfaces: { banner: [bw, bh] } }
}
/** A generator set: a closed canopy on a skid, with its exhaust. */
export const generator: Prefab = (P, o) => {
  const { w = 3, d = 1.2, h = 1.8 } = o, skid = Math.min(0.2, h * 0.15)
  P.box(w, skid, d, 0, skid / 2, 0, 'metal', C.dark); P.box(w * 0.96, h - skid - 0.1, d * 0.96, 0, skid + (h - skid - 0.1) / 2, 0, 'matte', o.form === 'ac' ? 0xa3a8ab : 0x4b6455)
  if (o.form === 'ac') {
    // an AC plant: a grille front and a fan on top for each 1.2 m of its length
    P.box(w * 0.9, (h - skid) * 0.7, 0.03, 0, skid + (h - skid) * 0.45, d * 0.48 + 0.015, 'metal', 0x8d939b)
    const fans = Math.max(1, Math.round(w / 1.2)); for (let k = 0; k < fans; k++) P.prim('disc', Math.min(d, w / fans) * 0.38, 1, Math.min(d, w / fans) * 0.38, -w / 2 + w * (k + 0.5) / fans, h - 0.09, 0, 'metal', C.dark)
  } else P.box(0.15, 0.1, 0.15, w * 0.35, h - 0.05, 0, 'metal', C.truss)
  return { foots: [{ x: 0, z: 0, hw: w / 2, hd: d / 2 }], h, closed: true }
}
/** A water point: a trough with a tap post. */
export const waterPoint: Prefab = (P, o) => {
  const { w = 1.2, d = 0.6, h = 1.2 } = o, n = Math.max(1, o.taps ?? 2)
  P.box(w, h * 0.7, d, 0, h * 0.35, 0, 'matte', 0x7d8a94); P.box(w * 0.9, 0.04, d * 0.8, 0, h * 0.7 + 0.02, 0, 'metal', 0x3f7fb5)
  for (let i = 0; i < n; i++) P.box(0.06, h * 0.3, 0.06, -w / 2 + w * (i + 0.5) / n, h * 0.85, -d * 0.3, 'metal', C.truss)
  return { foots: [{ x: 0, z: 0, hw: w / 2, hd: d / 2 }], h, small: true }
}

// ── hospitality (features/set-kit-more.clan; issue #531) ──

/** A piece of furniture: its form (schema.ts FURNITURE) says its shape; everything stays inside w × d × h, front +z. */
export const furniture: Prefab = (P, o, art) => {
  const form = FURNITURE[o.form] ? o.form : 'sofa', def = FURNITURE[form], { w = def.w, d = def.d, h = def.h } = o
  const color = o.color ?? ({ sofa: 0x4a5a6e, armchair: 0x4a5a6e, lounge_set: 0x4a5a6e, coffee_table: 0x8a6a48, poseur: 0x2f2f2f, counter: 0xe9e2d4, planter: 0x7a6a58, screen: 0xcfc6b6, pod: 0xe8e4dc } as Record<string, number>)[form]
  const info: PrefabInfo = { foots: [{ x: 0, z: 0, hw: w / 2, hd: d / 2 }], h }
  /** A sofa (or chair) of width sw, depth sd, at (x, z) facing yaw: base, back and arms; its seats along its front. */
  const seat = (sw: number, sd: number, x: number, z: number, yaw: number, n: number) => {
    const sh = Math.min(0.45, h * 0.53), arm = Math.min(0.18, sw * 0.12), c = Math.cos(yaw), s = Math.sin(yaw)
    const at = (lx: number, lz: number): [number, number] => [x + lx * c + lz * s, z - lx * s + lz * c]
    const put = (bw: number, bh: number, bd: number, lx: number, y: number, lz: number, col: number) => { const [px, pz] = at(lx, lz); P.box(bw, bh, bd, px, y, pz, 'cloth', col, yaw) }
    put(sw, sh, sd, 0, sh / 2, 0, color)
    put(sw, h - sh, Math.min(0.2, sd * 0.25), 0, sh + (h - sh) / 2, -sd / 2 + Math.min(0.1, sd * 0.125), color)
    for (const sx of [-1, 1]) put(arm, Math.min(h, sh + 0.2), sd, sx * (sw / 2 - arm / 2), Math.min(h, sh + 0.2) / 2, 0, color)
    const seats = info.seats ||= []
    for (let k = 0; k < n; k++) { const [px, pz] = at(-sw / 2 + arm + (sw - 2 * arm) * (k + 0.5) / n, sd * 0.1); seats.push({ x: px, z: pz, face: yaw }) }
  }
  if (form === 'sofa' || form === 'armchair') seat(w, d, 0, 0, 0, o.seats ?? def.seats)
  else if (form === 'lounge_set') {
    // a sofa at the back, a chair either side facing in, a low table in the middle
    const per = Math.max(0, (o.seats ?? def.seats) - 2), sd = Math.min(0.9, d * 0.3), cw = Math.min(0.9, w * 0.25)
    seat(Math.min(2.2, w - 2 * cw), sd, 0, -d / 2 + sd / 2, 0, per)
    seat(cw, cw, -w / 2 + cw / 2, 0.2, Math.PI / 2, 1); seat(cw, cw, w / 2 - cw / 2, 0.2, -Math.PI / 2, 1)
    P.box(Math.min(1.2, w * 0.3), Math.min(0.45, h * 0.5), Math.min(0.6, d * 0.2), 0, Math.min(0.45, h * 0.5) / 2, 0.3, 'deck', 0x8a6a48)
  } else if (form === 'coffee_table' || form === 'poseur') {
    const top = Math.min(0.04, h * 0.1)
    P.box(w, top, d, 0, h - top / 2, 0, 'deck', color)
    if (form === 'poseur') { P.prim('cyl', 0.04, h - top, 0.04, 0, (h - top) / 2, 0, 'metal', C.truss); P.prim('cyl', Math.min(w, d) * 0.35, 0.03, Math.min(w, d) * 0.35, 0, 0.015, 0, 'metal', C.truss) }
    else for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) P.box(0.05, h - top, 0.05, sx * (w / 2 - 0.05), (h - top) / 2, sz * (d / 2 - 0.05), 'deck', color)
  } else if (form === 'counter') {
    P.box(w, h - 0.05, d * 0.85, 0, (h - 0.05) / 2, -d * 0.075, 'matte', color); P.box(w, 0.05, d, 0, h - 0.025, 0, 'deck', 0x2f2f2f)
    if (art?.face) P.plane(w * 0.96, (h - 0.05) * 0.9, 0, (h - 0.05) / 2, d * 0.35 + 0.01, 'surface', 0xffffff, art.face)
    info.surfaces = { face: [w * 0.96, (h - 0.05) * 0.9] }
    // a counter is where a queue starts: in front of it
    info.counters = [{ x: 0, z: d / 2 + 0.6 }]
  } else if (form === 'planter') {
    const soil = Math.min(0.5, h * 0.5)
    P.box(w, soil, d, 0, soil / 2, 0, 'matte', color)
    P.box(w * 0.9, h - soil, d * 0.8, 0, soil + (h - soil) / 2, 0, 'flat', 0x52703a)
  } else if (form === 'screen') {
    if (o.slats) { const n = Math.max(2, Math.round(w / 0.12)); for (let k = 0; k < n; k++) P.box(Math.min(0.06, w / n * 0.5), h, d, -w / 2 + w * (k + 0.5) / n, h / 2, 0, 'deck', color) }
    else P.box(w, h, d, 0, h / 2, 0, 'matte', color)
    if (art?.face) P.plane(w * 0.96, h * 0.9, 0, h / 2, d / 2 + 0.01, 'surface', 0xffffff, art.face)
    info.surfaces = { face: [w * 0.96, h * 0.9] }
  } else if (form === 'pod') {
    // a closed meeting pod: walls, a glazed front, a roof
    P.box(w, h - 0.1, d * 0.9, 0, (h - 0.1) / 2, -d * 0.05, 'matte', color)
    P.box(w * 0.8, h * 0.6, 0.04, 0, h * 0.5, d / 2 - 0.02, 'metal', C.glass)
    P.box(w, 0.1, d, 0, h - 0.05, 0, 'matte', 0x8f8a82)
    info.closed = true
  }
  return info
}
/** A modular container unit: one box a storey (20 ft is 6.1 m long, 40 ft 12.2 m), ribbed sides, a glazed front when
 *  it says so, and a printed side (`art.side`) on its front. */
export const container: Prefab = (P, o, art) => {
  const storeys = Math.max(1, Math.min(3, o.storeys ?? 1)), { w = CONTAINER.w, d = CONTAINER.d } = o, h = o.h ?? CONTAINER.storeyH * storeys, fh = h / storeys, color = o.color ?? 0x3f6f8f
  for (let k = 0; k < storeys; k++) {
    P.box(w, fh - 0.04, d, 0, k * fh + (fh - 0.04) / 2, 0, 'metal', color)
    const ribs = Math.max(2, Math.round(w / 0.6)); for (let r = 1; r < ribs; r++) for (const sz of [-1, 1]) P.box(0.05, fh * 0.8, 0.03, -w / 2 + w * r / ribs, k * fh + fh / 2, sz * (d / 2 + 0.015), 'metal', color)
    if (o.glazed) P.box(w * 0.7, fh * 0.55, 0.04, 0, k * fh + fh * 0.55, d / 2 + 0.03, 'metal', C.glass)
  }
  if (art?.side) P.plane(w * 0.9, h * 0.8, 0, h / 2, d / 2 + 0.06, 'surface', 0xffffff, art.side)
  return { foots: [{ x: 0, z: 0, hw: w / 2, hd: d / 2 }], h, closed: true, surfaces: { side: [w * 0.9, h * 0.8] } }
}

export const STRUCTURES: Record<string, Prefab> = { stage, arch, wheel, stall, shop, toilet_block: toilets, tent, led_wall: ledWall, banner, sign: banner, deck, prop, ride, line_array: lineArray, giant_can: giantCan, existing, bridge, truss: trussRun, portal, generator, water_point: waterPoint, furniture, container }
