const { chromium } = require('playwright')
;(async () => { const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const p = await b.newPage({ viewport: { width: 800, height: 600 } }); p.on('pageerror', (e) => console.log('PAGEERR', e.message)); await p.goto('http://127.0.0.1:8765/engine/run.html?w=800&h=600'); await p.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  const plan = { name: 'zeros', site: { w: 200, d: 200 }, items: [
    { id: 'wh', kind: 'wheel', at: [0, -40], r: 12, gondolas: 0 },
    { id: 'p1', kind: 'path', points: [[-80, 60], [80, 60]], width: 4 },
    { id: 'cz', kind: 'crowd_zone', zone: { at: [-40, 20], w: 20, d: 10 }, n: 0 },
    { id: 'st', kind: 'stall', at: [40, 20] },
    { id: 'q', kind: 'queue', for: 'st', n: 0 },
    { id: 'wk', kind: 'walk', along: 'p1', n: 0 },
    { id: 'tr', kind: 'table_rule', zone: { at: [60, -40], w: 10, d: 10 }, count: 0 },
    { id: 'ts', kind: 'tree_scatter', points: [[-80, -80], [-60, -60]], n: 0 },
    { id: 'sr', kind: 'shop_row', along: 'p1', n: 0 },
    { id: 'bad', kind: 'stall', at: [0, 0], w: 0 }],
    cameras: [{ name: 'c', pos: [0, 20, 90], look: [0, 0, 0] }, { name: 'g', attach: 'wh.gondola[0]', pos: [0, 0, 0], look: [0, 0, -5] }] }
  const r = await p.evaluate(async (ps) => { const r = await runPlan(JSON.parse(ps)); const s = shoot('c', 10); return { failed: r.failed, people: r.people, parts: r.parts, issues: r.issues.map((i) => `${i.check} ${i.id}: ${i.msg}`).slice(0, 20), calls: s?.calls } }, JSON.stringify(plan))
  console.log(JSON.stringify(r, null, 1)); await b.close() })()
