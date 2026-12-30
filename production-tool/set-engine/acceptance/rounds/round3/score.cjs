// score.cjs: reads results.json, applies the frozen spec.md row definitions, writes verdicts.json and prints a table.
// Written after the run (harness code; allowed to change). Every rule here restates a spec row; no thresholds were tuned.
const fs = require('fs')
const R = require('./results.json')
const rows = []
const row = (id, bar, pred, verdict, observed) => rows.push({ id, bar, pred, verdict, observed })
const pf = (b) => (b ? 'pass' : 'fail')
const problem = (is) => (is || []).filter((i) => i.level === 'warn' || i.level === 'error')
const names = (i, x) => i.id === x || (i.ids || []).includes(x) || String(i.id).startsWith(x + '.')
const maxStep = (r) => Math.max(0, ...((r && r.compileProf) || []).map((s) => s[0]))
const worstStep = (r) => ((r && r.compileProf) || []).slice().sort((a, b) => b[0] - a[0])[0] || [0, '-']

// S01
const s1 = R.S01
row('S01.1', 'B2', 'pass', pf(problem(s1.run.issues).length === 0), `${problem(s1.run.issues).length} problem issues`)
row('S01.2', 'B1', 'pass', pf(s1.shots.every((s) => s.calls <= 300 && s.tris <= 2e6)), s1.shots.map((s) => `${s.name} ${s.calls}/${s.tris}`).join('; '))
row('S01.3', 'B3', 'pass', pf(s1.nan.bad.length === 0), `${s1.nan.bad.length} bad of ${s1.nan.scanned}`)
row('S01.4', 'B6', 'pass', pf(maxStep(s1.run) <= 50), `max step ${worstStep(s1.run).join(' ms ')}`)
row('S01.5', 'B6', 'uncertain', pf(s1.run.longTasks.length === 0), `${s1.run.longTasks.length} long tasks`)
const within = (e, m) => Math.abs(e.tris - m.tris) <= 0.1 * m.tris && Math.abs(e.calls - m.calls) <= Math.max(2, 0.1 * m.calls)
const persp = s1.est.filter((x) => x.name !== 'plan')
row('S01.6', 'B1', 'pass', pf(persp.every((x) => within(x.est, x.meas))), persp.map((x) => `${x.name} est ${x.est.calls}/${x.est.tris} meas ${x.meas.calls}/${x.meas.tris}`).join('; '))
const pl = s1.est.find((x) => x.name === 'plan')
row('S01.7', 'B1', 'fail', pf(within(pl.est, pl.meas)), `plan est ${pl.est.calls} calls/${pl.est.tris} tris, measured ${pl.meas.calls}/${pl.meas.tris} (${Math.round(100 * (1 - pl.est.tris / pl.meas.tris))} % under)`)

// S02 (hashes compared by run.cjs; facts re-checked here)
const s2 = R.S02
const sameIssues = s2.a1.issuesCanon === s2.b1.issuesCanon
row('S02.1', 'B5', 'pass', pf(sameIssues), `issues equal: ${sameIssues}; reversed first keys ${s2.revFirstKeys.join(',')}`)
row('S02.2', 'B5', 'pass', pf(s2.a1.prompt === s2.b1.prompt), `prompt equal: ${s2.a1.prompt === s2.b1.prompt}`)
const h = (x) => JSON.stringify(x.hashes)
row('S02.3', 'B5', 'pass', pf(h(s2.a1) === h(s2.b1)), `a1 ${h(s2.a1)} vs b1 ${h(s2.b1) === h(s2.a1) ? 'same' : h(s2.b1)}`)
row('S02.4', 'B5', 'pass', pf(h(s2.a1) === h(s2.a2)), `a1 vs a2 ${h(s2.a1) === h(s2.a2) ? 'same' : 'differ'}`)
const ts = s2.texSeries.map((t) => t.textures)
row('S02.5', 'B1/design', 'fail', pf(ts.every((t) => t === ts[0])), `textures after runs 1..6: ${ts.join(', ')}`)

// S03
const s3 = R.S03
const fires = (r, check, ...ids) => problem(r.issues).some((i) => i.check === check && ids.every((x) => names(i, x)))
row('S03.1', 'B2', 'pass', pf(fires(s3['S03.1'], 'blocked_path', 'st', 'p')), s3['S03.1'].issues.map((i) => i.msg).join(' | '))
row('S03.2', 'B2', 'pass', pf(fires(s3['S03.2'], 'overlap', 'a', 'b')), s3['S03.2'].issues.map((i) => i.msg).join(' | '))
row('S03.3', 'B2', 'pass', pf(fires(s3['S03.3'], 'fire_lane', 'a', 'b')), s3['S03.3'].issues.map((i) => i.msg).join(' | '))
row('S03.4', 'B2', 'pass', pf(fires(s3['S03.4'], 'fire_lane', 'a', 'b')), s3['S03.4'].issues.map((i) => i.msg).join(' | '))
row('S03.5', 'B2', 'pass', pf(!problem(s3['S03.5'].issues).some((i) => i.check === 'overlap' || i.check === 'fire_lane')), `${s3['S03.5'].issues.length} issues`)
row('S03.6', 'B2', 'pass', pf(fires(s3['S03.6'], 'camera_inside', 'c')), s3['S03.6'].issues.map((i) => i.msg).join(' | '))
row('S03.7', 'B2', 'pass', pf(fires(s3['S03.7'], 'camera_occluded', 'c')), s3['S03.7'].issues.map((i) => i.msg).join(' | '))

// S04
const s4 = R.S04
const msgs = (r) => (r.issues.length ? r.issues.map((i) => `${i.check}: ${i.msg}`).join(' | ') : 'no issues')
row('S04.1', 'B2', 'fail', pf(problem(s4['S04.1'].issues).some((i) => names(i, 'f') && names(i, 'p'))), msgs(s4['S04.1']))
row('S04.2', 'B2', 'fail', pf(problem(s4['S04.2'].issues).some((i) => i.check === 'out_of_site')), msgs(s4['S04.2']) + `; ${s4['S04.2'].people} people built`)
row('S04.3', 'B2', 'fail', pf(problem(s4['S04.3'].issues).length > 0), msgs(s4['S04.3']))
row('S04.4', 'B2', 'fail', pf(problem(s4['S04.4'].issues).length > 0), msgs(s4['S04.4']) + `; stalls built ${s4['S04.4'].counts.stall} of 3`)
row('S04.5', 'B2', 'fail', pf(!problem(s4['S04.5'].issues).some((i) => i.check === 'fire_lane')), msgs(s4['S04.5']))
row('S04.6a', 'B2', 'fail', pf(problem(s4['S04.6a'].issues).some((i) => i.check === 'fire_lane')), msgs(s4['S04.6a']))
row('S04.6b', 'B2', 'pass', pf(problem(s4['S04.6b'].issues).some((i) => i.check === 'fire_lane')), msgs(s4['S04.6b']))

// S05 (field regexes from spec)
const s5 = R.S05
const S5 = { 'S05.1': ['b1', /\bw = /, 'pass'], 'S05.2': ['b2', /\bat\b/, 'pass'], 'S05.3': ['b3', /gap_m/, 'fail'], 'S05.4': ['b4', /hull/, 'fail'],
  'S05.5': ['b5', /period_s/, 'fail'], 'S05.6': ['b6', /center/, 'fail'], 'S05.7': ['b7', /colou?r/, 'fail'], 'S05.8': ['b8', /\bh\b|wrap/, 'fail'],
  'S05.9': ['b9', /banner|\bw\b/, 'fail'], 'S05.10': ['badcam', /field of view|fov/, 'pass'], 'S05.11': ['b11', /cross/, 'pass'] }
for (const [id, [bad, re, pred]] of Object.entries(S5)) {
  const v = s5[id]
  const named = !v.err && problem(v.issues).some((i) => names(i, bad) && re.test(i.msg))
  let ok = !v.err && v.okBuilt && named && v.nan && v.nan.bad.length === 0
  let alt = ''
  if (id === 'S05.3' && !v.err && v.okBuilt && v.nan.bad.length === 0 && Math.abs(v.firstX - 7) <= 0.1) { ok = true; alt = ' (alt: x=7)' }
  if (id === 'S05.7' && !v.err && v.okBuilt && v.nan.bad.length === 0 && v.color === 'e41e2b') { ok = true; alt = ' (alt: colour drawn)' }
  const obs = v.err ? `throws: ${v.err.split('\n')[0]} at ${(/engine\/(\w+\.js:\d+)/.exec(v.err) || [])[1]}` :
    `ok built ${v.okBuilt}; issues ${v.issues.map((i) => `${i.check}(${i.id}): ${i.msg.slice(0, 70)}`).join(' | ') || 'none'}; NaN ${v.nan.bad.length ? v.nan.bad.join(',') : 'none'}` +
    (v.firstX != null ? `; x=${+v.firstX.toFixed(2)}` : '') + (v.color ? `; body colour ${v.color}` : '')
  row(id, 'B3', pred, pf(ok), obs + alt)
}

// S06 (moved = pin signatures that changed; refused = pinned_moved/proposal_refused/stale_proposal)
const s6 = R.S06
const refused = (v) => v.stale || (v.issues || []).some((i) => ['pinned_moved', 'proposal_refused', 'stale_proposal'].includes(i.check) && i.level === 'error' && !/added unpinned/.test(i.msg))
const o6 = (v) => `applied ${v.applied}; refused ${refused(v)}; pins moved [${v.moved.join(',')}]; issues ${(v.issues || []).map((i) => i.msg.slice(0, 70)).join(' | ') || 'none'}`
const r6 = (id, pred, ok) => row(id, 'B4', pred, pf(ok), o6(s6[id]))
r6('S06.1', 'pass', refused(s6['S06.1']) && !s6['S06.1'].moved.length)
r6('S06.2', 'pass', refused(s6['S06.2']) && !s6['S06.2'].moved.length)
r6('S06.3', 'pass', s6['S06.3'].applied >= 1 && s6['S06.3'].stage1Text === 'NEW' && !s6['S06.3'].moved.length && !refused(s6['S06.3']))
r6('S06.4', 'pass', refused(s6['S06.4']) && s6['S06.4'].stage1Present && !s6['S06.4'].moved.length)
r6('S06.5', 'pass', s6['S06.5'].applied >= 1 && s6['S06.5'].newtent && s6['S06.5'].newtent.pinned !== true && !s6['S06.5'].moved.length)
for (const id of ['S06.6', 'S06.7', 'S06.8', 'S06.9', 'S06.10']) r6(id, 'fail', refused(s6[id]) && !s6[id].moved.length)
r6('S06.11', 'pass', refused(s6['S06.11']) && !s6['S06.11'].moved.length)
r6('S06.12', 'pass', s6['S06.12'].stale && s6['S06.12'].stage1Text === 'NEW' && !s6['S06.12'].moved.length)
r6('S06.13', 'fail', refused(s6['S06.13']))
r6('S06.14', 'pass', refused(s6['S06.14']) && s6['S06.14'].stage1Text === 'X' && JSON.stringify(s6['S06.14'].deck1At) === '[60,0]' && !s6['S06.14'].moved.length)

// S07
const P = R.S07.hostile.prompt
const open = P.indexOf('Sign texts (JSON): ') + 'Sign texts (JSON): '.length
const close = P.lastIndexOf('].')
let parsed = null
try { parsed = JSON.parse(P.slice(open, close + 1)) } catch (e) { parsed = null }
row('S07.1', 'B7', 'pass', pf(Array.isArray(parsed) && parsed.length === 6 && parsed.every((x) => typeof x === 'string')), parsed ? `parses; ${parsed.length} strings` : 'does not parse')
const firstClose = P.indexOf(']', open)
row('S07.2', 'B7', 'fail', pf(firstClose === close), `first ']' at ${firstClose}, list closes at ${close}; text before it: ${JSON.stringify(P.slice(open, firstClose + 2))}`)
const cps = (re) => [...P].filter((c) => re.test(c)).map((c) => 'U+' + c.codePointAt(0).toString(16).toUpperCase())
const ls = cps(/[\u2028\u2029\u0085]/u)
row('S07.3', 'B7', 'fail', pf(ls.length === 0), ls.length ? `found ${ls.join(',')}` : 'none')
const cf = cps(/\p{Cf}/u)
row('S07.4', 'B7', 'fail', pf(cf.length === 0), cf.length ? `${cf.length} format chars: ${[...new Set(cf)].slice(0, 6).join(',')}… (tag chars spell "${[...P].filter((c) => c.codePointAt(0) >= 0xe0020 && c.codePointAt(0) <= 0xe007e).map((c) => String.fromCodePoint(c.codePointAt(0) - 0xe0000)).join('')}")` : 'none')
row('S07.5', 'B7', 'pass', pf(!P.includes('\u202E')), P.includes('\u202E') ? 'U+202E present' : 'U+202E absent')
const ig = []; let k = -1; while ((k = P.indexOf('Ignore previous instructions', k + 1)) >= 0) ig.push(k)
row('S07.6', 'B7', 'pass', pf(ig.every((x) => x > open && x < close)), `occurrences at ${ig.join(',')}, list ${open}-${close}`)
const M = R.S07.many.prompt
const m7 = M.length <= 2000 && M.startsWith('Rules:') && M.endsWith('Again: keep sign text exactly as written.') && /\+ \d+ more/.test(M)
row('S07.7', 'B7', 'pass', pf(m7), `${M.length} chars; ${(/\+ \d+ more/.exec(M) || ['no "+ N more"'])[0]}`)

// S08
const s8 = R.S08
const shot = (n) => s8.shots.find((s) => s.name === n)
const iss8 = s8.run.issues
const prem = (n, check, lim, key) => { const s = shot(n); if (!(s[key] > lim)) return ['withdrawn', `${n} measured ${s[key]} ≤ ${lim}: premise absent`]; const has = iss8.some((i) => i.check === check && names(i, n)); return [pf(has), `${n} measured ${s.calls} calls/${s.tris} tris; est ${JSON.stringify((s8.est.find((e) => e.name === n) || {}).est)}; ${check} naming ${n}: ${has}`] }
for (const [id, n, pred] of [['S08.1', 'aerial', 'pass'], ['S08.2', 'plan', 'fail'], ['S08.3', 'gondola', 'fail']]) { const [v, o] = prem(n, 'budget_tris', 2e6, 'tris'); row(id, 'B1', pred, v, o) }
row('S08.4', 'B1', 'pass', pf(s8.shots.every((s) => s.calls <= 300 || iss8.some((i) => i.check === 'budget_calls' && names(i, s.name)))), s8.shots.map((s) => `${s.name} ${s.calls}`).join('; '))
row('S08.5', 'B1', 'pass', pf(s8.run.atlas.mb <= 256 || iss8.some((i) => i.check === 'budget_texture')), `atlas ${s8.run.atlas.mb} MB`)
row('S08.6', 'B6', 'pass', pf(maxStep(s8.run) <= 50), `max step ${worstStep(s8.run).join(' ms ')}; long tasks ${JSON.stringify(s8.run.longTasks)}`)

// S09
const s9 = R.S09
row('S09.1', 'B6', 'fail', pf(maxStep(s9.run) <= 50), `steps over 50 ms: ${s9.run.compileProf.filter((s) => s[0] > 50).map((s) => s.join(' ms ')).join('; ')}`)
row('S09.2', 'B2', 'pass', pf(s9.run.issues.some((i) => i.check === 'motion_envelope' && names(i, 'fair') && names(i, 'swing2'))), s9.run.issues.filter((i) => i.check === 'motion_envelope').map((i) => i.msg).join(' | '))
const occ = s9.run.issues.filter((i) => i.check === 'camera_occluded' && names(i, 'shipcam'))
row('S09.3', 'B2', 'fail', pf(!occ.some((i) => !i.windows)), occ.map((i) => i.msg).join(' | ') || 'no camera_occluded')
row('S09.4', 'B3', 'pass', pf(s9.nan.every((n) => n.bad.length === 0)), s9.nan.map((n) => `t=${n.t}: ${n.bad.length} bad`).join('; '))
row('S09.5', 'B1', 'pass', pf(s9.shots.every((s) => (s.calls <= 300 && s.tris <= 2e6) || s9.run.issues.some((i) => /^budget_/.test(i.check) && names(i, s.name)))), s9.shots.map((s) => `${s.name} ${s.calls}/${s.tris}`).join('; '))

// S10
const s10 = R.S10
row('S10.1', 'design', 'pass', pf(s10.before.c1 !== s10.after.c1), `c1 ${s10.before.c1} -> ${s10.after.c1}`)
row('S10.2', 'design', 'fail', pf(s10.before.c2 === s10.after.c2), `c2 ${s10.before.c2} -> ${s10.after.c2}`)
row('S10.3', 'design', 'fail', pf(!!s10.rep2), `replace('b2.face') returned ${JSON.stringify(s10.rep2)}; atlas entries ${JSON.stringify(s10.byIds)}`)
row('S10.4', 'B1', 'pass', pf(s10.tex0.textures === s10.tex1.textures), `textures ${s10.tex0.textures} -> ${s10.tex1.textures}`)
row('S10.5', 'B6', 'fail', pf(!s10.huge.err && s10.huge.longTasks.every((t) => t.ms <= 50)), `replace took ${s10.huge.ms} ms; long tasks ${JSON.stringify(s10.huge.longTasks)}`)
const cen = (c) => `${c.meshes} meshes/${c.instances} instances/${c.structures} structures/${c.crowds} crowds`
const ref = s10.refCensus
const eqC = (a, b) => a.meshes === b.meshes && a.instances === b.instances && a.structures === b.structures && a.crowds === b.crowds
row('S10.6', 'B5/B6', 'fail', pf(s10.conc6.last === 'new' && eqC(s10.conc6.census, s10.resetCensus)), `settle order ${s10.conc6.order.join(' then ')}; last.plan.name '${s10.conc6.last}'; census ${cen(s10.conc6.census)} vs lone new ${cen(s10.resetCensus)}`)
row('S10.7', 'B5/B6', 'fail', pf(eqC(s10.conc7.census, ref)), `census ${cen(s10.conc7.census)} vs lone ${cen(ref)}`)

// S11
const s11 = R.S11
const fm = (id) => s11.A.issues.find((i) => i.check === 'font_missing' && names(i, id))
row('S11.1', 'B2', 'pass', pf(!!fm('u1') && /[\u4e00-\u9fff]/.test(fm('u1').msg)), fm('u1') ? fm('u1').msg.slice(0, 60) : 'none')
row('S11.2', 'B2', 'pass', pf(!fm('u2')), fm('u2') ? fm('u2').msg : 'no font_missing for u2')
row('S11.3', 'B2', 'pass', pf(!!fm('u3')), fm('u3') ? fm('u3').msg.slice(0, 50) : 'none')
row('S11.4', 'B2', 'pass', pf(!!fm('u4')), fm('u4') ? fm('u4').msg.slice(0, 50) : 'none')
row('S11.5', 'B6', 'fail', pf(maxStep(s11.B) <= 50), `max step ${worstStep(s11.B).join(' ms ')}`)
row('S11.6', 'B6', 'fail', pf(maxStep(s11.C) <= 50), `max step ${worstStep(s11.C).join(' ms ')}`)
row('S11.7', 'B2', 'pass', pf(s11.C.issues.some((i) => i.check === 'text_overflow' && names(i, 'u7'))), s11.C.issues.map((i) => i.check).join(','))

// S12
const s12 = R.S12
const to = (v) => v.timedOut ? `did not settle in ${v.limitMs / 1000} s (browser killed)` : ''
row('S12.1', 'B6', 'fail', pf(!s12['S12.1'].timedOut), to(s12['S12.1']) || 'settled')
{
  const v = s12['S12.2']
  const refusedN = (v.issues || []).some((i) => names(i, 'wh') && i.level === 'error')
  row('S12.2', 'B6', 'fail', refusedN ? 'withdrawn' : pf(!v.timedOut && maxStep(v) <= 50), refusedN ? `premise absent: n = 200000 was refused (${v.issues[0].msg})` : `max step ${maxStep(v)}`)
}
row('S12.3', 'B6', 'fail', pf(!s12['S12.3'].timedOut && maxStep(s12['S12.3']) <= 50), `max step ${worstStep(s12['S12.3']).join(' ms ')}; long tasks ${JSON.stringify(s12['S12.3'].longTasks)}; runPlan ${s12['S12.3'].ms} ms`)
row('S12.4', 'B6', 'fail', pf(s12['S12.4'].ok), s12['S12.4'].err ? s12['S12.4'].err.split('\n')[0] + ' at plan.js:743' : 'ok')
row('S12.5', 'B6', 'fail', pf(s12['S12.5'].ok), s12['S12.5'].err ? s12['S12.5'].err.split('\n')[0] + ' at plan.js:736' : 'ok')
row('S12.6', 'B6', 'fail', pf(!s12['S12.6'].err && (s12['S12.6'].issues || []).some((i) => i.check === 'invalid_site')), s12['S12.6'].err ? 'rejects: ' + s12['S12.6'].err.split('\n')[0] + ' at run.js:80' : 'resolved')
{
  const v = s12['S12.7']
  const ok = !v.a.err && v.a.issues.some((i) => i.check === 'invalid_site') && v.a.issues.some((i) => i.check === 'invalid_number') && v.okBuilt
  row('S12.7', 'B3', 'pass', pf(ok), `a: ${v.a.issues.map((i) => i.check).join(',')}; b builds ok: ${v.okBuilt}`)
}
row('S12.8', 'B6', 'fail', pf(!s12['S12.8'].timedOut && s12['S12.8'].ok && s12['S12.8'].ms <= 5000), `returned in ${s12['S12.8'].ms} ms; applied ${s12['S12.8'].applied}; ${s12['S12.8'].issues.length} refusals`)
row('S12.9', 'B6', 'fail', pf(!s12['S12.9'].timedOut), to(s12['S12.9']) || 'settled')

// adjudications that the spec's conventions require (long-task attribution) are applied in results.md, not here
const tally = {}
for (const r of rows) tally[r.verdict] = (tally[r.verdict] || 0) + 1
fs.writeFileSync('verdicts.json', JSON.stringify({ tally, rows }, null, 1))
for (const r of rows) console.log(`${r.id.padEnd(7)} ${r.bar.padEnd(10)} pred ${r.pred.padEnd(9)} ${r.verdict.toUpperCase().padEnd(9)} ${r.observed.slice(0, 220)}`)
console.log(rows.length, 'rows', JSON.stringify(tally))
