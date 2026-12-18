const { chromium } = require('playwright')
;(async () => { const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const p = await b.newPage({ viewport: { width: 800, height: 600 } }); p.on('pageerror', (e) => console.log('PAGEERR', e.message)); await p.goto('http://127.0.0.1:8765/engine/run.html?w=800&h=600'); await p.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  for (const [span, yaw] of [[10, 0], [18, 0], [12, 30], [6, 90]]) {
    const plan = { name: 'ag', site: { w: 200, d: 200 }, items: [
      { id: 'arch', kind: 'arch', at: [3.3, 0], span, h: 8, yaw },
      { id: 'f', kind: 'fence', points: [[-60, 0], [60, 0]], gaps: [{ item: 'arch' }] },
      { id: 'g', kind: 'gate', at: [0, 40] }, { id: 'f2', kind: 'fence', points: [[-60, 40], [60, 40]], gaps: [{ item: 'g' }] }],
      cameras: [{ name: 'c', pos: [0, 10, 40], look: [0, 3, 0] }] }
    const r = await p.evaluate(async (ps) => { const r = await runPlan(JSON.parse(ps)); const C = SET.last.C; return { issues: r.issues.map((i) => `${i.check} ${i.id}: ${i.msg}`), panels: C.items.get('f').panels, panels2: C.items.get('f2')?.panels, gaps: C.items.get('f').gaps } }, JSON.stringify(plan))
    console.log(span, yaw, JSON.stringify(r)) }
  await b.close() })()
