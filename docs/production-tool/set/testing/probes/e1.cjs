const { chromium } = require('playwright')
const port = process.argv[2] || '8778'
;(async () => {
  const out = {}
  for (const [name, mk] of [['one4.5M', () => ({ site: { w: 100, d: 100 }, items: [{ id: 'ok', kind: 'stall', at: [0, 0] }, { id: 'bigrow', kind: 'stall_grid', at: [20, 20], rows: 2, cols: 2, names: Array.from({ length: 4.5e6 }, (_, i) => 'n' + i) }] })],
    ['two3.9M', () => ({ site: { w: 100, d: 100 }, items: [{ id: 'ok', kind: 'stall', at: [0, 0] }, ...[1, 2].map((k) => ({ id: 'b' + k, kind: 'stall_grid', at: [20 * k, 20], rows: 2, cols: 2, names: Array.from({ length: 3.9e6 }, (_, i) => 'n' + i) }))] })],
    ['forty150k', () => ({ site: { w: 100, d: 100 }, items: [{ id: 'ok', kind: 'stall', at: [0, 0] }, ...Array.from({ length: 40 }, (_, k) => ({ id: 'g' + k, kind: 'stall_grid', at: [0, 0], rows: 2, cols: 2, names: Array.from({ length: 150000 }, (_, i) => 'n' + i) }))] })]]) {
    out[name] = []
    for (let r = 0; r < 3; r++) {
      const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
      const p = await b.newPage(); await p.goto(`http://127.0.0.1:${port}/engine/run.html?w=800&h=450`); await p.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
      const res = await p.evaluate((src) => new Promise((res) => { const plan = (0, eval)('(' + src + ')')(); setTimeout(async () => { const t0 = performance.now(); const r = await runPlan(plan); const t1 = performance.now(); await new Promise((q) => setTimeout(q, 200)); const lt = SET.longTasks.filter((x) => x.start >= t0 - 1 && x.start <= t1); res({ max: Math.round(Math.max(0, ...lt.map((x) => x.ms))), ms: Math.round(t1 - t0), failed: !!r.failed, err: r.issues.filter((i) => i.level === 'error').map((i) => i.id + ': ' + i.msg.slice(0, 80)).slice(0, 3), built: r.counts }) }, 0) }), mk.toString())
      out[name].push(res); await b.close()
    }
    console.log(name, JSON.stringify(out[name].map((x) => x.max)), JSON.stringify(out[name][0]).slice(0, 400))
  }
  process.exit(0)
})()
