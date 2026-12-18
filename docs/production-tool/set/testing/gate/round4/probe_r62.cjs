// Probe: R6.2 ordering (C started, A started 50 ms later) with timeouts; reports what each promise does.
const { chromium } = require('playwright'); const SC = require('./scenarios.cjs')
const ARGS = ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist','--enable-precise-memory-info']
;(async () => {
  const b = await chromium.launch({ args: ARGS }); const p = await b.newPage({ viewport: { width: 1600, height: 900 } })
  const errs = []; p.on('pageerror', (e) => errs.push(String(e).slice(0, 300))); p.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text().slice(0, 300)) })
  await p.goto('http://127.0.0.1:8765/engine/run.html?w=1600&h=900'); await p.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  const r = await p.evaluate(async ([A, C, delay]) => {
    const st = { C: 'pending', A: 'pending' }; const t0 = performance.now()
    const pc = window.runPlan(C).then((v) => { st.C = 'resolved ' + (v?.superseded ? 'superseded' : v?.name) + ' @' + Math.round(performance.now() - t0) }, (e) => { st.C = 'rejected ' + e })
    await new Promise((r) => setTimeout(r, delay))
    const pa = window.runPlan(A).then((v) => { st.A = 'resolved ' + (v?.superseded ? 'superseded' : v?.name) + ' @' + Math.round(performance.now() - t0) }, (e) => { st.A = 'rejected ' + e })
    await new Promise((r) => setTimeout(r, 30000))
    return { st, last: SET.last?.plan?.name }
  }, [SC.S1.base, JSON.parse(JSON.stringify(SC.S3)), +process.argv[2] || 50])
  console.log(JSON.stringify(r), errs); await b.close()
})()
