const { chromium } = require('playwright')
;(async () => { const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const p = await b.newPage({ viewport: { width: 800, height: 600 } }); p.on('pageerror', (e) => console.log('PAGEERR', e.message)); await p.goto('http://127.0.0.1:8765/' + (process.argv[2] || 'engine') + '/run.html?w=800&h=600'); await p.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  const plan = { name: 'at', site: { w: 200, d: 200, use: 'outdoor' }, items: [{ id: 'gate', kind: 'arch', at: [0, 0], span: 18, h: 9, face: 'south' }], cameras: [],
    camera_paths: [{ name: 'arch_top', keys: [{ t: 0, pos: [0, 9, -15], look: [0, 9, 0] }, { t: 6, pos: [0, 9, 15], look: [0, 9, 30] }] }] }
  const r = await p.evaluate(async (ps) => { const r = await runPlan(JSON.parse(ps)); const C = SET.last.C; const rec = C.items.get('gate');
    const parts = C.parts.list.filter((q) => String(q.sid).startsWith("gate") && Math.abs(q.m.elements[12]) < 2.5).map((q) => { const e = q.m.elements; return [q.prim, +e[13].toFixed(2), +Math.hypot(e[4], e[5], e[6]).toFixed(2), +e[12].toFixed(2), +e[14].toFixed(2), +Math.hypot(e[0],e[1],e[2]).toFixed(2), +Math.hypot(e[8],e[9],e[10]).toFixed(2)] })
    return { issues: r.issues.map((i) => `${i.check} ${i.id}: ${i.msg}`), solids: rec.solids, parts } }, JSON.stringify(plan))
  console.log(JSON.stringify(r, null, 0)); await b.close() })()
