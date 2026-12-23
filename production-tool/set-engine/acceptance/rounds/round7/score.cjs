// node score.cjs  -> scored.json + a printed table
const fs = require('fs'), path = require('path')
const { scenarios, timing } = require('./scenarios.cjs')
const R = JSON.parse(fs.readFileSync(path.join(__dirname, 'results.json'), 'utf8'))
const ADJ = fs.existsSync(path.join(__dirname, 'adjudications.json')) ? JSON.parse(fs.readFileSync(path.join(__dirname, 'adjudications.json'), 'utf8')) : {}
const rows = []
const judge = (r, data, notRunWhy) => {
  if (ADJ[r.id]) return { verdict: ADJ[r.id].verdict, note: ADJ[r.id].note }
  if (notRunWhy) return { verdict: 'not run', note: notRunWhy }
  try { const v = r.check(data); if (v === true) return { verdict: 'pass' }; if (v === false) return { verdict: 'fail' }; if (typeof v === 'string' && v.startsWith('na:')) return { verdict: 'not run', note: v.slice(3).trim() }; if (typeof v === 'string' && v.startsWith('disputed:')) return { verdict: 'disputed', note: v.slice(9).trim() }; return { verdict: 'not run', note: 'check returned ' + String(v) } }
  catch (e) { return { verdict: 'not run', note: 'check threw (data missing): ' + String(e.message).slice(0, 160) } }
}
for (const sc of scenarios) { const res = R.scenarios[sc.id]; const miss = !res ? 'scenario not run' : null
  const data = res?.obs || []; const anyNull = res && res.obs.some((o) => o == null) ? 'a page procedure failed: ' + res.errors.join(' | ').slice(0, 300) : null
  for (const r of sc.rows) rows.push({ id: r.id, bar: r.bar, control: !!r.control, realism: r.realism, expect: r.expect, ...judge(r, data, miss || (sc.hostile && anyNull && /TIMEOUT/.test(anyNull) ? null : null)), pageError: anyNull }) }
for (const sc of timing) { const res = R.timing[sc.id]
  for (const r of sc.rows) { const reps = res ? res.repeats.map((x) => x.obs) : []; rows.push({ id: r.id, bar: r.bar, control: !!r.control, realism: r.realism, expect: r.expect, values: reps.map((o) => o?.[0]?.maxLT), ...judge(r, reps, res ? null : 'scenario not run') }) } }
// hostile scenarios whose page timed out: rows that can't read data are hang failures
for (const row of rows) if (row.verdict === 'not run' && /TIMEOUT/.test(row.pageError || '')) { row.verdict = 'fail'; row.note = 'hang/crash: ' + row.pageError }
fs.writeFileSync(path.join(__dirname, 'scored.json'), JSON.stringify(rows, null, 1))
const tot = {}; for (const r of rows) tot[r.verdict] = (tot[r.verdict] || 0) + 1
console.log(JSON.stringify(tot))
for (const r of rows) console.log(r.id.padEnd(7), r.bar, (r.control ? 'C' : ' '), r.verdict.padEnd(9), (r.values ? JSON.stringify(r.values) + ' ' : '') + (r.note || '') + (r.verdict === 'not run' && r.pageError ? ' ' + r.pageError.slice(0, 120) : ''))
