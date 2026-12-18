const { chromium } = require('playwright'); const SC = require('../../redteam5/scenarios.cjs')
;(async () => { const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const p = await b.newPage({ viewport: { width: 1600, height: 900 } }); p.on('pageerror', (e) => console.log('PAGEERR', e.message)); await p.goto('http://127.0.0.1:8765/engine/run.html?w=1600&h=900'); await p.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  const r = await p.evaluate(async (plan) => {
    const mk = (w, h, col) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); x.fillStyle = col; x.fillRect(0, 0, w, h); return c }
    const bigRed = mk(5000, 5000, '#ff0000'), start = mk(800, 400, '#ffff00'), out = {}
    await runPlan(plan, { images: { start } }); const r0 = SET.last.atlas.replace('b.face', bigRed); await r0.done; shoot('front', 10); out.refRed = hashPixels(); const A = pixels().slice(); out.refBox = SET.last.atlas.byId.get('b.face').r.px
    SET.clearArtSwaps(); await runPlan(plan, { images: { start } }); shoot('front', 10); out.refStart = hashPixels()
    const r = SET.last.atlas.replace('b.face', bigRed); const pr = runPlan(plan, { images: { start } }); const [d, bb] = await Promise.all([r?.done, pr])
    out.done = d && { ok: d.ok, sup: d.superseded }; out.build = { failed: bb.failed, sup: bb.superseded, issues: bb.issues?.map((i) => i.check + ' ' + i.msg.slice(0, 80)) }
    shoot('front', 10); out.hash = hashPixels(); const px = pixels(); out.mid = [...px.slice((450 * 1600 + 800) * 4, (450 * 1600 + 800) * 4 + 3)]
    out.byId = SET.last.atlas.byId.get('b.face')?.key; out.box = SET.last.atlas.byId.get('b.face').r.px; const B = pixels(); let n = 0, mx = 0, at = null; for (let i = 0; i < A.length; i += 4) { const d = Math.abs(A[i] - B[i]) + Math.abs(A[i + 1] - B[i + 1]) + Math.abs(A[i + 2] - B[i + 2]); if (d > 6) { n++; if (d > mx) { mx = d; at = [(i / 4) % 1600, Math.floor(i / 4 / 1600)] } } } out.diff = { n, mx, at }; return out }, SC.imgSwap)
  console.log(JSON.stringify(r)); await p.screenshot({ path: 'during.png' }); await b.close() })()
