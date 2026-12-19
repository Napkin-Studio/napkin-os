// Render a motion spec to a clip.
//   node render.cjs <spec.json> <out.mov|out.mp4> [--pages 4] [--keep] [--sheet]
// A spec with a transparent background renders to ProRes 4444 (.mov, with its alpha) for overlays and stingers;
// an opaque one to H.264 (.mp4). Also writes <out>.report.json: the issues, timing, frame hashes.
// Exported: render(spec, out, opts) -> report, and startServer().
const fs = require('fs'), path = require('path'), crypto = require('crypto'), http = require('http'), { execFileSync } = require('child_process')
const { chromium } = require('playwright')
const ROOT = path.join(__dirname, '..')
const ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--font-render-hinting=none', '--disable-lcd-text']

// A tiny static server for the engine folder (each render tool owns its own port, so runs don't share state)
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.ttf': 'font/ttf', '.json': 'application/json' }
function startServer() {
  return new Promise((res) => {
    const srv = http.createServer((q, r) => {
      const p = path.normalize(decodeURIComponent(q.url.split('?')[0])).replace(/^(\.\.[/\\])+/, '')
      const f = path.join(ROOT, p)
      if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end() }
      r.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r)
    })
    srv.listen(0, '127.0.0.1', () => res({ srv, url: `http://127.0.0.1:${srv.address().port}/engine/motion.html` }))
  })
}
let shared = null
async function browser() { if (!shared) shared = await chromium.launch({ args: ARGS }); return shared }
async function closeAll() { if (shared) { await shared.close(); shared = null } }

async function render(spec, out, opts = {}) {
  const pages = opts.pages || 4, t0 = Date.now()
  // the validator runs here first: a spec too big or too deep never reaches the page (copying it there could
  // overflow the stack), and the page is sent text, not a live object
  const { prepare } = await import('../engine/spec.js')
  const pre = prepare(spec)
  if (!pre.ok) return { spec: null, ok: false, issues: pre.issues, out: null, frames: 0, ms: {}, hashes: [], errors: [] }
  spec = JSON.stringify(spec)
  const { srv, url } = await startServer()
  const b = await browser()
  const frameDir = out + '.frames'; fs.rmSync(frameDir, { recursive: true, force: true }); fs.mkdirSync(frameDir, { recursive: true })
  const ps = [], errors = []
  try {
    for (let i = 0; i < pages; i++) {
      const p = await b.newPage({ viewport: { width: 320, height: 200 } })
      p.on('pageerror', (e) => errors.push(e.message)); p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
      await p.goto(url); await p.waitForFunction(() => window.ready === true, null, { timeout: 60000 })
      ps.push(p)
    }
    const infos = await Promise.all(ps.map((p) => p.evaluate((s) => window.MOTION.load(s), spec)))
    const info = infos[0]
    const report = { spec: pre.spec.name, ok: info.ok, issues: info.issues || [], out: null, frames: 0, ms: {}, hashes: [], errors }
    if (!info.ok) return report
    const pc = await ps[0].evaluate(() => window.MOTION.pixelChecks()); report.issues.push(...pc.issues)
    const save = (u, f) => { fs.writeFileSync(f, Buffer.from(u.split(',')[1], 'base64')); return f }
    report.texts = pc.texts.map((x, k) => ({ ...x, under: x.under ? save(x.under, `${out}.under${k}.png`) : null, mask: x.mask ? save(x.mask, `${out}.mask${k}.png`) : null }))
    const N = info.frames, stats = new Array(N), ms = new Array(N)
    // frames dealt round-robin to the pages; each frame is drawn alone (no state carries between frames)
    await Promise.all(ps.map(async (p, k) => {
      for (let f = k; f < N; f += pages) {
        const r = await p.evaluate((i) => { const r = window.MOTION.frame(i); return { ms: r.ms, png: window.MOTION.png(), st: window.MOTION.stats() } }, f)
        const buf = Buffer.from(r.png.split(',')[1], 'base64')
        fs.writeFileSync(path.join(frameDir, `f${String(f).padStart(5, '0')}.png`), buf)
        stats[f] = r.st; ms[f] = r.ms; report.hashes[f] = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16)
      }
    }))
    report.frames = N; report.ms = { mean: +(ms.reduce((a, b) => a + b, 0) / N).toFixed(1), max: Math.max(...ms) }
    report.issues.push(...frameChecksNode(stats, info))
    // encode
    const alpha = info.transparent && !/\.mp4$/.test(out)
    const enc = alpha ? ['-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', '-vendor', 'apl0'] : ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '16', '-preset', 'medium']
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(info.fps), '-i', path.join(frameDir, 'f%05d.png'), ...enc, out])
    report.out = out; report.alpha = alpha; report.size = info.size; report.fps = info.fps; report.duration = info.duration; report.cover = info.cover
    report.renderSecs = +((Date.now() - t0) / 1000).toFixed(1)
    if (opts.sheet) sheet(frameDir, N, out + '.sheet.png', info)
    if (!opts.keep) fs.rmSync(frameDir, { recursive: true, force: true })
    fs.writeFileSync(out + '.report.json', JSON.stringify(report, null, 1))
    return report
  } finally { for (const p of ps) await p.close().catch(() => {}); srv.close() }
}

// frame-level checks, in node: flashes and the stinger's cover
function flashesNode(frames, fps) {
    const regions = frames[0].length, worst = { count: 0, at: 0 }
    for (let r = 0; r < regions; r++) {
      const ev = []; let lo = frames[0][r], hi = frames[0][r], dir = 0
      for (let f = 1; f < frames.length; f++) {
        const v = frames[f][r]
        if (dir >= 0 && v < hi - 0.1 && Math.min(v, hi) < 0.8) { ev.push(f); dir = -1; lo = v; hi = v }
        else if (dir <= 0 && v > lo + 0.1 && Math.min(v, lo) < 0.8) { ev.push(f); dir = 1; hi = v; lo = v }
        hi = Math.max(hi, v); lo = Math.min(lo, v)
      }
      for (let i = 0; i < ev.length; i++) { let j = i; while (j < ev.length && ev[j] - ev[i] < fps) j++; const c = Math.floor((j - i) / 2); if (c > worst.count) { worst.count = c; worst.at = ev[i] / fps; worst.region = r } }
    }
    return worst
  }
function frameChecksNode(stats, info) {
  const out = [], fps = info.fps
  const fl = flashesNode(stats.map((s) => s.lum), fps)
  if (fl.count > 3) out.push({ check: 'flashes', id: 'card', level: 'error', msg: `${fl.count} flashes in one second from ${fl.at.toFixed(2)} s (${fl.region ? 'a quarter of the frame' : 'the whole frame'}): more than 3 a second can trigger seizures (WCAG 2.3.1)`, fix: 'Slow the flashing to at most 3 a second, or make it smaller or less bright' })
  if (info.cover) {
    const [a, b] = info.cover; let gap = null
    for (let f = Math.ceil(a * fps); f <= Math.floor(b * fps) && f < stats.length; f++) if (stats[f].cover < 0.995) { gap = { t: f / fps, c: stats[f].cover }; break }
    if (gap) out.push({ check: 'stinger_gap', id: 'card', level: 'error', msg: `The transition should hide the whole frame from ${a} to ${b} s, but at ${gap.t.toFixed(2)} s only ${(gap.c * 100).toFixed(1)} % is covered: the cut would show`, fix: 'Make the covering shapes bigger or longer, or narrow the cover window' })
  }
  if (stats.every((s) => s.any < 0.0005) && info.transparent) out.push({ check: 'blank', id: 'card', level: 'warn', msg: 'Every frame is empty', fix: 'Check the layers are on screen and inside the card\'s time' })
  return out
}

/** A contact sheet: 8 frames across the card, for a person (or Claude) to look at. */
function sheet(dir, N, out, info) {
  const picks = [...Array(8)].map((_, i) => Math.min(N - 1, Math.round((i + 0.5) * N / 8)))
  const ins = picks.flatMap((f) => ['-i', path.join(dir, `f${String(f).padStart(5, '0')}.png`)])
  const bg = info.transparent ? 'color=c=0x808080:s=480x270' : null
  const filt = picks.map((_, i) => `[${i}:v]scale=480:-2${bg ? `[s${i}];color=c=0x7a7a7a:s=480x${Math.round(480 * info.size[1] / info.size[0] / 2) * 2}[g${i}];[g${i}][s${i}]overlay=shortest=1` : ''}[v${i}]`).join(';') + ';' + picks.map((_, i) => `[v${i}]`).join('') + 'xstack=inputs=8:layout=0_0|w0_0|w0+w1_0|w0+w1+w2_0|0_h0|w0_h0|w0+w1_h0|w0+w1+w2_h0[o]'
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...ins, '-filter_complex', filt, '-map', '[o]', '-frames:v', '1', out])
}

module.exports = { render, startServer, closeAll, flashesNode }
if (require.main === module) {
  const [specPath, out] = process.argv.slice(2)
  const pages = +(process.argv[process.argv.indexOf('--pages') + 1]) || 4
  ;(async () => {
    const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'))
    const r = await render(spec, path.resolve(out), { pages, keep: process.argv.includes('--keep'), sheet: process.argv.includes('--sheet') })
    console.log(JSON.stringify({ ok: r.ok, out: r.out, frames: r.frames, ms: r.ms, secs: r.renderSecs, errors: r.errors.slice(0, 5), issues: r.issues.map((i) => `${i.level} ${i.check} ${i.id}: ${i.msg}`) }, null, 1))
    await closeAll(); process.exit(0)
  })().catch(async (e) => { console.error(e); await closeAll(); process.exit(1) })
}
