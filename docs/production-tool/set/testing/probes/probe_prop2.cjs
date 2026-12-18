const { chromium } = require('playwright')
const SC = require('../r4/scenarios.cjs')
;(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const page = await browser.newPage(); await page.goto('http://127.0.0.1:8765/engine/run.html?w=800&h=450'); await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  console.log(JSON.stringify(SC.S5.v2Proposal))
  const r = await page.evaluate(async ([prop]) => { const { v2 } = await import('/engine/plans.js'); const big = structuredClone(v2); big.items.find((i) => i.id === 'shops').pinned = true
    const t = performance.now(); SET.compile(big, { checks: false, rules: false }); const c1 = performance.now() - t
    const r = SET.applyProposal(big, prop); return { compileMs: Math.round(c1), applied: r.applied, issues: r.issues.map((i) => i.msg) } }, [SC.S5.v2Proposal])
  console.log(JSON.stringify(r, null, 1)); await browser.close()
})()
