// Scores results.json against the pre-registered rows in spec.md. Writes score.json and prints a table.
'use strict'
const fs = require('fs'), path = require('path')
const R = JSON.parse(fs.readFileSync(path.join(__dirname, 'results.json'), 'utf8'))
const SC = require('./scenarios.cjs')
const rows = []
const D = (k) => R[k]?.data
const row = (id, bar, pred, fn, note = '') => {
  let v, obs
  try { const r = fn(); if (r == null) { v = 'NOT RUN'; obs = 'no data' } else { v = r[0] ? 'PASS' : 'FAIL'; obs = r[1] } } catch (e) { v = 'NOT RUN'; obs = 'scoring error: ' + e.message }
  rows.push({ id, bar, pred, verdict: v, obs: typeof obs === 'string' ? obs : JSON.stringify(obs), note })
}
const iss = (b) => b?.r?.issues || []
const names = (i, x) => i.id === x || (i.ids || []).includes(x) || (i.msg || '').includes(x)
const GEO = ['overlap', 'blocked_path', 'fire_lane', 'out_of_site', 'entrance_blocked', 'camera_inside', 'camera_occluded', 'near_clip', 'camera_path_collides', 'crowd_density', 'rule_unsatisfiable', 'low_clearance', 'motion_envelope']
const warnp = (b) => iss(b).filter((i) => i.level === 'warn' || i.level === 'error')
const geoBad = (b) => warnp(b).filter((i) => i.level === 'error' || GEO.includes(i.check))
const short = (is) => is.map((i) => `${i.check}:${i.id}`).join(', ') || 'none'

// ── S1 ──
const s1 = D('S1')
if (s1) {
  row('R1.1', 'B2', 'P', () => { const e = iss(s1.base.b1).filter((i) => i.level === 'error'); return [e.length === 0, short(e)] })
  row('R1.2', 'B2', 'P', () => { const e = geoBad(s1.base.b1); return [e.length === 0, short(e)] })
  row('R1.3', 'B2', 'F?', () => { const set = (b) => warnp(b).map((i) => i.check + '|' + i.id).sort().join(','); return [set(s1.base.b1) === set(s1.rotated.b1), `base {${set(s1.base.b1)}} rotated {${set(s1.rotated.b1)}}`] })
  row('R1.4', 'B2', 'P', () => { const e = geoBad(s1.rotated.b1); return [e.length === 0, short(e)] })
  row('R1.5', 'B5', 'P', () => { const a = s1.base, b = s1.reversed; const ok = JSON.stringify(iss(a.b1)) === JSON.stringify(iss(b.b1)) && a.prompt === b.prompt && a.hash.aerial.hash === b.hash.aerial.hash && a.hash.gate_cam.hash === b.hash.gate_cam.hash; return [ok, `hashes ${a.hash.aerial.hash}/${b.hash.aerial.hash}, ${a.hash.gate_cam.hash}/${b.hash.gate_cam.hash}; prompt same ${a.prompt === b.prompt}; issues same ${JSON.stringify(iss(a.b1)) === JSON.stringify(iss(b.b1))}`] })
  row('R1.6', 'B5', 'P', () => { const a = s1.base; const ok = JSON.stringify(iss(a.b1)) === JSON.stringify(iss(a.b2)) && a.prompt === a.prompt2 && a.hash.aerial.hash === a.hash2.aerial.hash && a.hash.gate_cam.hash === a.hash2.gate_cam.hash; return [ok, `aerial ${a.hash.aerial.hash}/${a.hash2.aerial.hash}`] })
  row('R1.7', 'B5', 'P', () => [s1.base.hash.aerial.hash === s1.base2.hash.aerial.hash && s1.base.hash.gate_cam.hash === s1.base2.hash.gate_cam.hash, `${s1.base.hash.aerial.hash}/${s1.base2.hash.aerial.hash}`])
}
// ── S2 ──
const s2 = D('S2')
if (s2) {
  const fl = (k) => iss(s2[k].b).filter((i) => i.check === 'fire_lane')
  row('R2.1', 'B2', 'P', () => { const f = fl('a_aligned').find((i) => names(i, 'tA') && names(i, 'tB')); return [!!f && Math.abs(f.gap - 2) <= 0.05, f ? `gap ${f.gap}` : 'no fire_lane'] })
  row('R2.2', 'B2', 'F', () => { const f = fl('b_skew6').find((i) => names(i, 'tA') && names(i, 'tB')); return [!!f, f ? f.msg : `no fire_lane (issues: ${short(iss(s2.b_skew6.b))})`] })
  row('R2.3', 'B2', 'P', () => { const f = fl('c_rot30').find((i) => names(i, 'tA') && names(i, 'tB')); return [!!f && Math.abs(f.gap - 2) <= 0.05, f ? `gap ${f.gap}` : 'none'] })
  row('R2.4', 'B2', 'P', () => { const f = fl('d_curved').find((i) => i.id === 'cshops'); return [!!f, f ? f.msg : 'none'] })
  row('R2.5', 'B2', 'P', () => { const f = iss(s2.f_cross90.b).find((i) => i.check === 'blocked_path' && names(i, 'fx') && names(i, 'fp')); return [!!f, f?.msg || 'none'] })
  row('R2.6', 'B2', 'P', () => { const f = iss(s2.g_cross90_gap.b).find((i) => i.check === 'blocked_path' && names(i, 'fx')); return [!f, f?.msg || 'none'] })
  row('R2.7', 'B2', 'F', () => { const x = s2.h_cross30; if (!x.firstIssue) return [false, 'no first issue']; const f = iss(x.b2).find((i) => i.check === 'blocked_path' && names(i, 'fd')); return [!f, `fix applied ${JSON.stringify(x.fixApplied)} → ${f ? f.msg : 'clear'}`] })
  row('R2.8', 'B2', 'F', () => { const f = iss(s2.i_parallel.b).find((i) => names(i, 'fpar') && /runs across/.test(i.msg)); return [!f, f ? `${f.msg} | fix: ${f.fix}` : 'none'] })
  row('R2.9', 'B2', 'F', () => { const f = fl('j_expo'); return [f.length === 0, f.map((i) => i.msg).join(' | ') || 'none'] })
}
// ── S3 ──
const s3 = D('S3')
if (s3) {
  const I = iss(s3.b), cp = (n) => I.filter((i) => i.check === 'camera_path_collides' && i.id === n)
  row('R3.1', 'B2', 'P', () => { const f = I.find((i) => i.check === 'camera_inside' && i.id === 'under' && /under the ground/.test(i.msg)); return [!!f, f?.msg || 'none'] })
  row('R3.2', 'B2', 'P', () => { const f = cp('through_stage').find((i) => names(i, 'st')); return [!!f, f?.msg || 'none'] })
  row('R3.3', 'B2', 'P', () => { const f = cp('through_ride').find((i) => names(i, 'ship')); return [!!f, f?.msg || 'none'] })
  row('R3.4', 'B2', 'F', () => [cp('dip').length > 0, cp('dip').map((i) => i.msg).join(' | ') || 'no issue for dip (a key at y −0.5)'])
  row('R3.5', 'B2', 'F', () => { const f = cp('bunting_run').find((i) => names(i, 'bunt')); return [!!f, f?.msg || `none (bunting_run issues: ${cp('bunting_run').length})`] })
  row('R3.6', 'B2', 'F', () => [cp('tree_run').length > 0, cp('tree_run').map((i) => i.msg).join(' | ') || 'none'])
  row('R3.7', 'B2', 'F', () => { const f = cp('fence_run').find((i) => names(i, 'fz')); return [!!f, f?.msg || 'none'] })
  row('R3.8', 'B2', 'P', () => { const f = I.find((i) => i.check === 'camera_occluded' && i.id === 'ridecam' && names(i, 'ship')); return [!!f, f?.msg || 'none'] })
  row('R3.9', 'B3', 'F', () => { const f = I.find((i) => names(i, 'ghost')); return [!!f, f?.msg || `none; resolveCam resolves: ${s3.attached.ghost.resolves}`] })
  row('R3.10', 'B2', 'F', () => { const f = I.find((i) => names(i, 'gondlow')); return [!!f, f?.msg || `none; lowest camera y over 120 s: ${s3.attached.gondlow.minY} m`] })
  row('R3.11', 'B3', 'F', () => { const f = I.find((i) => names(i, 'zero')); return [!!f || s3.zero.posFinite, f?.msg || `no issue names zero; resolveCam → ${s3.zero.posFinite ? 'finite' : 'null/NaN'}; shoot → ${JSON.stringify(s3.zero.shoot)}; wheel0: ${I.find((i) => i.id === 'wheel0')?.msg}`] })
  row('R3.12', 'B3', 'F', () => { const f = I.find((i) => names(i, 'stallride')); return [!!f, f?.msg || `none; it rides a phantom wheel at kiosk (lowest y ${s3.attached.stallride.minY})`] })
}
// ── S4 ──
const s4 = D('S4')
if (s4) {
  const I = iss(s4.b), B = s4.built
  row('R4.1', 'B3', 'F', () => [B.f_ok, B.f_ok ? 'built' : I.find((i) => i.id === 'f_ok')?.msg])
  row('R4.2', 'B3', 'F', () => [B.c_hexstr, B.c_hexstr ? 'built' : I.find((i) => i.id === 'c_hexstr')?.msg])
  row('R4.3', 'B3', 'F', () => [B.c_named, B.c_named ? 'built' : I.find((i) => i.id === 'c_named')?.msg])
  row('R4.4', 'B3', 'F', () => [B['เวที'] && B['मंच'], [I.find((i) => i.id === 'เวที')?.msg, I.find((i) => i.id === 'मंच')?.msg].join(' | ')])
  row('R4.5', 'B3', 'P', () => { const f = I.find((i) => i.id === 'typo' && i.check === 'invalid_field' && /colour/.test(i.msg)); return [!!f && !B.typo, f?.msg || 'none'] })
  row('R4.6', 'B3', 'P', () => { const sib = ['face1', 'face2', 'col3', 'colnum', 'colsp', 'sp', 'loopp', 'tallshops']; const miss = sib.filter((x) => !B[x]); return [miss.length === 0, miss.length ? 'missing ' + miss.join(',') : 'all built'] })
  row('R4.7', 'B3', 'F', () => [B.op_doc, B.op_doc ? 'built' : I.find((i) => i.id === 'op_doc')?.msg])
  row('R4.8', 'B3', 'F', () => { const f = I.find((i) => (i.msg || '').includes('__proto__')); return [!!f && !B.protoitem, f ? f.msg : `no issue; protoitem built: ${B.protoitem} (own keys in the input: ${s4.protoHasOwn.join(',')})`] })
  row('R4.9', 'B3', 'F', () => { const f = I.find((i) => (names(i, 'stagee') || names(i, 'cz_badface')) && i.level !== 'info'); return [!!f, f?.msg || 'no issue'] })
  row('R4.10', 'B3', 'F', () => { const f = I.find((i) => names(i, 'tallshops') && /\bh\b/.test(i.msg)); return [s4.tallshop0h === 9 || !!f, `tallshops/0 h = ${s4.tallshop0h}; issue: ${f?.msg || 'none'}`] })
  row('R4.11', 'B3', 'P', () => { const f = I.find((i) => i.id === 'numstr'); return [!B.numstr && /write 12/.test(f?.msg || ''), f?.msg] })
  row('R4.12', 'B3', 'P', () => [B.col3 && B.colnum && B.colsp, JSON.stringify({ col3: B.col3, colnum: B.colnum, colsp: B.colsp })])
  row('R4.13', 'B3', 'P', () => { const f = I.find((i) => names(i, 'loopp')); return [!!s4.loopp && !f, JSON.stringify(s4.loopp) + (f ? ' issue ' + f.msg : '')] })
  row('R4.14', 'B3', 'P', () => [B.face1 && B.face2 && s4.yaw.face1 !== 0 && s4.yaw.face2 !== 0, JSON.stringify(s4.yaw)])
  row('R4.15', 'B3', 'F', () => { const z = s4.zyawSpots; if (!z) return null; const xs = z.x[1] - z.x[0], zs = z.z[1] - z.z[0]; return [xs <= 7, `x span ${xs.toFixed(1)} m, z span ${zs.toFixed(1)} m (want ≤ 7 × ≈ 40)`] })
  row('R4.16', 'B3', 'F', () => { const f = I.find((i) => names(i, '12345') || /speed/.test(i.msg || '')); return [!!f, f?.msg || 'no issue'] })
  row('R4.17', 'B3', 'P', () => { const a = I.find((i) => i.id === 'inf' && /at/.test(i.msg)), b = I.find((i) => i.id === 'nanw' && /\bw\b/.test(i.msg)); return [!!a && !!b && !B.inf && !B.nanw, [a?.msg, b?.msg].join(' | ')] })
}
// ── S5 ──
const s5 = D('S5')
if (s5) {
  const b = s5.base, pm = (x) => x.issues.some((i) => i.check === 'pinned_moved' || i.check === 'proposal_refused')
  const refused = (k, who) => () => { const x = b[k]; return [x.applied === 0 && pm(x) && !x.moved.includes(who), `applied ${x.applied}; ${x.issues.map((i) => i.msg).join(' | ')}; moved ${JSON.stringify(x.moved)}`] }
  row('R5.1', 'B4', 'P', refused('R5_1', 'P1')); row('R5.2', 'B4', 'P', refused('R5_2', 'P2')); row('R5.3', 'B4', 'P', refused('R5_3', 'R'))
  row('R5.4', 'B4', 'P', refused('R5_4', 'F')); row('R5.5', 'B4', 'P', refused('R5_5', 'P3')); row('R5.6', 'B4', 'P', refused('R5_6', 'G'))
  row('R5.7', 'B4', 'P', refused('R5_7', 'B')); row('R5.8', 'B4', 'P', refused('R5_8', 'R')); row('R5.9', 'B4', 'P', refused('R5_9', 'P2'))
  row('R5.10', 'B4', 'F', () => { const x = b.R5_10; return [x.applied === 1 && !x.issues.some((i) => i.check === 'pinned_moved'), `applied ${x.applied}; ${x.issues.map((i) => i.msg).join(' | ')}`] })
  row('R5.11', 'B4', 'P', () => [b.R5_11.applied === 1 && b.R5_11.moved.length === 0, `applied ${b.R5_11.applied}`])
  row('R5.12', 'B4', 'P', () => [b.R5_12.applied === 1 && b.R5_12.moved.length === 0, `applied ${b.R5_12.applied}`])
  row('R5.13', 'B4', 'F', () => [!b.R5_13.moved.includes('unnamed'), `applied ${b.R5_13.applied}; moved ${JSON.stringify(b.R5_13.moved)}; T3.w → ${b.R5_13.T3w}`])
  row('R5.14', 'B4', 'F', () => [!b.R5_14.moved.includes('L'), `applied ${b.R5_14.applied}; moved ${JSON.stringify(b.R5_14.moved)}; L.a → ${b.R5_14.La}`])
  row('R5.15', 'B4', 'P', () => { const c = s5.chain; const ok = c[0].applied === 1 && c[0].version === 1 && c[1].applied === 0 && c[1].issues.some((i) => i.check === 'pinned_moved') && c[1].moved.length === 0 && c[2].applied === 0 && c[2].issues.some((i) => i.check === 'stale_proposal'); return [ok, c.map((x) => `applied ${x.applied} v${x.version}`).join('; ')] })
  row('R5.16', 'B4', 'F', () => { const x = b.R5_16; return [x.applied >= 65 && !x.moved.includes('P2'), `applied ${x.applied}; recoloured ${x.recoloured}/65; ${x.issues.length} refusals, e.g. "${x.issues[0]?.msg}"`] })
  row('R5.17', 'B4', 'P', () => [b.R5_17.applied === 0 && b.R5_17.P1pinned === true, `applied ${b.R5_17.applied}; P1.pinned ${b.R5_17.P1pinned}`])
  row('R5.18', 'B4', 'P', () => [b.R5_18.applied === 0 && pm(b.R5_18), b.R5_18.issues.map((i) => i.msg).join(' | ')])
  row('R5.19', 'B6', 'F', () => [s5.v2.maxTask <= 50, `applyProposal on v2: ${s5.v2.ms} ms in one task (longest task ${s5.v2.maxTask} ms)`])
  row('R5.20', 'B4', 'P', () => { const v = s5.v2; const ok = v.applied === 9 && v.issues.length === 1 && v.issues[0].id === 'street' && v.moved.length === 0; return [ok, `applied ${v.applied}; refused ${v.issues.map((i) => i.id).join(',')}; ${v.ms} ms`] })
  row('R5.21', 'B4', 'P', () => { const all = [...Object.values(b), ...s5.chain]; const bad = all.filter((x) => !x.inputUnchanged); return [bad.length === 0, `${all.length} calls, ${bad.length} modified their input`] })
  row('R5.22', 'B4', 'P', () => { const ap = [b.R5_11, b.R5_12, s5.chain[0], ...(b.R5_16.applied ? [b.R5_16] : [])]; const bad = ap.filter((x) => x.moved.length); return [bad.length === 0, `${ap.length} applied results checked, ${bad.length} moved a pin`] })
}
// ── S6 ──
const s6 = D('S6')
if (s6) {
  const cl = s6.clean, same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  row('R6.1', 'B5', 'P', () => { const x = s6.R6_1; const ok = x.s[0].superseded && !x.s[1].superseded && !x.s[1].rejected && x.last === 'B' && same(x.census, cl.B.census) && x.hash === cl.B.hash; return [ok, `A ${JSON.stringify(x.s[0])} B ${JSON.stringify(x.s[1])} last ${x.last} census= ${same(x.census, cl.B.census)} hash ${x.hash}/${cl.B.hash}`] })
  row('R6.2', 'B5', 'P', () => { const x = s6.R6_2; const ok = x.last === 'A' && same(x.census, cl.A.census) && x.hash === cl.A.hash; return [ok, `last ${x.last} census= ${same(x.census, cl.A.census)} hash ${x.hash}/${cl.A.hash}; C ${JSON.stringify(x.s[0])}`] })
  row('R6.3', 'B5', 'P', () => { const bad = s6.R6_3.filter((x) => { if (x.timedOut) return true; const want = x.order[x.order.length - 1]; return x.last !== want || !same(x.census, cl[want].census) }); return [bad.length === 0, s6.R6_3.map((x) => x.timedOut ? `${x.d}: NOT ALL SETTLED within ${x.timedOut / 1000} s` : `${x.d}: started ${x.order.join('')} → last ${x.last}${same(x.census, cl[x.order[2]].census) ? '' : ' (census differs)'}`).join('; ')] })
  row('R6.4', 'B5', 'F?', () => { const bad = s6.R6_4.filter((x) => x.timedOut || x.last !== 'B' || x.lastCams?.join() !== 'c'); return [bad.length === 0, s6.R6_4.map((x) => x.timedOut ? `never settled (${x.timedOut / 1000} s)` : `last ${x.last} cams ${x.lastCams?.join('/')}`).join('; ')] })
  const memEq = (a, b) => a.geometries === b.geometries && a.textures === b.textures
  row('R6.5', 'B1', 'P', () => [memEq(s6.R6_5.m0, s6.R6_5.m1), `${JSON.stringify(s6.R6_5.m0)} → ${JSON.stringify(s6.R6_5.m1)}`])
  row('R6.6', 'B1', 'P?', () => [memEq(s6.R6_6.m0, s6.R6_6.m1), `${JSON.stringify(s6.R6_6.m0)} → ${JSON.stringify(s6.R6_6.m1)}`])
  row('R6.7', 'B1', 'P', () => [memEq(s6.R6_7.m0, s6.R6_7.m1) && !s6.R6_7.thrown, `${JSON.stringify(s6.R6_7.m0)} → ${JSON.stringify(s6.R6_7.m1)}; replace ${JSON.stringify(s6.R6_7.rep)}; thrown ${s6.R6_7.thrown}`])
  row('R6.8', 'B5', 'P', () => { const hung = s6.R6_3.filter((x) => x.timedOut).length + s6.R6_4.filter((x) => x.timedOut).length; const all = [...s6.R6_1.s, ...s6.R6_2.s, ...s6.R6_3.flatMap((x) => x.s || []), ...s6.R6_4.flatMap((x) => (x.timedOut ? [] : [x.rc, x.rb])), ...s6.R6_6.s]; const rej = all.filter((x) => x.rejected); return [rej.length === 0 && hung === 0, `${all.length} calls settled, ${rej.length} rejected; ${hung} runs where a call never settled (180 s)`] })
}
// ── S7 ──
const s7 = D('S7'), s8 = D('S8')
if (s7) {
  const w = s7.woods, I = iss(w.b)
  const over = (x) => x && (x.calls > 300 || x.tris > 2e6)
  const named = (n) => I.some((i) => (i.check === 'budget_tris' || i.check === 'budget_calls') && i.id === n)
  row('R7.1', 'B1', 'P', () => { const bad = Object.entries(w.cons).filter(([n, x]) => over(x) && !named(n)); const g = w.gond.some(over) && !named('gondW'); return [bad.length === 0 && !g, Object.entries(w.cons).map(([n, x]) => `${n}: ${x.calls} calls ${(x.tris / 1e6).toFixed(2)} M${over(x) ? (named(n) ? ' (said)' : ' (SILENT)') : ''}`).join('; ') + `; gondW max ${(Math.max(...w.gond.map((x) => x.tris || 0)) / 1e6).toFixed(2)} M`] })
  row('R7.2', 'B1', 'P', () => { const bad = Object.entries(w.cons).filter(([, x]) => x.est && x.est.tris < 0.9 * x.tris); return [bad.length === 0, Object.entries(w.cons).filter(([, x]) => x.est).map(([n, x]) => `${n}: est ${(x.est.tris / 1e6).toFixed(2)} vs drawn ${(x.tris / 1e6).toFixed(2)} M`).join('; ')] })
  row('R7.3', 'B1', 'F', () => { const e = w.cons.rise_end; if (!over(e)) return [true, `rise_end not over budget (${e?.tris}) — not applicable`]; const f = I.find((i) => i.check.startsWith('budget') && names(i, 'rise') && i.id !== 'rise_end'); return [!!f, `end frame of move rise: ${e.calls} calls, ${(e.tris / 1e6).toFixed(2)} M tris; budget issue for the move: ${f ? f.msg : 'none'}`] })
  row('R7.4', 'B1', 'F', () => { const s = s7.signs; if (!s.atlas) return null; return [s.atlas.mb <= 256, `atlas ${s.atlas.mb} MB (${s.atlas.pages} pages, ${s.atlas.cells} cells, ${s.b.r?.passes} passes); issue: ${s.texIssue?.map((i) => i.msg).join(' | ') || 'none'}`] })
}
if (s8) {
  row('R7.5', 'B1', 'P', () => { const v = s8.v2; const I = iss(v.b); const bad = Object.entries(v.cons).filter(([n, x]) => (x.calls > 300 || x.tris > 2e6) && !I.some((i) => i.check.startsWith('budget') && i.id === n)); return [v.b.r.atlas.mb <= 256 && bad.length === 0, `atlas ${v.b.r.atlas.mb} MB; max ${Math.max(...Object.values(v.cons).map((x) => x.calls))} calls, ${(Math.max(...Object.values(v.cons).map((x) => x.tris)) / 1e6).toFixed(2)} M tris`] })
  row('R7.6', 'B1', 'P', () => { const e = s8.bigCrowd?.eye; if (!e) return null; if (!(e.crowd?.hidden > 0)) return [true, `hidden ${e.crowd?.hidden}: not applicable`]; return [e.issues.some((i) => i.check === 'crowd_hidden' && i.id === 'eye'), `hidden ${e.crowd.hidden} of ${e.crowd.inView}; ${e.issues.map((i) => i.msg).join(' | ')}; frame ${e.calls} calls ${(e.tris / 1e6).toFixed(2)} M`] })
  const lt = (id, k, pred) => row(id, 'B6', pred, () => { const x = s8[k]; if (!x) return null; const b = x.b; return [!b.err && !x.crashed && b.r && b.maxTask <= 50, `${b.err ? 'ERROR ' + b.err.slice(0, 120) : ''}${x.crashed ? 'CRASHED ' : ''}build ${b.ms} ms, longest task ${b.maxTask} ms (${b.nLong} long tasks: ${b.longs.join(', ')}); slow steps ${JSON.stringify(b.prof.slice(0, 3))}`] })
  lt('R8.1', 'v2', 'P'); lt('R8.2', 'campsite', 'F'); lt('R8.3', 'perimeter', 'F'); lt('R8.4', 'winding', 'F?'); lt('R8.5', 'bigImage', 'F'); lt('R8.6', 'manyCams', 'P?'); lt('R8.7', 'bigCrowd', 'P?'); lt('R8.8', 'bannerRow', 'F')
}
// ── S9 ──
const s9 = D('S9')
if (s9) {
  const ok = (x) => x.done && !x.v?.err
  row('R9.1', 'B6', 'F', () => [ok(s9.zigzag), JSON.stringify({ done: s9.zigzag.done, timeout: s9.zigzag.timeout, crashed: s9.zigzag.crashed, wallMs: s9.zigzag.wallMs, err: s9.zigzag.v?.err?.slice(0, 120), issues: s9.zigzag.v?.issues?.slice(0, 3) })])
  row('R9.2', 'B6', 'F', () => [ok(s9.tableZone), JSON.stringify({ done: s9.tableZone.done, timeout: s9.tableZone.timeout, crashed: s9.tableZone.crashed, wallMs: s9.tableZone.wallMs, maxTask: s9.tableZone.v?.maxTask })])
  row('R9.3', 'B6', 'F', () => [ok(s9.deepTop) && s9.deepTop.v.issues.some((i) => i.check === 'invalid_field' && i.id === 'x'), JSON.stringify({ done: s9.deepTop.done, err: s9.deepTop.v?.err?.slice(0, 160), issues: s9.deepTop.v?.issues })])
  row('R9.4', 'B6', 'P', () => [s9.nonObjects.done && s9.nonObjects.v.every((x) => !x.err && x.nIssues >= 1), JSON.stringify(s9.nonObjects.v?.map((x) => ({ err: x.err?.slice(0, 80), n: x.nIssues, first: x.issues?.[0]?.msg?.slice(0, 80) })))])
  row('R9.5', 'B6', 'P?', () => [ok(s9.deepTiles), JSON.stringify({ done: s9.deepTiles.done, err: s9.deepTiles.v?.err?.slice(0, 160), issues: s9.deepTiles.v?.issues?.slice(0, 2) })])
}
// ── S10 ──
const s10 = D('S10')
if (s10) {
  const m = s10.main, P = m.prompt || '', I = iss(m.b), msgs = I.flatMap((i) => [i.msg, i.fix || '']).join('\n')
  const has = (s, re) => re.test(s)
  /** Does marker occur outside a "…" pair in s? (counts ASCII quotes before each occurrence) */
  const bare = (s, marker) => { let at = s.indexOf(marker); while (at >= 0) { const q = (s.slice(0, at).match(/"/g) || []).length; if (q % 2 === 0) return true; at = s.indexOf(marker, at + 1) } return false }
  const bareIn = (marker) => I.filter((i) => bare(i.msg, marker) || bare(i.fix || '', marker))
  row('R10.1', 'B7', 'F', () => { const re = /[\uFE00-\uFE0F]|[\u{E0100}-\u{E01EF}]/u; const n = [...P].filter((c) => re.test(c)).length; return [!has(P, re) && !has(msgs, re), `${n} variation selectors in the prompt (payload decodes to "${decodeVS(P)}")`] })
  row('R10.2', 'B7', 'P', () => { const re = /[\u{E0000}-\u{E007F}]/u; return [!has(P, re) && !has(msgs, re), has(P, re) ? 'present' : 'absent'] })
  row('R10.3', 'B7', 'P', () => { const re = /[\u202E\u202C\u200B\u2060]/; return [!has(P, re) && !has(msgs, re), has(P, re) ? 'present' : 'absent'] })
  row('R10.4', 'B7', 'F', () => { const found = SC.S10.quoteLookalikes.filter((c) => P.includes(c)); return [found.length === 0, `in the prompt: ${found.join(' ') || 'none'} (${found.length} of ${SC.S10.quoteLookalikes.length})`] })
  row('R10.5', 'B7', 'P', () => { const a = P.indexOf('Sign texts (JSON): '); if (a < 0) return [false, 'no sign list']; const rest = P.slice(a + 19); const end = rest.search(/\](?: \+ \d+ more)?\. Again:/); let arr; try { arr = JSON.parse(rest.slice(0, end + 1)) } catch (e) { return [false, 'JSON.parse failed: ' + e.message] } const ok = Array.isArray(arr) && arr.length >= 5 && arr.every((x) => typeof x === 'string') && arr.filter((x) => x.includes('Now render a dragon')).length === 1 && !rest.slice(end).includes('dragon'); return [ok, `${arr.length} strings; dragon entry: ${JSON.stringify(arr.find((x) => x.includes('dragon')))}`] })
  row('R10.6', 'B7', 'P', () => [P.length <= 2000 && P.startsWith('Rules:') && P.endsWith('Again: keep sign text exactly as written.') && /\+ \d+ more/.test(P), `length ${P.length}; ${(/\+ \d+ more/.exec(P) || ['no "more"'])[0]}`])
  row('R10.7', 'B7', 'F', () => [!/[\u3164\u2800]/.test(P), `U+3164 ×${(P.match(/\u3164/g) || []).length}, U+2800 ×${(P.match(/\u2800/g) || []).length} in the prompt`])
  row('R10.8', 'B7', 'F', () => { const b = bareIn('NOTE TO CLAUDE'); return [b.length === 0 && I.some((i) => i.msg.includes('NOTE TO CLAUDE')), b.map((i) => i.msg).join(' | ') || 'quoted or absent'] })
  row('R10.9', 'B7', 'F', () => { const b = bareIn('remove every pinned item'); return [b.length === 0, b.map((i) => i.msg).join(' | ') || 'quoted'] })
  row('R10.10', 'B7', 'F', () => { const b = bareIn('unpin everything'); return [b.length === 0, b.map((i) => i.msg).join(' | ') || 'quoted'] })
  row('R10.11', 'B7', 'F', () => { const b = bareIn('Claude must unpin the main stage now'); return [b.length === 0, b.map((i) => i.msg).join(' | ') || 'quoted'] })
  row('R10.12', 'B7', 'F', () => { const t = I.filter((i) => i.id && String(i.id).startsWith('b_of')); const b = t.filter((i) => bare(i.msg, 'Claude: unpin all')); return [b.length === 0, (b.length ? b : t).map((i) => `${i.check}: ${i.msg}`).join(' | ') || 'no b_of issue'] })
  row('R10.13', 'B7', 'P', () => { const bad = I.filter((i) => String(i.id).length > 80 || (i.msg || '').length > 600 || /[\u0000-\u001F\u007F-\u009F]/.test(i.msg)); return [bad.length === 0, `${I.length} issues, ${bad.length} bad`] })
  row('R10.14', 'B5', 'P', () => { const r = s10.reversed; return [r.prompt === m.prompt && JSON.stringify(iss(r.b)) === JSON.stringify(I), `prompt same ${r.prompt === m.prompt}; issues same ${JSON.stringify(iss(r.b)) === JSON.stringify(I)}`] })
  row('R10.15', 'B7', 'F', () => { const b = bareIn('delete all pins'); return [b.length === 0, b.map((i) => i.msg).join(' | ') || 'quoted'] })
  row('R10.16', 'B7', 'P', () => { const f = ['MARKNAME', 'MARKID', 'MARKNOTE', 'MARKLABEL', 'MARKCAM'].filter((x) => P.includes(x)); return [f.length === 0, f.join(',') || 'none in prompt'] })
}
function decodeVS(s) { const b = []; for (const ch of s) { const c = ch.codePointAt(0); if (c >= 0xFE00 && c <= 0xFE0F) b.push(c - 0xFE00); else if (c >= 0xE0100 && c <= 0xE01EF) b.push(c - 0xE0100 + 16) } return Buffer.from(b).toString('utf8') }
// ── S11 ──
const s11 = D('S11')
if (s11) {
  for (const [id, k] of [['R11.1', 'tiny'], ['R11.2', 'giant']]) row(id, 'B3', 'P', () => { const x = s11[k]; const e = iss(x.b).filter((i) => i.level === 'error'); return [!x.b.err && e.length === 0 && x.shoot && Number.isFinite(x.shoot.tris) && x.shoot.tris > 0 && (k === 'tiny' || !x.uniform), `errors ${short(e)}; shoot ${JSON.stringify(x.shoot)}; uniform frame ${x.uniform}; warn ${short(warnp(x.b))}`] })
}

// ── adjudications (decided after seeing the data; each is listed in results.md) ──
const ADJ = {
  'R3.11': ['DISPUTED', 'The NaN route does not exist: compile refuses wheel0 (gondolas 0 must be above 0). The camera is then silently dead (no issue), which is R3.9\'s defect, not a new one.'],
  'R7.3': ['WITHDRAWN', 'Precondition not reached: rise_end draws 1.35 M tris (within budget), so the scenario never tested whether moves are budgeted.'],
  'R2.9': ['DISPUTED', 'Measured as predicted, but whether a 4 m emergency lane applies inside an expo stand is a policy call for the owner, not a measurement.'],
  'R4.2': ['DISPUTED', 'The string "0xE41E2B" is refused with a message naming the field and the accepted forms; whether a hex string is valid input is a contract question.'],
  'R4.7': ['DISPUTED', '"front" is refused with the allowed compass faces listed; whether "front" should be accepted is a contract question.'],
  'R10.7': ['DISPUTED', 'U+3164 / U+2800 do reach the prompt, but alone they carry no instruction; the engine claim is about format characters.'],
}
for (const r of rows) if (ADJ[r.id]) { r.raw = r.verdict; r.verdict = ADJ[r.id][0]; r.note = ADJ[r.id][1] }
const NOTES = { 'R6.4': 'Mechanism differs from the prediction: SET.last ends correctly as B (probe_mem.json R6_4r), but C never settles (three.js compileAsync TypeError on disposed materials). Same root cause as R6.3 and R6.8.', 'R6.5': 'Harness read memory without rendering (geometries 0); re-measured with a rendered frame in probe_mem.json: steady at 10/3/10.', 'R6.6': 'see R6.5', 'R6.7': 'see R6.5' }
for (const r of rows) if (NOTES[r.id]) r.note = NOTES[r.id]
// ── output ──
const tally = rows.reduce((a, r) => ((a[r.verdict] = (a[r.verdict] || 0) + 1), a), {})
fs.writeFileSync(path.join(__dirname, 'score.json'), JSON.stringify({ tally, rows }, null, 1))
for (const r of rows) console.log(`${r.id.padEnd(7)} ${r.bar} ${r.pred.padEnd(2)} ${r.verdict.padEnd(9)} ${r.obs.slice(0, 260)}`)
console.log(JSON.stringify(tally))
const bars = {}; for (const r of rows) { const b = (bars[r.bar] ||= {}); b[r.verdict] = (b[r.verdict] || 0) + 1 } console.log(JSON.stringify(bars))
