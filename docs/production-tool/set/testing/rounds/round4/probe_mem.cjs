// Supplementary (post-freeze, exploratory): R6.5-R6.7 again but with a rendered frame before each memory read
// (renderer.info.memory only counts geometries once drawn), and R6.4's race reading SET.last after B settles.
const { chromium } = require('playwright'); const SC = require('./scenarios.cjs'); const fs = require('fs')
const ARGS = ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist','--enable-precise-memory-info']
const URL = 'http://127.0.0.1:8765/engine/run.html?w=1600&h=900'
;(async () => {
  const b = await chromium.launch({ args: ARGS }); const out = {}
  const page = async () => { const p = await b.newPage({ viewport: { width: 1600, height: 900 } }); p.__e = []; p.on('pageerror', (e) => p.__e.push(String(e).slice(0, 160))); await p.goto(URL); await p.waitForFunction(() => window.ready === true, null, { timeout: 120000 }); await p.evaluate(([A, B, C]) => { window.__P = { A, B, C }; window.__mem = () => { window.shoot(SET.last.C.cams[0].name, 10); const m = SET.S.renderer.info.memory; return { geometries: m.geometries, textures: m.textures, programs: SET.S.renderer.info.programs.length } } }, [SC.S1.base, SC.S2.a_aligned, JSON.parse(JSON.stringify(SC.S3))]); return p }
  { const p = await page(); out.R6_5r = await p.evaluate(async () => { await runPlan(__P.A); const m0 = __mem(); const trail = []; for (let i = 0; i < 10; i++) { await runPlan(__P.B); __mem(); await runPlan(__P.A); trail.push(__mem()) } return { m0, trail } }); await p.close() }
  { const p = await page(); out.R6_6r = await p.evaluate(async () => { await runPlan(__P.A); const m0 = __mem(); const ps = []; for (let i = 0; i < 20; i++) { ps.push(runPlan(__P['ABC'[i % 3]])); await new Promise((r) => setTimeout(r, 5)) } await Promise.allSettled(ps); await runPlan(__P.A); return { m0, m1: __mem() } }); await p.close() }
  { const p = await page(); out.R6_7r = await p.evaluate(async () => {
      const mk = (c1, c2) => { const c = document.createElement('canvas'); c.width = 1024; c.height = 512; const g = c.getContext('2d'); const gr = g.createLinearGradient(0, 0, 1024, 0); gr.addColorStop(0, c1); gr.addColorStop(1, c2); g.fillStyle = gr; g.fillRect(0, 0, 1024, 512); return c }
      const A2 = structuredClone(__P.A); A2.items.find((i) => i.id === 'stage').art = { led: { image: 'kv' } }; const kv = mk('#f00', '#00f'), kv2 = mk('#0f0', '#ff0')
      await runPlan(A2, { images: { kv } }); const m0 = __mem(); let thrown = null
      try { SET.last.atlas.replace('stage.led', kv2); await runPlan(__P.B) } catch (e) { thrown = String(e) }
      await runPlan(A2, { images: { kv } }); return { m0, m1: __mem(), thrown } }); await p.close() }
  // R6.4 race, reading the outcome once B has settled (C is known not to settle)
  out.R6_4r = []
  for (let k = 0; k < 3; k++) { const p = await page(); const r = await p.evaluate(async () => {
      let cSettled = false; const pc = runPlan(__P.C).then(() => { cSettled = true })
      await new Promise((res) => { const ch = new MessageChannel(); ch.port1.onmessage = () => { if (SET.S.world) res(); else ch.port2.postMessage(0) }; ch.port2.postMessage(0) })
      const rb = await runPlan(__P.B); await new Promise((r) => setTimeout(r, 3000))
      return { bSuperseded: !!rb.superseded, last: SET.last?.plan?.name, lastCams: SET.last?.C?.cams?.map((c) => c.name), cSettledAfter3s: cSettled, worldIsB: SET.S.census ? JSON.stringify(SET.S.census()).length : null }
    }); r.pageErrors = [...new Set(p.__e)]; out.R6_4r.push(r); await p.close() }
  fs.writeFileSync('probe_mem.json', JSON.stringify(out, null, 1)); console.log(JSON.stringify(out).slice(0, 3000)); await b.close()
})()
