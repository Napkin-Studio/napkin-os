// Kit pieces with sizes. Each takes its parameters in metres and emits parts in its own frame: origin on the
// ground at the footprint's centre, front toward local +z. Truss keeps its real section (0.4–0.6 m) whatever
// the size asked for, so a smaller stage is a smaller stage, not a shrunken one. Each returns its footprint(s),
// height, and anchors (counters for queues, an opening for entrances).
import * as THREE from 'three'

const C = { truss: 0x9aa1aa, dark: 0x1d1f24, deck: 0x6b5a48, roof: 0x2a2c31, white: 0xf1eee8, red: 0xE41E2B, glass: 0x22262d, grass: 0x5f7f45 }

// ── truss ──
/** A square truss from a to b (section s): four chords and zig-zag lacing on each face. */
export function truss(P, a, b, s = 0.5) {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), d = B.clone().sub(A), L = d.length(); if (L < 1e-3) return
  const t = d.clone().normalize(), ref = Math.abs(t.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)
  const u = new THREE.Vector3().crossVectors(t, ref).normalize(), v = new THREE.Vector3().crossVectors(t, u).normalize()
  const off = [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([i, j]) => u.clone().multiplyScalar(i * s / 2).add(v.clone().multiplyScalar(j * s / 2)))
  s = s > 0.05 ? s : 0.05; const rc = s * 0.07, rl = s * 0.035, n = Math.max(1, Math.min(20000, Math.round(L / s)))
  for (const o of off) P.member(A.clone().add(o).toArray(), B.clone().add(o).toArray(), rc)
  for (let k = 0; k < n; k++) for (let f = 0; f < 4; f++) {
    const o1 = off[f], o2 = off[(f + 1) % 4], z0 = (k / n) * L, z1 = ((k + 1) / n) * L
    const p = (o, z) => A.clone().add(t.clone().multiplyScalar(z)).add(o).toArray()
    P.member(k % 2 ? p(o1, z0) : p(o2, z0), k % 2 ? p(o2, z1) : p(o1, z1), rl)
  }
}
/** Truss along a curve of 3D points, its section held square to the curve and to `normal` (the curve's plane).
 *  Neighbouring segments share their chord points, so joints meet instead of overlapping. */
export function trussCurve(P, pts, s = 0.5, normal = [0, 0, 1], closed = false) {
  const N = new THREE.Vector3(...normal).normalize(), V = pts.map((p) => new THREE.Vector3(...p)), n = V.length
  const node = (i) => {
    const a = V[closed ? (i - 1 + n) % n : Math.max(0, i - 1)], b = V[closed ? (i + 1) % n : Math.min(n - 1, i + 1)]
    const t = b.clone().sub(a).normalize(), bi = new THREE.Vector3().crossVectors(t, N).normalize()
    return [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([i2, j]) => V[i].clone().add(N.clone().multiplyScalar(i2 * s / 2)).add(bi.clone().multiplyScalar(j * s / 2)))
  }
  const nodes = V.map((_, i) => node(i)), rc = s * 0.07, rl = s * 0.035
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = nodes[i], b = nodes[(i + 1) % n]
    for (let f = 0; f < 4; f++) { P.member(a[f].toArray(), b[f].toArray(), rc); P.member((i % 2 ? a[f] : a[(f + 1) % 4]).toArray(), (i % 2 ? b[(f + 1) % 4] : b[f]).toArray(), rl) }
  }
}

/** What a slanted truss leg blocks, as a few short boxes along it (a leg is open lattice: a slab across the
 *  whole frame would block a camera that sees straight through it). */
function legSolids(a, b, thick = 0.45, n = 4) {
  const out = []
  for (let i = 0; i < n; i++) {
    const p = (t) => a.map((v, k) => v + (b[k] - v) * t), p0 = p(i / n), p1 = p((i + 1) / n)
    out.push({ x: (p0[0] + p1[0]) / 2, z: (p0[2] + p1[2]) / 2, hw: Math.abs(p1[0] - p0[0]) / 2 + thick / 2, hd: Math.abs(p1[2] - p0[2]) / 2 + thick / 2, y0: Math.min(p0[1], p1[1]), y1: Math.max(p0[1], p1[1]) })
  }
  return out
}

// ── structures ──
export function stage(P, o, art) {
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
  const tw = Math.max(2.4, w * 0.15), solids = [{ x: 0, z: 0, hw: w / 2, hd: d / 2, y0: 0, y1: deck }, { x: 0, z: 0, hw: w / 2 + 0.5, hd: d / 2 + 0.5, y0: h + 0.4, y1: h + 0.7 },
    { x: 0, z: -d / 2 + 1, hw: lw / 2 + 0.2, hd: 0.15, y0: deck + 0.2, y1: deck + 0.6 + lh }]
  if (towers) for (const x of [-1, 1]) solids.push({ x: x * (w / 2 + tw / 2 + 1.2), z: cz - 1.5, hw: tw / 2, hd: 0.3, y0: 0, y1: h * 0.9 })
  return { foots: [{ x: 0, z: 0, hw, hd: d / 2 + 0.5 }], h: h + 0.7, solids, anchors: { back: { x: 0, z: -d / 2 - 0.4, y: 0 }, front: { x: 0, z: d / 2, y: deck }, roof: { x: 0, z: cz - 0.4, y: h - 0.5 } }, surfaces: { led: [lw, lh], tower: towers ? [tw - s * 0.9, h * 0.9 - 1.2] : null } }
}

export function arch(P, o, art) {
  const { span = 18, h = 9, s = 0.6 } = o, hs = Math.min(h * 0.3, 3), half = span / 2
  for (const x of [-half, half]) truss(P, [x, 0, 0], [x, hs, 0], s)
  const L = Math.PI * Math.sqrt((half ** 2 + (h - hs) ** 2) / 2), n = Math.max(6, Math.ceil(L / 1.4)), pts = []
  for (let i = 0; i <= n; i++) { const th = Math.PI * i / n; pts.push([-half * Math.cos(th), hs + (h - hs) * Math.sin(th), 0]) }
  trussCurve(P, pts, s, [0, 0, 1])
  const bw = Math.min(span * 0.72, 16), bh = Math.max(1.2, span * 0.08)
  if (art?.banner) P.plane(bw, bh, 0, h - s - bh / 2 - 0.3, s / 2 + 0.05, 'surface', 0xffffff, art.banner)
  // What it blocks: the two straight legs, then the curved truss as one short box per segment (a truss beam is
  // solid to a camera that tries to fly through it; the opening under the curve stays clear)
  const solids = [-half, half].map((x) => ({ x, z: 0, hw: s, hd: s, y0: 0, y1: hs }))
  for (let i = 0; i < n; i++) {
    const [a, b] = [pts[i], pts[i + 1]]
    solids.push({ x: (a[0] + b[0]) / 2, z: 0, hw: Math.abs(b[0] - a[0]) / 2 + s / 2, hd: s / 2 + 0.05, y0: Math.min(a[1], b[1]) - s / 2, y1: Math.max(a[1], b[1]) + s / 2 })
  }
  return {
    foots: [{ x: -half, z: 0, hw: s, hd: s }, { x: half, z: 0, hw: s, hd: s }], h, over: true, solids,
    opening: { x: 0, z: 0, width: span - 2 * s }, surfaces: { banner: [bw, bh] },
  }
}

export function wheel(P, o) {
  const { r = 14, n = 24, gondolas = 12, s = 0.4 } = o, spin = o.spin ?? (o.turn_s_per_rev ? 2 * Math.PI / o.turn_s_per_rev : 0.06), cy = o.hub_h ?? r + 2.5
  for (const z of [-1, 1]) for (const x of [-1, 1]) truss(P, [x * 2.2, 0, z * r * 0.42], [x * 0.6, cy, 0], 0.45)
  P.prim('cyl', 0.6, 5.2, 0.6, 0, cy, 0, 'metal', C.truss, 0); P.add('cyl', 'metal', C.truss, new THREE.Matrix4().compose(new THREE.Vector3(0, cy, 0), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2), new THREE.Vector3(0.5, 5, 0.5)))
  // the ring and spokes turn about the hub (x axis)
  P.push(0, cy, 0); P.beginMove(P.sid + ':ring', { type: 'spin', axis: 'x', speed: spin })
  const ring = []; for (let i = 0; i < n; i++) { const a = 2 * Math.PI * i / n; ring.push([0, Math.sin(a) * r, Math.cos(a) * r]) }
  for (const x of [-1.2, 1.2]) trussCurve(P, ring.map(([, y, z]) => [x, y, z]), s, [1, 0, 0], true)
  for (const [, y, z] of ring) for (const x of [-1.2, 1.2]) P.member([0, 0, 0], [x, y, z], 0.05)
  P.endMove()
  // gondolas ride the ring and stay upright
  P.beginMove(P.sid + ':cars', { type: 'orbit', speed: spin, cy: 0 })
  for (let i = 0; i < gondolas; i++) { const a = 2 * Math.PI * i / gondolas; P.box(1.7, 1.5, 1.7, 0, Math.sin(a) * (r - 1.2), Math.cos(a) * (r - 1.2), 'matte', i % 2 ? C.red : C.white) }
  P.endMove(); P.pop()
  // what stands still (and blocks a camera whatever the time): the two A-frames of legs and the hub. The ring and the
  // gondolas move: they are checked over time, where they are at each moment. The footprint is the whole sweep.
  const legs = []; for (const z of [-1, 1]) for (const x of [-1, 1]) legs.push(...legSolids([x * 2.2, 0, z * r * 0.42], [x * 0.6, cy, 0]))
  return { foots: [{ x: 0, z: 0, hw: 3, hd: r + 1.5 }], h: cy + r + 1, moving: true, sweep: true, counters: [{ x: 3.5, z: 0, face: Math.PI / 2 }], solids: [...legs, { x: 0, z: 0, hw: 2.6, hd: 0.6, y0: cy - 0.6, y1: cy + 0.6 }] }
}

export function stall(P, o, art) {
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

export function shop(P, o, art) {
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

export function toilets(P, o) {
  const n = o.n ?? Math.max(1, Math.round((o.w || 14.5) / 1.45)), W = o.w || n * 1.45, pitch = W / n, D = o.d || 1.3, H = o.h || 2.5
  for (let i = 0; i < n; i++) { const x = -W / 2 + pitch * (i + 0.5); P.box(pitch - 0.12, H - 0.12, D, x, (H - 0.12) / 2, 0, 'matte', 0x2f6fb3); P.box(pitch - 0.1, 0.12, D, x, H - 0.06, 0, 'matte', 0xe8e8e8) }
  return { foots: [{ x: 0, z: 0, hw: W / 2, hd: D / 2 }], h: H, closed: true }
}

/** A platform others stand on (a bar tent on a deck). */
export function deck(P, o) { const { w = 12, d = 8, h = 0.3 } = o; P.box(w, h, d, 0, h / 2, 0, 'deck', 0x6b5a48); return { foots: [{ x: 0, z: 0, hw: w / 2, hd: d / 2 }], h, platform: true } }
/** A small prop (stool, bin, plant): a box with a size. */
export function prop(P, o) { const { w = 0.4, d = 0.4, h = 0.7 } = o; P.box(w, h, d, 0, h / 2, 0, 'matte', o.color ?? 0x444444); return { foots: [{ x: 0, z: 0, hw: w / 2, hd: d / 2 }], h, small: true } }
/** A swinging ship ride: an A-frame and a hull that swings on an arm about the pivot. */
export function ride(P, o) {
  const { pivot_h = 14, arm = 12, swing_deg = 60, period_s = 8, hull = [10, 3, 5] } = o
  for (const z of [-1, 1]) for (const x of [-1, 1]) truss(P, [x * pivot_h * 0.45, 0, z * (hull[2] / 2 + 1)], [0, pivot_h, z * (hull[2] / 2 + 1)], 0.45)
  P.push(0, pivot_h, 0); P.beginMove(P.sid + ':swing', { type: 'swing', axis: 'z', amp: swing_deg * Math.PI / 180, period: period_s })
  for (const z of [-1, 1]) P.member([0, 0, z * (hull[2] / 2 + 0.5)], [0, -arm, z * (hull[2] / 2 + 0.5)], 0.12)
  P.box(hull[0], hull[1], hull[2], 0, -arm - hull[1] / 2 + 0.5, 0, 'matte', C.red); P.prim('prism', hull[0] * 0.25, hull[1], hull[2], hull[0] * 0.55, -arm - hull[1] / 2 + 0.5, 0, 'matte', C.red, 0)
  P.endMove(); P.pop()
  // the footprint covers the whole sweep, so crowds keep out of it at every moment
  const reach = Math.sin(swing_deg * Math.PI / 180) * (arm + hull[1]) + hull[0] / 2
  // the A-frames' legs stand still; the arm and hull are checked over time
  const frames = []; for (const z of [-1, 1]) for (const x of [-1, 1]) frames.push(...legSolids([x * pivot_h * 0.45, 0, z * (hull[2] / 2 + 1)], [0, pivot_h, z * (hull[2] / 2 + 1)]))
  return { foots: [{ x: 0, z: 0, hw: Math.max(reach, pivot_h * 0.45), hd: hull[2] / 2 + 1.2 }], h: pivot_h + 1, moving: true, sweep: true, solids: frames }
}

// a tent's sides in its own frame: front +z, back -z; left and right as seen facing out of the front
const TENT_SIDE = { front: 0, back: Math.PI, left: Math.PI / 2, right: -Math.PI / 2 }
const COMPASS = { south: 0, north: Math.PI, east: Math.PI / 2, west: -Math.PI / 2 }
export function tent(P, o, art, ctx = {}) {
  const { w = 12, d = 8, h = 5, color = C.white } = o, wh = h * 0.55, t = 0.06
  // which wall each opening is in (a compass side is turned into the tent's own frame by how it stands), and where
  const yaw = ctx.yaw || 0, wallOf = (name) => { const a = TENT_SIDE[name] ?? (COMPASS[name] != null ? COMPASS[name] - yaw : null); if (a == null) return null; const k = Math.round(((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) / (Math.PI / 2)) % 4; return ['front', 'left', 'back', 'right'][k] }
  const cuts = { front: [], back: [], left: [], right: [] }
  for (const op of o.openings || []) {
    const side = wallOf(typeof op === 'string' ? op : op.face ?? op.side); if (!side) continue
    const L = side === 'front' || side === 'back' ? w : d
    let a, b; if (typeof op === 'object' && op.from != null && op.to != null) { const f = (v) => (Math.min(1, Math.max(0, v)) - 0.5) * L; a = f(Math.min(op.from, op.to)); b = f(Math.max(op.from, op.to)) } /* from / to: fractions along the wall, end to end */ else { const ow = typeof op === 'object' && op.w ? op.w : L * 0.6, c = typeof op === 'object' && op.at != null ? op.at : 0; a = c - ow / 2; b = c + ow / 2 }
    cuts[side].push([Math.max(-L / 2, a), Math.min(L / 2, b)])
  }
  // the four walls, each left open where it is cut, then the roof
  for (const side of ['front', 'back', 'left', 'right']) {
    const along = side === 'front' || side === 'back', L = along ? w : d, sgn = side === 'front' || side === 'left' ? 1 : -1
    const iv = cuts[side].filter(([a, b]) => b > a).sort((p, q) => p[0] - q[0]); let at = -L / 2
    const wall = (a, b) => { if (b - a < 0.01) return; const m = (a + b) / 2; along ? P.box(b - a, wh, t, m, wh / 2, sgn * (d / 2 - t / 2), 'cloth', color) : P.box(t, wh, b - a, sgn * (w / 2 - t / 2), wh / 2, m, 'cloth', color) }
    for (const [a, b] of iv) { wall(at, a); at = Math.max(at, b) }
    wall(at, L / 2)
  }
  P.prim('prism', w, h - wh, d, 0, wh + (h - wh) / 2, 0, 'cloth', color, 0)
  // an open tent is seen into: its roof is two sloped sheets (a stair of thin boxes, each slope's band at its height),
  // not a block, so a camera standing under the ridge is in the air inside, and one outside sees the roof through
  // an opening
  let solids
  if (o.openings?.length) {
    solids = []; const N = 6, dh = (h - wh) / N, at = (y) => (w / 2) * (1 - (y - wh) / (h - wh))
    for (let k = 0; k < N; k++) { const y0 = wh + k * dh, y1 = y0 + dh, a = at(y1), b = at(y0) + t; for (const s of [-1, 1]) solids.push({ x: s * (a + b) / 2, z: 0, hw: (b - a) / 2, hd: d / 2, y0, y1: y1 + t }) }
  }
  return { foots: [{ x: 0, z: 0, hw: w / 2, hd: d / 2 }], h, solids }
}

export function ledWall(P, o, art) {
  const { w = 8, h = 4.5, lift = 2, thick = 0.3 } = o
  if (lift > 0.3) for (const x of [-1, 1]) truss(P, [x * (w / 2 + 0.3), 0, 0], [x * (w / 2 + 0.3), lift + h + 0.4, 0], 0.4)
  P.box(w + 0.3, h + 0.3, thick, 0, lift + h / 2, 0, 'matte', C.dark)
  if (art?.face) P.plane(w, h, 0, lift + h / 2, thick / 2 + 0.01, 'glow', 0xffffff, art.face)
  if (art?.tiles) art.tiles.forEach((t, i) => { const tw = w / art.tiles.length; if (t) P.plane(tw * 0.96, h * 0.9, -w / 2 + tw * (i + 0.5), lift + h / 2, thick / 2 + 0.01, 'glow', 0xffffff, t) })
  return { foots: [{ x: 0, z: 0, hw: w / 2 + (lift > 0.3 ? 0.5 : 0.15), hd: thick / 2 }], h: lift + h + 0.5, solids: [{ x: 0, z: 0, hw: w / 2 + 0.15, hd: thick / 2, y0: lift - 0.15, y1: lift + h + 0.15 }], surfaces: { face: [w, h] } }
}
export function banner(P, o, art) {
  const { w = 3, h = 2, lift = 0.5 } = o
  if (o.d) P.box(w, lift + h, o.d, 0, (lift + h) / 2, -o.d / 2, 'matte', C.dark)
  else for (const x of [-1, 1]) P.member([x * w / 2, 0, 0], [x * w / 2, lift + h, 0], 0.05)
  if (art?.face) P.plane(w, h, 0, lift + h / 2, 0.03, 'surface', 0xffffff, art.face)
  const hd = o.d ? o.d / 2 : 0.05
  return { foots: [{ x: 0, z: o.d ? -o.d / 2 : 0, hw: w / 2, hd }], h: lift + h, solids: [{ x: 0, z: o.d ? -o.d / 2 : 0, hw: w / 2, hd, y0: o.d ? 0 : lift, y1: lift + h }], surfaces: { face: [w, h] } }
}
/** A speaker column hung from a host's roof: no footprint (it's in the air). */
export function lineArray(P, o) { const n = o.boxes || 8; for (let k = 0; k < n; k++) P.box(1.1, 0.42, 0.8, 0, -0.3 - k * 0.45, 0, 'matte', C.dark, 0, -0.04 * k); return { foots: [], h: 0, hung: true } }
export function fencePanel(P, len, art, wh = 0.75) {
  const top = Math.max(1.1, wh + 0.25)
  P.member([-len / 2, 0, 0], [-len / 2, top, 0], 0.03); P.member([-len / 2, top, 0], [len / 2, top, 0], 0.025)
  // with art or without (a build with no atlas), the panel is the wrap's own size: the checks see what the render shows
  if (art) P.plane(len - 0.05, wh, 0, top - 0.1 - wh / 2, 0.02, 'surface', 0xffffff, art)
  else P.box(len, wh, 0.02, 0, top - 0.1 - wh / 2, 0, 'matte', 0xb7bcc2)
}
export function table(P) { P.box(2, 0.08, 0.8, 0, 0.75, 0, 'deck', 0x8a6a4a); for (const s of [-1, 1]) P.box(2, 0.06, 0.3, 0, 0.45, s * 0.6, 'deck', 0x8a6a4a) }
export function tree(P, h, tint) { P.prim('cyl', 0.25, h * 0.45, 0.25, 0, h * 0.22, 0, 'matte', 0x5b4632); P.prim('ico', h * 0.36, h * 0.4, h * 0.36, 0, h * 0.68, 0, 'flat', tint) }
export function pole(P, h = 6, lamp = true) { P.box(0.15, h, 0.15, 0, h / 2, 0, 'metal', 0x8d939b); if (lamp) P.box(0.6, 0.25, 0.3, 0, h, 0.1, 'matte', C.dark) }

// ── decorations ──
const Q = (x, y, z) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'YXZ'))
/** A triangle of cloth: the prism primitive pressed flat. dir 'down' hangs point-down (bunting), 'side' flies sideways (pennant). */
function pennantTri(P, x, y, z, base, len, yaw, color, dir = 'down') {
  const q = dir === 'down' ? Q(0, yaw, Math.PI) : Q(0, yaw, -Math.PI / 2)
  const off = dir === 'down' ? [0, -len / 2, 0] : [len / 2, 0, 0]; const [ox, oz] = [off[0] * Math.cos(yaw), -off[0] * Math.sin(yaw)]
  P.add('prism', 'cloth', color, new THREE.Matrix4().compose(new THREE.Vector3(x + ox, y + off[1], z + oz), q, new THREE.Vector3(base, len, 0.015)))
}
/** A flag on top of a pole (the pole's frame): a small cloth panel flying to the side. */
export function flag(P, h, w = 1.2, fh = 0.8, color = C.red) { P.box(w, fh, 0.02, w / 2 + 0.08, h - fh / 2 - 0.05, 0, 'cloth', color); P.prim('ico', 0.09, 0.09, 0.09, 0, h + 0.05, 0, 'metal', 0xd8c27a) }
/** A tiny pennant on a stick: for roofs and counters. */
export function pennant(P, x, y, z, color = C.red, size = 0.35) { P.box(0.02, size * 2.2, 0.02, x, y + size * 1.1, z, 'metal', 0x8d939b); pennantTri(P, x + 0.01, y + size * 2.2 - size * 0.3, z, size * 0.6, size, 0, color, 'side') }
/** A string of bunting from a to b ([x, y, z] in the current frame), sagging in the middle, flags every 0.45 m. */
export function buntingString(P, a, b, sag = 0.6, colors = [C.red, C.white], flagLen = 0.35) {
  const L = Math.hypot(b[0] - a[0], b[2] - a[2]), n = Math.max(2, Math.round(L / 0.45)), yaw = Math.atan2(b[0] - a[0], b[2] - a[2]) - Math.PI / 2
  const at = (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - 4 * sag * t * (1 - t), a[2] + (b[2] - a[2]) * t]
  const seg = 8; for (let k = 0; k < seg; k++) P.member(at(k / seg), at((k + 1) / seg), 0.012, 'matte', 0xf1eee8)
  for (let i = 1; i < n; i++) { const [x, y, z] = at(i / n); pennantTri(P, x, y - 0.01, z, flagLen * 0.85, flagLen, yaw, colors[i % colors.length], 'down') }
}
/** A giant drinks can: label art wraps the body; silver lid with a ring pull. r and h in metres. */
export function giantCan(P, o, art) {
  const { r = 1.6, h = 6, color = C.red } = o, rim = Math.min(0.35, h * 0.06)
  P.prim('cyl', r * 0.92, rim, r * 0.92, 0, rim / 2, 0, 'metal', 0xc9ccd1)
  P.add('cyl32', art?.label ? 'surface' : 'matte', art?.label ? 0xffffff : color, new THREE.Matrix4().compose(new THREE.Vector3(0, rim + (h - 2 * rim) / 2, 0), Q(0, Math.PI, 0), new THREE.Vector3(r, h - 2 * rim, r)), { art: art?.label })
  P.prim('cyl', r * 0.92, rim, r * 0.92, 0, h - rim / 2, 0, 'metal', 0xc9ccd1)
  P.prim('cyl', r * 0.8, 0.04, r * 0.8, 0, h + 0.02, 0, 'metal', 0xb3b7bd)
  P.box(r * 0.35, 0.04, r * 0.22, 0, h + 0.06, r * 0.35, 'metal', 0x9aa0a8)
  return { foots: [{ x: 0, z: 0, hw: r, hd: r }], h: h + 0.1, surfaces: { label: [2 * Math.PI * r, h - 2 * rim] } }
}

export const STRUCTURES = { stage, arch, wheel, stall, shop, toilet_block: toilets, tent, led_wall: ledWall, banner, sign: banner, deck, prop, ride, line_array: lineArray, giant_can: giantCan }
