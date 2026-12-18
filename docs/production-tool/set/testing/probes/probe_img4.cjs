const { chromium } = require('playwright')
const URL = 'http://127.0.0.1:8765/engine/run.html?w=800&h=450'
;(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } })
  await page.goto(URL); await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  for (const [q, rows] of [['high', 256], ['high', 128], ['medium', 256], ['low', 512]]) {
  const res = await page.evaluate(async ([wh, q, rows]) => {
    const lt = []; const ob = new PerformanceObserver((l) => { for (const e of l.getEntries()) lt.push(Math.round(e.duration)) }); ob.observe({ type: 'longtask' })
    const c = document.createElement('canvas'); c.width = wh[0]; c.height = wh[1]; const g = c.getContext('2d'); g.fillStyle = '#E41E2B'; g.fillRect(0, 0, wh[0], wh[1]); g.fillStyle = '#fff'; g.font = '900px sans-serif'; g.fillText('KEY VISUAL', 500, wh[1] / 2)
    await new Promise((r) => setTimeout(r, 200)); lt.length = 0
    const W = 4096, H = 2304, s = W / wh[0], calls = []
    const t0 = performance.now()
    await new Promise((res) => setTimeout(async () => {
      const out = document.createElement('canvas'); out.width = W; out.height = H; const o = out.getContext('2d')
      for (let dy = 0; dy < H; dy += rows) {
        const dh = Math.min(rows, H - dy), sy = Math.round(dy / s), sh = Math.min(wh[1] - sy, Math.round((dy + dh) / s) - sy)
        const t = performance.now(); const p = createImageBitmap(c, 0, sy, wh[0], sh, { resizeWidth: W, resizeHeight: dh, resizeQuality: q }); const t2 = performance.now()
        const bm = await p; const t3 = performance.now(); o.drawImage(bm, 0, dy); bm.close(); calls.push([Math.round(t2 - t), Math.round(performance.now() - t3)])
        await new Promise((r) => setTimeout(r, 0))
      }
      res()
    }, 0))
    const t1 = performance.now()
    await new Promise((r) => setTimeout(r, 300)); ob.disconnect()
    return { q, rows, ms: Math.round(t1 - t0), lt, maxCall: Math.max(...calls.map((x) => x[0])), maxDraw: Math.max(...calls.map((x) => x[1])) }
  }, [[12000, 6750], q, rows])
  console.log(JSON.stringify(res))
  }
  await browser.close()
})()
