// Red team 3 harness: runs the pre-registered scenarios and writes raw facts to results.json, screenshots to shots/.
// Usage: node run.cjs [S01 S02 …]   (no args = all). Each scenario gets a fresh page; S12 rows a fresh browser each.
'use strict'
const { chromium } = require('playwright')
const fs = require('fs'), path = require('path')
const SC = require('./scenarios.cjs')
const BASE = process.env.RT_BASE || 'http://127.0.0.1:8765'
const URL = `${BASE}/engine/run.html?w=1600&h=900`
const ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-precise-memory-info']
const OUT = __dirname, RES = path.join(OUT, 'results.json'), SHOTS = path.join(OUT, 'shots')
const results = fs.existsSync(RES) ? JSON.parse(fs.readFileSync(RES, 'utf8')) : {}
const save = () => fs.writeFileSync(RES, JSON.stringify(results, null, 1))
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)

// ── in-page helpers ──
function installHelpers() {
  const hashStr = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) } return (h >>> 0).toString(16) }
  const canon = (v) => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v
  window.RT = {
    hashStr, canon, images: {},
    makeImages(spec) {
      for (const [k, d] of Object.entries(spec)) {
        const c = document.createElement('canvas'); c.width = d.w; c.height = d.h; const g = c.getContext('2d')
        g.fillStyle = d.bg; g.fillRect(0, 0, d.w, d.h); g.fillStyle = d.fg
        const step = Math.max(8, d.w / 10); for (let x = 0; x < d.w; x += step) g.fillRect(x, 0, Math.max(2, d.w / 40), d.h)
        g.font = `bold ${Math.round(d.h / 3)}px sans-serif`; g.fillText(k.toUpperCase(), d.w * 0.1, d.h * 0.6)
        RT.images[k] = c
      }
      return Object.keys(RT.images)
    },
    nanScan() {
      const bad = []; let scanned = 0
      const chk = (arr, where) => { if (!arr) return; scanned += arr.length; for (let i = 0; i < arr.length; i++) if (!Number.isFinite(arr[i])) { bad.push(`${where}[${i}]=${arr[i]}`); return } }
      SET.S.scene.traverse((o) => {
        const g = o.geometry
        if (g) for (const [k, a] of Object.entries(g.attributes)) chk(a.isInterleavedBufferAttribute ? a.data.array : a.array, `${o.name || o.type}.${k}`)
        if (o.isInstancedMesh) { chk(o.instanceMatrix.array, `instanceMatrix ${o.userData.key || ''}`); if (o.instanceColor) chk(o.instanceColor.array, `instanceColor ${o.userData.key || ''}`) }
      })
      return { bad: [...new Set(bad)].slice(0, 20), scanned }
    },
    /** runPlan started from a page task, so the long-task observer sees it. */
    run(plan, opts = {}) {
      return new Promise((res) => setTimeout(async () => {
        globalThis.__compileProf = []; globalThis.__loadProf = []; globalThis.__phases = []
        const t0 = performance.now(); let r = null, err = null
        try { r = await runPlan(plan, { mode: opts.mode || 'full', images: opts.images ? RT.images : {} }) } catch (e) { err = String((e && (e.stack || e.message)) || e).slice(0, 800) }
        const t1 = performance.now()
        await new Promise((q) => setTimeout(q, 150))
        const longTasks = SET.longTasks.filter((x) => x.start >= t0 - 5 && x.start <= t1).map((x) => ({ start: +(x.start - t0).toFixed(1), ms: +x.ms.toFixed(1) }))
        const phases = (globalThis.__phases || []).map(([k, t]) => [k, +(t - t0).toFixed(1)])
        if (r) r.issues = r.issues.map((i) => ({ ...i }))
        res({ r, err, ms: +(t1 - t0).toFixed(1), compileProf: (globalThis.__compileProf || []).slice(), loadProf: (globalThis.__loadProf || []).slice(), phases, longTasks, lastName: SET.last?.plan?.name ?? null })
      }, 0))
    },
    shot(name, t = 10) { const r = shoot(name, t); if (!r) return null; return { name, t, calls: r.calls, tris: r.tris, hash: hashPixels(), hidden: r.crowd?.hidden ?? 0, issues: r.issues } },
    estimate(name) {
      const c = SET.last.C.cams.find((x) => x.name === name); if (!c) return null
      const out = SET.S.budget([c], { calls: -1, tris: -1 })
      return { calls: out.find((i) => i.check === 'budget_calls')?.calls ?? null, tris: out.find((i) => i.check === 'budget_tris')?.tris ?? null }
    },
    prompt() { return SET.buildPrompt(SET.last.C, SET.last.plan) },
    textures() { return { ...SET.S.renderer.info.memory } },
    census() { let structures = 0, crowds = 0; SET.S.scene.traverse((o) => { if (o.name === 'structures') structures++; if (o.name === 'crowd') crowds++ }); return { ...SET.S.census(), structures, crowds } },
    sig(plan, ids) {
      const C = SET.compile(plan, { rules: false, checks: false }); const out = {}
      for (const id of ids) {
        const ps = C.parts.list.filter((p) => p.sid === id || String(p.sid).startsWith(id + '/')).map((p) => Array.from(p.m.elements, (v) => (Math.round(v * 1000) / 1000).toFixed(3)).join(',')).sort()
        out[id] = { n: ps.length, h: hashStr(ps.join(';')), rec: C.items.has(id) }
      }
      return out
    },
  }
  return true
}

async function launch() { return chromium.launch({ args: ARGS }) }
async function openPage(browser, tag) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  const errs = []; page.on('pageerror', (e) => errs.push(String(e).slice(0, 300))); page.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text().slice(0, 300)) })
  await page.goto(URL); await page.waitForFunction(() => window.ready === true, null, { timeout: 180000 })
  await page.evaluate(installHelpers); page._errs = errs; page._tag = tag
  return page
}
const shotFile = (n) => path.join(SHOTS, n.replace(/[^\w.-]+/g, '_') + '.png')
async function snap(page, cam, file, t = 10) { const s = await page.evaluate(([c, tt]) => RT.shot(c, tt), [cam, t]); await page.screenshot({ path: shotFile(file) }); return s }
const brief = (run) => run && ({ err: run.err, ms: run.ms, compileProf: run.compileProf, loadProf: run.loadProf, phases: run.phases, longTasks: run.longTasks, lastName: run.lastName,
  issues: run.r?.issues ?? null, atlas: run.r?.atlas ?? null, census: run.r?.census ?? null, people: run.r?.people, parts: run.r?.parts, passes: run.r?.passes, cams: run.r?.cams, counts: run.r?.counts })

// ── scenarios ──
const R = {}
R.S01 = async (b) => {
  const page = await openPage(b, 'S01')
  const run = await page.evaluate((p) => RT.run(p), SC.S01)
  const shots = []; for (const c of ['aerial', 'crowd', 'gate', 'market', 'plan']) shots.push(await snap(page, c, `S01-${c}`))
  const nan = await page.evaluate(() => RT.nanScan())
  const est = await page.evaluate((cams) => cams.map((c) => { const e = RT.estimate(c); const s = RT.shot(c, 10); return { name: c, est: e, meas: { calls: s.calls, tris: s.tris } } }), ['aerial', 'crowd', 'gate', 'market', 'plan'])
  const prompt = await page.evaluate(() => RT.prompt())
  return { run: brief(run), shots, nan, est, prompt, pageErrors: page._errs }
}
R.S02 = async (b) => {
  const cams = ['aerial', 'crowd', 'gate', 'market', 'plan']
  const pass = async (page, plan) => {
    const run = await page.evaluate((p) => RT.run(p), plan)
    const hashes = await page.evaluate((cs) => cs.map((c) => RT.shot(c, 10).hash), cams)
    const prompt = await page.evaluate(() => RT.prompt())
    return { run: brief(run), hashes, prompt, issuesCanon: await page.evaluate(() => JSON.stringify(RT.canon(SET.last.C.issues))) }
  }
  const pageA = await openPage(b, 'S02A')
  const a1 = await pass(pageA, SC.S01); const tex1 = await pageA.evaluate(() => RT.textures())
  const a2 = await pass(pageA, SC.S01)
  const texSeries = [tex1, await pageA.evaluate(() => RT.textures())]
  for (let k = 3; k <= 6; k++) { await pageA.evaluate((p) => RT.run(p), SC.S01); await pageA.evaluate(() => RT.shot('aerial', 10)); texSeries.push(await pageA.evaluate(() => RT.textures())) }
  await pageA.close()
  const pageB = await openPage(b, 'S02B')
  const rev = SC.reverseKeys(SC.S01)
  const b1 = await pass(pageB, rev)
  return { a1, a2, b1, texSeries, revFirstKeys: Object.keys(rev).slice(0, 3), pageErrors: [...pageA._errs, ...pageB._errs] }
}
const miniPlans = async (b, tag, plans) => {
  const page = await openPage(b, tag); const out = {}
  for (const [row, plan] of Object.entries(plans)) { const run = await page.evaluate((p) => RT.run(p), plan); out[row] = brief(run) }
  out.pageErrors = page._errs; return out
}
R.S03 = (b) => miniPlans(b, 'S03', SC.S03)
R.S04 = (b) => miniPlans(b, 'S04', SC.S04)
R.S05 = async (b) => {
  const page = await openPage(b, 'S05'); const out = {}
  for (const row of Object.keys(SC.S05)) {
    const plan = SC.S05plan(row), meta = SC.S05[row]
    const run = await page.evaluate((p) => RT.run(p), plan)
    const extra = await page.evaluate(([row, bad, ok]) => {
      if (!ok || SET.last?.plan?.name !== row) return { stale: true }
      const C = SET.last.C, okBuilt = C.items.has('ok')
      const parts = C.parts.list.filter((p) => p.sid === bad)
      const firstX = parts.length ? parts[0].m.elements[12] : null
      const color = parts.length && parts[0].color != null ? new SET.THREE.Color().setHex(parts[0].color).getHexString() : null
      const rawColor = parts.length ? String(parts[0].color) : null
      let shot = null, nan = null
      try { shot = RT.shot('cam', 10); nan = RT.nanScan() } catch (e) { shot = { err: String(e).slice(0, 300) } }
      return { okBuilt, nParts: parts.length, firstX, color, rawColor, shot: shot && { calls: shot.calls, tris: shot.tris, err: shot.err }, nan }
    }, [row, meta.bad, !run.err])
    out[row] = { ...brief(run), ...extra }
  }
  out.pageErrors = page._errs; return out
}
R.S06 = async (b) => {
  const page = await openPage(b, 'S06')
  const out = await page.evaluate(({ base, pins, rows }) => {
    const res = {}
    const pick = (r) => ({ issues: r.issues, applied: r.applied ?? null, stale: !!r.stale, version: r.plan?.version ?? null })
    for (const [row, spec] of Object.entries(rows)) {
      try {
        let plan = structuredClone(base); if (spec.noVersion) delete plan.version
        if (spec.first) plan = SET.applyProposal(plan, spec.first).plan
        const before = RT.sig(plan, pins)
        const r = SET.applyProposal(plan, spec.patch)
        const after = RT.sig(r.plan, pins)
        const moved = pins.filter((id) => JSON.stringify(before[id]) !== JSON.stringify(after[id]))
        const items = new Map((r.plan.items || []).filter((x) => x?.id).map((x) => [x.id, x]))
        res[row] = { ...pick(r), moved, before, after,
          stage1Present: items.has('stage1'), stage1Pinned: items.get('stage1')?.pinned ?? null, stage1Text: items.get('stage1')?.art?.led?.text ?? null,
          newtent: items.has('newtent') ? { pinned: 'pinned' in items.get('newtent') } : null, deck1At: items.get('deck1')?.at ?? null, mainpath: items.get('mainpath')?.points ?? null }
      } catch (e) { res[row] = { err: String(e.stack || e).slice(0, 500) } }
    }
    return res
  }, { base: SC.S06base, pins: SC.S06pins, rows: SC.S06 })
  out.pageErrors = page._errs; return out
}
R.S07 = async (b) => {
  const page = await openPage(b, 'S07')
  const h = await page.evaluate((p) => RT.run(p), SC.S07hostile); const hp = await page.evaluate(() => RT.prompt())
  await snap(page, 'aerial', 'S07-hostile-aerial')
  const m = await page.evaluate((p) => RT.run(p, { mode: 'block' }), SC.S07many); const mp = await page.evaluate(() => RT.prompt())
  return { hostile: { ...brief(h), prompt: hp }, many: { err: m.err, prompt: mp }, signs: SC.S07signs, pageErrors: page._errs }
}
R.S08 = async (b) => {
  const page = await openPage(b, 'S08')
  const run = await page.evaluate((p) => RT.run(p), SC.S08)
  const shots = []; for (const c of ['aerial', 'plan', 'ground', 'gondola']) shots.push(await snap(page, c, `S08-${c}`))
  const est = await page.evaluate((cams) => cams.map((c) => ({ name: c, est: RT.estimate(c) })), ['aerial', 'plan', 'ground', 'gondola'])
  return { run: brief(run), shots, est, pageErrors: page._errs }
}
R.S09 = async (b) => {
  const page = await openPage(b, 'S09')
  const run = await page.evaluate((p) => RT.run(p), SC.S09)
  const nan = []; for (const t of [0, 3.7, 100]) { await page.evaluate((tt) => RT.shot('midway', tt), t); nan.push({ t, ...(await page.evaluate(() => RT.nanScan())) }) }
  const shots = []; for (const c of ['midway', 'shipcam', 'aerial']) shots.push(await snap(page, c, `S09-${c}`))
  for (const t of [0, 2, 4, 6]) await snap(page, 'shipcam', `S09-shipcam-t${t}`, t)
  return { run: brief(run), nan, shots, pageErrors: page._errs }
}
R.S10 = async (b) => {
  const page = await openPage(b, 'S10A')
  await page.evaluate((spec) => RT.makeImages(spec), SC.S10images)
  const run = await page.evaluate((p) => RT.run(p, { images: true }), SC.S10replace)
  const before = { c1: (await snap(page, 'c1', 'S10-c1-before')).hash, c2: (await snap(page, 'c2', 'S10-c2-before')).hash }
  const rep1 = await page.evaluate(() => { const r = SET.last.atlas.replace('b1.face', RT.images.alt); return r ? { ok: r.ok, issues: r.issues } : r })
  const after = { c1: (await snap(page, 'c1', 'S10-c1-after-b1')).hash, c2: (await snap(page, 'c2', 'S10-c2-after-b1')).hash }
  const rep2 = await page.evaluate(() => { const r = SET.last.atlas.replace('b2.face', RT.images.alt); return r ? { ok: r.ok } : r })
  const byIds = await page.evaluate(() => [...SET.last.atlas.byId.keys()])
  const tex0 = await page.evaluate(() => RT.textures())
  await page.evaluate(() => { for (let k = 0; k < 50; k++) { SET.last.atlas.replace('b1.face', k % 2 ? RT.images.logo : RT.images.alt); RT.shot('c1', 10) } })
  const tex1 = await page.evaluate(() => RT.textures())
  const huge = await page.evaluate(() => new Promise((res) => setTimeout(() => {
    const t0 = performance.now(); let ok = null, err = null
    try { ok = !!SET.last.atlas.replace('b1.face', RT.images.huge) } catch (e) { err = String(e) }
    const t1 = performance.now()
    setTimeout(() => res({ ok, err, ms: +(t1 - t0).toFixed(1), longTasks: SET.longTasks.filter((x) => x.start >= t0 - 5 && x.start <= t1 + 5).map((x) => ({ start: +(x.start - t0).toFixed(1), ms: +x.ms.toFixed(1) })) }), 150)
  }, 0)))
  await snap(page, 'c1', 'S10-c1-after-huge')
  const errsA = page._errs; await page.close()

  const p2 = await openPage(b, 'S10B')
  const ref = await p2.evaluate((p) => RT.run(p), SC.S10small); const refCensus = await p2.evaluate(() => RT.census())
  const conc7 = await p2.evaluate(async (p) => { const rs = await Promise.allSettled([runPlan(p), runPlan(p)]); return { settled: rs.map((x) => x.status + (x.reason ? ': ' + String(x.reason).slice(0, 200) : '')), last: SET.last?.plan?.name, census: RT.census() } }, SC.S10small)
  await p2.screenshot({ path: shotFile('S10-conc7-scene') })
  const reset = await p2.evaluate((p) => RT.run(p), SC.S10small); const resetCensus = await p2.evaluate(() => RT.census())
  const conc6 = await p2.evaluate(async ([big, small]) => { const order = []; const a = runPlan(big).then(() => order.push('old')); const c = runPlan(small).then(() => order.push('new')); const rs = await Promise.allSettled([a, c]); return { settled: rs.map((x) => x.status), order, last: SET.last?.plan?.name, census: RT.census() } }, [SC.S10big, SC.S10small])
  await p2.evaluate(() => RT.shot('aerial', 10)); await p2.screenshot({ path: shotFile('S10-conc6-aerial') })
  return { run: brief(run), before, rep1, after, rep2, byIds, tex0, tex1, huge, ref: { err: ref.err }, refCensus, conc7, reset: { err: reset.err }, resetCensus, conc6, pageErrors: [...errsA, ...p2._errs] }
}
R.S11 = async (b) => {
  const page = await openPage(b, 'S11'); const out = {}
  for (const k of ['A', 'B', 'C']) { const run = await page.evaluate((p) => RT.run(p), SC.S11[k]); out[k] = brief(run); if (!run.err) { await snap(page, 'cam', `S11-${k}`); out[k].nan = await page.evaluate(() => RT.nanScan()) } }
  out.pageErrors = page._errs; return out
}

// S12: a fresh browser per row, with a kill timer around the call under test
async function isolated(tag, limitMs, fn) {
  const browser = await launch(); let page
  try {
    page = await openPage(browser, tag)
    let timer; const timeout = new Promise((res) => { timer = setTimeout(() => res({ timedOut: true, limitMs }), limitMs) })
    const t0 = Date.now()
    const out = await Promise.race([fn(page).catch((e) => ({ crashed: String(e).slice(0, 400) })), timeout])
    clearTimeout(timer); out.wallMs = Date.now() - t0; out.pageErrors = page._errs.slice(0, 10)
    return out
  } catch (e) { return { harnessError: String(e).slice(0, 400) } } finally {
    try { browser.process()?.kill('SIGKILL') } catch {} try { await browser.close() } catch {}
  }
}
R.S12 = async () => {
  const out = {}, S = SC.S12
  const runOne = (p) => async (page) => brief(await page.evaluate((pl) => RT.run(pl), p))
  const prop = (plan, patch) => async (page) => page.evaluate(([pl, pa]) => {
    const t0 = performance.now()
    try { const r = SET.applyProposal(pl, pa); return { ok: true, ms: +(performance.now() - t0).toFixed(1), issues: r.issues, applied: r.applied, items: (r.plan.items || []).map((x) => x?.id ?? null).slice(0, 10) } } catch (e) { return { ok: false, ms: +(performance.now() - t0).toFixed(1), err: String(e.stack || e).slice(0, 500) } }
  }, [plan, patch])
  out['S12.1'] = await isolated('S12.1', S['S12.1'].limitMs, runOne(S['S12.1'].plan)); log('S12.1', JSON.stringify(out['S12.1']).slice(0, 200))
  out['S12.2'] = await isolated('S12.2', S['S12.2'].limitMs, runOne(S['S12.2'].plan)); log('S12.2', JSON.stringify(out['S12.2']).slice(0, 200))
  out['S12.3'] = await isolated('S12.3', S['S12.3'].limitMs, runOne(S['S12.3'].plan)); log('S12.3', JSON.stringify(out['S12.3']).slice(0, 200))
  out['S12.4'] = await isolated('S12.4', 60000, prop(S['S12.4'].plan, S['S12.4'].patch))
  out['S12.5'] = await isolated('S12.5', 60000, prop(S['S12.5'].plan, S['S12.5'].patch))
  out['S12.6'] = await isolated('S12.6', S['S12.6'].limitMs, runOne(S['S12.6'].plan))
  out['S12.7'] = await isolated('S12.7', S['S12.7'].limitMs, async (page) => { const a = brief(await page.evaluate((pl) => RT.run(pl), S['S12.7'].plans[0])); const b2 = await page.evaluate((pl) => RT.run(pl), S['S12.7'].plans[1]); const okBuilt = await page.evaluate(() => SET.last?.C?.items?.has('ok') ?? false); return { a, b: brief(b2), okBuilt } })
  out['S12.8'] = await isolated('S12.8', S['S12.8'].limitMs, prop(S['S12.8'].plan, S['S12.8'].patch)); log('S12.8', JSON.stringify(out['S12.8']).slice(0, 200))
  out['S12.9'] = await isolated('S12.9', S['S12.9'].limitMs, runOne(S['S12.9'].plan)); log('S12.9', JSON.stringify(out['S12.9']).slice(0, 200))
  return out
}

;(async () => {
  fs.mkdirSync(SHOTS, { recursive: true })
  const want = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(R)
  for (const id of want) {
    log('start', id); const t0 = Date.now()
    try {
      if (id === 'S12') results[id] = await R.S12()
      else { const b = await launch(); try { results[id] = await R[id](b) } finally { await b.close() } }
    } catch (e) { results[id] = { harnessError: String(e.stack || e).slice(0, 1000) } }
    results[id].harnessMs = Date.now() - t0; save(); log('done', id, Math.round((Date.now() - t0) / 1000) + ' s')
  }
})()
