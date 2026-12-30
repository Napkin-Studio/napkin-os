#!/usr/bin/env node
// The engine in a real browser (headless Chromium on SwiftShader, the GPU the acceptance suites are measured on):
//   1. each material the engine patches through onBeforeCompile (render/batch.ts withUvRect, render/crowd.ts crowd
//      and crowdDepth) renders its probe scene to the golden pixel hash (harness/probe.ts), and lights pixels;
//   2. festival v1 and v2 build through the harness page without failing, with the prototype's compile counts.
//   3. the atlas upload (pages and swapped cells sent as bytes in bands, render/bands.ts) keeps a picture the right
//      way up and round.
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
  // 3. the atlas upload (render/bands.ts: a page sent as bytes a band of rows at a time, flipped; a replaced cell the
  //    same way): a four-colour picture on an LED wall comes out the right way up and round, built and after a swap
  const quad = await page.evaluate(async () => {
    const pic = (a, b, c, d) => { const cv = document.createElement('canvas'); cv.width = 800; cv.height = 450; const g = cv.getContext('2d'); [[a, 0, 0], [b, 400, 0], [c, 0, 225], [d, 400, 225]].forEach(([f, x, y]) => { g.fillStyle = f; g.fillRect(x, y, 400, 225) }); return cv }
    const plan = { name: 'quad', site: { w: 60, d: 40 }, items: [{ id: 'w', kind: 'led_wall', at: [0, 0], w: 12, h: 6.75, lift: 1, face: 'south', art: { face: { image: 'k' } } }], cameras: [{ name: 'c', pos: [0, 4.4, 13], look: [0, 4.4, 0], fov: 50 }] }
    const where = () => {
      window.shoot('c'); const d = window.pixels(), W = window.SET.W, sum = {}
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i], g = d[i + 1], b = d[i + 2], hi = Math.max(r, g, b); if (hi < 90) continue
        const k = g > 2 * r && b > 2 * r && Math.abs(g - b) < 0.35 * hi ? 'cyan' : r > 2 * g && r > 2 * b ? 'red' : g > 2 * r && g > 2 * b ? 'green' : b > 2 * r && b > 2 * g ? 'blue' : null
        if (!k) continue; const s = (sum[k] ||= [0, 0, 0]), p = i / 4; s[0] += p % W; s[1] += Math.floor(p / W); s[2]++
      }
      return Object.fromEntries(Object.entries(sum).map(([k, [x, y, n]]) => [k, [Math.round(x / n), Math.round(y / n), n]]))
    }
    const r = await window.runPlan(plan, { images: { k: pic('#ff0000', '#00ff00', '#0000ff', '#00ffff') } })
    const built = where()
    const id = [...window.SET.last.atlas.byId.keys()].map(String).find((k) => k === 'w' || k.startsWith('w.'))
    const x = window.SET.last.atlas.replace(id, pic('#0000ff', '#00ffff', '#ff0000', '#00ff00')); if (x?.done) await x.done
    await new Promise((res) => setTimeout(res, 1500))   // the swapped cell goes up in bands; the shot must not send it whole
    return { failed: r.failed, built, swapped: where() }
  })
  const placed = (q, tl, tr, bl, br) => [tl, tr, bl, br].every((k) => q[k]?.[2] > 200) && q[tl][1] < q[bl][1] && q[tr][1] < q[br][1] && q[tl][0] < q[tr][0] && q[bl][0] < q[br][0]
  ok(!quad.failed && placed(quad.built, 'red', 'green', 'blue', 'cyan'), `atlas page upload: the picture the right way up and round ${JSON.stringify(quad.built)}`)
  ok(placed(quad.swapped, 'blue', 'cyan', 'red', 'green'), `atlas cell upload after a swap: the right way up and round ${JSON.stringify(quad.swapped)}`)
  //    and byte for byte: every row of a cell in the texture is its canvas row, flipped (a band flipped wrong inside
  //    itself keeps the picture's quadrants in place, so the texture is read back through a framebuffer)
  const bytes = await page.evaluate(async () => {
    const S = window.SET, R = S.S.renderer, gl = R.getContext()
    const grad = (k) => { const cv = document.createElement('canvas'); cv.width = 640; cv.height = 600; const g = cv.getContext('2d'); for (let y = 0; y < 600; y++) { g.fillStyle = `rgb(${(y * k) % 256},${(y * 7) % 256},${255 - (y % 256)})`; g.fillRect(0, y, 640, 1) } return cv }
    const plan = { name: 'grad', site: { w: 60, d: 40 }, items: [{ id: 'g', kind: 'led_wall', at: [0, 0], w: 8, h: 7.5, lift: 1, face: 'south', art: { face: { image: 'k', fit: 'stretch' } } }], cameras: [{ name: 'c', pos: [0, 4, 14], look: [0, 4, 0], fov: 55 }] }
    const check = () => {
      const a = S.last.atlas, id = [...a.byId.keys()].map(String).find((k) => k === 'g' || k.startsWith('g.')), { cell } = a.byId.get(id)
      const tx = a.pages[cell.p], cv = a.canvases[cell.p], H = cv.height, glTex = R.properties.get(tx).__webglTexture
      const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, glTex, 0)
      const x = cell.x + Math.floor(cell.w / 2), want = cv.getContext('2d').getImageData(x, cell.y, 1, cell.h).data, got = new Uint8Array(cell.h * 4)
      gl.readPixels(x, H - cell.y - cell.h, 1, cell.h, gl.RGBA, gl.UNSIGNED_BYTE, got)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb); R.state.reset?.()
      let bad = 0; for (let r = 0; r < cell.h; r++) for (let c = 0; c < 3; c++) if (Math.abs(got[(cell.h - 1 - r) * 4 + c] - want[r * 4 + c]) > 1) { bad++; break }
      return { rows: cell.h, bad }
    }
    const r = await window.runPlan(plan, { images: { k: grad(3) } }); window.shoot('c')
    const built = check()
    const id = [...S.last.atlas.byId.keys()].map(String).find((k) => k === 'g' || k.startsWith('g.'))
    const x = S.last.atlas.replace(id, grad(5)); if (x?.done) await x.done
    await new Promise((res) => setTimeout(res, 1500)); window.shoot('c')
    return { failed: r.failed, built, swapped: check() }
  })
  ok(!bytes.failed && bytes.built.rows > 300 && bytes.built.bad === 0, `atlas page upload: every row of a cell is its canvas row, flipped ${JSON.stringify(bytes.built)}`)
  ok(bytes.swapped.rows > 300 && bytes.swapped.bad === 0, `atlas cell upload after a swap: every row is its canvas row, flipped ${JSON.stringify(bytes.swapped)}`)
  ok(!errors.length, `no page errors${errors.length ? ': ' + errors.join('; ') : ''}`)
  if (RECORD) { fs.writeFileSync(GOLDEN, JSON.stringify({ three: JSON.parse(fs.readFileSync(path.join(PKG, 'node_modules', 'three', 'package.json'), 'utf8')).version, probes: got }, null, 1) + '\n'); console.log(`recorded ${GOLDEN}`) }
} finally { await browser.close(); await srv.close() }
process.exit(failed ? 1 : 0)
