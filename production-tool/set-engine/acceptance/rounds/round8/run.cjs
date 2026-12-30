// Red team round 8 harness. Usage: node run.cjs [job ...]  (no args = all). Merges into results.json.
const { chromium } = require('playwright')
const fs = require('fs'), path = require('path')
const SC = require('./scenarios.cjs')
const { PLANS, PROPOSALS, P11, P11b, P12, BAD1_REST } = SC
const URL = process.env.RT_URL || 'http://127.0.0.1:8765/engine/run.html?w=1600&h=900'
const ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-precise-memory-info']
const OUT = path.join(__dirname, 'results.json'), SHOTS = path.join(__dirname, 'shots')
const R = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {}
const save = () => fs.writeFileSync(OUT, JSON.stringify(R, null, 1))
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)

// helpers defined in every page
const LIB = () => {
  const H = (window.__rt = {})
  H.J = (x) => JSON.parse(JSON.stringify(x ?? null))
  H.root = (sid) => { const s = String(sid ?? ''); const k = s.indexOf('/'); return k < 0 ? s : s.slice(0, k) }
  H.sum = (C) => {
    const partsBySid = {}; for (const p of C.parts.list) { const r = H.root(p.sid); partsBySid[r] = (partsBySid[r] || 0) + 1 }
    const y0 = {}; for (const [k, r] of C.items) y0[k] = r.y0
    return { issues: H.J(C.issues), items: [...C.items.keys()], y0, partsBySid }
  }
  H.compile = (plan) => { const C = SET.compile(plan); return { C, ...H.sum(C) } }
  H.mm = (m) => m.elements.map((v) => Math.round(v * 1000)).join(',')
  H.print = (C, ids) => {
    const out = {}
    for (const id of ids) {
      const parts = C.parts.list.filter((p) => H.root(p.sid) === id).map((p) => p.prim + ':' + H.mm(p.m)).sort()
      const grp = [...C.items.values()].filter((r) => r.group === id).map((r) => r.id).sort()
      out[id] = parts.join('|') + '#' + grp.join(',')
    }
    return out
  }
  H.canvas = (w, h, col) => { const c = document.createElement('canvas'); c.width = w; c.height = h; if (w && h) { const x = c.getContext('2d'); x.fillStyle = col; x.fillRect(0, 0, w, h) } return c }
  H.cls = ([r, g, b]) => r > 200 && g < 60 && b < 60 ? 'r' : r < 60 && g > 200 && b < 60 ? 'g' : r > 200 && g > 200 && b < 60 ? 'y' : r > 200 && g < 60 && b > 200 ? 'm' : r < 60 && g > 200 && b > 200 ? 'c' : `other(${r},${g},${b})`
  H.cell = (id, atlas = SET.last?.atlas) => {
    const e = atlas?.byId.get(id); if (!e) return 'missing'
    const c = e.cell, cv = atlas.canvases[c.p]; const d = cv.getContext('2d').getImageData(Math.floor(c.x + c.w / 2), Math.floor(c.y + c.h / 2), 1, 1).data
    return H.cls(d)
  }
  H.find = (plan, id) => plan.items.find((i) => i.id === id)
  H.rev = (v) => Array.isArray(v) ? v.map(H.rev) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).reverse().map((k) => [k, H.rev(v[k])])) : v
  H.shotHash = (name) => { const r = shoot(name); return r ? hashPixels() : null }
}

async function freshPage(browser, errs) {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errs && errs.push(String(e.message || e).slice(0, 300)))
  page.on('console', (m) => { if (m.type() === 'error' && errs) errs.push('console: ' + m.text().slice(0, 300)) })
  await page.goto(URL)
  await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  await page.evaluate(LIB)
  return { page, ctx }
}
const launch = () => chromium.launch({ args: ARGS })

const JOBS = {}
// ───── S1
JOBS.S1 = async (b) => {
  const errs = []; const { page, ctx } = await freshPage(b, errs)
  const out = await page.evaluate(({ S1A, S1B, S1C }) => {
    const H = __rt, o = {}
    for (const [k, p] of Object.entries({ S1A, S1B, S1C })) { const { C, ...s } = H.compile(p); o[k] = s }
    const plan = { ...S1A, items: [...S1A.items, { id: 'pinst', kind: 'stall', at: [-20, 20], pinned: true }] }
    try { const r = SET.applyProposal(plan, { base_version: 0, add: [{ id: 'n1', kind: 'stall', on: 'f1' }] }); o.S1A.propReturned = !!r && typeof r === 'object'; o.S1A.propIssues = H.J(r?.issues) } catch (e) { o.S1A.propReturned = false; o.S1A.propErr = String(e) }
    return o
  }, { S1A: PLANS.S1A, S1B: PLANS.S1B, S1C: PLANS.S1C })
  Object.assign(R, out); R.S1_errors = errs; await ctx.close()
}
// ───── S2 pins
JOBS.PINS = async (b) => {
  const errs = []; const { page, ctx } = await freshPage(b, errs)
  const out = await page.evaluate(async ({ PINBASE, PROPOSALS, UNNAMED, CROWD, P11, P11b, P12 }) => {
    const H = __rt, o = {}, pinned = ['row', 'row2', 'fence1', 'poles', 'st1', 'lp']
    const base = SET.compile(PINBASE), basePrint = H.print(base, pinned)
    let syncAsyncEqual = true; const syncAsyncDiff = []
    for (const [k, P] of Object.entries(PROPOSALS)) {
      const r = SET.applyProposal(PINBASE, P), ra = await SET.applyProposalAsync(PINBASE, P)
      const a = JSON.stringify({ plan: r.plan, issues: r.issues, applied: r.applied }), c = JSON.stringify({ plan: ra.plan, issues: ra.issues, applied: ra.applied })
      if (a !== c) { syncAsyncEqual = false; syncAsyncDiff.push(k) }
      const f = (id) => H.find(r.plan, id) || {}
      const m = { issues: H.J(r.issues), applied: r.applied, fenceWrap: f('fence1').wrap?.text ?? null, polesBanner: f('poles').banner ?? null, st1Flags: f('st1').flags ?? null,
        rowFlags: f('row').flags ?? null, rowNames: f('row').names?.length ?? null, blkAt: f('blk').at, blkAAt: f('blkA').at, blkBAt: f('blkB').at, lpW: f('lp').w }
      if (k === 'P9') { let n = 0; for (let i = 0; i < 40; i++) if (JSON.stringify(f(`free${i}`).at) !== JSON.stringify(H.find(PINBASE, `free${i}`).at)) n++; m.movedOk = n }
      if (k === 'P10') { m.tooBig = r.issues.some((i) => /too big/.test(i.msg)); const C2 = SET.compile(r.plan); const p2 = H.print(C2, pinned); m.pinsSame = JSON.stringify(p2) === JSON.stringify(basePrint); m.pinsDiff = pinned.filter((id) => p2[id] !== basePrint[id]) }
      if (k === 'P16a') m.pPointsSame = JSON.stringify(f('p').points) === JSON.stringify(H.find(PINBASE, 'p').points)
      if (k === 'P16b') m.pKept = !!H.find(r.plan, 'p')
      o[k] = m
    }
    o.syncAsyncEqual = syncAsyncEqual; o.syncAsyncDiff = syncAsyncDiff
    const treesOf = (C) => C.parts.list.filter((p) => H.root(p.sid) === 'trees').map((p) => H.mm(p.m)).sort().join('|')
    const spotsOf = (C) => C.spots.map((s) => Math.round(s.x * 1000) + ',' + Math.round(s.z * 1000)).join('|')
    for (const [k, plan, P, added] of [['P11', UNNAMED, P11, 'unnamed[0]'], ['P11b', UNNAMED, P11b, 'kiosk9'], ['P12', CROWD, P12, 'bar1']]) {
      const r = SET.applyProposal(plan, P)
      const m = { issues: H.J(r.issues), applied: r.applied, inPlan: !!H.find(r.plan, added) }
      m.refused = r.issues.some((i) => i.check === 'pinned_moved') || !m.inPlan
      const C0 = SET.compile(plan), C1 = SET.compile(r.plan)
      if (k !== 'P12') { m.treesSame = treesOf(C0) === treesOf(C1); m.trees0 = C0.parts.list.filter((p) => H.root(p.sid) === 'trees').length; m.trees1 = C1.parts.list.filter((p) => H.root(p.sid) === 'trees').length; m.realIssues = H.J(C1.issues.filter((i) => i.level === 'error')) }
      else { m.spotsSame = spotsOf(C0) === spotsOf(C1); m.spots0 = C0.spots.length; m.spots1 = C1.spots.length }
      o[k] = m
    }
    return o
  }, { PINBASE: PLANS.PINBASE, PROPOSALS, UNNAMED: PLANS.UNNAMED, CROWD: PLANS.CROWD, P11, P11b, P12 })
  R.PINS = out; R.PINS_errors = errs; await ctx.close()
}
// ───── S3 lanes
JOBS.LANES = async (b) => {
  const errs = []; const { page, ctx } = await freshPage(b, errs)
  const keys = Object.keys(PLANS).filter((k) => /^L\d+$/.test(k))
  for (const k of keys) {
    const out = await page.evaluate((plan) => { const { C, ...s } = __rt.compile(plan); return { issues: s.issues, items: s.items.length } }, PLANS[k])
    R[k] = out; log(k, out.issues.filter((i) => i.check === 'fire_lane').length, 'lanes')
  }
  for (const [k, gen, kind, w, d] of [['L4', 'sr', 'shop', 5, 6], ['L5', 'sg', 'stall', 4, 3]]) {
    const o = await page.evaluate(({ plan, gen, kind, w, d }) => {
      const H = __rt, gaps = (C) => C.issues.filter((i) => i.check === 'fire_lane').map((i) => i.gap).sort((a, b) => a - b)
      const C = SET.compile(plan), pieces = [...C.items.values()].filter((r) => r.group === gen)
      const one = { ...plan, items: [...plan.items.filter((i) => i.id !== gen), ...pieces.map((r) => ({ id: r.id.replace('/', '_'), kind: r.kind, at: [r.pos.x, r.pos.z], yaw: r.pos.yaw * 180 / Math.PI, w: r.it.w ?? w, d: r.it.d ?? d, ...(r.it.h ? { h: r.it.h } : {}) }))] }
      const C2 = SET.compile(one)
      return { gapsRow: gaps(C), gapsOne: gaps(C2), pieceKinds: pieces.map((r) => r.kind + ':' + r.it.w + 'x' + r.it.d + (r.it.h ? 'h' + r.it.h : '')), oneIssues: H.J(C2.issues.map((i) => [i.check, i.id, i.gap])) }
    }, { plan: PLANS[k], gen, kind, w, d })
    Object.assign(R[k], o)
  }
  R.LANES_errors = errs; await ctx.close()
}
// ───── S4-S7 checks
JOBS.CHECKS = async (b) => {
  const errs = []; const { page, ctx } = await freshPage(b, errs)
  const out = await page.evaluate((P) => {
    const H = __rt, o = {}
    for (const k of ['CAMS', 'FB', 'FC', 'FD', 'FE', 'FF', 'FH', 'TREES']) { const { C, ...s } = H.compile(P[k]); o[k] = { issues: s.issues, items: s.items } }
    { const { C, ...s } = H.compile(P.TENTS); const wallBoxes = {}, mats = {}
      for (const id of s.items) { const ps = C.parts.list.filter((p) => H.root(p.sid) === id); wallBoxes[id] = ps.filter((p) => p.prim === 'box' && p.mat === 'cloth').length; mats[id] = [...new Set(ps.map((p) => p.prim + '/' + p.mat))] }
      const rel = (id) => { const r = C.items.get(id); if (!r) return null; return C.parts.list.filter((p) => H.root(p.sid) === id).map((p) => { const e = [...p.m.elements]; e[12] -= r.pos.x; e[14] -= r.pos.z; return p.prim + ':' + e.map((v) => Math.round(v * 1000)).join(',') }).sort().join('|') }
      o.TENTS = { issues: s.issues, items: s.items, wallBoxes, mats, sameFrontSouth: rel('tfront') !== null && rel('tfront') === rel('tsouth') } }
    { const { C, ...s } = H.compile(P.FA); const bp = s.issues.find((i) => i.check === 'blocked_path'); o.FA = { issues: s.issues, items: s.items, fixGaps: bp?.gaps ?? null }
      if (bp?.gaps) { const fa = JSON.parse(JSON.stringify(P.FA)); fa.items.find((i) => i.id === 'f').gaps = bp.gaps; const { C: C2, ...s2 } = H.compile(fa); o.FA_fix = { issues: s2.issues, items: s2.items } } }
    { const { C, ...s } = H.compile(P.FG); const g = C.items.get('gate'); o.FG = { issues: s.issues, items: s.items, gatePos: g ? { x: g.pos.x, z: g.pos.z } : null } }
    { const { C, ...s } = H.compile(P.ZERO); o.ZERO = { issues: s.issues, items: s.items, cams: C.cams.map((c) => c.name), spots: C.spots.length, partsBySid: s.partsBySid } }
    return o
  }, PLANS)
  Object.assign(R, out); R.CHECKS_errors = errs; await ctx.close()
}
// ───── S8 prompt
JOBS.PROMPT = async (b) => {
  const errs = []; const { page, ctx } = await freshPage(b, errs)
  const out = await page.evaluate(async (plan) => {
    const H = __rt, res = await runPlan(plan, {})
    const prompt = SET.buildPrompt(SET.last.C, plan)
    const tag = 'Sign texts (JSON): ', i0 = prompt.indexOf(tag); let listRaw = null, list = null, listParsed = false, afterList = false, rest = null
    if (i0 >= 0) {
      let i = i0 + tag.length, depth = 0, inS = false, esc = false, end = -1
      for (; i < prompt.length; i++) { const ch = prompt[i]; if (inS) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inS = false; continue } if (ch === '"') inS = true; else if (ch === '[') depth++; else if (ch === ']') { depth--; if (depth === 0) { end = i + 1; break } } }
      listRaw = prompt.slice(i0 + tag.length, end)
      try { list = JSON.parse(listRaw); listParsed = Array.isArray(list) } catch (e) { listParsed = false }
      rest = prompt.slice(end); afterList = /^( \+ \d+ more)?\. Again: keep sign text exactly as written\.$/.test(rest)
    }
    shoot('plain')
    return { prompt, list, listRaw, listParsed, afterList, rest, issues: H.J(res.issues), failed: !!res.failed }
  }, PLANS.PROMPT)
  await page.screenshot({ path: path.join(SHOTS, 'prompt_plain.png') })
  R.PROMPT = out; R.PROMPT_errors = errs; await ctx.close()
}
// ───── S9 art
JOBS.ART = async (b) => {
  const errs = []; const { page, ctx } = await freshPage(b, errs)
  const steps = {}
  const ev = async (name, fn, arg) => { try { steps[name] = await page.evaluate(fn, arg) } catch (e) { steps[name] = { err: String(e).slice(0, 300) } } log('ART', name, JSON.stringify(steps[name]).slice(0, 200)) }
  await ev('setup', async (plan) => {
    const H = __rt; window.__imgs = { logo: H.canvas(512, 256, '#ff0000') }; window.__ART = plan
    const r = await runPlan(plan, { images: __imgs }); window.__keys = [...SET.last.atlas.byId.keys()]
    return { failed: !!r.failed, keys: __keys, issues: r.issues.map((i) => [i.check, i.id]) }
  }, PLANS.ART)
  await ev('r1', () => { const H = __rt; const g = H.canvas(512, 512, '#00ff00'); const x = SET.last.atlas.replace('wall.face', g); return { ret: H.J(x), wall: H.cell('wall.face'), wall2: H.cell('wall[2].face') } })
  await ev('r2', () => { const H = __rt; const g = H.canvas(512, 512, '#00ff00'); const x = SET.last.atlas.replace('p[2]', g); return { ret: H.J(x), p: H.cell('p[0]'), pItem: H.cell('p[2].face'), wall2: H.cell('wall[2].face') } })
  await page.waitForTimeout(300)
  await ev('live', () => __rt.shotHash('front'))
  await page.screenshot({ path: path.join(SHOTS, 'art_live.png') })
  await ev('rebuild', async () => { const H = __rt; await runPlan(__ART, { images: __imgs }); const h = H.shotHash('front'); return { hash: h, wall: H.cell('wall.face'), p: H.cell('p[0]'), pItem: H.cell('p[2].face'), wall2: H.cell('wall[2].face') } })
  await page.screenshot({ path: path.join(SHOTS, 'art_rebuilt.png') })
  await ev('unread', () => { const H = __rt; const x = SET.last.atlas.replace('wall.face', H.canvas(0, 0)); return { ok: x?.ok, check: x?.issues?.[0]?.check, wallAfter: H.cell('wall.face') } })
  await ev('huge', async () => { const H = __rt; const y = H.canvas(8000, 8000, '#ffff00'); const x = SET.last.atlas.replace('wall[2].face', y); const pending = !!x?.pending; const d = x?.done ? await x.done : null; const afterDone = H.cell('wall[2].face'); await runPlan(__ART, { images: __imgs }); return { pending, done: H.J(d), afterDone, afterRebuild: H.cell('wall[2].face') } })
  await ev('during', async () => { const H = __rt; const old = SET.last.atlas; const m = H.canvas(512, 512, '#ff00ff'); let rr = null; const p = runPlan(__ART, { images: __imgs }); setTimeout(() => { rr = old.replace('wall.face', m) }, 0); const r = await p; return { cell: H.cell('wall.face'), replaced: H.J(rr), superseded: !!r.superseded, sameAtlas: SET.last.atlas === old } })
  await ev('cleared', async () => { const H = __rt; SET.clearArtSwaps(); await runPlan(__ART, { images: __imgs }); return { wall: H.cell('wall.face'), wall2: H.cell('wall[2].face'), p: H.cell('p[0]'), pItem: H.cell('p[2].face') } })
  await ev('race', async () => {
    const H = __rt, out = []
    for (let k = 0; k < 3; k++) { const c = H.canvas(8000, 8000, '#00ffff'); const x = SET.last.atlas.replace('wall.face', c); await runPlan(__ART, { images: __imgs }); out.push(H.cell('wall.face')); if (x?.done) await x.done; await new Promise((r) => setTimeout(r, 100)); out.push('later:' + H.cell('wall.face')); SET.clearArtSwaps(); await runPlan(__ART, { images: __imgs }) }
    return out
  })
  await ev('disposed', async (fence) => {
    const H = __rt; const c = H.canvas(8000, 8000, '#00ffff'); const x = SET.last.atlas.replace('wall.face', c)
    await runPlan(fence, { images: { w: H.canvas(1024, 256, '#ff0000') } }); const d = x?.done ? await x.done : null; await new Promise((r) => setTimeout(r, 3000)); return { done: H.J(d) }
  }, PLANS.ARTFENCE)
  const race = steps.race && Array.isArray(steps.race) ? steps.race.filter((v, i) => i % 2 === 0) : null
  R.ART = { r1: steps.r1, r2: steps.r2, liveHash: steps.live, rebuiltHash: steps.rebuild?.hash, r3: steps.rebuild, unread: steps.unread, huge: steps.huge, during: steps.during, cleared: steps.cleared, race, raceFull: steps.race, setup: steps.setup, disposed: steps.disposed, pageErrors: errs }
  await ctx.close()
}
JOBS.UNREAD = async (b) => {
  const errs = []; const { page, ctx } = await freshPage(b, errs)
  const out = await page.evaluate(async (plan) => {
    const H = __rt, img = new Image(); await new Promise((res) => { img.onerror = res; img.onload = res; img.src = '/nonexistent.png' })
    const images = { good: H.canvas(256, 128, '#ff0000'), zero: H.canvas(0, 0), broken: img, notpic: new Blob(['hello'], { type: 'text/plain' }) }
    const r = await runPlan(plan, { images }); return { issues: H.J(r.issues), failed: !!r.failed }
  }, PLANS.UNREAD)
  R.UNREAD = out; R.UNREAD_errors = errs; await ctx.close()
}
// ───── S10 determinism (three pages)
JOBS.DET = async (b) => {
  const errs = [], D = {}
  { const { page, ctx } = await freshPage(b, errs)
    const a = await page.evaluate(async () => {
      const H = __rt, { v2 } = await import('/engine/plans.js'); const cams = ['aerial', 'food', 'gate', 'main']
      const r1 = await runPlan(v2, {}); const h1 = {}; for (const c of cams) h1[c] = H.shotHash(c); const p1 = SET.buildPrompt(SET.last.C, v2)
      const rv = H.rev(v2); const r2 = await runPlan(rv, {}); const h2 = {}; for (const c of cams) h2[c] = H.shotHash(c); const p2 = SET.buildPrompt(SET.last.C, rv)
      const memA = { ...SET.S.renderer.info.memory }
      let r6; for (let k = 0; k < 4; k++) r6 = await runPlan(v2, {})
      for (const c of cams) shoot(c)   // post-freeze harness change 2: memory read after the same shots as memA
      const memB = { ...SET.S.renderer.info.memory }
      const budgetCams = SET.last.C.cams.map((c) => { const s = shoot(c.name); return { name: c.name, calls: s?.calls, tris: s?.tris, callIssue: r6.issues.some((i) => i.check === 'budget_calls' && i.id === c.name), triIssue: r6.issues.some((i) => i.check === 'budget_tris' && i.id === c.name) } })
      const i1 = JSON.stringify(r1.issues), i2 = JSON.stringify(r2.issues)
      let diff = null; if (i1 !== i2) { const a = r1.issues.map((x) => JSON.stringify(x)), b = r2.issues.map((x) => JSON.stringify(x)); diff = { onlyA: a.filter((x) => !b.includes(x)).slice(0, 5), onlyB: b.filter((x) => !a.includes(x)).slice(0, 5) } }
      return { issuesEqual: i1 === i2, issuesDiff: diff, promptEqual: p1 === p2, pixelsEqual: cams.every((c) => h1[c] === h2[c]), hashes: h1, hashesRev: h2, mem: { a: memA, b: memB }, budgetCams, v2name: v2.name, buildMs: [r1.buildMs, r2.buildMs] }
    })
    await page.evaluate(() => shoot('aerial')); await page.screenshot({ path: path.join(SHOTS, 'det_aerial.png') })
    Object.assign(D, a); await ctx.close() }
  { const { page, ctx } = await freshPage(b, errs)
    const c = await page.evaluate(async () => {
      const H = __rt, { v1, v2 } = await import('/engine/plans.js')
      const p1 = runPlan(v1, {}), p2 = runPlan(v2, {}); const [a, b2] = await Promise.all([p1, p2])
      const conc = { firstSuperseded: a.superseded === true, secondSuperseded: !!b2.superseded, name: SET.last.plan.name, v2name: v2.name, hash: H.shotHash('aerial') }
      const v2b = JSON.parse(JSON.stringify(v2)); v2b.items.find((i) => i.id === 'crowd_main').n = 100; v2b.name = 'v2b'
      const rb = await runPlan(v2b, {}); const v2bPeople = SET.last.C.spots.length
      const rs = await Promise.all([runPlan(v2, {}), runPlan(v1, {}), runPlan(v2b, {})])
      return { conc, three: { v2bPeople, people: SET.last.C.spots.length, name: SET.last.plan.name, superseded: rs.filter((r) => r.superseded).length } }
    })
    Object.assign(D, c); await ctx.close() }
  { const { page, ctx } = await freshPage(b, errs)
    const c = await page.evaluate(async () => {
      const H = __rt, { v2 } = await import('/engine/plans.js'); await runPlan(v2, {})
      const before = SET.S.renderer.info.programs.length; const per = {}
      for (const c of SET.last.C.cams) { shoot(c.name); per[c.name] = SET.S.renderer.info.programs.length }
      const after = SET.S.renderer.info.programs.length
      const hashes = {}; for (const c of ['gate', 'main', 'food', 'aerial']) hashes[c] = H.shotHash(c)
      return { programs: { before, after, per }, revHashes: hashes }
    })
    D.programs = c.programs; D.orderHashes = { forward: D.hashes, reversed: c.revHashes }; D.orderEqual = !!D.hashes && ['gate', 'main', 'food', 'aerial'].every((k) => D.hashes[k] === c.revHashes[k])
    await ctx.close() }
  D.pageErrors = errs; R.DET = D
}
// ───── S11 budgets
for (const k of ['WHEELPARK', 'CROWD200K', 'SIGNWALL']) JOBS[k] = async (b) => {
  const errs = []; const { page, ctx } = await freshPage(b, errs)
  const out = await page.evaluate(async (plan) => {
    const H = __rt, r = await runPlan(plan, {})
    const cams = (SET.last?.C.cams || []).map((c) => { const s = shoot(c.name); return { name: c.name, calls: s?.calls, tris: s?.tris, crowd: s?.crowd ? { inView: s.crowd.inView, hidden: s.crowd.hidden } : null, callIssue: r.issues.some((i) => i.check === 'budget_calls' && i.id === c.name), triIssue: r.issues.some((i) => i.check === 'budget_tris' && i.id === c.name) } })
    const keep = r.issues.filter((i, k) => k < 60 || /^budget_|crowd_hidden/.test(i.check)); const checks = {}; for (const i of r.issues) checks[i.check] = (checks[i.check] || 0) + 1
    return { issues: H.J(keep), checks, nIssues: r.issues.length, failed: !!r.failed, cams, atlasMB: r.atlas?.mb, passes: r.passes, people: r.people, parts: r.parts, buildMs: r.buildMs }
  }, PLANS[k])
  await page.screenshot({ path: path.join(SHOTS, `${k.toLowerCase()}.png`) })
  R[k] = out; R[k + '_errors'] = errs; await ctx.close()
}
// ───── S12 bad input
JOBS.BAD1 = async (b) => {
  const errs = []; const { page, ctx } = await freshPage(b, errs)
  R.BAD1 = await page.evaluate((rest) => { const H = __rt; const plan = { site: { w: 80, d: 80 }, items: [{ id: 'bigrow', kind: 'stall_grid', at: [0, 0], names: Array(4.5e6).fill('x') }, ...rest] }; const C = SET.compile(plan); return { issues: H.J(C.issues), items: [...C.items.keys()], siteW: C.site.w } }, BAD1_REST)
  R.BAD1_errors = errs; await ctx.close()
}
JOBS.BAD2 = async (b) => {
  const errs = []; const { page, ctx } = await freshPage(b, errs)
  R.BAD2 = await page.evaluate(async () => {
    const H = __rt, plan = { site: { w: 80, d: 80 }, items: [{ id: 'nanat', kind: 'stall', at: [NaN, 0] }, { id: 'infyaw', kind: 'stall', at: [5, 5], yaw: Infinity }, { id: 'ok', kind: 'stall', at: [10, 10] }],
      cameras: [{ name: 'nancam', pos: [NaN, 1, 2], look: [0, 0, 0] }, { name: 'okcam', pos: [0, 2, 20], look: [0, 1, 0] }] }
    const r = await runPlan(plan, {}); const C = SET.last?.C
    let nonFinite = null; if (C && !r.failed) { nonFinite = 0; for (const p of C.parts.list) for (const v of p.m.elements) if (!Number.isFinite(v)) nonFinite++; for (const s of C.spots) for (const v of [s.x, s.z]) if (!Number.isFinite(v)) nonFinite++ }
    const s = shoot('okcam')
    return { issues: H.J(r.issues), items: C ? [...C.items.keys()] : null, cams: r.cams, nonFinite, failed: !!r.failed, shot: s && { calls: s.calls, tris: s.tris } }
  })
  R.BAD2_errors = errs; await ctx.close()
}
JOBS.BAD3 = async (b) => {
  const errs = []; const { page, ctx } = await freshPage(b, errs)
  R.BAD3 = await page.evaluate(async (plan) => { const H = __rt, r = await runPlan(plan, {}); const s = shoot('near'); return { issues: H.J(r.issues), failed: !!r.failed, shot: s && { calls: s.calls, tris: s.tris } } }, PLANS.BAD3)
  R.BAD3_errors = errs; await ctx.close()
}
// hostile: each in its own browser with a kill timer
for (const h of ['H1', 'H2', 'H3', 'H4']) JOBS[h] = async () => {
  const browser = await launch(); const errs = []; let killed = false
  const kill = setTimeout(() => { killed = true; browser.close().catch(() => {}) }, 200000)
  const m = { resolved: false, failed: null, alive: false, ms: null, err: null }
  try {
    const { page } = await freshPage(browser, errs)
    const t0 = Date.now()
    const res = await Promise.race([page.evaluate(async (plan) => { const r = await runPlan(plan, {}); return { failed: !!r.failed, issues: r.issues.slice(0, 20).map((i) => ({ check: i.check, id: i.id, level: i.level, msg: String(i.msg).slice(0, 200) })), nIssues: r.issues.length, parts: r.parts, people: r.people } }, PLANS[h]), new Promise((r) => setTimeout(() => r('timeout'), 180000))])
    m.ms = Date.now() - t0
    if (res === 'timeout') m.err = 'no answer in 180 s'
    else { m.resolved = true; m.failed = res.failed; m.issues = res.issues; m.nIssues = res.nIssues; m.parts = res.parts; m.people = res.people }
    m.alive = await Promise.race([page.evaluate(() => 1 + 1).then((v) => v === 2), new Promise((r) => setTimeout(() => r(false), 10000))])
  } catch (e) { m.err = (killed ? 'killed: ' : '') + String(e).slice(0, 300) }
  clearTimeout(kill); m.pageErrors = errs; R[h] = m
  await browser.close().catch(() => {})
}
// ───── S13 timing: run alone (one browser, fresh page per run)
const TWORK = {
  T1: { prep: async () => { window.__v2 = (await import('/engine/plans.js')).v2 }, work: async () => runPlan(window.__v2, {}) },
  T2: { prep: async (P) => { window.__L16 = P.L16 }, work: async () => runPlan(window.__L16, {}) },
  T3: { prep: async (P) => { window.__PB = P.PINBASE; window.__P10 = P.P10 }, work: async () => SET.applyProposalAsync(window.__PB, window.__P10) },
  T4: { prep: async (P) => { await runPlan(P.ARTFENCE, { images: { w: __rt.canvas(1024, 256, '#ff0000') } }); window.__big = __rt.canvas(4096, 4096, '#00ff00') }, work: async () => { const x = SET.last.atlas.replace('af.wrap0', window.__big); if (x?.done) await x.done; return x } },
  T5: { prep: async (P) => { window.__imgs = { logo: __rt.canvas(512, 256, '#ff0000') }; await runPlan(P.ART, { images: window.__imgs }); const x = SET.last.atlas.replace('wall.face', __rt.canvas(8000, 8000, '#ffff00')); if (x?.done) await x.done; window.__ARTp = P.ART }, work: async () => runPlan(window.__ARTp, { images: window.__imgs }) },
}
async function timeOnce(b, k) {
  const errs = []; const { page, ctx } = await freshPage(b, errs)
  const P = { L16: PLANS.L16, PINBASE: PLANS.PINBASE, P10: PROPOSALS.P10, ARTFENCE: PLANS.ARTFENCE, ART: PLANS.ART }
  await page.evaluate(`(${TWORK[k].prep.toString()})(${JSON.stringify(P)})`)
  await page.waitForTimeout(800)
  await page.evaluate(`window.__tw = { done: false }; globalThis.__compileProf = []; setTimeout(async () => { const t0 = performance.now(); window.__tw.t0 = t0; let r; try { r = await (${TWORK[k].work.toString()})() } catch (e) { window.__tw.err = String(e) } window.__tw.t1 = performance.now(); window.__tw.ret = r && { failed: !!r.failed, superseded: !!r.superseded, ok: r.ok, applied: r.applied, n: r.issues?.length }; window.__tw.done = true }, 0)`)
  await page.waitForFunction(() => window.__tw.done, null, { timeout: 300000, polling: 200 })
  await page.waitForTimeout(1200)
  const o = await page.evaluate(() => { const { t0, t1 } = window.__tw; const L = SET.longTasks.filter((e) => e.start >= t0 - 1 && e.start <= t1 + 1000); return { t0, t1, ms: t1 - t0, tasks: L.map((e) => [+(e.start - t0).toFixed(1), +e.ms.toFixed(1)]), max: L.length ? Math.max(...L.map((e) => e.ms)) : 0, ret: window.__tw.ret, err: window.__tw.err, prof: (globalThis.__compileProf || []).slice(0, 20) } })
  o.errs = errs; await ctx.close(); return o
}
JOBS.TIMING = async (b) => {
  const only = (process.env.TONLY || 'T1,T2,T3,T4,T5').split(','), n = +(process.env.TN || 3)
  R.TIMING = R.TIMING || {}; R.TIMING_raw = R.TIMING_raw || {}
  for (const k of only) {
    const vals = [], raw = []
    for (let i = 0; i < n; i++) { const o = await timeOnce(b, k); vals.push(+o.max.toFixed(1)); raw.push(o); log(k, i, o.max.toFixed(1), 'ms max of', o.tasks.length, 'long tasks; work', o.ms.toFixed(0), 'ms', o.err || '') }
    if (process.env.TEXTRA) { R.TIMING_extra = R.TIMING_extra || {}; R.TIMING_extra[k] = vals; R.TIMING_extra_raw = R.TIMING_extra_raw || {}; R.TIMING_extra_raw[k] = raw }
    else { R.TIMING[k] = vals; R.TIMING_raw[k] = raw }
    save()
  }
}

;(async () => {
  fs.mkdirSync(SHOTS, { recursive: true })
  const want = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(JOBS)
  const browser = await launch()
  for (const j of want) {
    const t0 = Date.now(); log('job', j)
    try { await JOBS[j](browser) } catch (e) { R[j + '_harnessError'] = String(e.stack || e).slice(0, 800); log('job', j, 'harness error', String(e).slice(0, 300)) }
    log('job', j, 'done', ((Date.now() - t0) / 1000).toFixed(1), 's'); save()
  }
  await browser.close()
  process.exit(0)
})()
