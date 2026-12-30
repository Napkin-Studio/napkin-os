// Score results.json against the frozen rows. Adjudications (withdrawn / disputed) come from adjud.json, never from
// editing the rows. Writes scored.json; prints one line per row.
const fs = require('fs'), path = require('path')
const { SCENARIOS } = require('./scenarios.cjs')
const R = JSON.parse(fs.readFileSync(path.join(__dirname, 'results.json'), 'utf8'))
const ADJ = fs.existsSync(path.join(__dirname, 'adjud.json')) ? JSON.parse(fs.readFileSync(path.join(__dirname, 'adjud.json'), 'utf8')) : {}
const rows = [], tot = { pass: 0, fail: 0, disputed: 0, withdrawn: 0, 'not run': 0 }, pre = []
const bars = {}
for (const s of SCENARIOS) {
  const res = R[s.id]
  for (const row of s.rows) {
    let status, observed, raw
    if (!res) { status = 'not run'; observed = 'scenario not run' }
    else if (!res.ok) { status = 'not run'; observed = 'scenario error: ' + res.error }
    else {
      try { const c = row.check(res.result); raw = c.pass ? 'pass' : 'fail'; observed = c.observed } catch (e) { raw = 'check error'; observed = String(e) }
      status = raw === 'check error' ? 'not run' : raw
    }
    if (ADJ[row.id]) { status = ADJ[row.id].status; }
    const o = { id: row.id, bar: row.bar, status, raw, observed, adjud: ADJ[row.id]?.reason }
    rows.push(o)
    if (row.bar === 'pre') { pre.push(o); continue }
    tot[status] = (tot[status] || 0) + 1
    const b = (bars[row.bar] ||= { pass: 0, fail: 0, disputed: 0, withdrawn: 0, 'not run': 0 }); b[status] = (b[status] || 0) + 1
  }
}
fs.writeFileSync(path.join(__dirname, 'scored.json'), JSON.stringify({ tot, bars, pre, rows }, null, 1))
for (const r of rows) console.log(r.id.padEnd(7), r.bar.padEnd(4), r.status.padEnd(9), (r.raw && r.raw !== r.status ? '(raw ' + r.raw + ') ' : '') + JSON.stringify(r.observed)?.slice(0, 260))
console.log(JSON.stringify(tot)); console.log(JSON.stringify(bars))
