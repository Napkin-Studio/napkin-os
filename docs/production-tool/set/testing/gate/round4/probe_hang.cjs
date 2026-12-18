// Probe: overlapping runPlan calls with given start delays; which promises settle within 20 s, and page errors.
const { chromium } = require('playwright'); const SC = require('./scenarios.cjs')
const ARGS = ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist','--enable-precise-memory-info']
;(async () => {
  const b = await chromium.launch({ args: ARGS })
  for (const d of [[0,0,0],[0,30,200],[100,50,0],[0,5,10],[200,0,100]]) {
    const p = await b.newPage({ viewport: { width: 1600, height: 900 } })
    const errs = []; p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)))
    await p.goto('http://127.0.0.1:8765/engine/run.html?w=1600&h=900'); await p.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
    const r = await p.evaluate(async ([P, d]) => {
      const st = {}; const t0 = performance.now()
      ;['A','B','C'].forEach((n, i) => setTimeout(() => { st[n] = 'pending@' + Math.round(performance.now() - t0); window.runPlan(P[n]).then((v) => { st[n] = (v?.superseded ? 'superseded' : 'built') + ' @' + Math.round(performance.now() - t0) }, (e) => { st[n] = 'rejected ' + e }) }, d[i]))
      await new Promise((r) => setTimeout(r, 20000))
      return { st, last: SET.last?.plan?.name }
    }, [{ A: SC.S1.base, B: SC.S2.a_aligned, C: JSON.parse(JSON.stringify(SC.S3)) }, d])
    console.log(JSON.stringify(d), JSON.stringify(r), JSON.stringify([...new Set(errs)]))
    await p.close()
  }
  await b.close()
})()
