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

// ── v2: linked refs, map underlay, hand moves, the Surface tool, "made for" and dressings ──
const PAL = {
  classic: { g1: '#F0262F', g2: '#B9101C', ink: '#fff', acc: '#fff', tag: '' },
  zero: { g1: '#1c1c1e', g2: '#050505', ink: '#fff', acc: '#F0262F', tag: 'ZERO' },
}
function bgGrad(ctx, w, h, pal) { const g = ctx.createLinearGradient(0, 0, 0, h); g.addColorStop(0, pal.g1); g.addColorStop(1, pal.g2); ctx.fillStyle = g; ctx.fillRect(0, 0, w, h) }
function portraitArt(ctx, w, h, pal, t = 0) {
  bgGrad(ctx, w, h, pal); bubbles(ctx, w, h, 11, t, 46)
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
  wordmark(ctx, w / 2, h * 0.2, w * 0.19, pal.ink)
  if (pal.tag) { ctx.fillStyle = pal.acc; ctx.font = `800 ${w * 0.16}px Geist`; ctx.letterSpacing = `${w * 0.02}px`; ctx.fillText(pal.tag, w / 2, h * 0.31) }
  ctx.fillStyle = pal.ink; ctx.font = `800 ${w * 0.215}px Geist`; ctx.letterSpacing = `${-w * 0.01}px`
  ctx.fillText('SUMMER', w / 2, h * 0.5); ctx.fillStyle = pal.tag ? pal.acc : pal.ink; ctx.fillText('SOUND', w / 2, h * 0.62)
  ctx.fillStyle = pal.ink; ctx.font = `600 ${w * 0.075}px "Geist Mono"`; ctx.letterSpacing = `${w * 0.012}px`; ctx.fillText('MAIN FIELD · 2027', w / 2, h * 0.73)
  ctx.fillRect(w * 0.3, h * 0.805, w * 0.4, Math.max(2, h * 0.003)); ctx.letterSpacing = '0px'; mockTag(ctx, w, h)
}
function wideArt(ctx, w, h, pal) {
  bgGrad(ctx, w, h, pal); bubbles(ctx, w, h, 13, 0, w / h > 4 ? 26 : 40)
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
  const n = Math.max(1, Math.round(w / h / 6))
  for (let i = 0; i < n; i++) {
    const cx = (w / n) * (i + 0.5)
    wordmark(ctx, cx - h * 1.3, h * 0.52, h * 0.5, pal.ink)
    ctx.fillStyle = pal.tag ? pal.acc : pal.ink; ctx.font = `700 ${h * 0.3}px "Geist Mono"`; ctx.letterSpacing = `${h * 0.03}px`
    ctx.fillText(pal.tag ? 'ZERO · SUMMER SOUND' : 'SUMMER SOUND', cx + h * 1.8, h * 0.53)
  }
  ctx.letterSpacing = '0px'; mockTag(ctx, w, h)
}
function genLED(ctx, w, h, pal, t) { // the new artwork made for the LED wall: wide, animated
  bgGrad(ctx, w, h, pal); bubbles(ctx, w, h, 17, t * 0.6, 60)
  ctx.textBaseline = 'middle'
  ctx.save(); ctx.translate(w * 0.3, h * 0.42); ctx.transform(1, 0, -0.18, 1, 0, 0); ctx.fillStyle = pal.ink; ctx.textAlign = 'center'; ctx.font = `800 ${h * 0.2}px Geist`; ctx.letterSpacing = `${-h * 0.009}px`; ctx.fillText('Coca-Cola', 0, 0); ctx.restore()
  ctx.textAlign = 'left'; ctx.letterSpacing = `${-h * 0.006}px`; ctx.font = `800 ${h * 0.16}px Geist`
  ctx.fillStyle = pal.ink; ctx.fillText('SUMMER', w * 0.56, h * 0.33); ctx.fillStyle = pal.tag ? pal.acc : pal.ink; ctx.fillText('SOUND', w * 0.56, h * 0.5)
  ctx.letterSpacing = `${h * 0.008}px`; ctx.fillStyle = pal.ink; ctx.font = `600 ${h * 0.045}px "Geist Mono"`; ctx.fillText(pal.tag ? 'ZERO · LIVE ON THE MAIN FIELD' : 'LIVE ON THE MAIN FIELD', w * 0.565, h * 0.64)
  ctx.letterSpacing = '0px'
  for (let i = 0; i < 64; i++) { // sound bars
    const v = 0.25 + 0.75 * Math.abs(Math.sin(t * 3.1 + i * 0.37) * Math.cos(t * 1.7 + i * 0.11))
    ctx.fillStyle = pal.tag ? (i % 2 ? pal.acc : '#ffffff') : 'rgba(255,255,255,.85)'; ctx.fillRect(w * 0.05 + i * (w * 0.9 / 64), h * 0.93 - v * h * 0.12, w * 0.9 / 64 - 4, v * h * 0.12)
  }
  mockTag(ctx, w, h)
}
function making(ctx, w, h, k) { // a surface waiting for artwork made for it
  ctx.save(); ctx.globalAlpha = 0.82; ctx.fillStyle = '#0b0b0d'; ctx.fillRect(0, 0, w, h)
  ctx.strokeStyle = 'rgba(198,21,102,.55)'; ctx.lineWidth = w / 60
  for (let x = -h; x < w + h; x += w / 14) { ctx.beginPath(); ctx.moveTo(x + k * w / 7, h); ctx.lineTo(x + h + k * w / 7, 0); ctx.stroke() }
  ctx.globalAlpha = 1; ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
  ctx.font = `600 ${h * 0.09}px "Geist Mono"`; ctx.fillText('MAKING · led_artwork', w / 2, h * 0.46)
  ctx.font = `500 ${h * 0.055}px "Geist Mono"`; ctx.fillStyle = '#d0d0d4'; ctx.fillText('2:1 · 1920 × 960 · made for LED wall', w / 2, h * 0.58)
  ctx.restore()
}
function mapArt(ctx, W, H) { // the venue's site plan: a light drawing someone linked (mock)
  ctx.fillStyle = '#f2efe6'; ctx.fillRect(0, 0, W, H)
  ctx.strokeStyle = 'rgba(60,70,90,.08)'; ctx.lineWidth = 2
  for (let x = 0; x < W; x += 64) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke() }
  for (let y = 0; y < H; y += 64) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke() }
  const r = K.rng(31)
  ctx.fillStyle = 'rgba(80,120,70,.35)'
  for (let i = 0; i < 130; i++) { const x = r() * W, y = r() * H; const fx = (x / PS) - PW / 2, fz = (y / PS) - PD / 2; if (Math.abs(fx) < 61 && Math.abs(fz) < 46) continue; ctx.beginPath(); ctx.arc(x, y, 14 + r() * 18, 0, 7); ctx.fill() }
  ctx.strokeStyle = '#2b3240'; ctx.lineWidth = 8; ctx.setLineDash([])
  ctx.strokeRect(px(-60), pz(-45), px(60) - px(-60), pz(45) - pz(-45))
  ctx.lineWidth = 5; ctx.setLineDash([24, 14]); ctx.beginPath(); ctx.moveTo(px(-64), pz(40)); ctx.bezierCurveTo(px(-20), pz(52), px(20), pz(30), px(64), pz(44)); ctx.stroke(); ctx.setLineDash([])
  ctx.fillStyle = 'rgba(43,50,64,.12)'; ctx.fillRect(px(46), pz(-47), px(64) - px(46), pz(-28) - pz(-47))
  ctx.fillStyle = '#2b3240'; ctx.font = '600 30px "Geist Mono"'; ctx.textAlign = 'left'
  ctx.fillText('CAR PARK', px(47), pz(-36)); ctx.fillText('MAIN GATE', px(-8), pz(47.4)); ctx.fillText('SERVICE ROAD', px(-62), pz(-46.5))
  ctx.fillRect(px(-2), pz(44.3), px(2) - px(-2), 16)
  ctx.font = '700 34px Geist'; ctx.fillText('PARKLANDS · MAIN FIELD · SITE PLAN 1:1000', px(-62), pz(48))
  ctx.font = '500 24px "Geist Mono"'; ctx.fillText('MOCK DRAWING', px(46), pz(48))
}
function woodArt(ctx, W, H) { // a seamless deck texture (linked as deck_texture)
  const r = K.rng(41); const rows = 8, rh = H / rows
  for (let i = 0; i < rows; i++) {
    const base = 52 + r() * 22
    ctx.fillStyle = `rgb(${base + 34},${base + 18},${base})`; ctx.fillRect(0, i * rh, W, rh)
    for (let k = 0; k < 40; k++) { ctx.fillStyle = `rgba(0,0,0,${0.04 + r() * 0.08})`; const y = i * rh + r() * rh; ctx.fillRect(0, y, W, 1 + r() * 2) }
    const joint = r() * W; ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fillRect(joint, i * rh, 3, rh); ctx.fillRect((joint + W / 2) % W, i * rh, 3, rh)
    ctx.fillStyle = 'rgba(0,0,0,.6)'; ctx.fillRect(0, i * rh, W, 3)
  }
}

// ── build the set from the kit ──
const pieces = []
function place(p, x, y, z, ry, t0, kitKey, drop = 0) {
  p.group.position.set(x, y, z); p.group.rotation.y = ry || 0
  p.group.userData.home = { x, y, z }
  pieces.push({ ...p, t0, kitKey, drop }); scene.add(p.group); return p
}
const deck = place(K.stageDeck(), 0, 0, STAGE_Z, 0, 0.0, 'deck')
const roof = place(K.roofSystem(), 0, 0, STAGE_Z, 0, 0.6, 'roof')
const led = place(K.ledWall(null), 0, 7.2, STAGE_Z - 6.4, 0, 1.3, 'led')
place(K.lineArray(), -11.6, 13.6, STAGE_Z + 7.2, 0, 1.8, 'array', 3)
place(K.lineArray(), 11.6, 13.6, STAGE_Z + 7.2, 0, 1.9, 'array', 3)
const towers = [-19, 19].map((x, i) => place(K.bannerTower(null), x, 0, -26, x < 0 ? 0.12 : -0.12, 2.3 + i * 0.12, 'tower'))
const bar = place(K.barrier(32, null), 0, 0, -19.5, 0, 2.9, 'barrier')
place(K.fohTower(), 0, 0, 16, Math.PI, 3.3, 'foh')
const bars = [[-44, 1], [44, -1]].map(([x, s], i) => place(K.barTent(null), x, 0, 4, s * Math.PI / 2, 3.6 + i * 0.12, 'bar'))

// deck texture: linked as deck_texture, tiled in metres
const woodT = canvasTex(512, 512, woodArt); woodT.wrapS = woodT.wrapT = THREE.RepeatWrapping; woodT.center.set(0.5, 0.5)
deck.top.material.map = woodT; deck.top.material.needsUpdate = true
function setDeck(tile, rot) { woodT.repeat.set(26 / tile, 15 / tile); woodT.rotation = rot }

// surfaces: one canvas each, painted from the state at time t
const surfaces = []
function surf(key, name, size, panel, w, h, kind) {
  const tex = canvasTex(w, h, () => {})
  const { base, top } = panel.userData
  top.visible = false
  base.material.map = tex; if (base.material.emissiveMap !== undefined) base.material.emissiveMap = tex
  base.material.needsUpdate = true
  const s = { key, name, size, panel, tex, w, h, kind, last: '' }; surfaces.push(s); return s
}
const sLED = surf('led', 'LED wall', '16 × 8 m', led.panel, 1024, 512, 'led')
towers.forEach((tw, i) => surf('tower' + i, `Banner tower ${i ? 'R' : 'L'}`, '6 × 14 m', tw.panel, 384, 896, 'portrait'))
surf('barrier', 'Pit barrier wrap', '32 × 1 m', bar.panel, 2560, 80, 'wide')
bars.forEach((b, i) => surf('bar' + i, `Bar ${i + 1} front`, '9 × 1.6 m', b.panel, 900, 160, 'wide'))
const ledFull = document.createElement('canvas'); ledFull.width = 1024; ledFull.height = Math.round(1024 * 14 / 6)
function paintSurface(s, st) {
  const key = `${st.art.toFixed(2)}|${st.zero.toFixed(2)}`
  if (s.kind !== 'led' && key === s.last) return
  s.last = key
  const c = s.tex.userData.canvas.getContext('2d'), w = s.w, h = s.h
  const art = (ctx, pal) => {
    if (s.kind === 'portrait') portraitArt(ctx, w, h, pal)
    else if (s.kind === 'wide') wideArt(ctx, w, h, pal)
    else { // LED: the 6:14 banner, Fill-cropped with its offset, until led_artwork arrives
      if (st.gen < 1) { const f = ledFull.getContext('2d'); portraitArt(f, ledFull.width, ledFull.height, pal, st.t * 0.3); const top = st.off * (ledFull.height - h); ctx.drawImage(ledFull, 0, top, w, h, 0, 0, w, h) }
      if (st.gen > 0) { ctx.save(); ctx.globalAlpha = st.gen; genLED(ctx, w, h, pal, st.t); ctx.restore() }
    }
  }
  placeholder(c, w, h, s.kind === 'led' ? 'LED 16 × 8 m' : s.size)
  if (st.art > 0) {
    c.save(); c.globalAlpha = st.art; art(c, PAL.classic); c.restore()
    if (st.zero > 0) { c.save(); c.globalAlpha = st.art * st.zero; art(c, PAL.zero); c.restore() }
  }
  if (s.kind === 'led' && st.making > 0) { c.save(); c.globalAlpha = st.making; making(c, w, h, st.t); c.restore() }
  s.tex.needsUpdate = true
}

// the site map underlay: linked as parkland_map, scaled by two points, turned north up
const mapT = canvasTex(PW * PS, PD * PS, mapArt)
const mapM = new THREE.MeshBasicMaterial({ map: mapT, transparent: true, opacity: 0, depthWrite: false })
const mapMesh = new THREE.Mesh(new THREE.PlaneGeometry(PW, PD), mapM); mapMesh.rotation.x = -Math.PI / 2; mapMesh.position.y = 0.035; mapMesh.renderOrder = 0
const mapG = new THREE.Group(); mapG.add(mapMesh); scene.add(mapG)
const WRONG = { s: 0.62, a: 0.16 }
function mapTo(x, z) { const a = mapG.rotation.y, s = mapG.scale.x; return new THREE.Vector3(s * (x * Math.cos(a) + z * Math.sin(a)), 0.05, s * (-x * Math.sin(a) + z * Math.cos(a))) }

// crowd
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

// night rig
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

// selection box for hand moves
const selBox = new THREE.Box3Helper(new THREE.Box3(), 0xC61566); selBox.visible = false; scene.add(selBox)

function setBuild(b) {
  for (const p of pieces) {
    const k = clamp((b - p.t0) / 0.9), y = back(k)
    p.group.visible = k > 0
    const h = p.group.userData.home
    if (p.drop) { p.group.scale.set(1, 1, 1); p.group.position.y = h.y + (1 - eout(k)) * 14 }
    else { p.group.scale.set(1, Math.max(0.001, y), 1); p.group.position.y = h.y }
  }
}
const C = (h) => new THREE.Color(h)
function setNight(n, t, ledOn = 1) {
  skyU.top.value.copy(C(0x5d79b8).lerp(C(0x050816), n)); skyU.mid.value.copy(C(0xe9a978).lerp(C(0x161230), n)); skyU.bot.value.copy(C(0x9a7a5a).lerp(C(0x05060b), n))
  scene.fog.color.copy(C(0xe9a978).lerp(C(0x161230), n)); scene.fog.density = lerp(0.0032, 0.011, n)
  sun.intensity = lerp(2.6, 0.08, n); hemi.intensity = lerp(0.9, 0.12, n)
  renderer.toneMappingExposure = lerp(1.0, 1.25, n)
  beams.forEach((b) => {
    const i = b.userData.i, sw = Math.sin(t * 0.9 + i * 0.7) * 0.55, tilt = 0.9 + Math.sin(t * 0.6 + i) * 0.25
    b.rotation.set(-tilt, 0, sw); b.material.opacity = 0.11 * n * (0.75 + 0.25 * Math.sin(t * 3 + i))
  })
  washes.forEach((w, i) => { w.intensity = 900 * n * (0.8 + 0.2 * Math.sin(t * 2 + i)) })
  crowdWash.intensity = 500 * n; ledGlow.intensity = 260 * n * ledOn
}

// ── camera path ──
const V = (x, y, z) => new THREE.Vector3(x, y, z)
const KEYS = [
  { t: 0, p: V(0, 170, 4), g: V(0, 0, 2), f: 36 }, { t: 13.2, p: V(0, 170, 4), g: V(0, 0, 2), f: 36 },
  { t: 16.4, p: V(60, 30, 64), g: V(0, 5, -14), f: 36 }, { t: 21.6, p: V(40, 24, 70), g: V(0, 6, -18), f: 36 },
  { t: 22.9, p: V(74, 46, 60), g: V(26, 0, 10), f: 36 }, { t: 29.4, p: V(71, 45, 63), g: V(26, 0, 10), f: 36 },
  { t: 30.9, p: V(7, 9.5, 31), g: V(0, 8, -25), f: 40 }, { t: 46.3, p: V(5, 9.3, 30), g: V(0, 8, -25), f: 40 },
  { t: 48.4, p: V(-3, 1.75, 3.5), g: V(1, 8.5, -28), f: 52 }, { t: 49.1, p: V(-2.6, 1.75, 3.3), g: V(1, 8.5, -28), f: 52 },
  { t: 51.1, p: V(-50, 44, 42), g: V(0, 2, -8), f: 36 }, { t: 51.7, p: V(-48, 43, 44), g: V(0, 2, -8), f: 36 },
  { t: 53.7, p: V(0, 7.7, 18.2), g: V(0, 8.6, -28), f: 44 }, { t: 62, p: V(2.2, 7.7, 18.2), g: V(0, 8.6, -28), f: 44 },
]
function camAt(t, keys = KEYS) {
  let i = 0; while (i < keys.length - 2 && t > keys[i + 1].t) i++
  const a = keys[i], b = keys[i + 1], k = ease((t - a.t) / (b.t - a.t))
  camera.position.lerpVectors(a.p, b.p, k)
  const g = new THREE.Vector3().lerpVectors(a.g, b.g, k)
  camera.fov = lerp(a.f, b.f, k); camera.updateProjectionMatrix(); camera.lookAt(g); camera.updateMatrixWorld()
}
function scr(v) { const p = v.clone().project(camera); return { x: (p.x + 1) / 2 * VP.w, y: (1 - p.y) / 2 * VP.h } } // viewport px
const VX = 300, VY = 58 // the viewport's place on the page

// ── UI ──
const KIT = [
  ['deck', 'Stage deck', '26 × 15 m', '▭'], ['roof', 'Roof truss', '27 × 15 × 15 m', '⌗'], ['led', 'LED wall', '16 × 8 m', '▣'], ['array', 'Line array', '9 boxes', '▥'],
  ['tower', 'Banner tower', '6 × 14 m', '▯'], ['barrier', 'Barrier', 'per 2 m', '┄'], ['foh', 'FOH tower', '5 × 5 m', '◫'], ['bar', 'Bar tent', '10 × 5 m', '⌂'], ['crowd', 'People', '6 poses', '☺'],
]
$('#kit').innerHTML = KIT.map(([k, n, s, g]) => `<div class="ki" data-k="${k}"><div class="gl">${g}</div><div class="nm">${n}<small>${s}</small></div><div class="ct">—</div></div>`).join('')
$('#plan').innerHTML = PLAN.map((p) => `<div class="pl ${p.brand ? 'brand' : ''}" data-k="${p.k}"><span class="d"></span>${p.label}</div>`).join('')
const LINKED = [['parkland_map', 'Site map', 'map'], ['deck_texture', 'Texture', 'wood'], ['coke_banner', 'Artwork', 'banner']]
$('#linked').innerHTML = LINKED.map(([n, r, k]) => `<div class="lk" data-k="${k}"><canvas width="80" height="60"></canvas><div class="nm">${n}<small id="use_${k}">linked</small></div><span class="role">${r}</span></div>`).join('')
const thumb = (el, draw) => { const c = el.getContext('2d'); draw(c, el.width, el.height) }
thumb(document.querySelector('.lk[data-k=map] canvas'), (c, w, h) => c.drawImage(mapT.userData.canvas, 0, 0, w, h))
thumb(document.querySelector('.lk[data-k=wood] canvas'), (c, w, h) => c.drawImage(woodT.userData.canvas, 0, 0, w, h))
thumb(document.querySelector('.lk[data-k=banner] canvas'), (c, w, h) => { c.fillStyle = '#111'; c.fillRect(0, 0, w, h); const t = document.createElement('canvas'); t.width = 120; t.height = 280; portraitArt(t.getContext('2d'), 120, 280, PAL.classic); c.drawImage(t, w / 2 - 13, 0, 26, 60) })
$('#surfs').innerHTML = surfaces.map((s) => `<div class="surf" data-k="${s.key}"><canvas width="88" height="56"></canvas><div class="nm">${s.name}<small>${s.size}</small></div><div class="st">empty</div></div>`).join('')
const CHECKS = ['Nothing floats', 'Nothing overlaps', 'People on the ground', 'Sightlines clear']
$('#checks').innerHTML = CHECKS.map((c) => `<div class="ck"><span class="m">·</span>${c}</div>`).join('')
const CAMS = [{ n: 'Crowd POV', t: 49.0, lens: '24 mm' }, { n: 'Drone', t: 51.6, lens: '50 mm' }, { n: 'Front of house', t: 54.1, lens: '35 mm' }]
$('#cams').innerHTML = CAMS.map((c, i) => `<div class="cam" data-i="${i}" style="display:none"><canvas width="428" height="240"></canvas><div>${c.n}<b>${c.lens}</b></div></div>`).join('') + '<div id="sendbtn" style="display:none">Send 3 views to Storyboard →</div>'

const PROMPT = 'Summer Sound main stage on this site. 20,000 capacity, LED wall, banner towers either side, a pit barrier, FOH and two bars. Golden hour.'
const LOG = [
  [0.8, 'parkland_map is a site map · drag a line you know the length of'], [5.6, '<span class="ok">✓</span> Scaled to 120 m · turned north up'],
  [9.0, 'Tracing the site plan on parkland_map'], [13.6, 'Building on the plan · deck_texture on stage.deck, 2 m tiles'],
  [19.2, 'coke_banner → banner towers (6:14 fits) · Fill on the others'], [21.0, '<span class="ok">✓</span> Checks pass · 9 prefabs · ' + people.count.toLocaleString() + ' people'],
  [22.6, 'Select tool · drag anything'], [27.3, 'You moved Bar 2 · pinned, Claude builds around it'],
  [30.5, 'Surface tool · click a surface to change what is on it'], [37.5, 'led_artwork made on the canvas, sized 2:1 for the LED wall'],
  [40.4, '<span class="ok">✓</span> led_artwork v1 kept · the LED wall took it'], [42.7, 'Dressing · Zero, 6 surfaces'], [45.3, 'Dressing · Classic'],
  [47.0, 'Camera · Crowd POV'], [49.8, 'Camera · Drone'], [52.4, 'Camera · Front of house'],
  [54.6, 'Night · 12 beams, haze, LED at full'], [58.5, '<span class="ok">✓</span> 3 views sent to Storyboard as shot references'],
]
const BUILD0 = 13.8, ART0 = 19.2
const thumbsTaken = new Set()

// time-driven state
const bar2 = bars[1].group
const BARPATH = [{ t: 24.0, x: 44, z: 4 }, { t: 25.4, x: 31, z: 17 }, { t: 26.0, x: 31, z: 17 }, { t: 27.0, x: 37, z: 27 }]
function bar2At(t) {
  if (t <= BARPATH[0].t) return BARPATH[0]
  let i = 0; while (i < BARPATH.length - 2 && t > BARPATH[i + 1].t) i++
  const a = BARPATH[i], b = BARPATH[i + 1], k = ease((t - a.t) / (b.t - a.t)); return { x: lerp(a.x, b.x, k), z: lerp(a.z, b.z, k) }
}
const overlaps = (p) => p.x - 2.5 < 30 && p.z > -17.5 && p.z - 5 < 30
const tool = (t) => t >= 30.4 && t < 46.3 ? 'surface' : t >= 22.6 && t < 30.4 ? 'select' : t < 5.6 ? 'measure' : 'select'
const ledOff = (t) => lerp(0.02, 0.13, ease(seg(t, 32.4, 33.8)))
const deckTile = (t) => lerp(2, 1, ease(seg(t, 34.9, 35.9)))
const deckRot = (t) => t > 36.15 ? Math.PI / 2 : 0
const genK = (t) => ease(seg(t, 40.3, 41.0))
const makingK = (t) => Math.min(seg(t, 37.5, 37.8), 1 - seg(t, 40.3, 40.7))
const zeroK = (t) => ease(seg(t, 42.7, 43.6)) * (1 - ease(seg(t, 45.3, 46.0)))
const selected = (t) => t >= 23.6 && t < 29.8 ? 'bar' : t >= 31.8 && t < 34.5 ? 'led' : t >= 34.5 && t < 36.8 ? 'deck' : t >= 36.8 && t < 41.8 ? 'led' : null

const UIC = {}
function uiPos(sel) { const e = document.querySelector(sel); if (e) { const r = e.getBoundingClientRect(); UIC[sel] = { x: r.left + r.width / 2, y: r.top + r.height / 2 } } return UIC[sel] || { x: 1750, y: 420 } }
function curKeys() {
  const P1 = () => { const p = scr(mapTo(-60, 45)); return { x: VX + p.x, y: VY + p.y } }
  const P2 = () => { const p = scr(mapTo(60, 45)); return { x: VX + p.x, y: VY + p.y } }
  const bar = () => { const b = bar2At(T); const p = scr(V(b.x, 3, b.z)); return { x: VX + p.x, y: VY + p.y } }
  const ledP = () => { const p = scr(V(0, 9.2, STAGE_Z - 6.3)); return { x: VX + p.x, y: VY + p.y } }
  const ledD = () => { const p = scr(V(0, lerp(9.2, 7.4, ease(seg(T, 32.4, 33.8))), STAGE_Z - 6.3)); return { x: VX + p.x, y: VY + p.y } }
  const deckP = () => { const p = scr(V(-7, 2, STAGE_Z + 4)); return { x: VX + p.x, y: VY + p.y } }
  const at = (sel, dx = 0, dy = 0) => () => { const p = uiPos(sel); return { x: p.x + dx, y: p.y + dy } }
  const slider = () => { const r = document.querySelector('#sel .slider')?.getBoundingClientRect(); if (!r) return { x: 1700, y: 300 }; const v = (deckTile(T) - 0.5) / 2.5; return { x: r.left + v * r.width, y: r.top + 2 } }
  return [
    { t: 0, p: { x: 1000, y: 700 } }, { t: 1.6, p: P1 }, { t: 1.9, p: P1, click: 1.9 }, { t: 3.3, p: P2 }, { t: 3.5, p: P2 }, { t: 4.4, p: P2, click: 4.4 },
    { t: 5.6, p: { x: 960, y: 1010 } }, { t: 8.6, p: { x: 990, y: 1012 } }, { t: 8.85, p: at('#sendk'), click: 8.9 }, { t: 13, p: at('#sendk', 50, -90) },
    { t: 22.0, p: { x: 1300, y: 520 } }, { t: 23.5, p: bar, click: 23.6 }, { t: 24.0, p: bar }, { t: 27.0, p: bar }, { t: 27.1, p: bar, click: 27.1 }, { t: 29.6, p: { x: 1250, y: 400 } },
    { t: 30.3, p: at('.tl[data-k=surface]'), click: 30.4 }, { t: 31.6, p: ledP, click: 31.8 }, { t: 32.4, p: ledP }, { t: 33.8, p: ledD }, { t: 34.3, p: deckP, click: 34.5 },
    { t: 34.85, p: slider }, { t: 35.95, p: slider }, { t: 36.1, p: at('#rot90'), click: 36.15 }, { t: 36.7, p: ledP, click: 36.8 },
    { t: 37.35, p: at('#makebtn'), click: 37.45 }, { t: 41.8, p: at('#makebtn', 20, 60) },
    { t: 42.5, p: at('.dr[data-k=zero]'), click: 42.6 }, { t: 45.0, p: at('.dr[data-k=classic]'), click: 45.2 }, { t: 46.3, p: { x: 1450, y: 700 } },
    { t: 54.4, p: at('.track', -140, 3), click: 54.5 }, { t: 57.0, p: at('.track', 140, 3) }, { t: 57.6, p: at('.track', 100, 60) },
    { t: 58.3, p: at('#sendbtn'), click: 58.4 }, { t: 62, p: at('#sendbtn', 30, 70) },
  ]
}
let CK = null, T = 0
function cursorAt(t) {
  const ks = CK
  const pos = (k) => typeof k.p === 'function' ? k.p() : k.p
  let i = 0; while (i < ks.length - 2 && t > ks[i + 1].t) i++
  const a = ks[i], b = ks[i + 1], k = ease((t - a.t) / (b.t - a.t)), A = pos(a), B = pos(b)
  return { x: lerp(A.x, B.x, k), y: lerp(A.y, B.y, k), clicks: ks.filter((q) => q.click).map((q) => q.click) }
}

function selPanel(t) {
  const el = $('#sel'); const s = selected(t)
  if (!s) { el.innerHTML = '<div class="empty">Click anything in the set to see what it is and change it. Select moves things; Surface changes what is on them.</div>'; return }
  if (s === 'bar') {
    const b = bar2At(t), bad = t > 24 && t < 27.05 && overlaps(b), moved = t >= 27.1
    el.innerHTML = `<div class="t">Bar 2 <span>BAR TENT · PREFAB</span></div>
      <div class="r">Size<b>10 × 5 m</b></div><div class="r">Position<b>x ${b.x.toFixed(1)} · z ${b.z.toFixed(1)} m</b></div>
      <div class="r">Front surface<b>coke_banner · Fill</b></div><div class="r">Placed by<b>${moved ? 'Claude → moved by you' : 'Claude'}</b></div>
      <div class="r">Pinned<b>${moved ? 'yes' : 'no'}</b></div>${bad ? '<div class="warn">Overlaps the crowd zone</div>' : ''}`
    return
  }
  if (s === 'deck') {
    const tile = deckTile(t), v = (tile - 0.5) / 2.5
    el.innerHTML = `<div class="t">Stage deck · top <span>SURFACE · TEXTURE</span></div>
      <div class="r">On it<b>deck_texture</b></div><div class="r">Tile size<b>${tile.toFixed(1)} m</b></div>
      <div class="slider"><i style="left:${v * 100}%"></i></div>
      <div class="r">Rotation<b>${deckRot(t) ? '90°' : '0°'}</b></div>
      <div class="seg"><span class="${deckRot(t) ? '' : 'on'}">0°</span><span id="rot90" class="${deckRot(t) ? 'on' : ''}">90°</span><span>Tint</span><span>Gloss</span></div>`
    return
  }
  const mk = t >= 37.5, kept = t >= 40.3, prog = clamp((t - 37.6) / 2.6)
  el.innerHTML = `<div class="t">LED wall <span>SURFACE · ARTWORK</span></div>
    <div class="r">Size<b>16 × 8 m · 1920 × 960 px</b></div><div class="r">On it<b>${kept ? 'led_artwork v1' : 'coke_banner (6:14)'}</b></div>
    <div class="seg"><span>Fit</span><span class="on">Fill</span><span>Tile</span><span>Custom</span></div>
    ${kept ? '<div class="warn" style="color:#4fbf86">Made for this surface · 2:1 · sharp at 1920 px</div>' : '<div class="warn">6:14 artwork on a 2:1 wall · Fill crops it, drag to move</div>'}
    ${mk ? `<div class="mk"><canvas id="mkc" width="128" height="64"></canvas><div><b>led_artwork</b>${kept ? 'v1 kept on the canvas' : 'on the canvas · making'}<div class="bar2"><i style="width:${(kept ? 1 : prog) * 100}%"></i></div></div></div>` : `<div class="btn ${t > 37.45 ? 'hit' : ''}" id="makebtn">Make for this…</div>`}`
  if (mk) { const c = $('#mkc').getContext('2d'); if (kept) genLED(c, 128, 64, PAL.classic, t); else { c.fillStyle = '#111'; c.fillRect(0, 0, 128, 64); making(c, 128, 64, t) } }
}

function overlay(t) {
  const svg = $('#ovsvg'); let html = ''; const tags = []
  // two-point scale on the map
  if (t > 1.9 && t < 6.2) {
    const a = scr(mapTo(-60, 45)); const end = t < 3.4 ? (() => { const c = cursorAt(t); return { x: c.x - VX, y: c.y - VY } })() : scr(mapTo(60, 45))
    const op = 1 - seg(t, 5.7, 6.2)
    html += `<g opacity="${op}"><line x1="${a.x}" y1="${a.y}" x2="${end.x}" y2="${end.y}" stroke="#fff" stroke-width="3"/><circle cx="${a.x}" cy="${a.y}" r="7" fill="#C61566" stroke="#fff" stroke-width="2"/>${t > 3.4 ? `<circle cx="${end.x}" cy="${end.y}" r="7" fill="#C61566" stroke="#fff" stroke-width="2"/>` : ''}</g>`
    if (t > 3.5) { const m = { x: (a.x + end.x) / 2, y: (a.y + end.y) / 2 }; const n = Math.round(clamp((t - 3.6) / 0.6) * 5); const txt = '120 m'.slice(0, n); tags.push(`<div id="scalebox" style="left:${m.x}px;top:${m.y}px;opacity:${op}">This line = ${txt}${t < 4.4 ? '▏' : ''}</div>`) }
  }
  // bar 2 while selected
  const sel = selected(t)
  if (sel === 'bar') {
    const b = bar2At(t), bad = t > 24 && t < 27.05 && overlaps(b), p = scr(V(b.x, 7.2, b.z))
    tags.push(`<div class="tag3 ${bad ? 'bad' : ''}" style="left:${p.x}px;top:${p.y}px">${bad ? 'Overlaps crowd zone' : t >= 27.1 ? 'Bar 2 · pinned · moved by you' : t > 24 ? `x ${b.x.toFixed(1)} · z ${b.z.toFixed(1)} m` : 'Bar 2 · Bar tent'}</div>`)
  }
  // surfaces while selected: the LED's frame with handles, the deck's outline
  if (sel === 'led') {
    const cs = [[-8, 11.2], [8, 11.2], [8, 3.2], [-8, 3.2]].map(([x, y]) => scr(V(x, y, STAGE_Z - 6.3)))
    html += `<polygon points="${cs.map((p) => p.x + ',' + p.y).join(' ')}" fill="none" stroke="#C61566" stroke-width="2.5"/>` + cs.map((p) => `<rect x="${p.x - 6}" y="${p.y - 6}" width="12" height="12" fill="#fff" stroke="#C61566" stroke-width="2"/>`).join('')
    const c = scr(V(0, 7.2, STAGE_Z - 6.3)); if (t < 37.5) html += `<g transform="translate(${c.x},${c.y})" opacity=".9"><circle r="16" fill="rgba(0,0,0,.6)" stroke="#fff" stroke-width="1.5"/><path d="M0-9v18M-9 0h18M0-9l-3 3M0-9l3 3M0 9l-3-3M0 9l3-3" stroke="#fff" stroke-width="1.6" fill="none"/></g>`
    const tp = scr(V(0, 11.6, STAGE_Z - 6.3)); tags.push(`<div class="tag3" style="left:${tp.x}px;top:${tp.y}px">LED wall · ${t >= 40.3 ? 'led_artwork v1' : t >= 37.5 ? 'making led_artwork' : 'coke_banner · Fill'}</div>`)
  }
  if (sel === 'deck') {
    const cs = [[-13, -7.5], [13, -7.5], [13, 7.5], [-13, 7.5]].map(([x, z]) => scr(V(x, 2.02, STAGE_Z + z)))
    html += `<polygon points="${cs.map((p) => p.x + ',' + p.y).join(' ')}" fill="rgba(198,21,102,.08)" stroke="#C61566" stroke-width="2.5"/>`
    const tp = scr(V(-7, 2.4, STAGE_Z + 6)); tags.push(`<div class="tag3" style="left:${tp.x}px;top:${tp.y}px">stage.deck · deck_texture · ${deckTile(t).toFixed(1)} m</div>`)
  }
  svg.innerHTML = html
  document.querySelectorAll('#ov .tag3, #scalebox').forEach((e) => e.remove())
  $('#ov').insertAdjacentHTML('beforeend', tags.join(''))
}

function roomUI(t) {
  const typed = clamp((t - 5.8) / 2.8), n = Math.round(PROMPT.length * typed), sent = t > 8.95, pr = $('#prompt')
  if (!sent) { pr.className = n ? '' : 'ph'; pr.innerHTML = n ? PROMPT.slice(0, n) + '<span id="caret"></span>' : 'Describe the set, or link a map, texture or artwork…' }
  else if (t < 21) { pr.className = 'ph'; pr.textContent = 'Working on the set…' }
  else { pr.className = 'ph'; pr.textContent = 'Ask for a change: “move the bars closer to the gate”…' }
  $('#sendk').className = 'send' + (n > 10 && !sent ? ' hot' : '')
  let line = ''; for (const [lt, tx] of LOG) if (t >= lt) line = tx
  if (t > 14.6 && t < 19.2) {
    const b = t - BUILD0; const cur = [...pieces].reverse().find((p) => b >= p.t0)
    if (cur) line = `Placing ${cur.name.toLowerCase()}${cur.size ? ' · ' + cur.size : ''}`
    if (b > 4.0) line = `Placing people · ${Math.round(clamp((b - 4) / 2.7) * people.count).toLocaleString()} on the field`
  }
  $('#log').innerHTML = line
  const pp = t - 9.2
  PLAN.forEach((p) => document.querySelector(`.pl[data-k="${p.k}"]`).classList.toggle('on', pp > p.t + 0.3))
  $('#plancount').textContent = pp > 0 ? `${PLAN.filter((p) => pp > p.t + 0.3).length} / 10` : ''
  const b = t - BUILD0
  for (const [k] of KIT) {
    const el = document.querySelector(`.ki[data-k="${k}"]`), ps = pieces.filter((p) => p.kitKey === k)
    const placed = k === 'crowd' ? (b > 4.0 ? Math.round(clamp((b - 4) / 2.7) * people.count) : 0) : ps.filter((p) => b >= p.t0).length
    el.classList.toggle('busy', k === 'crowd' ? b > 4 && b < 6.8 : ps.some((p) => b >= p.t0 && b < p.t0 + 0.9)); el.classList.toggle('used', placed > 0)
    el.querySelector('.ct').textContent = placed ? '×' + placed.toLocaleString() : '—'
  }
  $('#use_map').textContent = t < 5.6 ? 'underlay · not to scale' : 'underlay · 120 m · north up'
  $('#use_wood').textContent = t < BUILD0 ? 'waiting for a surface' : `stage.deck · ${deckTile(t).toFixed(1)} m tiles`
  $('#use_banner').textContent = t < ART0 ? 'waiting for surfaces' : t >= 40.3 ? '5 surfaces' : '6 surfaces'
  document.querySelectorAll('.lk').forEach((el) => { el.style.background = '' })
  if (t < 5.6) document.querySelector('.lk[data-k=map]').style.background = '#140810'
  const planView = t < 13.4
  $('#viewchip').innerHTML = planView ? '<b>Plan</b> <span>· 3D</span>' : '<span>Plan ·</span> <b>3D</b>'
  document.querySelectorAll('.tl').forEach((e) => e.classList.toggle('on', e.dataset.k === tool(t)))
  const pcs = pieces.filter((p) => b >= p.t0).length
  $('#stats').innerHTML = `${pcs} pieces · ${(b > 4 ? Math.round(clamp((b - 4) / 2.7) * people.count) : 0).toLocaleString()} people · 0 Runway credits`
  document.querySelectorAll('.ck').forEach((el, i) => { const on = t > 21 + i * 0.25 && !(i === 1 && t > 25.4 && t < 27.05); el.classList.toggle('on', on); el.querySelector('.m').textContent = on ? '✓' : (i === 1 && t > 25.4 && t < 27.05 ? '!' : '·'); el.querySelector('.m').style.color = (i === 1 && t > 25.4 && t < 27.05) ? '#ff6b6b' : '' })
  surfaces.forEach((s, i) => {
    const el = document.querySelector(`.surf[data-k="${s.key}"]`)
    el.classList.toggle('lit', (selected(t) === 'led' && s.kind === 'led') || (t > 42.7 && t < 46))
    const on = t > ART0 + i * 0.16 + 0.3
    const label = !on ? 'empty' : s.kind === 'led' && t >= 40.3 ? 'made for' : s.kind === 'portrait' ? 'fits' : 'Fill'
    el.querySelector('.st').textContent = label
    const c = el.querySelector('canvas'); const key = `${on}|${t >= 40.3 && s.kind === 'led'}|${zeroK(t) > 0.5}`
    if (c.dataset.k !== key) { c.dataset.k = key; c.getContext('2d').clearRect(0, 0, c.width, c.height); c.getContext('2d').drawImage(s.tex.userData.canvas, 0, 0, c.width, c.height) }
  })
  document.querySelectorAll('.dr').forEach((e) => { if (e.dataset.k) e.classList.toggle('on', e.dataset.k === (zeroK(t) > 0.5 ? 'zero' : 'classic')) })
  const night = ease(seg(t, 54.6, 57.0)); $('#knob').style.left = `${night * 100}%`
  selPanel(t)
  CAMS.forEach((c, i) => {
    const el = document.querySelector(`.cam[data-i="${i}"]`)
    if (t >= c.t) {
      if (!thumbsTaken.has(i)) { thumbsTaken.add(i); const ctx = el.querySelector('canvas').getContext('2d'); const sh = glc.width * 240 / 428; ctx.drawImage(glc, 0, (glc.height - sh) / 2, glc.width, sh, 0, 0, 428, 240) }
      el.style.display = ''; const k = eout(seg(t, c.t, c.t + 0.4)); el.style.opacity = k; el.style.transform = `translateY(${(1 - k) * 14}px)`
    } else el.style.display = 'none'
  })
  const sb = $('#sendbtn'); sb.style.display = t > 57.6 ? '' : 'none'; sb.classList.toggle('hit', t > 58.4)
  const to = $('#toast'); const camHit = CAMS.find((c) => t > c.t && t < c.t + 1.1)
  if (camHit) { to.textContent = `Saved camera · ${camHit.n}`; to.style.opacity = Math.min(seg(t, camHit.t, camHit.t + .2), 1 - seg(t, camHit.t + .8, camHit.t + 1.1)) }
  else if (t > 37.5 && t < 39.6) { to.textContent = 'Made led_artwork on the canvas · 2:1 · 1920 × 960 · made for LED wall'; to.style.opacity = Math.min(seg(t, 37.5, 37.8), 1 - seg(t, 39.2, 39.6)) }
  else to.style.opacity = 0
  overlay(t)
  const cu = cursorAt(t)
  $('#cursor').style.transform = `translate(${cu.x - 4}px, ${cu.y - 2}px)`
  const ring = $('#ring'); const lc = cu.clicks.filter((c) => t >= c).pop()
  if (lc !== undefined && t - lc < 0.45) { const k = (t - lc) / 0.45; ring.style.left = cu.x + 'px'; ring.style.top = cu.y + 'px'; ring.style.opacity = 1 - k; ring.style.transform = `scale(${0.5 + k})` } else ring.style.opacity = 0
  $('#veil').style.opacity = Math.max(1 - eout(seg(t, 0, 0.7)), ease(seg(t, 59.4, 60.2)))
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
  if (m === 'title') cardLayout(`<div class="vign"></div><div class="vign2"></div><div class="ct1"><div class="k"><img src="${catUri}"> <span>PRESENTS</span></div><h1>Coca-Cola<br>Summer Sound</h1><p>Main stage previz on the real site plan · built in Napkin Studio's Set node</p><div class="hair"></div></div>`)
  if (m === 'end') cardLayout(`<div class="vign"></div><div class="ct2"><div><h1>Set</h1><h2>Link the map, the textures, the artwork. Move anything. Dress it for the client.</h2><div class="lk"><img src="${catUri}"> <span>×</span> <span>NAPKIN STUDIO</span></div></div></div>`)
}
const TITLE_KEYS = [{ t: 0, p: V(-20, 3.4, 24), g: V(-2, 9, -28), f: 40 }, { t: 6, p: V(-11, 4.2, 8), g: V(0, 9.5, -28), f: 40 }]
const END_KEYS = [{ t: 0, p: V(-70, 34, 50), g: V(0, 4, -12), f: 34 }, { t: 6, p: V(-40, 30, 74), g: V(0, 4, -12), f: 34 }]
function titleUI(t) {
  const el = card.querySelector('.ct1'); const k = eout(seg(t, 0.5, 1.6))
  el.style.opacity = k * (1 - seg(t, 4.3, 4.9)); el.style.transform = `translateY(${(1 - k) * 24}px)`
  const h = card.querySelector('.hair'); h.style.transform = `scaleX(${ease(seg(t, 1.1, 2.4))})`; h.style.width = '640px'
}
function endUI(t) {
  const el = card.querySelector('.ct2 > div'); const k = eout(seg(t, 0.4, 1.5))
  el.style.opacity = k; el.style.transform = `translateY(${(1 - k) * 20}px) scale(${0.98 + 0.02 * k})`
  card.querySelector('.lk').style.opacity = eout(seg(t, 1.3, 2.2))
}

window.frame = (m, t) => {
  enter(m); T = t
  if (m === 'room') {
    const fade = t < 13.4 ? 1 : lerp(1, 0, seg(t, 14.6, 20.5))
    drawPlan(t - 9.2, fade); planMesh.visible = fade > 0.01
    const mk = ease(seg(t, 4.5, 5.6))
    mapG.scale.setScalar(lerp(WRONG.s, 1, mk)); mapG.rotation.y = lerp(WRONG.a, 0, mk)
    mapM.opacity = Math.min(0.62 * eout(seg(t, 0.8, 1.5)), lerp(0.62, 0.0, seg(t, 15, 21)))
    mapMesh.visible = mapM.opacity > 0.01
    setBuild(t - BUILD0)
    const b2 = bar2At(t); bar2.position.x = b2.x; bar2.position.z = b2.z
    people.group.visible = t - BUILD0 > 4
    const night = ease(seg(t, 54.6, 57.0))
    people.update(t - BUILD0, night)
    setDeck(deckTile(t), deckRot(t))
    surfaces.forEach((s, i) => paintSurface(s, { art: clamp((t - ART0 - i * 0.16) / 0.45), zero: zeroK(t), off: ledOff(t), gen: genK(t), making: makingK(t), t }))
    setNight(night, t, genK(t) > 0 ? 1 : 0.6)
    camAt(t)
    const sel = selected(t)
    selBox.visible = sel === 'bar'
    if (sel === 'bar') { selBox.box.setFromObject(bar2); selBox.box.expandByScalar(0.4); selBox.material.color.set(t > 24 && t < 27.05 && overlaps(b2) ? 0xff4040 : 0xC61566) }
    renderer.render(scene, camera)
    if (!CK) CK = curKeys()
    roomUI(t)
  } else {
    drawPlan(-1, 0); planMesh.visible = false; mapMesh.visible = false; selBox.visible = false
    setBuild(99); people.group.visible = true; people.update(30 + t, 1); setDeck(1, Math.PI / 2)
    bar2.position.set(37, 0, 27)
    surfaces.forEach((s) => paintSurface(s, { art: 1, zero: 0, off: 0.13, gen: 1, making: 0, t: t + 3 }))
    setNight(1, t + 3)
    camAt(t, m === 'title' ? TITLE_KEYS : END_KEYS)
    renderer.render(scene, camera)
    if (m === 'title') titleUI(t); else endUI(t)
    $('#veil').style.opacity = m === 'title' ? Math.max(1 - seg(t, 0, 0.8), seg(t, 4.6, 5.0)) : (1 - seg(t, 0, 0.6))
  }
  return true
}
// pictures for the canvas part: the three refs and the made-for artwork
window.assets = () => {
  const out = {}
  out.map = mapT.userData.canvas.toDataURL('image/png')
  out.wood = woodT.userData.canvas.toDataURL('image/png')
  const b = document.createElement('canvas'); b.width = 360; b.height = 840; portraitArt(b.getContext('2d'), 360, 840, PAL.classic); out.banner = b.toDataURL('image/png')
  const g = document.createElement('canvas'); g.width = 960; g.height = 480; genLED(g.getContext('2d'), 960, 480, PAL.classic, 2); out.ledart = g.toDataURL('image/png')
  return out
}
window.ready = true
window.__r = renderer; window.__s = scene; window.__people = people
window.__cam = camera
