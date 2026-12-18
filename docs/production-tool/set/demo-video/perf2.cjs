const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
  await p.goto('http://127.0.0.1:8765/set2perf.html'); await p.waitForFunction(() => window.ready === true, null, { timeout: 60000 });
  await p.evaluate(() => window.frame('room', 49.5));
  console.log(await p.evaluate(() => { const out = []; window.__people.group.traverse((o) => { if (o.isInstancedMesh) { const g = o.geometry; out.push([o.count, (g.index ? g.index.count : g.attributes.position.count) / 3]) } }); return JSON.stringify(out) }));
  await b.close();
})();
