// POST-FREEZE diagnostics for T4/T6 attribution (not counted). node diag.cjs
const { chromium } = require('playwright'); const fs = require('fs')
const { PRELUDE } = require('./scenarios.cjs')
const ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-precise-memory-info']
const one = async () => {
  const b = await chromium.launch({ args: ARGS }); const page = await (await b.newContext({ viewport: { width: 1600, height: 900 } })).newPage()
  await page.goto('http://127.0.0.1:8765/engine/run.html?w=1600&h=900'); await page.waitForFunction(() => window.ready === true); await page.evaluate(PRELUDE)
  const o = await page.evaluate(async () => {
    const H = window.H, o = {}
    const plan = { name: 'rep', site: { w: 60, d: 40 }, items: [{ id: 'w', kind: 'led_wall', at: [0, 0], w: 12, h: 6.75, lift: 1, face: 'south', art: { face: { image: 'k' } } }], cameras: [{ name: 'c', pos: [0, 4, 14], look: [0, 4, 0], fov: 55 }] }
    const images = { k: H.canvas(800, 450, 'K', 10) }
    await runPlan(plan, { images }); window.shoot('c')
    const id = () => [...SET.last.atlas.byId.keys()].map(String).find((k) => k === 'w' || k.startsWith('w.'))
    o.shootOnlyBefore = (await H.timed(async () => { window.shoot('c') })).maxLT
    const big = H.canvas(4000, 3000, 'BIG', 200, true)
    o.replace4000 = (await H.timed(async () => { const r = SET.last.atlas.replace(id(), big); return !!r?.pending })).maxLT
    o.shootAfter4000 = (await H.timed(async () => { window.shoot('c') })).maxLT
    const mid = H.canvas(2000, 1500, 'MID', 100, true)
    o.replace2000 = (await H.timed(async () => { SET.last.atlas.replace(id(), mid) })).maxLT
    SET.clearArtSwaps()
    o.rebuildNoSwap = (await H.timed(async () => { await runPlan(plan, { images }) })).maxLT
    const huge = H.canvas(9000, 5000, 'HUGE', 60, true)
    const r = SET.last.atlas.replace(id(), huge); o.hugePending = !!r?.pending; o.hugeReplaceMax = 0
    if (r?.pending) o.hugeDone = (await H.timed(async () => { await r.done })).maxLT
    o.rebuildAfterHuge = (await H.timed(async () => { await runPlan(plan, { images }) })).maxLT
    o.rebuildAfterHuge2 = (await H.timed(async () => { await runPlan(plan, { images }) })).maxLT
    return o
  })
  await b.close(); return o
}
;(async () => { const all = []; for (let i = 0; i < 3; i++) { const o = await one(); all.push(o); console.log(JSON.stringify(o)) } fs.writeFileSync('diag.json', JSON.stringify(all, null, 1)) })()
