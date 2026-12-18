const { chromium } = require('playwright')
;(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } }); const errs = []; page.on('pageerror', (e) => errs.push(e.message))
  await page.goto('http://127.0.0.1:8765/engine/run.html?w=1280&h=720'); await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  const r = await page.evaluate(async () => { const { v2 } = await import('/engine/plans.js'); const r = await runPlan(v2); return { n: r.issues.length, cams: SET.last.C.cams.map((c) => c.name) } })
  console.log(JSON.stringify(r))
  for (const cam of r.cams.slice(0, 3)) { await page.evaluate((c) => window.shoot(c, 10), cam); await page.screenshot({ path: `v2_${cam.replace(/\W+/g, '_')}.png` }) }
  console.log('errors', errs); await browser.close()
})()
