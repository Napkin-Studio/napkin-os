// Renders placeholder-brand views of the demo festival with the prototype engine, for the mockups.
import pw from '/opt/node22/lib/node_modules/playwright/index.js'; const { chromium } = pw
const OUT = '/tmp/claude-0/s/526803119763/scratchpad/design/mockups/img/'
const url = 'http://127.0.0.1:8765/engine/run.html?w=1600&h=1000'
const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
const p = await b.newPage({ viewport: { width: 1600, height: 1000 } })
p.on('console', (m) => { if (m.type() === 'error') console.log('console', m.text()) })
await p.addInitScript((m) => { window.__mode = m }, process.env.MODE || 'full'); await p.goto(url); await p.waitForFunction(() => window.ready === true, null, { timeout: 120000 })
const res = await p.evaluate(async () => {
  const { v2 } = await import('./plans.js')
  const plan = JSON.parse(JSON.stringify(v2, (k, v) => typeof v === 'string' ? v.replace(/Coca-Cola|COCA-COLA/g, 'BRAND').replace(/with BRAND/g, 'BRAND').replace(/SUMMER SOUND/g, 'FESTIVAL').replace(/ZERO SUGAR|ZERO/g, 'BRAND') : v))
  plan.cameras.push({ name: 'three', pos: [150, 110, 190], look: [0, 0, -10], fov: 38 })
  plan.cameras.push({ name: 'drone', pos: [0, 60, 150], look: [0, 0, -40], fov: 50 })
  const r = await window.runPlan(plan, { mode: window.__mode })
  window.__plan = plan
  return { issues: r.issues.map((i) => [i.level, i.check, i.msg]).slice(0, 40), counts: r.counts, people: r.people, buildMs: r.buildMs, cams: r.cams }
})
console.log(JSON.stringify(res, null, 1))
const fs = await import('fs')
for (const name of ['aerial', 'gate', 'main', 'food', 'street', 'wheel', 'plan', 'three', 'drone']) {
  const data = await p.evaluate((n) => { const r = window.shoot(n, 10, 0.6); if (!r) return null; const c = document.createElement('canvas'), g = document.getElementById('gl'); c.width = g.width; c.height = g.height; c.getContext('2d').drawImage(g, 0, 0); return c.toDataURL('image/jpeg', 0.88) }, name)
  if (!data) { console.log('no cam', name); continue }
  fs.writeFileSync(OUT + (process.env.MODE === 'boxes' ? 'box_' : '') + name + '.jpg', Buffer.from(data.split(',')[1], 'base64')); console.log('wrote', name)
}
await b.close()
