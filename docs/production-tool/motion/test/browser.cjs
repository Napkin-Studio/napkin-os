// Browser tests: determinism, every check firing on a card made to fail it, the good cards passing, and a fuzzer.
//   node test/browser.cjs [fuzzCount]
const fs = require('fs'), path = require('path')
const { render, startServer, closeAll } = require('../tools/render.cjs')
const { chromium } = require('playwright')
const ROOT = path.join(__dirname, '..'), OUT = path.join(ROOT, 'out', 'test'); fs.mkdirSync(OUT, { recursive: true })
const results = []; const rec = (group, name, pass, info = '') => { results.push({ group, name, pass, info }); if (!pass) console.log('FAIL', group, name, info) }
const spec = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'specs', f), 'utf8'))
const small = (layers, extra = {}) => ({ motion: 1, size: [640, 360], fps: 24, duration: 1, background: '#111111', layers, ...extra })

;(async () => {
  // ---- 1. determinism: 1 page vs 4 pages (different frame order per page), and a fresh browser ------------------
  for (const f of ['title.json', 'endcard-3d.json', 'confetti.json', 'lower-third.json']) {
    const s = spec(f); s.size = [960, 540]
    const a = await render(s, path.join(OUT, `det-a-${f}.mov`), { pages: 1 })
    const b = await render(s, path.join(OUT, `det-b-${f}.mov`), { pages: 4 })
    await closeAll()
    const c = await render(s, path.join(OUT, `det-c-${f}.mov`), { pages: 3 })
    const same = a.hashes.length > 0 && a.hashes.every((h, i) => h === b.hashes[i] && h === c.hashes[i])
    const diff = a.hashes.filter((h, i) => h !== b.hashes[i] || h !== c.hashes[i]).length
    rec('determinism', f, same, `${diff} of ${a.hashes.length} frames differ`)
  }
  // ---- 2. every check fires on a card made to fail it ------------------------------------------------------------
  const T = (o) => ({ type: 'text', text: 'Hello there', size: 0.08, color: '#ffffff', ...o })
  const want = [
    ['text_cut', small([T({ text: 'A very long headline that cannot possibly fit', w: 0.1, h: 0.05, maxLines: 1 })])],
    ['text_shrunk', small([T({ text: 'Quite a long headline here', size: 0.2, w: 0.5 })])],
    ['text_small', small([T({ size: 0.012, minSize: 0.012 })])],
    ['text_hyphenated', small([T({ text: 'Supercalifragilisticexpialidocious', size: 0.1, w: 0.3, maxLines: 3, h: 0.5 })])],
    ['font_fallback', small([T({ text: '你好世界 hello' })])],
    ['font_missing', small([{ type: 'logo3d', text: '你好' }])],
    ['read_time', small([T({ text: 'Eight words that nobody could read this fast', size: 0.05 })], { duration: 0.6 })],
    ['safe_area', small([T({ x: 0.02, anchor: 'left', align: 'left', w: 0.3, size: 0.05 })])],
    ['off_frame', small([T({ x: -0.05, anchor: 'left', align: 'left', w: 0.3, size: 0.05 })])],
    ['text_overlap', small([T({ id: 'a' }), T({ id: 'b', y: 0.52 })])],
    ['contrast', small([T({ color: '#2a2a2a' })])],
    ['contrast_unknown', small([T({ color: '#9a9a9a' })], { background: undefined })],
    ['off_palette', small([T({ color: '#00ff00' })], { palette: { ink: '#111111' } })],
    ['flashes', small([{ type: 'rect', w: 1, h: 1, color: '#ffffff', animate: { opacity: [...Array(20)].map((_, i) => [i * 0.05, i % 2]) } }], { background: '#000000' })],
    ['stinger_gap', small([{ type: 'rect', w: 0.5, h: 1, x: 0.25, color: '#ff0000' }], { background: undefined, cover: [0.2, 0.6] })],
    ['blank', small([{ type: 'rect', x: 2.9, w: 0.05, h: 0.05 }], { background: undefined })],
  ]
  for (const [check, s] of want) {
    if (s.background === undefined) delete s.background
    const r = await render(s, path.join(OUT, `check-${check}.mov`), { pages: 2 })
    rec('check fires', check, r.issues.some((i) => i.check === check), JSON.stringify(r.issues.map((i) => i.check)))
  }
  // ---- 2b. and stays quiet when the problem is not in the drawn result ----------------------------------------------
  const quiet = [
    ['text_overlap', 'boxes meet, letters apart', small([T({ id: 'a', text: 'OVERLAPPING', rotate: 35 }), T({ id: 'b', text: 'ok', size: 0.03, x: 0.61, y: 0.35 })])],
    ['contrast', 'plated text: the mask sits on the letters', small([T({ id: 'p', text: 'Maya Okafor', color: '#FFFFFF', size: 0.05, plate: { color: '#0F1114E6', pad: 0.03 } })])],
    ['logo_glyph', 'every Latin letter at 700', small([{ type: 'logo3d', text: 'NORTHWIND HX™>', size: 0.12 }])],
    ['logo_glyph', 'every Latin letter at 100', small([{ type: 'logo3d', text: 'ABCDEFGHIJKLMNOPQRSTUVWX', size: 0.05, weight: 100 }])],
  ]
  for (const [check, name, s] of quiet) {
    const r = await render(s, path.join(OUT, `quiet-${check}-${name.replace(/\W+/g, '-')}.mov`), { pages: 2 })
    rec('check quiet', `${check}: ${name}`, !r.issues.some((i) => i.check === check), JSON.stringify(r.issues.map((i) => i.check)))
  }
  // ---- 3. the good cards raise no errors -------------------------------------------------------------------------
  for (const f of fs.readdirSync(path.join(ROOT, 'specs')).filter((f) => f.endsWith('.json'))) {
    const r = await render(spec(f), path.join(OUT, `good-${f}.mov`), { pages: 4 })
    const errs = r.issues.filter((i) => i.level === 'error')
    rec('good cards', f, r.ok && !errs.length && !r.errors.length, JSON.stringify([...errs.map((i) => i.msg), ...r.errors]))
  }
  // ---- 4. the same card at other shapes: 9:16 and 1:1 still fit -------------------------------------------------
  for (const [w, h] of [[1080, 1920], [1080, 1080]]) {
    const s = spec('title.json'); s.size = [w, h]
    const r = await render(s, path.join(OUT, `shape-${w}x${h}.mov`), { pages: 4 })
    rec('shapes', `${w}x${h}`, !r.issues.some((i) => ['text_cut', 'off_frame'].includes(i.check)), JSON.stringify(r.issues.map((i) => i.check)))
  }
  // ---- 5. fuzz: mutated real specs never break the page ------------------------------------------------------------
  const N = +process.argv[2] || 300
  const seeds = fs.readdirSync(path.join(ROOT, 'specs')).filter((f) => f.endsWith('.json')).map(spec)
  const { srv, url } = await startServer()
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  let page = null, pageErrors = []
  const fresh = async () => { if (page) await page.close(); page = await b.newPage(); page.on('pageerror', (e) => pageErrors.push(e.message)); await page.goto(url); await page.waitForFunction(() => window.ready === true) }
  await fresh()
  let R = 12345; const rnd = () => { R = (R * 1103515245 + 12345) & 0x7fffffff; return R / 0x7fffffff }
  const pick = (a) => a[Math.floor(rnd() * a.length)]
  const JUNK = () => pick([null, -1e308, 1e308, -1, 0, 0.5, 2, 1e6, '', 'NaN', 'x'.repeat(3000), [], {}, true, [1, 2, 3], { a: 1 }, '\u202Eevil\u200B', '😀👨‍👩‍👧'.repeat(50), 'e\u0301\u0301\u0301\u0301\u0301', '#ff', '#ff00ff', 'accent', 'layer[0]', [[0, 0], [1, 1]], [[1, 0], [0, 1]], [...Array(1000)].map(() => rnd()), 'center', 'rise', 'confetti', 'logo3d', 'text'])
  const paths = (o, pre = [], out = []) => { if (o && typeof o === 'object') for (const k of Object.keys(o)) { out.push([...pre, k]); paths(o[k], [...pre, k], out) } return out }
  let crashes = 0, hangs = 0, badIssues = 0, maxMs = 0, loaded = 0
  for (let n = 0; n < N; n++) {
    const s = JSON.parse(JSON.stringify(pick(seeds)))
    const muts = 1 + Math.floor(rnd() * 6)
    for (let m = 0; m < muts; m++) {
      const ps = paths(s); if (!ps.length) break
      const p = pick(ps), parent = p.slice(0, -1).reduce((o, k) => o?.[k], s), k = p[p.length - 1]
      if (!parent || typeof parent !== 'object') continue
      const op = rnd()
      if (op < 0.6) parent[k] = JUNK(); else if (op < 0.75) delete parent[k]
      else if (op < 0.85 && Array.isArray(s.layers) && s.layers.length) s.layers.push(...Array(Math.floor(rnd() * 60)).fill(pick(s.layers)))
      else if (op < 0.93 && Array.isArray(s.layers)) s.layers.push({ type: pick(['text', 'rect', 'ellipse', 'line', 'particles', 'gradient', 'logo3d', 'image']), [pick(['text', 'count', 'size', 'w', 'kind', 'stops', 'from'])]: JUNK() })
      else s.duration = pick([0.1, 0.5, 60, 61, -1])
    }
    s.size = [480, 270]
    const before = pageErrors.length
    const r = await Promise.race([
      page.evaluate(async (sp) => {
        const info = await window.MOTION.load(sp); if (!info.ok) return { info, ms: 0 }
        let ms = 0; for (const f of [0, Math.floor(info.frames / 2), info.frames - 1]) ms = Math.max(ms, window.MOTION.frame(f).ms)
        const pc = window.MOTION.pixelChecks(); return { info: { ...info, issues: [...info.issues, ...pc.issues] }, ms }
      }, JSON.stringify(s)).catch((e) => ({ crash: e.message })),
      new Promise((res) => setTimeout(() => res({ hang: true }), 30000)),
    ])
    if (r.hang) { hangs++; console.log('HANG', n); await fresh(); continue }
    if (r.crash) { crashes++; if (crashes < 6) console.log('CRASH', n, r.crash.slice(0, 200)); fs.writeFileSync(path.join(OUT, `fuzz-crash-${n}.json`), JSON.stringify(s)); await fresh(); continue }
    if (pageErrors.length > before) { crashes++; console.log('PAGEERROR', n, pageErrors[pageErrors.length - 1].slice(0, 200)); fs.writeFileSync(path.join(OUT, `fuzz-crash-${n}.json`), JSON.stringify(s)) }
    if (r.info.ok) loaded++
    for (const i of r.info.issues || []) if (!['check', 'id', 'level', 'msg'].every((x) => typeof i[x] === 'string') || !['error', 'warn'].includes(i.level)) { badIssues++; break }
    maxMs = Math.max(maxMs, r.ms)
  }
  rec('fuzz', `${N} mutated specs: crashes`, crashes === 0, `${crashes}`)
  rec('fuzz', 'hangs', hangs === 0, `${hangs}`)
  rec('fuzz', 'issue shape', badIssues === 0, `${badIssues}`)
  console.log(JSON.stringify({ fuzz: { N, loaded, crashes, hangs, badIssues, maxFrameMs: maxMs } }))
  await b.close(); srv.close()
  const pass = results.filter((r) => r.pass).length
  console.log(JSON.stringify({ browser: { pass, fail: results.length - pass } }))
  fs.writeFileSync(path.join(OUT, 'browser-results.json'), JSON.stringify(results, null, 1))
  await closeAll(); process.exit(0)
})().catch(async (e) => { console.error(e); await closeAll(); process.exit(1) })
