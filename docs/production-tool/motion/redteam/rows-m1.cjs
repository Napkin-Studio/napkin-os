const L = require('./lib.cjs'), { card, R, harness, closeAll, pngData, svgData, fs, path } = L

const particles = card([
  { id: 'c', type: 'particles', kind: 'confetti', count: 300, seed: 5, area: [0.1, 0.9, 0.8, 0.05], direction: -90, spread: 60, speed: 2, size: 0.015, life: 2, colors: ['#E41E2B', '#FFC83D', '#2BB3A3'] },
  { id: 's', type: 'particles', kind: 'sparkle', count: 60, seed: 9, burst: false, area: [0.1, 0.1, 0.8, 0.8], size: 0.02, life: 0.8, colors: ['#FFF6D8'] },
  { id: 'n', type: 'particles', kind: 'snow', count: 200, seed: 3, burst: false, area: [0, -0.1, 1, 0.2], direction: 90, size: 0.01, life: 2 },
], { background: '#101418', duration: 2 })
const logos = card([
  { id: 'logo', type: 'logo3d', text: 'BRAND', size: 0.25, y: 0.4, color: '#E41E2B', animate: { rotY: [[0, -110], [1.2, 0, 'outCubic']], opacity: [[0, 0], [0.3, 1]] } },
  { id: 'ring', type: 'logo3d', shape: 'ring', size: 0.2, x: 0.8, y: 0.75, depth: 0.2, color: '#2BB3A3', metalness: 0.8, animate: { rotX: [[0, 0], [1.5, 180]] } },
], { background: '#0F1114', duration: 1.5 })
const texts = card([
  { id: 'bg', type: 'gradient', kind: 'linear', w: 1, h: 1, angle: 30, stops: [[0, '#1a1f2b'], [1, '#3a2030']] },
  { id: 't1', type: 'text', text: 'Determinism under pressure', size: 0.09, y: 0.35, reveal: 'letters', stagger: 0.03, enter: { style: 'blur', dur: 0.6 }, shadow: { color: '#000000cc', blur: 0.02, x: 0.004, y: 0.006 } },
  { id: 't2', type: 'text', text: 'words reveal with a plate', size: 0.05, y: 0.62, reveal: 'words', stagger: 0.1, enter: { style: 'rise', dur: 0.5 }, plate: { color: '#0F1114E6', pad: 0.02, radius: 0.01 }, color: '#F4F1EA' },
  { id: 'r', type: 'rect', y: 0.8, w: 0.5, h: 0.01, color: '#E41E2B', enter: { style: 'blur', dur: 1.5 }, shadow: { blur: 0.05, color: '#E41E2Bcc' } },
], { background: '#0F1114', duration: 2 })
const svgArt = svgData('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="120"><defs><radialGradient id="g"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#e41e2b"/></radialGradient></defs><rect width="200" height="120" fill="url(#g)"/><circle cx="60" cy="60" r="40" fill="#2bb3a3"/></svg>')
const images = card([
  { id: 'g1', type: 'gradient', kind: 'radial', w: 1.2, h: 1, stops: [[0, '#ff8a3d'], [1, '#00000000']], animate: { x: [[0, 0.2], [2, 0.8]] } },
  { id: 'g2', type: 'gradient', kind: 'linear', w: 1, h: 0.3, y: 0.8, angle: 0, stops: [[0, '#00ff0080'], [1, '#0000ff80']], blend: 'screen' },
  { id: 'i1', type: 'image', src: 'png', w: 0.3, x: 0.3, blend: 'multiply', enter: 'wipe-left' },
  { id: 'i2', type: 'image', src: 'svg', w: 0.3, h: 0.3, x: 0.7, fit: 'cover', blend: 'overlay', enter: { style: 'wipe-up', dur: 1 } },
  { id: 'e', type: 'ellipse', w: 0.2, h: 0.2, color: '#ffffff80', blend: 'add', stroke: { color: '#ff0000', width: 0.01 }, animate: { progress: [[0, 0], [1.5, 1]] } },
], { background: '#202020', duration: 2, extra: { assets: { png: pngData(64, 32, 'ff8800'), svg: svgArt } } })
const combo = card([
  { id: 'box', type: 'logo3d', shape: 'box', size: 0.3, x: 0.3, animate: { rotY: [[0, 0], [1.5, 270]], rotX: [[0, 20], [1.5, -20]] } },
  { id: 'em', type: 'particles', kind: 'embers', count: 300, seed: 21, burst: false, area: [0.4, 0.8, 0.6, 0.2], size: 0.02, life: 1.2, colors: ['#FF8A3D', '#FFE29A'] },
  { id: 'bu', type: 'particles', kind: 'bubbles', count: 100, seed: 22, burst: false, area: [0, 0.6, 1, 0.4], size: 0.03, life: 1.5 },
  { id: 'tx', type: 'text', text: 'Mixed load', size: 0.1, x: 0.65, y: 0.4, enter: { style: 'blur', dur: 1.2 }, shadow: { blur: 0.03 } },
], { background: '#0F1114', duration: 1.5, fps: 24 })

function cmp(a, b) { const d = []; for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) d.push(i); return d }
async function frames(api, spec, order) { const info = await api.load(spec); const out = {}; for (const i of order(info.frames)) out[i] = (await api.hash(i)).h; return { info, hashes: [...Array(info.frames).keys()].map((i) => out[i]) } }
const fwd = (n) => [...Array(n).keys()], rev = (n) => fwd(n).reverse()
const shuffle = (n, seed = 7) => { const a = fwd(n); let s = seed; for (let i = n - 1; i > 0; i--) { s = (s * 1103515245 + 12345) >>> 0; const j = s % (i + 1);[a[i], a[j]] = [a[j], a[i]] } return a }

async function renderPair(id, spec, p1, p2) {
  const a = await R(`${id}-p${p1}`, spec, { pages: p1 }), b = await R(`${id}-p${p2}`, spec, { pages: p2 })
  const d = cmp(a.hashes, b.hashes)
  const pass = a.ok && b.ok && a.hashes.length === a.frames && a.frames > 0 && d.length === 0
  if (!pass) L.keepFail(id, [path.join(L.CASES, `${id}-p${p1}.json`)])
  return { pass, evidence: { spec: `cases/${id}-p${p1}.json`, frames: a.frames, [`pages${p1}`]: a.hashes.slice(0, 3).concat('…'), [`pages${p2}`]: b.hashes.slice(0, 3).concat('…'), differing: d.slice(0, 20), nDiff: d.length, errors: [...a.errors, ...b.errors].slice(0, 5) } }
}

module.exports = [
  { id: 'M1-01', bar: 'M1', fn: () => renderPair('m1-01', particles, 1, 4) },
  { id: 'M1-02', bar: 'M1', fn: async () => harness(async ({ open, errors }) => {
    const A = await open(), B = await open()
    const a = await frames(A, particles, fwd), b = await frames(B, particles, rev), d = cmp(a.hashes, b.hashes)
    return { pass: d.length === 0 && a.hashes.length > 0, evidence: { frames: a.hashes.length, forwardFirst: a.hashes.slice(0, 3), reverseFirst: b.hashes.slice(0, 3), nDiff: d.length, differing: d.slice(0, 20), errors } }
  }) },
  { id: 'M1-03', bar: 'M1', fn: () => renderPair('m1-03', logos, 1, 3) },
  { id: 'M1-04', bar: 'M1', fn: async () => harness(async ({ open, errors }) => {
    L.save('m1-04.json', texts)
    const A = await open(), B = await open()
    const a = await frames(A, texts, fwd), b = await frames(B, texts, (n) => shuffle(n)), d = cmp(a.hashes, b.hashes)
    return { pass: d.length === 0 && a.hashes.length > 0, evidence: { spec: 'cases/m1-04.json', frames: a.hashes.length, nDiff: d.length, differing: d.slice(0, 20), errors } }
  }) },
  { id: 'M1-05', bar: 'M1', fn: async () => {
    const prev = JSON.parse(fs.readFileSync(path.join(L.OUT, 'm1-01-p4.mp4.report.json'), 'utf8')).hashes
    await closeAll()
    const r = await R('m1-05', particles, { pages: 4 }), d = cmp(prev, r.hashes)
    return { pass: r.ok && d.length === 0 && prev.length === r.frames, evidence: { note: 'closeAll() then a new browser', frames: r.frames, nDiff: d.length, differing: d.slice(0, 20) } }
  } },
  { id: 'M1-06', bar: 'M1', fn: () => renderPair('m1-06', images, 2, 4) },
  { id: 'M1-07', bar: 'M1', fn: async () => harness(async ({ open, errors }) => {
    const A = await open(), B = await open()
    const specA = card([{ id: 'l', type: 'logo3d', text: 'OTHER', size: 0.4, animate: { rotY: [[0, 40], [1, -40]] } }, { id: 't', type: 'text', text: 'state before', size: 0.08, y: 0.8, shadow: { blur: 0.05 } }], { size: [1280, 720], background: '#334455', duration: 1 })
    await A.load(specA); for (let i = 0; i < 5; i++) await A.hash(i)
    const a = await frames(A, logos, fwd), b = await frames(B, logos, fwd), d = cmp(a.hashes, b.hashes)
    return { pass: d.length === 0 && a.hashes.length > 0, evidence: { frames: a.hashes.length, nDiff: d.length, differing: d.slice(0, 20), errors } }
  }) },
  { id: 'M1-08', bar: 'M1', fn: async () => harness(async ({ open, errors }) => {
    const A = await open(), B = await open()
    await A.load(texts); const pc = await A.pixelChecks()
    const ha = []; const n = (await B.load(texts)).frames
    for (let i = 0; i < n; i++) ha.push((await A.hash(i)).h)
    const hb = []; for (let i = 0; i < n; i++) hb.push((await B.hash(i)).h)
    const d = cmp(ha, hb)
    return { pass: d.length === 0 && n > 0, evidence: { frames: n, pixelCheckTexts: pc.texts.length, nDiff: d.length, differing: d.slice(0, 20), errors } }
  }) },
  { id: 'M1-09', bar: 'M1', fn: () => renderPair('m1-09', combo, 4, 2) },
]
module.exports.specs = { particles, logos, texts, images, combo }
