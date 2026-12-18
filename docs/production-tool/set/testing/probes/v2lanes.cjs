const { chromium } = require('playwright')
;(async () => { const b = await chromium.launch(); const p = await b.newPage(); await p.goto('http://127.0.0.1:8765/engine/run.html?w=400&h=300'); await p.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  console.log((await p.evaluate(async () => { const { v2 } = await import('/engine/plans.js'); return SET.compile(v2).issues.map((i) => i.msg) })).join('\n')); await b.close() })()
