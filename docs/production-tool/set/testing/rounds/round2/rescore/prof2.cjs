const { chromium } = require('playwright'); const SC = require('../scenarios.cjs')
;(async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  for (const [k, plan] of Object.entries({ S7: SC.S7, v2: 'v2' })) {
    const p = await b.newPage({ viewport: { width: 1600, height: 900 } }); await p.goto('http://127.0.0.1:8765/engine/run.html'); await p.waitForFunction(() => window.ready === true)
    const r = await p.evaluate(async (plan) => { if (plan === 'v2') plan = JSON.parse(JSON.stringify((await import('./plans.js')).v2)); globalThis.__loadProf = []; globalThis.__compileProf = []; await runPlan(plan); return [__loadProf.filter((x) => x[1] > 15), __compileProf] }, plan)
    console.log(k, JSON.stringify(r)); await p.close()
  }
  await b.close()
})()
