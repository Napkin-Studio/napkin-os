// Red-team harness helpers. Everything written goes under redteam/ (cases, proj, out, fail: all ignored).
const fs = require('fs'), path = require('path'), crypto = require('crypto'), http = require('http')
const { execFileSync } = require('child_process')
const MOTION = process.env.MOTION || path.join(__dirname, '..')
const ME = __dirname
const OUT = path.join(ME, 'out'), CASES = path.join(ME, 'cases'), FAIL = path.join(ME, 'fail'), PROJ = path.join(ME, 'proj')
const { render, startServer, closeAll } = require(path.join(MOTION, 'tools/render.cjs'))
const { compose } = require(path.join(MOTION, 'tools/compose.cjs'))
const { chromium } = require(require.resolve('playwright', { paths: [path.join(MOTION, 'tools')] }))
const ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--font-render-hinting=none', '--disable-lcd-text']
for (const d of [OUT, CASES, FAIL, PROJ, path.join(PROJ, 'edits'), path.join(PROJ, 'specs'), path.join(PROJ, 'footage')]) fs.mkdirSync(d, { recursive: true })

const sha = (b) => crypto.createHash('sha1').update(b).digest('hex').slice(0, 16)
const save = (name, obj) => { const f = path.join(CASES, name); fs.writeFileSync(f, typeof obj === 'string' ? obj : JSON.stringify(obj, null, 1)); return f }
const keepFail = (id, files) => { const d = path.join(FAIL, id); fs.mkdirSync(d, { recursive: true }); for (const f of [].concat(files)) if (f && fs.existsSync(f)) fs.copyFileSync(f, path.join(d, path.basename(f))); return d }

// ---- spec builders ---------------------------------------------------------------------------------------------
const card = (layers, o = {}) => ({ motion: 1, name: o.name || 'rt', size: o.size || [640, 360], fps: o.fps || 30, duration: o.duration ?? 2, ...(o.background !== undefined ? { background: o.background } : {}), ...o.extra, layers })
const solid = (color, dur, o = {}) => card([{ id: 'fill', type: 'rect', w: 1.02, h: 1.02, color }], { background: color, duration: dur, ...o })

// ---- render wrapper ------------------------------------------------------------------------------------------------
async function R(name, spec, opts = {}) {
  save(name + '.json', spec)
  const ext = opts.ext || '.mp4'
  const out = path.join(OUT, name + ext)
  const t0 = Date.now()
  const r = await render(spec, out, { pages: opts.pages || 4, keep: opts.keep })
  r.wall = (Date.now() - t0) / 1000
  return r
}
const has = (r, check, level) => (r.issues || []).some((i) => i.check === check && (!level || i.level === level))
const iss = (r) => (r.issues || []).map((i) => `${i.level} ${i.check} ${i.id}: ${i.msg}`)

// ---- page harness ----------------------------------------------------------------------------------------------------
async function harness(fn, opts = {}) {
  const { srv, url } = await startServer()
  const b = await chromium.launch({ args: ARGS })
  const pages = [], errors = [], requests = []
  const open = async () => {
    const p = await b.newPage({ viewport: { width: 320, height: 200 } })
    p.on('pageerror', (e) => errors.push(e.message)); p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
    p.on('request', (q) => requests.push(q.url()))
    await p.goto(url); await p.waitForFunction(() => window.ready === true, null, { timeout: 60000 })
    const api = {
      p,
      load: async (spec) => { const t0 = Date.now(); const r = await p.evaluate((s) => window.MOTION.load(s), JSON.stringify(spec)); r.loadMs = Date.now() - t0; return r },
      frame: async (i, wantPng = true) => p.evaluate(([i, w]) => { const r = window.MOTION.frame(i); return { ms: r.ms, png: w ? window.MOTION.png() : null, st: window.MOTION.stats() } }, [i, wantPng]),
      hash: async (i) => { const r = await api.frame(i); return { ms: r.ms, h: sha(Buffer.from(r.png.split(',')[1], 'base64')) } },
      pixelChecks: async () => p.evaluate(() => { const r = window.MOTION.pixelChecks(); return { issues: r.issues, texts: r.texts.map((t) => ({ id: t.id, t: t.t, box: t.box })) } }),
      boxes: async () => p.evaluate(() => window.MOTION.textBoxes()),
      eval: async (f, a) => p.evaluate(f, a),
    }
    pages.push(api); return api
  }
  try { return await fn({ open, errors, requests, url }) } finally { for (const x of pages) await x.p.close().catch(() => {}); await b.close().catch(() => {}); srv.close() }
}

// ---- compose wrapper ---------------------------------------------------------------------------------------------------
async function C(name, edit, cards = {}) {
  for (const [k, v] of Object.entries(cards)) fs.writeFileSync(path.join(PROJ, 'specs', `${name}-${k}.json`), typeof v === 'string' ? v : JSON.stringify(v, null, 1))
  const ef = path.join(PROJ, 'edits', name + '.json')
  fs.writeFileSync(ef, typeof edit === 'string' ? edit : JSON.stringify(edit, null, 1))
  const out = path.join(OUT, name + '.mp4')
  const t0 = Date.now()
  const r = await compose(ef, out, {})
  r.wall = (Date.now() - t0) / 1000; r.editFile = ef
  return r
}
const cref = (name, k) => `../specs/${name}-${k}.json`
const edit = (main, overlays = [], o = {}) => ({ compose: 1, size: o.size || [640, 360], fps: o.fps || 30, main, overlays })

// ---- reading video ---------------------------------------------------------------------------------------------------
function probe(f) {
  const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=width,height,r_frame_rate,nb_read_frames:format=duration', '-of', 'json', f]).toString())
  const s = j.streams[0]; return { w: s.width, h: s.height, rate: s.r_frame_rate, frames: +s.nb_read_frames, dur: +j.format.duration }
}
const fidx = (t, fps = 30) => Math.floor(t * fps + 0.05)
function frameRGB(f, k, w, h) {
  const buf = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', `select=eq(n\\,${k})`, '-vsync', '0', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 28 })
  return buf.length >= w * h * 3 ? buf : null
}
function px(f, t, w = 640, h = 360, fps = 30, at = [0.5, 0.5]) {
  const b = frameRGB(f, fidx(t, fps), w, h); if (!b) return null
  const i = (Math.floor(at[1] * h) * w + Math.floor(at[0] * w)) * 3; return [b[i], b[i + 1], b[i + 2]]
}
const mad = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length }

// ---- network listener ----------------------------------------------------------------------------------------------------
function listener(serve = {}) {
  return new Promise((res) => {
    const hits = []
    const s = http.createServer((q, r) => { hits.push(q.method + ' ' + q.url); const f = serve[q.url.split('?')[0]]; if (f) { r.writeHead(200); r.end(fs.readFileSync(f)) } else { r.writeHead(404); r.end() } })
    s.listen(0, '127.0.0.1', () => res({ port: s.address().port, hits, close: () => s.close() }))
  })
}

// ---- message cleanliness -------------------------------------------------------------------------------------------------
const DIRTY = /[\u0000-\u001F\u007F-\u009F\u200E\u200F\u061C\u202A-\u202E\u2066-\u2069<>]/u
const dirtyMsgs = (issues) => (issues || []).filter((i) => DIRTY.test(i.msg || '')).map((i) => ({ check: i.check, msg: JSON.stringify(i.msg) }))

const pngData = (w, h, rgb) => 'data:image/png;base64,' + execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=0x${rgb}:s=${w}x${h}`, '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', '-']).toString('base64')
const svgData = (s) => 'data:image/svg+xml;base64,' + Buffer.from(s).toString('base64')

module.exports = { MOTION, ME, OUT, CASES, FAIL, PROJ, render, compose, closeAll, startServer, chromium, ARGS, sha, save, keepFail, card, solid, R, has, iss, harness, C, cref, edit, probe, fidx, frameRGB, px, mad, listener, DIRTY, dirtyMsgs, pngData, svgData, fs, path, execFileSync }
