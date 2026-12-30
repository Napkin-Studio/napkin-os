// redteam5 diagnostics (post-freeze, not rows): locate long tasks, re-measure 1.5 with geometries on the GPU,
// time single and spaced big replaces. Writes diag.json.
'use strict'
const fs = require('fs'), path = require('path')
const { chromium } = require('playwright')
const S = require('./scenarios.cjs')
const ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-precise-memory-info']
const URL = 'http://127.0.0.1:8765/engine/run.html?w=1600&h=900'
const OUT = path.join(__dirname, 'diag.json'), D = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {}
const HELP = fs.readFileSync(path.join(__dirname, 'run.cjs'), 'utf8').match(/const HELPERS = `([\s\S]*?)`\n/)[1]
async function page(b) { const p = await b.newPage({ viewport: { width: 1600, height: 900 } }); await p.goto(URL); await p.waitForFunction(() => window.ready === true, null, { timeout: 180000 }); await p.evaluate(HELP); p.setDefaultTimeout(600000); return p }
const PHASED = ({ plan }) => new Promise((res) => setTimeout(async () => {
  globalThis.__phases = []; globalThis.__compileProf = []
  const t0 = performance.now(); const r = await runPlan(plan); const t1 = performance.now(); await __rt.sleep(400)
  const lt = SET.longTasks.filter((x) => x.start >= t0 - 5 && x.start <= t1 + 5)
  const ph = globalThis.__phases.map(([k, t]) => [k, +(t - t0).toFixed(0)])
  res({ ms: Math.round(t1 - t0), phases: ph, lt: lt.map((x) => ({ at: +(x.start - t0).toFixed(0), ms: Math.round(x.ms) })), prof: globalThis.__compileProf.slice(0, 30), failed: !!r.failed })
}, 30))
const want = process.argv.slice(2)
;(async () => {
  const b = await chromium.launch({ args: ARGS })
  if (!want.length || want.includes('gps')) { const p = await page(b); D.gps = []; for (let i = 0; i < 3; i++) D.gps.push(await p.evaluate(PHASED, { plan: S.gpsPlan() })); await p.close() }
  if (!want.length || want.includes('tex')) { const p = await page(b); D.tex = await p.evaluate(PHASED, { plan: S.textureFlood }); await p.close() }
  if (!want.length || want.includes('poles')) { const p = await page(b); D.poles = await p.evaluate(PHASED, { plan: S.extremePoles }); await p.close() }
  if (!want.length || want.includes('mem')) {
    const p = await page(b); const v2 = await p.evaluate(async () => (await import('./plans.js')).v2)
    D.mem15 = []
    for (let i = 0; i < 6; i++) D.mem15.push(await p.evaluate(async (v2) => { await runPlan(v2); for (const n of __rt.camNames()) shoot(n, 10); return __rt.mem() }, v2))
    await p.close()
  }
  if (!want.length || want.includes('replace')) {
    const p = await page(b)
    await p.evaluate((spec) => { window.__imgcache = { bigRed: __rt.mkImage(spec.bigRed), bigBlue: __rt.mkImage(spec.bigBlue), smallStart: __rt.mkImage(spec.smallStart) } }, S.imageSpecs)
    const build = () => p.evaluate(async (plan) => { await runPlan(plan, { images: { start: window.__imgcache.smallStart } }) }, S.imgSwap)
    D.replace = {}
    await build(); D.replace.one = []
    for (let i = 0; i < 3; i++) D.replace.one.push(await p.evaluate(() => __rt.timed(async () => { const r = SET.last.atlas.replace('b.face', window.__imgcache[Math.random() < 0.5 ? 'bigRed' : 'bigBlue']); if (r?.done) await r.done; return 1 })))
    await build()
    D.replace.spaced = await p.evaluate(() => __rt.timed(async () => { const ds = []; for (let i = 0; i < 10; i++) { await __rt.sleep(0); const r = SET.last.atlas.replace('b.face', i % 2 ? window.__imgcache.bigBlue : window.__imgcache.bigRed); if (r?.done) ds.push(r.done) } return (await Promise.all(ds)).map((d) => !!d.superseded) }))
    await build()
    D.replace.sameTask10 = await p.evaluate(() => __rt.timed(async () => { const ds = []; for (let i = 0; i < 10; i++) { const r = SET.last.atlas.replace('b.face', i % 2 ? window.__imgcache.bigBlue : window.__imgcache.bigRed); if (r?.done) ds.push(r.done) } return (await Promise.all(ds)).map((d) => !!d.superseded) }))
    for (const k of ['one']) D.replace[k] = D.replace[k].map((x) => ({ ms: x.ms, maxLT: x.maxLT, lt: x.lt }))
    for (const k of ['spaced', 'sameTask10']) D.replace[k] = { ms: D.replace[k].ms, maxLT: D.replace[k].maxLT, lt: D.replace[k].lt, r: D.replace[k].r }
    await p.close()
  }
  if (!want.length || want.includes('fp8')) {
    const p = await page(b)
    D.fp8 = await p.evaluate((plan) => { const C = SET.compile(plan); const g = C.items.get('g1'), f = C.items.get('f'); return { opening: g.opening, foots: g.foots, gaps: f.gaps, overlap: C.issues.filter((i) => i.check === 'overlap').map((i) => i.msg) } }, S.fencePath.FP8)
    D.wheel = await p.evaluate(() => { const C = SET.compile({ name: 'w', site: { w: 100, d: 100 }, items: [{ id: 'w', kind: 'wheel', at: [0, 0], gondolas: 0 }] }); return C.issues.map((i) => i.check + ': ' + i.msg) })
    await p.close()
  }
  if (!want.length || want.includes('zero')) {
    const p = await page(b), out = {}
    for (const variant of ['with_zero', 'without_zero', 'zero_last']) {
      let plan = JSON.parse(JSON.stringify(S.imgBasic))
      if (variant === 'without_zero') plan.items = plan.items.filter((x) => x.id !== 'b_zero')
      if (variant === 'zero_last') { const z = plan.items.find((x) => x.id === 'b_zero'); plan.items = plan.items.filter((x) => x.id !== 'b_zero').concat([{ ...z, at: [45, 0] }]) }
      out[variant] = await p.evaluate(async ({ plan, spec }) => {
        const images = {}; for (const k of ['tiny', 'clear', 'word', 'zero', 'tall', 'wide']) images[k] = __rt.mkImage(spec[k])
        const r = await runPlan(plan, { images }); shoot('front', 10); const d = pixels()
        const o = {}
        for (const it of plan.items) { if (it.kind !== 'banner') continue; const [x, y] = SET.S.project(it.at[0], 2.5, it.at[1], SET.last.C.cams.find((c) => c.name === 'front')); const i = (y * SET.W + x) * 4; o[it.id] = [d[i], d[i + 1], d[i + 2]] }
        return { failed: !!r.failed, px: o, errors: r.issues.filter((i) => i.level === 'error').map((i) => i.check + '(' + i.id + ')') }
      }, { plan, spec: S.imageSpecs })
      await p.screenshot({ path: path.join(__dirname, 'shots', 'D_zero_' + variant + '.png') })
    }
    D.zero = out; await p.close()
  }
  await b.close(); fs.writeFileSync(OUT, JSON.stringify(D, null, 1)); console.log(JSON.stringify(D).slice(0, 4000))
})()
