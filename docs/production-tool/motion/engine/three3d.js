// 3D logos: extruded letters (from the Geist font file itself) or a simple shape, lit and turned. One WebGL
// renderer is shared by every logo3d layer; each draws into it and is copied onto the 2D frame.
import * as THREE from 'three'
import { TTFLoader } from 'three/addons/loaders/TTFLoader.js'
import { Font } from 'three/addons/loaders/FontLoader.js'
import { TextGeometry } from 'three/addons/geometries/TextGeometry.js'

// Static, overlap-free instances of the fonts, one per weight (tools/instances.py). The variable fonts draw some
// letters as one contour that crosses itself (Geist's H), which three.js cannot triangulate.
const FAMILY_FILE = { Geist: 'Geist', 'Geist Mono': 'GeistMono' }
const fonts = new Map()
async function fontFor(name, weight) {
  const key = `${name}|${weight}`
  if (!fonts.has(key)) fonts.set(key, new Promise((res, rej) => new TTFLoader().load(new URL(`../fonts/3d/${FAMILY_FILE[name]}-${weight}.ttf`, import.meta.url).href, (j) => res(new Font(j)), undefined, rej)))
  return fonts.get(key)
}

/** Letters whose filled area after triangulation differs from their outline's area: they would render wrong. */
function badGlyphs(font, text) {
  const bad = []
  for (const ch of new Set(Array.from(text))) {
    if (!ch.trim()) continue
    let want = 0, got = 0
    for (const sh of font.generateShapes(ch, 1)) {
      const { shape, holes } = sh.extractPoints(6)
      want += Math.abs(THREE.ShapeUtils.area(shape)) - holes.reduce((a, h) => a + Math.abs(THREE.ShapeUtils.area(h)), 0)
      const tris = THREE.ShapeUtils.triangulateShape(shape, holes)   // drops duplicate end points in place
      const all = shape.concat(...holes)
      for (const [i, j, k] of tris) { const A = all[i], B = all[j], C = all[k]; got += Math.abs((B.x - A.x) * (C.y - A.y) - (C.x - A.x) * (B.y - A.y)) / 2 }
    }
    if (want > 0 && Math.abs(got - want) / want > 0.01) bad.push(ch)
  }
  return bad
}

let R = null
function renderer(W, H) {
  if (!R) {
    const canvas = document.createElement('canvas')
    const gl = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' })
    gl.outputColorSpace = THREE.SRGBColorSpace; gl.toneMapping = THREE.ACESFilmicToneMapping; gl.toneMappingExposure = 1.05
    gl.setClearColor(0x000000, 0)
    R = { gl, canvas, W: 0, H: 0 }
  }
  if (R.W !== W || R.H !== H) { R.gl.setPixelRatio(1); R.gl.setSize(W, H, false); R.W = W; R.H = H }
  return R
}

function shapeGeometry(shape, depth, bevel) {
  const s = new THREE.Shape()
  if (shape === 'box') return new THREE.BoxGeometry(1, 1, Math.max(0.02, depth))
  if (shape === 'star') { for (let i = 0; i < 10; i++) { const r = i % 2 ? 0.22 : 0.5, a = Math.PI / 2 + (i * Math.PI) / 5; const p = [Math.cos(a) * r, Math.sin(a) * r]; i ? s.lineTo(...p) : s.moveTo(...p) } }
  else { s.absarc(0, 0, 0.5, 0, Math.PI * 2, false); if (shape === 'ring') { const h = new THREE.Path(); h.absarc(0, 0, 0.3, 0, Math.PI * 2, true); s.holes.push(h) } }
  const g = new THREE.ExtrudeGeometry(s, { depth: Math.max(0.01, depth), curveSegments: 48, bevelEnabled: bevel, bevelThickness: 0.02, bevelSize: 0.015, bevelSegments: 4 })
  g.center(); return g
}

/** Build the mesh of a logo3d layer (once, at load). Its height is 1 unit; the camera frames it by L.size. */
export async function buildLogo(L) {
  let geo, badChars = []
  if (L.text) {
    const font = await fontFor(L.font, L.weight)
    badChars = badGlyphs(font, L.text)
    geo = new TextGeometry(L.text, { font, size: 1, depth: Math.max(0.01, L.depth), curveSegments: 10, bevelEnabled: L.bevel, bevelThickness: 0.03, bevelSize: 0.02, bevelSegments: 4 })
    geo.computeBoundingBox(); const bb = geo.boundingBox, h = bb.max.y - bb.min.y || 1
    geo.center(); geo.scale(1 / h, 1 / h, 1 / h)
  } else geo = shapeGeometry(L.shape, L.depth, L.bevel)
  geo.computeBoundingBox()
  const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(`rgb(${L.color[0]},${L.color[1]},${L.color[2]})`), metalness: L.metalness, roughness: L.roughness })
  const mesh = new THREE.Mesh(geo, mat)
  const scene = new THREE.Scene()
  scene.add(new THREE.HemisphereLight(0xffffff, 0x404050, L.light === 'soft' ? 1.6 : 0.9))
  const key = new THREE.DirectionalLight(0xffffff, L.light === 'soft' ? 1.2 : 2.6); key.position.set(2.5, 3, 4); scene.add(key)
  const rim = new THREE.DirectionalLight(0xffffff, L.light === 'rim' ? 3.5 : 1.4); rim.position.set(-3, 1.5, -3); scene.add(rim)
  const fill = new THREE.DirectionalLight(0xffffff, 0.5); fill.position.set(-2, -1, 3); scene.add(fill)
  // a soft environment for the metal to reflect, made in code (no image files)
  scene.add(mesh)
  const bb = geo.boundingBox
  return { badChars, scene, mesh, camera: new THREE.PerspectiveCamera(30, 1, 0.05, 100), width: bb.max.x - bb.min.x, height: bb.max.y - bb.min.y, dispose() { geo.dispose(); mat.dispose() } }
}

/** Draw a built logo at state s onto 2D context g. The logo's height on screen is L.size × short side × s.scale. */
export function drawLogo(g, L, B, s, W, H, S) {
  const r = renderer(W, H), cam = B.camera
  cam.aspect = W / H; cam.updateProjectionMatrix()
  const hPx = L.size * S * s.scale, fovR = cam.fov * Math.PI / 180
  const dist = (H / hPx) * (1 / (2 * Math.tan(fovR / 2)))     // at this distance a 1-unit object is hPx tall
  // place the camera so the logo's centre lands on (x, y) of the frame
  const ndcX = s.x * 2 - 1, ndcY = -(s.y * 2 - 1)
  const halfH = Math.tan(fovR / 2) * dist, halfW = halfH * cam.aspect
  cam.position.set(-ndcX * halfW, -ndcY * halfH, dist); cam.lookAt(-ndcX * halfW, -ndcY * halfH, 0)
  B.mesh.rotation.set((s.rotX || 0) * Math.PI / 180, (s.rotY || 0) * Math.PI / 180, -(s.rotate || 0) * Math.PI / 180)
  B.mesh.scale.setScalar(1)
  r.gl.render(B.scene, cam)
  g.save(); g.globalAlpha *= s.opacity; g.drawImage(r.canvas, 0, 0, W, H); g.restore()
}

/** Compile a logo's shaders and upload its geometry before the first frame (otherwise frame 1 pays for both). */
export function warmLogo(B, W, H) {
  const r = renderer(W, H)
  r.gl.compile(B.scene, B.camera)
  r.gl.render(B.scene, B.camera)
}
