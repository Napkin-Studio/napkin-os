#!/usr/bin/env node
// The device matrix (features/set-engine.clan done_when; PLAN §8 risk 6): the acceptance suites on a real GPU, run
// by a person on their own machine. Not CI. See CHECKLIST.md.
//
//   node acceptance/device-matrix/run.mjs --device chrome-gpu|chrome-d3d11|chrome-metal|chrome-gl|firefox
//                                         [--target package|prototype|…] [--only round8,fuzz] [--headed]
//
// It names the GPU the browser really drew with (WebGL's unmasked renderer: a run that says SwiftShader or
// llvmpipe did not test the device), runs the suites with timing rows measured (SET_BENCH_TIMING=1), and writes
// a record to device-matrix/records/<date>-<device>-<host>.json for the feature log.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { ACCEPTANCE, PACKAGE, startServer } from '../lib/serve.mjs'

const argv = process.argv.slice(2)
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i < 0 ? d : argv[i + 1] }
const device = opt('device')
if (!device) { console.error('--device chrome-gpu | chrome-d3d11 | chrome-metal | chrome-gl | firefox (CHECKLIST.md)'); process.exit(2) }
const target = opt('target', process.env.SET_TARGET || 'package')
const only = opt('only', '')
if (argv.includes('--headed')) process.env.SET_HEADED = '1'

let pwDir
for (const from of [path.join(PACKAGE, 'package.json'), import.meta.url]) { try { pwDir = path.dirname(createRequire(from).resolve('playwright/package.json')); break } catch { /* next */ } }
if (!pwDir) { console.error('playwright is not installed: npm ci in production-tool/set-engine'); process.exit(2) }
process.env.SET_DEVICE = device; process.env.SET_PW_REAL = pwDir
const pw = createRequire(import.meta.url)(path.join(ACCEPTANCE, 'lib', 'pw-shim', 'playwright', 'index.cjs'))

// 1. which GPU the page draws with
const server = await startServer(target)
let probe
try {
  const b = await pw.chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })   // the shim swaps these for the device's
  const page = await b.newPage({ viewport: { width: 1600, height: 900 } })
  await page.goto(server.page + '?w=1600&h=900')
  await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  probe = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2'), ext = gl?.getExtension('WEBGL_debug_renderer_info')
    return { ua: navigator.userAgent, vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl?.getParameter(gl.VENDOR), renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER), webgl2: !!gl, maxTexture: gl?.getParameter(gl.MAX_TEXTURE_SIZE) }
  })
  probe.browser = `${b.browserType().name()} ${b.version()}`
  await b.close()
} finally { await server.close() }
const software = /swiftshader|llvmpipe|softpipe|basic render|microsoft basic/i.test(probe.renderer || '')
console.log(`device ${device}: ${probe.browser}; GPU ${probe.vendor} / ${probe.renderer}${software ? '  <- a SOFTWARE renderer: this run does not test the device' : ''}`)

// 2. the suites, on that browser and GPU
const host = os.hostname().replace(/[^\w.-]+/g, '_'), day = new Date().toISOString().slice(0, 10)
const out = path.join(ACCEPTANCE, 'out', `device-${device}-${host}`)
const r = spawnSync(process.execPath, [path.join(ACCEPTANCE, 'run.mjs'), '--target', target, '--tier', 'pr', '--jobs', '1', '--out', out, ...(only ? ['--only', only] : [])],
  { stdio: 'inherit', env: { ...process.env, SET_BENCH_TIMING: '1' } })
const report = fs.existsSync(path.join(out, 'report.json')) ? JSON.parse(fs.readFileSync(path.join(out, 'report.json'), 'utf8')) : null

// 3. the record
const rec = {
  day, device, host, os: `${os.platform()} ${os.release()} ${os.arch()}`, cpus: os.cpus()[0]?.model, ...probe, software, target: report?.target,
  exit: r.status, suites: report && Object.fromEntries(Object.entries(report.suites).map(([s, v]) => [s, { counts: v.counts, fails: v.rows.filter((x) => x.outcome === 'FAIL').map((x) => `${x.id} [${x.bar}] ${x.status}: ${x.why || ''} ${x.obs || ''}`.trim().slice(0, 400)) }])),
}
const dir = path.join(ACCEPTANCE, 'device-matrix', 'records'); fs.mkdirSync(dir, { recursive: true })
const file = path.join(dir, `${day}-${device}-${host}.json`)
fs.writeFileSync(file, JSON.stringify(rec, null, 1) + '\n')
console.log(`\nrecord: ${path.relative(process.cwd(), file)}`)
console.log(`log it: FEATURE_AGENT=<you> scripts/feature log set-engine "device matrix ${device} (${probe.renderer}): exit ${r.status}; record ${path.relative(path.join(PACKAGE, '..', '..'), file)}"`)
process.exit(r.status ?? 1)
