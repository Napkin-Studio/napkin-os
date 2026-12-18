const { chromium } = require('playwright')
;(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } }); const errs = []; page.on('pageerror', (e) => errs.push(e.message))
  await page.goto('http://127.0.0.1:8765/engine/run.html?w=800&h=450'); await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  const r = await page.evaluate(async () => {
    const { v2 } = await import('/engine/plans.js')
    const t = performance.now(); const C = SET.compile(v2); const ms = performance.now() - t
    const v2i = C.issues.map((i) => i.check + ':' + i.id)
    const arch = { name: 'a', site: { w: 60, d: 60 }, items: [{ id: 'ar', kind: 'arch', at: [0, 0], span: 10, h: 6 }, { id: 'st', kind: 'stage', at: [0, 20], w: 14, d: 8, h: 8 }, { id: 'fe', kind: 'fence', points: [[-10, -10], [10, -10]], wrap: { text: 'WRAP', h: 2 } }],
      cameras: [{ name: 'behind', pos: [0, 1.5, -9], look: [0, 1.5, -30], fov: 45 }, { name: 'free', pos: [0, 3, -25], look: [0, 3, 0], fov: 50 }],
      camera_paths: [{ name: 'through_top', keys: [{ t: 0, pos: [0, 0, -10], look: [0, 0, 10] }, { t: 4, pos: [0, 0, 10], look: [0, 0, 30] }] }, { name: 'under', keys: [{ t: 0, pos: [0, 3, -10], look: [0, 3, 10] }, { t: 4, pos: [0, 3, 8], look: [0, 3, 30] }] }] }
    const C2 = SET.compile(arch)
    const ah = C2.items.get('ar').h
    arch.camera_paths[0].keys.forEach((k) => (k.pos[1] = ah - 0.2))
    const C3 = SET.compile(arch)
    return { v2ms: Math.round(ms), v2issues: v2i, archH: ah, issues: C3.issues.filter((i) => /camera|occl|clip/.test(i.check)).map((i) => i.check + ' ' + i.msg) }
  })
  console.log(JSON.stringify(r, null, 1), errs); await browser.close()
})()
