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
  // 7. a card item's dur sets the card's length, and its layers still play their exit inside it
  {
    const c = card('dur', { duration: 3, background: '#000000', layers: [{ type: 'rect', w: 0.5, h: 0.5, color: '#ffffff', exit: { style: 'fade', dur: 0.3 } }] })
    const f = edit('dur', { main: [{ card: c, dur: 1.5 }, { transition: 'cut' }, { clip: '../../footage/gate.mp4', dur: 1 }], overlays: [{ card: c, at: 2.4, dur: 0.05 }, { card: c, at: 2.4, dur: 'x' }] })
    const r = await compose(f, path.join(OUT, 'dur.mp4'), { root: ROOT })
    rec('card dur: length', Math.abs(r.duration - 2.5) < 1e-6 && Math.abs(dur(r.out) - 2.5) <= 1 / 30 + 1e-3, `${r.duration} / ${r.out && dur(r.out)}`)
    const mid = (t) => { const b = frameAt(r.out, t); const i = (270 * 960 + 480) * 3; return b[i] }
    rec('card dur: exit plays before the cut', mid(0.8) > 200 && mid(1.43) < 40, `${mid(0.8)} ${mid(1.43)}`)
    rec('card dur: bad dur warned', r.issues.filter((i) => i.check === 'invalid_field').length === 2, JSON.stringify(r.issues.map((i) => i.check)))
  }
  // 8. an edit that isn't an object, or whose size or rate is wrong, is refused with an issue, never a crash
  {
    for (const [name, text] of [['null', 'null'], ['list', '[]'], ['number', '3'], ['string', '"x"']]) {
      const f = path.join(E, `shape-${name}.json`); fs.writeFileSync(f, text)
      let r; try { r = await compose(f, path.join(OUT, `shape-${name}.mp4`), { root: ROOT }) } catch (e) { r = { threw: e.message } }
      const i = r.issues && r.issues[0]
      rec(`edit shape: ${name} refused`, !r.threw && r.ok === false && i && i.check === 'invalid_edit' && i.id && i.level === 'error' && i.msg && i.fix, JSON.stringify(r))
    }
    for (const [name, o] of [['odd size', { size: [961, 540] }], ['size', { size: 'big' }], ['fps', { fps: 29.97 }], ['main', { main: { clip: 'x' } }]]) {
      const f = edit(`field-${name.replace(' ', '-')}`, { main: [{ clip: '../../footage/gate.mp4', dur: 1 }], ...o })
      const r = await compose(f, path.join(OUT, 'field.mp4'), { root: ROOT })
      rec(`edit field: bad ${name} refused`, r.ok === false && !r.out && r.issues.some((i) => i.check === 'invalid_field' && i.id === 'edit' && i.level === 'error'), JSON.stringify(r.issues))
    }
  }
  // 9. a transition with nothing after it is named, not dropped silently
  {
    const f = edit('last', { main: [{ clip: '../../footage/gate.mp4', dur: 1 }, { transition: 'fade', dur: 0.5 }] })
    const r = await compose(f, path.join(OUT, 'last.mp4'), { root: ROOT })
    rec('transition last: warned', r.issues.some((i) => i.check === 'transition_last' && i.id === 'main[1]' && i.level === 'warn') && Math.abs(r.duration - 1) < 1e-6, JSON.stringify(r.issues))
  }
  // 10. a wrong number is refused, never changed: from < 0, dur <= 0, not numbers; a card's dur out of range
  {
    const bad = [{ from: -3, dur: 1 }, { from: 'x', dur: 1 }, { dur: -1 }, { dur: 0 }, { dur: '2' }, { from: null }]
    const f = edit('numbers', { main: [...bad.map((b) => ({ clip: '../../footage/gate.mp4', ...b })), { card: card('num-k', { duration: 1, background: '#000000', layers: [{ type: 'rect', w: 0.1, h: 0.1 }] }), dur: 0.01 }, { clip: '../../footage/main.mp4', dur: 1 }] })
    const r = await compose(f, path.join(OUT, 'numbers.mp4'), { root: ROOT })
    const refused = (k, re) => r.issues.some((i) => i.id === `main[${k}]` && i.check === 'invalid_field' && i.level === 'error' && re.test(i.msg) && /left out/.test(i.msg))
    rec('numbers: bad from refused', refused(0, /from/) && refused(1, /from/) && refused(5, /from/), JSON.stringify(r.issues))
    rec('numbers: bad dur refused', refused(2, /dur/) && refused(3, /dur/) && refused(4, /dur/), JSON.stringify(r.issues))
    rec('numbers: bad card dur refused', refused(6, /dur/), JSON.stringify(r.issues))
    rec('numbers: the rest composed', r.segments === 1 && Math.abs(r.duration - 1) < 1e-6, `${r.segments} ${r.duration}`)
  }
  // 11. footage is a regular file in a video container, read with that demuxer only: a pipe, a still, a playlist or a
  // concat list (each naming a file outside the root) are refused, quickly, and no outside pixel reaches the output
  {
    const P = path.join(OUT, 'proj'), FT = path.join(P, 'footage'); fs.rmSync(P, { recursive: true, force: true }); fs.mkdirSync(path.join(P, 'edits'), { recursive: true }); fs.mkdirSync(FT, { recursive: true })
    const secret = path.join(OUT, 'outside-secret.ts'), secretMp4 = path.join(OUT, 'outside-secret.mp4')
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0xff00ff:s=320x180:r=30', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-f', 'mpegts', secret])
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', secret, '-c', 'copy', secretMp4])
    execFileSync('mkfifo', [path.join(FT, 'pipe.mp4')])
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x3366aa:s=320x180', '-frames:v', '1', path.join(FT, 'still.png')])
    fs.writeFileSync(path.join(FT, 'list.mp4'), `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,\n${secret}\n#EXT-X-ENDLIST\n`)
    fs.writeFileSync(path.join(FT, 'disguised.mp4'), `xxxxftyp#EXTM3U\n#EXTINF:2.0,\n${secret}\n#EXT-X-ENDLIST\n`)
    fs.symlinkSync(secretMp4, path.join(FT, 'link.mp4')); fs.writeFileSync(path.join(FT, 'cc.mp4'), 'ffconcat version 1.0\nfile link.mp4\nduration 2\n')
    fs.copyFileSync(path.join(ROOT, 'footage', 'gate.mp4'), path.join(FT, 'gate.mp4'))
    const clips = ['pipe.mp4', 'still.png', 'list.mp4', 'disguised.mp4', 'cc.mp4']
    const ef = path.join(P, 'edits', 'inputs.json'); fs.writeFileSync(ef, JSON.stringify({ compose: 1, size: [320, 180], fps: 30, main: [...clips.map((c) => ({ clip: `../footage/${c}`, from: 0.5, dur: 1 })), { clip: '../footage/gate.mp4', dur: 1 }] }))
    const t0 = Date.now(), r = await compose(ef, path.join(OUT, 'inputs.mp4'), { root: P }), secs = (Date.now() - t0) / 1000
    rec('inputs: each refused', clips.every((c, k) => r.issues.some((i) => i.id === `main[${k}]` && i.level === 'error' && i.check === 'bad_clip')), JSON.stringify(r.issues))
    rec('inputs: no hang on a pipe', secs < 60, `${secs} s`)
    rec('inputs: the real clip composed', r.segments === 1 && Math.abs(r.duration - 1) < 1e-6, `${r.segments} ${r.duration}`)
    const px = frameAt(r.out, 0.5); let mag = 0; for (let i = 0; i < px.length; i += 3) if (px[i] > 200 && px[i + 1] < 60 && px[i + 2] > 200) mag++
    rec('inputs: no outside pixels', mag === 0, `${mag} magenta pixels`)
  }
  // 12. text from the edit reaches a message only cleaned: no bidi or control characters, no markup
  {
    const f = edit('msgs', { main: [{ clip: '../../footage/a\u202E4pm.evil<script>x</script>\nb.mp4' }, { clip: '../../footage/gate.mp4', dur: 1 }, { transition: 'zap\u202E<img src=x onerror=alert(1)>\u0007' }, { clip: '../../footage/main.mp4', dur: 1, from: '\u202E<b>' }, { clip: '../../footage/main.mp4', dur: 1 }],
      overlays: [{ card: '<svg onload=x>\u2066.json', at: 0 }, { card: card('msg-k', { duration: 1, layers: [{ type: 'rect', w: 0.1, h: 0.1 }] }), at: 0, blend: '\u202E<i>' }] })
    const r = await compose(f, path.join(OUT, 'msgs.mp4'), { root: ROOT })
    const DIRTY = /[\u0000-\u001F\u007F-\u009F\u200E\u200F\u061C\u202A-\u202E\u2066-\u2069<>]/u
    const dirty = r.issues.filter((i) => DIRTY.test(i.msg || '') || DIRTY.test(i.fix || ''))
    rec('messages: edit text cleaned', dirty.length === 0 && r.issues.length >= 5, JSON.stringify(dirty.length ? dirty : r.issues))
  }
  // 13. an overlay's at goes to the nearest frame, and the card is shown for all of its frames
  {
    const w = card('snap-w', { duration: 1, layers: [{ type: 'rect', w: 1.02, h: 1.02, color: '#FFFFFF' }] })
    const k = card('snap-k', { duration: 3, background: '#000000', layers: [{ type: 'rect', w: 0.01, h: 0.01, color: '#000000' }] })
    const f = edit('snap', { main: [{ card: k }], overlays: [{ card: w, at: 1.55 }] })
    const r = await compose(f, path.join(OUT, 'snap.mp4'), { root: ROOT })
    const white = []; for (let n = 40; n < 85; n++) { const b = execFileSync('ffmpeg', ['-v', 'error', '-i', r.out, '-vf', `select=eq(n\\,${n})`, '-vsync', '0', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 26 }); if (b[(270 * 960 + 480) * 3] > 225) white.push(n) }
    rec('overlay at: snapped to a frame', r.issues.some((i) => i.check === 'at_snapped' && i.level === 'warn') && Math.abs(r.overlayAt[0] - 47 / 30) < 1e-6, JSON.stringify({ at: r.overlayAt, issues: r.issues }))
    rec('overlay at: every frame shown', white.length === 30 && white[0] === 47 && white[29] === 76, `${white[0]}..${white[white.length - 1]} (${white.length})`)
  }
  // 14. screen counts a transparent card as much as it is opaque: 10 % white over black is about 26, not 255
  {
    const g = card('glow', { duration: 2, layers: [{ type: 'rect', w: 1.02, h: 1.02, color: '#FFFFFF', opacity: 0.1 }] })
    const k = card('glow-k', { duration: 2, background: '#000000', layers: [{ type: 'rect', w: 0.01, h: 0.01, color: '#000000' }] })
    const f = edit('glow', { main: [{ card: k }], overlays: [{ card: g, at: 0, blend: 'screen' }] })
    const r = await compose(f, path.join(OUT, 'glow.mp4'), { root: ROOT })
    const b = frameAt(r.out, 1.0), i = (270 * 960 + 480) * 3, v = [b[i], b[i + 1], b[i + 2]]
    rec('screen: premultiplied', v.every((x) => x >= 18 && x <= 34), JSON.stringify(v))
  }
  // 15. the transitions either side of an item must both fit inside it with a frame to spare: the later one is a cut
  {
    const c = (name, col) => card(name, { duration: 2, background: col, layers: [{ type: 'rect', w: 0.01, h: 0.01, color: col }] })
    const f = edit('overlap', { main: [{ card: c('ov-r', '#FF0000') }, { transition: 'fade', dur: 1.5 }, { card: c('ov-g', '#00FF00') }, { transition: 'fade', dur: 1.5 }, { card: c('ov-b', '#0000FF') }] })
    const r = await compose(f, path.join(OUT, 'overlap.mp4'), { root: ROOT })
    rec('two transitions: overlap refused', r.issues.some((i) => i.check === 'transition_long' && i.id === 'main[3]') && !r.issues.some((i) => i.id === 'main[1]'), JSON.stringify(r.issues))
    rec('two transitions: the later is a cut', Math.abs(r.duration - 4.5) < 1e-6 && Math.abs(dur(r.out) - 4.5) <= 1 / 30 + 1e-3, `${r.duration}`)
  }
  const pass = results.filter((r) => r.pass).length
  console.log(JSON.stringify({ compose: { pass, fail: results.length - pass } }))
  await closeAll(); process.exit(0)
})().catch(async (e) => { console.error(e); await closeAll(); process.exit(1) })
