// post-freeze diagnostic: which scene-load step is long for gpsPlan and textureFlood (globalThis.__loadProf)
const { chromium } = require('playwright'); const S = require('./scenarios.cjs'); const fs = require('fs')
const ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-precise-memory-info']
;(async () => {
  const b = await chromium.launch({ args: ARGS }), out = {}
  for (const [k, plan] of [['gps', S.gpsPlan()], ['tex', S.textureFlood]]) {
    const p = await b.newPage({ viewport: { width: 1600, height: 900 } }); await p.goto('http://127.0.0.1:8765/engine/run.html?w=1600&h=900'); await p.waitForFunction(() => window.ready === true)
    out[k] = await p.evaluate((plan) => new Promise((res) => setTimeout(async () => { globalThis.__loadProf = []; const t0 = performance.now(); await runPlan(plan); const t1 = performance.now(); await new Promise((r) => setTimeout(r, 300)); res({ load: globalThis.__loadProf.map((x, i) => [i, ...x]).filter((x) => x[2] > 20), lt: SET.longTasks.filter((x) => x.start >= t0 && x.start <= t1).map((x) => [Math.round(x.start - t0), Math.round(x.ms)]) }) }, 30)), plan)
    await p.close()
  }
  await b.close(); fs.writeFileSync(__dirname + '/diag2.json', JSON.stringify(out)); console.log(JSON.stringify(out))
})()
