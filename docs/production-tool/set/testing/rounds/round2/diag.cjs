// Post-run diagnostics (NOT scored; written after results, to find minimal repros). Output: diag.json
const { chromium } = require('playwright'); const fs = require('fs'), path = require('path')
const SC = require('./scenarios.cjs')
const ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-precise-memory-info']
const BASE = 'http://127.0.0.1:8765/engine/run.html'
const timeout = (ms) => new Promise((r) => setTimeout(() => r({ timedOut: true }), ms))
async function page(b) { const p = await (await b.newContext({ viewport: { width: 800, height: 450 }, deviceScaleFactor: 1 })).newPage(); await p.goto(BASE + '?w=800&h=450'); await p.waitForFunction(() => window.ready === true); return p }
const out = {}
;(async () => {
  const b = await chromium.launch({ args: ARGS }); const p = await page(b)
  // 1. which camera-path durations make compile throw? one path, two keys, nothing else on the site
  out.pathCrash = await p.evaluate(() => {
    const r = {}
    for (const T of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15, 20, 30]) { try { SET.compile({ site: { w: 100, d: 100 }, items: [], camera_paths: [{ name: 'm', keys: [{ t: 0, pos: [0, 5, 0] }, { t: T, pos: [10, 5, 0] }] }] }, { mode: 'block' }); r[T] = 'ok' } catch (e) { r[T] = 'THROWS ' + e.message } }
    return r
  })
  // 2. S10 with one path at a time (what the sampling would have said)
  out.s10each = await p.evaluate((plan) => {
    const r = {}
    for (const cp of plan.camera_paths) { try { const C = SET.compile({ ...plan, camera_paths: [cp] }, { mode: 'block' }); r[cp.name] = C.issues.filter((i) => i.check === 'camera_path_collides').map((i) => i.msg) } catch (e) { r[cp.name] = 'THROWS ' + e.message } }
    // the same fast move with its end key at t = 2.05 (not crashing), to see the sampling alone
    const fast = { name: 'fpv_fast_b', keys: [{ t: 0, pos: [0, 4, -100] }, { t: 2.0000001, pos: [0, 4, -49.9999975] }] }
    try { const C = SET.compile({ ...plan, camera_paths: [fast] }, { mode: 'block' }); r.fpv_fast_b = C.issues.filter((i) => i.check === 'camera_path_collides').map((i) => i.msg) } catch (e) { r.fpv_fast_b = 'THROWS ' + e.message }
    return r
  }, SC.S10)
  // 3. a valid sibling next to a crashing path: does anything build?
  out.siblingWithPath = await p.evaluate(() => { try { runPlan({ site: { w: 100, d: 100 }, items: [{ id: 'st', kind: 'stage', at: [0, -20] }], cameras: [{ name: 'c', pos: [0, 20, 40], look: [0, 0, 0] }], camera_paths: [{ name: 'm', keys: [{ t: 0, pos: [0, 5, 0] }, { t: 20, pos: [10, 5, 0] }] }] }); return 'built' } catch (e) { return 'THROWS: ' + e.message } })
  await p.context().close()
  // 4. how far out can a coordinate be before compile hangs (FootGrid walks cells one by one)?
  out.farCoord = {}
  for (const x of [1e6, 1e9, 1e12, 1e15, 1e16, 1e17]) {
    const bb = await chromium.launch({ args: ARGS }); const q = await page(bb); const t0 = Date.now()
    const r = await Promise.race([q.evaluate((x) => { try { SET.compile({ site: { w: 100, d: 100 }, items: [{ id: 'far', kind: 'prop', at: [x, 0] }] }, { mode: 'block' }); return 'returned' } catch (e) { return 'threw ' + e.message } }, x), timeout(8000)])
    out.farCoord[x] = r.timedOut ? 'HANG (>8 s)' : `${r} in ${Date.now() - t0} ms`
    await Promise.race([bb.close(), timeout(3000)]); try { bb.process?.()?.kill('SIGKILL') } catch {}
  }
  // 5. the S4 prompts: where do base and shuffle 1 differ?
  const b2 = await chromium.launch({ args: ARGS }); const p2 = await page(b2)
  const v2 = JSON.parse(await p2.evaluate(async () => JSON.stringify((await import('./plans.js')).v2))); v2.items.push(SC.S4extra)
  const prompts = []
  for (const plan of [v2, SC.shuffleKeys(v2, 1), SC.shuffleKeys(v2, 2)]) prompts.push(await p2.evaluate((plan) => { const C = SET.compile(plan, { mode: 'block' }); return SET.buildPrompt(C, plan) }, plan))
  const diffAt = (a, c) => { let i = 0; while (i < a.length && a[i] === c[i]) i++; return i }
  out.promptDiff = [1, 2].map((k) => { const i = diffAt(prompts[0], prompts[k]); return { variant: 'shuf' + k, firstDiffAt: i, base: prompts[0].slice(i - 40, i + 80), other: prompts[k].slice(i - 40, i + 80) } })
  // 6. the same stage art with its two keys in the other order: does the sign order in the prompt change?
  out.artOrder = await p2.evaluate(() => {
    const mk = (art) => ({ site: { w: 100, d: 100 }, items: [{ id: 's', kind: 'stage', at: [0, 0], art }] })
    const a = mk({ led: { text: 'AAA' }, tower: { text: 'BBB' } }), c = mk({ tower: { text: 'BBB' }, led: { text: 'AAA' } })
    return [SET.buildPrompt(SET.compile(a, { mode: 'block' }), a), SET.buildPrompt(SET.compile(c, { mode: 'block' }), c)].map((s) => /Signs read: (.*?)\./.exec(s)?.[1])
  })
  // 7. two relations: which one wins, by key order (minimal)
  out.relOrder = await p2.evaluate(() => {
    const mk = (rel) => ({ site: { w: 200, d: 200 }, items: [{ id: 'a', kind: 'tent', at: [0, 0], w: 6, d: 6 }, { id: 'b', kind: 'tent', at: [40, 40], w: 6, d: 6 }, { id: 'm', kind: 'tent', w: 4, d: 4, rel }] })
    return [mk({ east_of: 'a', south_of: 'b' }), mk({ south_of: 'b', east_of: 'a' })].map((pl) => { const r = SET.compile(pl, { mode: 'block' }).items.get('m'); return [r.pos.x, r.pos.z] })
  })
  await Promise.race([b2.close(), timeout(3000)])
  await b.close()
  fs.writeFileSync(path.join(__dirname, 'diag.json'), JSON.stringify(out, null, 1)); console.log(JSON.stringify(out, null, 1))
})()
