const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1920, height: 1080 } });
  const p = await ctx.newPage();
  await p.addInitScript(() => localStorage.setItem('napkin.theme', 'dark'));
  await p.goto('http://127.0.0.1:5173/', { waitUntil: 'networkidle' });
  await p.waitForTimeout(1500);
  for (const name of ['Script', 'Storyboard', 'Film']) {
    await p.getByRole('button', { name: '+ Node' }).click().catch(async()=>{ await p.mouse.click(38,729) });
    await p.waitForTimeout(300);
    await p.locator('button,[role=menuitem]').filter({ hasText: new RegExp('^'+name+'\s*new') }).first().click();
    await p.waitForTimeout(800);
    await p.keyboard.press('Escape'); await p.waitForTimeout(300);
    console.log('after', name, p.url());
  }
  await p.waitForTimeout(800);
  await p.screenshot({ path: 'pt3.png' });
  await ctx.storageState({ path: 'state.json' });
  await b.close();
})();
