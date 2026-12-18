const { chromium } = require('playwright')
;(async () => { const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const p = await b.newPage({ viewport: { width: 800, height: 600 } }); p.on('pageerror', (e) => console.log('PAGEERR', e.message)); await p.goto('http://127.0.0.1:' + (process.argv[2] || 8776) + '/engine/run.html?w=800&h=600'); await p.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  for (const [label, tent, look] of [['open-south look out', { openings: ['south'] }, [0, 1.7, 60]], ['open-south look at back wall', { openings: ['south'] }, [0, 1.7, 0]], ['open-south look at east wall', { openings: ['south'] }, [40, 1.7, 31]], ['closed', {}, [0, 1.7, 60]], ['yaw90 open east look east', { openings: ['east'], yaw: 90 }, [40, 1.7, 30]], ['yaw90 open east look south', { openings: ['east'], yaw: 90 }, [0, 1.7, 60]]]) {
    const plan = { name: 't', site: { w: 120, d: 120, use: 'outdoor' }, items: [{ id: 'tn', kind: 'tent', at: [0, 30], w: 10, d: 8, h: 5, ...tent }], cameras: [{ name: 'c', pos: [0, 1.7, 31], look }] }
    const r = await p.evaluate(async (ps) => { const r = await runPlan(JSON.parse(ps)); return r.issues.filter((i) => i.id === 'c').map((i) => `${i.check}: ${i.msg}`) }, JSON.stringify(plan))
    console.log(label, JSON.stringify(r)) }
  await b.close() })()
