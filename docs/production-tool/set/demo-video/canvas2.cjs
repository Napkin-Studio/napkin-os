// node canvas.cjs A|C <outdir> [test t1,t2]
const { chromium } = require('playwright');
const fs = require('fs');
(async () => {
  const [sg, out, testTs] = process.argv.slice(2);
  const ctx = await chromium.launchPersistentContext('profile', { viewport: { width: 1920, height: 1080 } });
  const p = ctx.pages()[0];
  p.on('pageerror', e => console.log('PAGEERROR', e.message));
  await p.goto('http://127.0.0.1:5173/d/prj_01M9RJT2M72W3EB94XX6RDYYM6', { waitUntil: 'networkidle' }); await p.waitForTimeout(2000);
  const keep = p.getByRole('button', { name: 'Keep', exact: true });
  if (await keep.count()) { await keep.first().click(); await p.waitForTimeout(800); }
  await p.mouse.click(1200, 220); await p.waitForTimeout(400);
  if (sg === 'C') { const r = await p.evaluate(() => { const h = [...document.querySelectorAll('.bl-cardhead')].find(h => h.querySelector('b')?.textContent.trim() === 'Storyboard'); const b = h.getBoundingClientRect(); return { x: b.left + 300, y: b.top + 15 } }); await p.mouse.click(r.x, r.y); await p.waitForTimeout(500); }
  await p.mouse.move(1900, 1000);
  await p.addStyleTag({ path: 'catapult.css' }); await p.addScriptTag({ path: 'overlay2.js' }); await p.waitForTimeout(800);
  const plus = await p.evaluate(() => { const b = [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.title || '').includes('Node')); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } });
  fs.mkdirSync(out, { recursive: true });
  const T = sg === 'A' ? 13.7 : 6.1;
  const ts = testTs ? testTs.split(',').map(Number) : null;
  let i = 0, clicked = false, closed = false;
  for (let t = 0; t < T; t += 1 / 30) {
    if (sg === 'A' && !clicked && t >= 1.9) { clicked = true; await p.mouse.click(plus.x, plus.y); await p.waitForTimeout(150); await p.mouse.move(1900, 1000); }
    if (sg === 'A' && !closed && t >= 3.05) { closed = true; await p.keyboard.press('Escape'); await p.evaluate(() => document.activeElement && document.activeElement.blur()); }
    await p.evaluate(([s, t]) => window.demo(s, t), [sg, t]);
    if (!ts || ts.some(x => Math.abs(x - t) < 1 / 60)) await p.screenshot({ path: `${out}/f${String(i).padStart(5, '0')}.png` });
    i++;
  }
  await ctx.close();
})();
