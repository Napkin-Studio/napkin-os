const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-precise-memory-info'] });
  const p = await b.newPage({ viewport: { width: 1600, height: 900 } });
  p.on('pageerror', e => console.log('PAGEERROR', e.message));
  const t0 = Date.now();
  await p.goto('http://127.0.0.1:8765/fest.html'); await p.waitForFunction(() => window.ready === true, null, { timeout: 300000 });
  console.log('load+build+first render s', (Date.now() - t0) / 1000);
  console.log(JSON.stringify(await p.evaluate(() => window.stats()), null, 1));
  for (const v of ['aerial', 'top', 'food', 'street', 'gate', 'main']) {
    const r = await p.evaluate((v) => window.view(v), v); console.log(JSON.stringify(r));
    await p.screenshot({ path: `fest/${v}.png` });
  }
  await b.close();
})();
