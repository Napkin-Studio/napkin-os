const { chromium } = require('playwright'); const SC = require('../../redteam5/scenarios.cjs')
;(async () => { const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const p = await b.newPage({ viewport: { width: 800, height: 600 } }); await p.goto('http://127.0.0.1:8765/engine/run.html?w=800&h=600'); await p.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
  const r = await p.evaluate(async (ps) => {
    const mk = (top, bot) => { const c = document.createElement('canvas'); c.width = 800; c.height = 400; const x = c.getContext('2d'); x.fillStyle = top; x.fillRect(0, 0, 800, 200); x.fillStyle = bot; x.fillRect(0, 200, 800, 200); x.fillStyle = '#fff'; x.font = 'bold 120px sans-serif'; x.fillText('AB', 40, 150); return c }
    const A = mk('#ff0000', '#0000ff'), Bc = mk('#00ff00', '#ffff00'), Cc = mk('#ff00ff', '#00ffff')
    const plan = JSON.parse(ps), out = {}
    await runPlan(plan, { images: { start: Bc } }); shoot('front', 10); out.fresh = hashPixels(); const px = pixels(); out.probe = [...px.slice((150 * 800 + 400) * 4, (150 * 800 + 400) * 4 + 3), ...px.slice((450 * 800 + 400) * 4, (450 * 800 + 400) * 4 + 3)]
    SET.clearArtSwaps(); await runPlan(plan, { images: { start: A } }); shoot('front', 10); out.before = hashPixels()
    // async path: wait until the band upload finished, then shoot
    const r1 = SET.last.atlas.replace('b.face', Bc); for (let i = 0; i < 60; i++) await new Promise((ok) => setTimeout(ok, 5))
    shoot('front', 10); out.afterAsync = hashPixels()
    // flush path: swap and shoot at once
    SET.last.atlas.replace('b.face', A); shoot('front', 10); out.flushA = hashPixels()
    SET.last.atlas.replace('b.face', Bc); shoot('front', 10); out.flushB = hashPixels()
    out.ok1 = r1?.ok; return out }, JSON.stringify(SC.imgSwap))
  console.log(JSON.stringify(r)); console.log('async==fresh', r.afterAsync === r.fresh, 'flushB==fresh', r.flushB === r.fresh, 'flushA==before', r.flushA === r.before)
  await p.screenshot({ path: 'swap.png' }); await b.close() })()
