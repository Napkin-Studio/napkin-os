#!/usr/bin/env node
// The engine in a real browser (headless Chromium on SwiftShader, the GPU the acceptance suites are measured on):
//   1. each material the engine patches through onBeforeCompile (render/batch.ts withUvRect, render/crowd.ts crowd
//      and crowdDepth) renders its probe scene to the golden pixel hash (harness/probe.ts), and lights pixels;
//   2. festival v1 and v2 build through the harness page without failing, with the prototype's compile counts.
// `node test/browser/run.mjs --record` writes the hashes to pixels.golden.json (after a reviewed three upgrade).
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url)), PKG = path.resolve(HERE, '..', '..')
const GOLDEN = path.join(HERE, 'pixels.golden.json'), RECORD = process.argv.includes('--record')
const require = createRequire(path.join(PKG, 'package.json'))
let playwright
try { playwright = require('playwright') } catch { /* below: NODE_PATH, or the machine's tools */ }
if (!playwright) { for (const d of [...(process.env.NODE_PATH || '').split(path.delimiter), '/opt/node-tools/node_modules']) { try { playwright = createRequire(path.join(d, 'x.js'))('playwright'); break } catch { /* next */ } } }
if (!playwright) { console.error('playwright is not installed (npm ci)'); process.exit(2) }

const { start } = await import(pathToFileURL(path.join(PKG, 'harness', 'serve.mjs')).href)
const srv = await start({ port: 0 })
const browser = await playwright.chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
let failed = 0
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) failed++ }
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } })
  const errors = []; page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto(srv.url + '?w=800&h=450')
  await page.waitForFunction(() => window.ready === true, null, { timeout: 60000 })
  const golden = fs.existsSync(GOLDEN) ? JSON.parse(fs.readFileSync(GOLDEN, 'utf8')) : { probes: {} }
  const got = {}
  for (const name of await page.evaluate(() => window.__set.materialProbe.names)) {
    const d = await page.evaluate((n) => window.__set.materialProbe.detail(n), name)
    got[name] = d.hash
    ok(d.lit > 500, `probe ${name}: ${d.lit} pixels lit`)
    if (!RECORD) ok(golden.probes[name] === d.hash, `probe ${name}: hash ${d.hash} (golden ${golden.probes[name]})`)
  }
  const fest = JSON.parse(fs.readFileSync(path.join(PKG, 'test', 'golden', 'festival.json'), 'utf8'))
  for (const k of ['v1', 'v2']) {
    const r = await page.evaluate(async (p) => { const r = await window.runPlan(p); const shot = window.shoot(r.cams[0]); return { r: { failed: r.failed, parts: r.parts, people: r.people, passes: r.passes, atlas: r.atlas, issues: r.issues.map((i) => i.check) }, hash: window.hashPixels(), calls: shot.calls } }, fest[k].plan)
    const want = fest[k].digest
    ok(!r.r.failed, `festival ${k} builds (${r.r.parts} parts, ${r.r.people} people, ${r.r.atlas.pages} atlas pages, ${r.calls} draw calls)`)
    ok(r.r.parts === want.parts && r.r.people === want.spots, `festival ${k}: the prototype's counts (${want.parts} parts, ${want.spots} people)`)
  }
  ok(!errors.length, `no page errors${errors.length ? ': ' + errors.join('; ') : ''}`)
  if (RECORD) { fs.writeFileSync(GOLDEN, JSON.stringify({ three: JSON.parse(fs.readFileSync(path.join(PKG, 'node_modules', 'three', 'package.json'), 'utf8')).version, probes: got }, null, 1) + '\n'); console.log(`recorded ${GOLDEN}`) }
} finally { await browser.close(); await srv.close() }
process.exit(failed ? 1 : 0)
