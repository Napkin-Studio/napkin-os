// POST-FREEZE diagnostic: why S11's 30,000 trees drew 2 triangles (not counted). node diag3.cjs
const { chromium } = require('playwright')
const { PRELUDE } = require('./scenarios.cjs')
const ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-precise-memory-info']
;(async () => {
  const b = await chromium.launch({ args: ARGS }); const page = await (await b.newContext({ viewport: { width: 1600, height: 900 } })).newPage()
  await page.goto('http://127.0.0.1:8765/engine/run.html?w=1600&h=900'); await page.waitForFunction(() => window.ready === true); await page.evaluate(PRELUDE)
  console.log(JSON.stringify(await page.evaluate(async () => {
    const H = window.H, o = {}
    for (const [k, items] of Object.entries({
      zone30k: [{ id: 'trees', kind: 'tree_scatter', n: 30000, zone: { at: [0, 0], w: 400, d: 400 } }],
      zone300: [{ id: 'trees', kind: 'tree_scatter', n: 300, zone: { at: [0, 0], w: 400, d: 400 } }],
      ring30k: [{ id: 'trees', kind: 'tree_scatter', n: 30000, ring: [0, 0, 100, 240] }],
    })) {
      const r = await runPlan({ name: k, site: { w: 500, d: 500 }, items, cameras: [{ name: 'air', pos: [0, 250, -350], look: [0, 0, 0], fov: 60 }, { name: 'mid', pos: [0, 30, -230], look: [0, 0, 0], fov: 60 }] })
      const s = H.shot('air'), m = H.shot('mid')
      o[k] = { failed: !!r.failed, counts: r.counts, parts: r.parts, issues: H.slim(r).map((i) => i.check + ':' + i.id + ':' + i.msg.slice(0, 120)), air: [s.calls, s.tris], mid: [m.calls, m.tris], placed: SET.last.C.items.get('trees')?.placed, trees: SET.last.C.trees?.length }
    }
    return o
  }), null, 1)); await b.close()
})()
