const { chromium } = require('playwright')
const SC = require('../r4/scenarios.cjs')
const URL = 'http://127.0.0.1:8765/engine/run.html?w=800&h=450'
;(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } })
  await page.goto(URL); await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 100 })
  const res = await page.evaluate(async ([prop]) => {
    const { v2 } = await import('/engine/plans.js'); const big = structuredClone(v2); big.items.find((i) => i.id === 'shops').pinned = true
    const ts = []
    for (let k = 0; k < 6; k++) { const t = performance.now(); const r = SET.applyProposal(big, prop); ts.push(Math.round(performance.now() - t)) }
    const pp = 0
    return { ts, pinPrints: Math.round(pp) }
  }, [SC.S5.v2Proposal])
  console.log(JSON.stringify(res))
  await cdp.send('Profiler.start')
  await page.evaluate(async ([prop]) => { const { v2 } = await import('/engine/plans.js'); const big = structuredClone(v2); big.items.find((i) => i.id === 'shops').pinned = true; for (let k = 0; k < 5; k++) SET.applyProposal(big, prop) }, [SC.S5.v2Proposal])
  const { profile } = await cdp.send('Profiler.stop')
  const byId = new Map(profile.nodes.map((n) => [n.id, n])), self = new Map(), dt = profile.timeDeltas
  profile.samples.forEach((id, i) => { const n = byId.get(id); const k = `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').pop()}:${n.callFrame.lineNumber}`; self.set(k, (self.get(k) || 0) + (dt[i] || 0)) })
  console.log([...self].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, us]) => `${(us / 5000).toFixed(1)}ms ${k}`).join('\n'))
  await browser.close()
})()
