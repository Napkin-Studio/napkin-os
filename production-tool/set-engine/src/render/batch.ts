// Batching. build() groups every part (kit/parts.ts) by (primitive, material class, atlas page) into ONE
// InstancedMesh, so a thousand fence panels or forty stalls cost the same draw calls as one. Colours ride on
// instanceColor, so colours never make new materials either. Moving parts (a wheel's ring, its gondolas) batch in
// their own group. Ported from the prototype's batch.js (the render half; Parts is in kit/parts.ts).
import * as THREE from 'three'
import { poseMove } from '../kit/parts'
import type { Part, Parts, Prim, MoveGroup } from '../kit/parts'
import type { Atlas } from '../art/atlas'

// ── unit primitives (centred on the origin, size 1) ──
function prismGeo(): THREE.BufferGeometry {
  // a triangular prism for roofs: the triangle in x-y (base at y -0.5, ridge at y 0.5), extruded along z
  const s = new THREE.Shape(); s.moveTo(-0.5, -0.5); s.lineTo(0.5, -0.5); s.lineTo(0, 0.5); s.closePath()
  const g = new THREE.ExtrudeGeometry(s, { depth: 1, bevelEnabled: false }); g.translate(0, 0, -0.5); return g
}
const discGeo = (): THREE.BufferGeometry => { const g = new THREE.CircleGeometry(1, 16); g.rotateX(-Math.PI / 2); return g }
export const PRIMS: Record<Prim, () => THREE.BufferGeometry> = {
  box: () => new THREE.BoxGeometry(1, 1, 1),
  cyl: () => new THREE.CylinderGeometry(1, 1, 1, 8, 1),
  cyl6: () => new THREE.CylinderGeometry(1, 1, 1, 6, 1, true),
  prism: prismGeo,
  ico: () => new THREE.IcosahedronGeometry(1, 0),
  disc: discGeo,
  plane: () => new THREE.PlaneGeometry(1, 1),
  cyl32: () => new THREE.CylinderGeometry(1, 1, 1, 32, 1, true),
}

export type Materials = Record<string, THREE.Material>

// ── materials: one per class, shared by every batch of that class ──
export function makeMaterials(atlas: Atlas | null | undefined, images: Record<string, THREE.Texture> = {}): Materials {
  const std = (o: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial({ color: 0xffffff, ...o })
  const M: Materials = {
    matte: std({ roughness: 0.9 }),
    flat: std({ roughness: 0.95, flatShading: true }),
    metal: std({ roughness: 0.45, metalness: 0.55 }),
    deck: std({ roughness: 0.85 }),
    cloth: std({ roughness: 1, side: THREE.DoubleSide }),
    ground: std({ roughness: 1, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
    path: std({ roughness: 1, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
    // ground laid flat (plan/ground.ts): water, and the site marks a still never shows (translucent, over the grass)
    water: std({ roughness: 0.2, metalness: 0.1, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
    mark: std({ roughness: 1, transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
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
/** Each instance carries its own rectangle of the atlas (attribute uvRect = u, v, w, h). Exported for the pixel test. */
export function withUvRect<T extends THREE.Material>(mat: T): T {
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 uvRect;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\n#ifdef USE_MAP\n vMapUv = vMapUv * uvRect.zw + uvRect.xy;\n#endif')
  }
  mat.customProgramCacheKey = () => 'uvRect'
  return mat
}

export interface Built {
  group: THREE.Group
  moving: THREE.InstancedMesh[]
  batches: THREE.InstancedMesh[]
  /** Pose the moving parts at time t (seconds). */
  update(t: number): void
}
export interface BuildOptions { shadows?: boolean; override?: ((p: Part) => string | null) | null }

/** Batch the parts into instanced meshes. Moving parts batch by (primitive, material) like everything else, across
 *  every ride: sixty swing ships are one mesh per part type, not sixty. Each instance keeps its ride's pivot, its
 *  motion and its own local matrix; update(t) poses them on the CPU (a few thousand matrices a frame). */
export function build(parts: Parts, M: Materials, opts?: BuildOptions): Built { const g = buildSteps(parts, M, opts); for (;;) { const r = g.next(); if (r.done) return r.value } }
/** build() in steps: yields every ~2 k parts, so a big set never blocks the page for long. */
export function* buildSteps(parts: Parts, M: Materials, { shadows = true, override }: BuildOptions = {}): Generator<void, Built, void> {
  const geos: Partial<Record<Prim, THREE.BufferGeometry>> = {}; const geo = (k: Prim) => geos[k] ||= PRIMS[k]()
  const root = new THREE.Group(); root.name = 'structures'
  const buckets = new Map<string, { moving: boolean; prim: Prim; mat: string; items: Part[] }>()
  let n = 0
  for (const p of parts.list) {
    if ((++n & 4095) === 0) yield
    const mat = override ? override(p) : (p.art?.page != null ? `${p.mat}:${p.art.page}` : p.art?.image ? `${p.mat === 'glow' ? 'glowimage' : 'image'}:${p.art.image}` : p.mat)
    if (mat === null) continue
    const key = `${p.move != null ? 'M' : ''}|${p.prim}|${mat}`
    if (!buckets.has(key)) buckets.set(key, { moving: p.move != null, prim: p.prim, mat, items: [] })
    buckets.get(key)!.items.push(p)
  }
  const batches: THREE.InstancedMesh[] = [], movingMeshes: THREE.InstancedMesh[] = []
  const col = new THREE.Color()
  for (const b of buckets.values()) {
    let g = geo(b.prim)
    const rect = b.items[0].art?.rect
    if (rect) { g = g.clone(); g.setAttribute('uvRect', new THREE.InstancedBufferAttribute(new Float32Array(b.items.flatMap((p) => p.art?.rect || [0, 0, 1, 1])), 4)) }
    const material = M[b.mat] ?? M.matte
    const mesh = new THREE.InstancedMesh(g, material, b.items.length)
    for (let i = 0; i < b.items.length; i++) { const p = b.items[i]; mesh.setMatrixAt(i, b.moving ? parts.moves.get(p.move!)!.pivot.clone().multiply(p.m) : p.m); mesh.setColorAt(i, col.setHex(p.color ?? 0xffffff)); if ((++n & 2047) === 0) yield }
    mesh.computeBoundingSphere(); mesh.computeBoundingBox?.()
    const lit = !String(b.mat).startsWith('glow') && b.prim !== 'disc' && b.mat !== 'path' && b.mat !== 'ground' && b.mat !== 'water' && b.mat !== 'mark'
    mesh.castShadow = shadows && lit && b.prim !== 'plane'; mesh.receiveShadow = lit
    mesh.userData = { key: b.prim + '|' + b.mat, count: b.items.length, sids: b.items.map((p) => p.sid), ...(b.items.some((p) => p.tag) ? { tags: b.items.map((p) => p.tag ?? null) } : {}) }
    if (b.moving) {
      mesh.frustumCulled = false   // its instances move: the static bounding sphere would be wrong
      mesh.userData.inst = b.items.map((p) => ({ local: p.m, move: parts.moves.get(p.move!)! }))
      movingMeshes.push(mesh)
    }
    batches.push(mesh); root.add(mesh)
  }
  const W = new THREE.Matrix4()
  function update(t: number): void {
    for (const mesh of movingMeshes) {
      (mesh.userData.inst as { local: THREE.Matrix4; move: MoveGroup }[]).forEach(({ local, move }, i) => mesh.setMatrixAt(i, poseMove(move, local, t, W)))
      mesh.instanceMatrix.needsUpdate = true
    }
  }
  return { group: root, moving: movingMeshes, batches, update }
}

/** A preview with no rebuild (the room's Orbit drag): every instance whose part's sid is a key of `by` is drawn with
 *  that world matrix applied before its own (a move, a turn or a resize about a point), or not at all (null). Each
 *  batch keeps the matrices it was built with the first time it is posed, and every call starts from them, so a pose
 *  never accumulates; poseBatches(batches, null) puts them back. A posed batch is not culled by its built bounds.
 *  Moving parts (a wheel's) are posed as built: update(t) poses them afresh. Returns how many instances it posed.
 *  A key `<sid>#<tag>` poses only that item's parts with that tag (a tent's roof is `<id>#roof`), and wins over the
 *  item's own key for them. */
export function poseBatches(batches: readonly THREE.InstancedMesh[], by: ReadonlyMap<string, THREE.Matrix4 | null> | null): number {
  const m = new THREE.Matrix4(), zero = new THREE.Matrix4().makeScale(0, 0, 0)
  let n = 0
  for (const mesh of batches) {
    const ud = mesh.userData as { sids?: (string | null)[]; tags?: (string | null)[]; base?: Float32Array; culled?: boolean }
    const sids = ud.sids; if (!sids) continue
    const tags = ud.tags
    // the key a part answers to: its own tagged key when the pose has one, else its item's
    const keyOf = (i: number): string | null => { const s = sids[i]; if (s == null) return null; const t = tags?.[i]; return t && by!.has(`${s}#${t}`) ? `${s}#${t}` : by!.has(s) ? s : null }
    const arr = mesh.instanceMatrix.array as Float32Array
    let hit = false
    if (by?.size) for (let i = 0; i < sids.length; i++) { if (keyOf(i) != null) { hit = true; break } }
    if (!hit) {
      if (ud.base) { arr.set(ud.base); mesh.instanceMatrix.needsUpdate = true; mesh.frustumCulled = ud.culled ?? true; ud.base = undefined }
      continue
    }
    if (!ud.base) { ud.base = arr.slice(); ud.culled = mesh.frustumCulled }
    else arr.set(ud.base)
    mesh.frustumCulled = false
    for (let i = 0; i < sids.length; i++) {
      const s = keyOf(i); if (s == null) continue
      const t = by!.get(s)
      if (t) m.fromArray(ud.base, i * 16).premultiply(t); else m.copy(zero)
      m.toArray(arr, i * 16); n++
    }
    mesh.instanceMatrix.needsUpdate = true
  }
  return n
}
