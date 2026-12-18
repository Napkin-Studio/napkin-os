// node frames.cjs <mode> <t0> <t1> <fps> <outdir>  |  node frames.cjs test <mode> t1,t2,...
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
  p.on('console', m => { if (['error','warning'].includes(m.type())) console.log(m.type(), m.text().slice(0, 300)) });
  p.on('pageerror', e => console.log('PAGEERROR', e.message));
  await p.goto('http://127.0.0.1:8765/' + (process.env.PAGE || 'set.html') + '');
  await p.waitForFunction(() => window.ready === true, null, { timeout: 60000 });
  const a = process.argv.slice(2);
  if (a[0] === 'test') {
    const mode = a[1]; const ts = a[2].split(',').map(Number);
    // walk time forward so state that is taken once (camera thumbnails) happens in order
    let last = -1;
    for (const t of ts) {
      for (let s = Math.max(0, last + 0.5); s < t; s += 0.5) await p.evaluate(([m, s]) => window.frame(m, s), [mode, s]);
      const t0 = Date.now(); await p.evaluate(([m, t]) => window.frame(m, t), [mode, t]);
      await p.screenshot({ path: `test_${mode}_${t}.png` }); console.log('t', t, Date.now() - t0, 'ms'); last = t;
    }
  } else {
    const [mode, t0, t1, fps, out] = a; require('fs').mkdirSync(out, { recursive: true });
    let i = +(process.env.I0 || 0);
    for (const ct of [49.0, 51.6, 54.1]) if (mode === 'room' && ct < +t0) await p.evaluate(([m, t]) => window.frame(m, t), [mode, ct]);
    for (let n = 0, t = +t0; t < +t1 - 1e-6; n++, t = +t0 + n / +fps, i++) {
      await p.evaluate(([m, t]) => window.frame(m, t), [mode, t]);
      await p.screenshot({ path: `${out}/f${String(i).padStart(5, '0')}.png` });
      if (i % 60 === 0) console.log(mode, t.toFixed(2));
    }
    if (mode === 'room') {
      const urls = await p.evaluate(() => [...document.querySelectorAll('.cam canvas')].map(c => c.toDataURL('image/png')));
      urls.forEach((u, k) => require('fs').writeFileSync(`setdemo/cam${k}.png`, Buffer.from(u.split(',')[1], 'base64')));
    }
  }
  await b.close();
})();
