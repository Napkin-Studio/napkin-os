// Applies the frozen row predicates in scenarios.cjs to results.json. Adjudications (withdrawn / disputed) live in
// adjudications.json: { "<row id>": { "status": "withdrawn" | "disputed", "reason": "..." } }.
const fs = require('fs'), path = require('path')
const { ROWS } = require('./scenarios.cjs')
const M = JSON.parse(fs.readFileSync(path.join(__dirname, 'results.json'), 'utf8'))
const ADJ = fs.existsSync(path.join(__dirname, 'adjudications.json')) ? JSON.parse(fs.readFileSync(path.join(__dirname, 'adjudications.json'), 'utf8')) : {}
const out = [], tot = { pass: 0, fail: 0, disputed: 0, withdrawn: 0, 'not run': 0 }, bars = {}
const ran = (r) => { const s = r.scen; return s === 'TIMING' ? !!M.TIMING?.[r.id.split('.')[1]] : s === 'PINBASE' || s === 'UNNAMED' || s === 'CROWD' ? !!M.PINS : s === 'DET' ? !!M.DET : s === 'L4' || s === 'L5' ? !!M[s]?.gapsRow : M[s] != null }
for (const r of ROWS) {
  let status, obs
  if (!ran(r)) status = 'not run'
  else { let res; try { res = r.check(M) } catch (e) { res = { pass: false, obs: 'predicate threw: ' + e.message } } status = res.pass ? 'pass' : 'fail'; obs = res.obs }
  if (ADJ[r.id]) { status = ADJ[r.id].status; }
  tot[status]++
  const b = (bars[r.bar] ||= { pass: 0, fail: 0, disputed: 0, withdrawn: 0, 'not run': 0 }); b[status]++
  out.push({ id: r.id, bar: r.bar, scen: r.scen, pred: r.pred, status, obs, adj: ADJ[r.id]?.reason })
}
fs.writeFileSync(path.join(__dirname, 'scored.json'), JSON.stringify({ tot, bars, rows: out }, null, 1))
const short = (o) => { const s = JSON.stringify(o); return s && s.length > 260 ? s.slice(0, 260) + '…' : s }
if (process.argv.includes('-v')) for (const r of out) console.log(`${r.status.padEnd(9)} ${r.id.padEnd(9)} ${r.bar} pred:${r.pred.padEnd(4)} ${r.status === 'pass' ? '' : short(r.obs)}`)
else for (const r of out) if (r.status !== 'pass' && r.status !== 'not run') console.log(`${r.status.padEnd(9)} ${r.id.padEnd(9)} ${r.bar} pred:${r.pred.padEnd(4)} ${short(r.obs)}`)
console.log(JSON.stringify(tot)); console.log(JSON.stringify(bars))
