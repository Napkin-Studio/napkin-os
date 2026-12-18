const { chromium } = require('playwright'); const SC = require('../../redteam5/scenarios.cjs')
const port = process.argv[2] || '8777'
const ring = (r, straight) => ({ name: 'ring', site: { w: 120, d: 120 }, items: [
  straight ? { id: 'ring', kind: 'path', points: [[-Math.PI * r, 0], [Math.PI * r, 0]], width: 2 } : { id: 'ring', kind: 'path', shape: 'circle', center: [0, 0], r, width: 2, samples: 128 },
  { id: 'ri', kind: 'stall_row', along: 'ring', side: 'both', size: [3, 2], setback: 0.5, gap: 2.5 }], cameras: [] })
;(async () => { const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const p = await b.newPage(); p.on('pageerror', (e) => console.log('PAGEERR', e.message)); await p.goto(`http://127.0.0.1:${port}/engine/run.html?w=800&h=600`); await p.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  const extra = { R14: ring(14), R14s: ring(14, true), R40: ring(40), R8: ring(8), BB: { name: 'bb', site: { w: 200, d: 200 }, items: [{ id: 'A', kind: 'stall', at: [0, 0], w: 8, d: 3 }, { id: 'B', kind: 'stall', at: [0, -4], w: 8, d: 3, yaw: 180 }], cameras: [] },
    GRID: { name: 'grid', site: { w: 200, d: 200 }, items: [{ id: 'g', kind: 'stall_grid', at: [0, 0], rows: 4, cols: 8 }], cameras: [] } }
  for (const [k, plan] of [...Object.entries(SC.fireLane), ...Object.entries(extra)]) {
    const r = await p.evaluate(([ps, da, dx]) => { if (da) globalThis.__DA = da; if (dx) globalThis.__DX = dx; const C = SET.compile(JSON.parse(ps)); return C.issues.filter((i) => ['fire_lane'].includes(i.check) || (i.level === 'error')).map((i) => `gap=${i.gap} ${i.msg.slice(0, 90)}`) }, [JSON.stringify(plan), +(process.argv[3]||0), +(process.argv[4]||0)])
    console.log(k, r.length, JSON.stringify(r.slice(0, 3)).slice(0, 300)) }
  await b.close() })()
