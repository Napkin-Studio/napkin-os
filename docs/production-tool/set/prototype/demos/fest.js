// Stress test: a whole festival site built with the prototype kit, the way the engine would today.
// Everything is written as a small layout spec (what a plan would say), then built with kit.js.
// window.stats() reports what it cost; window.view(name) frames a camera.
import * as THREE from 'three'
import * as K from './kit.js'

await document.fonts.load('700 40px Geist'); await document.fonts.load('600 20px "Geist Mono"')
const Q = new URLSearchParams(location.search); const MODE = Q.get('mode') || 'full', DRESS = Q.get('dress') || 'red'
const W0 = +(Q.get('w') || 1600), H0 = +(Q.get('h') || 900)
const T0 = performance.now()
let SID = 'site'
const gaps = [] // things the kit or approach could not do, noted as we go
const gap = (g) => { if (!gaps.includes(g)) gaps.push(g) }

const W = W0, H = H0
const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById('gl'), antialias: true, preserveDrawingBuffer: true })
renderer.setSize(W, H, false); renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.outputColorSpace = THREE.SRGBColorSpace
const scene = new THREE.Scene(); scene.background = new THREE.Color(0xe9b88a); scene.fog = new THREE.Fog(0xe9b88a, 180, 520)
const camera = new THREE.PerspectiveCamera(40, W / H, 0.5, 2000)
scene.add(new THREE.HemisphereLight(0xffe3c4, 0x3a4a2a, 0.9))
const sun = new THREE.DirectionalLight(0xffc48a, 2.6); sun.position.set(-120, 140, 90); sun.castShadow = true
sun.shadow.mapSize.set(4096, 4096); Object.assign(sun.shadow.camera, { left: -170, right: 170, top: 130, bottom: -130, far: 500 }); scene.add(sun)
gap('One sun shadow over a 300 m site: a 4096 map still gives ~8 cm texels, so shadows of people and truss go soft or vanish. Needs cascaded or near-camera shadows')

// ── helpers ──
const textures = []
function tex(w, h, draw) { const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; textures.push(t); return t }
function sign(text, sub, w = 512, h = 128, bg = DRESS === 'zero' ? '#111111' : '#E41E2B') {
  return tex(w, h, (c) => { c.fillStyle = bg; c.fillRect(0, 0, w, h); c.fillStyle = '#fff'; c.textAlign = 'center'; c.textBaseline = 'middle'
    c.font = `700 ${h * 0.42}px Geist`; c.fillText(text, w / 2, h * (sub ? 0.4 : 0.52)); if (sub) { c.font = `600 ${h * 0.16}px "Geist Mono"`; c.fillText(sub, w / 2, h * 0.78) } })
}
const R = K.rng(2027)
const at = (o, x, y, z) => { o.position.set(x, y, z); return o }
const put = (o) => { o.userData.sid = SID; scene.add(o); return o }
const add = (o, x, y, z, ry = 0) => { o.position.set(x, y, z); o.rotation.y = ry; return put(o) }
const counts = {}
const count = (k, n = 1) => { counts[k] = (counts[k] || 0) + n }

// ── the layout spec: the plan as data ──
const SITE = { w: 300, d: 220 }
const SPEC = {
  main: { x: 0, z: -80 },
  second: { x: -105, z: 10, rot: Math.PI / 2, scale: 0.6 },
  gate: { x: 0, z: 108, span: 18, height: 9 },
  wheel: { x: 110, z: 70, r: 14 },
  food: { x: 85, z: -5, cols: 6, rows: 4, pitch: [9, 11] },
  street: { x: -10, z: 62, n: 20, pitch: 8.5 },
  toilets: { x: -128, z: 88, n: 10 },
  tables: 80, trees: 200, poles: 60,
  crowd: { main: 7000, second: 2000, food: 1500, street: 1500 },
}

// ground, paths, fence
{
  const g = new THREE.Mesh(new THREE.PlaneGeometry(1400, 1400), new THREE.MeshStandardMaterial({ color: 0x5f7f45, roughness: 1 })); g.rotation.x = -Math.PI / 2; g.receiveShadow = true; scene.add(g)
  SID = 'paths'
  const pathM = new THREE.MeshStandardMaterial({ color: 0xb8a88a, roughness: 1 })
  const path = (x, z, w, d) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), pathM); m.rotation.x = -Math.PI / 2; m.position.set(x, 0.02, z); m.receiveShadow = true; scene.add(m); count('paths') }
  path(0, 60, 12, 100); path(-10, 62, 190, 10); path(85, -5, 70, 8); path(40, 20, 110, 8)
  gap('Paths: only axis-aligned rectangles; no curved path with width, no junctions, no edges/kerbs')
  // fence: one barrier panel per 4 m, each a separate prefab with its own textured panel
  SID = 'fence'
  const per = 4; let n = 0
  const edges = [[[-150, -110], [150, -110]], [[150, -110], [150, 110]], [[150, 110], [12, 110]], [[-12, 110], [-150, 110]], [[-150, 110], [-150, -110]]]
  const wrap = sign('SUMMER SOUND', null, 256, 32)
  for (const [[ax, az], [bx, bz]] of edges) {
    const L = Math.hypot(bx - ax, bz - az), k = Math.floor(L / per), ang = Math.atan2(bz - az, bx - ax)
    for (let i = 0; i < k; i++) { const t = (i + 0.5) / k; const b = K.barrier(per, wrap); add(b.group, ax + (bx - ax) * t, 0, az + (bz - az) * t, -ang); n++ }
  }
  count('fence panels', n)
  gap(`Fence: ${n} separate barrier prefabs (meshes each). Repeated prefabs must instance automatically, not one object each`)
}

SID = 'main'
// main stage, as in the demo
{
  const { x, z } = SPEC.main
  const d = K.stageDeck(); add(d.group, x, 0, z); const r = K.roofSystem(); add(r.group, x, 0, z)
  const led = K.ledWall(sign('Coca-Cola', 'SUMMER SOUND · MAIN STAGE', 1024, 512)); add(led.group, x, 7.2, z - 6.4)
  for (const s of [-1, 1]) { const a = K.lineArray(); add(a.group, x + s * 11.6, 13.6, z + 7.2); const tw = K.bannerTower(sign('SUMMER', 'SOUND', 384, 896)); add(tw.group, x + s * 19, 0, z + 4, -s * 0.12) }
  count('stages')
}
SID = 'second'
// second stage: the kit's stage is a fixed 26×15, so it is scaled as a group
{
  const { x, z, rot, scale } = SPEC.second
  const g = new THREE.Group(); const d = K.stageDeck(); const r = K.roofSystem(); const led = K.ledWall(sign('ZERO', 'SECOND STAGE', 1024, 512))
  led.group.position.set(0, 7.2, -6.4); g.add(d.group, r.group, led.group); g.scale.setScalar(scale); add(g, x, 0, z, rot); count('stages')
  gap('Prefabs have fixed sizes (stage 26×15). Scaling a group also thins the truss and shrinks the deck height: prefabs need parameters (width, depth, height), not scale')
}
SID = 'gate'
// entrance arch: the kit only has straight truss, so the arch is a polygon of straight pieces
{
  const { x, z, span, height } = SPEC.gate; const list = []
  const seg = 10, rad = span / 2
  for (let i = 0; i < seg; i++) {
    const a0 = Math.PI * i / seg, a1 = Math.PI * (i + 1) / seg
    K.trussMembers(list, [x + Math.cos(a0) * rad, 2 + Math.sin(a0) * (height - 2), z], [x + Math.cos(a1) * rad, 2 + Math.sin(a1) * (height - 2), z], 0.5)
  }
  for (const s of [-1, 1]) K.trussMembers(list, [x + s * rad, 0, z], [x + s * rad, 2, z], 0.5)
  put(K.membersMesh(list)); count('truss members', list.length)
  const p = K.panel(12, 1.6, sign('WELCOME TO SUMMER SOUND', null, 1024, 128)); add(p, x, height - 1.2, z + 0.4)
  gap('Curves: no arc/ring brick; arches and wheels are polygons of straight truss (works, but Claude must write the maths, and joints overlap)')
}
SID = 'wheel'
// Ferris wheel: ring of truss + spokes + gondolas
{
  const { x, z, r } = SPEC.wheel; const list = []; const n = 24, cy = r + 2
  for (let i = 0; i < n; i++) {
    const a0 = 2 * Math.PI * i / n, a1 = 2 * Math.PI * (i + 1) / n
    K.trussMembers(list, [x, cy + Math.sin(a0) * r, z + Math.cos(a0) * r], [x, cy + Math.sin(a1) * r, z + Math.cos(a1) * r], 0.4)
    list.push([new THREE.Vector3(x, cy, z), new THREE.Vector3(x, cy + Math.sin(a0) * r, z + Math.cos(a0) * r), 0.06])
  }
  for (const s of [-1, 1]) { K.trussMembers(list, [x - 3, 0, z + s * 6], [x, cy, z], 0.5) }
  put(K.membersMesh(list)); count('truss members', list.length)
  for (let i = 0; i < n; i += 2) { const a = 2 * Math.PI * i / n; const gnd = K.box(1.6, 1.4, 1.6, new THREE.MeshStandardMaterial({ color: i % 4 ? (DRESS === 'zero' ? 0x161616 : 0xE41E2B) : 0xffffff })); add(gnd, x, cy + Math.sin(a) * r - 1, z + Math.cos(a) * r); count('gondolas') }
  gap('Moving rides: no animation of parts (a wheel that turns, flags that wave); the plan language has no motion')
}
SID = 'food'
// food court: a grid of stalls. There is no stall in the kit, so each is built here from boxes and a sign panel
const STALLS = ['Tacos', 'Burgers', 'Noodles', 'Pizza', 'Falafel', 'Bao', 'Fries', 'Curry', 'Waffles', 'Ice cream', 'Gyros', 'Sushi', 'Hot dogs', 'Dumplings', 'Arepas', 'Ramen', 'BBQ', 'Crêpes', 'Poke', 'Churros', 'Kebab', 'Donuts', 'Salads', 'Coffee']
const stallFronts = []
{
  const { x, z, cols, rows, pitch } = SPEC.food; let i = 0
  const roofM = new THREE.MeshStandardMaterial({ color: 0xf1eee8, roughness: 0.9 })
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++, i++) {
    const g = new THREE.Group()
    g.add(at(K.box(4, 2.6, 3), 0, 1.3, 0))
    const roof = K.box(4.6, 0.25, 3.8, roofM); roof.position.set(0, 2.9, 0.3); roof.rotation.x = -0.12; g.add(roof)
    const counter = K.box(4, 1.05, 0.5, K.M.dark); counter.position.set(0, 0.52, 1.75); g.add(counter)
    const p = K.panel(3.6, 0.7, sign(STALLS[i % STALLS.length], 'with Coca-Cola', 512, 100)); p.position.set(0, 2.35, 1.52); g.add(p)
    const face = r % 2 ? Math.PI : 0
    add(g, x + (c - (cols - 1) / 2) * pitch[0], 0, z + (r - (rows - 1) / 2) * pitch[1] + (r % 2 ? -1.2 : 1.2), face)
    stallFronts.push({ x: g.position.x, z: g.position.z + (face ? -3.2 : 3.2), face })
    count('stalls')
  }
  gap('No stall, shop, kiosk or toilet prefab: every one was assembled by hand from boxes (the generators in the plan are essential)')
  gap(`Signage: ${i} unique sign textures for ${i} stalls. Needs a sign template (text + brand strip) drawn into one atlas, not a texture each`)
}
SID = 'street'
// shop street: two storeys, fascia sign, awning, balcony rail, along both sides of the street
{
  const { x, z, n, pitch } = SPEC.street
  const cols = [0xd9d4cb, 0xc9c2b6, 0xe4ddd0, 0xbfc5cc]
  for (let i = 0; i < n; i++) {
    const side = i % 2 ? 1 : -1, k = Math.floor(i / 2)
    const g = new THREE.Group(), m = new THREE.MeshStandardMaterial({ color: cols[i % cols.length], roughness: 0.85 })
    g.add(at(K.box(7, 3.2, 6, m), 0, 1.6, 0))
    const up = K.box(7, 3, 4, m); up.position.set(0, 4.7, -1); g.add(up)
    const rail = K.box(7, 1, 0.08, K.M.metal); rail.position.set(0, 3.7, 1.9); g.add(rail)
    const aw = K.box(7.2, 0.15, 1.6, new THREE.MeshStandardMaterial({ color: i % 3 ? (DRESS === 'zero' ? 0x161616 : 0xE41E2B) : 0xffffff })); aw.position.set(0, 2.9, 3.6); aw.rotation.x = 0.25; g.add(aw)
    const p = K.panel(6.4, 0.9, sign(`POP-UP ${String(i + 1).padStart(2, '0')}`, 'SUMMER SOUND', 512, 72)); p.position.set(0, 2.55, 3.02); g.add(p)
    add(g, x + (k - (n / 2 - 1) / 2) * pitch, 0, z + side * 10, side > 0 ? Math.PI : 0); count('shops')
  }
  gap('Shops all face the street by hand-set rotation: the layout needs "face the path" and "align along a path" relations')
}
SID = 'toilets'
// toilets, tables, trees, light poles
{
  const { x, z, n } = SPEC.toilets
  for (let i = 0; i < n; i++) { const b = K.box(1.3, 2.3, 1.3, new THREE.MeshStandardMaterial({ color: 0x2f6fb3 })); add(b, x + i * 1.5, 1.15, z); count('toilets') }
  SID = 'tables'
  for (let i = 0; i < SPEC.tables; i++) {
    const g = new THREE.Group(); const top = K.box(2, 0.08, 0.8, K.M.deck); top.position.y = 0.75; g.add(top)
    for (const s of [-1, 1]) { const b = K.box(2, 0.06, 0.3, K.M.deck); b.position.set(0, 0.45, s * 0.6); g.add(b) }
    add(g, 85 + (R() - 0.5) * 60, 0, 32 + (R() - 0.5) * 18, R() * 0.4); count('tables')
  }
  SID = 'trees'
  const trunk = new THREE.CylinderGeometry(0.25, 0.35, 3, 6), crown = new THREE.IcosahedronGeometry(2.4, 0)
  const tM = new THREE.MeshStandardMaterial({ color: 0x5b4632 }), cM = new THREE.MeshStandardMaterial({ color: 0x46612f, flatShading: true })
  for (let i = 0; i < SPEC.trees; i++) {
    const a = R() * Math.PI * 2, rr = 170 + R() * 90
    const g = new THREE.Group(); g.add(at(new THREE.Mesh(trunk, tM), 0, 1.5, 0)); g.add(at(new THREE.Mesh(crown, cM), 0, 4.2, 0))
    add(g, Math.cos(a) * rr * 1.1, 0, Math.sin(a) * rr * 0.8); count('trees')
  }
  SID = 'poles'
  for (let i = 0; i < SPEC.poles; i++) {
    const g = new THREE.Group(); g.add(at(K.box(0.15, 6, 0.15, K.M.metal), 0, 3, 0)); g.add(at(K.box(0.6, 0.25, 0.3, K.M.dark), 0, 6, 0))
    add(g, -100 + (i % 20) * 10.5, 0, i < 20 ? 52 : i < 40 ? 72 : 30); count('poles')
  }
  gap('Props by hand: tables scattered with random numbers; the plan needs prop rules ("tables near food, 1 per 15 m², keep paths clear")')
}

// crowd: zones and queues
const spots = [], ZONES = []
{
  const zone = (cx, cz, w, d, n, rot = 0) => { ZONES.push([cx, cz, w, d, rot]); for (let i = 0; i < n; i++) { const u = (R() - 0.5) * w, v = (R() - 0.5) * d * Math.pow(R(), 0.6); spots.push([cx + u * Math.cos(rot) - v * Math.sin(rot), cz + u * Math.sin(rot) + v * Math.cos(rot), 0]) } }
  zone(0, -46, 70, 50, SPEC.crowd.main)
  zone(-80, 10, 40, 30, SPEC.crowd.second, Math.PI / 2)
  // queues: a short line in front of each stall
  let q = 0
  for (const s of stallFronts) { const L = 3 + Math.floor(R() * 8); for (let i = 0; i < L && q < SPEC.crowd.food; i++, q++) spots.push([s.x + (R() - 0.5) * 0.4, s.z + (s.face ? -1 : 1) * i * 0.75, 0]) }
  zone(85, 30, 60, 20, SPEC.crowd.food - q)
  zone(-10, 62, 170, 8, SPEC.crowd.street)
  gap('Crowd rules: zones are rectangles; queues had to be written by hand per stall. Needs crowd rules: queue at counters, face the stage, walk along paths, avoid structures')
  gap('People stand inside structures: no collision between crowd spots and structures/keep-outs')
}
const people = K.crowd(spots); scene.add(people.group)
// ── phase-1 views: boxes for structures, flat zones for crowds; 'ghost' shows one structure's phase-2 proposal ──
const ACC = new THREE.Color(Q.get('acc') || '#C61566')
const BOXED = { main: 'union', second: 'union', gate: 'union', wheel: 'union', toilets: 'union', food: 'each', street: 'each', tables: 'hide' }
const LABEL = {}
if (MODE !== 'full') {
  scene.fog = null; scene.background = new THREE.Color(0xd9d6cf)
  people.group.visible = false
  const clay = (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.95, transparent: true, opacity: 0.92 })
  const tint = { main: 0xcfc7bb, second: 0xcfc7bb, gate: 0xbfb7aa, wheel: 0xbfb7aa, toilets: 0x9db4cc, food: 0xe3d9c8, street: 0xd8d0c2 }
  const ghostM = new THREE.MeshStandardMaterial({ color: ACC, transparent: true, opacity: 0.55, roughness: 0.8, depthWrite: false })
  const by = {}; scene.children.forEach((o) => { const k = o.userData.sid; if (k && BOXED[k]) (by[k] ||= []).push(o) })
  const boxOf = (objs, k, mat) => { const b = new THREE.Box3(); objs.forEach((o) => b.expandByObject(o)); const sz = b.getSize(new THREE.Vector3()), c = b.getCenter(new THREE.Vector3())
    const m = new THREE.Mesh(new THREE.BoxGeometry(sz.x, sz.y, sz.z), mat); m.position.copy(c); m.castShadow = m.receiveShadow = true; scene.add(m)
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry), new THREE.LineBasicMaterial({ color: k === Q.get('sel') ? ACC : 0x5a564f })); e.position.copy(c); scene.add(e); return b }
  for (const [k, objs] of Object.entries(by)) {
    const how = BOXED[k]; const ghost = MODE === 'ghost' && k === Q.get('ghost')
    if (ghost) { objs.forEach((o) => o.traverse((m) => { if (m.isMesh) { m.material = ghostM; m.castShadow = false } })); const b = new THREE.Box3(); objs.forEach((o) => b.expandByObject(o)); LABEL[k] = b; continue }
    objs.forEach((o) => { o.visible = false })
    if (how === 'hide') continue
    if (how === 'union') LABEL[k] = boxOf(objs, k, clay(tint[k]))
    else { const u = new THREE.Box3(); objs.forEach((o) => u.union(boxOf([o], k, clay(tint[k])))); LABEL[k] = u }
  }
  // crowd zones: flat, hatched by colour
  const zM = new THREE.MeshBasicMaterial({ color: 0x7f9bd1, transparent: true, opacity: 0.35, depthWrite: false })
  ZONES.forEach(([x, z, w, d, rot], i) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), zM); m.rotation.set(-Math.PI / 2, 0, -rot); m.position.set(x, 0.06, z); scene.add(m)
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry), new THREE.LineBasicMaterial({ color: 0x4f6fae })); e.rotation.copy(m.rotation); e.position.copy(m.position); scene.add(e) })
  scene.children.forEach((o) => { if (o.userData.sid === 'trees') o.traverse((m) => { if (m.isMesh) m.material = clay(0x9fb08a) }) })
  scene.children.forEach((o) => { if (o.isMesh && o.geometry.type === 'PlaneGeometry' && o.geometry.parameters.width === 1400) o.material = new THREE.MeshStandardMaterial({ color: 0xc9cdb8, roughness: 1 }) })
  // a 10 m grid
  const grid = new THREE.GridHelper(400, 40, 0x8d8a80, 0xa9a69c); grid.position.y = 0.03; grid.material.transparent = true; grid.material.opacity = 0.45; scene.add(grid)
}
window.labels = () => { const out = {}; const v = new THREE.Vector3()
  for (const [k, b] of Object.entries(LABEL)) { const c = b.getCenter(new THREE.Vector3()); v.set(c.x, b.max.y, c.z).project(camera); out[k] = [Math.round((v.x + 1) / 2 * W), Math.round((1 - v.y) / 2 * H)] }
  return out }
window.cam = (p, g, f) => { camera.position.set(...p); camera.fov = f; camera.updateProjectionMatrix(); camera.lookAt(new THREE.Vector3(...g)); renderer.render(scene, camera) }

const tc0 = performance.now(); people.update(10, 0); const crowdUpdateMs = performance.now() - tc0
count('people', people.count)
const buildMs = performance.now() - T0

// ── cameras ──
const V = (x, y, z) => new THREE.Vector3(x, y, z)
const VIEWS = {
  aerial: [V(-210, 150, 230), V(0, 0, -5), 34],
  top: [V(0, 420, 1), V(0, 0, 0), 40],
  food: [V(62, 2.2, 30), V(95, 2, -10), 55],
  street: [V(-70, 1.7, 62), V(40, 3, 62), 50],
  gate: [V(0, 1.7, 140), V(0, 6, 60), 48],
  main: [V(-20, 6, 10), V(0, 8, -80), 42],
}
let current = 'aerial'
function frameView(name) { const [p, g, f] = VIEWS[name]; camera.position.copy(p); camera.fov = f; camera.updateProjectionMatrix(); camera.lookAt(g); current = name }
window.view = (name) => { frameView(name); const t0 = performance.now(); renderer.render(scene, camera); const ms = performance.now() - t0; return { name, calls: renderer.info.render.calls, tris: renderer.info.render.triangles, ms: Math.round(ms) } }
window.stats = () => {
  let meshes = 0, instanced = 0, instances = 0, objects = 0, mats = new Set(), texMB = 0
  scene.traverse((o) => { objects++; if (!o.isMesh) return; meshes++; if (o.isInstancedMesh) { instanced++; instances += o.count }; (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => mats.add(m.uuid)) })
  for (const t of textures) { const c = t.image; texMB += c.width * c.height * 4 * 1.33 / 1048576 }
  return { buildMs: Math.round(buildMs), crowdUpdateMs: Math.round(crowdUpdateMs), objects, meshes, instancedMeshes: instanced, instances, materials: mats.size, textures: textures.length, texMB: +texMB.toFixed(1), counts, heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null, gaps }
}
frameView('aerial'); renderer.render(scene, camera)
window.ready = true
