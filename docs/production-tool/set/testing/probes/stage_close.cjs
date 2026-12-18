const { chromium } = require('playwright'); const SC = require('../r4/scenarios.cjs')
;(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  await page.goto('http://127.0.0.1:8765/engine/run.html?w=1280&h=720'); await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  const plan = JSON.parse(JSON.stringify(SC.S1.base)); plan.cameras.push({ name: 'close', pos: [0, 8, -30], look: [0, 7, -60], fov: 40 }, { name: 'mid', pos: [25, 40, 10], look: [0, 5, -60], fov: 30 })
  await page.evaluate((p) => runPlan(p), plan)
  for (const c of ['close', 'mid']) { await page.evaluate((c) => window.shoot(c, 10), c); await page.screenshot({ path: `stage_${c}.png` }) }
  await browser.close()
})()
