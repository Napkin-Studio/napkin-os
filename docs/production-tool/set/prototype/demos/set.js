// The Set room demo: every frame is a pure function of time (window.frame(mode, t)), so a slow
// software-WebGL renderer still records smoothly. Modes: 'room' (the node opened), 'title', 'end'.
import * as THREE from 'three'
import * as K from './kit.js'

await Promise.all([document.fonts.load('700 40px Geist'), document.fonts.load('800 40px Geist'), document.fonts.load('500 20px "Geist Mono"'), document.fonts.load('600 20px "Geist Mono"')])
await document.fonts.ready

const $ = (s) => document.querySelector(s)
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x))
const ease = (x) => { x = clamp(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2 }
const eout = (x) => 1 - Math.pow(1 - clamp(x), 3)
const back = (x) => { x = clamp(x); const c1 = 1.5, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2) }
const lerp = (a, b, k) => a + (b - a) * k
const seg = (t, a, b) => clamp((t - a) / (b - a))

// Catapult's wordmark, from app/src/shell/agency/logos.ts, recoloured white for the dark ground.
const CAT = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 130 16" width="130" height="16"><g fill="#fff"><path d="M125.28 15.67H120.42V4.93H116.19V0.33H129.51V4.93H125.28V15.67Z"/><path d="M114.83 15.67H103.37V0.33H108.23V11.07H114.83V15.67Z"/><path d="M91.77 16C87.39 16 84.71 13.330 84.71 9.29V0.33H89.58V9.29C89.58 10.54 90.43 11.4 91.77 11.4C93.11 11.4 93.96 10.54 93.96 9.29V0.33H98.83V9.29C98.830 13.33 96.15 16 91.77 16Z"/><path d="M68.32 0.33H75.12C79 0.33 81.3 2.63 81.3 5.94C81.3 9.21 79 11.51 75.12 11.51H73.19V15.67H68.32V0.33ZM72.97 7.56H74.55C75.66 7.56 76.32 6.9 76.32 5.92C76.32 4.93 75.66 4.27 74.55 4.27H72.97V7.56Z"/><path d="M65.3 15.67H60.14L59.38 12.98H55.02L54.25 15.67H49.25L54.8 0.33H59.75L65.3 15.67ZM55.87 9.14H58.52L57.21 4.73L55.87 9.14Z"/><path d="M43.94 15.67H39.08V4.93H34.85V0.33H48.17V4.93H43.94V15.67Z"/><path d="M33.76 15.67H28.61L27.84 12.98H23.48L22.71 15.67H17.72L23.26 0.33H28.22L33.76 15.67ZM24.34 9.14H26.99L25.67 4.73L24.34 9.14Z"/><path d="M8.49 16C3.93 16 0.49 12.36 0.49 8C0.490 3.64 3.93 0 8.49 0C14.19 0 15.83 4.45 16.07 5.94L11.21 6.42C10.94 5.72 10.2 4.38 8.49 4.38C6.78 4.38 5.35 5.81 5.35 8C5.35 10.19 6.78 11.62 8.49 11.62C10.13 11.62 10.92 10.35 11.21 9.58L16.07 10.08C15.87 11.33 14.19 16 8.49 16Z"/></g></svg>`
const catUri = 'data:image/svg+xml,' + encodeURIComponent(CAT)
$('#catLogo').src = catUri

// ── artwork: placeholder and the client's (mock) file, drawn for each surface's shape ──
const RED = '#E41E2B'
function canvasTex(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h
  draw(c.getContext('2d'), w, h)
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4
  t.userData = { canvas: c }
  return t
}
function placeholder(ctx, w, h, label) {
  ctx.fillStyle = '#c9ccd1'; ctx.fillRect(0, 0, w, h)
  ctx.strokeStyle = 'rgba(0,0,0,.08)'; ctx.lineWidth = Math.max(2, w / 140)
  for (let x = -h; x < w; x += w / 14) { ctx.beginPath(); ctx.moveTo(x, h); ctx.lineTo(x + h, 0); ctx.stroke() }
  ctx.strokeStyle = '#8d939b'; ctx.setLineDash([w / 40, w / 60]); ctx.lineWidth = Math.max(3, w / 120); ctx.strokeRect(w * .04, h * .04, w * .92, h * .92); ctx.setLineDash([])
  ctx.fillStyle = '#5b6068'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
  const s = Math.min(w, h * 3) / 14
  ctx.font = `600 ${s}px "Geist Mono"`; ctx.fillText('CLIENT ARTWORK', w / 2, h / 2 - s * 0.7)
  ctx.font = `500 ${s * 0.75}px "Geist Mono"`; ctx.fillText(label, w / 2, h / 2 + s * 0.7)
}
function wordmark(ctx, x, y, size, color = '#fff') {
  ctx.save(); ctx.translate(x, y); ctx.transform(1, 0, -0.18, 1, 0, 0)
  ctx.fillStyle = color; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
  ctx.font = `800 ${size}px Geist`; ctx.letterSpacing = `${-size * 0.045}px`
  ctx.fillText('Coca-Cola', 0, 0); ctx.restore()
}
function bubbles(ctx, w, h, seed, t = 0, n = 40) {
  const r = K.rng(seed)
  for (let i = 0; i < n; i++) {
    const bx = r() * w, rr = (0.004 + r() * 0.016) * Math.max(w, h), sp = 0.04 + r() * 0.1
    const by = ((r() * 1.2 - t * sp) % 1.2 + 1.2) % 1.2 * h * 1.1 - h * 0.05
    ctx.strokeStyle = `rgba(255,255,255,${0.12 + r() * 0.2})`; ctx.lineWidth = Math.max(1.5, rr * 0.22)
    ctx.beginPath(); ctx.arc(bx, by, rr, 0, 7); ctx.stroke()
  }
}
function mockTag(ctx, w, h) {
  const s = Math.max(10, Math.min(w, h) * 0.045)
  ctx.font = `600 ${s}px "Geist Mono"`; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom'; ctx.fillStyle = 'rgba(255,255,255,.7)'
  ctx.fillText('MOCK ARTWORK', w - s * 0.8, h - s * 0.6)
}
function brandArt(ctx, w, h, t = 0) {
  const g = ctx.createLinearGradient(0, 0, 0, h); g.addColorStop(0, '#F0262F'); g.addColorStop(1, '#B9101C')
  ctx.fillStyle = g; ctx.fillRect(0, 0, w, h)
  bubbles(ctx, w, h, 11, t, w / h > 3 ? 26 : 46)
  const portrait = h > w
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
  if (portrait) {
    wordmark(ctx, w / 2, h * 0.2, w * 0.25)
    ctx.fillStyle = '#fff'; ctx.font = `800 ${w * 0.26}px Geist`; ctx.letterSpacing = `${-w * 0.012}px`
    ctx.fillText('SUMMER', w / 2, h * 0.5); ctx.fillText('SOUND', w / 2, h * 0.62)
    ctx.font = `600 ${w * 0.075}px "Geist Mono"`; ctx.letterSpacing = `${w * 0.012}px`; ctx.fillText('MAIN FIELD · 2027', w / 2, h * 0.73)
    ctx.fillRect(w * 0.3, h * 0.805, w * 0.4, Math.max(2, h * 0.003))
  } else if (w / h > 4) {
    const n = Math.max(1, Math.round(w / h / 6))
    for (let i = 0; i < n; i++) {
      const cx = (w / n) * (i + 0.5)
      wordmark(ctx, cx - h * 1.3, h * 0.52, h * 0.5)
      ctx.fillStyle = '#fff'; ctx.font = `700 ${h * 0.3}px "Geist Mono"`; ctx.letterSpacing = `${h * 0.03}px`; ctx.fillText('SUMMER SOUND', cx + h * 1.7, h * 0.53)
    }
  } else {
    wordmark(ctx, w / 2, h * 0.42, h * 0.3)
    ctx.fillStyle = '#fff'; ctx.font = `600 ${h * 0.085}px "Geist Mono"`; ctx.letterSpacing = `${h * 0.03}px`; ctx.fillText('SUMMER SOUND · 2027', w / 2, h * 0.66)
  }
  ctx.letterSpacing = '0px'
  mockTag(ctx, w, h)
}

// ── renderer and scene ──
const VP = { w: 1290, h: 1022 }
const glc = $('#gl')
const renderer = new THREE.WebGLRenderer({ canvas: glc, antialias: true, preserveDrawingBuffer: true })
renderer.setPixelRatio(1)
renderer.setSize(VP.w, VP.h, false)
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.0
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap
renderer.outputColorSpace = THREE.SRGBColorSpace

const scene = new THREE.Scene()
const camera = new THREE.PerspectiveCamera(36, VP.w / VP.h, 0.5, 2000)

const skyU = { top: { value: new THREE.Color() }, mid: { value: new THREE.Color() }, bot: { value: new THREE.Color() } }
const sky = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 16), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, uniforms: skyU,
  vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }',
  fragmentShader: 'uniform vec3 top; uniform vec3 mid; uniform vec3 bot; varying vec3 vP; void main(){ float h = vP.y; vec3 c = h > 0. ? mix(mid, top, pow(clamp(h*2.2,0.,1.),.7)) : mid; gl_FragColor = vec4(c,1.); }',
}))
scene.add(sky)
scene.fog = new THREE.FogExp2(0xd9a77a, 0.0035)

const hemi = new THREE.HemisphereLight(0xffe3c4, 0x3a4a2a, 0.9); scene.add(hemi)
const sun = new THREE.DirectionalLight(0xffc48a, 2.6)
sun.position.set(-90, 34, 70); sun.castShadow = true
sun.shadow.mapSize.set(2048, 2048); Object.assign(sun.shadow.camera, { left: -75, right: 75, top: 75, bottom: -75, near: 10, far: 300 })
sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.04
scene.add(sun)

const grassC = document.createElement('canvas'); grassC.width = grassC.height = 512
{ const c = grassC.getContext('2d'); c.fillStyle = '#5e8a3c'; c.fillRect(0, 0, 512, 512); const r = K.rng(3); for (let i = 0; i < 9000; i++) { c.fillStyle = `rgba(${r() < .5 ? '40,60,20' : '160,180,90'},${r() * .14})`; c.fillRect(r() * 512, r() * 512, 2, 2 + r() * 3) } }
const grassT = new THREE.CanvasTexture(grassC); grassT.wrapS = grassT.wrapT = THREE.RepeatWrapping; grassT.repeat.set(300, 300); grassT.colorSpace = THREE.SRGBColorSpace
const ground = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), new THREE.MeshStandardMaterial({ map: grassT, roughness: 1 }))
ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground)
// trees around the field, from the same bricks (cone + cylinder), so the horizon is not empty
{
  const r = K.rng(21), trunk = new THREE.MeshStandardMaterial({ color: 0x5a4632, roughness: 1 }), leaf = new THREE.MeshStandardMaterial({ color: 0x3e5a2c, roughness: 1 })
  const tg = new THREE.Group()
  for (let i = 0; i < 140; i++) {
    const a = r() * Math.PI * 2, d = 95 + r() * 80, x = Math.cos(a) * d * 1.2, z = Math.sin(a) * d
    const s = 0.8 + r() * 1.1
    const tr = new THREE.Mesh(new THREE.CylinderGeometry(0.35 * s, 0.45 * s, 4 * s, 6), trunk); tr.position.set(x, 2 * s, z)
    const lf = new THREE.Mesh(new THREE.SphereGeometry(3.4 * s, 8, 6), leaf); lf.position.set(x, 6.2 * s, z); lf.scale.y = 1.2; lf.castShadow = true
    tg.add(tr, lf)
  }
  scene.add(tg)
}

// ── the site plan Claude drafts first: drawn on the ground, the build rises from it ──
const PW = 128, PD = 96, PS = 16
const planC = document.createElement('canvas'); planC.width = PW * PS; planC.height = PD * PS
const planT = new THREE.CanvasTexture(planC); planT.colorSpace = THREE.SRGBColorSpace; planT.anisotropy = 8
const planM = new THREE.MeshBasicMaterial({ map: planT, transparent: true, depthWrite: false })
const planMesh = new THREE.Mesh(new THREE.PlaneGeometry(PW, PD), planM)
planMesh.rotation.x = -Math.PI / 2; planMesh.position.y = 0.05; planMesh.renderOrder = 1; scene.add(planMesh)
const px = (x) => (x + PW / 2) * PS, pz = (z) => (z + PD / 2) * PS
const STAGE_Z = -30
const PLAN = [
  { k: 'field', label: 'Site · main field', t: 0.0, rect: [-60, -45, 60, 45], dash: true },
  { k: 'stage', label: 'Main stage 26 × 15 m', t: 0.45, rect: [-14, STAGE_Z - 8, 14, STAGE_Z + 8] },
  { k: 'led', label: 'LED wall 16 × 8 m', t: 0.85, line: [-8, STAGE_Z - 6.6, 8, STAGE_Z - 6.6], brand: true },
  { k: 'banners', label: 'Banner towers × 2', t: 1.2, rects: [[-23, -27, -15, -25], [15, -27, 23, -25]], brand: true },
  { k: 'barrier', label: 'Pit barrier 32 m', t: 1.55, line: [-16, -19.5, 16, -19.5], brand: true },
  { k: 'crowd', label: 'Crowd zone', t: 1.9, rect: [-30, -17.5, 30, 30], hatch: true },
  { k: 'foh', label: 'FOH tower', t: 2.5, rect: [-3, 13, 3, 19] },
  { k: 'bars', label: 'Bars × 2', t: 2.85, rects: [[-47, -1, -41, 9], [41, -1, 47, 9]], brand: true },
  { k: 'entry', label: 'Entrance', t: 3.3, arrow: [0, 46, 0, 37] },
  { k: 'north', label: 'North · scale', t: 3.65, north: true },
]
function drawPlan(p, fade = 1) {
  const c = planC.getContext('2d'); c.clearRect(0, 0, planC.width, planC.height)
  c.globalAlpha = fade
  for (const it of PLAN) {
    const k = clamp((p - it.t) / 0.55); if (k <= 0) continue
    const col = it.brand ? '#ff3d8b' : '#ffffff'
    c.strokeStyle = col; c.fillStyle = col; c.lineWidth = it.k === 'field' ? 6 : 7; c.lineCap = 'round'
    const strokeRect = ([x0, z0, x1, z1]) => {
      const w = px(x1) - px(x0), h = pz(z1) - pz(z0), per = 2 * (w + h)
      c.setLineDash(it.dash ? [28, 22] : [per * k, per + 10]); c.strokeRect(px(x0), pz(z0), w, h); c.setLineDash([])
    }
    if (it.rect) {
      if (it.hatch) {
        c.save(); c.beginPath(); c.rect(px(it.rect[0]), pz(it.rect[1]), px(it.rect[2]) - px(it.rect[0]), pz(it.rect[3]) - pz(it.rect[1])); c.clip()
        c.globalAlpha = fade * 0.28 * k; c.lineWidth = 4
        for (let x = -2000; x < 2200; x += 44) { c.beginPath(); c.moveTo(x, planC.height); c.lineTo(x + planC.height, 0); c.stroke() }
        c.restore(); c.globalAlpha = fade
      }
      if (it.dash) c.globalAlpha = fade * k
      strokeRect(it.rect); c.globalAlpha = fade
    }
    if (it.rects) it.rects.forEach(strokeRect)
    if (it.line) { const [x0, z0, x1, z1] = it.line; c.lineWidth = 12; c.beginPath(); c.moveTo(px(x0), pz(z0)); c.lineTo(lerp(px(x0), px(x1), k), lerp(pz(z0), pz(z1), k)); c.stroke() }
    if (it.arrow) { const [x0, z0, x1, z1] = it.arrow; c.lineWidth = 9; c.beginPath(); c.moveTo(px(x0), pz(z0)); c.lineTo(px(x1), lerp(pz(z0), pz(z1), k)); c.stroke(); if (k > .9) { c.beginPath(); c.moveTo(px(x1) - 30, pz(z1) + 34); c.lineTo(px(x1), pz(z1)); c.lineTo(px(x1) + 30, pz(z1) + 34); c.stroke() } }
    if (it.north) { c.globalAlpha = fade * k; c.lineWidth = 6; const nx = px(52), nz = pz(-36); c.beginPath(); c.moveTo(nx, nz + 60); c.lineTo(nx, nz - 40); c.lineTo(nx - 22, nz - 10); c.moveTo(nx, nz - 40); c.lineTo(nx + 22, nz - 10); c.stroke(); c.font = '600 44px "Geist Mono"'; c.textAlign = 'center'; c.fillText('N', nx, nz - 80); const sx = px(40), sz = pz(38); c.fillRect(sx, sz, 10 * PS, 8); c.font = '500 34px "Geist Mono"'; c.fillText('10 m', sx + 5 * PS, sz + 50); c.globalAlpha = fade }
    const lk = clamp((p - it.t - 0.3) / 0.4)
    if (lk > 0 && !it.north) {
      c.globalAlpha = fade * lk; c.font = '600 34px "Geist Mono"'; c.textAlign = 'left'; c.textBaseline = 'bottom'
      let lx, lz
      if (it.rect) { lx = px(it.rect[0]) + 16; lz = pz(it.rect[1]) - 14 }
      if (it.rects) { lx = px(it.rects[1][0]) - 30; lz = pz(it.rects[1][1]) - 18; if (it.k === 'bars') { lx = px(it.rects[1][0]) - 120; lz = pz(it.rects[1][1]) - 18 } }
      if (it.line) { lx = px(it.line[2]) + 24; lz = pz(it.line[1]) + 16 }
      if (it.arrow) { lx = px(it.arrow[0]) + 30; lz = pz(it.arrow[1]) - 10 }
      if (it.k === 'field') { lx = px(-60) + 16; lz = pz(-45) - 14 }
      const txt = it.label.toUpperCase(); const tw = c.measureText(txt).width
      c.fillStyle = 'rgba(0,0,0,.55)'; c.fillRect(lx - 10, lz - 42, tw + 20, 50)
      c.fillStyle = col; c.fillText(txt, lx, lz)
      c.globalAlpha = fade
    }
  }
  c.globalAlpha = 1
  planT.needsUpdate = true
}

// ── build the set from the kit ──
const surfaces = []
function surface(key, name, size, mesh, w, h) {
  const ph = canvasTex(Math.round(w), Math.round(h), (c, W, H) => placeholder(c, W, H, size))
  const br = canvasTex(Math.round(w), Math.round(h), (c, W, H) => brandArt(c, W, H, 0))
  const s = { key, name, size, mesh, ph, br, k: 0 }
  surfaces.push(s); return s
}
const pieces = [] // { name, group, t0, kind }
function place(p, x, y, z, ry, t0, kitKey, drop = 0) {
  p.group.position.set(x, y, z); p.group.rotation.y = ry || 0
  p.group.userData.home = { x, y, z }
  pieces.push({ ...p, t0, kitKey, drop }); scene.add(p.group); return p
}
const ledTex = canvasTex(1024, 512, (c, W, H) => placeholder(c, W, H, 'LED 16 × 8 m'))
const deck = place(K.stageDeck(), 0, 0, STAGE_Z, 0, 0.0, 'deck')
const roof = place(K.roofSystem(), 0, 0, STAGE_Z, 0, 0.6, 'roof')
const led = place(K.ledWall(ledTex), 0, 7.2, STAGE_Z - 6.4, 0, 1.3, 'led')
const arrL = place(K.lineArray(), -11.6, 13.6, STAGE_Z + 7.2, 0, 1.8, 'array', 3)
const arrR = place(K.lineArray(), 11.6, 13.6, STAGE_Z + 7.2, 0, 1.9, 'array', 3)
const towers = [-19, 19].map((x, i) => place(K.bannerTower(null), x, 0, -26, x < 0 ? 0.12 : -0.12, 2.3 + i * 0.12, 'tower'))
const bar = place(K.barrier(32, null), 0, 0, -19.5, 0, 2.9, 'barrier')
const foh = place(K.fohTower(), 0, 0, 16, Math.PI, 3.3, 'foh')
const bars = [[-44, 1], [44, -1]].map(([x, s], i) => place(K.barTent(null), x, 0, 4, s * Math.PI / 2, 3.6 + i * 0.12, 'bar'))

// surfaces: give each panel its placeholder now
const sLED = { key: 'led', name: 'LED wall', size: '16 × 8 m', panel: led.panel, ph: ledTex, k: 0, led: true }
surfaces.push(sLED)
towers.forEach((tw, i) => { const s = surface('tower' + i, `Banner tower ${i ? 'R' : 'L'}`, '6 × 14 m', null, 384, 896); s.panel = tw.panel })
{ const s = surface('barrier', 'Pit barrier wrap', '32 × 1 m', null, 2560, 80); s.panel = bar.panel }
bars.forEach((b, i) => { const s = surface('bar' + i, `Bar ${i + 1} front`, '9 × 1.6 m', null, 900, 160); s.panel = b.panel })
for (const s of surfaces) {
  const { base, top } = s.panel.userData
  base.material.map = s.ph; if (base.material.emissiveMap !== undefined && !s.led) base.material.emissiveMap = s.ph
  top.material.map = s.led ? null : s.br; if (!s.led) top.material.emissiveMap = s.br
  base.material.needsUpdate = top.material.needsUpdate = true
}
// the LED wall's live content, redrawn each frame once the artwork is on
const ledLive = canvasTex(1024, 512, () => {})
sLED.panel.userData.top.material.map = ledLive; sLED.panel.userData.top.material.needsUpdate = true
function drawLED(t, night) {
  const c = ledLive.userData.canvas.getContext('2d'), w = 1024, h = 512
  brandArt(c, w, h, t * 0.5)
  c.fillStyle = `rgba(255,255,255,${0.05 + 0.08 * night * (0.5 + 0.5 * Math.sin(t * 8))})`; c.fillRect(0, 0, w, h)
  ledLive.needsUpdate = true
}

// crowd: front first, so the field fills from the barrier back
const spots = []
{
  const r = K.rng(5)
  for (let z = -17; z < 30; z += 1.05) for (let x = -29.5; x < 29.5; x += 1.05) {
    const dens = z < 0 ? 0.92 : z < 15 ? 0.75 : 0.5
    if (r() > dens) continue
    const jx = x + (r() - 0.5) * 0.8, jz = z + (r() - 0.5) * 0.8
    if (Math.abs(jx) < 4.5 && jz > 11 && jz < 21) continue
    spots.push([jx, jz, 4.0 + (jz + 17) / 47 * 2.6 + r() * 0.25])
  }
}
const people = K.crowd(spots); scene.add(people.group)

// night rig: beams from the lighting bar, washes on the stage, haze
const beams = []
{
  const geo = new THREE.ConeGeometry(2.6, 40, 24, 1, true); geo.translate(0, -20, 0)
  const cols = [0xffffff, 0xff2f6d, 0xffd2a0, 0x8fb4ff, 0xffffff, 0xff2f6d, 0xffd2a0, 0x8fb4ff, 0xffffff, 0xff2f6d, 0xffffff, 0xffd2a0]
  cols.forEach((col, i) => {
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false }))
    m.position.set(-11 + i * 2, 12.6, STAGE_Z + 6.2); m.userData.i = i; scene.add(m); beams.push(m)
  })
}
const washes = [[-8, 0xff3d7a], [0, 0xffffff], [8, 0x9fb8ff]].map(([x, col]) => {
  const s = new THREE.SpotLight(col, 0, 70, 0.5, 0.6, 1.2); s.position.set(x, 14, STAGE_Z + 18); s.target.position.set(x * 0.5, 2, STAGE_Z); scene.add(s, s.target); return s
})
const crowdWash = new THREE.SpotLight(0xffb36b, 0, 90, 0.7, 0.8, 1); crowdWash.position.set(0, 13, STAGE_Z + 6); crowdWash.target.position.set(0, 0, 10); scene.add(crowdWash, crowdWash.target)
const ledGlow = new THREE.PointLight(0xff3040, 0, 60, 1.4); ledGlow.position.set(0, 8, STAGE_Z - 2); scene.add(ledGlow)

// ── state: build, artwork, time of day ──
function setBuild(b) { // b: seconds into the build, pieces rise in turn
  for (const p of pieces) {
    const k = clamp((b - p.t0) / 0.9), y = back(k)
    p.group.visible = k > 0
    const h = p.group.userData.home
    if (p.drop) { p.group.scale.set(1, 1, 1); p.group.position.y = h.y + (1 - eout(k)) * 14 }
    else { p.group.scale.set(1, Math.max(0.001, y), 1); p.group.position.y = h.y }
  }
}
function setArt(t0, t) { // each surface takes the artwork in turn
  surfaces.forEach((s, i) => {
    s.k = clamp((t - t0 - i * 0.16) / 0.45)
    const { top } = s.panel.userData
    top.material.opacity = s.k
  })
}
const C = (h) => new THREE.Color(h)
function setNight(n, t) {
  skyU.top.value.copy(C(0x5d79b8).lerp(C(0x050816), n)); skyU.mid.value.copy(C(0xe9a978).lerp(C(0x161230), n)); skyU.bot.value.copy(C(0x9a7a5a).lerp(C(0x05060b), n))
  scene.fog.color.copy(C(0xe9a978).lerp(C(0x161230), n)); scene.fog.density = lerp(0.0032, 0.011, n)
  sun.intensity = lerp(2.6, 0.08, n); hemi.intensity = lerp(0.9, 0.12, n)
  renderer.toneMappingExposure = lerp(1.0, 1.25, n)
  beams.forEach((b) => {
    const i = b.userData.i, sw = Math.sin(t * 0.9 + i * 0.7) * 0.55, tilt = 0.9 + Math.sin(t * 0.6 + i) * 0.25
    b.rotation.set(-tilt, 0, sw)
    b.material.opacity = 0.11 * n * (0.75 + 0.25 * Math.sin(t * 3 + i))
  })
  washes.forEach((w, i) => { w.intensity = 900 * n * (0.8 + 0.2 * Math.sin(t * 2 + i)) })
  crowdWash.intensity = 500 * n; ledGlow.intensity = 260 * n * (sLED.k)
}

// ── camera path ──
const V = (x, y, z) => new THREE.Vector3(x, y, z)
const KEYS = [
  { t: 0, p: V(0, 170, 4), g: V(0, 0, 2), f: 36 },
  { t: 11.0, p: V(0, 170, 4), g: V(0, 0, 2), f: 36 },
  { t: 14.2, p: V(60, 30, 64), g: V(0, 5, -14), f: 36 },
  { t: 20.8, p: V(36, 22, 70), g: V(0, 6, -18), f: 36 },
  { t: 22.4, p: V(16, 9.5, 36), g: V(0, 8.5, -25), f: 40 },
  { t: 27.4, p: V(9, 8.8, 33), g: V(0, 8.5, -25), f: 40 },
  { t: 29.4, p: V(-3, 1.75, 3.5), g: V(1, 8.5, -28), f: 52 },
  { t: 30.1, p: V(-2.6, 1.75, 3.3), g: V(1, 8.5, -28), f: 52 },
  { t: 32.2, p: V(-50, 44, 42), g: V(0, 2, -8), f: 36 },
  { t: 32.9, p: V(-48, 43, 44), g: V(0, 2, -8), f: 36 },
  { t: 35.0, p: V(0, 7.7, 18.2), g: V(0, 8.6, -28), f: 44 },
  { t: 44.0, p: V(2.2, 7.7, 18.2), g: V(0, 8.6, -28), f: 44 },
]
function camAt(t, keys = KEYS) {
  let i = 0; while (i < keys.length - 2 && t > keys[i + 1].t) i++
  const a = keys[i], b = keys[i + 1], k = ease((t - a.t) / (b.t - a.t))
  camera.position.lerpVectors(a.p, b.p, k)
  const g = new THREE.Vector3().lerpVectors(a.g, b.g, k)
  camera.fov = lerp(a.f, b.f, k); camera.updateProjectionMatrix(); camera.lookAt(g)
}

// ── UI ──
const KIT = [
  ['deck', 'Stage deck', '26 × 15 m · bricks: slab, box', '▭'], ['roof', 'Roof truss', '27 × 15 × 15 m · truss', '⌗'],
  ['led', 'LED wall', '16 × 8 m · screen panel', '▣'], ['array', 'Line array', 'speaker · 9 boxes', '▥'],
  ['tower', 'Banner tower', '6 × 14 m · truss + panel', '▯'], ['barrier', 'Barrier', 'per 2 m · panel', '┄'],
  ['foh', 'FOH tower', '5 × 5 m', '◫'], ['bar', 'Bar tent', '10 × 5 m · panel', '⌂'], ['crowd', 'People', 'mannequin · 6 poses', '☺'],
]
$('#kit').innerHTML = KIT.map(([k, n, s, g]) => `<div class="ki" data-k="${k}"><div class="gl">${g}</div><div class="nm">${n}<small>${s}</small></div><div class="ct">—</div></div>`).join('')
$('#plan').innerHTML = PLAN.map((p) => `<div class="pl ${p.brand ? 'brand' : ''}" data-k="${p.k}"><span class="d"></span>${p.label}</div>`).join('')
$('#surfs').innerHTML = surfaces.map((s) => `<div class="surf" data-k="${s.key}"><canvas width="108" height="68"></canvas><div class="nm">${s.name}<small>${s.size}</small></div><div class="st">empty</div></div>`).join('')
const CHECKS = ['Nothing floats', 'Nothing overlaps', 'People stand on the ground', 'Sightlines to the stage clear']
$('#checks').innerHTML = CHECKS.map((c) => `<div class="ck"><span class="m">·</span>${c}</div>`).join('')
const thumbOf = (el, draw) => { const c = el.getContext('2d'); draw(c, el.width, el.height) }
thumbOf($('#artThumb'), (c, w, h) => brandArt(c, w, h, 0))
thumbOf($('#ghostc'), (c, w, h) => brandArt(c, w, h, 0))
function surfThumb(s, on) {
  const el = document.querySelector(`.surf[data-k="${s.key}"] canvas`)
  thumbOf(el, (c, w, h) => { const sh = s.size.includes('14') ? [w * .35, h] : [w, h * (s.size.includes('32') ? .3 : .55)]; c.clearRect(0, 0, w, h); c.save(); c.translate((w - sh[0]) / 2, (h - sh[1]) / 2); on ? brandArt(c, sh[0], sh[1], 0) : placeholder(c, sh[0], sh[1], ''); c.restore() })
}
surfaces.forEach((s) => surfThumb(s, false))

const CAMS = [{ n: 'Crowd POV', t: 30.0, lens: '24 mm' }, { n: 'Drone', t: 32.8, lens: '50 mm' }, { n: 'Front of house', t: 35.3, lens: '35 mm' }]
$('#cams').innerHTML = CAMS.map((c, i) => `<div class="cam" data-i="${i}" style="display:none"><canvas width="428" height="240"></canvas><div>${c.n}<b>${c.lens}</b></div></div>`).join('') + '<div id="sendbtn" style="display:none">Send 3 views to Storyboard →</div>'

const PROMPT = 'Coca-Cola Summer Sound, main field. A stage for 20,000 with an LED wall, banner towers either side, a pit barrier, FOH and two bars. Golden hour.'
const LOG = [
  [5.6, 'Reading the brief · drafting a site plan'], [6.2, 'Site plan · 10 zones, 6 brand surfaces'],
  [11.2, 'Building from the plan · placing kit pieces'], [19.3, `<span class="ok">✓</span> Checks pass · 9 prefabs · ${people.count.toLocaleString()} people`],
  [20.8, 'Ready. Drop the client artwork on the set'], [25.0, 'Artwork fitted to 6 surfaces · one file'],
  [27.6, 'Camera · Crowd POV'], [30.4, 'Camera · Drone'], [33.0, 'Camera · Front of house'],
  [36.0, 'Night · 12 beams, haze, LED at full'], [40.3, '<span class="ok">✓</span> 3 views sent to Storyboard as shot references'],
]
const BUILD0 = 11.6 // build clock starts here (room time)
const ART0 = 24.9
function rectOf(sel) { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } }
let cursorKeys = null
function cursorPath() {
  const art = rectOf('#art'), sendk = rectOf('#sendk'), knob0 = rectOf('.track')
  const tr = document.querySelector('.track').getBoundingClientRect()
  const stage = { x: 300 + VP.w * 0.5, y: 58 + VP.h * 0.42 }
  return [
    { t: 0, x: 1000, y: 700 }, { t: 1.0, x: 960, y: 1010 }, { t: 5.0, x: 980, y: 1012 },
    { t: 5.35, x: sendk.x, y: sendk.y, click: 5.4 }, { t: 9.5, x: sendk.x + 40, y: sendk.y - 90 },
    { t: 21.0, x: 1400, y: 640 }, { t: 22.6, x: art.x - 40, y: art.y, click: 22.75 },
    { t: 24.6, x: stage.x, y: stage.y, drop: 24.8 }, { t: 26.8, x: stage.x + 160, y: stage.y + 260 },
    { t: 35.2, x: 1700, y: 620 }, { t: 35.9, x: tr.left + 2, y: tr.top + 3, click: 36.0 },
    { t: 38.4, x: tr.right - 2, y: tr.top + 3 }, { t: 39.2, x: tr.right - 30, y: tr.top + 60 },
    { t: 40.0, x: 0, y: 0, to: '#sendbtn', click: 40.15 }, { t: 44, x: 0, y: 0, to: '#sendbtn', dx: 30, dy: 70 },
  ]
}
function cursorAt(t) {
  const ks = cursorKeys
  const pos = (k) => { if (k.to) { const el = document.querySelector(k.to); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2 + (k.dx || 0), y: r.top + r.height / 2 + (k.dy || 0) } } return k }
  let i = 0; while (i < ks.length - 2 && t > ks[i + 1].t) i++
  const a = ks[i], b = ks[i + 1], k = ease((t - a.t) / (b.t - a.t)), A = pos(a), B = pos(b)
  return { x: lerp(A.x, B.x, k), y: lerp(A.y, B.y, k), clicks: ks.filter((q) => q.click).map((q) => q.click), drop: ks.find((q) => q.drop)?.drop }
}
const thumbsTaken = new Set()

function roomUI(t) {
  // prompt
  const typed = clamp((t - 1.2) / 3.8)
  const n = Math.round(PROMPT.length * typed)
  const sent = t > 5.45
  const pr = $('#prompt')
  if (!sent) { pr.className = n ? '' : 'ph'; pr.innerHTML = n ? PROMPT.slice(0, n) + '<span id="caret"></span>' : 'Describe the set, or drop a reference image…' }
  else if (t < 20.8) { pr.className = 'ph'; pr.textContent = 'Working on the set…' }
  else { pr.className = 'ph'; pr.textContent = 'Ask for a change: “move the bars closer”, “add a second LED”…' }
  $('#sendk').className = 'send' + (n > 10 && !sent ? ' hot' : '')
  // log
  let line = ''; for (const [lt, tx] of LOG) if (t >= lt) line = tx
  if (t > 11.6 && t < 19.3) {
    const b = t - BUILD0; const cur = [...pieces].reverse().find((p) => b >= p.t0)
    if (cur) line = `Placing ${cur.name.toLowerCase()}${cur.size ? ' · ' + cur.size : ''}`
    if (b > 4.0) line = `Placing people · ${Math.round(clamp((b - 4) / 2.7) * people.count).toLocaleString()} on the field`
    if (b > 6.9) line = 'Lights · sun at golden hour, haze ready'
  }
  $('#log').innerHTML = line
  // plan panel
  const pp = t - 6.0
  PLAN.forEach((p) => document.querySelector(`.pl[data-k="${p.k}"]`).classList.toggle('on', pp > p.t + 0.3))
  $('#plancount').textContent = pp > 0 ? `${PLAN.filter((p) => pp > p.t + 0.3).length} / 10` : ''
  // kit panel
  const b = t - BUILD0
  for (const [k] of KIT) {
    const el = document.querySelector(`.ki[data-k="${k}"]`)
    const ps = pieces.filter((p) => p.kitKey === k)
    const placed = k === 'crowd' ? (b > 4.0 ? Math.round(clamp((b - 4) / 2.7) * people.count) : 0) : ps.filter((p) => b >= p.t0).length
    const busy = k === 'crowd' ? b > 4 && b < 6.8 : ps.some((p) => b >= p.t0 && b < p.t0 + 0.9)
    el.classList.toggle('busy', busy); el.classList.toggle('used', placed > 0)
    el.querySelector('.ct').textContent = placed ? '×' + placed.toLocaleString() : '—'
  }
  // stats chip and view chip
  const planView = t < 11.2
  $('#viewchip').innerHTML = planView ? '<b>Plan</b> <span>· 3D</span>' : '<span>Plan ·</span> <b>3D</b>'
  const pcs = pieces.filter((p) => b >= p.t0).length
  $('#stats').innerHTML = `${pcs} pieces · ${(b > 4 ? Math.round(clamp((b - 4) / 2.7) * people.count) : 0).toLocaleString()} people · 0 Runway credits`
  // checks
  document.querySelectorAll('.ck').forEach((el, i) => { const on = t > 19.3 + i * 0.25; el.classList.toggle('on', on); el.querySelector('.m').textContent = on ? '✓' : '·' })
  // surfaces
  surfaces.forEach((s) => {
    const el = document.querySelector(`.surf[data-k="${s.key}"]`)
    const dragging = t > 22.75 && t < 24.8
    el.classList.toggle('lit', dragging || (s.k > 0 && s.k < 1))
    if (s.k > 0.5 && !el.classList.contains('done')) { el.classList.add('done'); surfThumb(s, true); el.querySelector('.st').textContent = 'fitted' }
  })
  $('#art').classList.toggle('lift', t > 22.6 && t < 24.9)
  // time of day knob
  const night = ease(seg(t, 36.0, 38.4))
  const tr = document.querySelector('.track')
  $('#knob').style.left = `${night * 100}%`
  // cameras
  CAMS.forEach((c, i) => {
    const el = document.querySelector(`.cam[data-i="${i}"]`)
    if (t >= c.t) {
      if (!thumbsTaken.has(i)) { thumbsTaken.add(i); const ctx = el.querySelector('canvas').getContext('2d'); const sh = glc.width * 240 / 428; ctx.drawImage(glc, 0, (glc.height - sh) / 2, glc.width, sh, 0, 0, 428, 240) }
      el.style.display = ''; const k = eout(seg(t, c.t, c.t + 0.4)); el.style.opacity = k; el.style.transform = `translateY(${(1 - k) * 14}px)`
    } else el.style.display = 'none'
  })
  const sb = $('#sendbtn'); sb.style.display = t > 38.9 ? '' : 'none'; sb.classList.toggle('hit', t > 40.15)
  // toast
  const to = $('#toast'); to.textContent = 'Saved camera'
  const camHit = CAMS.find((c) => t > c.t && t < c.t + 1.1)
  if (camHit) { to.textContent = `Saved camera · ${camHit.n}`; to.style.opacity = Math.min(seg(t, camHit.t, camHit.t + .2), 1 - seg(t, camHit.t + .8, camHit.t + 1.1)) } else to.style.opacity = 0
  // cursor, clicks, drag ghost
  const cu = cursorAt(t)
  $('#cursor').style.transform = `translate(${cu.x - 4}px, ${cu.y - 2}px)`
  const ring = $('#ring'); const lastClick = cu.clicks.filter((c) => t >= c).pop()
  if (lastClick !== undefined && t - lastClick < 0.45) { const k = (t - lastClick) / 0.45; ring.style.left = cu.x + 'px'; ring.style.top = cu.y + 'px'; ring.style.opacity = 1 - k; ring.style.transform = `scale(${0.5 + k})` } else ring.style.opacity = 0
  const g = $('#ghost')
  if (t > 22.75 && t < 24.95) { g.style.opacity = Math.min(1, seg(t, 22.75, 22.95)) * (1 - seg(t, 24.8, 24.95)); g.style.left = cu.x + 10 + 'px'; g.style.top = cu.y + 12 + 'px' } else g.style.opacity = 0
  // veil: the room opens and closes
  $('#veil').style.opacity = Math.max(1 - eout(seg(t, 0, 0.7)), ease(seg(t, 41.6, 42.4)))
}

// ── cards ──
const card = $('#card')
function cardLayout(html) {
  $('#room').style.display = 'none'; $('#cursor').style.display = 'none'; $('#ghost').style.display = 'none'; $('#ring').style.display = 'none'
  card.style.display = 'block'; card.innerHTML = ''; card.appendChild(glc)
  renderer.setSize(1920, 1080, false); camera.aspect = 1920 / 1080; camera.updateProjectionMatrix()
  card.insertAdjacentHTML('beforeend', html)
}
let mode = null
function enter(m) {
  if (m === mode) return
  mode = m
  if (m === 'title') cardLayout(`<div class="vign"></div><div class="vign2"></div><div class="ct1"><div class="k"><img src="${catUri}"> <span>PRESENTS</span></div><h1>Coca-Cola<br>Summer Sound</h1><p>Main stage previz · built in Napkin Studio's Set node, no generation credits</p><div class="hair"></div></div>`)
  if (m === 'end') cardLayout(`<div class="vign"></div><div class="ct2"><div><h1>Set</h1><h2>See the experience before it's built.</h2><div class="lk"><img src="${catUri}"> <span>×</span> <span>NAPKIN STUDIO</span></div></div></div>`)
}
const TITLE_KEYS = [{ t: 0, p: V(-20, 3.4, 24), g: V(-2, 9, -28), f: 40 }, { t: 6, p: V(-11, 4.2, 8), g: V(0, 9.5, -28), f: 40 }]
const END_KEYS = [{ t: 0, p: V(-70, 34, 50), g: V(0, 4, -12), f: 34 }, { t: 6, p: V(-40, 30, 74), g: V(0, 4, -12), f: 34 }]
function titleUI(t) {
  const el = card.querySelector('.ct1'); const k = eout(seg(t, 0.5, 1.6))
  el.style.opacity = k * (1 - seg(t, 4.3, 4.9)); el.style.transform = `translateY(${(1 - k) * 24}px)`
  card.querySelector('.hair').style.transform = `scaleX(${ease(seg(t, 1.1, 2.4))})`
  card.querySelector('.hair').style.width = '640px'
}
function endUI(t) {
  const el = card.querySelector('.ct2 > div'); const k = eout(seg(t, 0.4, 1.5))
  el.style.opacity = k; el.style.transform = `translateY(${(1 - k) * 20}px) scale(${0.98 + 0.02 * k})`
  card.querySelector('.lk').style.opacity = eout(seg(t, 1.3, 2.2))
}

// ── one frame ──
window.frame = (m, t) => {
  enter(m)
  if (m === 'room') {
    if (!cursorKeys) cursorKeys = cursorPath()
    const planP = t - 6.0
    const fade = t < 11.2 ? 1 : lerp(1, 0.0, seg(t, 12.5, 18.5))
    drawPlan(planP, fade); planMesh.visible = fade > 0.01
    setBuild(t - BUILD0)
    people.group.visible = t - BUILD0 > 4
    const night = ease(seg(t, 36.0, 38.4))
    people.update(t - BUILD0, night)
    setArt(ART0, t)
    if (sLED.k > 0) drawLED(t, night)
    setNight(night, t)
    camAt(t)
    renderer.render(scene, camera)
    roomUI(t)
  } else {
    drawPlan(-1, 0); planMesh.visible = false
    setBuild(99); people.group.visible = true; people.update(30 + t, 1)
    setArt(-99, 0); drawLED(t + 3, 1); setNight(1, t + 3)
    camAt(t, m === 'title' ? TITLE_KEYS : END_KEYS)
    renderer.render(scene, camera)
    if (m === 'title') titleUI(t); else endUI(t)
    $('#veil').style.opacity = m === 'title' ? Math.max(1 - seg(t, 0, 0.8), seg(t, 4.6, 5.0)) : (1 - seg(t, 0, 0.6))
  }
  return true
}
window.ready = true
