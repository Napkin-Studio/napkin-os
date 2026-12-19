// Test footage for the motion prototype, rendered by the Set engine (our own renders, generic "BRAND" art).
// Each clip is a camera that moves from A to B over `secs` seconds. Writes footage/<name>.mp4 (H.264, 30 fps).
//   node footage.cjs [w] [h]
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process')
const { chromium } = require('playwright')
const W = +process.argv[2] || 1920, H = +process.argv[3] || 1080, FPS = 30
const OUT = path.join(__dirname, '..', 'footage')
const CLIPS = [
  { name: 'aerial', secs: 5, a: { pos: [-230, 140, 220], look: [0, 0, -5] }, b: { pos: [-150, 110, 200], look: [10, 0, -10] }, fov: 36 },
  { name: 'gate', secs: 5, a: { pos: [0, 1.7, 150], look: [0, 5, 60] }, b: { pos: [0, 1.9, 122], look: [0, 5, 50] }, fov: 48 },
  { name: 'main', secs: 5, a: { pos: [-30, 5, 0], look: [0, 8, -90] }, b: { pos: [-8, 4, -25], look: [0, 8, -90] }, fov: 44 },
  { name: 'food', secs: 5, a: { pos: [62, 2.2, 20], look: [95, 1.5, -20] }, b: { pos: [74, 2.6, 8], look: [100, 1.5, -24] }, fov: 52 },
]
const lerp = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k)
const ease = (k) => k * k * (3 - 2 * k)
;(async () => {
  fs.mkdirSync(OUT, { recursive: true })
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const p = await b.newPage({ viewport: { width: W, height: H } })
  p.on('pageerror', (e) => console.error('pageerror', e.message))
  await p.goto(`http://127.0.0.1:8765/engine/run.html?w=${W}&h=${H}`)
  await p.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  const built = await p.evaluate(async (clips) => {
    const { v2 } = await import('./plans.js')
    // generic art: no real brand names in test footage
    const plan = JSON.parse(JSON.stringify(v2).replace(/with Coca-Cola/g, 'BRAND').replace(/Coca-Cola|COCA-COLA/g, 'BRAND').replace(/SUMMER SOUND/g, 'FESTIVAL'))
    plan.cameras = clips.map((c) => ({ name: c.name, pos: c.a.pos, look: c.a.look, fov: c.fov }))
    const r = await window.runPlan(plan, {})
    return { ok: !!window.SET.last, issues: (r?.issues || []).length }
  }, CLIPS)
  console.log('built', JSON.stringify(built))
  for (const c of CLIPS) {
    const dir = path.join(OUT, c.name); fs.mkdirSync(dir, { recursive: true })
    const n = Math.round(c.secs * FPS)
    for (let f = 0; f < n; f++) {
      const k = ease(f / (n - 1))
      const url = await p.evaluate(({ name, pos, look, t }) => {
        const cam = window.SET.last.C.cams.find((x) => x.name === name)
        cam.pos = pos; cam.look = look
        window.shoot(name, t, 0.7)
        const cv = document.querySelector('canvas'), o = document.createElement('canvas'); o.width = cv.width; o.height = cv.height
        o.getContext('2d').drawImage(cv, 0, 0); return o.toDataURL('image/jpeg', 0.93)
      }, { name: c.name, pos: lerp(c.a.pos, c.b.pos, k), look: lerp(c.a.look, c.b.look, k), t: 10 + f / FPS })
      fs.writeFileSync(path.join(dir, `f${String(f).padStart(4, '0')}.jpg`), Buffer.from(url.split(',')[1], 'base64'))
    }
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(dir, 'f%04d.jpg'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', path.join(OUT, `${c.name}.mp4`)])
    console.log('clip', c.name, n, 'frames')
  }
  await b.close(); process.exit(0)
})().catch((e) => { console.error(e); process.exit(1) })
