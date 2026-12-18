// Which slice is long? Patch MessageChannel: time from each resume to the next yield, labelled by the yield's stack.
const { chromium } = require('playwright'); const SC = require('../scenarios.cjs')
;(async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  for (const [k, plan] of Object.entries({ S7: SC.S7, v2: 'v2' })) {
    const p = await b.newPage({ viewport: { width: 1600, height: 900 } }); await p.goto('http://127.0.0.1:8765/engine/run.html'); await p.waitForFunction(() => window.ready === true)
    const r = await p.evaluate((plan) => new Promise((res) => setTimeout(async () => {
      if (plan === 'v2') plan = JSON.parse(JSON.stringify((await import('./plans.js')).v2))
      const log = []; let start = performance.now(); const O = MessagePort.prototype.postMessage
      MessagePort.prototype.postMessage = function (...a) { const now = performance.now(); log.push([Math.round(now - start), new Error().stack.split('\n').slice(2, 5).map((s) => s.trim().replace(/http:\/\/[^/]+\/engine\//, '')).join(' < ')]); return O.apply(this, a) }
      const OS = Object.getOwnPropertyDescriptor(MessagePort.prototype, 'onmessage')
      Object.defineProperty(MessagePort.prototype, 'onmessage', { set(f) { OS.set.call(this, (e) => { start = performance.now(); f(e) }) }, get() { return OS.get.call(this) } })
      SET.longTasks.length = 0; start = performance.now(); await runPlan(plan); log.push([Math.round(performance.now() - start), 'END'])
      setTimeout(() => res({ lt: SET.longTasks.map((x) => Math.round(x.ms)), slow: log.filter((x) => x[0] > 12).slice(0, 12) }), 300)
    }, 0)), plan)
    console.log(k, JSON.stringify(r, null, 1)); await p.close()
  }
  await b.close()
})()
