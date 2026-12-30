// Red team 4 harness: runs the frozen scenarios against the engine page and writes raw measurements to results.json.
// Usage: node run.cjs [S1 S2 …]   (default: all). Results are merged into results.json by scenario.
'use strict'
const fs = require('fs'), path = require('path')
const { chromium } = require('playwright')
const SC = require('./scenarios.cjs')
const DIR = __dirname, OUT = path.join(DIR, 'results.json'), SHOTS = path.join(DIR, 'shots')
const URL = process.env.RT_URL || 'http://127.0.0.1:8765/engine/run.html?w=1600&h=900'
const ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-precise-memory-info']
const clone = (o) => JSON.parse(JSON.stringify(o))
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)

// ── in-page helpers (installed after the page is ready) ──
const HELPERS = () => {
  const slim = (r) => r && ({ name: r.name, superseded: !!r.superseded, issues: r.issues, cams: r.cams, passes: r.passes, atlas: r.atlas, census: r.census, counts: r.counts, parts: r.parts, people: r.people, batches: r.batches, buildMs: r.buildMs })
  window.__slim = slim
  window.__sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  /** A build started from a page task; long tasks inside its window. */
  window.__build = (plan, opts = {}) => new Promise((res) => {
    globalThis.__compileProf = []
    setTimeout(async () => {
      const t0 = performance.now(); let r = null, err = null
      try { r = await window.runPlan(plan, opts) } catch (e) { err = String((e && e.stack) || e).slice(0, 2000) }
      const t1 = performance.now()
      await new Promise((rr) => setTimeout(rr, 300))
      const lt = SET.longTasks.filter((x) => x.start >= t0 - 1 && x.start <= t1)
      res({ r: slim(r), err, ms: Math.round(t1 - t0), maxTask: Math.round(Math.max(0, ...lt.map((x) => x.ms))), nLong: lt.length, longs: lt.map((x) => Math.round(x.ms)).sort((a, b) => b - a).slice(0, 8), prof: (globalThis.__compileProf || []).slice().sort((a, b) => b[0] - a[0]).slice(0, 8) })
    }, 0)
  })
  window.__shoot = (name, t = 10) => { const r = window.shoot(name, t); if (!r) return null; return { calls: r.calls, tris: r.tris, crowd: r.crowd ? { hidden: r.crowd.hidden, inView: r.crowd.inView } : null, issues: r.issues, hash: window.hashPixels() } }
  window.__census = () => { const c = SET.S.census(); delete c.heapMB; return c }
  window.__mem = () => ({ ...SET.S.renderer.info.memory, programs: SET.S.renderer.info.programs?.length ?? null })
  window.__prompt = (plan) => SET.buildPrompt(SET.last.C, plan)
  window.__uniform = () => { const d = window.pixels(); for (let i = 4; i < d.length; i += 4) if (d[i] !== d[0] || d[i + 1] !== d[1] || d[i + 2] !== d[2]) return false; return true }
}

async function launch() { return chromium.launch({ args: ARGS }) }
async function newPage(browser, tag) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  page.__errors = []
  page.on('pageerror', (e) => page.__errors.push(String(e).slice(0, 500)))
  page.on('crash', () => { page.__crashed = true })
  await page.goto(URL)
  await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  await page.evaluate(HELPERS)
  page.__tag = tag
  return page
}
const shot = async (page, name) => { try { await page.screenshot({ path: path.join(SHOTS, name + '.png') }) } catch (e) { log('screenshot failed', name, e.message) } }
const build = (page, plan, opts) => page.evaluate(([p, o]) => window.__build(p, o), [plan, opts || {}])
const shoot = (page, name, t) => page.evaluate(([n, tt]) => window.__shoot(n, tt), [name, t ?? 10])

// post-freeze change #2: bound S6 evaluates so a hang is recorded instead of stalling the run
const TO = (p, ms = 180000) => Promise.race([p, new Promise((res) => setTimeout(() => res({ timedOut: ms }), ms))])
// ── scenarios ──
const RUN = {}

RUN.S1 = async (browser) => {
  const out = {}
  const one = async (plan, tag, twice = false) => {
    const page = await newPage(browser, tag), res = {}
    res.b1 = await build(page, plan)
    res.prompt = await page.evaluate((p) => window.__prompt(p), plan)
    res.hash = { aerial: await shoot(page, 'aerial'), gate_cam: await shoot(page, 'gate_cam') }
    await page.evaluate(() => window.shoot('aerial', 10)); await shot(page, `S1_${tag}_aerial`)
    if (twice) { res.b2 = await build(page, plan); res.prompt2 = await page.evaluate((p) => window.__prompt(p), plan); res.hash2 = { aerial: await shoot(page, 'aerial'), gate_cam: await shoot(page, 'gate_cam') } }
    res.errors = page.__errors; await page.close(); return res
  }
  out.base = await one(SC.S1.base, 'base', true)
  out.reversed = await one(SC.S1.reversed, 'reversed')
  out.base2 = await one(SC.S1.base, 'base2')
  out.rotated = await one(SC.S1.rotated, 'rotated')
  return out
}

RUN.S2 = async (browser) => {
  const out = {}
  for (const [k, plan] of Object.entries(SC.S2)) {
    const page = await newPage(browser, k)
    out[k] = { b: await build(page, plan) }
    const cam = plan.cameras?.[0]?.name; if (cam) { await page.evaluate((c) => window.shoot(c, 10), cam); await shot(page, `S2_${k}`) }
    if (k === 'h_cross30') {
      const iss = out[k].b.r?.issues?.find((i) => i.check === 'blocked_path' && (i.id === 'fd' || i.ids?.includes('fd')))
      out[k].firstIssue = iss || null
      const m = iss && /at: \[(-?[\d.]+), (-?[\d.]+)\], width: ([\d.]+)/.exec(iss.fix || '')
      if (m) { const p2 = clone(plan); p2.items.find((i) => i.id === 'fd').gaps = [{ at: [+m[1], +m[2]], width: +m[3] }]; out[k].fixApplied = p2.items.find((i) => i.id === 'fd').gaps; out[k].b2 = await build(page, p2) }
    }
    out[k].errors = page.__errors; await page.close()
  }
  return out
}

RUN.S3 = async (browser) => {
  const page = await newPage(browser, 'S3'), out = {}
  out.b = await build(page, SC.S3)
  out.zero = await page.evaluate(() => {
    const c = SET.last.C.cams.find((x) => x.name === 'zero'); if (!c) return { present: false }
    const rc = SET.resolveCam(c, 10); const posFinite = !!rc && rc.pos.every(Number.isFinite)
    let matFinite = null; if (rc) { const cam = SET.S.setCamera(rc); cam.updateMatrixWorld(true); matFinite = cam.matrixWorld.elements.every(Number.isFinite) && cam.projectionMatrix.elements.every(Number.isFinite) }
    const s = window.__shoot('zero', 10)
    return { present: true, pos: rc?.pos.map(String), posFinite, matFinite, shoot: s && { calls: s.calls, tris: s.tris } }
  })
  out.attached = await page.evaluate(() => Object.fromEntries(['gond', 'gondlow', 'ghost', 'stallride'].map((n) => {
    const c = SET.last.C.cams.find((x) => x.name === n); if (!c) return [n, { present: false }]
    const ys = []; for (let t = 0; t <= 120; t += 2) { const rc = SET.resolveCam(c, t); ys.push(rc ? +rc.pos[1].toFixed(2) : null) }
    return [n, { present: true, minY: ys.every((y) => y == null) ? null : Math.min(...ys.filter((y) => y != null)), resolves: ys.some((y) => y != null) }]
  })))
  for (const c of ['aer', 'ridecam', 'gond']) { await page.evaluate((n) => window.shoot(n, 10), c); await shot(page, `S3_${c}`) }
  out.errors = page.__errors; await page.close(); return out
}

RUN.S4 = async (browser) => {
  const page = await newPage(browser, 'S4')
  const out = await page.evaluate(async (json) => {
    const plan = JSON.parse(json); plan.items.push({ id: 'inf', kind: 'stall', at: [Infinity, 0] }, { id: 'nanw', kind: 'stall', at: [0, -60], w: NaN })
    const b = await window.__build(plan)
    const C = SET.last?.C, ids = ['f_ok', 'c_hexstr', 'c_named', 'เวที', 'मंच', 'typo', 'op_doc', 'numstr', 'col3', 'colnum', 'colsp', 'face1', 'face2', 'protoitem', 'tallshops', 'inf', 'nanw', 'cz_badface', 'zyaw', 'sp', 'loopp']
    const built = Object.fromEntries(ids.map((id) => [id, !!(C?.items.get(id) || C?.paths.get(id))]))
    const yaw = Object.fromEntries(['face1', 'face2'].map((id) => [id, C?.items.get(id)?.pos?.yaw ?? null]))
    const shop0 = C?.items.get('tallshops/0'); const zs = (C?.spots || []).filter((s) => s.x > 25)
    const ext = zs.length ? { n: zs.length, x: [Math.min(...zs.map((s) => s.x)), Math.max(...zs.map((s) => s.x))], z: [Math.min(...zs.map((s) => s.z)), Math.max(...zs.map((s) => s.z))] } : null
    return { b, built, yaw, tallshop0h: shop0?.h ?? null, loopp: C?.paths.get('loopp') ? { loop: !!C.paths.get('loopp').it.loop, pts: C.paths.get('loopp').pts.length } : null, zyawSpots: ext, protoHasOwn: Object.keys(plan.items.find((i) => i.id === 'protoitem')) }
  }, SC.S4.json)
  await page.evaluate(() => window.shoot('c', 10)); await shot(page, 'S4_c')
  out.errors = page.__errors; await page.close(); return out
}

RUN.S5 = async (browser) => {
  const page = await newPage(browser, 'S5')
  const out = await page.evaluate(async ([base, props, v2prop]) => {
    const r3 = (v) => Math.round(v * 1000) / 1000
    const PIN = ['P1', 'P2', 'R', 'F', 'P3', 'G', 'B', 'P4']
    const fp = (plan, ids = PIN) => {
      const C = SET.compile(plan, { checks: false }), out = {}
      for (const id of ids) {
        const recs = [...C.items.values()].filter((r) => (r.id === id || r.group === id) && r.pos).map((r) => [r.id, r3(r.pos.x), r3(r.pos.z), r3(r.pos.yaw), r3(r.y0 || 0), r3(r.h || 0), (r.foots || []).map((f) => [r3(f.hw), r3(f.hd)])]).sort()
        const parts = C.parts.list.filter((p) => { const s = String(p.sid ?? ''); return s === id || s.startsWith(id + '/') }).map((p) => JSON.stringify(Array.from(p.m.elements, (v) => Math.round(v * 1000)))).sort()
        const line = C.items.get(id)?.line?.map((f) => [r3(f.cx), r3(f.cz), r3(f.hw)])
        out[id] = JSON.stringify([recs, parts.length, parts.join('|').length, simpleHash(parts.join('|')), line || null])
      }
      const un = [...C.items.values()].find((r) => r.kind === 'stall' && r.it?.rel?.east_of === 'T3'); out.unnamed = un ? JSON.stringify([r3(un.pos.x), r3(un.pos.z)]) : 'absent'
      const L = C.paths.get('L'); out.L = L ? JSON.stringify(L.pts.map(([x, z]) => [r3(x), r3(z)])) : 'absent'
      return out
    }
    function simpleHash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) } return (h >>> 0).toString(16) }
    const fp0 = fp(base)
    const diff = (a, b) => Object.keys(a).filter((k) => a[k] !== b[k])
    const apply = (plan, prop) => {
      const before = JSON.stringify(plan), t0 = performance.now(), res = SET.applyProposal(plan, prop), ms = performance.now() - t0
      const unchanged = JSON.stringify(plan) === before
      return { res, rec: { applied: res.applied, version: res.plan?.version, issues: res.issues, ms: Math.round(ms), inputUnchanged: unchanged } }
    }
    const props2 = Object.assign({}, props); const chain = props2.R5_15; delete props2.R5_15
    const out = { fp0Keys: Object.keys(fp0), base: {} }
    for (const [k, prop] of Object.entries(props2)) {
      const { res, rec } = apply(base, prop)
      const fpA = fp(res.plan); rec.moved = diff(fp0, fpA)
      if (k === 'R5_17') rec.P1pinned = res.plan.items.find((i) => i.id === 'P1')?.pinned
      if (k === 'R5_16') rec.T1w = res.plan.items.find((i) => i.id === 'T1')?.w, rec.recoloured = res.plan.items.filter((i) => /^q\d+$/.test(i.id) && i.color === '#ff0000').length
      if (k === 'R5_14') rec.La = res.plan.items.find((i) => i.id === 'L')?.a
      if (k === 'R5_13') rec.T3w = res.plan.items.find((i) => i.id === 'T3')?.w
      if (k === 'R5_10') rec.P4flags = res.plan.items.find((i) => i.id === 'P4')?.flags
      out.base[k] = rec
    }
    const c1 = apply(base, chain[0]), c2 = apply(c1.res.plan, chain[1]), c3 = apply(c1.res.plan, chain[2])
    out.chain = [c1.rec, c2.rec, c3.rec]; out.chain[0].moved = diff(fp0, fp(c1.res.plan)); out.chain[1].moved = diff(fp(c1.res.plan), fp(c2.res.plan))
    // v2 cost (R5.19, R5.20)
    const { v2 } = await import('./plans.js'); const big = structuredClone(v2); big.items.find((i) => i.id === 'shops').pinned = true
    const fpV = (plan) => fp(plan, ['shops', 'main'])
    const v0 = fpV(big)
    const vres = await new Promise((resolve) => setTimeout(() => { const t0 = performance.now(); const r = SET.applyProposal(big, v2prop); const t1 = performance.now(); setTimeout(() => resolve({ r, t0, t1 }), 300) }, 0))
    const lt = SET.longTasks.filter((x) => x.start >= vres.t0 - 1 && x.start <= vres.t1)
    out.v2 = { applied: vres.r.applied, issues: vres.r.issues, ms: Math.round(vres.t1 - vres.t0), maxTask: Math.round(Math.max(0, ...lt.map((x) => x.ms))), moved: diff(v0, fpV(vres.r.plan)), streetWidth: vres.r.plan.items.find((i) => i.id === 'street')?.width, barColor: vres.r.plan.items.find((i) => i.id === 'bar')?.color }
    return out
  }, [SC.S5.base, SC.S5.proposals, SC.S5.v2Proposal])
  out.errors = page.__errors; await page.close(); return out
}

RUN.S6 = async (browser) => {
  const A = SC.S1.base, B = SC.S2.a_aligned, C = clone(SC.S3), out = { clean: {} }
  // clean builds
  for (const [n, p, cam] of [['A', A, 'gate_cam'], ['B', B, 'c'], ['C', C, 'aer']]) {
    const page = await newPage(browser, 'clean' + n); const b = await build(page, p)
    out.clean[n] = { census: await page.evaluate(() => window.__census()), hash: (await shoot(page, cam))?.hash, mem: await page.evaluate(() => window.__mem()), err: b.err }; await page.close()
  }
  const setP = (page) => page.evaluate(([a, b, c]) => { window.__P = { A: a, B: b, C: c } }, [A, B, C])
  const settle = (arr) => arr.map((s) => (s.status === 'fulfilled' ? { superseded: !!s.value?.superseded, name: s.value?.name } : { rejected: String(s.reason).slice(0, 300) }))
  log('S6 step'); // R6.1
  { const page = await newPage(browser, 'R6.1'); await setP(page)
    out.R6_1 = await TO(page.evaluate(async () => { const pa = window.runPlan(__P.A), pb = window.runPlan(__P.B); const s = await Promise.allSettled([pa, pb]); return { s: s.map((x) => (x.status === 'fulfilled' ? { superseded: !!x.value?.superseded, name: x.value?.name } : { rejected: String(x.reason) })), last: SET.last?.plan?.name, census: window.__census(), hash: window.__shoot('c', 10)?.hash } }))
    await shot(page, 'S6_R6_1'); await page.close() }
  log('S6 step'); // R6.2
  { const page = await newPage(browser, 'R6.2'); await setP(page)
    out.R6_2 = await TO(page.evaluate(async () => { const pc = window.runPlan(__P.C); await __sleep(50); const pa = window.runPlan(__P.A); const s = await Promise.allSettled([pc, pa]); return { s: s.map((x) => (x.status === 'fulfilled' ? { superseded: !!x.value?.superseded, name: x.value?.name } : { rejected: String(x.reason) })), last: SET.last?.plan?.name, census: window.__census(), hash: window.__shoot('gate_cam', 10)?.hash } }))
    await page.close() }
  log('S6 step'); // R6.3
  out.R6_3 = []
  for (const d of SC.S6.delays) {
    const page = await newPage(browser, 'R6.3'); await setP(page)
    const r = await TO(page.evaluate(async (d) => {
      const order = []; const ps = ['A', 'B', 'C'].map((n, i) => new Promise((res) => setTimeout(() => { order.push(n); window.runPlan(__P[n]).then((v) => res({ n, superseded: !!v?.superseded }), (e) => res({ n, rejected: String(e) })) }, d[i])))
      const s = await Promise.all(ps); return { order, s, last: SET.last?.plan?.name, census: window.__census() }
    }, d))
    out.R6_3.push({ d, ...r }); await page.close()
  }
  log('S6 step'); // R6.4 race
  out.R6_4 = []
  for (let k = 0; k < 3; k++) {
    const page = await newPage(browser, 'R6.4'); await setP(page)
    const r = await TO(page.evaluate(async () => {
      const pc = window.runPlan(__P.C); let polls = 0
      await new Promise((res) => { const ch = new MessageChannel(); ch.port1.onmessage = () => { polls++; if (SET.S.world) res(); else ch.port2.postMessage(0) }; ch.port2.postMessage(0) })
      const tSwap = performance.now(); const pb = window.runPlan(__P.B)
      const [rc, rb] = await Promise.allSettled([pc, pb])
      return { polls, rc: rc.status === 'fulfilled' ? { superseded: !!rc.value?.superseded } : { rejected: String(rc.reason) }, rb: rb.status === 'fulfilled' ? { superseded: !!rb.value?.superseded } : { rejected: String(rb.reason) }, last: SET.last?.plan?.name, lastCams: SET.last?.C?.cams?.map((c) => c.name), census: window.__census() }
    }))
    out.R6_4.push(r); await page.close()
  }
  log('S6 step'); // R6.5 memory, sequential
  { const page = await newPage(browser, 'R6.5'); await setP(page)
    out.R6_5 = await TO(page.evaluate(async () => { await window.__build(__P.A); const m0 = window.__mem(); const trail = []; for (let i = 0; i < 10; i++) { await window.__build(__P.B); await window.__build(__P.A); trail.push(window.__mem()) } return { m0, m1: window.__mem(), trail } }))
    await page.close() }
  log('S6 step'); // R6.6 memory, overlapping
  { const page = await newPage(browser, 'R6.6'); await setP(page)
    out.R6_6 = await TO(page.evaluate(async () => { await window.__build(__P.A); const m0 = window.__mem(); const ps = []; for (let i = 0; i < 20; i++) { ps.push(window.runPlan(__P['ABC'[i % 3]])); await __sleep(5) } const s = await Promise.allSettled(ps); await window.__build(__P.A); return { m0, m1: window.__mem(), s: s.map((x) => (x.status === 'fulfilled' ? { superseded: !!x.value?.superseded, name: x.value?.name } : { rejected: String(x.reason) })) } }))
    await page.close() }
  log('S6 step'); // R6.7 replace then rebuild
  { const page = await newPage(browser, 'R6.7'); await setP(page)
    out.R6_7 = await TO(page.evaluate(async () => {
      const mk = (c1, c2) => { const c = document.createElement('canvas'); c.width = 1024; c.height = 512; const g = c.getContext('2d'); const gr = g.createLinearGradient(0, 0, 1024, 0); gr.addColorStop(0, c1); gr.addColorStop(1, c2); g.fillStyle = gr; g.fillRect(0, 0, 1024, 512); return c }
      const A2 = structuredClone(__P.A); A2.items.find((i) => i.id === 'stage').art = { led: { image: 'kv' } }
      const kv = mk('#f00', '#00f'), kv2 = mk('#0f0', '#ff0'); let thrown = null
      const b0 = await window.__build(A2, { images: { kv } }); const m0 = window.__mem()
      let rep = null; try { rep = SET.last.atlas.replace('stage.led', kv2); const pb = window.runPlan(__P.B); await pb } catch (e) { thrown = String(e) }
      const b1 = await window.__build(A2, { images: { kv } })
      return { m0, m1: window.__mem(), rep: rep && { ok: rep.ok, n: rep.issues?.length }, thrown, err0: b0.err, err1: b1.err }
    }))
    await page.close() }
  return out
}

RUN.S7 = async (browser) => {
  const out = {}
  const consistency = async (page, cams) => {
    const res = {}
    for (const c of cams) {
      const s = await shoot(page, c.name, 10)
      const est = c.attach || c.plan ? null : await page.evaluate((n) => { const cam = SET.last.C.cams.find((x) => x.name === n); return SET.S.budget([{ ...cam, measureOnly: true }], { calls: 300, tris: 2e6 })[0] || null }, c.name)
      res[c.name] = { calls: s?.calls, tris: s?.tris, crowd: s?.crowd, est, shootIssues: s?.issues }
    }
    return res
  }
  { const page = await newPage(browser, 'woods'); const b = await build(page, SC.S7.woods)
    const fixed = SC.S7.woods.cameras.filter((c) => !c.attach)
    const cons = await consistency(page, fixed)
    const gond = []; for (let t = 0; t <= 60; t += 5) { const s = await shoot(page, 'gondW', t); gond.push({ t, calls: s?.calls, tris: s?.tris }) }
    await page.evaluate(() => window.shoot('aerial', 10)); await shot(page, 'S7_woods_aerial')
    out.woods = { b, cons, gond, errors: page.__errors }; await page.close() }
  { const page = await newPage(browser, 'signs'); const b = await build(page, SC.S7.signs)
    out.signs = { b, atlas: b.r?.atlas, texIssue: b.r?.issues?.filter((i) => i.check === 'budget_texture'), errors: page.__errors }
    await page.evaluate(() => window.shoot('far', 10)); await shot(page, 'S7_signs'); await page.close() }
  return out
}

RUN.S8 = async (browser) => {
  const out = {}
  const v2plan = async (page) => page.evaluate(async () => { const { v2 } = await import('./plans.js'); window.__V2 = structuredClone(v2); return true })
  // R8.1 + R7.5 (v2)
  { const page = await newPage(browser, 'v2'); await v2plan(page)
    const b = await page.evaluate(() => window.__build(window.__V2))
    const cams = await page.evaluate(() => window.__V2.cameras)
    const cons = {}; for (const c of cams) { const s = await shoot(page, c.name, 10); cons[c.name] = { calls: s?.calls, tris: s?.tris } }
    await page.evaluate(() => window.shoot('aerial', 10)); await shot(page, 'S8_v2_aerial')
    out.v2 = { b, cons, errors: page.__errors }; await page.close() }
  const simple = async (key, plan, opts = {}) => {
    const page = await newPage(browser, key); let b
    if (opts.image) {
      b = await page.evaluate(async ([p, wh]) => {
        const c = document.createElement('canvas'); c.width = wh[0]; c.height = wh[1]; const g = c.getContext('2d'); const gr = g.createLinearGradient(0, 0, wh[0], wh[1]); gr.addColorStop(0, '#E41E2B'); gr.addColorStop(1, '#1d1f24'); g.fillStyle = gr; g.fillRect(0, 0, wh[0], wh[1]); g.fillStyle = '#fff'; g.font = '900px sans-serif'; g.fillText('KEY VISUAL', 500, wh[1] / 2)
        return window.__build(p, { images: { kv: c } })
      }, [plan, opts.image])
    } else if (opts.v2cams) {
      await v2plan(page)
      b = await page.evaluate(() => { const p = window.__V2; for (let k = 0; k < 100; k++) { const a = 2 * Math.PI * k / 100; p.cameras.push({ name: 'k' + k, pos: [+(150 * Math.cos(a)).toFixed(2), k % 2 ? 30 : 1.7, +(110 * Math.sin(a)).toFixed(2)], look: [0, 2, 0], fov: 50 }) } return window.__build(p) })
    } else b = await build(page, plan)
    const extra = {}
    if (opts.shootEye) { extra.eye = await shoot(page, 'eye', 10) }
    const cam = opts.cam || plan?.cameras?.[0]?.name; if (cam) { await page.evaluate((c) => window.shoot(c, 10), cam); await shot(page, 'S8_' + key) }
    out[key] = { b: { ...b, r: b.r && { ...b.r, issues: (b.r.issues || []).slice(0, 60), nIssues: b.r.issues?.length } }, ...extra, errors: page.__errors, crashed: !!page.__crashed }
    await page.close()
  }
  const P = SC.S8
  await simple('campsite', P.campsite)
  await simple('perimeter', P.perimeter)
  await simple('winding', P.winding)
  { const { imageSize, ...kvPlan } = P.bigImage; await simple('bigImage', kvPlan, { image: imageSize }) }
  await simple('manyCams', null, { v2cams: true, cam: 'aerial' })
  await simple('bigCrowd', P.bigCrowd, { shootEye: true })
  await simple('bannerRow', P.bannerRow)
  return out
}

/** Hostile: a fresh browser per case, killed after the timer. */
RUN.S9 = async () => {
  const out = {}
  const hostile = async (key, fn, ms = 120000) => {
    const browser = await launch(); const t0 = Date.now(); let res
    try {
      const page = await newPage(browser, key)
      res = await Promise.race([fn(page).then((v) => ({ done: true, v })), new Promise((r) => setTimeout(() => r({ done: false, timeout: true }), ms)), new Promise((r) => page.on('crash', () => r({ done: false, crashed: true })))])
      res.errors = page.__errors
    } catch (e) { res = { done: false, thrown: String(e).slice(0, 400) } }
    res.wallMs = Date.now() - t0
    try { await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 10000))]) } catch {}
    try { browser.process()?.kill('SIGKILL') } catch {}
    out[key] = res; log('S9', key, JSON.stringify(res).slice(0, 300))
  }
  const slimB = (b) => ({ err: b.err, ms: b.ms, maxTask: b.maxTask, issues: (b.r?.issues || []).slice(0, 20).map((i) => ({ check: i.check, id: i.id, level: i.level, msg: i.msg.slice(0, 200) })), nIssues: b.r?.issues?.length })
  await hostile('zigzag', async (page) => slimB(await build(page, SC.S9.zigzag)))
  await hostile('tableZone', async (page) => slimB(await build(page, SC.S9.tableZone)))
  await hostile('deepTop', async (page) => slimB(await page.evaluate(() => { let x = []; for (let i = 0; i < 20000; i++) x = [x]; return window.__build({ site: { w: 100, d: 100 }, items: [{ id: 'a', kind: 'stall', at: [0, 0] }], x }) })))
  await hostile('nonObjects', async (page) => { const r = []; for (const p of SC.S9.nonObjects) r.push(slimB(await build(page, p))); return r })
  await hostile('deepTiles', async (page) => slimB(await page.evaluate(() => { let t = { text: 'a' }; for (let i = 0; i < 3000; i++) t = { tiles: [t] }; return window.__build({ site: { w: 100, d: 100 }, items: [{ id: 'w', kind: 'led_wall', at: [0, 0], art: { face: t } }] }) })))
  return out
}

RUN.S10 = async (browser) => {
  const out = {}
  for (const [k, json] of [['main', SC.S10.json], ['reversed', SC.S10.reversedJson]]) {
    const page = await newPage(browser, 'S10' + k)
    out[k] = await page.evaluate(async (json) => { const plan = JSON.parse(json); const b = await window.__build(plan); return { b, prompt: SET.last ? window.__prompt(plan) : null } }, json)
    if (k === 'main') { await page.evaluate(() => window.shoot('MARKCAM', 10)); await shot(page, 'S10_markcam') }
    out[k].errors = page.__errors; await page.close()
  }
  return out
}

RUN.S11 = async (browser) => {
  const out = {}
  for (const [k, plan, cam] of [['tiny', SC.S11.tiny, 'eye'], ['giant', SC.S11.giant, 'far']]) {
    const page = await newPage(browser, k); const b = await build(page, plan); const s = await shoot(page, cam, 10)
    const uniform = await page.evaluate(() => window.__uniform())
    await shot(page, 'S11_' + k); out[k] = { b, shoot: s && { calls: s.calls, tris: s.tris }, uniform, errors: page.__errors }; await page.close()
  }
  return out
}

;(async () => {
  const want = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(RUN)
  let results = {}; try { results = JSON.parse(fs.readFileSync(OUT, 'utf8')) } catch {}
  for (const k of want) {
    log('run', k); const t0 = Date.now(); let browser = null
    try {
      browser = k === 'S9' ? null : await launch()
      results[k] = { at: new Date().toISOString(), data: await RUN[k](browser), wallMs: null }
    } catch (e) { results[k] = { at: new Date().toISOString(), harnessError: String((e && e.stack) || e).slice(0, 3000) } }
    results[k].wallMs = Date.now() - t0
    try { await browser?.close() } catch {}
    fs.writeFileSync(OUT, JSON.stringify(results, null, 1)); log('done', k, Math.round((Date.now() - t0) / 1000) + ' s', results[k].harnessError ? 'HARNESS ERROR ' + results[k].harnessError.slice(0, 300) : '')
  }
})()
