const { chromium } = require('playwright'); const fs = require('fs')
;(async () => {
  const { adapt } = await import('./adapter.mjs')
  const doc = JSON.parse(fs.readFileSync(__dirname + '/scenarios.json', 'utf8').replace(/:\s*Infinity/g, ': 1e999'))
  const { plan, images } = adapt(doc.scenarios.find((s) => s.id === 'S7'))
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const p = await b.newPage({ viewport: { width: 800, height: 450 } }); await p.goto('http://127.0.0.1:8765/engine/run.html?w=800&h=450'); await p.waitForFunction(() => window.ready === true)
  await p.evaluate(async ([plan, images]) => { const K = await import('../rt/checks-r.mjs'); K.makeImages(images); await runPlan(plan, { images: window.__images }) }, [plan, images])
  for (const t of [1.0, 2.0, 5.0, 6.0]) { await p.evaluate((t) => shoot('ground_cam', t), t); await p.screenshot({ path: `/tmp/claude-0/s/526803119763/scratchpad/s7_ground_t${t}.png` }) }
  await b.close()
})()
