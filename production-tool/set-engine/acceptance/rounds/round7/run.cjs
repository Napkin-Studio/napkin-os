// Harness: node run.cjs [ids...]   (default: all non-timing scenarios; 'timing' = T1..T6; 'trace' = traced runs)
const { chromium } = require('playwright')
const fs = require('fs'), path = require('path')
const { PRELUDE, scenarios, timing } = require('./scenarios.cjs')
const BASE = process.env.SET_BASE || 'http://127.0.0.1:8765'
const URL = BASE + '/engine/run.html?w=1600&h=900'
const ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-precise-memory-info']
const OUT = path.join(__dirname, 'results.json')
const R = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : { scenarios: {}, timing: {}, meta: {} }
const save = () => fs.writeFileSync(OUT, JSON.stringify(R, null, 1))
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)

async function newPage(browser, sc, k) {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } })
  const page = await ctx.newPage(); const consoleErr = []
  page.on('console', (m) => { if (m.type() === 'error') consoleErr.push(m.text().slice(0, 300)) })
  page.on('pageerror', (e) => consoleErr.push('pageerror: ' + String(e).slice(0, 300)))
  await page.goto(URL, { timeout: 120000 })
  await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  await page.evaluate(PRELUDE)
  // post-freeze fix 1: scenarios.cjs S4 calls the Node-side helper site(); define the same function in the page
  await page.evaluate('window.site = (w, d, use) => (use ? { w, d, use } : { w, d })')
  if (sc.plan) await page.evaluate((p) => { window.__plan = p }, sc.plan)
  return { ctx, page, consoleErr }
}
function withTimeout(p, ms, what) { let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error('TIMEOUT ' + what + ' after ' + ms + ' ms')), ms) })]).finally(() => clearTimeout(t)) }

async function runScenario(sc, browserShared) {
  const res = { obs: [], errors: [], console: [], ms: [] }
  for (let k = 0; k < sc.pages.length; k++) {
    let browser = browserShared, own = false
    if (sc.hostile || sc.timing) { browser = await chromium.launch({ args: ARGS }); own = true }
    const t0 = Date.now()
    try {
      const { ctx, page, consoleErr } = await withTimeout(newPage(browser, sc, k), 180000, 'page load')
      try {
        const o = await withTimeout(page.evaluate('(' + sc.pages[k].toString() + ')(window.H)'), sc.timeoutMs, sc.id + ' page ' + k)
        res.obs[k] = o
      } catch (e) { res.obs[k] = null; res.errors.push('page ' + k + ': ' + String(e.message || e).slice(0, 500)) }
      try { await withTimeout(page.screenshot({ path: path.join(__dirname, 'shots', `${sc.id}-p${k}.png`) }), 30000, 'shot') } catch {}
      res.console.push(consoleErr.slice(0, 20))
      await ctx.close().catch(() => {})
    } catch (e) { res.obs[k] = null; res.errors.push('page ' + k + ' setup: ' + String(e.message || e).slice(0, 500)) }
    res.ms.push(Date.now() - t0)
    if (own) { const kill = setTimeout(() => { try { browser.process()?.kill('SIGKILL') } catch {} }, 15000); await browser.close().catch(() => {}); clearTimeout(kill) }
  }
  return res
}

async function runTiming(sc, reps) {
  const out = R.timing[sc.id] || { repeats: [] }
  for (let i = 0; i < reps; i++) {
    const r = await runScenario(sc); out.repeats.push({ obs: r.obs, errors: r.errors, ms: r.ms })
    log(sc.id, 'repeat', out.repeats.length, 'maxLT', r.obs?.[0]?.maxLT, r.errors.join(' | ').slice(0, 200))
    R.timing[sc.id] = out; save()
  }
  return out
}

async function traceRun(sc) {
  const browser = await chromium.launch({ args: ARGS })
  try {
    const { ctx, page } = await newPage(browser, sc, 0)
    const cdp = await ctx.newCDPSession(page); const events = []
    cdp.on('Tracing.dataCollected', (d) => { for (const e of d.value) events.push(e) })
    await cdp.send('Tracing.start', { categories: 'devtools.timeline,disabled-by-default-devtools.timeline,v8.execute,blink.user_timing', transferMode: 'ReportEvents' })
    const o = await withTimeout(page.evaluate('(' + sc.pages[0].toString() + ')(window.H)'), sc.timeoutMs, 'trace')
    const done = new Promise((r) => cdp.once('Tracing.tracingComplete', r)); await cdp.send('Tracing.end'); await done
    // keep the long tasks (RunTask > 50 ms) and every event of >= 2 ms inside them
    const runs = events.filter((e) => e.name === 'RunTask' && e.dur > 50000)
    const inside = events.filter((e) => e.dur >= 2000 && runs.some((r) => r.pid === e.pid && r.tid === e.tid && e.ts >= r.ts && e.ts <= r.ts + r.dur))
    fs.writeFileSync(path.join(__dirname, 'traces', sc.id + '.json'), JSON.stringify({ traceEvents: inside, maxLT: o?.maxLT, longTasks: o?.longTasks }))
    log('trace', sc.id, 'long RunTasks', runs.length, runs.map((r) => Math.round(r.dur / 1000)).join(','))
    await ctx.close()
  } catch (e) { log('trace failed', sc.id, String(e.message || e).slice(0, 200)) }
  await browser.close().catch(() => {})
}

;(async () => {
  const want = process.argv.slice(2)
  R.meta.started = R.meta.started || new Date().toISOString()
  if (want.includes('timing') || want.some((w) => /^T\d/.test(w))) {
    const list = timing.filter((t) => want.includes('timing') || want.includes(t.id))
    for (const sc of list) {
      const out = await runTiming(sc, 3)
      const v = out.repeats.map((r) => r.obs?.[0]?.maxLT).filter((x) => typeof x === 'number')
      if (v.some((x) => x >= 40 && x <= 60) && out.repeats.length < 5) await runTiming(sc, 5 - out.repeats.length)
    }
  }
  if (want.includes('trace')) for (const sc of timing) await traceRun(sc)
  const list = scenarios.filter((s) => (want.length === 0 || want.includes('all')) ? true : want.includes(s.id))
  if (list.length && !(want.length && want.every((w) => w === 'timing' || w === 'trace' || /^T\d/.test(w)))) {
    const browser = await chromium.launch({ args: ARGS })
    for (const sc of list) {
      log('run', sc.id); const r = await runScenario(sc, browser); R.scenarios[sc.id] = r; save()
      log('done', sc.id, r.ms.join(','), r.errors.join(' | ').slice(0, 300))
    }
    await browser.close()
  }
  R.meta.finished = new Date().toISOString(); save()
})()
