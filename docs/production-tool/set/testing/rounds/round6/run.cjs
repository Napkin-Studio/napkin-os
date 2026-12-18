// Red team 6 harness. Usage: node run.cjs [S01 S02 ...]   (default: all). Writes results.json (merged by scenario id).
const { chromium } = require('playwright')
const fs = require('fs'), path = require('path')
const { SCENARIOS, PAGE_LIB } = require('./scenarios.cjs')
const DIR = __dirname, OUT = path.join(DIR, 'results.json'), SHOTS = path.join(DIR, 'shots')
const ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-precise-memory-info']
let BASE = process.env.RT_BASE || 'http://127.0.0.1:8765'

// measurement helpers, installed in the page as window.H (not frozen; changes listed in results.md)
function PAGE_H() {
  const H = {}
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  H.timed = async (fn) => {
    globalThis.__compileProf = []
    const start = performance.now()
    let value, error
    try { value = await new Promise((res, rej) => setTimeout(() => { Promise.resolve().then(fn).then(res, rej) }, 0)) } catch (e) { error = String(e && e.stack || e) }
    const end = performance.now()
    await sleep(120)   // let the long-task observer deliver
    const longTasks = SET.longTasks.filter((e) => e.start >= start && e.start <= end).map((e) => ({ start: Math.round(e.start - start), ms: Math.round(e.ms) }))
    const tail = SET.longTasks.filter((e) => e.start > end && e.start <= end + 120).map((e) => ({ start: Math.round(e.start - start), ms: Math.round(e.ms) }))
    const prof = (globalThis.__compileProf || []).slice(0, 50)
    globalThis.__compileProf = undefined
    if (error) value = { failed: true, threw: error, issues: [] }
    return { value, ms: Math.round(end - start), longTasks, tail, prof }
  }
  H.slim = (res) => { if (!res || typeof res !== 'object') return { failed: true, weird: String(res), issues: [] }; try { const o = JSON.parse(JSON.stringify(res)); o.issues = o.issues || []; return o } catch (e) { return { failed: true, slimError: String(e), issues: [] } } }
  H.shot = (name) => { const s = shoot(name); if (!s) return null; return { name, calls: s.calls, tris: s.tris, hash: hashPixels() } }
  H.shootList = (names) => names.map((n) => H.shot(n) || { name: n, calls: null, tris: null, hash: null })
  H.shootAll = () => H.shootList((SET.last?.C?.cams || []).map((c) => c.name))
  H.snap = async (label, cam) => { try { if (cam) shoot(cam); const url = document.getElementById('gl').toDataURL('image/png'); await window.__saveShot(label, url) } catch (e) { console.warn('snap', e) } }
  H.mem = () => { const r = SET.S.renderer; return { geometries: r.info.memory.geometries, textures: r.info.memory.textures, programs: (r.info.programs || []).length } }
  H.nanScan = () => {
    let bad = 0
    const C = SET.last?.C
    if (C) for (const p of C.parts.list) { const e = p.m && p.m.elements; if (e) for (let i = 0; i < 16; i++) if (!Number.isFinite(e[i])) { bad++; break } }
    SET.S.scene.traverse((o) => { if (o.isInstancedMesh) { const a = o.instanceMatrix.array, n = o.count * 16; for (let i = 0; i < n; i++) if (!Number.isFinite(a[i])) { bad++; break } } else if (o.isMesh && o.geometry?.attributes?.position) { const a = o.geometry.attributes.position.array; for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) { bad++; break } } })
    return bad
  }
  // independent pin fingerprint: compile (no atlas), hash each part of the id (sid root), mm-rounded world matrix
  H.pinPrint = (plan, ids) => {
    const p = structuredClone(plan)
    for (const it of (p.items || [])) if (it && ids.includes(it.id)) delete it.flags
    const C = SET.compile(p, {}), M = new SET.THREE.Matrix4(), out = {}
    const acc = Object.fromEntries(ids.map((id) => [id, []]))
    for (const q of C.parts.list) {
      const sid = String(q.sid ?? ''), root = sid.split('/')[0]; if (!acc[root]) continue
      const m = q.move != null ? M.copy(C.parts.moves.get(q.move).pivot).multiply(q.m) : q.m
      acc[root].push(sid + ':' + Array.from(m.elements, (v) => Math.round(v * 1000)).join(','))
    }
    for (const id of ids) { const L = acc[id].sort(); let h = 2166136261; const s = L.join('|'); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) } out[id] = L.length + ':' + (h >>> 0).toString(16) }
    return out
  }
  // colour share: a pixel matches when its set of "on" channels (> 0.55 of its max, max > 60) equals the target's
  const pattern = (r, g, b) => { const m = Math.max(r, g, b); if (m <= 60) return -1; return (r > 0.55 * m ? 4 : 0) | (g > 0.55 * m ? 2 : 0) | (b > 0.55 * m ? 1 : 0) }
  H.shareNow = (rgb) => { const d = pixels(), want = (rgb[0] > 127 ? 4 : 0) | (rgb[1] > 127 ? 2 : 0) | (rgb[2] > 127 ? 1 : 0); let n = 0, t = 0; for (let i = 0; i < d.length; i += 4 * 3) { t++; if (pattern(d[i], d[i + 1], d[i + 2]) === want) n++ } return +(n / t).toFixed(4) }
  H.share = (cam, rgb) => { if (!shoot(cam)) return null; return H.shareNow(rgb) }
  H.pixelsOf = (cam) => { if (!shoot(cam)) return null; return pixels().slice() }
  H.diffShare = (a, b) => { if (!a || !b) return null; let n = 0, t = 0; for (let i = 0; i < a.length; i += 4 * 3) { t++; if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 30) n++ } return +(n / t).toFixed(4) }
  window.H = H
}

async function serverUp(base) { try { const r = await fetch(base + '/engine/run.html'); return r.ok } catch { return false } }

async function runScenario(browser, s) {
  const ctx = await browser.newContext({ viewport: { width: 1700, height: 1000 } })
  const page = await ctx.newPage()
  const logs = []
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(m.type() + ': ' + m.text().slice(0, 300)) })
  page.on('pageerror', (e) => logs.push('pageerror: ' + String(e).slice(0, 300)))
  await page.exposeFunction('__saveShot', (label, url) => { fs.writeFileSync(path.join(SHOTS, label + '.png'), Buffer.from(url.split(',')[1], 'base64')) })
  const t0 = Date.now()
  let out
  try {
    await page.goto(BASE + '/engine/run.html?w=1600&h=900')
    await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
    await page.evaluate(`(${PAGE_LIB.toString()})()`)
    await page.evaluate(`(${PAGE_H.toString()})()`)
    const work = page.evaluate(async (src) => { const proc = (0, eval)('(' + src + ')'); return await proc(window.H) }, s.proc.toString())
    let timer; const to = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('TIMEOUT ' + s.timeoutMs + ' ms')), s.timeoutMs) })
    const result = await Promise.race([work, to]); clearTimeout(timer)
    out = { id: s.id, ok: true, ms: Date.now() - t0, result, logs: logs.slice(0, 40) }
  } catch (e) {
    out = { id: s.id, ok: false, ms: Date.now() - t0, error: String(e && e.message || e).slice(0, 2000), logs: logs.slice(0, 40) }
  }
  await ctx.close().catch(() => {})
  return out
}

module.exports = { PAGE_H, ARGS, serverUp }
if (require.main === module) (async () => {
  fs.mkdirSync(SHOTS, { recursive: true })
  if (!(await serverUp(BASE))) { BASE = 'http://127.0.0.1:8775'; if (!(await serverUp(BASE))) { console.error('no server on 8765 or 8775'); process.exit(2) } }
  const want = process.argv.slice(2)
  const list = SCENARIOS.filter((s) => !want.length || want.includes(s.id))
  const all = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {}
  let browser = await chromium.launch({ args: ARGS })
  for (const s of list) {
    process.stdout.write(s.id + ' ... ')
    let out
    if (s.hostile) {
      const b = await chromium.launch({ args: ARGS })
      let killed = false; const kill = setTimeout(() => { killed = true; try { b.process()?.kill('SIGKILL') } catch {} }, s.timeoutMs + 30000)
      out = await runScenario(b, s).catch((e) => ({ id: s.id, ok: false, error: String(e) }))
      clearTimeout(kill); if (killed) out.killed = true
      await b.close().catch(() => {})
    } else {
      out = await runScenario(browser, s)
      if (!out.ok) { await browser.close().catch(() => {}); browser = await chromium.launch({ args: ARGS }) }
    }
    out.at = new Date().toISOString(); out.base = BASE
    all[s.id] = out
    fs.writeFileSync(OUT, JSON.stringify(all, null, 1))
    console.log(out.ok ? 'ok' : 'ERROR ' + out.error?.slice(0, 200), Math.round((out.ms || 0) / 1000) + ' s')
  }
  await browser.close()
})()
