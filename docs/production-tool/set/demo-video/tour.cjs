const { chromium } = require('playwright');
const URL = 'http://127.0.0.1:5173/d/prj_01M9RJT2M72W3EB94XX6RDYYM6';
(async () => {
  const ctx = await chromium.launchPersistentContext('profile', { viewport: { width: 1920, height: 1080 } });
  const p = ctx.pages()[0];
  p.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0, 200)));
  const home = async () => { await p.goto(URL, { waitUntil: 'networkidle' }); await p.waitForTimeout(1500); const keep = p.getByRole('button', { name: 'Keep', exact: true }); if (await keep.count()) { await keep.first().click(); await p.waitForTimeout(500) } };
  const head = async (name) => p.evaluate((n) => { const h = [...document.querySelectorAll('.bl-cardhead')].find(h => h.querySelector('b')?.textContent.trim() === n); if (!h) return null; const r = h.getBoundingClientRect(); return { x: r.left + 60, y: r.top + r.height / 2 } }, name);
  await home(); await p.screenshot({ path: 'tour/01-canvas.png' });
  // + Node menu
  const plus = await p.evaluate(() => { const b = [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.title || '').includes('Node')); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } });
  if (plus) { await p.mouse.click(plus.x, plus.y); await p.waitForTimeout(600); await p.screenshot({ path: 'tour/02-addmenu.png' }); await p.keyboard.press('Escape'); }
  for (const [n, f] of [['Storyboard', '03-storyboard'], ['Film', '04-film'], ['Script', '05-script']]) {
    await home(); const h = await head(n); if (!h) { console.log('no', n); continue }
    await p.mouse.dblclick(h.x, h.y); await p.waitForTimeout(2500); await p.screenshot({ path: `tour/${f}.png` });
    console.log(n, p.url());
  }
  // try tabs inside the film rooms
  await home(); const h = await head('Film'); if (h) { await p.mouse.dblclick(h.x, h.y); await p.waitForTimeout(2500);
    const tabs = await p.evaluate(() => [...document.querySelectorAll('button,[role=tab],a')].map(b => b.textContent.trim()).filter(t => t && t.length < 30).slice(0, 80)); console.log(JSON.stringify(tabs));
    for (const t of ['Edit', 'Make']) { const b = p.getByRole('button', { name: t, exact: true }); if (await b.count()) { await b.first().click(); await p.waitForTimeout(1500); await p.screenshot({ path: `tour/06-room-${t}.png` }) } }
  }
  await ctx.close();
})();
