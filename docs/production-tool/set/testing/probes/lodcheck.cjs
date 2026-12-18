const { chromium } = require('playwright'); const SC = require('../../redteam5/scenarios.cjs')
;(async () => { const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const p = await b.newPage({ viewport: { width: 1600, height: 900 } }); await p.goto('http://127.0.0.1:8765/engine/run.html?w=1600&h=900'); await p.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  const r = await p.evaluate(async (plan) => { await runPlan(plan)
    const h = (n) => { const s = shoot(n, 10); return { hash: hashPixels(), lod: s.crowd?.lodCounts, calls: s.calls, tris: s.tris } }
    h('A'); const afterA = h('X'); h('B'); const afterB = h('X'); h('A'); const afterA2 = h('X'); const again = h('X'); return { afterA, afterB, afterA2, again } }, SC.crowdLod)
  console.log(JSON.stringify(r)); console.log('same:', new Set(Object.values(r).map((v) => v.hash)).size === 1); await b.close() })()
