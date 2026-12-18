const { chromium } = require('playwright'); const SC = require('../../redteam5/scenarios.cjs')
;(async () => { const b = await chromium.launch(); const p = await b.newPage(); await p.goto('http://127.0.0.1:8765/engine/run.html?w=400&h=300'); await p.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  const r = await p.evaluate(({ plan, patch }) => { const a = SET.applyProposal(plan, patch); return { px: a.plan.items.filter((x) => /^px\d+$/.test(x.id)).length, h1w: a.plan.items.find((x) => x.id === 'h1')?.w, applied: a.applied, issues: a.issues.map((i) => i.check + ' ' + i.msg.slice(0, 90)) } }, { plan: SC.pinsLook, patch: SC.pinPatches.H5 })
  console.log(JSON.stringify(r)); await b.close() })()
