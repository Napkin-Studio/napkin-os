const { chromium } = require('playwright')
const URL = 'http://127.0.0.1:8765/engine/run.html?w=800&h=450'
;(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } })
  await page.goto(URL); await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 }); await cdp.send('Profiler.start')
  const plan = { name: 'kv', site: { w: 200, d: 200 }, items: [{ id: 'kvwall', kind: 'led_wall', at: [0, 0], w: 16, h: 9, lift: 2, yaw: 0, art: { face: { image: 'kv', fit: 'cover' } } }], cameras: [{ name: 'c', pos: [0, 6, 30], look: [0, 6, 0], fov: 50 }] }
  const res = await page.evaluate(async ([p, wh]) => {
    const c = document.createElement('canvas'); c.width = wh[0]; c.height = wh[1]; const g = c.getContext('2d'); const gr = g.createLinearGradient(0, 0, wh[0], wh[1]); gr.addColorStop(0, '#E41E2B'); gr.addColorStop(1, '#1d1f24'); g.fillStyle = gr; g.fillRect(0, 0, wh[0], wh[1]); g.fillStyle = '#fff'; g.font = '900px sans-serif'; g.fillText('KEY VISUAL', 500, wh[1] / 2)
    const lt = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) lt.push([Math.round(e.startTime), Math.round(e.duration)]) }).observe({ type: 'longtask' })
    const t0 = performance.now()
    const r = await new Promise((res) => setTimeout(() => window.runPlan(p, { images: { kv: c } }).then(res), 0))
    await new Promise((r) => setTimeout(r, 300))
    return { t0: Math.round(t0), lt, issues: r.issues?.map((i) => i.msg) }
  }, [plan, [12000, 6750]])
  const { profile } = await cdp.send('Profiler.stop')
  console.log(JSON.stringify(res))
  // self time by function
  const self = new Map(), byId = new Map(profile.nodes.map((n) => [n.id, n]))
  const dt = profile.timeDeltas; const counts = new Map()
  profile.samples.forEach((id, i) => counts.set(id, (counts.get(id) || 0) + (dt[i] || 0)))
  for (const [id, us] of counts) { const n = byId.get(id); const k = `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').pop()}:${n.callFrame.lineNumber}`; self.set(k, (self.get(k) || 0) + us) }
  console.log([...self].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([k, us]) => `${(us / 1000).toFixed(1)}ms ${k}`).join('\n'))
  await browser.close()
})()
