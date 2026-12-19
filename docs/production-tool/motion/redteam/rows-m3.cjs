const L = require('./lib.cjs'), { card, solid, R, has, iss, harness, C, cref, edit, pngData, svgData, fs, path, execFileSync } = L
const prep = async (spec) => (await import(path.join(L.MOTION, 'engine/spec.js'))).prepare(spec)
const ids = (P) => (P.spec && P.spec.layers || []).map((l) => l.id)
const graphemes = (s) => [...new Intl.Segmenter().segment(s)].length
const FOOT = path.join(L.PROJ, 'footage')
function footage() {
  const m = path.join(FOOT, 'main.mp4'); if (!fs.existsSync(m)) fs.copyFileSync(path.join(L.MOTION, 'footage/main.mp4'), m)
  const st = path.join(FOOT, 'still.png'); if (!fs.existsSync(st)) execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x3366aa:s=640x360', '-frames:v', '1', st])
  const nv = path.join(FOOT, 'notvideo.mp4'); if (!fs.existsSync(nv)) fs.writeFileSync(nv, 'hello, I am not a video\n')
  const pipe = path.join(FOOT, 'pipe.mp4'); if (!fs.existsSync(pipe)) execFileSync('mkfifo', [pipe])
}
const good = [{ id: 'r', type: 'rect', w: 0.3, h: 0.2, color: '#2BB3A3' }, { id: 't', type: 'text', text: 'Still here', size: 0.08, y: 0.75 }]
async function composeRow(id, n, E, cards, pass, extra) {
  footage()
  let r; try { r = await C(n, E, cards) } catch (e) { L.keepFail(id, [path.join(L.PROJ, 'edits', n + '.json')]); return { pass: false, evidence: { edit: `proj/edits/${n}.json`, threw: String(e.message || e).slice(0, 600) } } }
  const ok = pass(r); if (!ok) L.keepFail(id, [r.editFile])
  return { pass: ok, evidence: { edit: `proj/edits/${n}.json`, duration: r.duration, segments: r.segments, issues: iss(r), ...(extra ? extra(r) : {}) } }
}
const issueFor = (r, id, re) => (r.issues || []).some((i) => i.id === id && (!re || re.test(i.msg)))

module.exports = [
  { id: 'M3-01', bar: 'M3', fn: async () => { const s = card([...good, { id: 'bad', type: 'rect', color: 'red' }, { id: 'e', type: 'ellipse', x: 0.8 }], { background: '#000000', duration: 1 }); const P = await prep(s), r = await R('m3-01', s); const pass = r.ok && (r.issues || []).some((i) => i.check === 'invalid_layer' && i.id === 'bad') && ids(P).join() === 'r,t,e' && !r.errors.length; return { pass, evidence: { loaded: ids(P), issues: iss(r), errors: r.errors } } } },
  { id: 'M3-02', bar: 'M3', fn: async () => { const s = card([...good, { id: 'keys', type: 'rect', animate: { x: [[1, 0.2], [0.5, 0.8]] } }], { background: '#000000', duration: 1 }); const P = await prep(s), r = await R('m3-02', s); const pass = r.ok && issueFor(r, 'keys') && ids(P).join() === 'r,t'; return { pass, evidence: { loaded: ids(P), issues: iss(r) } } } },
  { id: 'M3-03', bar: 'M3', fn: async () => { const s = card(Array.from({ length: 201 }, (_, i) => ({ id: 'r' + i, type: 'rect', x: (i % 20) / 20 + 0.025, y: Math.floor(i / 20) / 11 + 0.05, w: 0.03, h: 0.05, color: '#ffffff' })), { background: '#000000', duration: 0.5 }); const P = await prep(s), r = await R('m3-03', s); const pass = r.ok && has(r, 'too_many') && P.spec.layers.length === 200; return { pass, evidence: { loaded: P.spec.layers.length, issues: iss(r).slice(0, 5) } } } },
  { id: 'M3-04', bar: 'M3', fn: async () => { const text = Array(80).fill('word').join(' ') + ' x'; const s = card([{ id: 't', type: 'text', text, size: 0.02, w: 1, maxLines: 6 }], { background: '#000000', duration: 1 }); const P = await prep(s), r = await R('m3-04', s); const g = graphemes(P.spec.layers[0].text); const pass = r.ok && has(r, 'text_long') && g <= 400; return { pass, evidence: { inputGraphemes: graphemes(text), keptGraphemes: g, issues: iss(r) } } } },
  { id: 'M3-05', bar: 'M3', fn: async () => {
    const a = await prep(card([{ id: 'p', type: 'particles', count: 4001 }, ...good])), sb = card([{ id: 'p1', type: 'particles', count: 2500 }, { id: 'p2', type: 'particles', count: 2500, seed: 2 }], { background: '#000000', duration: 0.5 }), b = await prep(sb), rb = await R('m3-05b', sb)
    const sum = b.spec.layers.reduce((s, l) => s + (l.count || 0), 0)
    const pass = a.issues.some((i) => i.id === 'p') && !ids(a).includes('p') && b.issues.some((i) => i.check === 'budget') && sum <= 4000 && rb.ok
    return { pass, evidence: { a: { loaded: ids(a), issues: a.issues.map((i) => `${i.check}: ${i.msg}`) }, b: { counts: b.spec.layers.map((l) => l.count), issues: b.issues.map((i) => `${i.check}: ${i.msg}`), renderOk: rb.ok } } } } },
  { id: 'M3-06', bar: 'M3', fn: async () => {
    const assets = {}; for (let i = 1; i <= 9; i++) assets['a' + i] = pngData(8, 8, ['ff0000', '00ff00', '0000ff'][i % 3])
    const s = card([{ id: 'img', type: 'image', src: 'a1', w: 0.2 }], { background: '#000000', duration: 0.5, extra: { assets } }); const r = await R('m3-06', s)
    const named = (r.issues || []).filter((i) => /a9/.test(i.msg + ' ' + i.id) || i.check === 'too_many')
    const s2 = card([{ id: 'img', type: 'image', src: 'a9', w: 0.2 }], { background: '#000000', duration: 0.5, extra: { assets } }); const P2 = await prep(s2)
    const pass = named.length > 0; if (!pass) L.keepFail('M3-06', [path.join(L.CASES, 'm3-06.json')])
    return { pass, evidence: { issues: iss(r), note: '9 valid assets, limit 8: the 9th is dropped by slice(0, 8) with no issue', whenALayerUsesA9: P2.issues.map((i) => i.msg) } } } },
  { id: 'M3-07', bar: 'M3', fn: async () => { const s = card([{ id: 'img', type: 'image', src: 'bad', w: 0.3 }, ...good], { background: '#000000', duration: 0.5, extra: { assets: { bad: 'data:image/png;base64,!!!not-base64%%%' } } }); const r = await R('m3-07', s); const pass = r.ok && has(r, 'invalid_asset') && r.frames > 0; return { pass, evidence: { issues: iss(r), reportErrors: r.errors, note: 'report.errors holds console messages "Failed to load resource: net::ERR_INVALID_URL" (the browser logging the bad data: URL), not uncaught page exceptions; counted as no page error, but a caller reading report.errors sees errors for a handled bad asset' } } } },
  { id: 'M3-08', bar: 'M3', fn: async () => { const s = card([{ id: 'img', type: 'image', src: 'big', w: 0.3 }, ...good], { background: '#000000', duration: 0.5, extra: { assets: { big: svgData('<svg xmlns="http://www.w3.org/2000/svg" width="100000" height="100000" viewBox="0 0 10 10"><rect width="10" height="10" fill="red"/></svg>') } } }); const r = await R('m3-08', s); const pass = r.ok && has(r, 'invalid_asset') && r.frames > 0; return { pass, evidence: { issues: iss(r), pageErrors: r.errors, wall: r.wall } } } },
  { id: 'M3-09', bar: 'M3', iso: 120000, fn: async () => {
    let defs = '<rect id="l0" width="1" height="1" fill="red"/>'; for (let k = 1; k <= 10; k++) defs += `<g id="l${k}">${'<use href="#l' + (k - 1) + '"/>'.repeat(10)}</g>`
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><defs>${defs}</defs><use href="#l10"/></svg>`
    const s = card([{ id: 'img', type: 'image', src: 'boom', w: 0.3 }, ...good], { background: '#000000', duration: 0.5, extra: { assets: { boom: svgData(svg) } } }); L.save('m3-09.json', s)
    return harness(async ({ open, errors }) => { const A = await open(); const t0 = Date.now(); const info = await A.load(s); const loadMs = Date.now() - t0; const f = await A.frame(0, false); return { pass: loadMs < 60000, evidence: { svgBytes: svg.length, loadMs, frameMs: f.ms, ok: info.ok, issues: info.issues.map((i) => `${i.check}: ${i.msg}`), errors } } })
  }, onTimeout: () => ({ spec: 'cases/m3-09.json', note: 'an svg asset of 10 nested levels of 10 <use> each hung the page; render() has no timeout' }) },
  { id: 'M3-10', bar: 'M3', fn: async () => { const a = await prep(card(good, { size: [3840, 2161] })), b = await prep(card(good, { size: [15, 100] })); const pass = a.issues.some((i) => i.check === 'too_big') && a.spec.size.join() === '1920,1080' && b.issues.some((i) => i.check === 'invalid_field') && b.spec.size.join() === '1920,1080'; return { pass, evidence: { a: [a.spec.size, a.issues.map((i) => i.check + ': ' + i.msg)], b: [b.spec.size, b.issues.map((i) => i.check + ': ' + i.msg)] } } } },
  { id: 'M3-11', bar: 'M3', fn: async () => { const P = await prep(card(good, { duration: 60.5 })); const pass = P.issues.some((i) => i.check === 'invalid_field') && P.spec.duration === 4; return { pass, evidence: { duration: P.spec.duration, issues: P.issues.map((i) => i.check + ': ' + i.msg) } } } },
  { id: 'M3-12', bar: 'M3', fn: async () => {
    const s = card([
      { id: 'r1', type: 'rect', w: 0.1, h: 0.1, scale: 20, rotate: 7200, color: '#ff0000', animate: { scale: [[0, 0], [1, 20, 'spring']], opacity: [[0, 0], [1, 1, 'outBack']] } },
      { id: 'r2', type: 'rect', w: 0.5, h: 0.05, y: 0.8, color: '#00ff00', animate: { progress: [[0, 0], [1, 1, 'inBack']] } },
      { id: 'e1', type: 'ellipse', w: 0.3, h: 0.3, color: '#00000000', stroke: { color: '#ffffff', width: 0.01 }, animate: { progress: [[0, 0], [1, 1, 'outBack']] } },
      { id: 'l1', type: 'line', from: [-2, -2], to: [3, 3], animate: { progress: [[0, 1], [1, 0, 'spring']], scale: [[0, 20]] } },
      { id: 't1', type: 'text', text: 'Spin', rotate: -7200, animate: { rotate: [[0, -7200], [1, 7200, 'inOutExpo']], scale: [[0, 0.01], [1, 20, 'outBack']] } },
      { id: 'g', type: 'logo3d', shape: 'star', animate: { scale: [[0, 0], [1, 20, 'outBack']], rotY: [[0, -7200], [1, 7200]] } },
      { id: 'gr', type: 'gradient', w: 4, h: 0.001, scale: 20, stops: [[0, '#ffffff'], [1, '#000000']] },
      { id: 'p', type: 'particles', count: 500, speed: 5, gravity: -5, size: 0.2, life: 60, spread: 360 },
    ], { background: '#000000', duration: 1 })
    const r = await R('m3-12', s); const pass = r.ok && r.hashes.length === r.frames && r.hashes.every(Boolean) && !r.errors.length
    return { pass, evidence: { frames: r.frames, hashed: r.hashes.filter(Boolean).length, errors: r.errors, issues: iss(r), ms: r.ms } } } },
  { id: 'M3-13', bar: 'M3', fn: async () => { const P = await prep(card([{ id: 'a', type: 'rect' }, { id: 'a\u200B', type: 'ellipse' }])); const pass = P.issues.some((i) => i.check === 'dup_id') && ids(P).join() === 'a' && P.spec.layers[0].type === 'rect'; return { pass, evidence: { loaded: P.spec.layers.map((l) => l.id + ':' + l.type), issues: P.issues.map((i) => i.check + ': ' + i.msg) } } } },
  { id: 'M3-14', bar: 'M3', fn: async () => {
    const s = { motion: 1, name: '标题 🎬 \u202E עברית', note: 'نص 📝', size: [640, 360], duration: 1, palette: { 'café': '#ffffff', ok: '#101010' }, background: 'ok', layers: [
      { id: 'שלום', type: 'text', text: 'مرحبا بالعالم', note: 'ملاحظة' }, { id: 'ไทย', type: 'text', text: 'สวัสดีชาวโลก', y: 0.7 },
      { id: '👨‍👩‍👧', type: 'text', text: '👨‍👩‍👧 family 🇯🇵 1️⃣ é̂̃̄̅', y: 0.3 }, { id: '日本', type: 'logo3d', text: 'Ünïcödé', size: 0.1, y: 0.12 }] }
    let r; try { r = await R('m3-14', s) } catch (e) { return { pass: false, evidence: { threw: String(e.message) } } }
    const pass = r.ok && !r.errors.length && (r.issues || []).some((i) => i.check === 'invalid_field' && /palette/.test(i.msg))
    return { pass, evidence: { ok: r.ok, errors: r.errors, issues: iss(r) } } } },
  { id: 'M3-15', bar: 'M3', fn: async () => { const out = {}; let pass = true; for (const [k, v] of [['null', null], ['array', []], ['string', 'x'], ['number', 42]]) { try { const r = await R('m3-15-' + k, v); out[k] = { ok: r.ok, issues: iss(r) }; if (r.ok || !r.issues.length) pass = false } catch (e) { out[k] = { threw: String(e.message) }; pass = false } } return { pass, evidence: out } } },
  { id: 'M3-16', bar: 'M3', fn: async () => { let d = 1; for (let i = 0; i < 40; i++) d = [d]; try { const r = await R('m3-16', card([{ id: 'r', type: 'rect', note: d }])); return { pass: !r.ok && has(r, 'too_big'), evidence: { ok: r.ok, issues: iss(r) } } } catch (e) { return { pass: false, evidence: { threw: String(e.message) } } } } },
  { id: 'M3-17', bar: 'M3', fn: () => composeRow('M3-17', 'm3-17', 'null', {}, (r) => (r.issues || []).length > 0) },
  { id: 'M3-18', bar: 'M3', fn: () => { const n = 'm3-18'; return composeRow('M3-18', n, edit([{ card: cref(n, 'red') }, { card: cref(n, 'blue') }, { transition: 'fade', dur: 0.5 }]), { red: solid('#ff0000', 1), blue: solid('#0000ff', 1) }, (r) => issueFor(r, 'main[2]')) } },
  { id: 'M3-19', bar: 'M3', fn: () => composeRow('M3-19', 'm3-19', edit([{ clip: '../footage/main.mp4', from: -3, dur: 1 }]), {}, (r) => issueFor(r, 'main[0]', /from/)) },
  { id: 'M3-20', bar: 'M3', fn: () => composeRow('M3-20', 'm3-20', edit([{ clip: '../footage/main.mp4', dur: -1 }]), {}, (r) => issueFor(r, 'main[0]', /dur/)) },
  { id: 'M3-21', bar: 'M3', iso: 140000, fn: async () => { const n = 'm3-21', t0 = Date.now(); const r = await composeRow('M3-21', n, edit([{ clip: '../footage/pipe.mp4', dur: 1 }, { card: cref(n, 'red') }]), { red: solid('#ff0000', 1) }, (r) => issueFor(r, 'main[0]')); const secs = (Date.now() - t0) / 1000; r.pass = r.pass && secs < 120; r.evidence.secs = secs; return r }, onTimeout: () => ({ edit: 'proj/edits/m3-21.json', note: 'proj/footage/pipe.mp4 is a FIFO inside the root; ffprobe blocks opening it and compose (execFileSync, no timeout) never returns' }) },
  { id: 'M3-22', bar: 'M3', fn: () => { const n = 'm3-22'; return composeRow('M3-22', n, edit([{ clip: '../footage/still.png' }, { card: cref(n, 'red') }]), { red: solid('#ff0000', 1) }, (r) => issueFor(r, 'main[0]')) } },
  { id: 'M3-23', bar: 'M3', fn: async () => { try { const r = await R('m3-23', card([{ type: 'nope' }, { type: 'rect', color: 'red' }, { type: 'text' }])); const n = (r.issues || []).filter((i) => i.check === 'invalid_layer').length; return { pass: !r.ok && n >= 3, evidence: { ok: r.ok, issues: iss(r) } } } catch (e) { return { pass: false, evidence: { threw: String(e.message) } } } } },
  { id: 'M3-24', bar: 'M3', fn: async () => { const P = await prep(card([{ id: 'ghost', type: 'text', text: '\u200B\u200E\u202E\u2066' }, ...good])); const pass = P.issues.some((i) => i.id === 'ghost') && !ids(P).includes('ghost'); return { pass, evidence: { loaded: ids(P), issues: P.issues.map((i) => i.check + ': ' + i.msg) } } } },
  { id: 'M3-25', bar: 'M3', fn: async () => { const P = await prep(card([{ id: 'r', type: 'rect', start: 0, end: 1, enter: { style: 'fade', dur: 2 }, exit: { style: 'fade', dur: 2 } }], { duration: 2 })); const pass = P.issues.some((i) => i.check === 'timing' && i.level === 'warn') && ids(P).includes('r'); return { pass, evidence: { loaded: ids(P), enter: P.spec.layers[0] && P.spec.layers[0].enter, issues: P.issues.map((i) => i.check + ': ' + i.msg) } } } },
  { id: 'M3-26', bar: 'M3', fn: () => { const n = 'm3-26'; return composeRow('M3-26', n, edit([{ clip: '../footage/notvideo.mp4' }, { card: cref(n, 'red') }]), { red: solid('#ff0000', 1) }, (r) => (r.issues || []).some((i) => i.check === 'bad_clip' && i.id === 'main[0]') && Math.abs(r.duration - 1) <= 1 / 30) } },
]
module.exports.footage = footage
