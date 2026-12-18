// Renders engine/crowd-test.html from 5 cameras at 12k and 40k people, records draw calls,
// triangles, update ms and level counts, and saves PNGs to scratchpad/crowdtest/.
// Run: node crowdtest.cjs   (needs the static server on :8765 serving setdemo/)
const { chromium } = require('playwright')
const fs = require('fs')
const path = require('path')

const OUT = path.join(__dirname, 'crowdtest')
const URL = 'http://127.0.0.1:8765/engine/crowd-test.html'
const CAMS = ['aerial', 'eye', 'street', 'top', 'close', 'seated', 'queue', 'boundary'] // the last 3 are extra checks

;(async () => {
  fs.mkdirSync(OUT, { recursive: true })
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const results = {}
  for (const n of [12000, 40000]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
    const errors = []
    page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text()) })
    page.on('pageerror', e => errors.push(String(e)))
    await page.goto(`${URL}?n=${n}`)
    await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
    const rows = []
    for (const cam of CAMS) {
      const r = await page.evaluate(c => window.shoot(c, { t: 10, hype: 1 }), cam)
      await page.locator('canvas').screenshot({ path: path.join(OUT, `${n}_${cam}.png`) })
      rows.push(r)
      // a second shot with levels tinted (near red, mid green, far blue), to check the boundaries
      await page.evaluate(c => window.shoot(c, { t: 10, hype: 1, levels: true }), cam)
      await page.locator('canvas').screenshot({ path: path.join(OUT, `${n}_${cam}_levels.png`) })
    }
    // calm crowd close up: arms down, no bounce
    await page.evaluate(() => window.shoot('close', { t: 10, hype: 0 }))
    await page.locator('canvas').screenshot({ path: path.join(OUT, `${n}_close_calm.png`) })
    // the scale-in: half the dense block has appeared at t = 1.5
    await page.evaluate(() => window.shoot('eye', { t: 1.5, hype: 0.5 }))
    await page.locator('canvas').screenshot({ path: path.join(OUT, `${n}_eye_appear.png`) })
    const timing = await page.evaluate(() => window.timing())
    const buildMs = await page.evaluate(() => window.buildMs)
    results[n] = { rows, timing, buildMs, errors }
    await page.close()
  }
  await browser.close()
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2))

  // Print a table.
  for (const n of Object.keys(results)) {
    const { rows, timing, buildMs, errors } = results[n]
    console.log(`\n== ${n} people (build ${buildMs.toFixed(0)} ms) ==`)
    console.log('camera  | crowd calls main+shadow | crowd tris main | +shadow | scene calls/tris (main) | visible | near / mid / far | R near | chunks | update ms (arrive mean/max) | stats() calls,tris,shadowTris')
    for (const r of rows) {
      const s = r.crowd
      console.log(`${r.cam.padEnd(7)} | ${r.crowdMain.calls}+${r.crowdWithShadow.calls - r.crowdMain.calls} | ${r.crowdMain.triangles} | ${r.crowdWithShadow.triangles} | ${r.scene.main.calls}/${r.scene.main.triangles} | ${s.visiblePeople} | ${s.lodCounts.near} / ${s.lodCounts.mid} / ${s.lodCounts.far} | ${s.nearRadius.toFixed(1)} | ${s.chunks}/${s.chunksTotal} | ${s.arriveMs.mean.toFixed(2)}/${s.arriveMs.max.toFixed(1)} | ${s.drawCalls},${s.triangles},${s.shadowTriangles}`)
    }
    console.log('timing', JSON.stringify(timing))
    if (errors.length) console.log('console errors:', errors.slice(0, 10))
  }
  console.log('\ntriangles per person', JSON.stringify(results[12000].rows[0].crowd.trianglesPerPerson))
})()
