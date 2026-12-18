// POST-FREEZE diagnostic: the first frame after a build (not counted). node diag2.cjs
const { chromium } = require('playwright'); const fs = require('fs')
const { PRELUDE } = require('./scenarios.cjs')
const ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-precise-memory-info']
;(async () => { const all = []
  for (let i = 0; i < 3; i++) {
    const b = await chromium.launch({ args: ARGS }); const page = await (await b.newContext({ viewport: { width: 1600, height: 900 } })).newPage()
    await page.goto('http://127.0.0.1:8765/engine/run.html?w=1600&h=900'); await page.waitForFunction(() => window.ready === true); await page.evaluate(PRELUDE)
    all.push(await page.evaluate(async () => {
      const H = window.H, o = {}
      const plan = { name: 'rep', site: { w: 60, d: 40 }, items: [{ id: 'w', kind: 'led_wall', at: [0, 0], w: 12, h: 6.75, lift: 1, face: 'south', art: { face: { image: 'k' } } }], cameras: [{ name: 'c', pos: [0, 4, 14], look: [0, 4, 0], fov: 55 }] }
      await runPlan(plan, { images: { k: H.canvas(800, 450, 'K', 10) } })
      o.firstShoot = (await H.timed(async () => { window.shoot('c') })).maxLT
      o.secondShoot = (await H.timed(async () => { window.shoot('c') })).maxLT
      const id = [...SET.last.atlas.byId.keys()].map(String).find((k) => k.startsWith('w.')); const big = H.canvas(4000, 3000, 'BIG', 200, true)
      o.replace4000ThenShoot = (await H.timed(async () => { SET.last.atlas.replace(id, big); window.shoot('c') })).maxLT
      const v2 = await H.v2(); await runPlan(v2)
      o.v2FirstShootMain = (await H.timed(async () => { window.shoot('main') })).maxLT
      o.v2SecondShootMain = (await H.timed(async () => { window.shoot('main') })).maxLT
      o.v2FirstShootFood = (await H.timed(async () => { window.shoot('food') })).maxLT
      return o
    })); console.log(JSON.stringify(all[i])); await b.close()
  }
  fs.writeFileSync('diag2.json', JSON.stringify(all, null, 1)) })()
