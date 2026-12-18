const { chromium } = require('playwright'); const fs = require('fs')
;(async () => {
  const { adapt } = await import('./adapter.mjs')
  const doc = JSON.parse(fs.readFileSync(__dirname + '/scenarios.json', 'utf8').replace(/:\s*Infinity/g, ': 1e999'))
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  for (const id of process.argv.slice(2)) {
    const sc = doc.scenarios.find((s) => s.id === id); const { plan, images } = adapt(sc)
    const p = await b.newPage({ viewport: { width: 1600, height: 900 } }); await p.goto('http://127.0.0.1:8765/engine/run.html'); await p.waitForFunction(() => window.ready === true)
    const r = await p.evaluate(([plan, images]) => new Promise((res) => setTimeout(async () => {
      const K = await import('../rt/checks-r.mjs'); K.makeImages(images)
      globalThis.__loadProf = []; globalThis.__compileProf = []; await new Promise((r) => setTimeout(r, 50)); const t0 = performance.now(); globalThis.__phases = []
      const o = await runPlan(plan, { images: window.__images })
      setTimeout(() => res({ passes: o.passes, lt: SET.longTasks.filter((l) => l.start >= t0 - 1).map((x) => Math.round(x.ms)), ph: __phases.map(([k, t]) => [k, Math.round(t - t0)]), ltAt: SET.longTasks.filter((l) => l.start >= t0 - 1).map((l) => [Math.round(l.start - t0), Math.round(l.ms)]), ltBefore: SET.longTasks.filter((l) => l.start < t0 - 1).map((x) => Math.round(x.ms)), load: __loadProf.filter((x) => x[1] > 15), compile: __compileProf.filter((x) => x[0] > 15) }), 300)
    }, 0)), [plan, images])
    console.log(id, JSON.stringify(r)); await p.close()
  }
  await b.close()
})()
