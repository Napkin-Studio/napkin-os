// Post-freeze supplementary diagnostics (NOT pre-registered, NOT scored). Output: diag.json.
const { chromium } = require('playwright')
const fs = require('fs'), path = require('path')
const { PAGE_LIB } = require('./scenarios.cjs')
const { PAGE_H, ARGS, serverUp } = require('./run.cjs')
const OUT = path.join(__dirname, 'diag.json')

async function fresh(browser, base) {
  const ctx = await browser.newContext(); const page = await ctx.newPage()
  await page.goto(base + '/engine/run.html?w=1600&h=900'); await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  await page.evaluate(`(${PAGE_LIB.toString()})()`); await page.evaluate(`(${PAGE_H.toString()})()`)
  return { ctx, page }
}
const D = {}
D.memFair = async (H) => {
  // GPU memory with a full set of shots after every build (renderer.info.memory counts what was uploaded)
  const items = []
  for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) items.push({ id: `w${i}${j}`, kind: 'wheel', at: [-100 + i * 50, -100 + j * 50], r: 16, n: 96, gondolas: 24 })
  items.push({ id: 'crowd', kind: 'crowd_zone', zone: { at: [0, 0], w: 220, d: 220 }, n: 60000, density_max: 4 })
  const plan = { site: { w: 300, d: 300, use: 'outdoor' }, items, cameras: [{ name: 'aerial', pos: [0, 120, 200], look: [0, 0, 0], fov: 60 }, { name: 'ground', pos: [-125, 1.7, -125], look: [0, 10, 0], fov: 70 }] }
  const heavy = []; for (let k = 0; k < 4; k++) { await runPlan(plan); H.shootAll(); heavy.push(H.mem()) }
  const cols = ['#ff0000', '#00ff00', '#0000ff', '#ffff00', '#ff00ff']
  const P = (k) => ({ name: 'P' + k, site: { w: 300, d: 300, use: 'outdoor' }, items: [{ id: 'b', kind: 'banner', at: [0, 0], w: 4, h: 2, lift: 0.5, art: { face: { text: ' ', blank_ok: true, bg: cols[k] } } }], cameras: [{ name: 'cam', pos: [0, 1.5, 3.2], look: [0, 1.5, 0], fov: 60 }] })
  await runPlan(P(4)); shoot('cam'); const single = H.mem(); const single2 = (await runPlan(P(4)), shoot('cam'), H.mem())
  await Promise.all([0, 1, 2, 3, 4].map((k) => runPlan(P(k)))); shoot('cam'); const race = H.mem()
  await Promise.all([0, 1, 2, 3, 4].map((k) => runPlan(P(k)))); shoot('cam'); const race2 = H.mem()
  return { heavy, single, single2, race, race2, census: SET.S.census() }
}
D.promptMany = async (H) => {
  const many = { site: { w: 300, d: 300, use: 'outdoor' }, items: [{ id: 'g', kind: 'stall_grid', at: [0, 0], rows: 10, cols: 30, sign: { bg: '#E41E2B' }, names: Array.from({ length: 300 }, (_, k) => 'Stall name number ' + k) }, { id: 'lng', kind: 'stall', at: [0, 120], art: { fascia: { text: 'x'.repeat(100000) } } }] }
  await runPlan(many); const p = SET.buildPrompt(SET.last.C, SET.last.plan)
  return { len: p.length, more: (/\+ (\d+) more/.exec(p) || [])[1], head: p.slice(0, 60), tail: p.slice(-60) }
}
D.tooBig = async (H) => {
  const plan = { site: { w: 60, d: 40, use: 'outdoor' }, items: [{ id: 'before', kind: 'stall', at: [-10, 0] }, { id: 'huge', kind: 'stall', at: [0, 0], note: new Array(4100000).fill(0) }, { id: 'after', kind: 'stall', at: [10, 0] }], cameras: [{ name: 'c', pos: [0, 20, 30], look: [0, 0, 0] }] }
  const b = await runPlan(plan)
  return { failed: b.failed, items: [...SET.last.C.items.keys()], site: SET.last.C.site, issues: b.issues.map((i) => [i.check, i.id, i.level, i.msg.slice(0, 120)]) }
}
D.badBlob = async (H) => {
  const b = await runPlan({ site: { w: 40, d: 40 }, items: [{ id: 'a', kind: 'stall', at: [0, 0] }] }, { images: { x: new Blob(['not a picture'], { type: 'image/png' }) } })
  return { failed: b.failed, issues: b.issues.map((i) => [i.check, i.msg.slice(0, 120)]) }
}
D.wrapCold = async (H) => {
  const imgs = {}; for (let k = 0; k < 24; k++) imgs['sp' + k] = L.canvas(3000, 1000, `hsl(${k * 15}, 80%, 50%)`)
  const wrapPlan = { site: { w: 200, d: 100, use: 'outdoor' }, items: [{ id: 'fw', kind: 'fence', points: [[-60, 0], [60, 0]], wrap: { h: 1, images: Array.from({ length: 24 }, (_, k) => ({ image: 'sp' + k })) } }], cameras: [{ name: 'c', pos: [0, 2, 15], look: [0, 1, 0] }] }
  const t = await H.timed(() => runPlan(wrapPlan, { images: imgs })); const t2 = await H.timed(() => runPlan(wrapPlan, { images: imgs }))
  return { cold: { lt: t.longTasks, prof: t.prof }, warm: { lt: t2.longTasks, prof: t2.prof } }
}

;(async () => {
  let base = 'http://127.0.0.1:8765'; if (!(await serverUp(base))) base = 'http://127.0.0.1:8775'
  const want = process.argv.slice(2), out = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {}
  const browser = await chromium.launch({ args: ARGS })
  for (const name of Object.keys(D).filter((k) => !want.length || want.includes(k))) {
    const reps = name === 'wrapCold' ? 5 : 1; out[name] = []
    for (let i = 0; i < reps; i++) {
      const { ctx, page } = await fresh(browser, base)
      let cdp = null
      if (name === 'wrapCold' && i === 0) { cdp = await ctx.newCDPSession(page); const ev = []; cdp.on('Tracing.dataCollected', (d) => ev.push(...d.value)); cdp._ev = ev; await cdp.send('Tracing.start', { categories: 'devtools.timeline,disabled-by-default-devtools.timeline,v8.execute,blink', transferMode: 'ReportEvents' }) }
      try { out[name].push(await page.evaluate(async (src) => (0, eval)('(' + src + ')')(window.H), D[name].toString())) } catch (e) { out[name].push({ error: String(e).slice(0, 500) }) }
      if (cdp) {
        const done = new Promise((r) => cdp.once('Tracing.tracingComplete', r)); await cdp.send('Tracing.end'); await done
        // long main-thread tasks and the JS functions inside them
        const ev = cdp._ev, tasks = ev.filter((e) => e.name === 'RunTask' && e.dur > 40000).map((e) => ({ ts: e.ts, ms: Math.round(e.dur / 1000), tid: e.tid }))
        const inside = (t) => ev.filter((e) => e.tid === t.tid && e.ts >= t.ts && e.ts < t.ts + t.ms * 1000 && e.dur > 5000 && e.name !== 'RunTask').map((e) => [e.name, Math.round(e.dur / 1000), e.args?.data?.functionName || e.args?.data?.url?.split('/').pop() || ''])
        out[name + '_trace'] = tasks.map((t) => ({ ...t, inside: inside(t).slice(0, 25) }))
        fs.writeFileSync(path.join(__dirname, 'trace-wrapCold.json'), JSON.stringify(ev))
      }
      await ctx.close()
    }
    fs.writeFileSync(OUT, JSON.stringify(out, null, 1)); console.log(name, 'done')
  }
  await browser.close()
})()
