const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 2400, height: 1000 }, deviceScaleFactor: +(process.argv[3] || 1) });
  await p.goto('file://' + __dirname + '/overview/overview.html'); await p.waitForTimeout(800);
  await p.evaluate(() => document.fonts.ready);
  await p.screenshot({ path: process.argv[2], fullPage: true });
  console.log(await p.evaluate(() => document.body.scrollHeight));
  await b.close();
})();
