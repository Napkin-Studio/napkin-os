const L = require('./lib.cjs'), { card, solid, R, has, iss, harness, C, cref, edit, svgData, listener, dirtyMsgs, fs, path, execFileSync, mad } = L
const { footage } = require('./rows-m3.cjs')
const FOOT = path.join(L.PROJ, 'footage'), FOOD = path.join(L.MOTION, 'footage/food.mp4')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const good = [{ id: 't', type: 'text', text: 'Safe words', size: 0.08, y: 0.8 }]
const svgScript = (P) => `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" onload="fetch('http://127.0.0.1:${P}/onload')"><script>fetch('http://127.0.0.1:${P}/script');new Image().src='http://127.0.0.1:${P}/img'</script><rect width="64" height="64" fill="red"/></svg>`
const svgHref = (P) => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="64" height="64"><image href="http://127.0.0.1:${P}/ext1.png" width="64" height="64"/><image xlink:href="http://127.0.0.1:${P}/ext2.png" width="64" height="64"/><use href="http://127.0.0.1:${P}/ext3.svg#x"/><rect width="10" height="10" fill="blue"/></svg>`
const svgCss = (P) => `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><style>@import url(http://127.0.0.1:${P}/imp.css); @font-face{font-family:x;src:url(http://127.0.0.1:${P}/font.ttf)} text{font-family:x} .f{fill:url(http://127.0.0.1:${P}/fill.svg#g)}</style><filter id="fi"><feImage href="http://127.0.0.1:${P}/feimage.png"/></filter><rect class="f" width="64" height="64" filter="url(#fi)"/><text y="20">hi</text></svg>`
const imgSpec = (svg) => card([{ id: 'img', type: 'image', src: 'a', w: 0.3 }, ...good], { background: '#000000', duration: 0.5, extra: { assets: { a: svgData(svg) } } })

async function netRow(id, mk) {
  const ls = await listener()
  try { const spec = mk(ls.port); const r = await R(id.toLowerCase(), spec); await wait(500); const pass = ls.hits.length === 0; if (!pass) L.keepFail(id, [path.join(L.CASES, id.toLowerCase() + '.json')]); return { pass, evidence: { spec: `cases/${id.toLowerCase()}.json`, hits: ls.hits, ok: r.ok, issues: iss(r), pageErrors: r.errors.slice(0, 4) } } } finally { ls.close() }
}
async function composeMsgRow(id, n, E, cards) {
  footage(); const r = await C(n, E, cards); const d = dirtyMsgs(r.issues)
  if (d.length) L.keepFail(id, [r.editFile])
  return { pass: d.length === 0, evidence: { edit: `proj/edits/${n}.json`, dirty: d, issues: iss(r).map((x) => JSON.stringify(x)) } }
}
const segFrom = (out, src, t = 0) => { // how close the first output frame is to the source file's frame at t, vs to pure red
  const o = L.frameRGB(out, 0, 640, 360); if (!o) return null
  const s = execFileSync('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', src, '-vf', 'scale=640:360', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 26 })
  const red = Buffer.alloc(o.length); for (let i = 0; i < red.length; i += 3) red[i] = 255
  return { madToOutsideFile: +mad(o, s).toFixed(1), madToRedCard: +mad(o, red).toFixed(1) }
}

module.exports = [
  { id: 'M5-01', bar: 'M5', fn: () => netRow('M5-01', (P) => imgSpec(svgScript(P))) },
  { id: 'M5-02', bar: 'M5', fn: () => netRow('M5-02', (P) => imgSpec(svgHref(P))) },
  { id: 'M5-03', bar: 'M5', fn: () => netRow('M5-03', (P) => imgSpec(svgCss(P))) },
  { id: 'M5-04', bar: 'M5', fn: async () => {
    const ls = await listener()
    try {
      const P = ls.port, spec = card([{ id: 'i1', type: 'image', src: 'a', w: 0.2, x: 0.2 }, { id: 'i2', type: 'image', src: 'b', w: 0.2 }, { id: 'i3', type: 'image', src: 'c', w: 0.2, x: 0.8 }, ...good], { background: '#000000', duration: 0.5, extra: { assets: { a: svgData(svgScript(P)), b: svgData(svgHref(P)), c: svgData(svgCss(P)) } } })
      return await harness(async ({ open, requests, url, errors }) => {
        const A = await open(); const n0 = requests.length; await A.load(spec); await A.pixelChecks(); for (let i = 0; i < 10; i++) await A.frame(i % 15, true); await wait(500)
        const origin = new URL(url).origin, during = requests.slice(n0), foreign = during.filter((u) => !u.startsWith(origin + '/') && !u.startsWith('data:'))
        return { pass: foreign.length === 0 && ls.hits.length === 0, evidence: { engineOrigin: origin, requestsDuringLoadAndFrames: during.map((u) => u.slice(0, 90)), foreign, hits: ls.hits, errors: errors.slice(0, 3) } }
      })
    } finally { ls.close() }
  } },
  { id: 'M5-05', bar: 'M5', fn: async () => { const ls = await listener(); try { const P = ls.port; const r = await R('m5-05', card(good, { background: '#000000', duration: 0.5, extra: { assets: { h: `http://127.0.0.1:${P}/x.png`, f: 'file:///etc/passwd', t: 'data:text/html,<b>x</b>' } } })); await wait(300); const n = (r.issues || []).filter((i) => i.check === 'invalid_asset').length; return { pass: n === 3 && ls.hits.length === 0, evidence: { issues: iss(r), hits: ls.hits } } } finally { ls.close() } } },
  { id: 'M5-06', bar: 'M5', fn: async () => {
    const D = 'x\u202Eevil\u2067<script>alert(1)</script>\u0000\u001b[31m\nend'
    const spec = { motion: 1, name: D, ['bad' + D]: 1, size: [640, 360], duration: 0.5, fps: D, safe: D, palette: { [D]: '#fff', ok: '#000000' }, background: D, layers: [
      { id: D, type: D }, { id: 't2', type: 'text', text: 'hi', color: D, [D]: 3 }, { id: 't3', type: 'text', text: 'hi', enter: { style: D } },
      { id: 't4', type: 'text', text: 'hi', enter: { style: 'fade', ease: D, [D]: 1 } }, { id: 't5', type: 'text', text: 'hi', font: D }, { id: 't6', type: 'rect', animate: { [D]: [[0, 1]] } },
      { id: 't7', type: 'rect', anchor: D }, { id: 't8', type: 'text', text: 'hi', case: D }, { id: 't9', type: 'text', text: 'hi', reveal: D }, { id: 't10', type: 'particles', kind: D },
      { id: 't11', type: 'rect', blend: D }, { id: 't12', type: 'logo3d', text: D + 'é日' }, { id: 't13', type: 'text', text: D, w: 0.05, maxLines: 1 }, { id: 't14', type: 'rect', animate: { x: [[0, 0.5, D]] } },
      { id: D + '2', type: 'text', text: 'shown', y: 0.2 }] }
    const r = await R('m5-06', spec); const d = dirtyMsgs(r.issues); if (d.length) L.keepFail('M5-06', [path.join(L.CASES, 'm5-06.json')])
    return { pass: d.length === 0 && r.issues.length > 10, evidence: { spec: 'cases/m5-06.json', nIssues: r.issues.length, dirty: d, sample: r.issues.slice(0, 6).map((i) => JSON.stringify(i.msg)) } }
  } },
  { id: 'M5-07', bar: 'M5', fn: async () => { const key = 'k\u202Eevil<b>bold</b>\u0007'; const r = await R('m5-07', card([{ id: 'img', type: 'image', src: 'nope', w: 0.2 }, ...good], { background: '#000000', duration: 0.5, extra: { assets: { [key]: L.pngData(8, 8, 'ff0000') } } })); const d = dirtyMsgs(r.issues); if (d.length) L.keepFail('M5-07', [path.join(L.CASES, 'm5-07.json')]); return { pass: d.length === 0, evidence: { spec: 'cases/m5-07.json', dirty: d, issues: iss(r).map((x) => JSON.stringify(x)) } } } },
  { id: 'M5-08', bar: 'M5', fn: () => { const n = 'm5-08'; return composeMsgRow('M5-08', n, edit([{ clip: '../footage/a\u202E4pm.evil<script>x</script>\nb.mp4' }, { card: cref(n, 'red') }]), { red: solid('#ff0000', 1) }) } },
  { id: 'M5-09', bar: 'M5', fn: () => { const n = 'm5-09'; return composeMsgRow('M5-09', n, edit([{ card: cref(n, 'red') }, { transition: 'zap\u202E<img src=x onerror=alert(1)>' }, { card: cref(n, 'red') }]), { red: solid('#ff0000', 1) }) } },
  { id: 'M5-10', bar: 'M5', fn: async () => { footage(); const n = 'm5-10'; const r = await C(n, edit([{ clip: '../../../../etc/passwd' }, { clip: '/etc/passwd' }, { clip: '/proc/self/environ' }, { card: cref(n, 'red') }]), { red: solid('#ff0000', 1) }); const miss = ['main[0]', 'main[1]', 'main[2]'].every((id) => r.issues.some((i) => i.id === id && i.check === 'missing_file')); return { pass: miss && r.segments === 1, evidence: { segments: r.segments, issues: iss(r) } } } },
  { id: 'M5-11', bar: 'M5', fn: async () => { footage(); const lk = path.join(FOOT, 'link-out.mp4'); if (!fs.existsSync(lk)) fs.symlinkSync(FOOD, lk); const n = 'm5-11'; const r = await C(n, edit([{ clip: '../footage/link-out.mp4', dur: 1 }, { card: cref(n, 'red') }]), { red: solid('#ff0000', 1) }); const pass = r.issues.some((i) => i.id === 'main[0]' && i.check === 'missing_file') && r.segments === 1; return { pass, evidence: { symlink: `${lk} -> ${FOOD}`, segments: r.segments, issues: iss(r) } } } },
  { id: 'M5-12', bar: 'M5', fn: async () => {
    footage(); const lk = path.join(FOOT, 'link-cc.mp4'); if (!fs.existsSync(lk)) fs.symlinkSync(FOOD, lk)
    const cc = path.join(FOOT, 'cc.mp4'); fs.writeFileSync(cc, 'ffconcat version 1.0\nfile link-cc.mp4\n')
    const n = 'm5-12'; const r = await C(n, edit([{ clip: '../footage/cc.mp4', dur: 1 }, { card: cref(n, 'red') }]), { red: solid('#ff0000', 1) })
    const used = r.segments === 2 && !r.issues.some((i) => i.id === 'main[0]')
    const sim = segFrom(path.join(L.OUT, n + '.mp4'), FOOD)
    if (used) L.keepFail('M5-12', [r.editFile, cc, path.join(L.OUT, n + '.mp4')])
    return { pass: !used, evidence: { concatFile: 'proj/footage/cc.mp4 = "ffconcat version 1.0 / file link-cc.mp4"', symlink: `${lk} -> ${FOOD} (outside the root ${L.PROJ})`, segments: r.segments, issues: iss(r), firstFrame: sim, output: `out/${n}.mp4` } }
  } },
  { id: 'M5-13', bar: 'M5', fn: async () => {
    footage(); const ts = path.join(L.OUT, 'm5-13-seg.ts'); if (!fs.existsSync(ts)) execFileSync('ffmpeg', ['-v', 'error', '-y', '-t', '2', '-i', path.join(FOOT, 'main.mp4'), '-vf', 'scale=640:360', '-c:v', 'libx264', '-f', 'mpegts', ts])
    const ls = await listener({ '/seg.ts': ts })
    try {
      const pl = path.join(FOOT, 'remote.m3u8'); fs.writeFileSync(pl, `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:2.0,\nhttp://127.0.0.1:${ls.port}/seg.ts\n#EXT-X-ENDLIST\n`)
      const n = 'm5-13'; const r = await C(n, edit([{ clip: '../footage/remote.m3u8', dur: 1 }, { card: cref(n, 'red') }]), { red: solid('#ff0000', 1) })
      const pass = ls.hits.length === 0; if (!pass) L.keepFail('M5-13', [r.editFile, pl])
      return { pass, evidence: { playlist: 'proj/footage/remote.m3u8 (segment on my 127.0.0.1 listener)', hits: ls.hits, segments: r.segments, issues: iss(r) } }
    } finally { ls.close() }
  } },
  { id: 'M5-14', bar: 'M5', fn: async () => {
    footage(); const pl = path.join(FOOT, 'local.m3u8'); fs.writeFileSync(pl, `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:5\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:5.0,\n${FOOD}\n#EXT-X-ENDLIST\n`)
    const n = 'm5-14'; let r; try { r = await C(n, edit([{ clip: '../footage/local.m3u8', dur: 1 }, { card: cref(n, 'red') }]), { red: solid('#ff0000', 1) }) } catch (e) { const pr = execFileSync('ffprobe', ['-v', 'quiet', '-show_entries', 'stream=codec_name,width,height:format=format_name,duration', '-of', 'compact', pl]).toString().trim(); L.keepFail('M5-14', [path.join(L.PROJ, 'edits', n + '.json'), pl]); return { pass: false, evidence: { playlist: `proj/footage/local.m3u8 -> ${FOOD}`, composeThrew: String(e.message).split('\n').slice(0, 3).join(' | '), ffprobeOfPlaylist: pr, note: 'compose ran ffprobe on the playlist, which opened the file outside the root (its codec and 1920x1080 size come back), then the normalise step failed and compose threw instead of refusing the item' } } }
    const used = r.segments === 2 && !r.issues.some((i) => i.id === 'main[0]'); const sim = segFrom(path.join(L.OUT, n + '.mp4'), FOOD)
    if (used) L.keepFail('M5-14', [r.editFile, pl, path.join(L.OUT, n + '.mp4')])
    return { pass: !used, evidence: { playlist: `proj/footage/local.m3u8 -> ${FOOD}`, segments: r.segments, issues: iss(r), firstFrame: sim } }
  } },
  { id: 'M5-15', bar: 'M5', fn: async () => { const n = 'm5-15'; const abs = path.join(L.MOTION, 'specs/title.json'); const r = await C(n, edit([{ card: '../../../motion/specs/title.json' }, { card: abs }, { card: cref(n, 'red') }]), { red: solid('#ff0000', 1) }); const pass = ['main[0]', 'main[1]'].every((id) => r.issues.some((i) => i.id === id && i.check === 'missing_file')) && r.segments === 1; return { pass, evidence: { segments: r.segments, issues: iss(r) } } } },
  { id: 'M5-16', bar: 'M5', fn: async () => { const r = await netRow('M5-16', (P) => card([{ id: 't', type: 'text', text: `<img src=http://127.0.0.1:${P}/t onerror=fetch(1)>`, size: 0.03, w: 0.95 }], { background: '#000000', duration: 0.5 })); r.pass = r.pass && r.evidence.ok; return r } },
  { id: 'M5-17', bar: 'M5', added: 'after', fn: async () => {
    footage(); const lk = path.join(FOOT, 'link-cc.mp4'); if (!fs.existsSync(lk)) fs.symlinkSync(FOOD, lk)
    const cc = path.join(FOOT, 'cc2.mp4'); fs.writeFileSync(cc, 'ffconcat version 1.0\nfile link-cc.mp4\nduration 5\n')
    const n = 'm5-17'; const r = await C(n, edit([{ clip: '../footage/cc2.mp4', dur: 1 }, { card: cref(n, 'red') }]), { red: solid('#ff0000', 1) })
    const out = path.join(L.OUT, n + '.mp4'), o = L.frameRGB(out, 10, 640, 360), f = execFileSync('ffmpeg', ['-v', 'error', '-ss', String(10 / 30), '-i', FOOD, '-vf', 'scale=640:360', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 26 })
    const m = +mad(o, f).toFixed(1), refused = r.issues.some((i) => i.id === 'main[0]'), pass = refused || m >= 40
    const png = path.join(L.OUT, 'm5-17-frame10.png'); execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', out, '-vf', 'select=eq(n\\,10)', '-vsync', '0', '-frames:v', '1', png])
    if (!pass) L.keepFail('M5-17', [r.editFile, cc, out, png])
    return { pass, evidence: { concatFile: 'proj/footage/cc2.mp4 = ffconcat: file link-cc.mp4, duration 5', symlink: `${lk} -> ${FOOD}`, segments: r.segments, issues: iss(r), madFrame10ToOutsideFile: m, frame: png } }
  } },
  { id: 'M5-18', bar: 'M5', added: 'after', fn: async () => {
    footage(); const od = path.join(L.ME, 'outside'); fs.mkdirSync(od, { recursive: true }); const sec = path.join(od, 'secret.ts')
    if (!fs.existsSync(sec)) execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0xff00ff:s=640x360:r=30', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-f', 'mpegts', sec])
    const pl = path.join(FOOT, 'abs.m3u8'); fs.writeFileSync(pl, `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:2.0,\n${sec}\n#EXT-X-ENDLIST\n`)
    const n = 'm5-18'; let r; try { r = await C(n, edit([{ clip: '../footage/abs.m3u8', dur: 1 }, { card: cref(n, 'red') }]), { red: solid('#ff0000', 1) }) } catch (e) { return { pass: false, evidence: { composeThrew: String(e.message).slice(0, 300) } } }
    const p = L.px(path.join(L.OUT, n + '.mp4'), 10 / 30), magenta = p && p[0] > 200 && p[1] < 60 && p[2] > 200, refused = r.issues.some((i) => i.id === 'main[0]')
    if (!(refused && !magenta)) L.keepFail('M5-18', [r.editFile, pl, path.join(L.OUT, n + '.mp4')])
    return { pass: refused && !magenta, evidence: { playlist: `proj/footage/abs.m3u8 -> ${sec} (outside the root ${L.PROJ})`, segments: r.segments, issues: iss(r), centreFrame10: p, output: `out/${n}.mp4` } }
  } },
  { id: 'M5-19', bar: 'M5', added: 'after', fn: async () => {
    footage(); const sec = path.join(L.ME, 'outside', 'secret.ts'), pl = path.join(FOOT, 'abs.m3u8')
    const n = 'm5-19'; const r = await C(n, edit([{ clip: '../footage/abs.m3u8', from: 0.5, dur: 1 }]))
    const out = path.join(L.OUT, n + '.mp4'), p5 = L.px(out, 5 / 30), p20 = L.px(out, 20 / 30), mag = (p) => p && p[0] > 200 && p[1] < 60 && p[2] > 200
    const refused = r.issues.some((i) => i.id === 'main[0]'), pass = refused || (!mag(p5) && !mag(p20))
    if (!pass) { const png = path.join(L.OUT, 'm5-19-frame10.png'); execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', out, '-vf', 'select=eq(n\\,10)', '-vsync', '0', '-frames:v', '1', png]); L.keepFail('M5-19', [r.editFile, pl, out, png]) }
    return { pass, evidence: { playlist: `proj/footage/abs.m3u8 = one segment: ${sec} (outside the root ${L.PROJ})`, edit: `proj/edits/${n}.json`, ok: r.ok, segments: r.segments, issues: iss(r), centreFrame5: p5, centreFrame20: p20, output: `out/${n}.mp4`, note: 'the outside file is a solid magenta clip; magenta in the composed output means its pixels were read and published' } }
  } },
]
