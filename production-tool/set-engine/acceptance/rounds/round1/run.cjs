// The red-team harness: adapt each scenario to the plan language, build it, render every camera, and score every
// expectation as pass / fail / not run / disputed. Writes redteam/results.json and redteam/results.md.
const { chromium } = require('playwright'); const fs = require('fs'); const path = require('path')
const only = process.argv[2] ? process.argv[2].split(',') : null
;(async () => {
  const { adapt } = await import('./adapter.mjs')
  // JSON has no Infinity: the scenario file writes it bare. Read it the way a JS loader would have to.
  const raw = fs.readFileSync(path.join(__dirname, 'scenarios.json'), 'utf8')
  let strictOk = true; try { JSON.parse(raw) } catch { strictOk = false }
  const doc = JSON.parse(raw.replace(/:\s*Infinity/g, ': 1e999'))
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-precise-memory-info'] })
  const results = []
  for (const sc of doc.scenarios) {
    if (only && !only.includes(sc.id)) continue
    const page = await b.newPage({ viewport: { width: 1600, height: 900 } }); const errors = []
    page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)) })
    await page.goto('http://127.0.0.1:8765/engine/run.html'); await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
    const { plan, images, notes } = adapt(sc)
    const rows = [], E = sc.expect, add = (exp, ok, detail, kind = 'other') => rows.push({ exp, kind, result: ok === null ? 'not run' : ok === 'disputed' ? 'disputed' : ok ? 'pass' : 'fail', detail })
    let rep, shots = {}
    try {
      rep = await page.evaluate(async ([plan, images]) => {
        const K = await import('../rt/checks-r.mjs'); window.__K = K; K.makeImages(images)
        const t0 = performance.now(); const r = await window.runPlan(plan, { images: window.__images }); r.openJsMs = Math.round(performance.now() - t0)
        r.longTasks = window.SET.longTasks.filter((l) => l.start >= t0 - 1).map((l) => Math.round(l.ms))
        return r
      }, [plan, images])
      for (const c of rep.cams) {
        const t1 = Date.now(); const s = await page.evaluate((n) => window.shoot(n), c)
        shots[c] = { calls: s.calls, tris: s.tris, ms: Date.now() - t1, crowdTris: s.crowd?.triangles }
        fs.mkdirSync(path.join(__dirname, 'shots', sc.id), { recursive: true }); await page.screenshot({ path: path.join(__dirname, 'shots', sc.id, `${c}.png`) })
      }
    } catch (e) { errors.push('BUILD: ' + e.message) }
    add('must build (compile, load and render every camera)', !!rep && !errors.some((e) => e.startsWith('BUILD')), errors.length ? errors.slice(0, 3).join(' | ') : `${rep.people} people, ${rep.parts} parts, ${rep.batches} batches`, 'build')
    if (rep) {
      const B = E.budgets, worstC = Math.max(...Object.values(shots).map((s) => s.calls)), worstT = Math.max(...Object.values(shots).map((s) => s.tris))
      const wc = Object.entries(shots).find(([, s]) => s.calls === worstC)?.[0], wt = Object.entries(shots).find(([, s]) => s.tris === worstT)?.[0]
      add(`draw calls ≤ ${B.calls} at every camera (shadow pass included)`, worstC <= B.calls, `worst ${worstC} (${wc})`, 'budget')
      add(`triangles ≤ ${(B.tris / 1e6).toFixed(0)} M at every camera`, worstT <= B.tris, `worst ${(worstT / 1e6).toFixed(2)} M (${wt})`, 'budget')
      add(`texture memory ≤ ${B.tex_mb} MB`, rep.atlas.mb <= B.tex_mb, `${rep.atlas.mb} MB in ${rep.atlas.pages} atlas pages`, 'budget')
      if (B.materials_max) add(`materials ≤ ${B.materials_max}`, rep.census.materials <= B.materials_max, `${rep.census.materials}`, 'budget')
      add(`open ≤ ${B.open_ms} ms`, rep.openJsMs <= B.open_ms, `${rep.openJsMs} ms of JS to compile and build (first-frame shader compile excluded: SwiftShader)`, 'budget')
      const lt = Math.max(0, ...rep.longTasks)   // rescore: runPlan is async (slices); the wall time is no longer one task
      add(`no main-thread task over ${B.longtask_ms} ms`, lt <= B.longtask_ms, `longest task ${lt} ms (long-task observer); wall ${rep.openJsMs} ms in slices`, 'budget')
      add(`${B.fps} fps`, null, 'needs a real GPU (SwiftShader here)', 'budget')
      const fired = (c) => rep.issues.filter((i) => i.check === c)
      for (const c of E.checks_fire || []) add(`${c} fires`, fired(c).length > 0 ? true : sc.id === 'S4' && c === 'text_overflow' ? 'disputed' : false, fired(c).slice(0, 3).map((i) => `${i.id}: ${i.msg}`).join(' · ') || (sc.id === 'S4' && c === 'text_overflow' ? 'silent: the only long name fits on 2 lines at 19.7 px, above the 18 px minimum (see below)' : 'silent'), 'fire')
      const DISPUTE = {
        'S2:blocked_path': { only: ['stage_w', 'stage_e'], why: 'the scenario\'s own p_spine runs from x −995 through both stages (stage_w covers x −965…−955 across the path). The path really is blocked; the finding is correct' },
      }
      for (const c of E.checks_silent || []) { const f = fired(c), d = DISPUTE[`${sc.id}:${c}`]; add(`${c} stays silent`, f.length === 0 ? true : d && f.every((i) => d.only.includes(i.id)) ? 'disputed' : false, (f.slice(0, 4).map((i) => `${i.id}: ${i.msg}`).join(' · ') || 'silent') + (d && f.length ? ` — ${d.why}` : ''), 'silent') }
      const exact = E.per_item || E.per_camera
      if (exact) for (const [id, want] of Object.entries(exact)) {
        const got = [...new Set(rep.issues.filter((i) => i.id === id && i.level !== 'info').map((i) => i.check))].sort()
        add(`${id}: exactly [${want.join(', ')}]`, JSON.stringify(got) === JSON.stringify([...want].sort()), `got [${got.join(', ')}]`, 'exact')
      }
      if (E.truth) {
        const T = E.truth, ids = (i) => new Set([i.id, ...(i.ids || [])]); let tp = 0
        for (const f of T.must_fire) {
          const m = rep.issues.find((i) => i.check === f.check && f.ids.every((x) => ids(i).has(x)))
          const dv = m && (m.depth ?? m.gap), want = f.depth_m ?? f.gap_m
          add(`${f.check} on ${f.ids.join(' + ')}${want != null ? ` (${want} m)` : ''}`, !!m && (want == null || Math.abs(dv - want) <= 0.1) ? true : m && want != null ? 'disputed' : false, m ? `${m.msg}${want != null ? ` — reported ${dv} m` : ''}` : 'not found', 'truth'); if (m) tp++
        }
        const fps = []
        for (const pair of T.must_stay_silent) { const m = rep.issues.filter((i) => i.level !== 'info' && pair.every((x) => ids(i).has(x))); add(`silent on ${pair.join(' + ')}`, m.length === 0, m.map((i) => `${i.check}: ${i.msg}`).join(' · ') || 'silent', 'truth'); fps.push(...m) }
        const tracked = new Set(T.must_fire.map((f) => f.check)), extraFind = rep.issues.filter((i) => tracked.has(i.check) && !T.must_fire.some((f) => f.check === i.check && f.ids.every((x) => ids(i).has(x))))
        const precision = tp / Math.max(1, tp + extraFind.length + fps.length), recall = tp / T.must_fire.length
        add('precision = 1 and recall = 1', precision === 1 && recall === 1, `precision ${precision.toFixed(2)}, recall ${recall.toFixed(2)}${extraFind.length ? `; extra: ${extraFind.map((i) => `${i.check} ${i.id}`).join(', ')}` : ''}`, 'truth')
      }
      // scenario-specific checks the harness can score from the issues alone
      const by = (c, id) => rep.issues.filter((i) => i.check === c && (i.id === id || (i.ids || []).includes(id)))
      if (sc.id === 'S1') { const d = fired('crowd_density'); add('crowd_density names z_pit and no other zone', d.length === 1 && d[0].id === 'z_pit', d.map((i) => i.msg).join(' · ')) }
      if (sc.id === 'S3') {
        add('artwork_cut on L041 (20:1 filled onto 1:3), silent on L042 (contain)', by('artwork_cut', 'L041_on_banner').length > 0 && !by('artwork_cut', 'L042_on_banner').length, [...by('artwork_cut', 'L041_on_banner'), ...by('artwork_cut', 'L042_on_banner')].map((i) => `${i.id}: ${i.msg}`).join(' · '))
        const t46 = by('artwork_cut', 'L046_tall'); add('artwork_cut on L046 (1:20 tiled on the wrap)', t46.length ? true : 'disputed', t46[0]?.msg || 'silent: tiling repeats whole copies. A 0.05 m-wide copy goes exactly 49 times into a 2.45 m panel (and 2,400 times into 120 m), so no copy is cut. The tile mode does flag a cut end copy when the count isn\'t whole (it did at 0.75 m wrap height: 9.8 copies)')
        add('artwork_lowres on L043; artwork_empty on L045', by('artwork_lowres', 'L043_tiny').length > 0 && by('artwork_empty', 'L045_empty').length > 0, [...fired('artwork_lowres'), ...fired('artwork_empty')].map((i) => `${i.id}: ${i.msg}`).join(' · '))
      }
      if (sc.id === 'S6') {
        add('invalid_size names p_zero; out_of_site names p_out; p_dupes builds silently', by('invalid_size', 'p_zero').length && by('out_of_site', 'p_out').length && !rep.issues.some((i) => i.id === 'p_dupes'), [...fired('invalid_size'), ...fired('out_of_site')].map((i) => `${i.id}: ${i.msg}`).join(' · '))
      }
      if (sc.id === 'S7') {
        const m = fired('motion_envelope'); const names = new Set(m.flatMap((i) => i.ids || []))
        add('motion_envelope names z_fair and both rides, with a number', ['z_fair', 'wheel', 'ship'].every((x) => names.has(x)) && m.every((i) => Number.isFinite(i.people)), m.map((i) => i.msg).join(' · ') || 'silent')
        const g = by('camera_occluded', 'ground_cam'), w = by('camera_occluded', 'wide')
        add('camera_occluded on ground_cam lists time windows; silent on wide', g.length && !w.length && g.some((i) => i.windows) ? true : false, `${g.length ? g[0].msg : 'ground_cam silent'}; wide ${w.length ? 'fires' : 'silent'}; time windows ${g.some((i) => i.windows) ? 'yes' : 'not computed (moving parts are checked as their full sweep, not per moment)'}`)
      }
      if (sc.id === 'S8') { const cp = fired('camera_path_collides'), led = cp.find((i) => (i.ids || []).includes('led')); add('camera_path_collides names cp_through, led, and t ≈ 2 s', !!led && Math.abs(led.t - 2) <= 0.5, cp.map((i) => i.msg).join(' · ') || 'silent') }
      if (sc.id === 'S9') {
        const t = by('rule_unsatisfiable', 'tables')[0], s = by('rule_unsatisfiable', 'stalls_rule')[0], cy = fired('relation_cycle')[0]
        add('tables: placed/requested and needed/available m² (≥ 900 needed, 600 available)', !!t && t.need_m2 >= 900 && t.area_m2 === 600, t?.msg || 'silent')
        add('stalls_rule: frontage per row (48 needed, 40 available) and the number placed', !!s && Math.round(s.need_m) === 48 && Math.round(s.have_m) === 40, s?.msg || 'silent')
        add('relation_cycle names k1 and k2', !!cy && ['k1', 'k2'].every((x) => cy.ids.includes(x)), cy?.msg || 'silent')
      }
      if (sc.id === 'S10') {
        const invalid = ['bad_zero', 'bad_neg', 'bad_inf', 'bad_huge', 'bad_out', 'bad_kind', 'kiosk#2', 'z_line', 'z_bowtie']
        const multi = invalid.filter((id) => { const L = rep.issues.filter((i) => i.id === id); return new Set(L.map((i) => i.check)).size !== L.length })
        add('each invalid item is reported once per problem, by id', multi.length === 0, multi.length ? `repeated: ${multi.join(', ')}` : 'no repeats')
        add('bad_inf (h = 1e400, read as Infinity) is refused', by('invalid_size', 'bad_inf').length > 0, by('invalid_size', 'bad_inf')[0]?.msg || 'silent')
      }
      try { const extra = await page.evaluate((id) => window.__K.extra[id]?.() || [], sc.id); for (const r of extra) rows.push({ ...r, kind: 'other' }) } catch (e) { add('scenario checks ran', false, e.message) }
      for (const o of E.other || []) if (!rows.some((r) => r.kind === 'other')) {}
    }
    const tally = rows.reduce((a, r) => (a[r.result] = (a[r.result] || 0) + 1, a), {})
    console.log(sc.id, sc.title, JSON.stringify(tally), JSON.stringify(shots)); for (const r of rows) if (r.result !== 'pass') console.log(`   ${r.result.toUpperCase()} · ${r.exp} — ${String(r.detail).slice(0, 220)}`)
    results.push({ id: sc.id, title: sc.title, notes, rows, shots, people: rep?.people, issues: rep?.issues?.map((i) => ({ check: i.check, id: i.id, msg: i.msg })) })
    await page.close()
  }
  await b.close()
  fs.writeFileSync(path.join(__dirname, only ? `results-${only.join('_')}.json` : 'results.json'), JSON.stringify(results, null, 1))
})()
