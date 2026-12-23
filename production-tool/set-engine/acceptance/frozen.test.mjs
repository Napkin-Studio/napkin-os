// The acceptance suite's own checks, no browser: the frozen harnesses are still frozen, the glue still matches
// them, every suite has its rows, and the judge's rules hold. `node --test acceptance/`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { ACCEPTANCE } from './lib/serve.mjs'
import { ROUNDS, FUZZ, OLD_ORIGIN } from './lib/rounds.mjs'
import { judge } from './lib/judge.mjs'

const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')
const dirOf = (s) => (s === 'fuzz' ? path.join(ACCEPTANCE, 'fuzz') : path.join(ACCEPTANCE, 'rounds', s))

test('each pre-registration hash still verifies (spec.md, scenarios.cjs)', () => {
  let n = 0
  for (const s of Object.keys(ROUNDS)) {
    const pre = path.join(dirOf(s), 'PREREG.txt'); if (!fs.existsSync(pre)) continue
    for (const m of fs.readFileSync(pre, 'utf8').matchAll(/^([0-9a-f]{64}) {2}(\S+)$/gm)) { assert.equal(sha(path.join(dirOf(s), m[2])), m[1], `${s}/${m[2]}`); n++ }
  }
  assert.ok(n >= 12, `only ${n} hashes checked`)
})

test('every vendored file exists and every glue substitution matches its frozen file', () => {
  for (const [s, spec] of [...Object.entries(ROUNDS), ['fuzz', FUZZ]]) {
    for (const f of spec.files) assert.ok(fs.existsSync(path.join(dirOf(s), f)), `${s}/${f}`)
    for (const [f, subs] of Object.entries(spec.glue || {})) for (const [from] of subs) assert.ok(fs.readFileSync(path.join(dirOf(s), f), 'utf8').includes(from), `${s}/${f}: ${from}`)
  }
})

test('no harness reaches the prototype server by another address than the one the glue replaces', () => {
  for (const [s, spec] of [...Object.entries(ROUNDS), ['fuzz', FUZZ]]) {
    for (const f of spec.files.filter((x) => /\.(c?js|mjs)$/.test(x))) {
      const t = fs.readFileSync(path.join(dirOf(s), f), 'utf8').split(OLD_ORIGIN).join('')
      // round 5 builds its address from RT_PORT (set by run.mjs); round 6 falls back to 8775 only when 8765 is down
      for (const m of t.matchAll(/127\.0\.0\.1:(\d+|\$\{PORT\})/g)) assert.ok((s === 'round5' && m[1] === '${PORT}') || (s === 'round6' && m[1] === '8775'), `${s}/${f}: ${m[0]}`)
    }
  }
})

test('every suite has its rows, each with a bar, a timing flag and a baseline', () => {
  let n = 0
  for (const s of [...Object.keys(ROUNDS), 'fuzz']) {
    const rows = JSON.parse(fs.readFileSync(path.join(ACCEPTANCE, 'rows', `${s}.json`), 'utf8')).rows
    for (const [id, r] of Object.entries(rows)) { assert.ok(r.bar && typeof r.timing === 'boolean' && r.baseline, `${s} ${id}`); n++ }
    if (s !== 'fuzz') for (const [id, r] of Object.entries(rows)) assert.ok(r.timing || !['fail', 'missing'].includes(r.baseline), `${s} ${id}: a hard row recorded as ${r.baseline}`)
  }
  assert.ok(n > 900, `${n} rows`)
})

test('the judge: hard fail gates, timing quarantined unless SET_BENCH_TIMING, skips and not-runs as recorded', () => {
  const rows = JSON.parse(fs.readFileSync(path.join(ACCEPTANCE, 'rows', 'round8.json'), 'utf8')).rows
  const hard = Object.keys(rows).find((k) => !rows[k].timing && rows[k].baseline === 'pass')
  const timed = Object.keys(rows).find((k) => rows[k].timing)
  const run = (over) => ({ secs: 0, rows: Object.entries(rows).map(([id, r]) => ({ id, bar: r.bar, status: over[id] ?? r.baseline })) })
  assert.equal(judge('round8', run({}), { timing: false, tier: 'pr' }).counts.FAIL, undefined)
  assert.equal(judge('round8', run({ [hard]: 'fail' }), { timing: false, tier: 'pr' }).counts.FAIL, 1)
  assert.equal(judge('round8', run({ [hard]: 'not run' }), { timing: false, tier: 'pr' }).counts.FAIL, 1)
  assert.equal(judge('round8', run({ [timed]: 'fail' }), { timing: false, tier: 'pr' }).counts.FAIL, undefined)
  assert.equal(judge('round8', run({ [timed]: 'fail' }), { timing: true, tier: 'pr' }).counts.FAIL, 1)
  const missing = run({}); missing.rows = missing.rows.filter((r) => r.id !== hard)
  assert.equal(judge('round8', missing, { timing: false, tier: 'pr' }).counts.FAIL, 1)
  const extra = run({}); extra.rows.push({ id: 'S99.1', bar: 'B2', status: 'pass' })
  assert.equal(judge('round8', extra, { timing: false, tier: 'pr' }).counts.FAIL, 1)
})
