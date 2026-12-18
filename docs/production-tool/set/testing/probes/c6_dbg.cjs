const { chromium } = require('playwright')
;(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } })
  await page.goto('http://127.0.0.1:8765/engine/run.html?w=800&h=450'); await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  const r = await page.evaluate(async () => {
    const plan = { name: 'a', site: { w: 60, d: 60 }, items: [{ id: 'fe', kind: 'fence', points: [[-10, -10], [10, -10]], wrap: { text: 'WRAP', h: 2 } }], cameras: [{ name: 'behind', pos: [0, 1.5, -9], look: [0, 1.5, -30], fov: 45 }] }
    const C = SET.compile(plan)
    const ps = C.parts.list.filter((p) => String(p.sid).startsWith('fe')).slice(0, 6).map((p) => [p.sid, p.prim, Array.from(p.m.elements).map((v) => +v.toFixed(2))])
    const rec = C.items.get('fe')
    return { n: C.parts.list.length, ps, rec: rec && { kind: rec.kind, solids: rec.solids?.length, foots: rec.foots?.length }, issues: C.issues.map((i) => i.check + ' ' + i.msg) }
  })
  console.log(JSON.stringify(r, null, 1)); await browser.close()
})()
