const { chromium } = require('playwright');
(async () => {
  const ctx = await chromium.launchPersistentContext('profile', { viewport: { width: 1920, height: 1080 } });
  const p = ctx.pages()[0] || await ctx.newPage();
  await p.addInitScript(() => localStorage.setItem('napkin.theme', 'dark'));
  await p.goto('http://127.0.0.1:5173/', { waitUntil: 'networkidle' });
  await p.waitForTimeout(1500);
  for (const name of ['Script', 'Storyboard', 'Film']) {
    await p.mouse.click(38,729); await p.waitForTimeout(300);
    await p.locator('button,[role=menuitem]').filter({ hasText: new RegExp('^'+name+'\\s*new') }).first().click();
    await p.waitForTimeout(800); await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  }
  const drag = async (x1,y1,x2,y2) => { await p.mouse.move(x1,y1); await p.mouse.down(); for (let i=1;i<=15;i++){ await p.mouse.move(x1+(x2-x1)*i/15, y1+(y2-y1)*i/15); await p.waitForTimeout(16);} await p.mouse.up(); await p.waitForTimeout(400); };
  await drag(960,167, 1560,430);   // Film header -> right
  await drag(950,385, 330,330);    // Script header -> left
  await drag(900,789, 960,560);    // Storyboard header -> up a bit
  await p.screenshot({ path: 'pt4.png' });
  console.log(p.url());
  await ctx.close();
})();
