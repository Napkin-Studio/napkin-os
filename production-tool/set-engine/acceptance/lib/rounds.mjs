// The eight frozen red-team rounds and the fuzzer: which files run, in what order, and how each round's own scorer
// output becomes one list of rows { id, bar, status, obs, note }. The harness files under rounds/ are the frozen
// copies (testing/gate/round3..8, testing/rounds/round1..2/rescore) byte for byte; the only changes made to them
// are the GLUE substitutions below, applied to the working copy at run time (where the engine is served, and the
// font round 2 reads from disk). Every substitution must match, or the run stops: a frozen file that drifted is
// an error, not a silent skip.
import fs from 'node:fs'
import path from 'node:path'
import { REPO } from './serve.mjs'

const read = (dir, f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))
const norm = (s) => String(s ?? '').trim().toLowerCase()

/** Where the prototype was served when the rounds were written; replaced by the acceptance server's origin. */
export const OLD_ORIGIN = 'http://127.0.0.1:8765'

// ── bars for the two rounds that predate per-row bars ─────────────────────────────────────────────────────────
// Round 1 rows carry a kind; budgets are B1 except the timing ones (B6); round 1's input-refusal rows are B3.
function barR1(scen, r) {
  if (r.kind === 'build') return 'B3'
  if (r.kind === 'budget') return /^open ≤|no main-thread task|fps$/.test(r.exp) ? 'B6' : 'B1'
  if (/invalid|refused|reported once per problem|NaN|non-finite|finite/i.test(r.exp)) return 'B3'
  return 'B2'
}
// Round 2: the bar each spec section names (spec.md), per row where a section names two.
function barR2(id) {
  const [e, n] = id.replace(/^E/, '').split('.')
  switch (+e) {
    case 1: return 'B2'
    case 2: return 'B4'
    case 3: return 'B3'
    case 4: return n === '7' ? 'B2' : 'B5'
    case 5: return 'B2'
    case 6: return ['1', '2', '3'].includes(n) ? 'B1' : 'B2'
    case 7: return n === '5' ? 'B2' : n === '6' ? 'B6' : 'B1'
    case 8: return 'B7'
    case 9: return 'B2'
    case 10: return 'B2'
    case 11: return 'B2'
    case 12: return n === '4' ? 'B2' : 'B1'
    default: return '?'
  }
}

/** Fuzz invariants (fuzz.cjs header) and the bar each one holds the engine to. */
export const FUZZ_BARS = { settle: 'B3', nan: 'B3', quote: 'B7', prompt: 'B7', long: 'B6', budget: 'B1', determ: 'B5', local: 'B3', pins: 'B4', newest: 'B5', probe: 'B2', harness: 'harness' }

const r8Jobs = ['S1', 'PINS', 'LANES', 'CHECKS', 'PROMPT', 'ART', 'UNREAD', 'DET', 'WHEELPARK', 'CROWD200K', 'SIGNWALL', 'BAD1', 'BAD2', 'BAD3', 'H1', 'H2', 'H3', 'H4']   // all but TIMING
const r6Scen = ['S01', 'S02', 'S03', 'S04', 'S05', 'S06', 'S07', 'S08', 'S09', 'S10', 'S11', 'S12', 'S14', 'S15']   // S13: the timing scenario

/**
 * Each round: files (vendored, copied to the work dir), glue, steps (node scripts with args; `timing` says the
 * B6 jobs run too), and collect (rows from the round's own scorer output). Timeouts are the gate's (gate9.sh).
 */
export const ROUNDS = {
  round1: {
    source: 'testing/rounds/round1/rescore (redteam-spec.md as spec.md); page module setdemo/rt/checks-r.mjs → page/rt/',
    files: ['run.cjs', 'adapter.mjs', 'scenarios.json', 'spec.md'],
    steps: () => [{ args: ['run.cjs'], timeout: 2400 }],
    collect(dir) {
      const rows = []
      for (const sc of read(dir, 'results.json')) sc.rows.forEach((r, i) => rows.push({ id: `${sc.id}.${i + 1}`, bar: barR1(sc.id, r), status: norm(r.result), obs: r.detail, exp: r.exp }))
      return rows
    },
  },
  round2: {
    source: 'testing/rounds/round2/rescore (spec.md from round2/)',
    files: ['run.cjs', 'scenarios.cjs', 'spec.md', 'PREREG.txt', 'RESCORE.md'],
    glue: { 'run.cjs': [[`path.join(DIR, '..', '..', 'setdemo', 'fonts', 'Geist.ttf')`, () => JSON.stringify(path.join(REPO, 'fonts', 'Geist', 'Geist[wght].ttf'))]] },
    steps: () => [{ args: ['run.cjs'], timeout: 1800 }],
    collect(dir) {
      const R = read(dir, 'results.json'), rows = []
      for (const s of Object.values(R.scenarios)) for (const r of s.rows) rows.push({ id: r.id, bar: barR2(r.id), status: norm(r.status), obs: r.observed })
      return rows
    },
  },
  round3: {
    source: 'testing/gate/round3',
    files: ['run.cjs', 'scenarios.cjs', 'score.cjs', 'spec.md', 'PREREG.txt'],
    steps: () => [{ args: ['run.cjs'], timeout: 1800 }, { args: ['score.cjs'], timeout: 120 }],
    collect: (dir) => read(dir, 'verdicts.json').rows.map((r) => ({ id: r.id, bar: r.bar, status: norm(r.verdict), obs: r.observed })),
  },
  round4: {
    source: 'testing/gate/round4',
    files: ['run.cjs', 'scenarios.cjs', 'score.cjs', 'spec.md', 'PREREG.txt'],
    steps: () => [{ args: ['run.cjs'], timeout: 1800 }, { args: ['score.cjs'], timeout: 120 }],
    collect: (dir) => read(dir, 'score.json').rows.map((r) => ({ id: r.id, bar: r.bar, status: norm(r.verdict), obs: r.obs, note: r.note || undefined })),
  },
  round5: {
    source: 'testing/gate/round5 (spec.md, PREREG.txt from rounds/round5)',
    files: ['run.cjs', 'scenarios.cjs', 'score.cjs', 'diag.cjs', 'adjudications.json', 'spec.md', 'PREREG.txt'],
    steps: () => [{ args: ['run.cjs'], timeout: 2400 }, { args: ['diag.cjs'], timeout: 900 }, { args: ['score.cjs'], timeout: 120 }],
    collect: (dir) => read(dir, 'score.json').rows.map((r) => ({ id: r.id, bar: r.bar, status: norm(r.s), obs: r.obs ?? r.why, note: r.adj })),
  },
  round6: {
    source: 'testing/gate/round6',
    files: ['run.cjs', 'scenarios.cjs', 'score.cjs', 'adjud.json', 'spec.md', 'PREREG.txt'],
    steps: ({ timing }) => [{ args: ['run.cjs', ...(timing ? [] : r6Scen)], timeout: 2400 }, { args: ['score.cjs'], timeout: 120 }],
    collect: (dir) => read(dir, 'scored.json').rows.map((r) => ({ id: r.id, bar: r.bar, status: norm(r.status), obs: r.observed, note: r.adjud })),
  },
  round7: {
    source: 'testing/gate/round7',
    files: ['run.cjs', 'scenarios.cjs', 'score.cjs', 'adjudications.json', 'spec.md', 'PREREG.txt'],
    steps: ({ timing }) => [{ args: ['run.cjs'], timeout: 2400 }, ...(timing ? [{ args: ['run.cjs', 'timing'], timeout: 1800 }] : []), { args: ['score.cjs'], timeout: 120 }],
    collect: (dir) => read(dir, 'scored.json').map((r) => ({ id: r.id, bar: r.bar, status: norm(r.verdict), obs: r.values ?? undefined, note: r.note })),
  },
  round8: {
    source: 'testing/gate/round8 (spec.md from rounds/round8)',
    files: ['run.cjs', 'scenarios.cjs', 'score.cjs', 'adjudications.json', 'spec.md', 'PREREG.txt'],
    steps: ({ timing }) => [{ args: ['run.cjs', ...(timing ? [] : r8Jobs)], timeout: 3000 }, { args: ['score.cjs'], timeout: 120 }],
    collect: (dir) => read(dir, 'scored.json').rows.map((r) => ({ id: r.id, bar: r.bar, status: norm(r.status), obs: r.obs, note: r.adj })),
  },
}

// ── the fuzzer ────────────────────────────────────────────────────────────────────────────────────────────────
// One glue change: the seed loop also reads FUZZ_SEEDS (a list), so one browser runs the PR range plus the stored
// corpus. Without FUZZ_SEEDS it is the frozen loop over from..to.
export const FUZZ = {
  source: 'testing/fuzz (fuzz.cjs, gen.cjs)',
  files: ['fuzz.cjs', 'gen.cjs'],
  glue: {
    'fuzz.cjs': [[
      'for (let seed = from; seed <= to; seed++) {',
      () => 'for (const seed of (process.env.FUZZ_SEEDS ? process.env.FUZZ_SEEDS.split(\',\').map(Number) : Array.from({ length: to - from + 1 }, (_, i) => from + i))) {',
    ]],
  },
  /** tier pr: seeds 1..n plus the corpus; full: the gate's 1..1000 and 1..150 --big. */
  steps({ tier, corpus, prSeeds }) {
    if (tier === 'full') return [{ args: ['fuzz.cjs', '1', '1000'], timeout: 3600, env: { FAILDIR: 'fail' } }, { args: ['fuzz.cjs', '1', '150', '--big'], timeout: 1800, env: { FAILDIR: 'fail-big' } }]
    const all = [...new Set([...Array.from({ length: prSeeds }, (_, i) => i + 1), ...corpus])].sort((a, b) => a - b)
    // SET_FUZZ_SHARD=k/n: every nth seed, so CI runs the same seeds on n machines at once
    const [k, n] = (process.env.SET_FUZZ_SHARD || '1/1').split('/').map(Number)
    if (!(n >= 1 && k >= 1 && k <= n)) throw new Error(`SET_FUZZ_SHARD: ${process.env.SET_FUZZ_SHARD}, not k/n`)
    const seeds = all.filter((_, i) => i % n === k - 1)
    return [{ args: ['fuzz.cjs', '1', String(prSeeds)], timeout: 1800, env: { FAILDIR: 'fail', FUZZ_SEEDS: seeds.join(',') } }]
  },
  /** One row per invariant per run (1..N, big): pass when no seed broke it. */
  collect(dir) {
    const out = path.join(dir, 'out'), rows = []
    for (const f of fs.readdirSync(out).filter((x) => x.endsWith('.json')).sort()) {
      const r = JSON.parse(fs.readFileSync(path.join(out, f), 'utf8')), run = /-big\.json$/.test(f) ? 'big' : 'plans'
      for (const [inv, bar] of Object.entries(FUZZ_BARS)) {
        const fails = r.fails.filter((x) => x.inv === inv)
        rows.push({ id: `${run}.${inv}`, bar, status: fails.length ? 'fail' : 'pass', obs: fails.length ? `${fails.length} of ${r.done} seeds: ` + fails.slice(0, 5).map((x) => `${x.seed}: ${String(x.detail).slice(0, 160)}`).join(' | ') : `${r.done} seeds, ${r.secs} s` })
      }
    }
    return rows
  },
}
