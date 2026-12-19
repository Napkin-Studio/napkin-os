// Compose tests. node test/compose.cjs
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process')
const { compose } = require('../tools/compose.cjs')
const { closeAll } = require('../tools/render.cjs')
const ROOT = path.join(__dirname, '..'), E = path.join(ROOT, 'edits', 'test'), OUT = path.join(ROOT, 'out', 'test'); fs.mkdirSync(E, { recursive: true }); fs.mkdirSync(OUT, { recursive: true })
const results = []; const rec = (name, pass, info = '') => { results.push({ name, pass, info }); console.log(pass ? 'pass' : 'FAIL', name, pass ? '' : info) }
const edit = (name, o) => { const f = path.join(E, name + '.json'); fs.writeFileSync(f, JSON.stringify({ compose: 1, size: [960, 540], fps: 30, ...o })); return f }
const dur = (f) => +execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString()
const frameAt = (f, t, w, h) => execFileSync('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', f, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 28 })
const card = (name, s) => { const f = path.join(E, name + '.card.json'); fs.writeFileSync(f, JSON.stringify({ motion: 1, ...s })); return '../test/' + path.basename(f) }

;(async () => {
  // 1. timing: cuts butt, xfades overlap by their length
  {
    const f = edit('timing', { main: [{ clip: '../../footage/gate.mp4', dur: 3 }, { transition: 'wipeleft', dur: 0.5 }, { clip: '../../footage/main.mp4', dur: 2 }, { transition: 'cut' }, { clip: '../../footage/food.mp4', from: 1, dur: 2.5 }, { transition: 'circleopen', dur: 1 }, { clip: '../../footage/aerial.mp4', dur: 2 }] })
    const r = await compose(f, path.join(OUT, 'timing.mp4'), { root: ROOT })
    const want = 3 + 2 - 0.5 + 2.5 + 2 - 1
    rec('timing: reported length', Math.abs(r.duration - want) < 1e-6, `${r.duration} vs ${want}`)
    rec('timing: file length', Math.abs(dur(r.out) - want) <= 1 / 30 + 1e-3, `${dur(r.out)} vs ${want}`)
    rec('timing: no issues', r.issues.length === 0, JSON.stringify(r.issues))
  }
  // 2. the stinger hides the cut: at the cut, every pixel is one of the stinger's colours
  {
    const f = edit('stinger', { main: [{ clip: '../../footage/gate.mp4', dur: 2 }, { transition: { stinger: '../../specs/stinger-bars.json' } }, { clip: '../../footage/main.mp4', dur: 2 }] })
    const r = await compose(f, path.join(OUT, 'stinger.mp4'), { root: ROOT })
    const cols = [[0x0F, 0x11, 0x14], [0xE4, 0x1E, 0x2B], [0xF4, 0xF1, 0xEA]]
    let worst = 1
    for (const t of [1.95, 2.0, 2.05]) {
      const px = frameAt(r.out, t, 960, 540); let hit = 0, n = 0
      for (let i = 0; i < px.length; i += 3 * 7) { n++; if (cols.some((c) => Math.abs(px[i] - c[0]) + Math.abs(px[i + 1] - c[1]) + Math.abs(px[i + 2] - c[2]) < 60)) hit++ }
      worst = Math.min(worst, hit / n)
    }
    rec('stinger: cut hidden', worst > 0.97, `${(worst * 100).toFixed(1)} % stinger colours around the cut`)
    rec('stinger: length kept', Math.abs(r.duration - 4) < 1e-6, r.duration)
  }
  // 3. bad items are refused one by one, and the rest still composes
  {
    fs.writeFileSync(path.join(E, 'broken.card.json'), '{ not json')
    const f = edit('bad', {
      main: [{ transition: 'fade' }, { clip: '../../footage/nope.mp4' }, { clip: '../../footage/gate.mp4', dur: 2 }, { transition: 'starwipe', dur: 0.5 }, { clip: '../../footage/main.mp4', dur: 9 },
        { transition: 'dissolve', dur: 3 }, { clip: '../../footage/food.mp4', dur: 1 }, { transition: { stinger: card('nocover', { duration: 1, layers: [{ type: 'rect', w: 1, h: 1 }] }) } }, { clip: '../../footage/aerial.mp4', dur: 1 },
        { card: '../test/broken.card.json' }, { clip: '/etc/passwd' }, { clip: '../../../../../../etc/hostname' }, { mystery: 1 }],
      overlays: [{ card: '../../specs/confetti.json', at: 999 }, { card: '../../specs/title.json', at: 0.5 }, { at: 1 }],
    })
    const r = await compose(f, path.join(OUT, 'bad.mp4'), { root: ROOT })
    const has = (c) => r.issues.some((i) => i.check === c)
    for (const c of ['transition_first', 'missing_file', 'invalid_transition', 'bad_range', 'transition_long', 'stinger_no_cover', 'not_json', 'invalid_item', 'overlay_opaque']) rec(`bad items: ${c}`, has(c), JSON.stringify(r.issues.map((i) => i.check)))
    rec('bad items: still composed', r.out && fs.existsSync(r.out) && r.segments === 4, `segments ${r.segments}`)
    // the two paths outside the project are refused as files outside it (and so are not among the 4 segments)
    rec('bad items: paths outside the project refused', r.issues.filter((i) => i.check === 'missing_file' && /etc/.test(i.msg)).length === 2 && r.segments === 4, JSON.stringify(r.issues.filter((i) => i.check === 'missing_file').map((i) => i.msg)))
  }
  // 4. overlay text over the real footage: no plate, light text on a light sky, must fail contrast
  {
    const c = card('weak-l3', { duration: 2, layers: [{ id: 'name', type: 'text', text: 'Maya Okafor', color: '#FFFFFF', size: 0.05, x: 0.5, y: 0.2 }] })
    const f = edit('contrast', { main: [{ clip: '../../footage/main.mp4', dur: 3 }], overlays: [{ card: c, at: 0.5 }] })
    const r = await compose(f, path.join(OUT, 'contrast.mp4'), { root: ROOT })
    rec('contrast over footage: footage used', r.segments === 1 && r.overlays === 1, JSON.stringify(r.issues))
    rec('contrast over footage: weak text fails', r.issues.some((i) => i.check === 'contrast' && i.id.endsWith('/name')), JSON.stringify(r.issues))
    const c2 = card('good-l3', { duration: 2, layers: [{ id: 'name', type: 'text', text: 'Maya Okafor', color: '#FFFFFF', size: 0.05, x: 0.5, y: 0.2, plate: { color: '#0F1114E6', pad: 0.015 } }] })
    const f2 = edit('contrast2', { main: [{ clip: '../../footage/main.mp4', dur: 3 }], overlays: [{ card: c2, at: 0.5 }] })
    const r2 = await compose(f2, path.join(OUT, 'contrast2.mp4'), { root: ROOT })
    rec('contrast over footage: footage used (2)', r2.segments === 1 && r2.overlays === 1, JSON.stringify(r2.issues))
    rec('contrast over footage: plated text passes', !r2.issues.some((i) => i.check === 'contrast'), JSON.stringify(r2.issues))
  }
  // 5. fast cuts between white and black flash, even though no card flashes on its own
  {
    const w = card('white', { duration: 0.1, background: '#FFFFFF', layers: [{ type: 'rect', w: 0.01, h: 0.01, color: '#FFFFFF' }] })
    const b = card('black', { duration: 0.1, background: '#000000', layers: [{ type: 'rect', w: 0.01, h: 0.01, color: '#000000' }] })
    const main = []; for (let i = 0; i < 14; i++) main.push({ card: i % 2 ? b : w })
    const f = edit('flash', { main })
    const r = await compose(f, path.join(OUT, 'flash.mp4'), { root: ROOT })
    rec('flashes across cuts', r.issues.some((i) => i.check === 'flashes'), JSON.stringify(r.issues.map((i) => i.check)))
  }
  // 6. screen blend brightens and never darkens
  {
    const f = edit('screen', { main: [{ clip: '../../footage/main.mp4', dur: 3 }], overlays: [{ card: '../../specs/leak.json', at: 0 }] })
    const f0 = edit('screen0', { main: [{ clip: '../../footage/main.mp4', dur: 3 }], overlays: [{ card: '../../specs/leak.json', at: 0, blend: 'screen' }] })
    const r0 = await compose(f0, path.join(OUT, 'screen.mp4'), { root: ROOT })
    const base = frameAt(path.join(OUT, 'screen.mp4.work', 'base.mp4'), 1.5), lit = frameAt(r0.out, 1.5)
    let darker = 0, brighter = 0; for (let i = 0; i < base.length; i += 3) { const d = lit[i] + lit[i + 1] + lit[i + 2] - base[i] - base[i + 1] - base[i + 2]; if (d < -24) darker++; if (d > 24) brighter++ }
    rec('screen blend: footage used', r0.segments === 1 && r0.overlays === 1, JSON.stringify(r0.issues))
    rec('screen blend brightens', brighter > base.length / 3 / 20 && darker < base.length / 3 / 500, `brighter ${brighter} darker ${darker}`)
    const r = await compose(f, path.join(OUT, 'screen-normal.mp4'), { root: ROOT })
    rec('opaque overlay without screen is warned', r.issues.some((i) => i.check === 'overlay_opaque'), JSON.stringify(r.issues.map((i) => i.check)))
  }
  const pass = results.filter((r) => r.pass).length
  console.log(JSON.stringify({ compose: { pass, fail: results.length - pass } }))
  await closeAll(); process.exit(0)
})().catch(async (e) => { console.error(e); await closeAll(); process.exit(1) })
