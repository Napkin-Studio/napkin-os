const { chromium } = require('playwright'); const SC = require('../../redteam5/scenarios.cjs')
const k = process.argv[2]
;(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  await page.goto('http://127.0.0.1:8765/engine/run.html?w=1600&h=900'); await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  let plan = SC[k]; if (typeof plan === 'function') plan = plan()
  // wrap generator steps: time each g.next() of compileSteps and keep the top stacks of slow ones
  const cdp = await page.context().newCDPSession(page); await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 }); await cdp.send('Profiler.start')
  const lt = await page.evaluate(async (ps) => { const t0 = performance.now(); await new Promise((ok) => setTimeout(() => window.runPlan(JSON.parse(ps)).then(ok), 0)); return SET.longTasks.filter((x) => x.start >= t0).map((x) => Math.round(x.ms)) }, JSON.stringify(plan))
  const { profile } = await cdp.send('Profiler.stop')
  const byId = new Map(profile.nodes.map((n) => [n.id, n])), self = new Map()
  profile.samples.forEach((id, i) => { const n = byId.get(id); const key = `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').pop()}:${n.callFrame.lineNumber + 1}`; self.set(key, (self.get(key) || 0) + (profile.timeDeltas[i] || 0)) })
  console.log('longtasks', JSON.stringify(lt))
  console.log([...self].filter(([k2]) => !/idle|program|garbage/.test(k2)).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k2, us]) => `${(us / 1000).toFixed(0)}ms ${k2}`).join('\n'))
  await browser.close()
})()
