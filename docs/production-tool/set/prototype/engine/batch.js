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
  constructor() { this.list = []; this.stack = [new THREE.Matrix4()]; this.sid = null; this.move = null; this.moves = new Map() }
  get top() { return this.stack[this.stack.length - 1] }
  push(x = 0, y = 0, z = 0, yaw = 0, s = 1) { const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(Y, yaw), new THREE.Vector3(s, s, s)); this.stack.push(this.top.clone().multiply(m)) }
  pushM(m) { this.stack.push(this.top.clone().multiply(m)) }
  pop() { this.stack.pop() }
  /** Parts emitted until endMove() belong to a moving group: { type:'spin', axis, speed } or { type:'orbit', … }. */
  beginMove(id, motion) { this.moves.set(id, { id, motion, pivot: this.top.clone() }); this.move = id; this.stack.push(new THREE.Matrix4()) }
  endMove() { this.move = null; this.stack.pop() }
  add(prim, mat, color, local, extra) { this.list.push({ prim, mat, color, m: this.top.clone().multiply(local), sid: this.sid, move: this.move, ...extra }) }
  /** An axis-aligned box: size (w, h, d), its centre at (x, y, z) in the current frame, turned by yaw. */
  box(w, h, d, x, y, z, mat = 'matte', color = 0xcccccc, yaw = 0, pitch = 0) {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'))
    this.add('box', mat, color, new THREE.Matrix4().compose(V(x, y, z), q, V(Math.max(w, 1e-3), Math.max(h, 1e-3), Math.max(d, 1e-3))))
  }
  prim(prim, sx, sy, sz, x, y, z, mat, color, yaw = 0) { this.add(prim, mat, color, new THREE.Matrix4().compose(V(x, y, z), new THREE.Quaternion().setFromAxisAngle(Y, yaw), V(sx, sy, sz))) }
  /** A round member (tube) from a to b, radius r. */
  member(a, b, r, mat = 'metal', color = 0x8d939b) {
    const A = V(...a), B = V(...b), d = B.clone().sub(A), L = d.length(); if (L < 1e-4) return
    const q = new THREE.Quaternion().setFromUnitVectors(Y, d.normalize())
    this.add('cyl', mat, color, new THREE.Matrix4().compose(A.clone().add(B).multiplyScalar(0.5), q, V(r, L, r)))
  }
  /** A flat surface facing local +z: size w × h, its centre at (x, y, z). art = { page, rect } from the sign atlas or an image key. */
  plane(w, h, x, y, z, mat, color, art, yaw = 0) { this.add('plane', mat, color ?? 0xffffff, new THREE.Matrix4().compose(V(x, y, z), new THREE.Quaternion().setFromAxisAngle(Y, yaw), V(w, h, 1)), { art }) }
}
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

/** Batch the parts into instanced meshes. Returns { group, moving, batches, update(t) }. */
export function build(parts, M, { shadows = true, override } = {}) {
  const geos = {}; const geo = (k) => geos[k] ||= PRIMS[k]()
  const root = new THREE.Group(); root.name = 'structures'
  const buckets = new Map()
  for (const p of parts.list) {
    const mat = override ? override(p) : (p.art?.page != null ? `${p.mat}:${p.art.page}` : p.art?.image ? `${p.mat === 'glow' ? 'glowimage' : 'image'}:${p.art.image}` : p.mat)
    if (mat === null) continue
    const key = `${p.move ?? ''}|${p.prim}|${mat}`
    if (!buckets.has(key)) buckets.set(key, { move: p.move, prim: p.prim, mat, items: [] })
    buckets.get(key).items.push(p)
  }
  const moving = new Map(); const batches = []
  const col = new THREE.Color()
  for (const b of buckets.values()) {
    let g = geo(b.prim)
    const rect = b.items[0].art?.rect
    if (rect) { g = g.clone(); g.setAttribute('uvRect', new THREE.InstancedBufferAttribute(new Float32Array(b.items.flatMap((p) => p.art.rect)), 4)) }
    const material = M[b.mat] ?? M.matte
    const mesh = new THREE.InstancedMesh(g, material, b.items.length)
    b.items.forEach((p, i) => { mesh.setMatrixAt(i, p.m); mesh.setColorAt(i, col.setHex(p.color ?? 0xffffff)) })
    mesh.computeBoundingSphere(); mesh.computeBoundingBox?.()
    const lit = !String(b.mat).startsWith('glow') && b.prim !== 'disc' && b.mat !== 'path' && b.mat !== 'ground'
    mesh.castShadow = shadows && lit && b.prim !== 'plane'; mesh.receiveShadow = lit
    mesh.userData = { key: b.prim + '|' + b.mat, count: b.items.length }
    batches.push(mesh)
    if (b.move) {
      if (!moving.has(b.move)) { const info = parts.moves.get(b.move); const grp = new THREE.Group(); grp.matrixAutoUpdate = false; grp.matrix.copy(info.pivot); grp.userData.motion = info.motion; moving.set(b.move, grp); root.add(grp) }
      moving.get(b.move).add(mesh)
    } else root.add(mesh)
  }
  const spin = new THREE.Matrix4(), axis = { x: new THREE.Vector3(1, 0, 0), y: Y, z: new THREE.Vector3(0, 0, 1) }
  function update(t) {
    for (const grp of moving.values()) {
      const mo = grp.userData.motion; const info = [...parts.moves.values()].find((x) => x.motion === mo)
      if (mo.type === 'swing') { grp.matrix.copy(info.pivot).multiply(spin.makeRotationAxis(axis[mo.axis || 'z'], mo.amp * Math.sin(2 * Math.PI * t / mo.period))) }
      if (mo.type === 'spin') { grp.matrix.copy(info.pivot).multiply(spin.makeRotationAxis(axis[mo.axis || 'y'], t * mo.speed)) }
      if (mo.type === 'orbit') {
        // each instance rides a point on a circle and stays upright (gondolas)
        const a = t * mo.speed; grp.matrix.copy(info.pivot)
        for (const mesh of grp.children) {
          const base = mesh.userData.base ||= Array.from({ length: mesh.count }, (_, i) => { const m = new THREE.Matrix4(); mesh.getMatrixAt(i, m); return m })
          const tmp = new THREE.Matrix4(), off = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3()
          base.forEach((m0, i) => {
            m0.decompose(off, q, s); const r = Math.hypot(off.y - mo.cy, off.z); const ang = Math.atan2(off.y - mo.cy, off.z) + a
            tmp.compose(new THREE.Vector3(off.x, mo.cy + Math.sin(ang) * r, Math.cos(ang) * r), q, s); mesh.setMatrixAt(i, tmp)
          })
          mesh.instanceMatrix.needsUpdate = true; mesh.computeBoundingSphere()
        }
      }
    }
  }
  return { group: root, moving, batches, update }
}
