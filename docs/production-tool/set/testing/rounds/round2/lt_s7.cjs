// E7.6 re-measured with a working instrument: runPlan(S7) runs inside a page task (setTimeout), where the long-task observer sees it
const { chromium } = require('playwright'); const SC = require('./scenarios.cjs')
;(async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const p = await b.newPage({ viewport: { width: 1600, height: 900 } }); await p.goto('http://127.0.0.1:8765/engine/run.html'); await p.waitForFunction(() => window.ready === true)
  const r = await p.evaluate((plan) => new Promise((res) => setTimeout(() => { const t = performance.now(); const o = runPlan(plan); const ms = performance.now() - t; setTimeout(() => res({ ms: Math.round(ms), buildMs: o.buildMs, compileMs: o.compileMs, longTasks: SET.longTasks.map((x) => Math.round(x.ms)) }), 300) }, 0)), SC.S7)
  console.log(JSON.stringify(r)); await b.close()
})()
