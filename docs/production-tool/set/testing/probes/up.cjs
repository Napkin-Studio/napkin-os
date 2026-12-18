const { chromium } = require('playwright'); const SC = require('../../redteam5/scenarios.cjs')
;(async () => { const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const p = await b.newPage({ viewport: { width: 1600, height: 900 } }); await p.goto('http://127.0.0.1:8765/engine/run.html?w=1600&h=900'); await p.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  const r = await p.evaluate(async (ps) => { globalThis.__up = []; const t0 = performance.now(); await new Promise((ok) => setTimeout(() => window.runPlan(JSON.parse(ps)).then(ok), 0))
    const agg = {}; for (const [k, v] of __up) { const a = agg[k] ||= { n: 0, max: 0, sum: 0 }; a.n++; a.max = Math.max(a.max, v); a.sum += v }
    return { agg, lt: SET.longTasks.filter((x) => x.start >= t0).map((x) => Math.round(x.ms)) } }, JSON.stringify(SC[process.argv[2]]))
  console.log(JSON.stringify(r)); await b.close() })()
