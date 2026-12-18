const { chromium } = require('playwright'); const SC = require('../../redteam5/scenarios.cjs')
;(async () => { const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const p = await b.newPage(); p.on('pageerror', (e) => console.log('PAGEERR', e.message)); await p.goto('http://127.0.0.1:8776/engine/run.html?w=800&h=600'); await p.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  const extra = { BB: { name: 'bb', site: { w: 200, d: 200 }, items: [{ id: 'A', kind: 'stall', at: [0, 0], w: 8, d: 3 }, { id: 'B', kind: 'stall', at: [0, -4], w: 8, d: 3, yaw: 180 }], cameras: [] },
    GRID: { name: 'grid', site: { w: 200, d: 200 }, items: [{ id: 'g', kind: 'stall_grid', at: [0, 0], rows: 4, cols: 8 }], cameras: [] } }
  for (const [k, plan] of [...Object.entries(SC.fireLane), ...Object.entries(extra)]) {
    const r = await p.evaluate((ps) => { const C = SET.compile(JSON.parse(ps)); return C.issues.filter((i) => ['fire_lane', 'overlap', 'blocked_path'].includes(i.check) || (i.level === 'error')).map((i) => `${i.check} gap=${i.gap} ${i.msg.slice(0, 110)}`) }, JSON.stringify(plan))
    console.log(k, r.length, JSON.stringify(r).slice(0, 400)) }
  await b.close() })()
