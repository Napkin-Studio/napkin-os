const { chromium } = require('playwright');
(async () => {
  const ctx = await chromium.launchPersistentContext('profile', { viewport: { width: 1920, height: 1080 } });
  const p = ctx.pages()[0];
  await p.goto('http://127.0.0.1:5173/d/prj_01M9RJT2M72W3EB94XX6RDYYM6', { waitUntil: 'networkidle' }); await p.waitForTimeout(1500);
  // rename the project
  await p.getByText('Untitled project').click(); await p.waitForTimeout(500);
  const ae = await p.evaluate(() => document.activeElement && (document.activeElement.tagName + ' ' + (document.activeElement.value||'')));
  console.log('active after title click:', ae);
  if (ae && ae.startsWith('INPUT')) { await p.keyboard.press('Control+a'); await p.keyboard.type('Coca-Cola Summer Sound'); await p.keyboard.press('Enter'); }
  else { await p.keyboard.press('Escape'); }
  await p.waitForTimeout(500);
  // a line in the script
  await p.getByPlaceholder('Paste a script, or write the idea in a line.').click();
  await p.keyboard.type('Coca-Cola Summer Sound: a 30 s film that reveals the main stage, golden hour to night.');
  await p.keyboard.press('Enter');
  await p.waitForTimeout(6000);
  await p.mouse.click(1000, 200); await p.waitForTimeout(500);
  await p.screenshot({ path: 'pt5.png' });
  await ctx.close();
})();
