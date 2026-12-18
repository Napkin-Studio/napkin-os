const { chromium } = require('playwright'); const SC = require('../../redteam5/scenarios.cjs')
const k = process.argv[2]
;(async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const p = await b.newPage({ viewport: { width: 1600, height: 900 } }); await p.goto('http://127.0.0.1:8765/engine/run.html?w=1600&h=900'); await p.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  const r = await p.evaluate(async (ps) => {
    const { Atlas } = await import('./signs.js'); const log = []
    for (const m of ['text', '_page', '_alloc', 'probeGlyphs', 'inSetFont', 'hasGlyph']) { const f = Atlas.prototype[m]; Atlas.prototype[m] = function (...a) { const t = performance.now(); const v = f.apply(this, a); const d = performance.now() - t; if (d > 8) log.push([m, +d.toFixed(1), String(a[0]).slice(0, 30), this.pages.length]); return v } }
    const t0 = performance.now(); await new Promise((ok) => setTimeout(() => window.runPlan(JSON.parse(ps)).then(ok), 0))
    return { log: log.slice(0, 40), lt: SET.longTasks.filter((x) => x.start >= t0).map((x) => Math.round(x.ms)) }
  }, JSON.stringify(typeof SC[k] === 'function' ? SC[k]() : SC[k]))
  console.log(JSON.stringify(r)); await b.close() })()
