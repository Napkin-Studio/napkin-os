const { chromium } = require('playwright')
;(async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const p = await b.newPage(); await p.goto('http://127.0.0.1:8765/engine/run.html?w=800&h=600'); await p.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  console.log(await p.evaluate(() => { const out = []
    for (let k = 0; k < 4; k++) { const c = document.createElement('canvas'); c.width = c.height = 4096
      let t = performance.now(); const x = c.getContext('2d'); const a = performance.now() - t
      t = performance.now(); x.fillStyle = '#f00'; x.fillRect(10, 10, 100, 100); const f = performance.now() - t
      t = performance.now(); x.fillRect(200, 10, 100, 100); x.font = '40px Geist'; x.fillText('hello', 300, 300); const g = performance.now() - t
      t = performance.now(); x.getImageData(0, 0, 1, 1); const r = performance.now() - t
      out.push([a, f, g, r].map((v) => v.toFixed(1))) }
    return JSON.stringify(out) }))
  await b.close() })()
