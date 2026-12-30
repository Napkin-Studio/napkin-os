// A fast crowd for the event-site builder. Ported from the prototype's crowd.js.
//
// What makes it fast:
//   1. Animation runs on the GPU. Every person's data (place, facing, size, colour, phase, kind,
//      walk path, appear time) is written once into an instance buffer. The vertex shader poses the
//      body, head and arms each frame from two uniforms, time and hype. The CPU never builds a
//      matrix per person.
//   2. Three levels of detail (near, mid, far). Each level is ONE merged geometry (body, head and
//      arms in one vertex buffer, with an `aPart` attribute naming the part), so a level is one
//      draw call.
//   3. Chunks. People are bucketed into square chunks. Each update we cull chunks against the view
//      and give each one a level from its distance. Chunks of the same level are packed into that
//      level's instance buffer, so the whole crowd is at most 3 draw calls plus 1 shadow pass.
//      In chunks close to the camera the near level is picked per person, inside a radius that
//      fits the triangle budget, so a dense crowd stays detailed right around the viewer.
//      Packing only happens when a chunk changes level or visibility, or the camera moves 1 m or
//      turns 10 degrees, not every frame.
//
// On a frame where nothing changed, the CPU work is ~200 box tests and setting two uniforms.

import * as THREE from 'three'
import type { Json } from '../types'

// ── constants ───────────────────────────────────────────────────────────────

const KINDS: Record<string, number> = { stand: 0, fan: 1, queue: 2, seated: 3, walk: 4 }
const LEVELS = ['near', 'mid', 'far']
const STRIDE = 16 // floats per person in the instance buffers (layout below, above POSE_GLSL)
const SKIN = 0xe9e4dc
const DEFAULT_PALETTE = [0xc8392f, 0xf1eee8, 0x2c3e66, 0x1d1f24, 0x5d6a74, 0xe0b04a, 0x3f7a5c, 0xd77a4a, 0x8b5aa6, 0xffffff, 0x2a2a2a]
const PERSON_TOP = 2.5 // metres: the highest point of a person with arms raised and bouncing

// Part ids written into the `aPart` vertex attribute.
const BODY = 0, HEAD = 1, ARM_L = 2, ARM_R = 3

// Small seeded random generator (same as kit.js), so a crowd looks the same every load.
function rng(seed: Json) {
  return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

// ── geometry: one merged mesh per level ─────────────────────────────────────
//
// Person-local space: feet at y = 0, facing +z, left/right along x. Body and head are placed in
// their final spot. Arms are stored relative to the shoulder pivot (hanging down from y = 0); the
// shader rotates them and then moves them to the shoulder.

// Tag a primitive with a part id and move it into place. Returns plain arrays.
function piece(geo: Json, partId: Json, dy = 0) {
  const g = geo.index ? geo.toNonIndexed() : geo
  g.translate(0, dy, 0)
  const n = g.attributes.position.count
  return { position: Array.from(g.attributes.position.array), normal: Array.from(g.attributes.normal.array), part: new Array(n).fill(partId) }
}

// Concatenate pieces into one non-indexed geometry with position, normal and aPart.
function merge(pieces: Json) {
  const pos = [], nor = [], part = []
  for (const p of pieces) { pos.push(...p.position); nor.push(...p.normal); part.push(...p.part) }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
  g.setAttribute('aPart', new THREE.Float32BufferAttribute(part, 1))
  return g
}

// A prism along y, `sides` sided, radius r0 at y0 and r1 at y1, with optional flat caps.
// Sides get smooth radial normals so a 6-sided body still shades round. Winding is fixed by
// checking each triangle against the prism's centre, so the caller needn't think about it.
function prism(partId: Json, sides: Json, r0: Json, y0: Json, r1: Json, y1: Json, { capTop = false, capBottom = false, turn = 0 } = {}) {
  const position = [], normal = [], part = []
  const ring = (r: Json, y: Json) => Array.from({ length: sides }, (_, i) => { const a = turn + i * Math.PI * 2 / sides; return [Math.sin(a) * r, y, Math.cos(a) * r] })
  const lo = ring(r0, y0), hi = ring(r1, y1), cy = (y0 + y1) / 2
  const tris = [] // [vertices, normals]
  const radial = (v: Json) => { const l = Math.hypot(v[0], v[2]) || 1; return [v[0] / l, 0, v[2] / l] }
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides
    if (r1 === 0) { // a pyramid: one triangle a side, the apex normal halfway between its corners
      const ni = radial(lo[i]), nj = radial(lo[j])
      tris.push([[lo[i], lo[j], hi[i]], [ni, nj, radial([ni[0] + nj[0], 0, ni[2] + nj[2]])]])
      continue
    }
    tris.push([[lo[i], lo[j], hi[j]], [lo[i], lo[j], hi[j]].map(radial)], [[lo[i], hi[j], hi[i]], [lo[i], hi[j], hi[i]].map(radial)])
  }
  const cap = (pts: Json, _y: Json, ny: Json) => { for (let i = 1; i < sides - 1; i++) tris.push([[pts[0], pts[i], pts[i + 1]], [[0, ny, 0], [0, ny, 0], [0, ny, 0]]]) }
  if (capTop) cap(hi, y1, Math.sign(y1 - y0))
  if (capBottom) cap(lo, y0, Math.sign(y0 - y1))
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), e = new THREE.Vector3()
  for (const [vs, ns] of tris) {
    a.fromArray(vs[0]); b.fromArray(vs[1]); c.fromArray(vs[2])
    n.subVectors(c, b).cross(e.subVectors(a, b))
    const out = a.clone().add(b).add(c).divideScalar(3).sub(new THREE.Vector3(0, cy, 0))
    const order = n.dot(out) < 0 ? [0, 2, 1] : [0, 1, 2]
    for (const k of order) { position.push(...vs[k]); normal.push(...ns[k]); part.push(partId) }
  }
  return { position, normal, part }
}

// Count triangles in a list of pieces.
const triCount = (pieces: Json) => pieces.reduce((n: Json, p: Json) => n + p.part.length / 3, 0)

// Near (332 triangles): close to the old look. Capsule body, sphere head, two capsule arms.
function nearPieces() {
  return [
    piece(new THREE.CapsuleGeometry(0.21, 0.94, 3, 8), BODY, 0.68), // spans y 0 .. 1.36
    piece(new THREE.SphereGeometry(0.13, 10, 7), HEAD, 1.62),
    piece(new THREE.CapsuleGeometry(0.055, 0.5, 2, 5), ARM_L, -0.3), // centre 0.3 below the pivot
    piece(new THREE.CapsuleGeometry(0.055, 0.5, 2, 5), ARM_R, -0.3),
  ]
}

// Mid (58 triangles): the same silhouette from low-sided solids. Arms are kept, so raised hands
// still read across the field.
function midPieces() {
  return [
    prism(BODY, 6, 0.17, 0, 0.2, 1.36, { capTop: true }),
    piece(new THREE.IcosahedronGeometry(0.135, 0), HEAD, 1.62),
    prism(ARM_L, 4, 0.058, 0, 0.05, -0.6, { capTop: true }), // the "top" here is the hand
    prism(ARM_R, 4, 0.058, 0, 0.05, -0.6, { capTop: true }),
  ]
}

// Shadow stand-in for the near level (32 triangles): only the outline matters in a shadow map.
// The shadow pass draws back faces, so open prisms are fine.
function shadowPieces() {
  return [
    prism(BODY, 6, 0.17, 0, 0.2, 1.36),
    piece(new THREE.OctahedronGeometry(0.135, 0), HEAD, 1.62),
    prism(ARM_L, 3, 0.058, 0, 0.05, -0.6),
    prism(ARM_R, 3, 0.058, 0, 0.05, -0.6),
  ]
}

// Far (10 triangles): a three-sided body with a top cap and a three-sided pyramid for the head.
// The cap and the pyramid keep people visible from straight above.
function farPieces() {
  return [
    prism(BODY, 3, 0.23, 0, 0.2, 1.4, { capTop: true }),
    prism(HEAD, 3, 0.15, 1.43, 0, 1.8, { turn: Math.PI / 3 }),
  ]
}

// ── shader: pose each person on the GPU ─────────────────────────────────────
//
// Instance attributes (16 floats a person, packed in createCrowd step 1):
//   aI0 = (x, z, face, scale)       aI1 = (phase, kind, fanRand, appear)
//   aI2 = (dx, dz, len, walkSpeed)  aCol = body colour (linear RGB)

const POSE_GLSL = /* glsl */`
uniform float uTime;
uniform float uHype;
uniform vec3 uSkin;
attribute vec4 aI0;
attribute vec4 aI1;
attribute vec4 aI2;
attribute vec3 aCol;
attribute float aPart;
varying vec3 vCrowdColor;

vec3 crowdRotY(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z); }
vec3 crowdRotZ(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(c * p.x - s * p.y, s * p.x + c * p.y, p.z); }
vec3 crowdRotX(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(p.x, c * p.y - s * p.z, s * p.y + c * p.z); }

// Moves vertex p (person-local) and its normal n into world space for this instance.
void crowdPose(inout vec3 p, inout vec3 n) {
  float t = uTime, phase = aI1.x, kind = aI1.y, fanRand = aI1.z;
  float isStand = step(abs(kind - 0.0), 0.5), isFan = step(abs(kind - 1.0), 0.5);
  float isSeated = step(abs(kind - 3.0), 0.5), isWalk = step(abs(kind - 4.0), 0.5);
  // (queue, kind 2, only sways: no bounce and no raised arms)

  // Appear: grow in over 0.35 s with a smoothstep.
  float k = clamp((t - aI1.w) / 0.35, 0.0, 1.0);
  float s = aI0.w * k * k * (3.0 - 2.0 * k);

  vec3 base = vec3(aI0.x, 0.0, aI0.y);
  float yaw = aI0.z + (1.0 - isWalk) * sin(t * 0.6 + phase * 1.7) * 0.06; // idle sway
  float lift = 0.0, swing = 0.0;

  // Walk: loop along (dx, dz) over len metres, shrinking at both ends so the wrap doesn't pop.
  if (isWalk > 0.5) {
    float len = max(aI2.z, 0.01);
    float u = mod(t * aI2.w + phase * 0.159155 * len, len);
    base.xz += aI2.xy * u;
    yaw = atan(aI2.x, aI2.y);
    s *= smoothstep(0.0, 0.6, u) * (1.0 - smoothstep(len - 0.6, len, u));
    float stride = t * aI2.w * 2.6 + phase;
    lift = abs(sin(stride)) * 0.045;
    swing = sin(stride) * 0.5;
  }

  // Bounce with hype: fans jump most, some of the standing crowd joins in.
  float bounce = (isFan * 0.14 + isStand * 0.08 * step(0.35, fanRand)) * uHype;
  lift += max(0.0, sin(t * 7.5 + phase)) * bounce;

  // Raised arms: a share of each kind, set by hype. Each person has a fixed random rank (fanRand),
  // so the same people put their hands up first as hype rises.
  float share = isFan * (0.07 + 0.83 * uHype) + isStand * 0.25 * uHype + isSeated * 0.25 * uHype;
  float thr = 1.0 - share;
  float raise = smoothstep(thr, thr + 0.04, fanRand) * step(0.001, share);

  vec3 q = p, m = n;
  if (aPart > 1.5) {
    float side = aPart > 2.5 ? 1.0 : -1.0;
    float wave = sin(t * 5.0 + phase + side) * 0.25;
    float ang = side * mix(0.12, 2.7 + wave, raise);
    q = crowdRotZ(q, ang); m = crowdRotZ(m, ang);
    q = crowdRotX(q, swing * side); m = crowdRotX(m, swing * side);
    q += vec3(side * 0.27, 1.36, 0.0);
  }

  // Seated: squash the body to lap height and drop the head and shoulders with it.
  if (isSeated > 0.5) {
    if (aPart < 0.5) { q.y *= 0.62; m = normalize(vec3(m.x, m.y / 0.62, m.z)); }
    else q.y -= 0.52;
  }

  p = crowdRotY(q * s, yaw) + base + vec3(0.0, lift, 0.0);
  n = crowdRotY(m, yaw);
  vCrowdColor = (aPart > 0.5 && aPart < 1.5) ? uSkin : aCol;
}
`

// Patch a MeshStandardMaterial (lit, shadowed) to pose and colour people.
// `tint` (rgb, strength) paints a level one flat colour when levels are being debugged.
export function crowdMaterial(uniforms: Json, level: Json, tint: Json) {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0 })
  mat.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms, { uTint: tint })
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + POSE_GLSL)
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nvec3 crowdP = position;\ncrowdPose(crowdP, objectNormal);')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed = crowdP;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCrowdColor;\nuniform vec4 uTint;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb = mix(diffuseColor.rgb * vCrowdColor, uTint.rgb, uTint.a);')
  }
  mat.customProgramCacheKey = () => 'napkin-crowd-' + level
  return mat
}

// The same pose for the shadow pass (depth only).
export function crowdDepthMaterial(uniforms: Json) {
  const mat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })
  mat.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + POSE_GLSL)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n{ vec3 crowdN = vec3(0.0, 1.0, 0.0); crowdPose(transformed, crowdN); }')
  }
  mat.customProgramCacheKey = () => 'napkin-crowd-depth'
  return mat
}

// ── the crowd ───────────────────────────────────────────────────────────────

/**
 * Create a crowd.
 * @param {Array<{x:number,z:number,face:number,kind:string,appear?:number,dx?:number,dz?:number,len?:number}>} spots
 *   One entry per person. `face` is the yaw (radians, three.js convention: a person with yaw a looks
 *   along (sin a, 0, cos a)). Walkers loop from (x, z) along the unit direction (dx, dz) for `len`
 *   metres and face that way. `appear` (seconds) is when the person scales in.
 * @param {object} opts  { seed, palette, chunk: 20, near: 35, mid: 110, far: 400, shadows: true,
 *   triBudget: 900000, hysteresis: 3 }. `near` and `mid` are the level switch distances (3D, to the
 *   chunk's box). `far` is an optional hide distance along the ground; by default nobody is hidden by
 *   distance (a far drone shot of a 60,000 crowd shows 60,000 people at 10 triangles each): only the
 *   triangle budget hides people, and stats().hidden says how many. `triBudget` caps the crowd's triangles, shadow pass included. Near is chosen per
 *   person inside chunks closer than `near`, within the largest radius that fits the budget; if the
 *   rest is still over, the farthest mid chunks drop to far, then the farthest chunks are hidden.
 * @returns {{group: THREE.Group, update: (t:number, hype:number, camera:THREE.Camera)=>void, count:number, stats: ()=>object}}
 */
/** createCrowd in steps: yields every 8 k people while packing, so a 60 k crowd never blocks the page for long. */
export function createCrowd(spots: Json, opts = {}) { const g = createCrowdSteps(spots, opts); for (;;) { const r = g.next(); if (r.done) return r.value } }
export function* createCrowdSteps(spots: Json, opts = {}) {
  const o = { seed: 7, palette: DEFAULT_PALETTE, chunk: 20, near: 35, mid: 110, far: Infinity, shadows: true, triBudget: 900000, hysteresis: 3, ...opts }
  const r = rng(o.seed)
  const N = spots.length

  // 1. Bucket people into chunks and pack them, chunk by chunk, into one source buffer.
  // A walker belongs to the chunk at the middle of its path.
  const keyOf = (x: Json, z: Json) => Math.floor(x / o.chunk) + ',' + Math.floor(z / o.chunk)
  const buckets = new Map()
  for (let i = 0; i < N; i++) {
    const s = spots[i]
    const len = s.kind === 'walk' ? (s.len || 0) : 0
    const k = keyOf(s.x + (s.dx || 0) * len / 2, s.z + (s.dz || 0) * len / 2)
    if (!buckets.has(k)) buckets.set(k, [])
    buckets.get(k).push(i)
    if ((i & 16383) === 16383) yield
  }

  const src = new Float32Array(N * STRIDE)
  const colour = new THREE.Color()
  const chunks: Json[] = []
  let at = 0
  for (const members of buckets.values()) {
    const box = new THREE.Box3()
    const start = at
    for (const i of members) {
      const s = spots[i]
      const walk = s.kind === 'walk'
      const len = walk ? (s.len || 0) : 0
      const scale = 0.92 + r() * 0.16
      colour.setHex(o.palette[Math.floor(r() * o.palette.length)])
      const f = at * STRIDE
      src[f + 0] = s.x; src[f + 1] = s.z
      src[f + 2] = (s.face || 0) + (walk ? 0 : (r() - 0.5) * 0.25) // a little yaw jitter so rows don't look drilled
      src[f + 3] = scale
      src[f + 4] = r() * Math.PI * 2 // phase
      src[f + 5] = KINDS[s.kind] ?? 0
      src[f + 6] = r() // fanRand: rank for raising arms and joining the bounce
      src[f + 7] = s.appear ?? -1e6
      src[f + 8] = walk ? (s.dx || 0) : 0; src[f + 9] = walk ? (s.dz || 0) : 0
      src[f + 10] = len; src[f + 11] = 1.1 + r() * 0.4 // walking speed, m/s
      src[f + 12] = colour.r; src[f + 13] = colour.g; src[f + 14] = colour.b
      // The chunk's box covers each person's reach, the whole walk path and raised hands.
      box.expandByPoint(new THREE.Vector3(s.x - 0.6, 0, s.z - 0.6))
      box.expandByPoint(new THREE.Vector3(s.x + 0.6, PERSON_TOP, s.z + 0.6))
      if (len) {
        const ex = s.x + s.dx * len, ez = s.z + s.dz * len
        box.expandByPoint(new THREE.Vector3(ex - 0.6, 0, ez - 0.6))
        box.expandByPoint(new THREE.Vector3(ex + 0.6, PERSON_TOP, ez + 0.6))
      }
      at++
      if ((at & 8191) === 0) yield
    }
    // Pad the box by 2 m sideways so people just outside the view still cast shadows into it.
    if (o.shadows) { box.min.x -= 2; box.min.z -= 2; box.max.x += 2; box.max.z += 2 }
    chunks.push({ start, count: members.length, box, level: -1, dist: 0 })
  }

  // 2. One mesh per level. Each has its own instance buffer, filled from `src` with the chunks
  // currently at that level.
  const uniforms = { uTime: { value: 0 }, uHype: { value: 0 }, uSkin: { value: new THREE.Color(SKIN) } }
  const group = new THREE.Group()
  group.name = 'crowd'

  const shapes: Record<string, Json[]> = { near: nearPieces(), mid: midPieces(), far: farPieces(), shadow: shadowPieces() }
  const levels = LEVELS.map(name => {
    let pieces = shapes[name]
    let mainVerts = 0, proxy = null
    for (const p of pieces) mainVerts += p.part.length
    // The near mesh carries a cheap stand-in shape behind it in the same vertex buffer, for the
    // shadow pass: onBeforeShadow switches the draw range to it, so a shadow costs 32 triangles a
    // person instead of 322, and it's still one draw call.
    if (name === 'near' && o.shadows) {
      proxy = { start: mainVerts, count: triCount(shapes.shadow) * 3 }
      pieces = pieces.concat(shapes.shadow)
    }
    const base = merge(pieces)
    const geo = new THREE.InstancedBufferGeometry()
    for (const a of ['position', 'normal', 'aPart']) geo.setAttribute(a, base.getAttribute(a))
    geo.setDrawRange(0, mainVerts)
    const buf = new THREE.InstancedInterleavedBuffer(new Float32Array(N * STRIDE), STRIDE, 1)
    buf.setUsage(THREE.DynamicDrawUsage)
    geo.setAttribute('aI0', new THREE.InterleavedBufferAttribute(buf, 4, 0))
    geo.setAttribute('aI1', new THREE.InterleavedBufferAttribute(buf, 4, 4))
    geo.setAttribute('aI2', new THREE.InterleavedBufferAttribute(buf, 4, 8))
    geo.setAttribute('aCol', new THREE.InterleavedBufferAttribute(buf, 3, 12))
    geo.instanceCount = 0

    const tint = { value: new THREE.Vector4(1, 1, 1, 0) }
    const mesh = new THREE.Mesh(geo, crowdMaterial(uniforms, name, tint))
    mesh.name = 'crowd-' + name
    mesh.frustumCulled = false // we cull by chunk ourselves
    mesh.visible = false
    mesh.receiveShadow = name !== 'far'
    if (proxy) {
      mesh.castShadow = true
      mesh.customDepthMaterial = crowdDepthMaterial(uniforms)
      mesh.onBeforeShadow = () => geo.setDrawRange(proxy.start, proxy.count)
      mesh.onAfterShadow = () => geo.setDrawRange(0, mainVerts)
    }
    group.add(mesh)
    return { name, mesh, geo, buf, tint, tris: mainVerts / 3, shadowTris: proxy ? proxy.count / 3 : 0, people: 0 }
  })

  // 3. Per-update work.
  //   a. Cull every chunk against the view and give it a level from its distance, with hysteresis.
  //      A chunk at the near level is a "ring" chunk: inside it, the level is chosen per person.
  //   b. Fit the triangle budget: drop the farthest mid chunks to far, then hide the farthest chunks.
  //   c. The ring: in ring chunks, people within radius R of the camera get the near shape, the
  //      rest the mid shape, and people well outside the view are skipped. R is the largest radius
  //      up to `near` that fits the budget, so a dense crowd gets a smaller ring instead of going
  //      over budget. It is chosen again only when the camera moves 1 m or turns 10 degrees, a
  //      chunk changes level, or (if the ring holds walkers) a second has passed, so a walker
  //      coming towards the camera gets the near shape in time.
  //   d. Repack a level's instance buffer only when its contents changed.
  const frustum = new THREE.Frustum(), m4 = new THREE.Matrix4(), inv = new THREE.Matrix4()
  const camPos = new THREE.Vector3(), camDir = new THREE.Vector3(), nearest = new THREE.Vector3()
  const order: Json[] = [] // indices of visible chunks, nearest first
  const ringState = new Uint8Array(N) // for people in ring chunks: 0 near, 1 mid, 2 skipped
  const ringDist = new Float32Array(N)
  const BIN = 0.25, hist = new Uint32Array(Math.ceil(o.near / BIN) + 1)
  const ringCam = new THREE.Vector3(Infinity, 0, 0), ringDir = new THREE.Vector3()
  const RING_MOVE = 1, RING_TURN = Math.cos(THREE.MathUtils.degToRad(10))
  const CONE_MARGIN = THREE.MathUtils.degToRad(25) // > RING_TURN, so turning never opens a gap
  let ringRadius = 0, ringWalkers = false, ringTime = -Infinity, packKey = ''
  const dirty = [false, false, false] // levels whose instance buffer must be repacked
  const last: Json = { drawCalls: 0, triangles: 0, shadowDrawCalls: 0, shadowTriangles: 0, visiblePeople: 0, chunks: 0, chunksTotal: chunks.length, lodCounts: { near: 0, mid: 0, far: 0 }, nearRadius: 0, updateMs: 0, repacked: 0 }

  // Cost in triangles of one person at a level, shadow stand-in included.
  const cost = (lv: Json) => levels[lv].tris + levels[lv].shadowTris

  function pickLevel(c: Json, fresh: Json) {
    // fresh (a still shot): no memory of the last frame, so a shot is the same whatever was shot before it
    const H = fresh ? 0 : o.hysteresis, d = c.dist, prev = c.level
    let lv = d < o.near ? 0 : d < o.mid ? 1 : 2
    // Hysteresis: stay at the previous level until we're H metres past the boundary.
    if (prev === 0 && lv === 1 && d < o.near + H) lv = 0
    if (prev === 1 && lv === 0 && d > o.near - H) lv = 1
    if (prev === 1 && lv === 2 && d < o.mid + H) lv = 1
    if (prev === 2 && lv === 1 && d > o.mid - H) lv = 2
    return lv
  }

  // Step c. `spare` is the budget left with every ring person priced at the mid level.
  function selectRing(camera: Json, spare: Json, t: Json) {
    // A cone around the view direction that holds the whole picture, plus a margin.
    let cosCone = -2 // no skipping for non-perspective cameras
    if (camera.isPerspectiveCamera) {
      const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / camera.zoom
      cosCone = Math.cos(Math.min(Math.PI, Math.atan(tanV * Math.hypot(1, camera.aspect)) + CONE_MARGIN))
    }
    hist.fill(0)
    let skipped = 0, walkers = false
    for (const i of order) {
      const c = chunks[i]
      if (c.level !== 0) continue
      for (let p = c.start, end = c.start + c.count; p < end; p++) {
        const f = p * STRIDE, len = src[f + 10]
        let x = src[f], z = src[f + 1], reach = 1.3
        if (len > 0) { // a walker: where the shader has it now (same formula), plus 1.5 m of walking
          const u = (t * src[f + 11] + src[f + 4] * 0.159155 * len) % len
          x += src[f + 8] * u; z += src[f + 9] * u
          reach += 1.5
          walkers = true
        }
        const vx = x - camPos.x, vy = 1 - camPos.y, vz = z - camPos.z
        const d = Math.hypot(vx, vy, vz)
        // Skip people outside the cone, allowing for their size.
        if (d > 2.5 && vx * camDir.x + vy * camDir.y + vz * camDir.z < cosCone * d - reach) { ringState[p] = 2; skipped++; continue }
        ringState[p] = 1
        ringDist[p] = d
        if (d < o.near) hist[Math.floor(d / BIN)]++
      }
    }
    // Grow the radius one bin at a time while the extra near triangles still fit.
    let allowed = Math.floor((spare + skipped * cost(1)) / (cost(0) - cost(1)))
    let R = 0
    for (let b = 0; b < hist.length && hist[b] <= allowed; b++) { allowed -= hist[b]; R = (b + 1) * BIN }
    ringRadius = Math.min(R, o.near)
    ringWalkers = walkers
    for (const i of order) {
      const c = chunks[i]
      if (c.level !== 0) continue
      for (let p = c.start, end = c.start + c.count; p < end; p++) if (ringState[p] === 1 && ringDist[p] < ringRadius) ringState[p] = 0
    }
  }

  function update(t: Json, hype: Json, camera: Json, { fresh = false } = {}) {
    const t0 = performance.now()
    uniforms.uTime.value = t
    uniforms.uHype.value = hype

    // Work in the group's local space, so the crowd may be moved as a whole.
    camera.updateMatrixWorld()
    group.updateMatrixWorld()
    m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(group.matrixWorld)
    frustum.setFromProjectionMatrix(m4)
    inv.copy(group.matrixWorld).invert()
    camPos.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(inv)
    camera.getWorldDirection(camDir).transformDirection(inv)

    // a. Cull and measure every chunk.
    order.length = 0
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i]
      c.box.clampPoint(camPos, nearest)
      c.dist = nearest.distanceTo(camPos)
      const ground = Math.hypot(nearest.x - camPos.x, nearest.z - camPos.z)
      c.want = (ground <= o.far && frustum.intersectsBox(c.box)) ? pickLevel(c, fresh) : -1
      if (c.want >= 0) order.push(i)
    }
    order.sort((a, b) => chunks[a].dist - chunks[b].dist)

    // b. Budget, with ring chunks priced at mid for now.
    let tris = 0
    for (const i of order) tris += chunks[i].count * cost(Math.max(1, chunks[i].want))
    for (let j = order.length - 1; j >= 0 && tris > o.triBudget; j--) {
      const c = chunks[order[j]]
      if (c.want === 1) { tris -= c.count * (cost(1) - cost(2)); c.want = 2 }
    }
    let hidden = 0, inView = 0
    for (const i of order) inView += chunks[i].count
    for (let j = order.length - 1; j >= 0 && tris > o.triBudget; j--) {
      const c = chunks[order[j]]
      tris -= c.count * cost(Math.max(1, c.want)); c.want = -1; hidden += c.count
    }
    last.hidden = hidden; last.inView = inView

    // Which levels changed membership?
    dirty.fill(false)
    for (const c of chunks) {
      if (c.want !== c.level) { if (c.level >= 0) dirty[c.level] = true; if (c.want >= 0) dirty[c.want] = true; c.level = c.want }
    }

    // c. Choose the ring again if anything changed or the camera moved or turned enough.
    // (a fresh shot from a camera other than the one the levels were last packed for repacks every level and chooses
    //  the ring anew: a level left as it was would keep the order the last camera sorted its people in, and people at
    //  equal depth would draw differently. The same camera again, a still frame, repacks nothing.)
    let forced = false
    if (fresh) {
      const e = m4.elements; let key = ''; for (let k = 0; k < 16; k++) key += Math.round(e[k] * 1e6) + ','
      if (ringWalkers) key += t
      if (key !== packKey) { packKey = key; forced = true; dirty[0] = dirty[1] = dirty[2] = true }
    }
    const moved = camPos.distanceTo(ringCam) > RING_MOVE || camDir.dot(ringDir) < RING_TURN
    const walked = ringWalkers && Math.abs(t - ringTime) > 1
    if (moved || walked || dirty[0] || dirty[1] || dirty[2]) {
      selectRing(camera, o.triBudget - tris, t)
      ringCam.copy(camPos); ringDir.copy(camDir); ringTime = t
      dirty[0] = dirty[1] = true; if (forced) dirty[2] = true
    }

    // d. Repack dirty levels, nearest chunks first (front-to-back helps the depth test).
    let repacked = 0
    for (let lv = 0; lv < 3; lv++) {
      if (!dirty[lv]) continue
      const L = levels[lv], dst = L.buf.array
      let n = 0
      for (const i of order) {
        const c = chunks[i]
        if (c.level === 0) {
          if (lv === 2) continue
          for (let p = c.start, end = c.start + c.count; p < end; p++) {
            if (ringState[p] !== lv) continue
            const f = p * STRIDE, g = n * STRIDE
            for (let k = 0; k < STRIDE; k++) dst[g + k] = src[f + k]
            n++
          }
        } else if (c.level === lv) {
          dst.set(src.subarray(c.start * STRIDE, (c.start + c.count) * STRIDE), n * STRIDE)
          n += c.count
        }
      }
      L.people = n
      L.geo.instanceCount = n
      L.mesh.visible = n > 0
      L.buf.clearUpdateRanges()
      if (n > 0) { L.buf.addUpdateRange(0, n * STRIDE); L.buf.needsUpdate = true }
      repacked += n
    }

    // Stats. drawCalls and triangles are the main pass, as renderer.info counts them by default
    // (it resets after the shadow pass). The shadow pass is reported on its own.
    let calls = 0, triangles = 0
    for (const L of levels) if (L.people) { calls++; triangles += L.people * L.tris }
    const near = levels[0]
    last.drawCalls = calls
    last.triangles = triangles
    last.shadowDrawCalls = near.people && near.shadowTris ? 1 : 0
    last.shadowTriangles = near.people * near.shadowTris
    last.visiblePeople = levels[0].people + levels[1].people + levels[2].people
    let shown = 0
    for (const i of order) if (chunks[i].level >= 0) shown++
    last.chunks = shown
    last.lodCounts.near = levels[0].people; last.lodCounts.mid = levels[1].people; last.lodCounts.far = levels[2].people
    last.nearRadius = levels[0].people ? ringRadius : 0
    last.repacked = repacked
    last.updateMs = performance.now() - t0
  }

  return {
    group,
    update,
    count: N,
    /** Numbers for the last update. The shadow figures assume one shadow-casting light. */
    stats: () => ({ ...last, lodCounts: { ...last.lodCounts }, trianglesPerPerson: { near: levels[0].tris, mid: levels[1].tris, far: levels[2].tris, shadow: levels[0].shadowTris } }),
    /** Debug aid: tint near red, mid green, far blue (true), or back to normal (false). */
    showLevels(on: Json) { const c = [[1, 0.2, 0.2], [0.2, 0.9, 0.2], [0.2, 0.4, 1]]; levels.forEach((L, i) => L.tint.value.set(c[i][0], c[i][1], c[i][2], on ? 0.85 : 0)) },
    dispose() { for (const L of levels) { L.geo.dispose(); L.mesh.material.dispose(); L.mesh.customDepthMaterial?.dispose() } },
  }
}
export type Crowd = ReturnType<typeof createCrowd>
