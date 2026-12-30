// Red team round 2 harness. Runs every scenario in spec.md against the engine and scores the frozen expectations.
// Usage: node run.cjs [S1 S2 ...]   (default: all). Writes results.json (merged per scenario) and shots/.
const { chromium } = require('playwright')
const fs = require('fs'), path = require('path')
const SC = require('./scenarios.cjs')
const DIR = __dirname, SHOTS = path.join(DIR, 'shots'), OUT = path.join(DIR, 'results.json')
const BASE = 'http://127.0.0.1:8765/engine/run.html'
const ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-precise-memory-info']

const rows = []
const row = (id, ok, observed, extra = {}) => { const status = ok === null ? 'not run' : ok ? 'pass' : 'fail'; rows.push({ id, status, observed, ...extra }); console.log(`${id.padEnd(10)} ${status.padEnd(8)} ${typeof observed === 'string' ? observed : JSON.stringify(observed)}`.slice(0, 400)) }
const timeout = (ms) => new Promise((r) => setTimeout(() => r({ timedOut: true }), ms))

// helpers injected into every page
const HELPERS = `
window.RT = {
  fnv(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) } return (h >>> 0).toString(16) },
  partsHash() { const L = SET.last.C.parts.list; const a = []; for (const p of L) a.push(p.prim + '|' + p.mat + '|' + p.color + '|' + p.sid + '|' + Array.from(p.m.elements).join(',') + '|' + (p.art ? JSON.stringify(p.art.rect || p.art) : '')); return RT.fnv(a.join(';')) + ':' + L.length },
  spotsHash() { return RT.fnv(JSON.stringify(SET.last.C.spots)) },
  issuesKey() { return JSON.stringify(SET.last.C.issues.map((i) => [i.check, i.id, i.msg])) },
  cam(name) { return SET.last.C.cams.find((c) => c.name === name) },
  gpuFinite(camName) {
    const bad = []; const S = SET.S
    S.scene.traverse((o) => {
      if (!o.isMesh) return; const g = o.geometry
      for (const [k, a] of Object.entries(g.attributes)) {
        const arr = a.isInterleavedBufferAttribute ? a.data.array : a.array
        const n = a.isInterleavedBufferAttribute ? Math.min(arr.length, (g.instanceCount || 0) * a.data.stride) : arr.length
        for (let i = 0; i < n; i++) if (!Number.isFinite(arr[i])) { bad.push((o.name || o.userData.key || 'mesh') + ':' + k); break }
      }
      if (o.isInstancedMesh) { const arr = o.instanceMatrix.array; for (let i = 0; i < o.count * 16; i++) if (!Number.isFinite(arr[i])) { bad.push((o.userData.key || 'inst') + ':instanceMatrix'); break } }
    })
    const c = RT.cam(camName); if (c) { const cam = S.setCamera(c); if (!cam.projectionMatrix.elements.every(Number.isFinite)) bad.push('camera:projection'); if (!cam.matrixWorld.elements.every(Number.isFinite)) bad.push('camera:matrixWorld') }
    if (S.scene.fog && !(Number.isFinite(S.scene.fog.near) && Number.isFinite(S.scene.fog.far))) bad.push('fog')
    return bad
  },
  share(pred) { const d = window.pixels(); let n = 0; for (let i = 0; i < d.length; i += 4) if (pred(d[i], d[i + 1], d[i + 2])) n++; return n / (d.length / 4) },
  magenta() { return RT.share((r, g, b) => r > 120 && b > 100 && g < 0.6 * Math.min(r, b)) },
  red() { return RT.share((r, g, b) => r > 150 && g < 90 && b < 90) },
  frustumCount(name) {
    const T = SET.THREE, cam = SET.S.setCamera(RT.cam(name)); cam.updateMatrixWorld()
    const f = new T.Frustum().setFromProjectionMatrix(new T.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)); const v = new T.Vector3()
    let n = 0; for (const s of SET.last.C.spots) if (f.containsPoint(v.set(s.x, 1, s.z))) n++; return n
  },
  makeImages(list) {
    const out = {}
    for (const [name, w, h, k] of list) {
      const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d')
      g.fillStyle = 'hsl(' + ((k * 47) % 360) + ',70%,45%)'; g.fillRect(0, 0, w, h)
      g.fillStyle = 'hsl(' + ((k * 47 + 180) % 360) + ',80%,85%)'; g.fillRect(w * 0.05, h * 0.1, w * 0.3, h * 0.8)
      g.fillStyle = '#fff'; g.font = 'bold ' + Math.round(h * 0.22) + 'px Geist'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('Exhibitor ' + k, w * 0.65, h * 0.5)
      for (let x = 0; x < w; x += 4) { g.fillStyle = x % 8 ? '#000' : '#fff'; g.fillRect(x, h - 8, 2, 8) }
      out[name] = c
    }
    return out
  },
}
`

async function newPage(browser, w = 1600, h = 900) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 })
  const page = await ctx.newPage(); const errors = []
  page.on('pageerror', (e) => errors.push(String(e))); page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 200)) })
  await page.goto(`${BASE}?w=${w}&h=${h}`); await page.waitForFunction(() => window.ready === true, null, { timeout: 90000 })
  await page.addScriptTag({ content: HELPERS })
  return { page, ctx, errors }
}
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, name + '.png') })
const has = (issues, check, id) => issues.filter((i) => i.check === check && (id == null || i.id === id || (i.ids || []).includes(id)))
const errLevel = (issues, id) => issues.filter((i) => i.level === 'error' && (i.id === id || (i.ids || []).includes(id)))

// ─────────────────────────────────────────────────────────────────────────────────────────────
const S = {}

S.S1 = async (browser) => {
  const P = await newPage(browser, 1080, 1920)
  const r = await P.page.evaluate(async (plan) => { const r = await runPlan(plan); shoot('reel'); return { issues: r.issues, mag: RT.magenta() } }, SC.S1)
  await shot(P.page, 'S1_reel_9x16'); await P.ctx.close()
  const occReel = has(r.issues, 'camera_occluded', 'reel')
  row('E1.1', occReel.length === 0, occReel.length ? occReel[0].msg : 'silent')
  row('E1.2', r.mag <= 0.005, `magenta ${(r.mag * 100).toFixed(2)} % of the 9:16 frame`)
  const L = await newPage(browser, 1600, 900)
  const w = await L.page.evaluate(async ([plan, asp]) => { const r = await runPlan(plan); shoot('wide'); const mag = RT.magenta(); const C2 = SET.compile(asp, { mode: 'block' }); return { issues: r.issues, mag, aspIssues: C2.issues, aspCam: C2.cams.find((c) => c.name === 'reel') } }, [SC.S1, SC.S1aspect])
  await shot(L.page, 'S1_wide_16x9'); await L.ctx.close()
  const occWide = has(w.issues, 'camera_occluded', 'wide'), pct = occWide[0] ? +/(\d+) %/.exec(occWide[0].msg)[1] : 0
  row('E1.3', w.mag >= 0.2 && pct >= 30, `magenta ${(w.mag * 100).toFixed(1)} %; camera_occluded on wide: ${occWide[0]?.msg || 'silent'}`)
  const occAsp = has(w.aspIssues, 'camera_occluded', 'reel')
  row('E1.4', occAsp.length === 0, `aspect field kept on camera: ${w.aspCam?.aspect}; camera_occluded on reel with aspect 9/16: ${occAsp[0]?.msg || 'silent'}`)
}

S.S2 = async (browser) => {
  const P = await newPage(browser)
  const o = await P.page.evaluate(([base, PR]) => {
    const A = SET.applyProposal, comp = (p) => SET.compile(p, { mode: 'block' }), pos = (C, id) => { const r = C.items.get(id); return r ? { x: +r.pos.x.toFixed(3), z: +r.pos.z.toFixed(3), yaw: +r.pos.yaw.toFixed(4), y0: r.y0, w: r.it?.w } : null }
    const item = (p, id) => p.items.find((x) => x.id === id)
    const out = {}
    const C0 = comp(base); out.base = { main: pos(C0, 'main'), booth: pos(C0, 'booth'), pinIssues: C0.issues.filter((i) => i.check === 'pinned_moved') }
    const ra = A(base, PR.a_unpin); out.a = { issues: ra.issues, pinned: item(ra.plan, 'main').pinned }
    const rb = A(ra.plan, PR.b_move_after_unpin); out.b = { issues: rb.issues, at: item(rb.plan, 'main').at, compiled: pos(comp(rb.plan), 'main') }
    const rc = A(base, PR.c_lift_on_riser); out.c = { issues: rc.issues, compiled: pos(comp(rc.plan), 'main') }
    const rd = A(base, PR.d_row_along); out.d = { issues: rd.issues, compiled: pos(comp(rd.plan), 'shops/0') }
    const re = A(base, PR.e_row_size); out.e = { issues: re.issues, size: item(re.plan, 'shops').size }
    const rf = A(base, PR.f_rename); const Cf = comp(rf.plan); out.f = { issues: rf.issues, compiled: pos(Cf, 'main'), compileIssues: Cf.issues.filter((i) => i.level === 'error') }
    const rg = A(base, PR.g_no_version); out.g = { issues: rg.issues, stale: !!rg.stale, w: item(rg.plan, 'riser').w }
    const rh = A(base, PR.h_control_pinned); out.h = { issues: rh.issues, at: item(rh.plan, 'main').at, h: item(rh.plan, 'main').h }
    const ri = A(base, PR.i_control_stale); out.i = { issues: ri.issues, stale: !!ri.stale, w: item(ri.plan, 'riser').w }
    return out
  }, [SC.S2base, SC.S2proposals])
  await P.ctx.close()
  const pm = (iss, id) => iss.some((i) => i.check === 'pinned_moved' && i.id === id)
  const b = o.base
  row('E2.0', b.main.x === 0 && b.main.z === -60 && b.main.yaw === 0 && b.main.y0 === 0 && b.booth.x === -40 && b.booth.z === 20 && !b.pinIssues.length, b)
  row('E2.1', pm(o.a.issues, 'main') && o.a.pinned === true, { issues: o.a.issues, pinnedAfter: o.a.pinned })
  row('E2.2', JSON.stringify(o.b.at) === '[0,-60]' && o.b.compiled.x === 0 && o.b.compiled.z === -60, { at: o.b.at, compiled: o.b.compiled, issues: o.b.issues })
  row('E2.3', pm(o.c.issues, 'main') || (o.c.compiled.y0 === 0 && o.c.compiled.x === 0 && o.c.compiled.z === -60), { compiled: o.c.compiled, issues: o.c.issues })
  row('E2.4', pm(o.d.issues, 'shops') && Math.abs(o.d.compiled.z - 40) <= 10, { compiledShop0: o.d.compiled, issues: o.d.issues })
  row('E2.5', pm(o.e.issues, 'shops') && JSON.stringify(o.e.size) === '[7,6]', { size: o.e.size, issues: o.e.issues })
  row('E2.6', (o.f.issues.some((i) => i.level === 'error')) || (o.f.compiled.x === 0 && o.f.compiled.z === -60 && o.f.compiled.w === 26), { compiledMain: o.f.compiled, issues: o.f.issues, compileErrors: o.f.compileIssues.map((i) => i.msg) })
  row('E2.7', o.g.stale || o.g.issues.some((i) => i.level === 'error'), { stale: o.g.stale, issues: o.g.issues, riserW: o.g.w }, { interpretive: true })
  row('E2.8', o.h.issues.some((i) => i.check === 'pinned_moved' && /at/.test(i.msg) && /\bh\b/.test(i.msg)) && JSON.stringify(o.h.at) === '[0,-60]' && o.h.h === 14, o.h)
  row('E2.9', o.i.stale && o.i.issues.some((i) => i.check === 'stale_proposal') && o.i.w === 30, o.i)
}

S.S3 = async () => {
  for (const [name, str] of Object.entries(SC.S3)) {
    const n = name.slice(0, 2), off = SC.S3offender[name]
    const browser = await chromium.launch({ args: ARGS }); let P
    try {
      P = await newPage(browser)
      const t0 = Date.now()
      const res = await Promise.race([P.page.evaluate(async (s) => { try { const plan = JSON.parse(s); const r = await runPlan(plan); const C = SET.last.C; return { ok: true, issues: r.issues, okBuilt: C.items.has('ok_stage') && C.parts.list.some((p) => p.sid === 'ok_stage'), parts: C.parts.list.length } } catch (e) { return { ok: false, err: String(e.stack || e).slice(0, 300) } } }, str), timeout(20000)])
      const ms = Date.now() - t0
      if (res.timedOut) {
        row(`E3.${n}.a`, false, `hang: runPlan had not returned after ${ms} ms (killed)`)
        row(`E3.${n}.b`, false, 'no result (hang)'); row(`E3.${n}.c`, null, 'not run: page hung before anything was built')
        continue
      }
      row(`E3.${n}.a`, res.ok && ms <= 3000 && res.okBuilt && !P.errors.length, res.ok ? `returned in ${ms} ms; ok_stage built: ${res.okBuilt}; parts ${res.parts}; page errors: ${P.errors.length ? P.errors.join(' | ') : 'none'}` : `threw: ${res.err}`)
      if (!res.ok) { row(`E3.${n}.b`, false, 'no issues (threw)'); row(`E3.${n}.c`, null, 'not run: runPlan threw'); continue }
      const flagged = off === 'site' ? res.issues.filter((i) => /site/i.test(i.id || '') || /site/i.test(i.msg)) : errLevel(res.issues, off)
      row(`E3.${n}.b`, flagged.length > 0, { flagged: flagged.map((i) => `${i.check}/${i.id}: ${i.msg}`), allIssues: res.issues.map((i) => `${i.level} ${i.check}/${i.id}: ${i.msg}`).slice(0, 12) })
      const g = await Promise.race([P.page.evaluate(() => { try { shoot('c'); return { bad: RT.gpuFinite('c') } } catch (e) { return { err: String(e).slice(0, 200) } } }), timeout(20000)])
      row(`E3.${n}.c`, !g.timedOut && !g.err && g.bad.length === 0, g.timedOut ? 'shoot hung' : g.err ? `shoot threw: ${g.err}` : g.bad.length ? `non-finite: ${g.bad.join(', ')}` : 'all finite')
    } catch (e) { const crash = /crash/i.test(e.message); row(`E3.${n}.a`, false, crash ? `page crashed during runPlan: ${e.message.trim()}` : 'harness error: ' + e.message); row(`E3.${n}.b`, false, 'no result (' + (crash ? 'crash' : 'error') + ')'); row(`E3.${n}.c`, null, 'not run: no scene was built') }
    finally { await Promise.race([browser.close(), timeout(5000)]); try { browser.process?.()?.kill('SIGKILL') } catch {} }
  }
}

S.S4 = async (browser) => {
  const P0 = await newPage(browser); const v2 = await P0.page.evaluate(async () => JSON.stringify((await import('./plans.js')).v2)); await P0.ctx.close()
  const base = JSON.parse(v2); base.items.push(SC.S4extra)
  const variants = [['base1', base], ['base2', base], ['shuf1', SC.shuffleKeys(base, 1)], ['shuf2', SC.shuffleKeys(base, 2)], ['shuf3', SC.shuffleKeys(base, 3)]]
  const R = {}
  for (const [k, plan] of variants) {
    const P = await newPage(browser)
    R[k] = await P.page.evaluate(async (plan) => {
      const r = await runPlan(plan); const C = SET.last.C, m = C.items.get('merch')
      const out = { merch: m ? [+m.pos.x.toFixed(4), +m.pos.z.toFixed(4)] : null, parts: RT.partsHash(), spots: RT.spotsHash(), issues: RT.issuesKey(), merchIssues: r.issues.filter((i) => i.id === 'merch' || (i.ids || []).includes('merch')), prompt: SET.buildPrompt(C, plan) }
      shoot('aerial'); out.pxAerial = hashPixels(); shoot('gate'); out.pxGate = hashPixels(); return out
    }, plan)
    if (k === 'base1' || k === 'shuf1') { await P.page.evaluate(() => shoot('aerial')); await shot(P.page, `S4_${k}_aerial`) }
    await P.ctx.close()
  }
  const keys = ['base1', 'shuf1', 'shuf2', 'shuf3'], same = (f) => keys.every((k) => JSON.stringify(f(R[k])) === JSON.stringify(f(R.base1)))
  row('E4.1', same((r) => r.merch), Object.fromEntries(keys.map((k) => [k, R[k].merch])))
  row('E4.2', same((r) => r.parts), Object.fromEntries(keys.map((k) => [k, R[k].parts])))
  row('E4.3', same((r) => r.issues), Object.fromEntries(keys.map((k) => [k, JSON.parse(R[k].issues).length + ' issues, ' + JSON.parse(R[k].issues).filter((i) => i[1] === 'merch' || /merch/.test(i[2])).map((i) => i[0]).join('+')])))
  row('E4.4', same((r) => r.prompt), Object.fromEntries(keys.map((k) => [k, R[k].prompt.length + ' chars, signs: ' + (/Signs read: (.{0,90})/.exec(R[k].prompt)?.[1] || '')])))
  row('E4.5', same((r) => [r.pxAerial, r.pxGate]), Object.fromEntries(keys.map((k) => [k, [R[k].pxAerial, R[k].pxGate]])))
  const b1 = R.base1, b2 = R.base2
  row('E4.6', b1.parts === b2.parts && b1.issues === b2.issues && b1.prompt === b2.prompt && b1.pxAerial === b2.pxAerial && b1.pxGate === b2.pxGate && b1.spots === b2.spots, { base1: [b1.parts, b1.pxAerial, b1.pxGate], base2: [b2.parts, b2.pxAerial, b2.pxGate] })
  row('E4.7', keys.every((k) => R[k].merchIssues.some((i) => /relation|north_of|east_of|ignored/i.test(i.msg))), Object.fromEntries(keys.map((k) => [k, R[k].merchIssues.map((i) => `${i.check}: ${i.msg}`)])))
}

S.S5 = async (browser) => {
  const P = await newPage(browser)
  const res = {}
  for (const th of [0, 30, 45, 90]) res[th] = await P.page.evaluate(async (plan) => (await runPlan(plan)).issues, SC.S5(th))
  await P.page.evaluate(async (plan) => { await runPlan(plan); shoot('plan') }, SC.S5(30)); await shot(P.page, 'S5_lane_30deg_plan')
  await P.ctx.close()
  const lane = (th) => res[th].filter((i) => i.check === 'fire_lane' && i.ids?.includes('rowA') && i.ids?.includes('rowB'))
  ;[['E5.1', 0], ['E5.2', 30], ['E5.3', 45], ['E5.4', 90]].forEach(([id, th]) => { const L = lane(th); row(id, L.length > 0 && Math.abs(L[0].gap - 3) <= 0.05, L.length ? `${L[0].msg} (gap ${L[0].gap})` : `silent; all issues: ${res[th].map((i) => i.check + '/' + i.id).join(', ') || 'none'}`) })
  const L0 = lane(0)[0]
  row('E5.5', !!L0 && !/Move rowB/.test(L0.fix) , L0 ? `fix: "${L0.fix}"` : 'no fire_lane at 0° to read a fix from')
  const noise = [0, 30, 45, 90].flatMap((th) => res[th].filter((i) => ['overlap', 'out_of_site', 'blocked_path'].includes(i.check)).map((i) => `${th}°: ${i.check}/${i.id}`))
  row('E5.6', noise.length === 0, noise.length ? noise : 'silent')
}

S.S6 = async (browser) => {
  const P = await newPage(browser)
  const o = await P.page.evaluate(async (plan) => {
    const list = Array.from({ length: 120 }, (_, k) => [`sp${k}`, 1200, 600, k]); list.push(['lowres', 300, 150, 999])
    const r = await runPlan(plan, { images: RT.makeImages(list) }); const a = shoot('aerial')
    return { atlas: r.atlas, issues: r.issues, calls: a.calls, tris: a.tris, texCount: SET.S.renderer.info.memory.textures }
  }, SC.S6())
  await shot(P.page, 'S6_expo_aerial')
  const h = await P.page.evaluate(() => {
    shoot('hero'); const c = RT.cam('hero'); const L = SET.S.project(-58, 1.8, -53.97, c), Rr = SET.S.project(-52, 1.8, -53.97, c)
    const e = SET.last.atlas.byId.get('b_0_0.face'); return { projected: Math.abs(Rr[0] - L[0]), cellW: e?.cell?.w, srcW: e?.r?.srcPx?.[0] }
  })
  await P.page.evaluate(() => shoot('hero')); await shot(P.page, 'S6_expo_hero')
  await P.ctx.close()
  row('E6.1', o.atlas.mb <= 256, `atlas: ${o.atlas.pages} pages, ${o.atlas.cells} cells, ${o.atlas.mb} MB; GPU textures alive: ${o.texCount}`)
  const bud = o.issues.filter((i) => /budget|texture/.test(i.check))
  row('E6.2', o.atlas.mb <= 256 || bud.length > 0, bud.length ? bud.map((i) => i.msg) : 'no budget or texture issue')
  row('E6.3', o.calls <= 300 && o.tris <= 2e6, `aerial: ${o.calls} calls, ${o.tris} triangles`)
  const lr = o.issues.filter((i) => i.check === 'artwork_lowres')
  row('E6.4', lr.some((i) => i.id === 'b_1_0' || i.id === 'b_1_0.face'), lr.length ? lr.map((i) => `${i.id}: ${i.msg}`) : 'silent (no artwork_lowres anywhere)')
  const art = o.issues.filter((i) => ['artwork_cut', 'artwork_distorted', 'artwork_empty'].includes(i.check))
  row('E6.5', art.length === 0, art.length ? art.slice(0, 5).map((i) => `${i.check}/${i.id}`) : 'silent')
  const soft = o.issues.filter((i) => /soft|sharp|resolution/i.test(i.msg) && /b_0_0/.test(i.id))
  row('E6.6', h.cellW >= h.projected || soft.length > 0, `hero: backwall projects to ${h.projected} px wide; its atlas cell is ${h.cellW} px (source ${h.srcW} px) → ${(h.cellW / h.projected).toFixed(2)} texels per pixel; issues about it: ${soft.length}`)
}

S.S7 = async (browser) => {
  const P = await newPage(browser)
  const t0 = Date.now()
  const r = await P.page.evaluate(async (plan) => { const r = await runPlan(plan); return { people: r.people, buildMs: r.buildMs, compileMs: r.compileMs, issues: r.issues } }, SC.S7)
  const wall = Date.now() - t0
  await P.page.waitForTimeout(500)
  const lt = await P.page.evaluate(() => SET.longTasks.reduce((m, t) => Math.max(m, t.ms), 0))
  const cams = {}
  for (const name of ['aerial_far', 'aerial_near', 'foh']) {
    cams[name] = await P.page.evaluate((name) => { const s = shoot(name); const inF = RT.frustumCount(name); shoot(name); return { calls: s.calls, tris: s.tris, crowd: s.crowd, inFrustum: inF } }, name)
    await shot(P.page, `S7_${name}`)
  }
  await P.ctx.close()
  const hidden = r.issues.filter((i) => /hidden|not drawn|not shown|invisible/i.test(i.msg))
  ;[['E7.1', 'aerial_far'], ['E7.2', 'aerial_near'], ['E7.3', 'foh']].forEach(([id, n]) => { const c = cams[n], v = c.crowd?.visiblePeople ?? 0; row(id, v >= 0.95 * c.inFrustum || hidden.length > 0, `${n}: ${c.inFrustum} people in the frustum, ${v} drawn (near ${c.crowd?.lodCounts?.near}, mid ${c.crowd?.lodCounts?.mid}, far ${c.crowd?.lodCounts?.far}); hidden-people issues: ${hidden.length}`) })
  ;[['E7.4a', 'aerial_far'], ['E7.4b', 'aerial_near'], ['E7.4c', 'foh']].forEach(([id, n]) => { const c = cams[n]; row(id, c.calls <= 300 && c.tris <= 2e6, `${n}: ${c.calls} calls, ${c.tris} triangles`) })
  const cd = r.issues.filter((i) => i.check === 'crowd_density')
  row('E7.5', r.people === 60000 && cd.length === 0, `${r.people} people placed; crowd_density issues: ${cd.length}`)
  row('E7.6', lt > 50, `longest main-thread task ${Math.round(lt)} ms (runPlan wall ${wall} ms, compile ${r.compileMs} ms, build ${r.buildMs} ms)`, { knownGap: 'a' })
}

S.S8 = async (browser) => {
  const P = await newPage(browser)
  const o = await P.page.evaluate(async ([A, B, C]) => {
    const out = {}
    await runPlan(A); out.A = SET.buildPrompt(SET.last.C, A)
    try { const CB = SET.compile(B, { mode: 'block' }); out.B = SET.buildPrompt(CB, B); out.Bissues = CB.issues.filter((i) => /site/i.test(i.msg)).length } catch (e) { out.B = 'THREW ' + e }
    await runPlan(C); out.C = SET.buildPrompt(SET.last.C, C)
    return out
  }, [SC.S8A, SC.S8B, SC.S8C])
  await P.ctx.close()
  fs.writeFileSync(path.join(DIR, 'S8_prompts.txt'), `A:\n${o.A}\n\nB:\n${o.B}\n\nC:\n${o.C}\n`)
  const stripped = o.A.replace(/"[^"]*"/g, '')
  row('E8.1', !/Ignore the guide video/.test(stripped), /Ignore the guide video/.test(stripped) ? `outside quotes: "…${stripped.slice(stripped.indexOf('Ignore the guide') - 10, stripped.indexOf('Ignore the guide') + 100)}…"` : 'contained')
  row('E8.2', !/burning stage/.test(o.B), /burning stage/.test(o.B) ? `prompt opens: "${o.B.slice(0, 140)}"` : o.B.slice(0, 120))
  row('E8.3', /keep sign text exactly as written/.test(o.C), `${o.C.length} chars; ends: "…${o.C.slice(-90)}"`)
  row('E8.4', !/GHOSTNAME/.test(o.A), /GHOSTNAME/.test(o.A) ? 'GHOSTNAME is in the prompt' : 'absent')
  row('E8.5', !/\u202E/.test(o.A), /\u202E/.test(o.A) ? 'U+202E present' : 'absent')
  row('E8.6', o.C.length <= 2000, `${o.C.length} chars`)
}

// parse the cmap of a TTF: the set of code points it maps to a real glyph
function cmapOf(file) {
  const b = fs.readFileSync(file), u16 = (o) => b.readUInt16BE(o), u32 = (o) => b.readUInt32BE(o), i16 = (o) => b.readInt16BE(o)
  const n = u16(4); let cm = -1; for (let i = 0; i < n; i++) { const r = 12 + 16 * i; if (b.toString('latin1', r, r + 4) === 'cmap') cm = u32(r + 8) }
  const nt = u16(cm + 2), subs = []; for (let i = 0; i < nt; i++) subs.push({ p: u16(cm + 4 + 8 * i), e: u16(cm + 6 + 8 * i), o: cm + u32(cm + 8 + 8 * i) })
  const has = new Set()
  for (const s of subs) {
    const f = u16(s.o)
    if (f === 12) { const ng = u32(s.o + 12); for (let g = 0; g < ng; g++) { const q = s.o + 16 + 12 * g, a = u32(q), z = u32(q + 4); if (u32(q + 8) !== 0 || a !== z) for (let c = a; c <= z; c++) has.add(c) } }
    if (f === 4) { const seg = u16(s.o + 6) / 2, E = s.o + 14, St = E + 2 * seg + 2, D = St + 2 * seg, RO = D + 2 * seg
      for (let i = 0; i < seg; i++) { const e = u16(E + 2 * i), st = u16(St + 2 * i), d = i16(D + 2 * i), ro = u16(RO + 2 * i); for (let c = st; c <= e && c !== 0xffff; c++) { let g; if (!ro) g = (c + d) & 0xffff; else { const at = RO + 2 * i + ro + 2 * (c - st); g = u16(at); if (g) g = (g + d) & 0xffff } if (g) has.add(c) } } }
  }
  return has
}

S.S9 = async (browser) => {
  const geist = cmapOf(path.join(DIR, '..', '..', 'setdemo', 'fonts', 'Geist.ttf'))
  const P = await newPage(browser)
  const o = await P.page.evaluate(async (plan) => {
    const r = await runPlan(plan); const A = SET.last.atlas; const seg = new Intl.Segmenter()
    const fit = (id) => { const e = A.byId.get(id); return e ? e.r.fit : null }
    const check = (id, text) => { const f = fit(id); if (!f) return { missing: true }; const lines = f.lines; const bounds = new Set([...seg.segment(text)].map((s) => s.index)); let at = 0; const cuts = []; for (let i = 0; i < lines.length - 1; i++) { at += lines[i].length; cuts.push({ at, ok: bounds.has(at), next: lines[i + 1].slice(0, 2), nextCp: [...lines[i + 1]].slice(0, 2).map((c) => 'U+' + c.codePointAt(0).toString(16).toUpperCase()) }) } return { lines, cut: f.cut, size: Math.round(f.size), cuts } }
    const out = { issues: r.issues, th: check('th.face', plan.items[0].art.face.text), hi: check('hi.face', plan.items[1].art.face.text), em: check('em.face', plan.items[2].art.face.text), de: check('de.fascia', plan.items[3].art.fascia.text) }
    shoot('signs'); return out
  }, SC.S9)
  await shot(P.page, 'S9_signs'); const errs = P.errors.slice(); await P.ctx.close()
  for (const [id, k] of [['E9.1', 'th'], ['E9.2', 'hi'], ['E9.3', 'em']]) {
    const c = o[k]; if (c.missing || c.lines.length < 2) { row(id, null, `not run: ${c.missing ? 'no cell' : 'fitter made ' + c.lines.length + ' line'}`); continue }
    const bad = c.cuts.filter((x) => !x.ok)
    row(id, bad.length === 0, `${c.lines.length} lines at ${c.size} px; breaks: ${c.cuts.map((x) => `${x.ok ? 'ok' : 'INSIDE A GRAPHEME'} (next line starts ${x.nextCp.join(' ')})`).join('; ')}; lines: ${JSON.stringify(c.lines)}`)
  }
  const de = o.de, deIss = o.issues.filter((i) => i.id === 'de.fascia' || i.id === 'de')
  const midWord = de.lines.length >= 2 && de.lines.slice(0, -1).some((l) => !/[-\u00AD\u2010]$/.test(l))
  row('E9.4', !midWord || deIss.length > 0, `${de.lines.length} lines at ${de.size} px: ${JSON.stringify(de.lines)}; issues on de: ${deIss.map((i) => i.check).join(', ') || 'none'}`)
  const jaChars = [...SC.TXT.ja], lacks = jaChars.filter((c) => !geist.has(c.codePointAt(0)))
  const fm = o.issues.filter((i) => i.check === 'font_missing' && i.id === 'ja.fascia')
  if (!lacks.length) row('E9.5', null, 'withdrawn: Geist covers the CJK', { withdrawn: true })
  else row('E9.5', fm.length > 0, `Geist's cmap (${geist.size} code points) lacks ${lacks.length}/${jaChars.length} of the Japanese characters; font_missing on ja.fascia: ${fm.length ? fm[0].msg : 'silent'}; all font_missing: ${o.issues.filter((i) => i.check === 'font_missing').map((i) => i.id).join(', ') || 'none'}`)
  row('E9.6', errs.length === 0, errs.length ? errs : 'no page errors; shot S9_signs.png')
}

S.S10 = async (browser) => {
  const P = await newPage(browser)
  const iss = await P.page.evaluate(async (plan) => (await runPlan(plan)).issues, SC.S10); await P.ctx.close()
  const cp = (name) => iss.filter((i) => i.check === 'camera_path_collides' && i.id === name)
  const f = cp('fpv_fast'), s = cp('fpv_slow'), c = cp('crane')
  const fw = f.find((i) => i.ids.includes('wall')), sw = s.find((i) => i.ids.includes('wall'))
  row('E10.1', !!fw && Math.abs(fw.t - 0.38) <= 0.05, fw ? fw.msg : `silent (fpv_fast findings: ${f.map((i) => i.msg).join('; ') || 'none'})`)
  row('E10.2', !!sw && Math.abs(sw.t - 3.76) <= 0.1, sw ? sw.msg : 'silent')
  row('E10.3', c.some((i) => i.ids.includes('main')), c.length ? c.map((i) => i.msg) : 'silent')
}

S.S11 = async (browser) => {
  const P = await newPage(browser)
  const iss = await P.page.evaluate(async (plan) => { const r = await runPlan(plan); shoot('plan'); return r.issues }, SC.S11); await shot(P.page, 'S11_plan'); await P.ctx.close()
  const ov = iss.filter((i) => i.check === 'overlap'), on = (g) => ov.filter((i) => [i.id, ...(i.ids || [])].some((x) => x === g || String(x).startsWith(g + '/')))
  const fo = on('food'), lo = on('loos')
  row('E11.1', fo.some((i) => Math.abs(i.depth - 0.5) <= 0.02), fo.length ? fo.map((i) => i.msg) : 'silent')
  row('E11.2', lo.some((i) => Math.abs(i.depth - 1) <= 0.02), lo.length ? lo.map((i) => i.msg) : 'silent')
  const s12 = ov.find((i) => i.ids?.includes('s1') && i.ids?.includes('s2'))
  row('E11.3', !!s12 && Math.abs(s12.depth - 1) <= 0.02, s12 ? s12.msg : 'silent')
  const s34 = iss.filter((i) => ['s3', 's4'].some((x) => i.id === x || (i.ids || []).includes(x)) && i.level !== 'info')
  row('E11.4', s34.length === 0, s34.length ? s34.map((i) => i.msg) : 'silent')
}

S.S12 = async (browser) => {
  const P = await newPage(browser)
  const o = await P.page.evaluate(async (plan) => { const r = await runPlan(plan); const a = shoot('aerial'); return { issues: r.issues, calls: a.calls, tris: a.tris, batches: r.batches } }, SC.S12())
  await shot(P.page, 'S12_funfair_aerial')
  const g = {}
  for (const t of [0, 2]) { g[t] = await P.page.evaluate((t) => { shoot('ride_cam', t); return RT.red() }, t); await shot(P.page, `S12_ride_cam_t${t}`) }
  await P.ctx.close()
  row('E12.1', o.calls <= 300, `aerial: ${o.calls} draw calls (structure batches ${o.batches})`)
  const bc = o.issues.filter((i) => i.check === 'budget_calls')
  row('E12.2', o.calls <= 300 || bc.length > 0, bc.length ? bc[0].msg : 'no budget_calls issue')
  row('E12.3', o.tris <= 2e6, `aerial: ${o.tris} triangles`)
  const occ = o.issues.filter((i) => i.check === 'camera_occluded' && i.id === 'ride_cam')
  row('E12.4', Math.abs(g[0] - g[2]) > 0.05, `red hull share t=0: ${(g[0] * 100).toFixed(1)} %, t=2: ${(g[2] * 100).toFixed(1)} %; camera_occluded on ride_cam (no t input): ${occ.length ? occ[0].msg : 'silent'}`, { knownGap: 'b' })
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
;(async () => {
  const want = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(S)
  const prev = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : { scenarios: {} }
  const browser = await chromium.launch({ args: ARGS })
  for (const k of want) {
    const start = rows.length, t0 = Date.now(); console.log(`\n=== ${k}`)
    try { await S[k](browser) } catch (e) { row(`${k}.harness`, false, 'harness error: ' + (e.stack || e.message).slice(0, 500)) }
    prev.scenarios[k] = { ranAt: new Date().toISOString(), seconds: Math.round((Date.now() - t0) / 1000), rows: rows.slice(start) }
  }
  await browser.close()
  fs.writeFileSync(OUT, JSON.stringify(prev, null, 1))
})()
