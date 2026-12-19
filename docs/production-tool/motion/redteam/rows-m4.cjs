const L = require('./lib.cjs'), { card, R, iss, harness, svgData, fs, path } = L
const prepTime = async (spec) => { const { prepare } = await import(path.join(L.MOTION, 'engine/spec.js')); const t0 = Date.now(); const P = prepare(spec); return { ms: Date.now() - t0, P } }
const HD = { size: [1920, 1080] }

async function timed(id, spec, pick, extra = {}) {
  L.save(id.toLowerCase() + '.json', spec)
  const pre = await prepTime(spec)
  return harness(async ({ open, errors }) => {
    const A = await open(); const info = await A.load(spec)
    const N = info.frames || 1, idx = pick ? pick(N) : [Math.round(N * 0.25), 0, Math.round(N / 2), Math.round(N * 0.75), N - 1]
    const fr = []; for (const i of idx) { const t0 = Date.now(); const f = await A.frame(i, false); fr.push({ frame: i, ms: f.ms, wallMs: Date.now() - t0 }) }
    const loadTotal = pre.ms + info.loadMs
    const pass = loadTotal < 20000 && (extra.frameBar ? fr.every(extra.frameBar) : fr.every((f) => f.ms < 100))
    if (!pass) L.keepFail(id, [path.join(L.CASES, id.toLowerCase() + '.json')])
    return { pass, evidence: { spec: `cases/${id.toLowerCase()}.json`, nodePrepareMs: pre.ms, pageLoadMs: info.loadMs, loadTotalMs: loadTotal, layers: info.layers, ok: info.ok, frames: fr, issues: (info.issues || []).slice(0, 4).map((i) => `${i.level} ${i.check}: ${String(i.msg).slice(0, 160)}`), errors: errors.slice(0, 3) } }
  })
}
const full = (o) => ({ type: 'rect', w: 1, h: 1, ...o })
const rich = card([
  { id: 'bg', type: 'gradient', kind: 'radial', w: 1.2, h: 1, stops: [[0, '#2A1416'], [1, '#0F1114']] },
  { id: 'logo', type: 'logo3d', text: 'BRAND', size: 0.18, y: 0.3, color: '#E41E2B', animate: { rotY: [[0, -110], [1.8, 0, 'outCubic']] } },
  { id: 'title', type: 'text', text: 'Summer Sound Festival', size: 0.09, weight: 800, y: 0.55, reveal: 'words', stagger: 0.1, enter: { style: 'rise', dur: 0.7, ease: 'studio' } },
  { id: 'plate', type: 'text', text: 'Maya Okafor, head of programming', size: 0.035, x: 0.06, y: 0.82, anchor: 'left', align: 'left', w: 0.5, plate: { color: '#0F1114E6', pad: 0.015 }, start: 0.5, enter: 'slide-right' },
  { id: 'left', type: 'particles', kind: 'confetti', count: 300, seed: 7, area: [0, 1, 0.08, 0.02], direction: -60, spread: 40, speed: 2.4, size: 0.011, life: 3.8, colors: ['#E41E2B', '#F4F1EA', '#FFC83D'] },
  { id: 'right', type: 'particles', kind: 'confetti', count: 300, seed: 11, area: [0.92, 1, 0.08, 0.02], direction: -120, spread: 40, speed: 2.4, size: 0.011, life: 3.8, colors: ['#E41E2B', '#F4F1EA', '#2BB3A3'] },
  { id: 'tw', type: 'particles', kind: 'sparkle', count: 40, seed: 3, burst: false, area: [0.1, 0.1, 0.8, 0.6], size: 0.012, life: 1.2 },
], { ...HD, background: '#0F1114', duration: 4 })
const shadowRects = (dur) => card(Array.from({ length: 200 }, (_, i) => full({ id: 's' + i, color: '#E41E2B08', shadow: { color: '#000000cc', blur: 0.2, x: 0.01, y: 0.01 } })), { ...HD, background: '#0F1114', duration: dur })

module.exports = [
  { id: 'M4-01', bar: 'M4', retryOnFail: true, iso: 400000, fn: async () => {
    const spec = JSON.parse(fs.readFileSync(path.join(L.MOTION, 'specs/title.json'), 'utf8'))
    const pre = await prepTime(spec), load = await harness(async ({ open }) => (await (await open()).load(spec)).loadMs)
    const r = await R('m4-01', spec, { pages: 4 })
    const pass = pre.ms + load < 20000 && r.renderSecs < 60 && r.ms.max < 100
    return { pass, evidence: { loadMs: pre.ms + load, renderSecs: r.renderSecs, ms: r.ms, frames: r.frames } } } },
  { id: 'M4-02', bar: 'M4', retryOnFail: true, iso: 400000, fn: async () => {
    const spec = JSON.parse(fs.readFileSync(path.join(L.MOTION, 'specs/endcard-3d.json'), 'utf8'))
    const r = await R('m4-02', spec, { pages: 4 }); const slow = r.hashes.map((_, i) => i).filter(() => false)
    const rep = JSON.parse(fs.readFileSync(path.join(L.OUT, 'm4-02.mp4.report.json'), 'utf8'))
    const pass = r.ms.max < 100; if (!pass) L.keepFail('M4-02', [path.join(L.OUT, 'm4-02.mp4.report.json')])
    return { pass, evidence: { ms: r.ms, renderSecs: r.renderSecs, frames: r.frames, note: 'report.ms.max is the bar (a 1080p frame under 100 ms); the report keeps only mean and max', report: 'out/m4-02.mp4.report.json' } } } },
  { id: 'M4-03', bar: 'M4', retryOnFail: true, iso: 300000, fn: () => timed('M4-03', card([{ id: 'd', type: 'particles', kind: 'dust', count: 4000, size: 0.2, life: 4, speed: 0.5, colors: ['#ffffff80'] }], { ...HD, background: '#000000', duration: 4 })) },
  { id: 'M4-04', bar: 'M4', retryOnFail: true, iso: 300000, fn: () => timed('M4-04', shadowRects(4)) },
  { id: 'M4-05', bar: 'M4', retryOnFail: true, iso: 300000, fn: () => timed('M4-05', card(Array.from({ length: 200 }, (_, i) => full({ id: 'b' + i, color: '#ffffff08', enter: { style: 'blur', dur: 3.5 } })), { ...HD, background: '#0F1114', duration: 4 }), () => [30, 25, 35, 28, 32]) },
  { id: 'M4-06', bar: 'M4', retryOnFail: true, iso: 300000, fn: () => timed('M4-06', card(Array.from({ length: 200 }, (_, i) => ({ id: 'g' + i, type: 'logo3d', text: 'ABCDEFGHIJKLMNOPQRSTUVWX', size: 0.05, x: 0.5, y: (i % 20) / 20 + 0.025, animate: { rotY: [[0, -30], [4, 30]] } })), { ...HD, background: '#0F1114', duration: 4 })), onTimeout: () => ({ spec: 'cases/m4-06.json', note: '200 logo3d layers of 24 letters: load + 5 frames did not finish in 300 s' }) },
  { id: 'M4-07', bar: 'M4', retryOnFail: true, iso: 300000, fn: () => timed('M4-07', card(Array.from({ length: 200 }, (_, i) => ({ id: 't' + i, type: 'text', text: ('Lorem ipsum dolor sit amet consectetur ').repeat(11).slice(0, 400), size: 0.02, w: 1, maxLines: 6, y: (i % 10) / 10 + 0.05, reveal: 'letters', stagger: 0.005, enter: 'fade' })), { ...HD, background: '#000000', duration: 4 })) },
  { id: 'M4-08', bar: 'M4', retryOnFail: true, iso: 300000, fn: () => timed('M4-08', card([
    { id: 'bg', type: 'gradient', kind: 'radial', w: 1.2, h: 1, stops: [[0, '#2A1416'], [1, '#0F1114']] },
    { id: 'title', type: 'text', text: 'Summer Sound Festival', size: 0.1, weight: 800, reveal: 'words', enter: 'rise' },
    { id: 'bar', type: 'rect', y: 0.36, w: 0.06, h: 0.008, color: '#E41E2B', enter: 'wipe-left' },
    { id: 'p', type: 'particles', kind: 'confetti', count: 500, life: 5 }], { size: [3840, 2160], fps: 60, background: '#0F1114', duration: 60 }), (N) => [Math.round(N / 2), 0, 60, N - 61, N - 1], { frameBar: (f) => f.wallMs < 10000 }) },
  { id: 'M4-09', bar: 'M4', retryOnFail: true, iso: 300000, fn: () => { const lay = { id: 'r', type: 'rect', color: '#ffffff' }; for (let i = 0; i < 50; i++) lay['k' + i + 'x'.repeat(100000)] = 1; return timed('M4-09', card([lay], { ...HD, background: '#000000', duration: 1 }), () => [0]) }, onTimeout: () => ({ note: '50 unknown field names of 100,000 characters: the "did you mean" edit distance (near()) is O(name length x field names) per unknown field, in Node and again in the page' }) },
  { id: 'M4-10', bar: 'M4', retryOnFail: true, iso: 300000, fn: () => {
    const assets = {}; for (let k = 0; k < 8; k++) assets['s' + k] = svgData(`<svg xmlns="http://www.w3.org/2000/svg" width="8192" height="8192"><defs><radialGradient id="g"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#${(k * 0x1f3a7b % 0xffffff).toString(16).padStart(6, '0')}"/></radialGradient></defs><rect width="8192" height="8192" fill="url(#g)"/>${Array.from({ length: 50 }, (_, j) => `<circle cx="${(j * 977) % 8192}" cy="${(j * 1531) % 8192}" r="400" fill="#000" fill-opacity="0.3"/>`).join('')}</svg>`)
    return timed('M4-10', card(Array.from({ length: 200 }, (_, i) => ({ id: 'i' + i, type: 'image', src: 's' + (i % 8), w: 0.5, x: (i % 10) / 10 + 0.05, y: Math.floor(i / 10) / 20 + 0.025, rotate: i })), { ...HD, background: '#000000', duration: 2, extra: { assets } }))
  } },
  { id: 'M4-11', bar: 'M4', retryOnFail: true, iso: 900000, fn: async () => { const r = await R('m4-11', rich, { pages: 4 }); const pass = r.renderSecs < 60 && r.ms.max < 100; if (!pass) L.keepFail('M4-11', [path.join(L.CASES, 'm4-11.json'), path.join(L.OUT, 'm4-11.mp4.report.json')]); return { pass, evidence: { spec: 'cases/m4-11.json', renderSecs: r.renderSecs, ms: r.ms, frames: r.frames, issues: iss(r) } } } },
  { id: 'M4-12', bar: 'M4', retryOnFail: true, iso: 900000, fn: async () => { const r = await R('m4-12', shadowRects(4), { pages: 4 }); const pass = r.renderSecs < 60; if (!pass) L.keepFail('M4-12', [path.join(L.CASES, 'm4-12.json'), path.join(L.OUT, 'm4-12.mp4.report.json')]); return { pass, evidence: { spec: 'cases/m4-12.json', renderSecs: r.renderSecs, ms: r.ms, frames: r.frames } } }, onTimeout: () => ({ spec: 'cases/m4-12.json', note: 'render of a 4 s 1080p card of 200 shadowed rects did not finish in 900 s' }) },
  { id: 'M4-13', bar: 'M4', fn: async () => { const keys = (lo, hi) => Array.from({ length: 64 }, (_, k) => [k * 4 / 64, lo + ((k * 37) % 64) / 63 * (hi - lo)]); const spec = card(Array.from({ length: 200 }, (_, i) => ({ id: 'a' + i, type: 'rect', w: 0.05, h: 0.05, color: '#ffffff', animate: { x: keys(0, 1), y: keys(0, 1), scale: keys(0.5, 2), scaleX: keys(0.5, 1.5), scaleY: keys(0.5, 1.5), rotate: keys(-360, 360), opacity: keys(0, 1), progress: keys(0, 1) } })), { ...HD, background: '#000000', duration: 4 }); const P = (await prepTime(spec)).P; return { pass: false, verdict: 'VOID', evidence: { void: 'harness input error: the spec is over LIMITS.nodes (200,000 values), so it is not "within the limits"; the engine refused it whole, as it should', prepareOk: P.ok, issues: P.issues.map((i) => i.check + ': ' + i.msg), replacedBy: 'M4-15' } } } },
  { id: 'M4-15', bar: 'M4', added: 'after', retryOnFail: true, iso: 300000, fn: () => { const keys = (lo, hi) => Array.from({ length: 64 }, (_, k) => [k * 4 / 64, lo + ((k * 37) % 64) / 63 * (hi - lo)]); return timed('M4-15', card(Array.from({ length: 100 }, (_, i) => ({ id: 'a' + i, type: 'rect', w: 0.05, h: 0.05, color: '#ffffff', animate: { x: keys(0, 1), y: keys(0, 1), scale: keys(0.5, 2), scaleX: keys(0.5, 1.5), scaleY: keys(0.5, 1.5), rotate: keys(-360, 360), opacity: keys(0, 1), progress: keys(0, 1) } })), { ...HD, background: '#000000', duration: 4 })) } },
  { id: 'M4-14', bar: 'M4', added: 'after', retryOnFail: true, iso: 400000, fn: async () => {
    const specs = { baseline: card([full({ id: 'one', color: '#E41E2B' })], { ...HD, background: '#000000', duration: 4 }),
      'M4-03 particles': card([{ id: 'd', type: 'particles', kind: 'dust', count: 4000, size: 0.2, life: 4, speed: 0.5, colors: ['#ffffff80'] }], { ...HD, background: '#000000', duration: 4 }),
      'M4-04 shadows': shadowRects(4),
      'M4-05 blur': card(Array.from({ length: 200 }, (_, i) => full({ id: 'b' + i, color: '#ffffff08', enter: { style: 'blur', dur: 3.5 } })), { ...HD, background: '#0F1114', duration: 4 }) }
    // the readback: draw again, then time getImageData(0,0,1,1) on the engine's own canvas (reached through MOTION.stats(), which reads it)
    const real = {}
    await harness(async ({ open }) => { for (const [k, s] of Object.entries(specs)) { const A = await open(); await A.load(s); real[k] = []; for (const i of [30, 31, 32]) real[k].push(await A.eval((i) => { const t0 = performance.now(); const r = window.MOTION.frame(i); const t1 = performance.now(); window.MOTION.stats(); const t2 = performance.now(); return { reportMs: r.ms, frameAndRasterMs: +(t2 - t0).toFixed(1), statsOnlyMsNote: 'stats() = draw the frame into a 64x36 canvas + read it' } }, i)) } })
    const bad = Object.entries(real).filter(([k]) => k !== 'baseline').filter(([, v]) => v.some((x) => x.frameAndRasterMs >= 100))
    return { pass: bad.length === 0, evidence: { measured: real, method: 'MOTION.frame(i) then MOTION.stats() (which draws the engine canvas into a 64x36 canvas and reads it back, forcing the deferred raster); the baseline spec (one rect) shows the fixed cost of stats()', over100: bad.map(([k]) => k) } }
  } },
]
