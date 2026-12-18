const { chromium } = require('playwright')
;(async () => {
  const dsf = +(process.argv[2] || 1)
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1920, height: 1200 }, deviceScaleFactor: dsf })
  await p.goto('http://127.0.0.1:8766/ui/set-ui-booth.html'); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(500)
  for (const id of ['s1', 's2', 's3', 's4', 's5']) {
    const box = await p.evaluate((id) => { const s = document.getElementById(id), n = s.nextElementSibling; const a = s.getBoundingClientRect(), c = n.getBoundingClientRect(); return { x: 0, y: a.top + scrollY, width: 1920, height: c.bottom - a.top } }, id)
    await p.screenshot({ path: `ui/booth/${id}${dsf > 1 ? '@2x' : ''}.png`, clip: box, fullPage: true }); console.log(id, box.height)
  }
  await b.close()
})()
