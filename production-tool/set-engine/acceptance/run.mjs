#!/usr/bin/env node
// The Set engine's acceptance suite (features/set-engine.clan; PLAN D10, §6): the eight frozen red-team rounds and
// the invariant fuzzer, run in headless Chromium on SwiftShader against the engine's harness page, every row
// judged against rows/<round>.json (its bar, whether it is a timing row, and its status on the final prototype,
// gate c9c). See README.md.
//
//   node acceptance/run.mjs [--target package|prototype|url=…|dir=…] [--tier pr|full] [--only round1,…,fuzz]
//                           [--jobs N] [--out DIR] [--record]
//
// Exit 0 when every hard row holds, 1 when one does not, 2 when the suite itself could not run.
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { ACCEPTANCE, PACKAGE, startServer, REPO } from './lib/serve.mjs'
import { ROUNDS, FUZZ, OLD_ORIGIN } from './lib/rounds.mjs'
import { judge, summarize, classifyTiming } from './lib/judge.mjs'

const argv = process.argv.slice(2)
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i < 0 ? d : argv[i + 1] }
const flag = (k) => argv.includes('--' + k)
if (flag('help')) { console.log(fs.readFileSync(path.join(ACCEPTANCE, 'run.mjs'), 'utf8').split('\n').slice(1, 10).join('\n')); process.exit(0) }

const TIMING = process.env.SET_BENCH_TIMING === '1'
const tier = opt('tier', process.env.SET_ACCEPTANCE_TIER || 'pr')
const ALL = [...Object.keys(ROUNDS), 'fuzz']
const only = (opt('only', process.env.SET_ACCEPTANCE_ONLY || '') || '').split(',').filter(Boolean)
const suites = only.length ? only : ALL
for (const s of suites) if (!ALL.includes(s)) { console.error(`unknown suite ${s} (${ALL.join(', ')})`); process.exit(2) }
const jobs = Math.max(1, +opt('jobs', process.env.SET_ACCEPTANCE_JOBS || 1))
const OUT = path.resolve(opt('out', process.env.SET_ACCEPTANCE_OUT || path.join(ACCEPTANCE, 'out')))
const RECORD = flag('record')
const prSeeds = +(process.env.SET_FUZZ_SEEDS || 200)

// Playwright: the package's own devDependency, else whatever this Node resolves (a global install). The round
// scripts `require('playwright')` from their work dirs, so its node_modules goes on NODE_PATH.
function playwrightModules() {
  for (const from of [path.join(PACKAGE, 'package.json'), path.join(ACCEPTANCE, 'run.mjs')]) {
    try { const p = createRequire(from).resolve('playwright/package.json'); return path.dirname(path.dirname(p)) } catch { /* next */ }
  }
  for (const d of (process.env.NODE_PATH || '').split(path.delimiter).filter(Boolean)) if (fs.existsSync(path.join(d, 'playwright', 'package.json'))) return d
  return null
}

/** Copy a suite's vendored files to its work dir, then apply its glue (every substitution must match). */
function prepare(name, spec, origin) {
  const src = name === 'fuzz' ? path.join(ACCEPTANCE, 'fuzz') : path.join(ACCEPTANCE, 'rounds', name)
  const dir = path.join(OUT, name)
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true })
  const applied = []
  for (const f of spec.files) {
    let text = fs.readFileSync(path.join(src, f), 'utf8')
    if (/\.(c?js|mjs)$/.test(f) && text.includes(OLD_ORIGIN)) { const n = text.split(OLD_ORIGIN).length - 1; text = text.split(OLD_ORIGIN).join(origin); applied.push(`${f}: origin ×${n}`) }
    for (const [from, to] of spec.glue?.[f] || []) {
      if (!text.includes(from)) throw new Error(`${name}/${f}: glue no longer matches the frozen file: ${from}`)
      text = text.split(from).join(to()); applied.push(`${f}: ${from.slice(0, 50)}…`)
    }
    fs.writeFileSync(path.join(dir, f), text)
  }
  return { dir, applied }
}

function runStep(name, dir, step, env) {
  return new Promise((resolve) => {
    const t0 = Date.now(), log = fs.openSync(path.join(dir, step.args.join('_').replace(/[^\w.-]+/g, '_').slice(0, 60) + '.log'), 'a')
    const child = spawn(process.execPath, step.args, { cwd: dir, env: { ...process.env, ...env, ...(step.env || {}) }, stdio: ['ignore', log, log] })
    const kill = setTimeout(() => { child.kill('SIGKILL') }, step.timeout * 1000)
    child.on('exit', (code, sig) => { clearTimeout(kill); fs.closeSync(log); resolve({ args: step.args.join(' '), code, sig, secs: Math.round((Date.now() - t0) / 1000) }) })
  })
}

async function runSuite(name, server, nodePath) {
  const spec = name === 'fuzz' ? FUZZ : ROUNDS[name]
  const t0 = Date.now()
  const { dir, applied } = prepare(name, spec, server.origin)
  const corpus = name === 'fuzz' ? JSON.parse(fs.readFileSync(path.join(ACCEPTANCE, 'fuzz', 'corpus.json'), 'utf8')).seeds.map((s) => s.seed) : []
  // the rounds' own overrides are cleared (the origin glue points them at this server), except round 5's port
  // SET_DEVICE (device-matrix/): a stand-in playwright ahead of the real one launches the device's browser and GPU
  const shim = process.env.SET_DEVICE ? path.join(ACCEPTANCE, 'lib', 'pw-shim') : null
  const env = { NODE_PATH: [shim, nodePath, process.env.NODE_PATH].filter(Boolean).join(path.delimiter), SET_PW_REAL: path.join(nodePath, 'playwright'), RT_URL: undefined, RT_BASE: undefined, SET_BASE: undefined, RT_PORT: new URL(server.origin).port }
  for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k]
  const steps = []
  // the timing jobs run when they gate (SET_BENCH_TIMING=1) and in the full tier, where they are at least reported
  for (const step of spec.steps({ timing: TIMING || tier === 'full', tier, corpus, prSeeds })) {
    console.log(`  ${name}: node ${step.args.join(' ')}`)
    const r = await runStep(name, dir, step, env); steps.push(r)
    if (r.code !== 0) console.log(`  ${name}: node ${r.args} exited ${r.sig || r.code} after ${r.secs} s (log in ${path.relative(REPO, dir)})`)
  }
  let rows, error
  try { rows = spec.collect(dir) } catch (e) { error = `no results to score: ${e.message}`; rows = [] }
  return { name, secs: Math.round((Date.now() - t0) / 1000), steps, glue: applied, rows, error }
}

async function main() {
  const nodePath = playwrightModules()
  if (!nodePath) { console.error('playwright is not installed (npm ci in production-tool/set-engine, or a global install)'); process.exit(2) }
  fs.mkdirSync(OUT, { recursive: true })
  const server = await startServer(opt('target', undefined))
  console.log(`Set acceptance: ${suites.join(', ')} · tier ${tier} · timing rows ${TIMING ? 'GATED (SET_BENCH_TIMING=1)' : 'quarantined'} · ${jobs} at a time`)
  console.log(`  engine under test: ${server.target}; page ${server.page}${process.env.SET_DEVICE ? `; device ${process.env.SET_DEVICE}` : '; Chromium on SwiftShader'}`)
  const results = {}, queue = [...suites]
  const worker = async () => { while (queue.length) { const s = queue.shift(); results[s] = await runSuite(s, server, nodePath); console.log(`  ${s}: done in ${results[s].secs} s`) } }
  try { await Promise.all(Array.from({ length: Math.min(jobs, suites.length) }, worker)) } finally { await server.close() }

  if (RECORD) {
    for (const s of suites) {
      const f = path.join(ACCEPTANCE, 'rows', `${s}.json`), prev = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : { rows: {} }
      const rows = {}, adj = fs.existsSync(path.join(ACCEPTANCE, 'adjudications', `${s}.json`)) ? JSON.parse(fs.readFileSync(path.join(ACCEPTANCE, 'adjudications', `${s}.json`), 'utf8')) : {}
      for (const r0 of results[s].rows) {
        const r = adj[r0.id] ? { ...r0, status: adj[r0.id].status } : r0
        const p = prev.rows[r.id] || {}
        rows[r.id] = { bar: r.bar, timing: p.timing ?? classifyTiming(s, r), baseline: r.status, ...(r.exp ? { exp: r.exp } : {}), ...(p.why ? { why: p.why } : {}), ...(p.tier ? { tier: p.tier } : {}) }
      }
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(f, JSON.stringify({ ...prev, recorded: { target: server.target, tier, at: new Date().toISOString().slice(0, 10) }, rows: { ...prev.rows, ...rows } }, null, 1) + '\n')
      console.log(`  recorded ${Object.keys(rows).length} rows → ${path.relative(REPO, f)}`)
    }
  }
  const verdicts = {}
  for (const s of suites) verdicts[s] = judge(s, results[s], { timing: TIMING, tier })
  const { text, md, failed } = summarize(verdicts, { target: server.target, tier, timing: TIMING })
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ target: server.target, tier, timing: TIMING, suites: verdicts }, null, 1))
  fs.writeFileSync(path.join(OUT, 'summary.md'), md)
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n')
  console.log(text)
  process.exit(failed ? 1 : 0)
}
main().catch((e) => { console.error(e.stack || e); process.exit(2) })
