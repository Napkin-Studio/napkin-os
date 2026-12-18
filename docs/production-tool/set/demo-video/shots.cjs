const { chromium } = require('playwright'); const fs = require('fs')
const SH = [
  // name, query, cam [p, g, fov], size
  ['p1', 'mode=boxes&sel=food', [[-150, 125, 185], [15, 0, -5], 38], [2680, 1640]],
  ['ghost', 'mode=ghost&ghost=food&sel=food', [[30, 42, 52], [86, 0, -6], 42], [2680, 1640]],
  ['dressA', '', [[48, 16, 36], [88, 1, -8], 44], [1280, 760]],
  ['dressB', 'dress=zero', [[48, 16, 36], [88, 1, -8], 44], [1280, 760]],
  ['shot_gate', '', [[0, 3, 128], [0, 6, 60], 46], [640, 360]],
  ['shot_street', '', [[-62, 7, 62], [30, 2, 62], 48], [640, 360]],
  ['shot_food', '', [[48, 16, 36], [88, 1, -8], 44], [640, 360]],
  ['shot_main', '', [[-20, 6, 10], [0, 8, -80], 42], [640, 360]],
  ['shot_wheel', '', [[70, 10, 110], [110, 14, 70], 46], [640, 360]],
  ['shot_aerial', '', [[-210, 150, 230], [0, 0, -5], 34], [640, 360]],
  ['main_big', '', [[-26, 7, 6], [0, 8, -80], 44], [2680, 1640]],
]
;(async () => {
  const only = process.argv[2]
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const labels = fs.existsSync('ui/img/labels.json') ? JSON.parse(fs.readFileSync('ui/img/labels.json')) : {}
  for (const [name, q, cam, [w, h]] of SH) {
    if (only && !only.split(',').includes(name)) continue
    const p = await b.newPage({ viewport: { width: 800, height: 450 } }); p.on('pageerror', e => console.log('PAGEERROR', e.message))
    await p.goto(`http://127.0.0.1:8765/fest.html?${q}&w=${w}&h=${h}`); await p.waitForFunction(() => window.ready === true, null, { timeout: 300000 })
    await p.evaluate((c) => window.cam(...c), cam)
    labels[name] = await p.evaluate(() => window.labels())
    const url = await p.evaluate(() => document.getElementById('gl').toDataURL('image/png'))
    fs.writeFileSync(`ui/img/${name}.png`, Buffer.from(url.split(',')[1], 'base64')); console.log(name, JSON.stringify(labels[name])); await p.close()
  }
  fs.writeFileSync('ui/img/labels.json', JSON.stringify(labels, null, 1)); await b.close()
})()
