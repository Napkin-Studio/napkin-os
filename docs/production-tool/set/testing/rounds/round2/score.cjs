// Applies the red team's adjudications on top of the raw harness rows (results.json → results.json "final").
// Every change from the raw status is listed with its reason. Frozen expectations are not edited.
const fs = require('fs'); const R = JSON.parse(fs.readFileSync(__dirname + '/results.json', 'utf8'))
const diag = JSON.parse(fs.readFileSync(__dirname + '/diag.json', 'utf8'))
const adj = {
  'E2.7': { final: 'disputed', why: 'Pre-registered as interpretive. The engine applied a proposal with no base_version to a version-3 plan with no issue (riser.w 30 → 20). The design only promises to refuse proposals "made against an older version"; one that names no version can\'t be proven stale, so the engine\'s reading is defensible. Kept as a weakness, not counted as a fail.' },
  'E9.5': { final: 'disputed', why: 'Geist lacks all 10 characters (cmap parsed), and font_missing stayed silent because the canvas fell back to a system CJK font (visible in shots/S9_signs.png). signs.js flags glyphs that "no font here" draws, so by its own wording it worked. My reading (the set\'s fonts) differs; the effect is machine-dependent sign pixels. Counted as disputed.' },
  'E7.6': { final: 'pass', why: 'Harness instrument fault: run.js\'s long-task observer does not see work run directly by page.evaluate (lt_check.cjs: a 200 ms loop is seen only inside a page task). Re-measured with runPlan(S7) inside a setTimeout task (lt_s7.cjs): one long task of 98 ms (compile 54 ms). Known gap (a) confirmed.' },
  'E12.4': { final: 'withdrawn', why: 'Withdrawn by red team: my camera framed too little of the swing (red share 6.9 % vs 9.1 %, under the 5-point bar I set), so the row neither confirms nor refutes known gap (b). The occlusion check has no time input (plan.js occlusion(c, solids, trees)), by reading.' },
  'E3.H5.b': { final: 'pass', why: 'Passes only literally: the one issue is out_of_site on the valid ok_stage, "outside the 200 × undefined m site". Nothing says the site itself is invalid.' },
}
const s10 = R.scenarios.S10
if (s10 && s10.rows.some((r) => r.id === 'S10.harness')) {
  const err = s10.rows.find((r) => r.id === 'S10.harness').observed.split('\n')[0]
  s10.rows = ['E10.1', 'E10.2', 'E10.3'].map((id) => ({ id, status: 'fail', observed: `compile threw on the S10 plan (${err.replace('harness error: page.evaluate: ', '')} at plan.js:493); no issues, no scene. Diagnostic, unscored: each path alone also throws; ${id === 'E10.1' ? 'fpv_fast with its end key at t = 2.0000001 (so it doesn\'t throw) reports no collision: ' + JSON.stringify(diag.s10each.fpv_fast_b) : ''}` }))
}
const tot = {}; const flat = []
for (const [k, s] of Object.entries(R.scenarios)) for (const r of s.rows) { const a = adj[r.id]; r.final = a ? a.final : r.status; if (a) r.adjudication = a.why; tot[r.final] = (tot[r.final] || 0) + 1; flat.push([k, r.id, r.final]) }
R.totals = tot; R.prereg = fs.readFileSync(__dirname + '/PREREG.txt', 'utf8')
fs.writeFileSync(__dirname + '/results.json', JSON.stringify(R, null, 1))
console.log(tot); for (const k of Object.keys(R.scenarios)) { const rs = R.scenarios[k].rows; const c = {}; rs.forEach((r) => c[r.final] = (c[r.final] || 0) + 1); console.log(k, JSON.stringify(c)) }
