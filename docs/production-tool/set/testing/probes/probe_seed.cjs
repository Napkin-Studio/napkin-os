const { chromium } = require('playwright'); const G = require('../../fuzz/gen.cjs')
const seed = +process.argv[2] || 15
;(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } })
  await page.goto('http://127.0.0.1:8765/engine/run.html?w=800&h=450'); await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  const plan = G.make(seed, { big: process.argv.includes('--big') })
  for (let rep = 0; rep < 3; rep++) {
    const cdp = await page.context().newCDPSession(page); await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 100 }); await cdp.send('Profiler.start')
    const res = await page.evaluate(async (ps) => {
      const lt = []; const ob = new PerformanceObserver((l) => { for (const e of l.getEntries()) lt.push([Math.round(e.startTime), Math.round(e.duration)]) }); ob.observe({ type: 'longtask' })
      const t0 = performance.now(); await new Promise((res) => setTimeout(() => window.runPlan(JSON.parse(ps)).then(res), 0)); await new Promise((r) => setTimeout(r, 200)); ob.disconnect()
      return { t0: Math.round(t0), lt }
    }, JSON.stringify(plan))
    const { profile } = await cdp.send('Profiler.stop')
    console.log(JSON.stringify(res))
    for (const [st, dur] of res.lt) {
      // samples inside the long task window: self time by function, plus top stacks
      const byId = new Map(profile.nodes.map((n) => [n.id, n])), parent = new Map(); for (const n of profile.nodes) for (const c of n.children || []) parent.set(c, n.id)
      let t = profile.startTime; const self = new Map(), incl = new Map()
      // profile times are in µs since an arbitrary origin; align via first sample ≈ t0 is unreliable, so take samples by relative order
      const times = []; profile.samples.forEach((id, i) => { t += profile.timeDeltas[i]; times.push([t, id]) })
      const origin = times[0][0]; const w0 = (st - res.t0) * 1000, w1 = w0 + dur * 1000
      for (const [tt, id] of times) { const rel = tt - origin; if (rel < w0 - 20000 || rel > w1 + 20000) continue
        const n = byId.get(id); const k = `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').pop()}:${n.callFrame.lineNumber}`; self.set(k, (self.get(k) || 0) + 100)
        const seen = new Set(); let cur = id; while (cur != null) { const m = byId.get(cur); const kk = `${m.callFrame.functionName || '(anon)'} ${m.callFrame.url.split('/').pop()}:${m.callFrame.lineNumber}`; if (!seen.has(kk)) { incl.set(kk, (incl.get(kk) || 0) + 100); seen.add(kk) } cur = parent.get(cur) } }
      console.log(' self:', [...self].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, us]) => `${(us / 1000).toFixed(0)}ms ${k}`).join(' | '))
      console.log(' incl:', [...incl].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, us]) => `${(us / 1000).toFixed(0)}ms ${k}`).join(' | '))
    }
  }
  await browser.close()
})()
