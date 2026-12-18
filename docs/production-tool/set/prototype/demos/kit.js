// The code-made kit: bricks, prefabs and people. Every piece is a function of its size, so there are
// no asset files. A prefab returns { group, surfaces, footprint } and is built only from bricks.
import * as THREE from 'three'

export function rng(seed) {
  return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

// ── materials: a small clay set ──
export const M = {
  clay: new THREE.MeshStandardMaterial({ color: 0xd9d4cb, roughness: 0.85 }),
  dark: new THREE.MeshStandardMaterial({ color: 0x22252b, roughness: 0.7 }),
  deck: new THREE.MeshStandardMaterial({ color: 0x2b2e35, roughness: 0.6 }),
  metal: new THREE.MeshStandardMaterial({ color: 0xb9bec7, roughness: 0.35, metalness: 0.7 }),
  speaker: new THREE.MeshStandardMaterial({ color: 0x15171b, roughness: 0.5 }),
  tent: new THREE.MeshStandardMaterial({ color: 0xf1eee8, roughness: 0.9, side: THREE.DoubleSide }),
  barrier: new THREE.MeshStandardMaterial({ color: 0x9aa0a8, roughness: 0.5, metalness: 0.4 }),
}

// ── bricks ──
const unitBox = new THREE.BoxGeometry(1, 1, 1)
export function box(w, h, d, mat = M.clay) {
  const m = new THREE.Mesh(unitBox, mat); m.scale.set(w, h, d); m.castShadow = true; m.receiveShadow = true; return m
}
// A truss: four chords and zig-zag lacing between two points, as one instanced mesh.
export function trussMembers(list, a, b, size = 0.45, r = 0.05) {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b)
  const dir = B.clone().sub(A), len = dir.length(); dir.normalize()
  const up = Math.abs(dir.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)
  const u = new THREE.Vector3().crossVectors(dir, up).normalize().multiplyScalar(size / 2)
  const v = new THREE.Vector3().crossVectors(dir, u).normalize().multiplyScalar(size / 2)
  const corners = [u.clone().add(v), u.clone().sub(v), u.clone().negate().sub(v), u.clone().negate().add(v)]
  for (const c of corners) list.push([A.clone().add(c), B.clone().add(c), r])
  const n = Math.max(1, Math.round(len / size))
  for (let i = 0; i < n; i++) {
    const p0 = A.clone().addScaledVector(dir, (i / n) * len), p1 = A.clone().addScaledVector(dir, ((i + 1) / n) * len)
    for (let k = 0; k < 4; k++) {
      const c0 = corners[k], c1 = corners[(k + 1) % 4]
      list.push(i % 2 ? [p0.clone().add(c0), p1.clone().add(c1), r * 0.6] : [p0.clone().add(c1), p1.clone().add(c0), r * 0.6])
    }
  }
}
export function membersMesh(list, mat = M.metal) {
  const geo = new THREE.CylinderGeometry(1, 1, 1, 5)
  const mesh = new THREE.InstancedMesh(geo, mat, list.length)
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0)
  list.forEach(([a, b, r], i) => {
    const d = b.clone().sub(a), len = d.length()
    q.setFromUnitVectors(Y, d.clone().normalize())
    m.compose(a.clone().add(b).multiplyScalar(0.5), q, new THREE.Vector3(r, len, r))
    mesh.setMatrixAt(i, m)
  })
  mesh.castShadow = true
  return mesh
}
// A picture panel: the brick every brand surface is made of. Two layers so artwork can cross-fade in.
export function panel(w, h, placeholderTex, glow = false) {
  const g = new THREE.Group()
  const geo = new THREE.PlaneGeometry(w, h)
  const mk = (tex, op) => glow
    ? new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: op, toneMapped: false })
    : new THREE.MeshStandardMaterial({ map: tex, transparent: true, opacity: op, roughness: 0.75, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.18 })
  const a = new THREE.Mesh(geo, mk(placeholderTex, 1)), b = new THREE.Mesh(geo, mk(placeholderTex, 0))
  b.position.z = 0.01
  g.add(a, b)
  g.userData = { base: a, top: b }
  return g
}

// ── prefabs ──
export function stageDeck() {
  const g = new THREE.Group()
  const d = box(26, 2, 15, M.deck); d.position.set(0, 1, 0); g.add(d)
  const top = new THREE.Mesh(new THREE.PlaneGeometry(26, 15), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7 }))
  top.rotation.x = -Math.PI / 2; top.position.y = 2.012; top.receiveShadow = true; g.add(top); g.userData.top = top
  const skirt = box(26.2, 1.6, 0.2, M.dark); skirt.position.set(0, 0.8, 7.55); g.add(skirt)
  const steps = box(3, 1, 2, M.dark); steps.position.set(11, 0.5, 8.3); g.add(steps)
  return { group: g, name: 'Stage deck', size: '26 × 15 m', footprint: [-13, -7.5, 13, 7.5], top }
}
export function roofSystem() {
  const list = []
  const H = 15, X = 13.5, Z0 = -7.5, Z1 = 7.5
  for (const x of [-X, X]) for (const z of [Z0, Z1]) trussMembers(list, [x, 0, z], [x, H, z], 0.6, 0.05)
  trussMembers(list, [-X, H, Z1], [X, H, Z1], 0.6, 0.05)
  trussMembers(list, [-X, H, Z0], [X, H, Z0], 0.6, 0.05)
  for (const x of [-X, 0, X]) trussMembers(list, [x, H, Z0], [x, H, Z1], 0.6, 0.05)
  trussMembers(list, [-X + 2, H - 2.2, Z1 - 1.2], [X - 2, H - 2.2, Z1 - 1.2], 0.45, 0.04) // lighting bar
  const g = new THREE.Group(); g.add(membersMesh(list))
  const roof = box(28.4, 0.3, 16.4, M.dark); roof.position.set(0, H + 0.6, 0); g.add(roof)
  return { group: g, name: 'Roof truss', size: '27 × 15 × 15 m', footprint: [-14, -8, 14, 8], beamBar: { y: H - 2.2, z: Z1 - 1.2 } }
}
export function ledWall(tex) {
  const g = new THREE.Group()
  const frame = box(16.6, 8.6, 0.5, M.dark); frame.position.set(0, 0, -0.3); g.add(frame)
  const p = panel(16, 8, tex, true); g.add(p)
  return { group: g, name: 'LED wall', size: '16 × 8 m', panel: p, aspect: 2 }
}
export function lineArray() {
  const g = new THREE.Group()
  for (let i = 0; i < 9; i++) { const b = box(1.3, 0.42, 1.0, M.speaker); b.position.set(0, -i * 0.44, 0); b.rotation.x = 0.04 * i; g.add(b) }
  const sub = box(1.6, 2.4, 1.4, M.speaker); sub.position.set(0, -11.2, 0); g.add(sub)
  return { group: g, name: 'Line array' }
}
export function bannerTower(tex) {
  const g = new THREE.Group(); const list = []
  trussMembers(list, [-3.4, 0, 0], [-3.4, 16, 0], 0.45, 0.04)
  trussMembers(list, [3.4, 0, 0], [3.4, 16, 0], 0.45, 0.04)
  trussMembers(list, [-3.4, 16, 0], [3.4, 16, 0], 0.45, 0.04)
  g.add(membersMesh(list))
  const ballast = box(8, 0.5, 2, M.dark); ballast.position.y = 0.25; g.add(ballast)
  const p = panel(6, 14, tex); p.position.set(0, 8.4, 0.3); g.add(p)
  return { group: g, name: 'Banner tower', size: '6 × 14 m', panel: p, aspect: 6 / 14, footprint: [-4, -1, 4, 1] }
}
export function barrier(len, tex) {
  const g = new THREE.Group(); const list = []
  const n = Math.round(len / 2)
  for (let i = 0; i <= n; i++) { const x = -len / 2 + (i * len) / n; list.push([new THREE.Vector3(x, 0, 0), new THREE.Vector3(x, 1.2, 0), 0.05]) }
  list.push([new THREE.Vector3(-len / 2, 1.2, 0), new THREE.Vector3(len / 2, 1.2, 0), 0.05])
  g.add(membersMesh(list, M.barrier))
  const p = panel(len, 1.0, tex); p.position.set(0, 0.62, 0.08); g.add(p)
  return { group: g, name: 'Barrier', size: `${len} m`, panel: p, aspect: len }
}
export function fohTower() {
  const g = new THREE.Group(); const list = []
  for (const x of [-2.5, 2.5]) for (const z of [-2.5, 2.5]) trussMembers(list, [x, 0, z], [x, 5.5, z], 0.35, 0.035)
  g.add(membersMesh(list))
  const floor = box(5.6, 0.3, 5.6, M.deck); floor.position.y = 2.2; g.add(floor)
  const desk = box(4, 1, 1.2, M.speaker); desk.position.set(0, 2.85, -1); g.add(desk)
  const roof = box(6, 0.25, 6, M.tent); roof.position.y = 5.6; g.add(roof)
  return { group: g, name: 'FOH tower', size: '5 × 5 m', footprint: [-3, -3, 3, 3] }
}
export function barTent(tex) {
  const g = new THREE.Group()
  const body = box(10, 3, 5, M.tent); body.position.set(0, 1.5, 0); g.add(body)
  const roofGeo = new THREE.ConeGeometry(7.3, 3, 4, 1, true); const roof = new THREE.Mesh(roofGeo, M.tent)
  roof.rotation.y = Math.PI / 4; roof.scale.set(1, 1, 0.52); roof.position.y = 4.5; roof.castShadow = true; g.add(roof)
  const counter = box(9, 1.1, 0.8, M.dark); counter.position.set(0, 0.55, 2.9); g.add(counter)
  const p = panel(9, 1.6, tex); p.position.set(0, 2.25, 2.52); g.add(p)
  return { group: g, name: 'Bar tent', size: '10 × 5 m', panel: p, aspect: 9 / 1.6, footprint: [-5, -2.5, 5, 3.3] }
}

// ── people: a capsule mannequin, instanced for a crowd ──
export function crowd(spots, seed = 7) {
  const r = rng(seed)
  const n = spots.length
  const body = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.21, 0.72, 3, 8), new THREE.MeshStandardMaterial({ roughness: 0.8 }), n)
  const head = new THREE.InstancedMesh(new THREE.SphereGeometry(0.13, 10, 8), new THREE.MeshStandardMaterial({ color: 0xe9e4dc, roughness: 0.7 }), n)
  const arms = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.055, 0.5, 2, 6), new THREE.MeshStandardMaterial({ roughness: 0.8 }), n * 2)
  const palette = [0xc8392f, 0xf1eee8, 0x2c3e66, 0x1d1f24, 0x5d6a74, 0xe0b04a, 0x3f7a5c, 0xd77a4a, 0x8b5aa6, 0xffffff, 0x2a2a2a]
  const people = spots.map(([x, z, appear]) => ({
    x, z, appear, s: 0.92 + r() * 0.16, yaw: (r() - 0.5) * 0.5, phase: r() * 6.28, fan: r(),
    col: new THREE.Color(palette[Math.floor(r() * palette.length)]),
  }))
  people.forEach((p, i) => { body.setColorAt(i, p.col); arms.setColorAt(i * 2, p.col); arms.setColorAt(i * 2 + 1, p.col) })
  body.castShadow = true
  const g = new THREE.Group(); g.add(body, head, arms)
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), sc = new THREE.Vector3()
  function update(t, hype) {
    people.forEach((p, i) => {
      const k = Math.min(1, Math.max(0, (t - p.appear) / 0.35)), s = p.s * (k < 1 ? k * k * (3 - 2 * k) : 1)
      const bounce = hype > 0 ? Math.max(0, Math.sin(t * 7.5 + p.phase)) * 0.12 * hype * (p.fan > 0.35 ? 1 : 0) : 0
      const y0 = bounce
      q.setFromEuler(e.set(0, p.yaw, 0))
      m.compose(v.set(p.x, y0 + 0.21 + 0.36 + 0.21 - 0.02, p.z).multiplyScalar(1).setY((0.78) * s + y0), q, sc.set(s, s, s)); body.setMatrixAt(i, m)
      m.compose(v.set(p.x, 1.62 * s + y0, p.z), q, sc.set(s, s, s)); head.setMatrixAt(i, m)
      const up = hype > 0 ? (p.fan > 1 - 0.75 * hype ? 1 : 0) : (p.fan > 0.93 ? 1 : 0)
      for (const side of [-1, 1]) {
        const wave = up ? Math.sin(t * 5 + p.phase + side) * 0.25 : 0
        const ang = up ? side * (2.7 + wave) : side * 0.12
        q.setFromEuler(e.set(0, p.yaw, ang))
        const off = new THREE.Vector3(side * 0.27, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), p.yaw)
        const sh = 1.36 * s + y0
        const dir = new THREE.Vector3(0, -1, 0).applyEuler(e).multiplyScalar(0.3 * s)
        m.compose(v.set(p.x + off.x * s + dir.x, sh + dir.y, p.z + off.z * s + dir.z), q, sc.set(s, s, s)); arms.setMatrixAt(i * 2 + (side > 0 ? 1 : 0), m)
      }
    })
    body.instanceMatrix.needsUpdate = head.instanceMatrix.needsUpdate = arms.instanceMatrix.needsUpdate = true
  }
  return { group: g, update, count: n }
}
