// Supplementary minimal repros (exploratory): a single long path segment; table_rule zone sizes vs build time.
const { chromium } = require('playwright')
const ARGS = ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist','--enable-precise-memory-info']
;(async () => {
  const b = await chromium.launch({ args: ARGS })
  const p = await b.newPage({ viewport: { width: 800, height: 450 } }); await p.goto('http://127.0.0.1:8765/engine/run.html?w=800&h=450'); await p.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  const run = (plan, ms = 60000) => p.evaluate(([plan, ms]) => Promise.race([new Promise((res) => setTimeout(async () => { const t0 = performance.now(); try { const r = await runPlan(plan); res({ ok: true, ms: Math.round(performance.now() - t0), issues: r.issues.slice(0, 3).map((i) => i.check + ':' + i.id + ': ' + i.msg.slice(0, 100)), counts: r.counts }) } catch (e) { res({ ok: false, ms: Math.round(performance.now() - t0), err: String(e).slice(0, 120) }) } }, 0)), new Promise((r) => setTimeout(() => r({ timeout: ms }), ms))]), [plan, ms])
  for (const L of [100000, 150000, 198000]) console.log('path segment', L, JSON.stringify(await run({ site: { w: 300, d: 300 }, items: [{ id: 'p', kind: 'path', points: [[-L / 2, 0], [L / 2, 0]], width: 6 }, { id: 'ok', kind: 'stall', at: [0, 0] }] })))
  for (const W of [1000, 3000, 6000]) { const r = await run({ site: { w: 300, d: 300 }, items: [{ id: 'tz', kind: 'table_rule', zone: { at: [0, 0], w: W, d: W }, per_m2: 15, max: 40 }, { id: 'ok', kind: 'stall', at: [0, 0] }] }, 60000); const lt = await p.evaluate(() => Math.round(Math.max(0, ...SET.longTasks.slice(-5).map((x) => x.ms)))); console.log('table zone', W, JSON.stringify(r), 'recent max task', lt); if (r.timeout) break }
  await b.close()
})()
