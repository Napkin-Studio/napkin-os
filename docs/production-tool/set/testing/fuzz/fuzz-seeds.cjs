// Invariant fuzzer for the Set engine. Every generated plan is built and held to the bars:
//   settle   every runPlan settles (no hang, no throw, no build_failed, no page error)
//   nan      no non-finite number in any instance matrix or vertex
//   quote    every piece of plan text (marker ZQX) in an issue's msg/fix sits inside “ ”
//   prompt   plan text in the video prompt only inside the JSON sign list, which parses
//   long     no main-thread task over 50 ms during a build started from a page task
//   budget   every camera within 300 calls / 2 M triangles, or a budget issue names it; atlas ≤ 256 MB or an error says so
//   determ   the same plan with its keys shuffled: same issues, parts and prompt
//   local    one broken item: only it (and what is placed from it) is left out; the rest still builds
//   pins     a random proposal never changes a pinned item's built parts (independent check), and look changes apply
//   newest   overlapping builds all settle, the newest is what's on screen, alone
//   probes   known answers: fence across a path (and its fix), fence along a path, lanes, camera moves, gondola cameras
// Usage: node fuzz.cjs <from> <to> [--big]   Writes fuzz/out/<from>-<to>.json and fuzz/fail/*.json.
'use strict'
const fs = require('fs'), path = require('path')
const { chromium } = require('playwright')
const G = require('./gen.cjs')
const URL = process.env.RT_URL || 'http://127.0.0.1:8765/engine/run.html?w=800&h=450'
const ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-precise-memory-info', ...(process.env.FORCE_GC ? ['--js-flags=--expose-gc'] : [])]
const [from, to] = [+process.argv[2] || 1, +process.argv[3] || 50], BIG = process.argv.includes('--big')
const OUT = path.join(__dirname, 'out'), FAIL = path.join(__dirname, process.env.FAILDIR || 'fail'); fs.mkdirSync(OUT, { recursive: true }); fs.mkdirSync(FAIL, { recursive: true })

const HELPERS = () => {
  window.__build = (plan, opts = {}) => new Promise((res) => {
    if (typeof plan === 'string') plan = JSON.parse(plan)
    setTimeout(async () => {
      if (typeof gc === 'function') { gc(); await new Promise((q) => setTimeout(q, 30)) }   // (diagnostic: FORCE_GC)
      globalThis.__compileProf = []; globalThis.__loadProf = []; globalThis.__phases = []; const t0 = performance.now(); let r = null, err = null
      try { r = await window.runPlan(plan, opts) } catch (e) { err = String(e && e.stack || e).slice(0, 800) }
      const t1 = performance.now(); await new Promise((q) => setTimeout(q, 150))
      const lt = SET.longTasks.filter((x) => x.start >= t0 - 1 && x.start <= t1)
      res({ r, err, ms: Math.round(t1 - t0), maxTask: Math.round(Math.max(0, ...lt.map((x) => x.ms))), why: { lt: lt.map((x) => [Math.round(x.start - t0), Math.round(x.ms)]), ph: (globalThis.__phases || []).map(([k, t]) => [k, Math.round(t - t0)]), c: (globalThis.__compileProf || []).filter((x) => x[0] > 15), l: (globalThis.__loadProf || []).filter((x) => x[1] > 15) } })
    }, 0)
  })
  // plan text must sit inside "…": an odd number of " before every occurrence of the marker
  const inQuotes = (s, mark) => { let q = 0; for (let i = 0; i < s.length; i++) { if (s[i] === '"') q++; else if (q % 2 === 0 && s.startsWith(mark, i)) return false } return true }
  window.__inQuotes = inQuotes
  window.__check = (plan, b, mark) => {
    const bad = []
    if (b.err) bad.push(['settle', 'threw: ' + b.err])
    const r = b.r; if (!r) { bad.push(['settle', 'no result']); return bad }
    if (r.failed || r.issues?.some((i) => i.check === 'build_failed' && i.id === 'set')) bad.push(['settle', 'build_failed: ' + r.issues.map((i) => i.msg).join(' | ').slice(0, 400)])
    for (const i of r.issues || []) for (const f of ['msg', 'fix']) if (typeof i[f] === 'string' && i[f].includes(mark) && !inQuotes(i[f], mark)) bad.push(['quote', `${i.check} ${f}: ${i[f].slice(0, 300)}`])
    if (b.maxTask > 50) bad.push(['long', `longest task ${b.maxTask} ms (build ${b.ms} ms) ${JSON.stringify(b.why)}`])
    if (r.superseded) return bad
    // NaN / Infinity anywhere on the GPU
    let nan = 0; SET.S.world?.traverse((o) => { const arrs = []; if (o.isInstancedMesh) arrs.push(o.instanceMatrix.array); if (o.geometry?.attributes?.position) arrs.push(o.geometry.attributes.position.array); for (const a of arrs) for (let k = 0; k < a.length; k++) if (!Number.isFinite(a[k])) { nan++; break } })
    if (nan) bad.push(['nan', `${nan} buffers with non-finite numbers`])
    // the prompt
    try {
      const pr = SET.buildPrompt(SET.last.C, plan), m = /Sign texts \(JSON\): (\[.*\])( \+ \d+ more)?\./.exec(pr)
      let rest = pr; if (m) { const L = JSON.parse(m[1]); if (!Array.isArray(L) || L.some((x) => typeof x !== 'string')) bad.push(['prompt', 'sign list is not a list of strings']); rest = pr.replace(m[0], '') }
      if (rest.includes(mark)) bad.push(['prompt', 'plan text outside the sign list: ' + rest.slice(0, 300)])
      { const pr2 = pr.replace(/\u{1F3F4}[\u{E0020}-\u{E007E}]{1,8}\u{E007F}/gu, 'F').replace(/(\p{Extended_Pictographic}[\u{1F3FB}-\u{1F3FF}\uFE0F]?)\u200D(?=\p{Extended_Pictographic})/gu, '$1').replace(/([\p{L}\p{M}])[\u200C\u200D](?=[\p{L}\p{M}])/gu, '$1'); /* kept on purpose (cycle 6): tag flags, emoji ZWJ, joiners between letters */ const inv = pr2.match(/[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFE00-\uFE0E\u{E0000}-\u{E01EF}\u3164\u2800]/u); if (inv) bad.push(['prompt', 'invisible character U+' + inv[0].codePointAt(0).toString(16) + ' in the prompt near: ' + JSON.stringify(pr2.slice(Math.max(0, inv.index - 30), inv.index + 30))]) }
    } catch (e) { bad.push(['prompt', 'prompt failed: ' + e.message]) }
    // budgets: every camera that renders
    for (const c of SET.last.C.cams) {
      const s = window.shoot(c.name, 7); if (!s) continue
      if ((s.calls > 300 || s.tris > 2e6) && !r.issues.some((i) => /^budget_/.test(i.check) && i.id === c.name)) bad.push(['budget', `${c.name}: ${s.calls} calls ${Math.round(s.tris)} tris, no budget issue`])
    }
    if (r.atlas && r.atlas.mb > 256 && !r.issues.some((i) => i.check === 'budget_texture' && i.level === 'error')) bad.push(['budget', `atlas ${r.atlas.mb} MB without an error`])
    return bad
  }
  window.__sig = (r) => JSON.stringify([(r.issues || []).map((i) => `${i.check}|${i.id}|${i.msg}`).sort(), r.parts, r.people])
  // the pin oracle, written apart from the engine's own: each pinned item's built parts (by sid) and its record's place
  window.__pinState = (plan) => {
    const C = SET.compile(plan, { rules: true, checks: false }), out = {}
    let u = 0
    for (const it of plan.items) {
      if (!it || typeof it !== 'object') continue
      const unnamed = !it.id; const key = it.id || `#${u++}`
      if (!it.pinned) continue
      if (unnamed) { out[key] = 'unnamed'; continue }
      const how = Array.isArray(it.pinned) && it.pinned.length ? it.pinned : true
      const parts = C.parts.list.filter((p) => String(p.sid) === it.id || String(p.sid).startsWith(it.id + '/')).map((p) => p.sid + ':' + Array.from(p.m.elements, (v) => v.toFixed(2)).join(',')).sort()
      const rec = C.items.get(it.id), path = C.paths.get(it.id)
      out[key] = how === true ? JSON.stringify([parts, path ? path.S.map((q) => [q.x.toFixed(2), q.z.toFixed(2)]) : null, rec?.it?.zone ? SET.G.zonePoly(rec.it.zone) : null])
        : JSON.stringify([how.includes('pos') || how.includes('at') ? rec?.pos && [rec.pos.x.toFixed(2), rec.pos.z.toFixed(2)] : null, how.includes('rot') ? rec?.pos?.yaw.toFixed(3) : null, how.includes('size') ? rec?.foots?.map((f) => [f.hw.toFixed(2), f.hd.toFixed(2)]) : null])
    }
    return out
  }
}

async function newPage(browser) {
  const p = await browser.newPage({ viewport: { width: 800, height: 450 } })
  p.__errs = []; p.on('pageerror', (e) => p.__errs.push(String(e.message).slice(0, 300)))
  await p.goto(URL); await p.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  await p.evaluate(HELPERS); return p
}
const withTimeout = (pr, ms, what) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error('TIMEOUT ' + what)), ms))])

async function runSeed(page, seed, fails) {
  const plan = G.make(seed, { big: BIG }), mark = G.MARK, log = []
  const fail = (inv, detail, extra = {}) => { fails.push({ seed, inv, detail: String(detail).slice(0, 600) }); fs.writeFileSync(path.join(FAIL, `${seed}-${inv}.json`), JSON.stringify({ seed, inv, detail, plan, ...extra }, null, 1)) }
  const b = await withTimeout(page.evaluate(([p]) => window.__build(p), [JSON.stringify(plan)]), 120000, 'build')
  for (const [inv, d] of await page.evaluate(([p, b, m]) => window.__check(JSON.parse(p), b, m), [JSON.stringify(plan), b, mark])) fail(inv, d)
  if (page.__errs.length) { fail('settle', 'page error: ' + page.__errs.join(' | ')); page.__errs.length = 0 }
  if (!b.r || b.r.superseded) return
  const sig0 = await page.evaluate(([r]) => window.__sig(r), [b.r])
  // determinism
  if (seed % 3 === 0) {
    const sh = G.shuffleKeys(plan, G.rng(seed + 99))
    const b2 = await withTimeout(page.evaluate(([p]) => window.__build(p), [JSON.stringify(sh)]), 120000, 'build2')
    const sig = await page.evaluate(([r]) => window.__sig(r), [b2.r])
    if (sig !== sig0) fail('determ', 'shuffled keys changed the result')
  }
  // locality: one broken item
  if (seed % 3 === 1) {
    const br = G.breakOne(plan, seed)
    if (br) {
      const res = await withTimeout(page.evaluate(([s0, s1, id]) => {
        const p0 = JSON.parse(s0), p1 = JSON.parse(s1, (k, v) => { if (v !== '@@DEEP5000@@') return v; let d = 1; for (let i = 0; i < 5000; i++) d = [d]; return d })
        const A = SET.compile(p0, { checks: false, rules: false }), B = SET.compile(p1, { checks: false, rules: false })
        const refs = (it) => JSON.stringify([it.on, it.attach, it.hang, it.rel, it.along, it.inside, it.from_row, it.for])
        const dependents = new Set([id]); let grew = true
        while (grew) { grew = false; for (const it of p0.items) if (it.id && !dependents.has(it.id) && [...dependents].some((d) => refs(it).includes(`"${d}`))) { dependents.add(it.id); grew = true } }
        const topA = p0.items.filter((x) => x.id && A.items.has(x.id) && !dependents.has(x.id)).map((x) => x.id)
        const lost = topA.filter((x) => !B.items.has(x))
        const named = B.issues.some((i) => (i.id === id || String(i.id).startsWith(id)) && i.level === 'error')
        return { lost, named, stillBuilt: B.items.has(id) }
      }, [JSON.stringify(plan), JSON.stringify(br.plan), br.id]), 60000, 'local')
      if (res.lost.length) fail('local', `breaking ${br.id} (${br.how}) also lost ${res.lost.slice(0, 5).join(', ')}`, { broken: br })
      if (!res.named) fail('local', `breaking ${br.id} (${br.how}) gave no error naming it`, { broken: br })
    }
  }
  // pins
  if (plan.items.some((x) => x.pinned)) {
    const prop = G.proposal(plan, seed)
    const res = await withTimeout(page.evaluate(async ([ps, prs]) => {
      const p = JSON.parse(ps), pr = JSON.parse(prs)
      const before = window.__pinState(p)
      const out = SET.applyProposal(p, pr), out2 = await SET.applyProposalAsync(p, pr)
      // a pinned item's own look (sign, colour, flags) may change by design: put its old look back before comparing,
      // so only placement is judged (a dependency's look is left as proposed, so an invalid look there still shows)
      const LOOK = ['art', 'sign', 'names', 'color', 'colors', 'tint', 'flags', 'awnings', 'label', 'note', 'title', 'mood']
      const cmp = structuredClone(out.plan)
      for (const it of cmp.items || []) { const o = it && it.pinned && p.items.find((x) => x && x.id === it.id); if (!o) continue; for (const k of LOOK) { if (k in o) it[k] = structuredClone(o[k]); else delete it[k] } }
      const after = window.__pinState(cmp)
      const moved = Object.keys(before).filter((k) => before[k] !== after[k])
      const looks = Object.entries(pr.set || {}).filter(([id, ch]) => Object.keys(ch).every((k) => ['tint', 'flags'].includes(k)))
      const gone = new Set([...(pr.remove || []), ...out.issues.map((i) => i.id)]), lookLost = looks.filter(([id, ch]) => !gone.has(id) && p.items.some((x) => x.id === id) && Object.entries(ch).some(([k, v]) => out.plan.items.find((x) => x.id === id)?.[k] !== v)).map(([id]) => id)
      return { moved, same: JSON.stringify(out) === JSON.stringify(out2), applied: out.applied, lookLost, issues: out.issues.map((i) => i.msg).slice(0, 6) }
    }, [JSON.stringify(plan), JSON.stringify(prop)]), 120000, 'pins')
    if (res.moved.length) fail('pins', `proposal moved pinned ${res.moved.join(', ')}`, { proposal: prop })
    if (!res.same) fail('pins', 'applyProposal and applyProposalAsync differ', { proposal: prop })
    if (res.lookLost.length) fail('pins', `look-only change not applied to ${res.lookLost.join(', ')}: ${res.issues.join(' | ')}`, { proposal: prop })
    for (const m of res.issues) if (m.includes(mark) && !(await page.evaluate(([m, k]) => window.__inQuotes(m, k), [m, mark]))) fail('quote', 'proposal issue: ' + m)
  }
  // newest wins
  if (seed % 4 === 2) {
    const other = G.make(seed + 100000, { hostile: false })
    const res = await withTimeout(page.evaluate(async ([A, B, d]) => {
      const st = {}, t0 = performance.now(); const go = (n, p) => window.runPlan(p).then((v) => { st[n] = v?.superseded ? 'superseded' : 'built' }, (e) => { st[n] = 'rejected ' + e })
      const P = [go('a', A)]; await new Promise((r) => setTimeout(r, d[0])); P.push(go('b', B)); await new Promise((r) => setTimeout(r, d[1])); P.push(go('c', A))
      await Promise.race([Promise.all(P), new Promise((r) => setTimeout(r, 90000))])
      let worlds = 0; SET.S.scene.children.forEach((o) => { if (o.isGroup && o.userData?.atlas !== undefined) worlds++ })
      return { st, last: SET.last?.plan === A, worlds }
    }, [plan, other, [seed % 7 * 30, seed % 5 * 40]]), 150000, 'newest')
    if (Object.keys(res.st).length < 3 || Object.values(res.st).some((v) => /rejected/.test(v))) fail('newest', 'not all settled: ' + JSON.stringify(res.st))
    if (res.st.c !== 'built' || !res.last) fail('newest', 'newest call is not what is on screen: ' + JSON.stringify(res))
    if (res.worlds !== 1) fail('newest', `${res.worlds} sets in the scene`)
  }
}

// known answers
const PROBES = {
  fenceAcross: (k) => { const R = G.rng(k), th = 15 + R() * 75, L = 40, c = Math.cos(th * Math.PI / 180), s = Math.sin(th * Math.PI / 180), w = 3 + Math.floor(R() * 8), ox = +(R() * 6 - 3).toFixed(2)
    return { plan: { name: 'fa', site: { w: 200, d: 200 }, items: [{ id: 'p', kind: 'path', points: [[-80, ox], [80, ox]], width: w }, { id: 'f', kind: 'fence', points: [[-L * c, -L * s], [L * c, L * s]], panel: 1 + R() * 3 }] }, expect: 'across' } },
  fenceAlong: (k) => { const R = G.rng(k), w = 6 + Math.floor(R() * 6), off = +(R() * (w / 2 - 0.8)).toFixed(2)
    return { plan: { name: 'fl', site: { w: 200, d: 200 }, items: [{ id: 'p', kind: 'path', points: [[-60, 0], [60, 0]], width: w }, { id: 'f', kind: 'fence', points: [[-40, off], [40, off]] }] }, expect: 'along' } },
  lane: (k) => { const R = G.rng(k), gap = +(0.5 + R() * 6).toFixed(2), skew = +(R() * 20 - 10).toFixed(1)
    return { plan: { name: 'ln', site: { w: 200, d: 200 }, items: [{ id: 'a', kind: 'tent', at: [0, 0], w: 10, d: 10, h: 4, yaw: 0 }, { id: 'b', kind: 'tent', at: [10 + gap, 0], w: 10, d: 10, h: 4, yaw: skew }] }, gap, skew, expect: 'lane' } },
  camMove: (k) => { const R = G.rng(k), what = ['fence', 'tree', 'bunting', 'stall', 'pole'][k % 5]
    const items = what === 'fence' ? [{ id: 'X', kind: 'fence', points: [[0, -20], [0, 20]] }] : what === 'tree' ? [{ id: 'X', kind: 'tree_scatter', points: [[0, 0]], crown_y: 4 }] : what === 'bunting' ? [{ id: 'pp', kind: 'path', points: [[0, -40], [0, 40]], width: 8 }, { id: 'X', kind: 'bunting', along: 'pp', every: 4, h: 5 }] : what === 'stall' ? [{ id: 'X', kind: 'stall', at: [0, 0], w: 4, d: 3 }] : [{ id: 'pp', kind: 'path', points: [[0, -40], [0, 40]], width: 6 }, { id: 'X', kind: 'pole_row', along: 'pp', every: 2, h: 6, side: 'both', offset: 0 }]
    const y = what === 'fence' ? 0.8 : what === 'tree' ? 4 : what === 'bunting' ? 4.25 : what === 'stall' ? 1.5 : 3
    const keys = what === 'bunting' || what === 'pole' ? [{ t: 0, pos: [what === 'pole' ? -3 : 0, y, -30], look: [0, y, 0] }, { t: 6, pos: [what === 'pole' ? -3 : 0, y, 30], look: [0, y, 40] }] : [{ t: 0, pos: [-30, y, 0.2], look: [0, y, 0] }, { t: 4 + R() * 4, pos: [30, y, 0.2], look: [40, y, 0] }]
    return { plan: { name: 'cm', site: { w: 200, d: 200 }, items, camera_paths: [{ name: 'm', keys }, { name: 'high', keys: keys.map((q) => ({ ...q, pos: [q.pos[0], 60, q.pos[2]] })) }] }, what, expect: 'collide' } },
  gondola: (k) => { const R = G.rng(k), dy = k % 2 ? -(25 + R() * 10) : 0.5
    return { plan: { name: 'gc', site: { w: 200, d: 200 }, items: [{ id: 'W', kind: 'wheel', at: [0, 0], r: 12 + Math.floor(R() * 10), gondolas: 12 }], cameras: [{ name: 'g', attach: 'W.gondola[3]', pos: [0, dy, 1], look: [0, dy, 10] }] }, dy, expect: dy < -20 ? 'ground' : 'clear' } },
}
async function runProbe(page, name, k, fails) {
  const pr = PROBES[name](k), fail = (d) => { fails.push({ seed: `${name}#${k}`, inv: 'probe', detail: d }); fs.writeFileSync(path.join(FAIL, `probe-${name}-${k}.json`), JSON.stringify({ ...pr, detail: d }, null, 1)) }
  const res = await withTimeout(page.evaluate(([p]) => { const C = SET.compile(p); return { issues: C.issues.map((i) => ({ check: i.check, id: i.id, ids: i.ids, msg: i.msg, gaps: i.gaps, level: i.level })), fence: C.items.get('f')?.line, S: C.paths.get('p')?.S?.map((q) => [q.x, q.z]) } }, [pr.plan]), 60000, 'probe')
  const has = (f) => res.issues.some(f)
  if (pr.expect === 'across') {
    const iss = res.issues.find((i) => i.check === 'blocked_path' && i.id === 'f')
    if (!iss) return fail('fence across a path: no blocked_path')
    const fixed = JSON.parse(JSON.stringify(pr.plan)); fixed.items[1].gaps = iss.gaps
    const r2 = await page.evaluate(([p]) => { const C = SET.compile(p); const f = C.items.get('f'), S = C.paths.get('p').S, w = C.paths.get('p').width
      const seg = (pf) => { const ux = Math.cos(pf.yaw), uz = -Math.sin(pf.yaw); return [[pf.cx - ux * pf.hw, pf.cz - uz * pf.hw], [pf.cx + ux * pf.hw, pf.cz + uz * pf.hw]] }
      let worst = Infinity; for (const pf of f.line) { const [a, b] = seg(pf); for (let i = 0; i < S.length - 1; i++) worst = Math.min(worst, SET.G.segDist(a, b, [S[i].x, S[i].z], [S[i + 1].x, S[i + 1].z])) }
      return { still: C.issues.filter((i) => i.check === 'blocked_path' && i.id === 'f').map((i) => i.msg), clearance: worst, half: w / 2 } }, [fixed])
    if (r2.still.length) fail('fence across a path: the issue\'s own fix leaves ' + r2.still[0])
    if (r2.clearance < r2.half - 0.3) fail(`fence across a path: after the fix a panel is ${r2.clearance.toFixed(2)} m from the centre line (half width ${r2.half})`)
  }
  if (pr.expect === 'along' && has((i) => i.check === 'blocked_path' && i.id === 'f')) fail('fence along a path reported as running across')
  if (pr.expect === 'along' && !has((i) => i.check === 'path_narrowed' && i.id === 'f')) fail('fence along inside a path: not said')
  if (pr.expect === 'lane') {
    // independent: the narrowest distance between the two tents' footprints, and how much of a's east side faces b within 4 m
    const near = pr.gap - 5 * Math.abs(Math.sin(pr.skew * Math.PI / 180)) * 1.0, far = pr.gap + 5 * Math.abs(Math.sin(pr.skew * Math.PI / 180))
    const lane = has((i) => i.check === 'fire_lane')
    if (far < 3.6 && near > 0.4 && !lane) fail(`tents ${pr.gap} m apart, skew ${pr.skew}°: no fire_lane`)
    if (near > 4.4 && lane) fail(`tents ${pr.gap} m apart, skew ${pr.skew}°: fire_lane said`)
  }
  if (pr.expect === 'collide') {
    if (!has((i) => i.check === 'camera_path_collides' && i.id === 'm' && (i.ids || []).includes('X'))) fail(`camera move through a ${pr.what}: no collision naming X (${res.issues.filter((i) => i.id === 'm').map((i) => i.msg).join(' | ')})`)
    if (has((i) => i.check === 'camera_path_collides' && i.id === 'high')) fail(`camera move at 60 m: collision said`)
  }
  if (pr.expect === 'ground' && !has((i) => i.check === 'camera_inside' && i.id === 'g')) fail(`gondola camera ${pr.dy.toFixed(1)} m below its gondola: no issue`)
  if (pr.expect === 'clear' && has((i) => i.check === 'camera_inside' && i.id === 'g')) fail(`gondola camera 0.5 m up: an issue was said`)
}

;(async () => {
  let browser = await chromium.launch({ args: ARGS }), page = await newPage(browser)
  const fails = [], t0 = Date.now(); let done = 0
  for (let seed = from; seed <= to; seed++) {
    try { await runSeed(page, seed, fails) } catch (e) {
      fails.push({ seed, inv: /TIMEOUT/.test(e.message) ? 'settle' : 'harness', detail: (e.stack || e.message).slice(0, 1200) })
      try { await browser.close() } catch {}
      browser = await chromium.launch({ args: ARGS }); page = await newPage(browser)
    }
    done++
    if (seed % 10 === 0) { await page.close(); page = await newPage(browser) }
    if (seed % 25 === 0) console.log(new Date().toISOString().slice(11, 19), `seed ${seed}: ${fails.length} failures so far`)
  }
  if (!process.env.NO_PROBES) for (const name of Object.keys(PROBES)) for (let k = from; k < from + Math.max(6, Math.round((to - from) / 8)); k++) { try { await runProbe(page, name, k, fails) } catch (e) { fails.push({ seed: `${name}#${k}`, inv: 'harness', detail: e.message.slice(0, 300) }) } }
  await browser.close()
  const by = {}; for (const f of fails) by[f.inv] = (by[f.inv] || 0) + 1
  fs.writeFileSync(path.join(OUT, `${from}-${to}${BIG ? '-big' : ''}.json`), JSON.stringify({ from, to, done, secs: Math.round((Date.now() - t0) / 1000), by, fails }, null, 1))
  console.log(JSON.stringify({ done, secs: Math.round((Date.now() - t0) / 1000), by }))
  for (const f of fails.slice(0, 40)) console.log(f.seed, f.inv, f.detail.slice(0, 220))
  process.exit(0)
})()
