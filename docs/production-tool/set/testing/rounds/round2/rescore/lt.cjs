// Long tasks while runPlan runs, started from a page task (setTimeout) so the long-task observer sees them.
const { chromium } = require('playwright'); const SC = require('../scenarios.cjs')
;(async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const cases = { S7: SC.S7, S12: SC.S12(), S6: SC.S6(), v2: 'v2' }
  for (const [k, plan] of Object.entries(cases)) {
    const p = await b.newPage({ viewport: { width: 1600, height: 900 } }); await p.goto('http://127.0.0.1:8765/engine/run.html'); await p.waitForFunction(() => window.ready === true)
    const r = await p.evaluate((plan) => new Promise((res) => setTimeout(async () => {
      if (plan === 'v2') plan = JSON.parse(JSON.stringify((await import('./plans.js')).v2))
      SET.longTasks.length = 0; const t = performance.now(); const o = await runPlan(plan); const ms = performance.now() - t
      setTimeout(() => res({ wallMs: Math.round(ms), buildMs: o.buildMs, compileMs: o.compileMs, longTasks: SET.longTasks.map((x) => Math.round(x.ms)) }), 300)
    }, 0)), plan)
    console.log(k, JSON.stringify(r)); await p.close()
  }
  await b.close()
})()
