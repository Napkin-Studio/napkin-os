const { chromium } = require('playwright')
const URL = 'http://127.0.0.1:8765/engine/run.html?w=800&h=450'
;(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } })
  await page.goto(URL); await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  for (const mode of ['bitmapOnly', 'engine']) {
  const res = await page.evaluate(async ([wh, mode]) => {
    const CIB = window.createImageBitmap; window.__cib = []; window.createImageBitmap = function (...a) { const t = performance.now(); const p = CIB.apply(this, a); window.__cib.push([a[0].constructor.name, a[0].width, a[1]?.resizeWidth, Math.round(performance.now() - t)]); return p }
    const lt = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) lt.push([Math.round(e.startTime), Math.round(e.duration)]) }).observe({ type: 'longtask' })
    const a = performance.now()
    const c = document.createElement('canvas'); c.width = wh[0]; c.height = wh[1]; const g = c.getContext('2d'); const gr = g.createLinearGradient(0, 0, wh[0], wh[1]); gr.addColorStop(0, '#E41E2B'); gr.addColorStop(1, '#1d1f24'); g.fillStyle = gr; g.fillRect(0, 0, wh[0], wh[1]); g.fillStyle = '#fff'; g.font = '900px sans-serif'; g.fillText('KEY VISUAL', 500, wh[1] / 2)
    const b = performance.now()
    await new Promise((r) => setTimeout(r, 100))
    const t0 = performance.now()
    if (mode === 'bitmapOnly') await new Promise((res) => setTimeout(() => createImageBitmap(c, { resizeWidth: 1024, resizeHeight: 576 }).then(res), 0))
    else await new Promise((res) => setTimeout(() => window.runPlan({ name: 'kv', site: { w: 200, d: 200 }, items: [{ id: 'kvwall', kind: 'led_wall', at: [0, 0], w: 16, h: 9, lift: 2, art: { face: { image: 'kv', fit: 'cover' } } }], cameras: [{ name: 'c', pos: [0, 6, 30], look: [0, 6, 0], fov: 50 }] }, { images: { kv: c } }).then(res), 0))
    await new Promise((r) => setTimeout(r, 300))
    return { cib: window.__cib, mode, fillMs: Math.round(b - a), t0: Math.round(t0), lt }
  }, [[12000, 6750], mode])
  console.log(JSON.stringify(res))
  }
  await browser.close()
})()
