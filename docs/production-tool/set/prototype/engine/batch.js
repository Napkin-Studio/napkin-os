// Parts and batching. Prefabs never make meshes: they emit parts (a unit primitive, a material class, a colour, a
// matrix). build() groups every part by (primitive, material class, atlas page) into ONE InstancedMesh, so a
// thousand fence panels or forty stalls cost the same draw calls as one. Colours ride on instanceColor, so
// colours never make new materials either. Moving parts (a wheel's ring, its gondolas) batch in their own group.
import * as THREE from 'three'

// ── unit primitives (centred on the origin, size 1) ──
function prismGeo() {
  // a triangular prism for roofs: the triangle in x-y (base at y -0.5, ridge at y 0.5), extruded along z
  const s = new THREE.Shape(); s.moveTo(-0.5, -0.5); s.lineTo(0.5, -0.5); s.lineTo(0, 0.5); s.closePath()
  const g = new THREE.ExtrudeGeometry(s, { depth: 1, bevelEnabled: false }); g.translate(0, 0, -0.5); return g
}
const discGeo = () => { const g = new THREE.CircleGeometry(1, 16); g.rotateX(-Math.PI / 2); return g }
export const PRIMS = {
  box: () => new THREE.BoxGeometry(1, 1, 1),
  cyl: () => new THREE.CylinderGeometry(1, 1, 1, 8, 1),
  cyl6: () => new THREE.CylinderGeometry(1, 1, 1, 6, 1, true),
  prism: prismGeo,
  ico: () => new THREE.IcosahedronGeometry(1, 0),
  disc: discGeo,
  plane: () => new THREE.PlaneGeometry(1, 1),
  cyl32: () => new THREE.CylinderGeometry(1, 1, 1, 32, 1, true),
}

/** The part collector. Prefabs call box(), member(), plane()… in their own frame; push() places a frame. */
export class Parts {
  constructor() { this.list = []; this.stack = [new THREE.Matrix4()]; this.sid = null; this.move = null; this.moves = new Map(); this.limit = Infinity; this.base = 0 }
  /** Where things stand, to undo one item that failed: its parts, frames and moving groups are taken back out. */
  mark() { return { n: this.list.length, depth: this.stack.length, moves: new Set(this.moves.keys()), sid: this.sid } }
  undo(k) { this.list.length = k.n; this.stack.length = k.depth; for (const id of [...this.moves.keys()]) if (!k.moves.has(id)) this.moves.delete(id); this.move = null; this.sid = k.sid; this.limit = Infinity }
  get top() { return this.stack[this.stack.length - 1] }
  push(x = 0, y = 0, z = 0, yaw = 0, s = 1) { const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(Y, yaw), new THREE.Vector3(s, s, s)); this.stack.push(this.top.clone().multiply(m)) }
  pushM(m) { this.stack.push(this.top.clone().multiply(m)) }
  pop() { this.stack.pop() }
  /** Parts emitted until endMove() belong to a moving group: { type:'spin', axis, speed } or { type:'orbit', … }. */
  beginMove(id, motion) { this.moves.set(id, { id, motion, pivot: this.top.clone() }); this.move = id; this.stack.push(new THREE.Matrix4()) }
  endMove() { this.move = null; this.stack.pop() }
  /** Every part is checked as it's made: a matrix with a NaN or an endless number never reaches the GPU, and one
   *  item can't run away with millions of parts (limit is set per item by the compiler). Either throws PartError. */
  add(prim, mat, color, local, extra) {
    const m = this.top.clone().multiply(local), e = m.elements
    for (let i = 0; i < 16; i++) if (!Number.isFinite(e[i])) throw new PartError('bad', `a ${prim} came out with a position or size that is not a number`)
    if (this.list.length >= this.limit) throw new PartError('many', `it makes more than ${(this.limit - this.base).toLocaleString('en')} parts`)
    this.list.push({ prim, mat, color, m, sid: this.sid, move: this.move, ...extra })
  }
  /** An axis-aligned box: size (w, h, d), its centre at (x, y, z) in the current frame, turned by yaw. */
  box(w, h, d, x, y, z, mat = 'matte', color = 0xcccccc, yaw = 0, pitch = 0) {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'))
    this.add('box', mat, color, new THREE.Matrix4().compose(V(x, y, z), q, V(Math.max(w, 1e-3), Math.max(h, 1e-3), Math.max(d, 1e-3))))
  }
  prim(prim, sx, sy, sz, x, y, z, mat, color, yaw = 0) { this.add(prim, mat, color, new THREE.Matrix4().compose(V(x, y, z), new THREE.Quaternion().setFromAxisAngle(Y, yaw), V(sx, sy, sz))) }
  /** A round member (tube) from a to b, radius r. Thin members (lattice, spokes, rails) are open 6-sided tubes:
   *  12 triangles, not 32; their ends meet joints, so caps never show. A funfair is ~40 k of them. */
  member(a, b, r, mat = 'metal', color = 0x8d939b) {
    const A = V(...a), B = V(...b), d = B.clone().sub(A), L = d.length(); if (L < 1e-4) return
    const q = new THREE.Quaternion().setFromUnitVectors(Y, d.normalize())
    this.add(r < 0.15 ? 'cyl6' : 'cyl', mat, color, new THREE.Matrix4().compose(A.clone().add(B).multiplyScalar(0.5), q, V(r, L, r)))
  }
  /** A flat surface facing local +z: size w × h, its centre at (x, y, z). art = { page, rect } from the sign atlas or an image key. */
  plane(w, h, x, y, z, mat, color, art, yaw = 0) { this.add('plane', mat, color ?? 0xffffff, new THREE.Matrix4().compose(V(x, y, z), new THREE.Quaternion().setFromAxisAngle(Y, yaw), V(w, h, 1)), { art }) }
}
export class PartError extends Error { constructor(kind, msg) { super(msg); this.kind = kind } }
const Y = new THREE.Vector3(0, 1, 0)
const V = (x, y, z) => new THREE.Vector3(x, y, z)

// ── materials: one per class, shared by every batch of that class ──
export function makeMaterials(atlas, images = {}) {
  const std = (o) => new THREE.MeshStandardMaterial({ color: 0xffffff, ...o })
  const M = {
    matte: std({ roughness: 0.9 }),
    flat: std({ roughness: 0.95, flatShading: true }),
    metal: std({ roughness: 0.45, metalness: 0.55 }),
    deck: std({ roughness: 0.85 }),
    cloth: std({ roughness: 1, side: THREE.DoubleSide }),
    ground: std({ roughness: 1 }),
    path: std({ roughness: 1, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
  }
  // atlas pages: lit signs (surface) and self-lit ones (glow), per page
  atlas?.pages.forEach((tex, i) => {
    // printed art shows its own colours (brand-true): not lit, not tone-mapped. Signs don't take shadows for it.
    M['surface:' + i] = withUvRect(new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }))
    M['glow:' + i] = withUvRect(new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }))
  })
  for (const [k, tex] of Object.entries(images)) {
    M['image:' + k] = new THREE.MeshBasicMaterial({ map: tex, toneMapped: false })
    M['glowimage:' + k] = new THREE.MeshBasicMaterial({ map: tex, toneMapped: false })
  }
  return M
}
/** Each instance carries its own rectangle of the atlas (attribute uvRect = u, v, w, h). */
function withUvRect(mat) {
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 uvRect;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\n#ifdef USE_MAP\n vMapUv = vMapUv * uvRect.zw + uvRect.xy;\n#endif')
  }
  mat.customProgramCacheKey = () => 'uvRect'
  return mat
}

/** Batch the parts into instanced meshes. Returns { group, moving, batches, update(t) }.
 *  Moving parts batch by (primitive, material) like everything else, across every ride: sixty swing ships are
 *  one mesh per part type, not sixty. Each instance keeps its ride's pivot, its motion and its own local matrix;
 *  update(t) poses them on the CPU (a few thousand matrices a frame). */
/** Where a moving part is at time t: its group's pivot × the motion at t × the part's own place. Shared by the
 *  renderer and the checks, so what's checked over time is exactly what's drawn. */
const _R = new THREE.Matrix4(), _off = new THREE.Vector3(), _q = new THREE.Quaternion(), _sc = new THREE.Vector3(), _P2 = new THREE.Vector3()
const AXIS = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) }
export function poseMove(move, local, t, out = new THREE.Matrix4()) {
  const mo = move.motion
  if (mo.type === 'swing') return out.copy(move.pivot).multiply(_R.makeRotationAxis(AXIS[mo.axis || 'z'], mo.period > 0 ? mo.amp * Math.sin(2 * Math.PI * t / mo.period) : 0)).multiply(local)
  if (mo.type === 'spin') return out.copy(move.pivot).multiply(_R.makeRotationAxis(AXIS[mo.axis || 'y'], t * mo.speed)).multiply(local)
  if (mo.type === 'orbit') {
    // each gondola rides a point on the circle and stays upright
    local.decompose(_off, _q, _sc); const r = Math.hypot(_off.y - mo.cy, _off.z), ang = Math.atan2(_off.y - mo.cy, _off.z) + t * mo.speed
    return out.copy(move.pivot).multiply(_R.compose(_P2.set(_off.x, mo.cy + Math.sin(ang) * r, Math.cos(ang) * r), _q, _sc))
  }
  return out.copy(move.pivot).multiply(local)
}
/** How long one motion takes to repeat, in seconds. */
export const motionPeriod = (mo) => mo.type === 'swing' ? (mo.period > 0 ? mo.period : Infinity) : Math.abs(2 * Math.PI / (mo.speed || 1e-9))

/** build() in steps: yields every ~2 k parts, so a big set never blocks the page for long. */
export function build(parts, M, opts) { const g = buildSteps(parts, M, opts); for (;;) { const r = g.next(); if (r.done) return r.value } }
export function* buildSteps(parts, M, { shadows = true, override } = {}) {
  const geos = {}; const geo = (k) => geos[k] ||= PRIMS[k]()
  const root = new THREE.Group(); root.name = 'structures'
  const buckets = new Map()
  let n = 0
  for (const p of parts.list) {
    if ((++n & 4095) === 0) yield
    const mat = override ? override(p) : (p.art?.page != null ? `${p.mat}:${p.art.page}` : p.art?.image ? `${p.mat === 'glow' ? 'glowimage' : 'image'}:${p.art.image}` : p.mat)
    if (mat === null) continue
    const key = `${p.move != null ? 'M' : ''}|${p.prim}|${mat}`
    if (!buckets.has(key)) buckets.set(key, { moving: p.move != null, prim: p.prim, mat, items: [] })
    buckets.get(key).items.push(p)
  }
  const batches = [], movingMeshes = []
  const col = new THREE.Color()
  for (const b of buckets.values()) {
    let g = geo(b.prim)
    const rect = b.items[0].art?.rect
    if (rect) { g = g.clone(); g.setAttribute('uvRect', new THREE.InstancedBufferAttribute(new Float32Array(b.items.flatMap((p) => p.art?.rect || [0, 0, 1, 1])), 4)) }
    const material = M[b.mat] ?? M.matte
    const mesh = new THREE.InstancedMesh(g, material, b.items.length)
    for (let i = 0; i < b.items.length; i++) { const p = b.items[i]; mesh.setMatrixAt(i, b.moving ? parts.moves.get(p.move).pivot.clone().multiply(p.m) : p.m); mesh.setColorAt(i, col.setHex(p.color ?? 0xffffff)); if ((++n & 2047) === 0) yield }
    mesh.computeBoundingSphere(); mesh.computeBoundingBox?.()
    const lit = !String(b.mat).startsWith('glow') && b.prim !== 'disc' && b.mat !== 'path' && b.mat !== 'ground'
    mesh.castShadow = shadows && lit && b.prim !== 'plane'; mesh.receiveShadow = lit
    mesh.userData = { key: b.prim + '|' + b.mat, count: b.items.length }
    if (b.moving) {
      mesh.frustumCulled = false   // its instances move: the static bounding sphere would be wrong
      mesh.userData.inst = b.items.map((p) => ({ local: p.m, move: parts.moves.get(p.move) }))
      movingMeshes.push(mesh)
    }
    batches.push(mesh); root.add(mesh)
  }
  const W = new THREE.Matrix4()
  function update(t) {
    for (const mesh of movingMeshes) {
      mesh.userData.inst.forEach(({ local, move }, i) => mesh.setMatrixAt(i, poseMove(move, local, t, W)))
      mesh.instanceMatrix.needsUpdate = true
    }
  }
  return { group: root, moving: movingMeshes, batches, update }
}
