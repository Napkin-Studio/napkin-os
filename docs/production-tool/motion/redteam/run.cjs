// Runs the pre-registered rows and merges results into results.json.
//   node run.cjs [regex]            run rows whose id matches (default all)
//   node run.cjs --child <id>       (internal) run one row in this process, write out/child-<id>.json
const fs = require('fs'), path = require('path'), { spawn } = require('child_process')
const L = require('./lib.cjs')
const ROWS = [...require('./rows-m1.cjs'), ...require('./rows-m2.cjs'), ...require('./rows-m3.cjs'), ...require('./rows-m4.cjs'), ...require('./rows-m5.cjs'), ...require('./rows-m6.cjs')]
const RES = path.join(L.ME, 'results.json')

async function runOne(row) {
  const t0 = Date.now()
  try {
    const r = await row.fn()
    return { id: row.id, bar: row.bar, pass: !!r.pass, verdict: r.verdict || (r.pass ? 'PASS' : 'FAIL'), evidence: r.evidence, secs: +((Date.now() - t0) / 1000).toFixed(1) }
  } catch (e) {
    return { id: row.id, bar: row.bar, pass: false, verdict: 'HARNESS_ERROR', evidence: { error: String(e && e.stack || e).slice(0, 2000) }, secs: +((Date.now() - t0) / 1000).toFixed(1) }
  }
}
function runChild(row) {
  return new Promise((res) => {
    const f = path.join(L.OUT, `child-${row.id}.json`); fs.rmSync(f, { force: true })
    const t0 = Date.now(), c = spawn(process.execPath, [__filename, '--child', row.id], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] })
    let done = false
    const timer = setTimeout(() => { if (done) return; done = true; try { process.kill(-c.pid, 'SIGKILL') } catch {} ; res({ id: row.id, bar: row.bar, pass: false, verdict: 'FAIL', evidence: { timeout: `no result after ${row.iso / 1000} s: the child (and its browser/ffmpeg) was killed`, ...(row.onTimeout ? row.onTimeout() : {}) }, secs: +((Date.now() - t0) / 1000).toFixed(1) }) }, row.iso)
    c.on('exit', () => { if (done) return; done = true; clearTimeout(timer); try { process.kill(-c.pid, 'SIGKILL') } catch {} ; try { res(JSON.parse(fs.readFileSync(f, 'utf8'))) } catch (e) { res({ id: row.id, bar: row.bar, pass: false, verdict: 'HARNESS_ERROR', evidence: { error: 'child wrote no result' } }) } })
  })
}

;(async () => {
  if (process.argv[2] === '--child') {
    const row = ROWS.find((r) => r.id === process.argv[3])
    const r = await runOne(row); await L.closeAll().catch(() => {})
    fs.writeFileSync(path.join(L.OUT, `child-${row.id}.json`), JSON.stringify(r)); process.exit(0)
  }
  const re = new RegExp(process.argv[2] || '.')
  const all = fs.existsSync(RES) ? JSON.parse(fs.readFileSync(RES, 'utf8')) : []
  for (const row of ROWS.filter((r) => re.test(r.id))) {
    process.stdout.write(`${row.id} ... `)
    let r = row.iso ? await runChild(row) : await runOne(row)
    if (row.retryOnFail && !r.pass && r.verdict !== 'HARNESS_ERROR') {       // timing rows: once more before calling it a fail
      const first = r; await L.closeAll().catch(() => {})
      r = row.iso ? await runChild(row) : await runOne(row)
      r.evidence = { ...r.evidence, firstRun: first.evidence, note: 'timing row: failed once, re-run once; verdict is from the second run' }
    }
    console.log(r.verdict, `(${r.secs}s)`)
    const k = all.findIndex((x) => x.id === r.id); if (k >= 0) all[k] = r; else all.push(r)
    all.sort((a, b) => a.id.localeCompare(b.id))
    fs.writeFileSync(RES, JSON.stringify(all, null, 1))
  }
  await L.closeAll().catch(() => {})
  process.exit(0)
})()
