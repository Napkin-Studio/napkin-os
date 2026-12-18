// POST-FREEZE exploratory: GPU memory across rebuilds with a frame drawn after each (S1.7 drew none). node diag5.cjs
const { chromium } = require('playwright')
const { PRELUDE } = require('./scenarios.cjs')
const ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-precise-memory-info']
;(async () => {
  const b = await chromium.launch({ args: ARGS }); const page = await (await b.newContext({ viewport: { width: 1600, height: 900 } })).newPage()
  await page.goto('http://127.0.0.1:8765/engine/run.html?w=1600&h=900'); await page.waitForFunction(() => window.ready === true); await page.evaluate(PRELUDE)
  console.log(JSON.stringify(await page.evaluate(async () => {
    const H = window.H, v1 = await H.v1(), v2 = await H.v2(), out = []
    for (const p of [v2, v1, v2, v1, v2, v1, v2, v2]) { const r = await runPlan(p); for (const c of r.cams) window.shoot(c); out.push({ n: r.name.slice(0, 12), ...H.mem(), progs: SET.S.renderer.info.programs?.length, heapMB: Math.round(performance.memory.usedJSHeapSize / 1048576) }) }
    return out
  }))); await b.close()
})()
