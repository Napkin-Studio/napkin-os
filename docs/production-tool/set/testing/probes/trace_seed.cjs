const { chromium } = require('playwright'); const G = require('../../fuzz/gen.cjs')
const seed = +process.argv[2] || 15, big = process.argv.includes('--big'), reps = +(process.argv[3]) || 8
;(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } })
  await page.goto('http://127.0.0.1:8765/engine/run.html?w=800&h=450'); await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  const plan = JSON.stringify(G.make(seed, { big }))
  const cdp = await page.context().newCDPSession(page)
  for (let rep = 0; rep < reps; rep++) {
    const events = []; cdp.on('Tracing.dataCollected', (d) => events.push(...d.value))
    const done = new Promise((r) => cdp.once('Tracing.tracingComplete', r))
    await cdp.send('Tracing.start', { categories: 'devtools.timeline,disabled-by-default-devtools.timeline,v8,v8.execute,blink.user_timing,gpu', transferMode: 'ReportEvents' })
    const lt = await page.evaluate(async (ps) => { const lt = []; const ob = new PerformanceObserver((l) => { for (const e of l.getEntries()) lt.push(Math.round(e.duration)) }); ob.observe({ type: 'longtask' }); await new Promise((res) => setTimeout(() => window.runPlan(JSON.parse(ps)).then(res), 0)); await new Promise((r) => setTimeout(r, 200)); ob.disconnect(); return lt }, plan)
    await cdp.send('Tracing.end'); await done; cdp.removeAllListeners('Tracing.dataCollected')
    // main thread of the renderer: the thread with the most RunTask
    const tasks = events.filter((e) => e.name === 'RunTask' && e.ph === 'X' && e.dur > 40000)
    const byTid = new Map(); for (const t of tasks) byTid.set(t.tid, (byTid.get(t.tid) || 0) + 1)
    console.log(`rep ${rep}: longtasks ${JSON.stringify(lt)}`)
    for (const t of tasks) {
      const kids = events.filter((e) => e.tid === t.tid && e.pid === t.pid && e.ph === 'X' && e.ts >= t.ts && e.ts + (e.dur || 0) <= t.ts + t.dur && e !== t && e.dur > 3000)
      const sum = new Map(); for (const k of kids) { const key = k.name + (k.args?.data?.functionName ? ':' + k.args.data.functionName : '') + (k.args?.data?.url ? '@' + String(k.args.data.url).split('/').pop() + ':' + k.args.data.lineNumber : ''); sum.set(key, Math.max(sum.get(key) || 0, k.dur)) }
      console.log(`  task ${(t.dur / 1000).toFixed(0)}ms tid ${t.tid}:`, [...sum].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, d]) => `${k} ${(d / 1000).toFixed(0)}`).join(' | '))
    }
  }
  await browser.close()
})()
