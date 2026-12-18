const { chromium } = require('playwright'); const fs = require('fs')
;(async () => {
  const [which = 'v2', mode = 'full', old = ''] = process.argv.slice(2)
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-precise-memory-info'] })
  const p = await b.newPage({ viewport: { width: 1600, height: 900 } }); p.on('pageerror', e => console.log('PAGEERROR', e.message)); p.on('console', m => { if (m.type() !== 'log' || /warn|error/.test(m.text())) console.log('console', m.type(), m.text().slice(0, 300)) })
  await p.goto('http://127.0.0.1:8765/engine/run.html'); await p.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  const rep = await p.evaluate(async ([which, mode, old]) => { const P = await import('./plans.js'); window.__plan = P[which]; return window.runPlan(P[which], { mode, oldCrowd: !!old }) }, [which, mode, old])
  const { issues, ...rest } = rep; console.log(JSON.stringify(rest))
  console.log('ISSUES', issues.length); for (const i of issues) console.log(` [${i.level}] ${i.check} · ${i.id}: ${i.msg}`)
  fs.mkdirSync(`fest2/${which}-${mode}`, { recursive: true })
  const cams = await p.evaluate(() => window.__plan.cameras)
  for (const c of cams) {
    const r = await p.evaluate((c) => window.shoot(c.name), c); console.log(c.name, JSON.stringify(r))
    await p.screenshot({ path: `fest2/${which}-${mode}/${c.name}.png` })
  }
  await b.close()
})()
