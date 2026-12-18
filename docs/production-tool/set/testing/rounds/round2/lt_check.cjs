// post-run instrument check (not scored): does run.js's long-task observer see a 200 ms busy loop?
const { chromium } = require('playwright')
;(async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const p = await b.newPage(); await p.goto('http://127.0.0.1:8765/engine/run.html?w=800&h=450'); await p.waitForFunction(() => window.ready === true)
  await p.evaluate(() => { const t = performance.now(); while (performance.now() - t < 200); })
  await p.waitForTimeout(500)
  await p.evaluate(() => new Promise((r) => setTimeout(() => { const t = performance.now(); while (performance.now() - t < 200); r() }, 0)))
  await p.waitForTimeout(500)
  console.log(JSON.stringify(await p.evaluate(() => ({ observed: SET.longTasks, supported: PerformanceObserver.supportedEntryTypes }))))
  await b.close()
})()
