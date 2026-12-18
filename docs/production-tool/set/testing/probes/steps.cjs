const { chromium } = require('playwright'); const G = require('../../fuzz/gen.cjs')
const seed = +process.argv[2], big = process.argv.includes('--big')
;(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } })
  await page.goto('http://127.0.0.1:8765/engine/run.html?w=800&h=450'); await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  const plan = JSON.stringify(G.make(seed, { big }))
  for (let k = 0; k < 3; k++) {
    const r = await page.evaluate(async (ps) => { globalThis.__compileProf = []; globalThis.__loadProf = []; await window.runPlan(JSON.parse(ps)); const o = { c: globalThis.__compileProf, l: globalThis.__loadProf.filter((x) => x[1] > 8) }; globalThis.__compileProf = null; globalThis.__loadProf = null; return o }, plan)
    console.log(JSON.stringify(r))
  }
  const p = JSON.parse(plan); console.log(p.items.map((i) => `${i.id}:${i.kind}${i.n ? ' n' + i.n : ''}`).join(' '))
  await browser.close()
})()
