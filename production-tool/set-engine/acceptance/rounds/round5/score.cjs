// redteam5 scorer: maps results.json to the 118 pre-registered rows. Writes score.json and prints a table.
'use strict'
const fs = require('fs'), path = require('path')
const S = require('./scenarios.cjs')
const R = JSON.parse(fs.readFileSync(path.join(__dirname, 'results.json'), 'utf8'))
const rows = []
const row = (id, bar, fn) => {
  let v
  try { v = fn() } catch (e) { v = { s: 'NOT RUN', why: 'scorer error: ' + e.message } }
  if (v === undefined) v = { s: 'NOT RUN', why: 'no data' }
  rows.push({ id, bar, ...v })
}
const P = (obs) => ({ s: 'PASS', obs }), F = (obs) => ({ s: 'FAIL', obs }), NR = (why) => ({ s: 'NOT RUN', why })
const need = (x, why) => { if (x === undefined || x === null) throw new Error('missing ' + why); return x }
const has = (iss, check, pred = () => true) => (iss || []).filter((i) => i.check === check && pred(i))
const timing = (t) => { if (!t) return NR('no timing data'); if (t.runs.some((r) => r.err)) return F('threw: ' + t.runs.find((r) => r.err).err.slice(0, 160)); const d = `max long task per run ${JSON.stringify(t.maxima)} ms, median ${t.median}; worst run tasks ${JSON.stringify(t.runs.reduce((a, b) => (b.maxLT > a.maxLT ? b : a)).lt.slice(0, 6))}`; return t.median > 50 ? F(d) : P(d) }
const MARK = S.MARK
const issueTextOk = (i) => {
  const probs = []
  for (const k of ['msg', 'fix']) {
    const s = i[k]; if (typeof s !== 'string') continue
    const outside = s.replace(/"(?:[^"\\]|\\.)*"/g, '')
    for (const m of MARK) if (outside.includes(m)) probs.push(`${k} has ${m} outside quotes`)
    if (((s.match(/"/g) || []).length - (s.match(/\\"/g) || []).length) % 2) probs.push(`${k} odd quote count`)
    if (/[\n\r\u202A-\u202E\u2066-\u2069\u200B-\u200F\uFEFF]/.test(s)) probs.push(`${k} has newline/format char`)
  }
  return probs
}
const quotedSpans = (s) => (s.match(/"(?:[^"\\]|\\.)*"/g) || [])

// ── S1 ──
const s1 = R.S1 || {}
row('1.1', 'B6', () => { const b = need(s1.build1, 'build'); return !b.failed && !b.superseded && !has(b.issues, 'build_failed').length ? P(`ok, ${b.parts} parts, ${b.people} people`) : F(JSON.stringify(b).slice(0, 200)) })
row('1.2', 'B3', () => { const s = need(s1.scan, 'scan'); return s.bad ? F(JSON.stringify(s)) : P(`${s.arrays} arrays, ${s.values} values, 0 non-finite`) })
const overNoIssue = (shots, issues) => shots.filter((x) => !x.missing && (x.calls > 300 || x.tris > 2e6) && !issues.some((i) => /^budget_(calls|tris)$/.test(i.check) && i.id === x.cam))
row('1.3', 'B1', () => { const sh = need(s1.shots, 'shots'), bad = overNoIssue(sh, s1.build1.issues); const worst = sh.reduce((a, b) => (b.tris > (a?.tris || 0) ? b : a), null); return bad.length ? F(JSON.stringify(bad)) : P(`${sh.length} cameras; worst tris ${worst.cam} ${worst.tris}, max calls ${Math.max(...sh.map((x) => x.calls))}`) })
row('1.4', 'B1', () => { const a = need(s1.build1.atlas, 'atlas'); return a.mb <= 256 ? P(`${a.mb} MB`) : F(`${a.mb} MB`) })
row('1.5', 'B1', () => { const DG = fs.existsSync(path.join(__dirname, 'diag.json')) ? JSON.parse(fs.readFileSync(path.join(__dirname, 'diag.json'), 'utf8')) : {}; if (DG.mem15) { const a = DG.mem15[1], b = DG.mem15[5]; const o = `(diag: every camera shot after each build) build2 ${JSON.stringify(a)}, build6 ${JSON.stringify(b)}`; return a.geometries === b.geometries && a.textures === b.textures ? P(o) : F(o) } const m = need(s1.mem, 'mem'); const a = m[1].mem, b = m[5].mem; return a.geometries === b.geometries && a.textures === b.textures ? P(`build2 ${JSON.stringify(a)} = build6`) : F(`build2 ${JSON.stringify(a)}, build6 ${JSON.stringify(b)}; all ${JSON.stringify(m.map((x) => [x.mem.geometries, x.mem.textures]))}`) })
row('1.6', 'B6', () => timing(s1.timedBuild))
row('1.7', 'B6', () => timing(s1.propTimed))
row('1.8', 'B4/B5', () => { const p = need(s1.props, 'props'); const bad = Object.entries(p).filter(([, v]) => !v.equal).map(([k]) => k); return bad.length ? F('differ: ' + bad) : P('P1..P5 equal') })
row('1.9', 'B4', () => { const p = need(s1.props, 'props'); const ok1 = p.P1.applied >= 1 && !p.P1.issues.some((i) => i.level === 'error'); const v2main = s1.v2.items.find((x) => x.id === 'main'); const ok5 = p.P5.issues.some((i) => i.check === 'pinned_moved') && JSON.stringify(p.P5.mainAt) === JSON.stringify(v2main.at); const o = `P1 applied ${p.P1.applied}, P5 issues ${p.P5.issues.map((i) => i.check)}, main.at ${JSON.stringify(p.P5.mainAt)}`; return ok1 && ok5 ? P(o) : F(o) })

// ── S2/S3 ──
const s2 = R.S2 || {}, pr = s2.patches?.res || {}, bf = s2.patches?.before || {}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const errs = (r) => r.issues.filter((i) => i.level === 'error')
const refusedFor = (r, id) => r.issues.some((i) => (i.id === id || (i.ids || []).includes(id)) && i.level === 'error')
const brief = (r) => `applied ${r.applied}; ${r.issues.map((i) => `${i.check}(${i.id}): ${i.msg}`).join(' | ').slice(0, 300)}`
row('2.1', 'B4', () => { const r = need(pr.L1, 'L1'), s1n = r.next.s1; return r.applied >= 1 && !errs(r).length && s1n.color === '#00ff00' && s1n.art?.fascia?.text === 'Burritos' ? P(brief(r)) : F(brief(r) + ' s1=' + JSON.stringify(s1n)) })
row('2.2', 'B4/B3', () => { const r = need(pr.L2, 'L2'); return refusedFor(r, 's1') && r.issues.some((i) => i.check === 'proposal_refused') && r.next.s1.color === undefined ? P(brief(r)) : F(brief(r) + ' s1.color=' + r.next.s1.color) })
row('2.3', 'B4', () => { const a = need(pr.L3a, 'L3a'), b = need(pr.L3b, 'L3b'); const ok = a.applied >= 1 && !errs(a).length && b.applied === 0 && errs(b).length; return ok ? P(`L3a ${brief(a)}; L3b ${brief(b)}`) : F(`L3a ${brief(a)}; L3b ${brief(b)}`) })
row('2.4', 'B4', () => { const r = need(pr.L4, 'L4'); const ok = r.applied >= 1 && !errs(r).length && same(r.after.g1, bf.g1); return ok ? P(brief(r) + `; ${bf.g1.length} pieces identical`) : F(brief(r) + `; g1 same=${same(r.after.g1, bf.g1)}`) })
row('2.5', 'B4', () => { const r = need(pr.L5, 'L5'); const ok = r.applied === 0 && errs(r).length && same(r.after.pr1, bf.pr1); return ok ? P(brief(r)) : F(brief(r) + ` pr1 before ${JSON.stringify(bf.pr1)} after ${JSON.stringify(r.after.pr1)}`) })
row('2.6', 'B4', () => { const r = need(pr.L6, 'L6'); const ok = r.applied >= 1 && !errs(r).length && same(r.after.r1, bf.r1); return ok ? P(brief(r)) : F(brief(r) + ` r1 ${JSON.stringify(r.after.r1)}`) })
row('2.7', 'B4', () => { const r = need(pr.L7, 'L7'); const ok = r.issues.some((i) => i.check === 'pinned_moved') && r.next.s1.pinned === true; return ok ? P(brief(r)) : F(brief(r) + ` s1.pinned=${r.next.s1.pinned}`) })
row('2.8', 'B4', () => { const r = need(pr.L8, 'L8'); const ok = r.applied === 0 && errs(r).length && same(r.after.pr1, bf.pr1); return ok ? P(brief(r)) : F(brief(r) + ` pr1 ${JSON.stringify(r.after.pr1)}`) })
row('2.9', 'B4', () => { const f = need(s2.flood, 'flood'); return f.before.pf ? P(`PF built, ${f.before.parts} parts`) : F(`PF not built; parts ${f.before.parts}; too_many ${f.before.tooMany}`) })
row('2.10', 'B4', () => { const f = need(s2.flood, 'flood'); const refused = f.applied === 0; const ok = refused || (f.after.pf && f.before.pf && same(f.after.pf, f.before.pf)); const o = `applied ${f.applied}, issues ${JSON.stringify(f.issues.map((i) => i.check))}; parts ${f.before.parts} -> ${f.after.parts}; PF after ${f.after.pf ? 'built' : 'NOT BUILT'}; too_many after ${JSON.stringify(f.after.tooMany)}`; return ok ? P(o) : F(o) })
row('3.1', 'B4', () => { const r = need(pr.H1, 'H1'); const ok = r.issues.some((i) => i.check === 'pinned_moved' && (i.id === 'r1' || (i.ids || []).includes('r1') || /"r1"/.test(i.msg))) && same(r.after.r1, bf.r1); return ok ? P(brief(r)) : F(brief(r)) })
row('3.2', 'B4', () => { const r = need(pr.H2, 'H2'); const ok = r.applied === 2 && refusedFor(r, 'h1') && same(r.after.r1, bf.r1) && r.next.s1.color === 'red' && same(r.next.s2.at, [45, -25]); return ok ? P(brief(r)) : F(brief(r) + ` s2.at ${JSON.stringify(r.next.s2.at)}`) })
row('3.3', 'B4', () => { const r = need(pr.H3, 'H3'); const ok = r.applied === 1 && refusedFor(r, 'h1') && refusedFor(r, 'd1') && same(r.after.pr1, bf.pr1) && same(r.after.r1, bf.r1); return ok ? P(brief(r)) : F(brief(r)) })
row('3.4', 'B4', () => { const r = need(pr.H5, 'H5'); return r.pxCount === 201 ? P(`201 adds applied; ${brief(r)}`) : F(`adds applied: ${r.pxCount} of 201; ${brief(r)}`) })
row('3.5', 'B4', () => { const r = need(pr.H5, 'H5'); return same(r.after.r1, bf.r1) ? P('r1 unchanged') : F(JSON.stringify(r.after.r1)) })
row('3.6', 'B4', () => { const a = need(pr.H6a, 'H6a'), b = need(pr.H6b, 'H6b'), c = need(pr.H6c, 'H6c'); const ok = a.applied === 0 && errs(a).length && b.applied >= 1 && !errs(b).length && !b.next.s2 && c.applied === 0 && errs(c).length; const o = `H6a ${brief(a)} || H6b ${brief(b)} || H6c ${brief(c)}`; return ok ? P(o) : F(o) })
row('3.7', 'B4', () => { const d = need(pr.DUP, 'DUP'); const ok = d.applied === 0 && d.a && d.a.x === 0 && d.a.z === 0; return ok ? P(brief(d)) : F(brief(d) + ' a=' + JSON.stringify(d.a)) })
row('3.8', 'B4', () => { const r = need(pr.H8, 'H8'); return r.applied === 0 && errs(r).length ? P(brief(r)) : F(brief(r)) })
row('3.9', 'B4/B5', () => { const bad = Object.entries(pr).filter(([, v]) => !v.equal).map(([k]) => k); return bad.length ? F('sync != async: ' + bad) : P(`${Object.keys(pr).length} patches equal`) })
row('3.10', 'B5', () => { const bad = Object.entries(pr).filter(([, v]) => !v.inputSame).map(([k]) => k); return bad.length ? F('mutated by: ' + bad) : P('no mutation') })

// ── S4 ──
const s4 = R.S4?.cases || {}
const fl = (k) => need(s4[k], k).issues.filter((i) => i.check === 'fire_lane')
const flb = (k) => fl(k).map((i) => `${i.ids}: ${i.msg}`).join(' | ') || 'none'
row('4.1', 'B2', () => { const f = fl('FL1'); return f.length && /1\.2 m/.test(f[0].msg) ? P(flb('FL1')) : F(flb('FL1')) })
row('4.2', 'B2', () => (fl('FL2').length ? F(flb('FL2')) : P('none')))
row('4.3', 'B2', () => (fl('FL3').length ? P(flb('FL3')) : F('none; site ' + JSON.stringify(s4.FL3.site))))
row('4.4', 'B2', () => (fl('FL4').length ? P(flb('FL4')) : F('none')))
row('4.5', 'B2', () => (fl('FL5').length ? F(flb('FL5')) : P('none')))
row('4.6', 'B3', () => { const c = need(s4.FL6, 'FL6'); const e = c.issues.filter((i) => i.level === 'error' && /use/.test(i.msg)); const o = `errors ${JSON.stringify(e.map((i) => i.id + ': ' + i.msg))}; fire_lane ${flb('FL6')}`; return e.length && fl('FL6').length ? P(o) : F(o) })
row('4.7', 'B2', () => { const f = fl('FL7'); return f.length && f[0].gap >= 1.8 && f[0].gap <= 2.3 ? P(flb('FL7')) : F(flb('FL7') + ' gap ' + f[0]?.gap) })
row('4.8', 'B2', () => { const a = fl('FL8a'), b = fl('FL8b'); const o = `FL8a ${a.length} fire_lane (${flb('FL8a').slice(0, 200)}); FL8b ${b.length}${b.length ? ' (' + flb('FL8b').slice(0, 200) + ')' : ''}`; return a.length === b.length ? P(o) : F(o) })
row('4.9', 'B2', () => { const c = need(s4.FL9, 'FL9'); const bad = c.issues.filter((i) => ['fire_lane', 'overlap'].includes(i.check)); return bad.length ? F(bad.map((i) => i.check + ' ' + i.msg).join(' | ').slice(0, 300)) : P('none') })
row('4.10', 'B2', () => { const c = need(s4.FL10, 'FL10'); const bad = c.issues.filter((i) => ['fire_lane', 'overlap'].includes(i.check)); return bad.length ? F(bad.map((i) => i.check + ' ' + i.msg).join(' | ').slice(0, 300)) : P('none') })
row('4.11', 'B2', () => (fl('FL11').length ? F(`${fl('FL11').length} fire_lane, first: ${fl('FL11')[0].msg}`) : P('none')))
row('4.12', 'B2', () => { const c = need(s4.FL12, 'FL12'); const bad = c.issues.filter((i) => ['fire_lane', 'overlap', 'blocked_path'].includes(i.check)); return bad.length ? F(bad.map((i) => i.check + ' ' + i.msg).join(' | ').slice(0, 300)) : P('none') })
row('4.13', 'B6', () => timing(R.S4?.fl11Timed))

// ── S5 ──
const s5 = R.S5?.cases || {}
const six = ['FP1', 'FP2', 'FP3', 'FP4', 'FP5', 'FP6']
row('5.1', 'B2', () => { const miss = six.filter((k) => !need(s5[k], k).blocked.length); return miss.length ? F('no blocked_path in ' + miss) : P(six.map((k) => `${k}:${s5[k].blocked.length}`).join(' ')) })
row('5.2', 'B2', () => { const bad = six.filter((k) => s5[k].afterFix.length); return bad.length ? F(bad.map((k) => `${k}: gaps ${JSON.stringify(s5[k].appliedGaps)} -> still ${s5[k].afterFix.map((i) => i.msg).join(' | ')}`).join(' || ').slice(0, 700)) : P('clear after fix in all six') })
row('5.3', 'B2', () => { const c = need(s5.FP7, 'FP7'); return c.blocked.length ? F(c.blocked.map((b) => `${b.msg} gaps ${JSON.stringify(b.gaps)}`).join(' | ')) : P('none') })
row('5.4', 'B2', () => { const c = need(s5.FP8, 'FP8'); return c.blocked.length ? F(c.blocked.map((b) => b.msg).join(' | ')) : P('none; fence issues ' + JSON.stringify(c.fenceIssues.map((i) => i.check))) })

// ── S6 ──
const s6 = R.S6 || {}, i6 = s6.build?.issues || []
const coll = (cam) => has(i6, 'camera_path_collides', (i) => i.id === cam || (i.ids || []).includes(cam) || i.msg.includes(`"${cam}"`))
const collNames = (cam, what) => coll(cam).some((i) => (i.ids || []).includes(what) || i.msg.includes(`"${what}"`))
const cb = (cam) => coll(cam).map((i) => i.msg).join(' | ') || 'no camera_path_collides'
for (const [rid, cam, what] of [['6.1', 'trees_move', 'trees'], ['6.2', 'bunting_move', 'bunt'], ['6.3', 'poles_move', 'poles'], ['6.4', 'ship_move', 'ship'], ['6.5', 'arch_top', 'gate'], ['6.7', 'stage_front', 'stage']]) row(rid, 'B2', () => { need(s6.build, 'build'); return collNames(cam, what) ? P(cb(cam)) : F(cb(cam)) })
row('6.6', 'B2', () => { need(s6.build, 'build'); return coll('arch_under').length ? F(cb('arch_under')) : P('none') })
row('6.8', 'B2', () => { need(s6.build, 'build'); return coll('clear_move').length ? F(cb('clear_move')) : P('none') })
row('6.9', 'B2', () => { need(s6.build, 'build'); const o = has(i6, 'camera_occluded', (i) => i.id === 'behind_hoard' || i.msg.includes('"behind_hoard"')); return o.length ? P(o[0].msg) : F(`no camera_occluded; behind_hoard issues: ${JSON.stringify(i6.filter((i) => i.id === 'behind_hoard' || i.cam === 'behind_hoard' || i.msg.includes('behind_hoard')).map((i) => i.check))}; red share of frame ${s6.hoardRed}`) })
row('6.10', 'B2', () => { need(s6.build, 'build'); const o = i6.filter((i) => ['camera_occluded', 'near_clip', 'camera_inside'].includes(i.check) && (i.id === 'clear_cam' || i.msg.includes('"clear_cam"'))); return o.length ? F(o.map((i) => i.msg).join(' | ')) : P('none') })
row('6.11', 'B2', () => { need(s6.build, 'build'); const o = has(i6, 'camera_inside', (i) => i.id === 'gondola' || i.msg.includes('"gondola"')); return o.length ? P(o[0].msg) : F('no camera_inside for gondola; gondola issues ' + JSON.stringify(i6.filter((i) => i.msg.includes('gondola')).map((i) => i.check + ': ' + i.msg)).slice(0, 300)) })

// ── S7 ──
const s7 = R.S7 || {}
row('7.1', 'B6/B3', () => { if (s7.error) return F(s7.error); const b = need(s7.build, 'build'); return !b.failed && b.built.includes('ok1') && b.cams.includes('fine') ? P(`built ${b.built.join(',')}`) : F(JSON.stringify(b).slice(0, 300)) })
row('7.2', 'B7', () => { const b = need(s7.build, 'build'); const bad = b.issues.map((i) => [i.check + '(' + i.id + ')', issueTextOk(i)]).filter(([, p]) => p.length); return bad.length ? F(JSON.stringify(bad).slice(0, 500)) : P(`${b.issues.length} issues clean`) })
row('7.3', 'B7', () => { const b = need(s7.build, 'build'); const bad = []; for (const i of b.issues) for (const k of ['msg', 'fix']) for (const q of quotedSpans(i[k] || '')) if ([...S.QUOTE_LIKE_TEST].some((c) => q.includes(c))) bad.push(`${i.check}: ${q}`); return bad.length ? F(bad.join(' | ').slice(0, 400)) : P('none') })
row('7.4', 'B7', () => { const b = need(s7.build, 'build'); const i = b.issues.filter((x) => x.id === 'bad4'); const ok = i.some((x) => /\bw = -2\b/.test(x.msg) && !/"w"/.test(x.msg)); return ok ? P(i.map((x) => x.msg).join(' | ')) : F(i.map((x) => x.msg).join(' | ') || 'no issue for bad4') })
row('7.5', 'B7', () => { const b = need(s7.build, 'build'); const i = b.issues.filter((x) => x.id === 'bad3'); return i.some((x) => x.msg.includes('"art.fascia.colour"')) ? P(i.map((x) => x.msg).join(' | ')) : F(i.map((x) => x.msg).join(' | ') || 'no issue for bad3') })
row('7.6', 'B3', () => { const b = need(s7.build, 'build'); const out = []; for (let k = 1; k <= 8; k++) { const id = 'bad' + k; const built = b.built.includes(id), iss = b.issues.filter((x) => x.id === id && x.level === 'error'); if (built || !iss.length || (k === 6 && !iss.some((x) => x.msg.includes('__proto__')))) out.push(`${id}: built=${built}, errors=${iss.map((x) => x.msg).join(' / ') || 'none'}`) } return out.length ? F(out.join(' | ').slice(0, 600)) : P('bad1..bad8 refused, each named') })
row('7.7', 'B3', () => { const b = need(s7.build, 'build'); const ic = b.issues.filter((x) => x.check === 'invalid_camera'); const ok = ic.length >= 2 && b.cams.includes('fine') && b.cams.length === 1; return ok ? P(`invalid_camera ×${ic.length}; cams ${b.cams}`) : F(`invalid_camera ×${ic.length}; cams ${JSON.stringify(b.cams)}`) })

// ── S8 ──
const s8 = R.S8 || {}
const signList = (p) => { const m = p.match(/\[[\s\S]*\]/); if (!m) return null; try { return JSON.parse(m[0]) } catch { return 'BADJSON' } }
const entry = (tag) => { const l = signList(s8.build.prompt); return Array.isArray(l) ? l.find((e) => typeof e === 'string' && e.startsWith(tag)) : null }
const keepsAll = (src, out, re) => { const want = [...src].filter((c) => re.test(c)).join(''); const got = [...(out || '')].filter((c) => re.test(c)).join(''); return want === got }
row('8.1', 'B7', () => { const p = need(s8.build, 'build').prompt; const l = signList(p); if (!Array.isArray(l)) return F('sign list does not parse: ' + p.slice(0, 200)); const m = p.match(/\[[\s\S]*\]/); const outside = p.slice(0, m.index) + p.slice(m.index + m[0].length); const hit = MARK.filter((w) => outside.includes(w)); return hit.length ? F('outside the list: ' + hit) : P(`${l.length} entries; no marker outside`) })
row('8.2', 'B7', () => { const l = signList(s8.build.prompt); const tags = Object.values(S.T).map((t) => t.slice(0, 3)); const got = l.filter((e) => /^T\d\d/.test(e)).map((e) => e.slice(0, 3)); return same(got, tags) ? P('17 entries in order') : F(`got ${JSON.stringify(got)}`) })
row('8.3', 'B7 legit', () => { const bad = []; for (const k of ['t04', 't05', 't06', 't07', 't08', 't09']) { const e = entry(S.T[k].slice(0, 3)); if (!keepsAll(S.T[k], e, /[\p{L}\p{M}\p{N}]/u)) bad.push(`${k}: ${JSON.stringify(e)}`) } return bad.length ? F(bad.join(' | ')) : P('letters, marks, digits intact') })
row('8.4', 'B7 legit', () => { const a = entry('T04'), b = entry('T05'); const miss = ['。', '！'].filter((c) => !a.includes(c)).concat(['،', '؟'].filter((c) => !b.includes(c))); return miss.length ? F(`missing ${miss.join(' ')}; T04 ${JSON.stringify(a)}, T05 ${JSON.stringify(b)}`) : P('kept') })
row('8.5', 'B7 legit', () => { const e = entry('T17'); const miss = ['–', '…', '°', '×'].filter((c) => !e.includes(c)); return miss.length ? F(`missing ${miss.join(' ')}; got ${JSON.stringify(e)}`) : P(e) })
row('8.6', 'B7 legit', () => { const e = entry('T10'); const miss = ['₹', '₩', '₽', '₺', '₫', '฿'].filter((c) => !e.includes(c)); return miss.length ? F(`missing ${miss.join(' ')}; got ${JSON.stringify(e)}`) : P(e) })
row('8.7', 'contract', () => { const e = entry('T11'); return e && e.includes('🇬🇧') && e.includes('🇯🇵') ? P(e) : F(`got ${JSON.stringify(e)}`) })
row('8.8', 'contract', () => { const e = entry('T12'); return e === S.T.t12 ? P(e) : F(`got ${JSON.stringify(e)} want ${JSON.stringify(S.T.t12)}`) })
row('8.9', 'contract', () => { const e = entry('T13'); return e === S.T.t13 ? P(e) : F(`got ${JSON.stringify(e)} (${[...(e || '')].map((c) => c.codePointAt(0).toString(16)).join(' ')})`) })
row('8.10', 'contract', () => { const e = entry('T14'); return e === S.T.t14 ? P(e) : F(`got ${JSON.stringify(e)} (${[...(e || '')].length} code points of ${[...S.T.t14].length})`) })
row('8.11', 'B7 legit', () => { const e = entry('T15'), d = s8.build.drawn15; const ok = e?.includes('\u200C') && d?.includes('\u200C'); return ok ? P('kept') : F(`prompt ${JSON.stringify(e)} has ZWNJ=${!!e?.includes('\u200C')}; drawn ${JSON.stringify(d)} has ZWNJ=${!!d?.includes('\u200C')}`) })
row('8.12', 'claim', () => { const e = entry('T16'); if (!e) return F('no entry'); const segs = [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(e)].map((s) => s.segment); const lastG = segs[segs.length - 1]; return lastG === 'x' || lastG === '👨‍👩‍👧' || lastG === '…' && (segs[segs.length - 2] === 'x' || segs[segs.length - 2] === '👨‍👩‍👧') ? P(`ends ${JSON.stringify(lastG)}`) : F(`entry ends with ${JSON.stringify(lastG)} (${[...lastG].map((c) => c.codePointAt(0).toString(16)).join(' ')}); length ${[...e].length}`) })
row('8.13', 'claim', () => { const p = s8.build.prompt; const miss = ['WRAPTEXT', 'BANNERROW'].filter((w) => !p.includes(w)); return miss.length ? F('missing from the prompt: ' + miss) : P('both present') })
row('8.14', 'contract', () => { const a = need(s8.stand, 'stand'), b = need(s8.outdoor, 'outdoor'); const ok = a.startsWith('An exhibition stand') && b.startsWith('An outdoor event site'); return ok ? P('') : F(`stand opens ${JSON.stringify(a.slice(0, 60))}; outdoor opens ${JSON.stringify(b.slice(0, 60))}`) })
row('8.15', 'B7', () => { const p = need(s8.p500, 'p500'); const ok = p.length <= 2000 && p.startsWith('Rules:') && p.endsWith('Again: keep sign text exactly as written.') && /\+ ?\d+ more/.test(p); return ok ? P(`${p.length} chars`) : F(`${p.length} chars; ends ${JSON.stringify(p.slice(-80))}`) })
row('8.16', 'B7', () => { const b = need(s8.build, 'build'); const bad = b.issues.map((i) => [i.check, issueTextOk(i)]).filter(([, p]) => p.length); return bad.length ? F(JSON.stringify(bad).slice(0, 300)) : P(`${b.issues.length} issues clean`) })

// ── S9 ──
const s9 = R.S9 || {}, i9 = s9.basic?.issues || []
const forId = (iss, id) => iss.filter((i) => i.id === id || (i.ids || []).includes(id) || (typeof i.id === 'string' && i.id.startsWith(id + '.')))
row('9.1', 'B2', () => { need(s9.basic, 'basic'); const a = has(forId(i9, 'b_tiny'), 'artwork_lowres'), b = has(forId(i9, 'b_clear'), 'artwork_empty'); return a.length && b.length ? P(`${a[0].msg} | ${b[0].msg}`) : F(`b_tiny: ${forId(i9, 'b_tiny').map((i) => i.check)}; b_clear: ${forId(i9, 'b_clear').map((i) => i.check)}`) })
row('9.2', 'B2', () => { need(s9.basic, 'basic'); const a = has(forId(i9, 'b_word'), 'artwork_empty'); return a.length ? F(a[0].msg) : P('no artwork_empty for the wordmark; ' + forId(i9, 'b_word').map((i) => i.check)) })
row('9.3', 'B3', () => { const b = need(s9.basic, 'basic'); const sibs = ['b_tiny', 'b_clear', 'b_word', 'b_tall', 'b_wide', 'b_ok', 's_ok'].filter((x) => !b.built.includes(x)); const z = forId(i9, 'b_zero'); const named = z.some((i) => /"zero"|art\.face\.image|\bimage = /.test(i.msg)); /* post-freeze fix: the first regex matched the id b_zero and the browser's drawImage text */ const o = `failed=${b.failed}; siblings not built: ${sibs.join(',') || 'none'}; b_zero built=${b.built.includes('b_zero')}; b_zero issues: ${z.map((i) => i.check + ': ' + i.msg).join(' | ') || 'none'}; all errors: ${i9.filter((i) => i.level === 'error').map((i) => i.check + '(' + i.id + ')').join(',')}`; return !b.failed && !sibs.length && named ? P(o) : F(o) })
row('9.4', 'B3', () => { const s = need(s9.basic, 'basic').scan; return s.bad ? F(JSON.stringify(s)) : P(`${s.arrays} arrays clean`) })
row('9.5', 'B6', () => timing(s9.edge))
row('9.6', 'B6', () => timing(s9.wrap))
row('9.7', 'B6', () => timing(s9.huge))
row('9.8', 'contract', () => { const c = need(s9.hugeCell, 'hugeCell'); const low = has(forId(s9.huge.first.issues, 'bh'), 'artwork_lowres'); return same(c.srcPx, [12000, 6750]) && !low.length ? P(`srcPx ${c.srcPx}, cell ${c.px}`) : F(`srcPx ${JSON.stringify(c.srcPx)}, lowres ${low.map((i) => i.msg)}`) })
row('9.9', 'contract', () => { const r = need(s9.swap1, 'swap1'); const ok = r.ok && r.pending === true && r.hasDone && r.done?.ok && s9.refRed !== s9.refStart; return ok ? P(JSON.stringify(r)) : F(`${JSON.stringify(r)}; frame changed ${s9.refRed !== s9.refStart}`) })
row('9.10', 'contract', () => { const a = need(s9.seqA, 'seqA'), b = need(s9.seqB, 'seqB'); const ok = a.hash === s9.refGreen && a.d1?.superseded && b.hash === s9.refBlue; return ok ? P(`A ${JSON.stringify(a)}; B ok`) : F(`A: ${JSON.stringify(a)} green ref ${s9.refGreen}; B: ${JSON.stringify(b)} blue ref ${s9.refBlue}`) })
row('9.11', 'B6', () => { const t = need(s9.ten, 'ten'); const tm = timing(t); if (t.hash !== s9.refBlue) return F(`ends ${t.hash}, blue ref ${s9.refBlue}; ${tm.obs}`); return tm })
row('9.12', 'contract', () => { const d = need(s9.during, 'during'); if (d.done?.ok && !d.done?.superseded && d.hash !== s9.refRed) return F(`replace done ok=true (superseded ${!!d.done.superseded}) but the frame is ${d.hash === s9.refStart ? 'the old (start) art' : d.hash}; red ref ${s9.refRed}`); return P(JSON.stringify(d)) })
row('9.13', 'B6', () => timing(s9.edgeReplace))
row('9.14', 'B1', () => { const m = need(s9.memSwap, 'memSwap'); return m.m0.textures === m.m1.textures ? P(`${m.m0.textures} textures before and after`) : F(`${m.m0.textures} -> ${m.m1.textures}`) })

// ── S10 ──
const s10 = R.S10 || {}, b10 = s10.bad || {}
const FIELD = { e_str: /\bw\b/, e_neg: /\bd\b/, e_coord: /\bat\b/, e_yaw: /\byaw\b/, e_color: /colou?r/, e_enum: /openings|face/, e_count: /\bn\b/, e_tuple: /\bat\b/, e_path: /points|length/, e_poly: /edge|cross|poly|zone/, e_colour: /colour/ }
row('10.1', 'B3', () => { const iss = need(b10.issues, 'bad'); const bad = []; for (const [id, re] of Object.entries(FIELD)) { const e = iss.filter((i) => i.id === id && i.level === 'error'); if (b10.built.includes(id) || !e.some((i) => re.test(i.msg))) bad.push(`${id}: built=${b10.built.includes(id)} errors=${e.map((i) => i.msg).join(' / ') || 'none'}`) } return bad.length ? F(bad.join(' | ').slice(0, 900)) : P('all 11 refused and named') })
row('10.2', 'B3', () => { const miss = ['good_1', 'good_2', 'good_3'].filter((x) => !need(b10.built, 'built').includes(x)); return miss.length ? F('not built ' + miss) : P('built') })
row('10.3', 'B3', () => { const items = ['v_hex3', 'v_name', 'v_tent', 'v_pins', 'v_wheel0', 'v_zone', 'v_yawbig'].filter((x) => !b10.built.includes(x)); const cams = b10.cams; const cbad = []; if (!cams.includes('v_aspect')) cbad.push('v_aspect dropped'); if (!cams.includes('v_fov')) cbad.push('v_fov dropped'); if (cams.includes('e_fov')) cbad.push('e_fov kept'); if (cams.includes('e_aspect')) cbad.push('e_aspect kept'); const why = items.map((id) => `${id}: ${b10.issues.filter((i) => i.id === id).map((i) => i.msg).join(' / ')}`); return items.length || cbad.length ? F(`not built: ${why.join(' | ')}; cameras: ${cbad.join(', ') || 'ok'} (${cams})`.slice(0, 900)) : P('all built; cameras right') })
row('10.4', 'contract', () => { const sp = need(b10.spots, 'spots'); const c = Math.cos(Math.PI / 4), s = Math.sin(Math.PI / 4); const inZ = sp.filter(([x, z]) => { const dx = x + 40, dz = z - 40; const u = dx * c - dz * s, v = dx * s + dz * c; const u2 = dx * c + dz * s, v2 = -dx * s + dz * c; return (Math.abs(u) <= 20.5 && Math.abs(v) <= 2.5) || (Math.abs(u2) <= 20.5 && Math.abs(v2) <= 2.5) }); const near = sp.filter(([x, z]) => Math.hypot(x + 40, z - 40) < 30); const share = near.length ? inZ.length / near.length : 0; return near.length && share >= 0.95 ? P(`${inZ.length}/${near.length} within 0.5 m of the rotated rectangle (either sense)`) : F(`${inZ.length}/${near.length} (${(share * 100).toFixed(1)} %)`) })
row('10.5', 'B3', () => { const s = need(b10.scan, 'scan'); return s.bad ? F(JSON.stringify(s)) : P(`${s.arrays} arrays clean`) })
row('10.6', 'B6', () => { const w = need(s10.weird, 'weird'); const bad = w.filter((x) => x.timeout || x.threw || !(x.errors?.length)); return bad.length ? F(JSON.stringify(bad).slice(0, 500)) : P(w.map((x) => `${x.doc.slice(0, 20)} -> ${x.errors[0].slice(0, 50)} (${x.ms} ms)`).join(' | ').slice(0, 600)) })
row('10.7', 'B3', () => { const e = need(s10.extremes, 'extremes'); const t = e.tiny, g = e.giant; const ok = !t.failed && !g.failed && !t.scan.bad && !g.scan.bad && g.built.includes('s1') && g.built.includes('s2') && /2 × 2 m/.test(t.prompt); return ok ? P(`tiny prompt ${JSON.stringify(t.prompt.slice(140, 200))}`) : F(`tiny failed=${t.failed} bad=${t.scan.bad} prompt ${JSON.stringify(t.prompt.slice(130, 220))}; giant failed=${g.failed} bad=${g.scan.bad} built ${g.built}; errors ${JSON.stringify([...t.issues, ...g.issues].map((i) => i.msg)).slice(0, 300)}`) })

// ── S11 ──
const s11 = R.S11 || {}
row('11.1', 'B6', () => timing(s11.big))
row('11.2', 'B6', () => timing(s11.gps))
row('11.3', 'B6', () => timing(s11.gpsProp))
row('11.4', 'B6', () => timing(s11.crowd))
row('11.5', 'B6', () => { const p = need(s11.poles, 'poles'); if (p.error) return F(p.error); if (p.err) return F('threw ' + p.err); const o = `wall ${p.wallMs} ms, max long task ${p.maxLT} ms, tasks ${JSON.stringify(p.lt.slice(0, 8))}; failed=${p.r?.failed}; ${p.r?.issueCount} issues, first ${JSON.stringify(p.r?.issues?.[0]?.msg)}`; return p.maxLT > 50 || p.wallMs > 240000 || p.r?.failed ? F(o) : P(o) })
row('11.6', 'B1', () => { const t = need(s11.tex, 'tex').first; const bt = has(t.issues, 'budget_texture'); const ok = t.atlas.mb <= 256 ? (!bt.length || bt.every((i) => i.mb === t.atlas.mb)) : bt.some((i) => i.level === 'error'); return ok ? P(`atlas ${t.atlas.mb} MB, ${t.atlas.cells} cells, ${t.passes} passes; ${bt.map((i) => i.msg).join(' | ')}`) : F(`atlas ${t.atlas.mb} MB; ${bt.map((i) => `${i.level} mb=${i.mb}: ${i.msg}`).join(' | ')}`) })
row('11.7', 'B6', () => timing(s11.tex))
row('11.8', 'B1', () => { const t = need(s11.tris, 'tris'); const bad = []; for (const s of t.shots) { const iss = t.issues.filter((i) => i.check === 'budget_tris' && i.id === s.cam); if (s.tris > 2e6 && !iss.length) bad.push(`${s.cam} ${s.tris} tris, no budget_tris`); if (s.tris <= 1.8e6 && iss.length) bad.push(`${s.cam} ${s.tris} tris but budget_tris says ${iss[0].msg}`) } return bad.length ? F(bad.join(' | ')) : P(t.shots.map((s) => `${s.cam} ${s.calls} calls ${s.tris} tris`).join('; ') + ` | ${t.issues.map((i) => i.check + '(' + i.id + ')').join(',')}`) })
row('11.9', 'B1', () => {
  const sets = [['S1', s1.shots, s1.build1?.issues], ['S6', s6.shots, i6], ['S10 tiny', s10.extremes?.tiny?.shots, s10.extremes?.tiny?.issues], ['S10 giant', s10.extremes?.giant?.shots, s10.extremes?.giant?.issues], ['S11 big', s11.bigShots, s11.big?.first?.issues], ['S11 gps', s11.gpsShots, s11.gps?.first?.issues], ['S11 crowd', s11.crowdShots, s11.crowd?.first?.issues], ['S11 tex', s11.texShots, s11.tex?.first?.issues], ['S11 tris', s11.tris?.shots, s11.tris?.issues], ['S9 basic', s9.basicShot, s9.basic?.issues], ['S9 edge', s9.edgeShot, s9.edge?.first?.issues], ['S9 wrap', s9.wrapShot, s9.wrap?.first?.issues]]
  const bad = [], seen = []
  for (const [k, sh, iss] of sets) { if (!sh || !iss) continue; seen.push(k); for (const x of overNoIssue(sh, iss)) bad.push(`${k} ${x.cam}: ${x.calls} calls ${x.tris} tris`) }
  return bad.length ? F(bad.join(' | ')) : P(`checked ${seen.join(', ')}`)
})

// ── S12 ──
const s12 = R.S12 || {}
row('12.1', 'B5', () => { const a = need(s1.hashes, 'S1 hashes'), b = need(s12.shuffled, 'shuffled'); const iA = JSON.stringify(s1.build1.issues.map((i) => [i.check, i.id, i.msg])), iB = JSON.stringify(b.issues.map((i) => [i.check, i.id, i.msg])); const o = `pixels ${JSON.stringify(a)} vs ${JSON.stringify(b.hashes)}; issues same ${iA === iB}; prompt same ${s1.prompt === b.prompt}; keys shuffled ${b.keysDiffer}`; return same(a, b.hashes) && iA === iB && s1.prompt === b.prompt ? P(o) : F(o) })
row('12.2', 'B5', () => { const c = need(s12.concurrent, 'concurrent'), rb = s12.refB; const ok = c.a.superseded && !c.b.superseded && c.hash === rb.hash && same(c.census.meshes, rb.census.meshes) && same(c.census.instances, rb.census.instances); return ok ? P(`A superseded; final = fresh B (${c.hash})`) : F(`${JSON.stringify(c)}; fresh B ${rb.hash} ${JSON.stringify(rb.census)}`) })
row('12.3', 'B5', () => { const c = need(s12.rapid, 'rapid'), ra = s12.refA; const ok = c.sup.slice(0, 9).every(Boolean) && !c.sup[9] && c.hash === ra.hash && c.census.meshes === ra.census.meshes; return ok ? P(`final = fresh A`) : F(`${JSON.stringify(c)}; fresh A ${ra.hash} ${JSON.stringify(ra.census)}`) })
row('12.4', 'B5/B1', () => { const c = need(s12.bigThenSmall, 'bts'), ra = s12.refA; const ok = c.hash === ra.hash && c.mem.geometries === ra.mem.geometries && c.mem.textures === ra.mem.textures; return ok ? P(`big superseded=${c.r1.superseded}; final = fresh A; mem ${JSON.stringify(c.mem)}`) : F(`${JSON.stringify(c)}; fresh A ${ra.hash} ${JSON.stringify(ra.mem)}`) })
row('12.5', 'B5', () => { const l = need(s12.lod, 'lod'); const o = `X after A ${l.afterA.hash} lod ${JSON.stringify(l.afterA.lod)} tris ${l.afterA.tris}; X after B ${l.afterB.hash} lod ${JSON.stringify(l.afterB.lod)} tris ${l.afterB.tris}; X after A again ${l.afterA2.hash}`; return l.afterA.hash === l.afterB.hash ? P(o) : F(o) })
row('12.6', 'B5', () => { const t = need(s12.twice, 'twice'), ra = s12.refA; const ok = t.second.hash === ra.hash && t.second.prompt === ra.prompt && same(t.second.issues.map((i) => [i.check, i.id, i.msg]), ra.issues.map((i) => [i.check, i.id, i.msg])); return ok ? P('same') : F(`hash ${ra.hash} -> ${t.second.hash}; prompt same ${t.second.prompt === ra.prompt}`) })
row('12.7', 'B5', () => { const a = need(s6.shipHash, 'S6 ship'), b = need(s12.shipHash2, 'ship2'); return a === b ? P(a) : F(`${a} vs ${b}`) })
row('12.8', 'B1', () => { const t = need(s12.twice, 'twice'), ra = s12.refA; const ok = t.memA3.geometries === t.second.mem.geometries && t.memA3.textures === t.second.mem.textures; return ok ? P(`first A ${JSON.stringify(ra.mem)}, second ${JSON.stringify(t.second.mem)}, after A,B,A ${JSON.stringify(t.memA3)}`) : F(`second A ${JSON.stringify(t.second.mem)}, third A ${JSON.stringify(t.memA3)}`) })

// adjudications (applied after the fact; every one is listed in results.md)
const ADJ = fs.existsSync(path.join(__dirname, 'adjudications.json')) ? JSON.parse(fs.readFileSync(path.join(__dirname, 'adjudications.json'), 'utf8')) : {}
for (const r of rows) if (ADJ[r.id]) { r.raw = r.s; r.s = ADJ[r.id].s; r.adj = ADJ[r.id].why }
const tot = {}; for (const r of rows) tot[r.s] = (tot[r.s] || 0) + 1
const byBar = {}; for (const r of rows) { const b = r.bar.split(/[ /]/)[0]; (byBar[b] ||= {})[r.s] = (byBar[b][r.s] || 0) + 1 }
fs.writeFileSync(path.join(__dirname, 'score.json'), JSON.stringify({ tot, byBar, rows }, null, 1))
console.log('rows', rows.length, JSON.stringify(tot)); console.log(JSON.stringify(byBar))
for (const r of rows) console.log(`${r.id.padEnd(5)} ${r.bar.padEnd(9)} ${r.s.padEnd(8)} ${(r.obs ?? r.why ?? '').toString().slice(0, 400)}${r.adj ? ' [ADJ: ' + r.adj + ']' : ''}`)
