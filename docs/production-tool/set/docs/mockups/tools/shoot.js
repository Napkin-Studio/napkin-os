const { chromium } = require('/opt/node22/lib/node_modules/playwright')
const dir = '/tmp/claude-0/s/526803119763/scratchpad/design/mockups/'
;(async () => {
  const b = await chromium.launch()
  const p = await b.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 })
  for (const f of process.argv.slice(2)) {
    await p.goto('file://' + dir + f + '.html'); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(300)
    await p.screenshot({ path: dir + f + '.png' }); console.log('shot', f)
  }
  await b.close()
})()
