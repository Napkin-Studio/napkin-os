// long tasks + compile/load step labels for the round-5 heavy scenarios (engine under repair; harness is mine)
const { chromium } = require('playwright'); const SC = require('../../redteam5/scenarios.cjs')
const which = process.argv.slice(2)
;(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  for (const k of which) {
    let plan = SC[k]; if (typeof plan === 'function') plan = plan(k === 'bigFestival' ? 4 : undefined)
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } }); const errs = []; page.on('pageerror', (e) => errs.push(e.message))
    await page.goto('http://127.0.0.1:8765/engine/run.html?w=1600&h=900'); await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
    for (let rep = 0; rep < 2; rep++) {
      const r = await page.evaluate(async (ps) => {
        globalThis.__compileProf = []; globalThis.__loadProf = []
        const t0 = performance.now(); const res = await new Promise((ok) => setTimeout(() => window.runPlan(JSON.parse(ps)).then(ok), 0)); const t1 = performance.now()
        await new Promise((r) => setTimeout(r, 200))
        const lt = SET.longTasks.filter((x) => x.start >= t0 - 1 && x.start <= t1).map((x) => Math.round(x.ms))
        const o = { wall: Math.round(t1 - t0), lt, c: globalThis.__compileProf.filter((x) => x[0] > 20), l: globalThis.__loadProf.filter((x) => x[1] > 20), n: res.issues?.length, err: res.issues?.filter((i) => i.check === 'build_failed').map((i) => i.msg) }
        globalThis.__compileProf = null; globalThis.__loadProf = null; return o
      }, JSON.stringify(plan))
      console.log(k, rep, JSON.stringify(r).slice(0, 700))
    }
    if (errs.length) console.log('errors', errs.slice(0, 3)); await page.close()
  }
  await browser.close()
})()
