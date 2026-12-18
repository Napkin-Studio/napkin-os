const { chromium } = require('playwright')
const URL = 'http://127.0.0.1:8765/engine/run.html?w=800&h=450'
;(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } })
  await page.goto(URL); await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  for (const q of ['low', 'medium', 'high', 'pixelated', 'twostep']) {
  const res = await page.evaluate(async ([wh, q]) => {
    const lt = []; const ob = new PerformanceObserver((l) => { for (const e of l.getEntries()) lt.push(Math.round(e.duration)) }); ob.observe({ type: 'longtask' })
    const c = document.createElement('canvas'); c.width = wh[0]; c.height = wh[1]; const g = c.getContext('2d'); g.fillStyle = '#E41E2B'; g.fillRect(0, 0, wh[0], wh[1]); g.fillStyle = '#fff'; g.font = '900px sans-serif'; g.fillText('KEY VISUAL', 500, wh[1] / 2)
    await new Promise((r) => setTimeout(r, 200)); lt.length = 0
    const t0 = performance.now()
    await new Promise((res) => setTimeout(async () => {
      if (q === 'twostep') { const a = await createImageBitmap(c); await new Promise((r) => setTimeout(r, 0)); const b = await createImageBitmap(a, { resizeWidth: 4096, resizeHeight: 2304, resizeQuality: 'high' }); res(b) }
      else res(await createImageBitmap(c, { resizeWidth: 4096, resizeHeight: 2304, resizeQuality: q }))
    }, 0))
    const t1 = performance.now()
    await new Promise((r) => setTimeout(r, 300)); ob.disconnect()
    return { q, ms: Math.round(t1 - t0), lt }
  }, [[12000, 6750], q])
  console.log(JSON.stringify(res))
  }
  await browser.close()
})()
