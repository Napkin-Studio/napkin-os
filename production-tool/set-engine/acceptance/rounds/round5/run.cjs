// redteam5 harness: runs the pre-registered scenarios against the page and writes results.json.
// Usage: node run.cjs [S1 S2 ...]   (default: all)
'use strict'
const fs = require('fs'), path = require('path')
const { chromium } = require('playwright')
const S = require('./scenarios.cjs')
const DIR = __dirname, OUT = path.join(DIR, 'results.json')
const PORT = process.env.RT_PORT || '8765'
const URL = `http://127.0.0.1:${PORT}/engine/run.html?w=1600&h=900`
const ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-precise-memory-info']

const R = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {}
const save = () => fs.writeFileSync(OUT, JSON.stringify(R, null, 1))
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)

// ── helpers injected into every page ──
const HELPERS = `
window.__rt = (() => {
  const rt = {}
  rt.sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  rt.timed = (fn) => new Promise((resolve) => setTimeout(async () => {
    globalThis.__compileProf = []
    const t0 = performance.now(); let r, err
    try { r = await fn() } catch (e) { err = String(e && e.stack || e) }
    const t1 = performance.now(); await rt.sleep(400)
    const lt = SET.longTasks.filter((x) => x.start >= t0 - 5 && x.start <= t1 + 5).map((x) => ({ at: +(x.start - t0).toFixed(1), ms: Math.round(x.ms) }))
    resolve({ r, err, ms: Math.round(t1 - t0), lt, maxLT: lt.reduce((m, x) => Math.max(m, x.ms), 0), prof: (globalThis.__compileProf || []).slice(0, 40) })
  }, 30))
  rt.mem = () => ({ ...SET.S.renderer.info.memory, programs: SET.S.renderer.info.programs?.length })
  rt.scan = () => {
    let bad = 0, arrays = 0, values = 0; const where = []
    SET.S.scene.traverse((o) => {
      const check = (arr, what) => { if (!arr || typeof arr.length !== 'number') return; arrays++; for (let i = 0; i < arr.length; i++) { values++; if (!Number.isFinite(arr[i])) { bad++; if (where.length < 10) where.push(what + ' ' + (o.name || o.type)) ; break } } }
      if (o.geometry && o.geometry.attributes) for (const [k, a] of Object.entries(o.geometry.attributes)) check(a.array, k)
      if (o.isInstancedMesh) { check(o.instanceMatrix.array, 'instanceMatrix'); if (o.instanceColor) check(o.instanceColor.array, 'instanceColor') }
      if (o.matrixWorld) check(o.matrixWorld.elements, 'matrixWorld')
    })
    return { bad, arrays, values, where }
  }
  rt.mkImage = (spec) => {
    const c = document.createElement('canvas'); c.width = spec.w; c.height = spec.h
    if (!spec.w || !spec.h) return c
    const g = c.getContext('2d')
    if (spec.fill === 'opaque') { g.fillStyle = spec.color || '#888'; g.fillRect(0, 0, spec.w, spec.h) }
    else if (spec.fill === 'wordmark') { g.clearRect(0, 0, spec.w, spec.h); g.fillStyle = spec.color || '#000'; g.fillRect(...spec.bar) }
    else if (spec.fill === 'gradient' || spec.fill === 'gradient2') { const gr = g.createLinearGradient(0, 0, spec.w, spec.h); if (spec.fill === 'gradient') { gr.addColorStop(0, '#ff6600'); gr.addColorStop(1, '#0033cc') } else { gr.addColorStop(0, '#00cc66'); gr.addColorStop(1, '#cc0099') } g.fillStyle = gr; g.fillRect(0, 0, spec.w, spec.h); g.fillStyle = '#fff'; g.font = Math.round(spec.h / 8) + 'px sans-serif'; g.fillText('ART ' + spec.fill, spec.w * 0.1, spec.h * 0.5) }
    return c
  }
  rt.shuffle = (v, seed = 1) => {
    let a = seed >>> 0; const R = () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
    const go = (x) => { if (Array.isArray(x)) return x.map(go); if (!x || typeof x !== 'object') return x; const ks = Object.keys(x); for (let i = ks.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [ks[i], ks[j]] = [ks[j], ks[i]] } const o = {}; for (const k of ks) o[k] = go(x[k]); return o }
    return go(v)
  }
  rt.issues = (list) => (list || []).map((i) => ({ check: i.check, id: i.id, ids: i.ids, level: i.level, msg: i.msg, fix: i.fix, gap: i.gap, gaps: i.gaps, mb: i.mb, cam: i.cam, calls: i.calls, tris: i.tris, t: i.t }))
  rt.rec = (C, id) => { const r = C.items.get(id); if (!r) return null; return { id, kind: r.kind, x: r.pos ? +r.pos.x.toFixed(3) : null, z: r.pos ? +r.pos.z.toFixed(3) : null, yaw: r.pos ? +r.pos.yaw.toFixed(4) : null, y0: r.y0 != null ? +r.y0.toFixed(3) : null, h: r.h, panels: r.panels, foots: r.foots ? r.foots.map((f) => [+f.cx.toFixed(3), +f.cz.toFixed(3), +f.hw.toFixed(3), +f.hd.toFixed(3)]) : null } }
  rt.group = (C, gid) => [...C.items.values()].filter((r) => r.group === gid && r.pos).map((r) => [r.id, +r.pos.x.toFixed(3), +r.pos.z.toFixed(3), +r.pos.yaw.toFixed(4)]).sort()
  rt.shootAll = (names, t = 10) => names.map((n) => { const s = shoot(n, t); return s ? { cam: n, calls: s.calls, tris: s.tris, hidden: s.crowd?.hidden ?? null, issues: s.issues } : { cam: n, missing: true } })
  rt.camNames = () => (SET.last?.C.cams || []).map((c) => c.name)
  rt.prompt = (plan) => SET.buildPrompt(SET.last.C, plan)
  return rt
})()
`

async function launch() { return chromium.launch({ args: ARGS }) }
async function newPage(browser, tag) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  const con = []; page.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && con.length < 50) con.push(m.type() + ': ' + m.text().slice(0, 300)) }); page.on('pageerror', (e) => con.push('pageerror: ' + String(e).slice(0, 300)))
  page.__con = con
  await page.goto(URL); await page.waitForFunction(() => window.ready === true, null, { timeout: 180000 })
  await page.evaluate(HELPERS)
  page.setDefaultTimeout(900000)
  return page
}
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('TIMEOUT ' + what + ' ' + ms + ' ms')), ms))])
const shot = async (page, name) => { try { await page.screenshot({ path: path.join(DIR, 'shots', name + '.png') }) } catch (e) { log('shot failed', name, e.message) } }

// timed runPlan with the repeat rule (50-100 ms: 5 runs; > 100 ms: 3 runs)
async function timedRow(page, makeEval, arg) {
  const runs = []
  const once = async () => { const r = await page.evaluate(makeEval, arg); runs.push(r); return r }
  const first = await once()
  const n = first.maxLT > 100 ? 3 : first.maxLT > 50 ? 5 : 1
  for (let i = 1; i < n; i++) await once()
  const maxima = runs.map((r) => r.maxLT).sort((a, b) => a - b)
  return { runs: runs.map((r) => ({ ms: r.ms, maxLT: r.maxLT, lt: r.lt.slice(0, 12), err: r.err, prof: r.prof })), maxima, median: maxima[Math.floor(maxima.length / 2)], first: first.r }
}
const RUNPLAN_TIMED = ({ plan, imgs }) => __rt.timed(async () => {
  const images = {}; for (const [k, spec] of Object.entries(imgs || {})) images[k] = window.__imgcache?.[spec.key] || __rt.mkImage(spec)
  const r = await runPlan(plan, { images }); return { failed: !!r.failed, superseded: !!r.superseded, issues: __rt.issues(r.issues), atlas: r.atlas, parts: r.parts, people: r.people, cams: r.cams, buildMs: r.buildMs, passes: r.passes }
})

// ───────────────────────── scenarios ─────────────────────────
const SC = {}

SC.S1 = async (browser) => {
  const page = await newPage(browser, 'S1'), out = {}
  const v2 = await page.evaluate(async () => (await import('./plans.js')).v2)
  out.v2 = v2
  const t = await timedRow(page, RUNPLAN_TIMED, { plan: v2 })
  out.timedBuild = t; out.build1 = t.first
  // pixels right after the (last) build, fixed order (compared in S12.1)
  out.hashes = await page.evaluate(() => ['aerial', 'street', 'food'].map((n) => { shoot(n, 10); return hashPixels() }))
  out.prompt = await page.evaluate((p) => __rt.prompt(p), v2)
  out.scan = await page.evaluate(() => __rt.scan())
  out.shots = await page.evaluate(() => __rt.shootAll(__rt.camNames()))
  await page.evaluate(() => shoot('aerial', 10)); await shot(page, 'S1_aerial')
  // memory over rebuilds
  out.mem = []
  for (let i = 0; i < 6; i++) { const r = await page.evaluate(async (p) => { const r = await runPlan(p); return { failed: !!r.failed, mem: __rt.mem() } }, v2); out.mem.push(r) }
  // proposal timing (P2) and sync/async equality
  out.propTimed = await timedRow(page, ({ plan, patch }) => __rt.timed(async () => { const r = await SET.applyProposalAsync(plan, patch); return { applied: r.applied, issues: r.issues } }), { plan: v2, patch: S.v2Patches.P2 })
  out.props = await page.evaluate(async ({ plan, patches }) => {
    const o = {}
    for (const [k, p] of Object.entries(patches)) { const a = SET.applyProposal(plan, p), b = await SET.applyProposalAsync(plan, p); o[k] = { equal: JSON.stringify(a) === JSON.stringify(b), applied: a.applied, issues: a.issues, mainAt: (a.plan.items || []).find((x) => x.id === 'main')?.at, mainArt: (a.plan.items || []).find((x) => x.id === 'main')?.art } }
    return o
  }, { plan: v2, patches: S.v2Patches })
  out.console = page.__con
  await page.close(); return out
}

// S2 + S3: pins
SC.S2 = async (browser) => {
  const page = await newPage(browser, 'S2'), out = {}
  out.patches = await page.evaluate(async ({ plan, patches, dupPin, dupPatch }) => {
    const ids = ['s1', 'sh1', 'pr1', 'r1', 's2', 'h1', 'd1']
    const snap = (pl) => { const C = SET.compile(pl); const o = {}; for (const id of ids) o[id] = __rt.rec(C, id); o.g1 = __rt.group(C, 'g1'); o.fzPanels = C.items.get('fz')?.panels ?? null; return o }
    const res = {}
    const before = snap(plan), planJSON = JSON.stringify(plan)
    for (const [k, p] of Object.entries(patches)) {
      const a = SET.applyProposal(plan, p), b = await SET.applyProposalAsync(plan, p)
      const after = snap(a.plan)
      res[k] = { applied: a.applied, stale: a.stale, issues: a.issues, equal: JSON.stringify(a) === JSON.stringify(b), inputSame: JSON.stringify(plan) === planJSON, after,
        next: Object.fromEntries((a.plan.items || []).filter((x) => ['s1', 's2', 'd1', 'h1', 'g1'].includes(x.id)).map((x) => [x.id, x])), pxCount: (a.plan.items || []).filter((x) => /^px\\d+$/.test(x.id)).length }
    }
    // dup pin
    const dj = JSON.stringify(dupPin), a = SET.applyProposal(dupPin, dupPatch), b = await SET.applyProposalAsync(dupPin, dupPatch)
    const C2 = SET.compile(a.plan)
    res.DUP = { applied: a.applied, issues: a.issues, equal: JSON.stringify(a) === JSON.stringify(b), inputSame: JSON.stringify(dupPin) === dj, a: __rt.rec(C2, 'a') }
    return { before, res }
  }, { plan: S.pinsLook, patches: S.pinPatches, dupPin: S.dupPin, dupPatch: S.dupPatch })
  log('S2 pins done; parts flood…')
  out.flood = await page.evaluate(({ plan, patch }) => {
    const t0 = performance.now()
    const C0 = SET.compile(plan), before = { pf: __rt.rec(C0, 'PF'), parts: C0.parts.list.length, tooMany: C0.issues.filter((i) => i.check === 'too_many').map((i) => i.id) }
    const a = SET.applyProposal(plan, patch)
    const C1 = SET.compile(a.plan), after = { pf: __rt.rec(C1, 'PF'), parts: C1.parts.list.length, tooMany: C1.issues.filter((i) => i.check === 'too_many').map((i) => ({ id: i.id, msg: i.msg })) }
    return { before, after, applied: a.applied, issues: a.issues, gridFlags: (a.plan.items.find((x) => x.id === 'grid') || {}).flags, ms: Math.round(performance.now() - t0) }
  }, { plan: S.partsFlood, patch: S.partsFloodPatch })
  out.console = page.__con
  await page.close(); return out
}

SC.S4 = async (browser) => {
  const page = await newPage(browser, 'S4'), out = {}
  out.cases = await page.evaluate((cases) => {
    const o = {}
    for (const [k, plan] of Object.entries(cases)) {
      const C = SET.compile(plan)
      o[k] = { site: C.site, issues: __rt.issues(C.issues).filter((i) => ['fire_lane', 'overlap', 'blocked_path', 'invalid_field', 'invalid_site', 'slot_skipped', 'out_of_site'].includes(i.check)), built: [...C.items.keys()].length, prompt: SET.buildPrompt(C, plan).slice(0, 200) }
    }
    return o
  }, S.fireLane)
  out.fl11Timed = await timedRow(page, RUNPLAN_TIMED, { plan: S.fireLane.FL11 })
  out.console = page.__con
  await page.close(); return out
}

SC.S5 = async (browser) => {
  const page = await newPage(browser, 'S5'), out = {}
  out.cases = await page.evaluate((cases) => {
    const o = {}
    for (const [k, plan] of Object.entries(cases)) {
      const C = SET.compile(plan), bp = C.issues.filter((i) => i.check === 'blocked_path' && i.ids?.[0] === 'f')
      const gaps = bp.flatMap((i) => i.gaps || [])
      const p2 = JSON.parse(JSON.stringify(plan)); const f = p2.items.find((x) => x.id === 'f'); f.gaps = [...(f.gaps || []), ...gaps]
      const C2 = SET.compile(p2)
      o[k] = { blocked: bp.map((i) => ({ msg: i.msg, gaps: i.gaps, fix: i.fix })), fenceIssues: __rt.issues(C.issues).filter((i) => (i.ids || []).includes('f')), afterFix: __rt.issues(C2.issues).filter((i) => i.check === 'blocked_path' && i.ids?.[0] === 'f'), afterFixAll: __rt.issues(C2.issues).filter((i) => (i.ids || []).includes('f')).map((i) => i.check + ': ' + i.msg), appliedGaps: gaps }
    }
    return o
  }, S.fencePath)
  out.console = page.__con
  await page.close(); return out
}

SC.S6 = async (browser) => {
  const page = await newPage(browser, 'S6'), out = {}
  out.build = await page.evaluate(async (plan) => { const r = await runPlan(plan); return { failed: !!r.failed, issues: __rt.issues(r.issues), cams: r.cams } }, S.camWorld)
  out.shipHash = await page.evaluate(() => { shoot('ship_cam', 3); return hashPixels() })
  out.shots = await page.evaluate(() => __rt.shootAll(['behind_hoard', 'clear_cam', 'ship_cam', 'plan']))
  for (const n of ['behind_hoard', 'clear_cam']) { await page.evaluate((n) => shoot(n, 10), n); await shot(page, 'S6_' + n) }
  out.gondolaShot = await page.evaluate(() => { const s = shoot('gondola', 0); return s ? { calls: s.calls, tris: s.tris } : null })
  // what the hoard camera sees: share of the frame that is the wrap's red
  out.hoardRed = await page.evaluate(() => { shoot('behind_hoard', 10); const d = pixels(); let red = 0, n = 0; for (let i = 0; i < d.length; i += 4 * 97) { n++; if (d[i] > 150 && d[i + 1] < 90 && d[i + 2] < 90) red++ } return +(red / n).toFixed(3) })
  out.console = page.__con
  await page.close(); return out
}

SC.S7 = async () => {
  const browser = await launch(), out = {}
  try {
    const page = await newPage(browser, 'S7')
    out.build = await withTimeout(page.evaluate(async (json) => { const plan = JSON.parse(json); const r = await runPlan(plan); const C = SET.last?.C; return { failed: !!r.failed, issues: __rt.issues(r.issues), built: C ? [...C.items.keys()] : null, cams: r.cams, prompt: C ? SET.buildPrompt(C, plan) : null } }, S.hostileJSON), 120000, 'S7 build')
    out.scan = await page.evaluate(() => __rt.scan())
    out.console = page.__con
  } catch (e) { out.error = String(e) } finally { await browser.close() }
  return out
}

SC.S8 = async (browser) => {
  const page = await newPage(browser, 'S8'), out = {}
  out.build = await page.evaluate(async (plan) => { const r = await runPlan(plan); return { failed: !!r.failed, issues: __rt.issues(r.issues), prompt: __rt.prompt(plan), drawn15: SET.last.atlas.byId.get('sign_t15.face')?.r?.text ?? null, drawnAll: Object.fromEntries([...SET.last.atlas.byId.entries()].filter(([k]) => /^sign_t\\d+\\.face$/.test(k)).map(([k, v]) => [k, v.r?.text])) } }, S.promptPlan)
  out.stand = await page.evaluate((p) => SET.buildPrompt(SET.compile(p), p), S.promptStand)
  out.outdoor = await page.evaluate((p) => SET.buildPrompt(SET.compile(p), p), S.promptOutdoor)
  out.p500 = await page.evaluate((p) => SET.buildPrompt(SET.compile(p), p), S.prompt500)
  await page.evaluate(() => shoot('front', 10)); await shot(page, 'S8_front')
  out.console = page.__con
  await page.close(); return out
}

SC.S9 = async (browser) => {
  const out = {}
  const spec = S.imageSpecs
  let page = await newPage(browser, 'S9a')
  // basic
  out.basic = await page.evaluate(async ({ plan, spec }) => {
    const images = {}; for (const k of ['tiny', 'clear', 'word', 'zero', 'tall', 'wide']) images[k] = __rt.mkImage(spec[k])
    const r = await runPlan(plan, { images }); const C = SET.last.C
    return { failed: !!r.failed, issues: __rt.issues(r.issues), built: [...C.items.keys()], scan: __rt.scan() }
  }, { plan: S.imgBasic, spec })
  await page.evaluate(() => shoot('front', 10)); await shot(page, 'S9_basic')
  out.basicShot = await page.evaluate(() => __rt.shootAll(['front']))
  // edge 4096
  await page.evaluate((spec) => { window.__imgcache = { e4096: __rt.mkImage(spec.e4096), e4096b: __rt.mkImage(spec.e4096b) } }, spec)
  out.edge = await timedRow(page, RUNPLAN_TIMED, { plan: S.imgEdge, imgs: { e4096: { key: 'e4096' } } })
  out.edgeReplace = await timedRow(page, () => __rt.timed(async () => { const r = SET.last.atlas.replace('b.face', window.__imgcache.e4096b); const o = { ok: r?.ok, pending: !!r?.pending }; if (r?.done) Object.assign(o, await r.done); return o }), null)
  out.edgeShot = await page.evaluate(() => __rt.shootAll(['front']))
  await page.close()
  // wrap with 12 x 4096
  page = await newPage(browser, 'S9b')
  await page.evaluate((spec) => { window.__imgcache = { e4096: __rt.mkImage(spec.e4096) } }, spec)
  const wrapImgs = Object.fromEntries(S.imgWrapKeys.map((k) => [k, { key: 'e4096' }]))
  out.wrap = await timedRow(page, RUNPLAN_TIMED, { plan: S.imgWrap, imgs: wrapImgs })
  await page.evaluate(() => shoot('front', 10)); await shot(page, 'S9_wrap')
  out.wrapShot = await page.evaluate(() => __rt.shootAll(['front']))
  await page.close()
  // huge
  page = await newPage(browser, 'S9c')
  await page.evaluate((spec) => { window.__imgcache = { huge: __rt.mkImage(spec.huge) } }, spec)
  out.huge = await timedRow(page, RUNPLAN_TIMED, { plan: S.imgHuge, imgs: { huge: { key: 'huge' } } })
  out.hugeCell = await page.evaluate(() => { const e = SET.last.atlas.byId.get('bh.face'); return e ? { srcPx: e.r.srcPx, px: e.r.px } : null })
  await page.close()
  // swaps
  page = await newPage(browser, 'S9d')
  await page.evaluate((spec) => { window.__imgcache = {}; for (const k of ['bigRed', 'bigBlue', 'smallGreen', 'smallStart']) window.__imgcache[k] = __rt.mkImage(spec[k]) }, spec)
  const build = () => page.evaluate(async (plan) => { const r = await runPlan(plan, { images: { start: window.__imgcache.smallStart } }); return { failed: !!r.failed } }, S.imgSwap)
  const hash = () => page.evaluate(() => { shoot('front', 10); return hashPixels() })
  await build(); out.refStart = await hash()
  out.swap1 = await page.evaluate(async () => { const r = SET.last.atlas.replace('b.face', window.__imgcache.bigRed); const o = { ok: r?.ok, pending: r?.pending, hasDone: typeof r?.done?.then === 'function' }; if (r?.done) { const d = await r.done; o.done = { ok: d.ok, superseded: d.superseded, issues: d.issues } } return o })
  out.refRed = await hash()
  await build(); await page.evaluate(() => SET.last.atlas.replace('b.face', window.__imgcache.smallGreen)); out.refGreen = await hash()
  await build(); await page.evaluate(async () => { const r = SET.last.atlas.replace('b.face', window.__imgcache.bigBlue); if (r?.done) await r.done }); out.refBlue = await hash()
  await build(); out.seqA = await page.evaluate(async () => { const r1 = SET.last.atlas.replace('b.face', window.__imgcache.bigBlue); const r2 = SET.last.atlas.replace('b.face', window.__imgcache.smallGreen); const d1 = r1?.done ? await r1.done : null; await __rt.sleep(200); return { r2: { ok: r2?.ok, pending: !!r2?.pending }, d1: d1 && { ok: d1.ok, superseded: !!d1.superseded } } }); out.seqA.hash = await hash()
  await build(); out.seqB = await page.evaluate(async () => { const r1 = SET.last.atlas.replace('b.face', window.__imgcache.smallGreen); const r2 = SET.last.atlas.replace('b.face', window.__imgcache.bigBlue); const d2 = r2?.done ? await r2.done : null; return { d2: d2 && { ok: d2.ok, superseded: !!d2.superseded } } }); out.seqB.hash = await hash()
  await build(); out.ten = await timedRow(page, () => __rt.timed(async () => { const ds = []; for (let i = 0; i < 10; i++) { const r = SET.last.atlas.replace('b.face', i % 2 ? window.__imgcache.bigBlue : window.__imgcache.bigRed); if (r?.done) ds.push(r.done) } const all = await Promise.all(ds); return all.map((d) => ({ ok: d.ok, superseded: !!d.superseded })) }), null); out.ten.hash = await hash()
  await build(); out.during = await page.evaluate(async (plan) => { const r = SET.last.atlas.replace('b.face', window.__imgcache.bigRed); const p = runPlan(plan, { images: { start: window.__imgcache.smallStart } }); const [d, b] = await Promise.all([r?.done, p]); return { pending: !!r?.pending, done: d && { ok: d.ok, superseded: !!d.superseded, issues: d.issues }, build: { failed: !!b.failed, superseded: !!b.superseded } } }, S.imgSwap); out.during.hash = await hash()
  await page.evaluate(() => shoot('front', 10)); await shot(page, 'S9_during')
  await build(); out.memSwap = await page.evaluate(async () => { shoot('front', 10); const m0 = __rt.mem(); for (let i = 0; i < 20; i++) { SET.last.atlas.replace('b.face', i % 2 ? window.__imgcache.smallGreen : window.__imgcache.smallStart); shoot('front', 10) } return { m0, m1: __rt.mem() } })
  out.console = page.__con
  await page.close(); return out
}

SC.S10 = async () => {
  const out = {}
  let browser = await launch()
  try {
    const page = await newPage(browser, 'S10')
    out.bad = await withTimeout(page.evaluate(async (plan) => { const r = await runPlan(plan); const C = SET.last.C; return { failed: !!r.failed, issues: __rt.issues(r.issues), built: [...C.items.keys()], cams: r.cams, spots: C.spots.map((s) => [+s.x.toFixed(2), +s.z.toFixed(2), s.kind]), scan: __rt.scan() } }, S.badInput), 120000, 'bad')
    out.weird = []
    for (const doc of S.weirdDocs) {
      try { out.weird.push(await withTimeout(page.evaluate(async (j) => { const t0 = performance.now(); let r; try { r = await runPlan(JSON.parse(j)) } catch (e) { return { doc: j, threw: String(e) } } return { doc: j, failed: !!r.failed, errors: (r.issues || []).filter((i) => i.level === 'error').map((i) => i.check + ': ' + i.msg).slice(0, 5), ms: Math.round(performance.now() - t0) } }, doc), 30000, 'weird')) } catch (e) { out.weird.push({ doc, timeout: String(e) }) }
    }
    out.extremes = {}
    for (const [k, plan] of Object.entries(S.extremes)) {
      out.extremes[k] = await withTimeout(page.evaluate(async (plan) => { const r = await runPlan(plan); const C = SET.last.C; return { failed: !!r.failed, issues: __rt.issues(r.issues).filter((i) => i.level === 'error'), built: [...C.items.keys()], prompt: SET.buildPrompt(C, plan).slice(0, 220), scan: __rt.scan(), shots: __rt.shootAll(__rt.camNames()) } }, plan), 120000, 'extreme ' + k)
    }
    out.console = page.__con
  } catch (e) { out.error = String(e) } finally { await browser.close() }
  return out
}

SC.S11 = async (browser) => {
  const out = {}
  const big = S.bigFestival(4)
  let page = await newPage(browser, 'S11a')
  out.big = await timedRow(page, RUNPLAN_TIMED, { plan: big })
  out.bigShots = await page.evaluate(() => __rt.shootAll(__rt.camNames()))
  await page.evaluate(() => shoot('plan', 10)); await shot(page, 'S11_big_plan')
  await page.close()
  page = await newPage(browser, 'S11b')
  const gps = S.gpsPlan()
  out.gps = await timedRow(page, RUNPLAN_TIMED, { plan: gps })
  out.gpsProp = await timedRow(page, ({ plan, patch }) => __rt.timed(async () => { const r = await SET.applyProposalAsync(plan, patch); return { applied: r.applied, issues: r.issues } }), { plan: gps, patch: S.gpsPatch })
  out.gpsPrepare = await page.evaluate(({ plan, patch }) => { const t0 = performance.now(); SET.compile({ ...plan, items: plan.items.slice(0, 1) }, { checks: false, rules: false }); const t1 = performance.now(); SET.applyProposal(plan, patch); return { onePathCompileMs: Math.round(t1 - t0), syncProposalMs: Math.round(performance.now() - t1) } }, { plan: gps, patch: S.gpsPatch })
  out.gpsShots = await page.evaluate(() => __rt.shootAll(__rt.camNames()))
  await page.close()
  page = await newPage(browser, 'S11c')
  out.crowd = await timedRow(page, RUNPLAN_TIMED, { plan: S.bigCrowd })
  out.crowdShots = await page.evaluate(() => __rt.shootAll(__rt.camNames()))
  await page.evaluate(() => shoot('pit', 10)); await shot(page, 'S11_crowd_pit')
  await page.close()
  page = await newPage(browser, 'S11d')
  out.tex = await timedRow(page, RUNPLAN_TIMED, { plan: S.textureFlood })
  out.texShots = await page.evaluate(() => __rt.shootAll(__rt.camNames()))
  await page.close()
  page = await newPage(browser, 'S11e')
  out.tris = await page.evaluate(async (plan) => { const r = await runPlan(plan); return { failed: !!r.failed, issues: __rt.issues(r.issues).filter((i) => /^budget/.test(i.check) || i.level === 'error'), shots: __rt.shootAll(__rt.camNames()), parts: r.parts } }, S.heavyTris)
  await page.evaluate(() => shoot('wide', 10)); await shot(page, 'S11_heavy')
  await page.close()
  // extreme poles: own browser, kill timer
  const b2 = await launch()
  try {
    const p2 = await newPage(b2, 'S11f')
    const t0 = Date.now()
    out.poles = await withTimeout(p2.evaluate(RUNPLAN_TIMED, { plan: S.extremePoles }), 240000, 'extreme poles')
    out.poles.wallMs = Date.now() - t0
    out.poles.r = out.poles.r && { ...out.poles.r, issues: out.poles.r.issues.slice(0, 5), issueCount: out.poles.r.issues.length }
  } catch (e) { out.poles = { error: String(e) } } finally { await b2.close() }
  return out
}

SC.S12 = async (browser) => {
  const out = {}
  const v2 = R.S1?.v2 || (await (async () => { const p = await newPage(browser); const v = await p.evaluate(async () => (await import('./plans.js')).v2); await p.close(); return v })())
  // 12.1 shuffled
  let page = await newPage(browser, 'S12a')
  out.shuffled = await page.evaluate(async (v2) => { const p = __rt.shuffle(v2, 12345); const r = await runPlan(p); const hashes = ['aerial', 'street', 'food'].map((n) => { shoot(n, 10); return hashPixels() }); return { issues: __rt.issues(r.issues), prompt: __rt.prompt(p), hashes, keysDiffer: JSON.stringify(Object.keys(p)) !== JSON.stringify(Object.keys(v2)) } }, v2)
  await page.close()
  // references
  const ref = async (plan) => { const p = await newPage(browser); const r = await p.evaluate(async (plan) => { const r = await runPlan(plan); shoot('c', 10); return { census: SET.S.census(), hash: hashPixels(), mem: __rt.mem(), issues: __rt.issues(r.issues), prompt: __rt.prompt(plan) } }, plan); return { page: p, r } }
  const RA = await ref(S.smallA), RB = await ref(S.smallB)
  out.refA = RA.r; out.refB = RB.r
  // 12.6 same plan twice on one page, 12.8 A,B,A memory
  out.twice = await RA.page.evaluate(async ({ A, B }) => { const r2 = await runPlan(A); shoot('c', 10); const second = { issues: __rt.issues(r2.issues), prompt: __rt.prompt(A), hash: hashPixels(), mem: __rt.mem() }; await runPlan(B); const memB = __rt.mem(); await runPlan(A); shoot('c', 10); return { second, memB, memA3: __rt.mem(), hash3: hashPixels() } }, { A: S.smallA, B: S.smallB })
  await RA.page.close(); await RB.page.close()
  // 12.2
  page = await newPage(browser, 'S12b')
  out.concurrent = await page.evaluate(async ({ A, B }) => { const pa = runPlan(A), pb = runPlan(B); const [a, b] = await Promise.all([pa, pb]); shoot('c', 10); return { a: { superseded: !!a.superseded, failed: !!a.failed }, b: { superseded: !!b.superseded, failed: !!b.failed }, census: SET.S.census(), hash: hashPixels(), lastName: SET.last.plan.name } }, { A: S.smallA, B: S.smallB })
  await page.close()
  // 12.3
  page = await newPage(browser, 'S12c')
  out.rapid = await page.evaluate(async ({ A, B }) => { const ps = []; for (let i = 0; i < 10; i++) ps.push(runPlan(i % 2 ? A : B)); const rs = await Promise.all(ps); shoot('c', 10); return { sup: rs.map((r) => !!r.superseded), census: SET.S.census(), hash: hashPixels(), lastName: SET.last.plan.name } }, { A: S.smallA, B: S.smallB })
  await page.close()
  // 12.4
  page = await newPage(browser, 'S12d')
  out.bigThenSmall = await page.evaluate(async ({ big, A }) => { const p1 = runPlan(big); await __rt.sleep(300); const p2 = runPlan(A); const [r1, r2] = await Promise.all([p1, p2]); shoot('c', 10); return { r1: { superseded: !!r1.superseded }, r2: { superseded: !!r2.superseded }, census: SET.S.census(), hash: hashPixels(), mem: __rt.mem(), lastName: SET.last.plan.name } }, { big: S.bigFestival(2), A: S.smallA })
  await page.close()
  // 12.5 crowd LOD and shot order
  page = await newPage(browser, 'S12e')
  out.lod = await page.evaluate(async (plan) => {
    await runPlan(plan)
    const h = (n) => { const s = shoot(n, 10); return { hash: hashPixels(), lod: s.crowd?.lodCounts, calls: s.calls, tris: s.tris } }
    h('A'); const afterA = h('X'); h('B'); const afterB = h('X'); h('A'); const afterA2 = h('X')
    return { afterA, afterB, afterA2 }
  }, S.crowdLod)
  await page.evaluate(() => { shoot('A', 10); shoot('X', 10) }); await shot(page, 'S12_X_afterA')
  await page.evaluate(() => { shoot('B', 10); shoot('X', 10) }); await shot(page, 'S12_X_afterB')
  await page.close()
  // 12.7 ride determinism (second fresh page; S6 holds the first)
  page = await newPage(browser, 'S12f')
  out.shipHash2 = await page.evaluate(async (plan) => { await runPlan(plan); shoot('ship_cam', 3); return hashPixels() }, S.camWorld)
  await page.close()
  return out
}

;(async () => {
  const want = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SC)
  const browser = await launch()
  for (const k of want) {
    const t0 = Date.now(); log('start', k)
    try { R[k] = await SC[k](browser); R[k]._ms = Date.now() - t0 } catch (e) { R[k] = { ...(R[k] || {}), error: String(e && e.stack || e), _ms: Date.now() - t0 }; log('ERROR', k, String(e).slice(0, 300)) }
    save(); log('done', k, Date.now() - t0, 'ms')
  }
  await browser.close()
})()
