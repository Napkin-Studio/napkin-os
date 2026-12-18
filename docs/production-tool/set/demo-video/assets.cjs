const { chromium } = require('playwright'); const fs = require('fs');
(async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
  await p.goto('http://127.0.0.1:8765/set2.html'); await p.waitForFunction(() => window.ready === true, null, { timeout: 60000 });
  const a = await p.evaluate(() => window.assets());
  for (const [k, u] of Object.entries(a)) fs.writeFileSync(`setdemo/ref_${k}.png`, Buffer.from(u.split(',')[1], 'base64'));
  await b.close();
})();
