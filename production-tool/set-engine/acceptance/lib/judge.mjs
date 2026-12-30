// Judging a suite's rows against rows/<suite>.json, and the report.
//
// Every row ends as one of:
//   pass        held
//   FAIL        a hard row that did not hold (B1-B5, B7, and B6 rows that are not timing: settles, no throw, no
//               hang); also a row that went missing, a row not in the manifest, or a row that is "not run" where
//               the final prototype (gate c9c) ran it
//   skipped     disputed, withdrawn, instrument, contract-corrected, superseded or adjudicated by the round's own
//               adjudication file (or acceptance/adjudications/<round>.json); shown with its reason, never gating,
//               never run as expected-fail (a fix that makes a disputed row pass must not turn CI red)
//   quarantined a timing row (a main-thread task over 50 ms, a slice step, a wall-clock budget): measured and
//               reported on shared runners, gating only with SET_BENCH_TIMING=1 (the nightly fixed machine)
//   not run     a row the final prototype could not run either (e.g. "60 fps" needs a real GPU); its reason shown
import fs from 'node:fs'
import path from 'node:path'
import { ACCEPTANCE } from './serve.mjs'

export const SKIP = new Set(['disputed', 'withdrawn', 'instrument', 'contract-corrected', 'superseded', 'adjudicated'])

// The timing rows, by id: the ones whose predicate reads a clock tighter than a hang guard. B6 rows that only ask
// that a build settles, does not throw or returns within a hang limit (20 s, 120 s, 180 s) stay hard gates.
const TIMING_IDS = {
  round1: ['S1.18', 'S3.21', 'S7.17'],   // besides its B6 budget rows: a crowd update, an art swap and animation CPU, each on a clock
  round3: ['S01.4', 'S01.5', 'S08.6', 'S09.1', 'S10.5', 'S11.5', 'S11.6', 'S12.3', 'S12.8'],
  round4: ['R5.19', 'R8.1', 'R8.2', 'R8.3', 'R8.4', 'R8.5', 'R8.6', 'R8.7', 'R8.8'],
  round5: ['1.6', '1.7', '4.13', '9.5', '9.6', '9.7', '9.11', '9.13', '11.1', '11.2', '11.3', '11.4', '11.5', '11.7'],
  round6: ['S01.7', 'S02.5', 'S07.13', 'S07.15', 'S09.14', 'S10.3', 'S13.1', 'S13.2', 'S13.3', 'S13.4', 'S13.5', 'S13.6'],
  round7: ['T1.1', 'T2.1', 'T3.1', 'T4.1', 'T5.1', 'T6.1'],
  round8: ['S13.T1', 'S13.T2', 'S13.T3', 'S13.T4', 'S13.T5'],
}
/** Used only by --record to seed rows/<suite>.json; the committed files are what CI reads. */
export function classifyTiming(suite, r) {
  if (suite === 'fuzz') return /\.long$/.test(r.id)
  if (suite === 'round1') return r.bar === 'B6' || TIMING_IDS.round1.includes(r.id)
  if (suite === 'round2') return false
  return (TIMING_IDS[suite] || []).includes(r.id)
}

/** A timing row's longest main-thread task in ms, read from what the round observed (each round says it its own way:
 *  "longest task 334 ms", "max long task per run [133,171,337] ms", {"max":610,…}, {"lt":[136,132]}, [746,704,731]);
 *  undefined when the row says none. Written into report.json as longestTaskMs, so the nightly shows the trend
 *  though timing does not gate (features/set-engine-speed.clan). */
export function longestTask(obs) {
  if (obs == null || obs === '') return undefined
  const s = typeof obs === 'string' ? obs : JSON.stringify(obs)
  const nums = (t) => (t.match(/\d+(?:\.\d+)?/g) || []).map(Number)
  let m
  if ((m = s.match(/longest task (\d+(?:\.\d+)?) ms/))) return +m[1]
  if ((m = s.match(/max long task per run \[([^\]]*)\]/)) && nums(m[1]).length) return Math.max(...nums(m[1]))
  if ((m = s.match(/max long task (\d+(?:\.\d+)?)/))) return +m[1]
  if ((m = s.match(/"max":(\d+(?:\.\d+)?)/))) return +m[1]
  const lists = [...s.matchAll(/"(?:lt|just|far)":\[([^\]]*)\]/g)].flatMap((x) => nums(x[1])); if (lists.length) return Math.max(...lists)
  if ((m = s.match(/^\s*\[([\d.,\s]*)\]\s*$/)) && nums(m[1]).length) return Math.max(...nums(m[1]))
  return undefined
}

const loadJSON = (f, d) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : d)
const short = (o) => { const s = typeof o === 'string' ? o : JSON.stringify(o); return s && s.length > 300 ? s.slice(0, 300) + '…' : s }

export function judge(suite, result, { timing, tier }) {
  const man = loadJSON(path.join(ACCEPTANCE, 'rows', `${suite}.json`), { rows: {} }).rows
  const adj = loadJSON(path.join(ACCEPTANCE, 'adjudications', `${suite}.json`), {})
  const seen = new Set(), rows = []
  const add = (id, bar, status, outcome, why, obs, lt) => rows.push({ id, bar, status, outcome, ...(why ? { why } : {}), ...(obs !== undefined ? { obs: short(obs) } : {}), ...(lt !== undefined ? { longestTaskMs: lt } : {}) })
  for (const r of result.rows) {
    // a timing row carries its longest task, whatever its outcome
    const lt = man[r.id]?.timing ? longestTask(r.obs) : undefined, add2 = (id, bar, status, outcome, why, obs) => add(id, bar, status, outcome, why, obs, lt)
    if (seen.has(r.id)) { add2(r.id, r.bar, r.status, 'FAIL', 'the same row id twice in one run'); continue }
    seen.add(r.id)
    const m = man[r.id]
    let status = r.status, note = r.note
    if (adj[r.id]) { status = adj[r.id].status; note = adj[r.id].why }
    if (!m) { add2(r.id, r.bar, status, 'FAIL', `not in rows/${suite}.json: the frozen row set changed`, r.obs); continue }
    if (m.exp && r.exp && m.exp !== r.exp) { add2(r.id, m.bar, status, 'FAIL', `row ${r.id} now reads "${r.exp}", the manifest "${m.exp}": the rows shifted`); continue }
    if (SKIP.has(status)) { add2(r.id, m.bar, status, 'skipped', note || m.why || '(no reason in the adjudication file)'); continue }
    if (m.timing && !timing) { add2(r.id, m.bar, status, 'quarantined', status === 'pass' ? undefined : status === 'not run' ? 'timing job not run on shared runners (SET_BENCH_TIMING=1 runs it)' : 'over its timing budget on this machine (not gating)', r.obs); continue }
    if (status === 'pass') { add2(r.id, m.bar, status, 'pass'); continue }
    if (status === 'not run' && m.baseline === 'not run') { add2(r.id, m.bar, status, 'not run', m.why || short(r.obs) || 'not run on the final prototype either'); continue }
    add2(r.id, m.bar, status, 'FAIL', note || (status === 'not run' ? 'not run, but the final prototype ran it' : undefined), r.obs)
  }
  for (const [id, m] of Object.entries(man)) {
    if (seen.has(id)) continue
    if (m.tier && m.tier !== tier) continue
    if (m.timing && !timing) { add(id, m.bar, 'not run', 'quarantined', 'timing job not run on shared runners'); continue }
    if (SKIP.has(m.baseline)) { add(id, m.bar, m.baseline, 'skipped', m.why || 'adjudicated'); continue }
    add(id, m.bar, 'missing', 'FAIL', result.error || 'the row did not come out of the run')
  }
  const counts = {}, byBar = {}
  for (const r of rows) {
    counts[r.outcome] = (counts[r.outcome] || 0) + 1
    const b = String(r.bar).split(/[/ ]/)[0]; (byBar[b] ||= {})[r.outcome] = (byBar[b][r.outcome] || 0) + 1
  }
  return { secs: result.secs, steps: result.steps, glue: result.glue, error: result.error, counts, byBar, rows }
}

const ORDER = ['pass', 'FAIL', 'skipped', 'quarantined', 'not run']
const fmt = (c) => ORDER.filter((k) => c[k]).map((k) => `${k} ${c[k]}`).join(', ')

export function summarize(verdicts, { target, tier, timing }) {
  let failed = false
  const lines = [], md = [`### Set engine acceptance (${tier}${timing ? ', timing gated' : ''})`, '', `Engine under test: ${target}`, '', '| Suite | Rows | Outcome | Time |', '|---|---|---|---|']
  const bars = {}
  for (const [s, v] of Object.entries(verdicts)) {
    const n = v.rows.length
    if (v.counts.FAIL) failed = true
    lines.push(`${s.padEnd(7)} ${String(n).padStart(4)} rows  ${fmt(v.counts)}  (${v.secs} s)`)
    md.push(`| ${s} | ${n} | ${fmt(v.counts)} | ${v.secs} s |`)
    for (const [b, c] of Object.entries(v.byBar)) for (const [k, x] of Object.entries(c)) (bars[b] ||= {})[k] = (bars[b][k] || 0) + x
  }
  md.push('', '| Bar | Outcome |', '|---|---|'); for (const b of Object.keys(bars).sort()) md.push(`| ${b} | ${fmt(bars[b])} |`)
  lines.push('by bar: ' + Object.keys(bars).sort().map((b) => `${b} ${fmt(bars[b])}`).join(' · '))
  const fails = Object.entries(verdicts).flatMap(([s, v]) => v.rows.filter((r) => r.outcome === 'FAIL').map((r) => ({ s, ...r })))
  if (fails.length) {
    md.push('', '#### Failures', '')
    for (const f of fails) { const l = `${f.s} ${f.id} [${f.bar}] ${f.status}: ${f.why || ''} ${f.obs || ''}`.trim(); lines.push('FAIL ' + l); md.push('- ' + l.replace(/\|/g, '\\|')) }
  }
  const q = Object.entries(verdicts).flatMap(([s, v]) => v.rows.filter((r) => r.outcome === 'quarantined' && r.status === 'fail').map((r) => `${s} ${r.id}: ${r.obs || ''}`))
  if (q.length) { md.push('', '#### Timing rows over budget (quarantined, not gating)', ''); for (const l of q) { lines.push('quarantined ' + l); md.push('- ' + l.replace(/\|/g, '\\|')) } }
  lines.push(failed ? 'RESULT: FAIL' : 'RESULT: pass')
  return { text: lines.join('\n'), md: md.join('\n') + '\n', failed }
}
