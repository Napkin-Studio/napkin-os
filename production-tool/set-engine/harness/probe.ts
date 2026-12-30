// Pixel probes for the materials the engine patches through onBeforeCompile (harness/README.md, "Pixel probes"):
// each renders a fixed 256 × 256 scene only that material draws, on its own renderer, and returns an FNV-1a hash
// of the pixels. test/browser/run.mjs holds them to test/browser/pixels.golden.json, so a three upgrade that moves
// a shader chunk the patch hooks onto shows up as a changed hash (or a blank frame), not as a silently wrong set.
import * as THREE from 'three'
import { withUvRect } from '../src/render/batch'
import { createCrowd } from '../src/render/crowd'
import type { Json } from '../src/types'

const S = 256

function fnv(d: Uint8Array | Uint8ClampedArray): string { let h = 2166136261; for (let i = 0; i < d.length; i++) { h ^= d[i]; h = Math.imul(h, 16777619) } return (h >>> 0).toString(16) }

function renderer(shadows = false): THREE.WebGLRenderer {
  const c = document.createElement('canvas'); c.width = S; c.height = S
  const r = new THREE.WebGLRenderer({ canvas: c, antialias: false, preserveDrawingBuffer: true })
  r.setSize(S, S, false); r.setPixelRatio(1); r.outputColorSpace = THREE.SRGBColorSpace; r.toneMapping = THREE.NoToneMapping
  if (shadows) { r.shadowMap.enabled = true; r.shadowMap.type = THREE.BasicShadowMap }
  return r
}
function read(r: THREE.WebGLRenderer): { hash: string; lit: number } {
  const gl = r.getContext(), d = new Uint8Array(S * S * 4)
  gl.readPixels(0, 0, S, S, gl.RGBA, gl.UNSIGNED_BYTE, d)
  let lit = 0; for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 30) lit++
  return { hash: fnv(d), lit }
}

/** An atlas page of four flat colours, and two instanced planes each showing one quarter through uvRect. */
function uvRect(): Json {
  const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d')!
  for (const [i, col] of ['#e41e2b', '#1f6fd1', '#2bb24c', '#f2c21b'].entries()) { x.fillStyle = col; x.fillRect((i % 2) * 32, Math.floor(i / 2) * 32, 32, 32) }
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.magFilter = THREE.NearestFilter; tex.minFilter = THREE.NearestFilter; tex.generateMipmaps = false
  const mat = withUvRect(new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }))
  const g = new THREE.PlaneGeometry(1, 1)
  g.setAttribute('uvRect', new THREE.InstancedBufferAttribute(new Float32Array([0, 0.5, 0.5, 0.5, 0.5, 0, 0.5, 0.5]), 4))
  const mesh = new THREE.InstancedMesh(g, mat, 2), m = new THREE.Matrix4()
  mesh.setMatrixAt(0, m.makeTranslation(-0.5, 0, 0)); mesh.setMatrixAt(1, m.makeTranslation(0.5, 0, 0))
  const scene = new THREE.Scene(); scene.background = new THREE.Color(0x000000); scene.add(mesh)
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10); cam.position.z = 5
  const r = renderer(); r.render(scene, cam); const out = read(r)
  g.dispose(); mat.dispose(); tex.dispose(); r.dispose(); return out
}

/** A small crowd (every kind), posed at t = 1.25 with hype 0.6: near level from 6 m. With `depthOnly`, the crowd
 *  is drawn only into the shadow map (its own material hidden by colour write off) and what shows is its shadow on
 *  a white ground: the posed depth material. */
function crowd(depthOnly: boolean): Json {
  const kinds = ['stand', 'fan', 'queue', 'seated', 'walk'], spots: Json[] = []
  for (let i = 0; i < 15; i++) spots.push({ x: (i % 5) * 1.2 - 2.4, z: Math.floor(i / 5) * 1.4 - 1.4, face: 0.3 * i, kind: kinds[i % 5], dx: 1, dz: 0, len: 2, appear: -10 })
  const C = createCrowd(spots, { seed: 7, shadows: true })
  const scene = new THREE.Scene(); scene.background = new THREE.Color(0x000000)
  const sun = new THREE.DirectionalLight(0xffffff, 2.5); sun.position.set(-4, 8, 3); sun.castShadow = depthOnly
  Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6, near: 0.5, far: 30 }); sun.shadow.mapSize.set(512, 512)
  scene.add(sun, sun.target, new THREE.HemisphereLight(0xffffff, 0x404040, 0.8), C.group)
  if (depthOnly) {
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(20, 20), new THREE.MeshLambertMaterial({ color: 0xffffff })); ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground)
  }
  const cam = new THREE.PerspectiveCamera(45, 1, 0.3, 100); cam.position.set(0, depthOnly ? 12 : 3, 6); cam.lookAt(0, depthOnly ? 0 : 1, 0)
  C.update(1.25, 0.6, cam, { fresh: true })
  if (depthOnly) C.group.traverse((o: Json) => { if (o.isMesh) o.material.colorWrite = false })
  const r = renderer(depthOnly); r.render(scene, cam); const out = read(r)
  C.dispose(); r.dispose(); return { ...out, people: C.stats().visiblePeople }
}

const PROBES: Record<string, () => Json> = { uvRect, crowd: () => crowd(false), crowdDepth: () => crowd(true) }

/** The pixel hash of one probe (harness/README.md). materialProbe.detail(name) also says how many pixels were lit. */
export function materialProbe(name: string): string { return materialProbeDetail(name).hash }
export function materialProbeDetail(name: string): Json {
  const f = PROBES[name]; if (!f) throw new Error(`no probe ${name} (${Object.keys(PROBES).join(', ')})`)
  return f()
}
materialProbe.names = Object.keys(PROBES)
materialProbe.detail = materialProbeDetail
