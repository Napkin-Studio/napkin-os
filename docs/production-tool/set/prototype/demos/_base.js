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

