const { chromium } = require('playwright')
;(async () => { const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const p = await b.newPage({ viewport: { width: 800, height: 600 } }); await p.goto('http://127.0.0.1:8776/engine/run.html?w=800&h=600'); await p.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  const plan = { name: 't', site: { w: 120, d: 120, use: 'outdoor' }, items: [{ id: 'tn', kind: 'tent', at: [0, 30], w: 10, d: 8, h: 5, openings: ['south'] }], cameras: [{ name: 'c', pos: [0, 1.7, 31], look: [0, 1.7, 60] }] }
  const r = await p.evaluate(async (ps) => { globalThis.__occDbg = []; await runPlan(JSON.parse(ps)); const C = SET.last.C; return { dbg: globalThis.__occDbg.slice(0, 50).map(([i, j, t, s]) => [i, j, t, s && { cx: +s.cx.toFixed(2), cz: +s.cz.toFixed(2), hw: +s.hw.toFixed(2), hd: +s.hd.toFixed(2), y0: +s.y0.toFixed(2), y1: +s.y1.toFixed(2), part: !!s.part }]), yaw: C.items.get('tn').pos.yaw } }, JSON.stringify(plan))
  console.log(JSON.stringify(r)); await b.close() })()
