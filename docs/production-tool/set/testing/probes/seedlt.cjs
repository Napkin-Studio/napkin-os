// long tasks + slow compile/load steps for failing fuzzer plans (fuzz/<dir>/<seed>-long.json), 3 runs each
const { chromium } = require('playwright'); const fs = require('fs')
;(async () => { const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  for (const f of process.argv.slice(2)) { const plan = JSON.parse(fs.readFileSync(f, 'utf8')).plan
    for (let k = 0; k < 3; k++) {
      const p = await b.newPage({ viewport: { width: 1600, height: 900 } }); await p.goto('http://127.0.0.1:8765/engine/run.html?w=1600&h=900'); await p.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
      const r = await p.evaluate(async (ps) => { globalThis.__compileProf = []; globalThis.__loadProf = []; const t0 = performance.now(); await new Promise((ok) => setTimeout(() => window.runPlan(JSON.parse(ps)).then(ok), 0))
        return { lt: SET.longTasks.filter((x) => x.start >= t0).map((x) => [Math.round(x.start - t0), Math.round(x.ms)]), c: __compileProf.filter((s) => s[0] > 15), l: __loadProf.filter((s) => s[1] > 15), wall: Math.round(performance.now() - t0) } }, JSON.stringify(plan))
      console.log(f.split('/').pop(), k, JSON.stringify(r)); await p.close() } }
  await b.close() })()
