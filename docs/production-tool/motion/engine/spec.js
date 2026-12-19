// The motion spec: what Claude (or a person) writes to describe a card, a transition or an effect. prepare(raw)
// checks it and returns { spec, issues }: a clean copy the renderer can trust, and a list of what was wrong.
// A bad layer is refused on its own (with an issue that says why); the rest of the card still renders. Only a spec
// that cannot be read at all (not an object, too big, no layers) is refused whole.
//
// Units: positions are fractions of the frame (x of its width, y of its height; 0,0 is top left). Type size and
// corner radius are fractions of the frame's short side, so a card reads the same at 16:9, 9:16 and 1:1.
// Times are seconds from the start of the card.
import { clean, quote } from './text.js'
import { budget } from './budget.js'
import { EASES, MOVES } from './timeline.js'

export const LIMITS = {
  nodes: 200000, layers: 200, text: 400, keys: 64, palette: 16, particles: 4000, duration: 60, side: [16, 3840],
  assets: 8, assetBytes: 4 * 1024 * 1024, units: 400, stops: 16,
}
export const FPS = [24, 25, 30, 50, 60]
export const FONTS = ['Geist', 'Geist Mono']
export const ANCHORS = ['center', 'top-left', 'top', 'top-right', 'left', 'right', 'bottom-left', 'bottom', 'bottom-right']
export const BLENDS = ['normal', 'screen', 'add', 'multiply', 'overlay']
export const PARTICLE_KINDS = ['confetti', 'sparkle', 'dust', 'snow', 'bubbles', 'embers']
export const SHAPES3D = ['disc', 'ring', 'box', 'star']
export const RESERVED_ID = /^layer\[\d+\]$/
const NAMED = { white: '#ffffff', black: '#000000', transparent: '#00000000' }

// ---- small parsers: each returns { v } or { e: message } ----------------------------------------------------------
const num = (lo, hi) => (x) => (typeof x !== 'number' || !Number.isFinite(x) ? { e: `must be a number (got ${typeof x === 'number' ? String(x) : typeof x})` } : x < lo || x > hi ? { e: `must be between ${lo} and ${hi} (got ${x})` } : { v: x })
const int = (lo, hi) => (x) => (Number.isInteger(x) ? num(lo, hi)(x) : { e: `must be a whole number (got ${typeof x === 'number' ? x : typeof x})` })
const oneOf = (list) => (x) => (list.includes(x) ? { v: x } : { e: `must be one of ${list.join(', ')} (got ${quote(String(x), 30)})` })
const bool = () => (x) => (typeof x === 'boolean' ? { v: x } : { e: 'must be true or false' })
const str = (max) => (x) => (typeof x !== 'string' ? { e: 'must be text' } : { v: clean(x).slice(0, max * 4) })
const point = () => (x) => (Array.isArray(x) && x.length === 2 && x.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= -2 && n <= 3) ? { v: [x[0], x[1]] } : { e: 'must be [x, y], fractions of the frame' })

/** #rgb, #rgba, #rrggbb, #rrggbbaa, white, black, transparent, or a palette name. Returns [r, g, b, a] (a 0..1). */
export function parseColor(x, palette = {}) {
  if (typeof x !== 'string') return { e: 'must be a colour like "#E41E2B" or a palette name' }
  let s = x.trim(); if (palette[s]) return { v: palette[s] }
  s = NAMED[s.toLowerCase()] || s
  const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s)
  if (!m) return { e: `${quote(x, 30)} is not a colour (use "#rrggbb", or a name from palette: ${Object.keys(palette).join(', ') || 'none defined'})` }
  let h = m[1]; if (h.length <= 4) h = [...h].map((c) => c + c).join('')
  const v = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); v.push(h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1)
  return { v }
}
export const css = (c, k = 1) => `rgba(${c[0]},${c[1]},${c[2]},${+(c[3] * k).toFixed(4)})`

// ---- the fields of each layer type --------------------------------------------------------------------------------
const COMMON = ['id', 'type', 'start', 'end', 'x', 'y', 'anchor', 'opacity', 'scale', 'rotate', 'blend', 'enter', 'exit', 'animate', 'shadow', 'note']
const TYPES = {
  text: ['text', 'font', 'weight', 'size', 'color', 'align', 'w', 'h', 'lineHeight', 'tracking', 'case', 'reveal', 'stagger', 'plate', 'maxLines', 'minSize'],
  rect: ['w', 'h', 'color', 'radius', 'stroke', 'gradient'],
  ellipse: ['w', 'h', 'color', 'stroke'],
  line: ['from', 'to', 'width', 'color', 'cap'],
  image: ['src', 'w', 'h', 'fit'],
  logo3d: ['text', 'shape', 'font', 'weight', 'size', 'depth', 'color', 'metalness', 'roughness', 'light', 'bevel'],
  particles: ['kind', 'vary', 'count', 'colors', 'seed', 'area', 'burst', 'speed', 'gravity', 'spread', 'size', 'life', 'direction'],
  gradient: ['kind', 'stops', 'w', 'h', 'angle'],
}
const PROPS = { x: [-2, 3], y: [-2, 3], scale: [0, 20], scaleX: [0, 20], scaleY: [0, 20], rotate: [-7200, 7200], opacity: [0, 1], progress: [0, 1], rotX: [-7200, 7200], rotY: [-7200, 7200] }
const TOP = ['motion', 'name', 'size', 'fps', 'duration', 'background', 'palette', 'layers', 'cover', 'assets', 'note', 'safe']

function near(word, list) {           // the closest allowed name, for "did you mean"
  if (typeof word !== 'string' || word.length > 40) return null      // no name is that long: no suggestion (and no cost)
  const d = (a, b) => { const m = a.length, n = b.length, r = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]); for (let j = 1; j <= n; j++) r[0][j] = j; for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) r[i][j] = Math.min(r[i - 1][j] + 1, r[i][j - 1] + 1, r[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return r[m][n] }
  const SYN = { colour: 'color', fontSize: 'size', font_size: 'size', fontWeight: 'weight', duration: 'end', delay: 'start', content: 'text', label: 'text', width: 'w', height: 'h', position: 'x', alpha: 'opacity', rotation: 'rotate', in: 'enter', out: 'exit', animation: 'enter', keyframes: 'animate' }
  if (SYN[word] && list.includes(SYN[word])) return SYN[word]
  let best = null, bd = 3; for (const w of list) { const k = d(word.toLowerCase(), w.toLowerCase()); if (k < bd) { bd = k; best = w } } return best
}
function countNodes(x, cap, maxDepth = 32) {   // how big and how deep the input is, before anything reads it
  let n = 0, deep = 0; const st = [[x, 0]]
  while (st.length) {
    const [v, d] = st.pop(); if (++n > cap) return { n, deep }; if (d > deep) deep = d; if (deep > maxDepth) return { n, deep }
    if (v && typeof v === 'object') { if (Array.isArray(v)) { if (v.length > cap) return { n: cap + 1, deep }; for (const y of v) st.push([y, d + 1]) } else for (const k in v) st.push([v[k], d + 1]) }
  }
  return { n, deep }
}

/** Check a spec. Returns { spec, issues, ok } — ok is false when nothing can be rendered. */
export function prepare(raw) {
  const issues = [], err = (check, id, msg, fix, level = 'error') => issues.push({ check, id, level, msg, fix })
  let S = raw
  if (typeof S === 'string') { if (S.length > 8e6) { err('too_big', 'spec', 'The spec is over 8 MB of text: it was not read', 'Split it into several cards'); return { spec: null, issues, ok: false } } try { S = JSON.parse(S) } catch (e) { err('not_json', 'spec', `The spec is not valid JSON: ${quote(e.message, 120)}`, 'Fix the JSON'); return { spec: null, issues, ok: false } } }
  if (!S || typeof S !== 'object' || Array.isArray(S)) { err('not_a_spec', 'spec', 'The spec must be an object with "layers"', 'Wrap the layers in { "layers": [...] }'); return { spec: null, issues, ok: false } }
  const size0 = countNodes(S, LIMITS.nodes)
  if (size0.n > LIMITS.nodes) { err('too_big', 'spec', `The spec has more than ${LIMITS.nodes.toLocaleString('en')} values: it was not read`, 'Split it into several cards'); return { spec: null, issues, ok: false } }
  if (size0.deep > 32) { err('too_big', 'spec', 'The spec is nested more than 32 levels deep: it was not read', 'A spec is a few levels deep: check how it was built'); return { spec: null, issues, ok: false } }
  if (S.note !== undefined && typeof S.note !== 'string') err('invalid_field', 'spec', 'note must be text: it is ignored', 'Make it a sentence', 'warn')
  for (const k of Object.keys(S)) if (!TOP.includes(k)) { const n = near(k, TOP); err('unknown_field', 'spec', `${quote(k, 40)} is not a spec field: it is ignored${n ? ` (did you mean "${n}"?)` : ''}`, n ? `Rename it to "${n}"` : 'Remove it', 'warn') }
  const top = (k, parse, def) => { if (S[k] === undefined) return def; const r = parse(S[k]); if (r.e) { err('invalid_field', 'spec', `${k} ${r.e}: the default (${JSON.stringify(def)}) is used`, `Fix ${k}`); return def } return r.v }
  if (S.motion !== undefined && S.motion !== 1) err('version', 'spec', `This is motion spec 1; the spec says ${quote(String(S.motion), 10)}`, 'Set "motion": 1', 'warn')
  const spec = { motion: 1, name: top('name', str(120), 'card'), fps: top('fps', oneOf(FPS), 30), duration: top('duration', num(0.1, LIMITS.duration), 4) }
  // size: [w, h] in pixels, even numbers (video encoders need them)
  let size = [1920, 1080]
  if (S.size !== undefined) {
    const z = S.size
    if (Array.isArray(z) && z.length === 2 && z.every((n) => Number.isInteger(n) && n >= LIMITS.side[0] && n <= LIMITS.side[1])) size = z.map((n) => n + (n % 2))
    else err('invalid_field', 'spec', `size must be [width, height] in whole pixels, each ${LIMITS.side[0]}–${LIMITS.side[1]}: 1920×1080 is used`, 'Fix size')
    if (size[0] * size[1] > 3840 * 2160) { err('too_big', 'spec', `size ${size[0]}×${size[1]} is more than 4K: 1920×1080 is used`, 'Use at most 3840×2160 pixels'); size = [1920, 1080] }
  }
  spec.size = size; spec.short = Math.min(...size)
  // palette first: every colour after it may name one
  const palette = {}
  if (S.palette !== undefined) {
    if (!S.palette || typeof S.palette !== 'object' || Array.isArray(S.palette)) err('invalid_field', 'spec', 'palette must be { name: "#rrggbb" }: it is ignored', 'Fix palette')
    else for (const [k, v] of Object.entries(S.palette).slice(0, LIMITS.palette)) { if (!/^[A-Za-z][\w-]{0,31}$/.test(k)) { err('invalid_field', 'spec', `palette name ${quote(k, 30)} must be a short word: it is ignored`, 'Rename it'); continue } const c = parseColor(v); if (c.e) err('invalid_field', 'spec', `palette ${k}: ${c.e}`, 'Fix it'); else palette[k] = c.v }
    if (Object.keys(S.palette || {}).length > LIMITS.palette) err('too_many', 'spec', `palette has more than ${LIMITS.palette} colours: the rest are ignored`, 'Keep the brand palette short', 'warn')
  }
  spec.palette = palette
  spec.background = S.background === undefined || S.background === 'transparent' ? null : (() => { const c = parseColor(S.background, palette); if (c.e) { err('invalid_field', 'spec', `background ${c.e}: transparent is used`, 'Fix background'); return null } return c.v })()
  spec.safe = top('safe', oneOf(['broadcast', 'social', 'none']), 'broadcast')
  spec.cover = null
  if (S.cover !== undefined) {
    const c = S.cover
    if (Array.isArray(c) && c.length === 2 && c.every((n) => typeof n === 'number' && Number.isFinite(n)) && c[0] >= 0 && c[1] > c[0] && c[1] <= spec.duration) spec.cover = [c[0], c[1]]
    else err('invalid_field', 'spec', `cover must be [from, to] seconds inside the card (0–${spec.duration})`, 'Fix cover: the window when the transition hides the whole frame')
  }
  // assets: images the spec may draw, as data: URLs (png, jpeg, webp, svg). Nothing is fetched from anywhere else.
  spec.assets = {}
  if (S.assets !== undefined) {
    if (!S.assets || typeof S.assets !== 'object' || Array.isArray(S.assets)) err('invalid_field', 'spec', 'assets must be { name: "data:image/png;base64,…" }', 'Fix assets')
    else {
      const all = Object.keys(S.assets)
      if (all.length > LIMITS.assets) err('too_many', 'spec', `${all.length} assets: only the first ${LIMITS.assets} are kept; ${all.slice(LIMITS.assets, LIMITS.assets + 4).map((k) => quote(k, 30)).join(', ')}${all.length > LIMITS.assets + 4 ? '…' : ''} are dropped, and layers that use them are left out`, `Use at most ${LIMITS.assets} assets`)
    }
    if (S.assets && typeof S.assets === 'object' && !Array.isArray(S.assets)) for (const [k, v] of Object.entries(S.assets).slice(0, LIMITS.assets)) {
      if (typeof v !== 'string' || !/^data:image\/(png|jpeg|webp|svg\+xml)(;base64)?,/.test(v)) { err('invalid_asset', clean(k).slice(0, 30), `Asset ${quote(k, 30)} must be a data: URL of a png, jpeg, webp or svg image (nothing is fetched)`, 'Embed the image'); continue }
      if (v.length > LIMITS.assetBytes * 1.37) { err('invalid_asset', clean(k).slice(0, 30), `Asset ${quote(k, 30)} is over 4 MB: it is left out`, 'Use a smaller image'); continue }
      spec.assets[k] = v
    }
  }
  // layers
  if (!Array.isArray(S.layers) || !S.layers.length) { err('no_layers', 'spec', 'The spec has no layers: there is nothing to draw', 'Add "layers": [...]'); return { spec, issues, ok: false } }
  if (S.layers.length > LIMITS.layers) err('too_many', 'spec', `${S.layers.length} layers: only the first ${LIMITS.layers} are drawn`, 'Use fewer layers (particles draw many pieces as one layer)')
  const ids = new Set(), layers = []
  let particles = 0
  S.layers.slice(0, LIMITS.layers).forEach((raw, k) => {
    const L = layer(raw, k, spec, palette, ids, err)
    if (!L) return
    if (L.type === 'particles') { if (particles + L.count > LIMITS.particles) { err('budget', L.id, `${quote(L.id)} would take the card past ${LIMITS.particles} particles: it has ${LIMITS.particles - particles} left`, 'Use fewer particles', 'warn'); L.count = LIMITS.particles - particles; if (L.count <= 0) return } particles += L.count }
    ids.add(L.id); layers.push(L)
  })
  spec.layers = layers
  budget(spec, issues)
  return { spec, issues, ok: spec.layers.length > 0 }
}

function layer(raw, k, spec, palette, ids, err) {
  const auto = `layer[${k}]`
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { err('invalid_layer', auto, `Layer ${k + 1} is not an object: it is left out`, 'Each layer is { "type": …, … }'); return null }
  let id = auto
  if (raw.id !== undefined) {
    if (typeof raw.id !== 'string' || !clean(raw.id)) { err('invalid_layer', auto, `Layer ${k + 1}'s id must be text: it is left out`, 'Give it a name'); return null }
    id = clean(raw.id).slice(0, 64)
    if (RESERVED_ID.test(id)) { err('reserved_id', id, `${quote(id)} is the form of name the engine gives unnamed layers: layer ${k + 1} is left out`, 'Name it something else'); return null }
  }
  if (ids.has(id)) { err('dup_id', id, `Two layers are called ${quote(id)}: the second (layer ${k + 1}) is left out`, 'Rename one'); return null }
  const type = raw.type
  if (!TYPES[type]) { const n = typeof type === 'string' ? near(type, Object.keys(TYPES)) : null; err('invalid_layer', id, `${quote(id)} has type ${quote(String(type), 20)}; the types are ${Object.keys(TYPES).join(', ')}: it is left out${n ? ` (did you mean "${n}"?)` : ''}`, 'Fix its type'); return null }
  const allowed = [...COMMON, ...TYPES[type]]
  for (const f of Object.keys(raw)) if (!allowed.includes(f)) { const n = near(f, allowed); err('unknown_field', id, `${quote(id)}: ${quote(f, 30)} is not a field of a ${type} layer: it is ignored${n ? ` (did you mean "${n}"?)` : ''}`, n ? `Rename it to "${n}"` : 'Remove it', 'warn') }
  let bad = null
  const get = (f, parse, def) => { if (raw[f] === undefined) return def; const r = parse(raw[f]); if (r.e) { bad = bad || `${f} ${r.e}`; return def } return r.v }
  const color = (f, def) => { if (raw[f] === undefined) return def; const c = parseColor(raw[f], palette); if (c.e) { bad = bad || `${f}: ${c.e}`; return def } return c.v }
  const D = spec.duration
  const L = { id, type, start: get('start', num(0, D), 0), end: get('end', num(0, LIMITS.duration * 2), D) }
  if (L.end > D) { err('timing', id, `${quote(id)} ends at ${L.end} s, after the card (${D} s): it is cut at ${D} s`, 'End it within the card', 'warn'); L.end = D }
  if (L.end <= L.start) bad = bad || `ends (${L.end} s) before it starts (${L.start} s)`
  Object.assign(L, { x: get('x', num(-2, 3), 0.5), y: get('y', num(-2, 3), 0.5), anchor: get('anchor', oneOf(ANCHORS), 'center'), opacity: get('opacity', num(0, 1), 1), scale: get('scale', num(0, 20), 1), rotate: get('rotate', num(-7200, 7200), 0), blend: get('blend', oneOf(BLENDS), 'normal') })
  for (const which of ['enter', 'exit']) {
    const e = raw[which]
    if (e === undefined) { L[which] = null; continue }
    const o = typeof e === 'string' ? { style: e } : e
    if (!o || typeof o !== 'object' || Array.isArray(o)) { bad = bad || `${which} must be a style name or { style, dur, delay, ease }`; continue }
    for (const f of Object.keys(o)) if (!['style', 'dur', 'delay', 'ease', 'dist'].includes(f)) err('unknown_field', id, `${quote(id)}: ${which}.${quote(f, 20)} is not a field: it is ignored`, 'Use style, dur, delay, ease, dist', 'warn')
    const style = MOVES[o.style] ? o.style : null
    if (!style) { bad = bad || `${which} style ${quote(String(o.style), 20)} is not one of ${Object.keys(MOVES).join(', ')}`; continue }
    const r = { style, dur: 0.5, delay: 0, ease: null, dist: undefined }
    if (o.dur !== undefined) { const v = num(0, 30)(o.dur); if (v.e) bad = bad || `${which}.dur ${v.e}`; else r.dur = v.v }
    if (o.delay !== undefined) { const v = num(0, 30)(o.delay); if (v.e) bad = bad || `${which}.delay ${v.e}`; else r.delay = v.v }
    if (o.dist !== undefined) { const v = num(-2, 2)(o.dist); if (v.e) bad = bad || `${which}.dist ${v.e}`; else r.dist = v.v }
    if (o.ease !== undefined) { if (EASES[o.ease]) r.ease = o.ease; else bad = bad || `${which}.ease ${quote(String(o.ease), 20)} is not one of ${Object.keys(EASES).join(', ')}` }
    L[which] = r
  }
  // an enter and an exit longer than the layer: both shortened to fit, in proportion
  const span = L.end - L.start, need = (L.enter ? L.enter.delay + L.enter.dur : 0) + (L.exit ? L.exit.dur : 0)
  if (need > span && span > 0) { const f = span / need; if (L.enter) { L.enter.dur *= f; L.enter.delay *= f } if (L.exit) L.exit.dur *= f; err('timing', id, `${quote(id)}'s enter and exit (${need.toFixed(2)} s) are longer than it is on screen (${span.toFixed(2)} s): both were shortened`, 'Shorten them, or keep the layer on longer', 'warn') }
  // animate: { prop: [[t, value, ease?], …] }, t in card seconds, strictly increasing
  L.animate = {}
  if (raw.animate !== undefined) {
    if (!raw.animate || typeof raw.animate !== 'object' || Array.isArray(raw.animate)) bad = bad || 'animate must be { property: [[time, value], …] }'
    else for (const [p, keys] of Object.entries(raw.animate)) {
      if (!PROPS[p]) { err('unknown_field', id, `${quote(id)}: animate.${quote(p, 20)} cannot be animated (${Object.keys(PROPS).join(', ')} can): it is ignored`, 'Animate one of those', 'warn'); continue }
      if ((p === 'rotX' || p === 'rotY') && type !== 'logo3d') { err('unknown_field', id, `${quote(id)}: only a logo3d layer turns in depth (${p}): it is ignored`, 'Use rotate', 'warn'); continue }
      if (!Array.isArray(keys) || keys.length < 1 || keys.length > LIMITS.keys) { bad = bad || `animate.${p} must be 1–${LIMITS.keys} keys [[time, value], …]`; continue }
      const out = []; let prev = -Infinity, kbad = null
      for (const kk of keys) {
        if (!Array.isArray(kk) || kk.length < 2 || kk.length > 3) { kbad = 'each key is [time, value] or [time, value, ease]'; break }
        const [t, v, e] = kk
        if (typeof t !== 'number' || !Number.isFinite(t) || t < 0 || t > D) { kbad = `a key's time must be 0–${D} s (card time, not layer time)`; break }
        if (t <= prev) { kbad = 'key times must increase'; break }
        const [lo, hi] = PROPS[p]; if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) { kbad = `values must be numbers ${lo}–${hi}`; break }
        if (e !== undefined && !EASES[e]) { kbad = `ease ${quote(String(e), 20)} is not one of ${Object.keys(EASES).join(', ')}`; break }
        out.push(e ? [t, v, e] : [t, v]); prev = t
      }
      if (kbad) { bad = bad || `animate.${p}: ${kbad}`; continue }
      L.animate[p] = out
    }
  }
  // shadow { color, blur, x, y } (blur and offsets: fractions of the short side)
  L.shadow = null
  if (raw.shadow !== undefined) {
    const s = raw.shadow
    if (!s || typeof s !== 'object') bad = bad || 'shadow must be { color, blur, x, y }'
    else { const c = parseColor(s.color ?? '#00000099', palette); const b = num(0, 0.2)(s.blur ?? 0.01), x = num(-0.2, 0.2)(s.x ?? 0), y = num(-0.2, 0.2)(s.y ?? 0.004); const e = c.e || b.e || x.e || y.e; if (e) bad = bad || `shadow: ${e}`; else L.shadow = { color: c.v, blur: b.v, x: x.v, y: y.v } }
  }
  // the type's own fields
  const T = TYPES_PARSE[type]; T(L, raw, get, color, (m) => { bad = bad || m }, spec, err)
  if (bad) { err('invalid_layer', id, `${quote(id)} can't be drawn: ${bad}. It is left out`, 'Fix that field'); return null }
  return L
}

const TYPES_PARSE = {
  text(L, raw, get, color, fail, spec, err) {
    if (typeof raw.text !== 'string') return fail('text must be the words to show')
    let t = clean(raw.text)
    const G = typeof Intl !== 'undefined' && Intl.Segmenter ? [...new Intl.Segmenter().segment(t)].map((s) => s.segment) : [...t]
    if (G.length > LIMITS.text) { err('text_long', L.id, `${quote(L.id)} has ${G.length} characters: only the first ${LIMITS.text} are used`, 'A card is read in seconds: shorten it', 'warn'); t = G.slice(0, LIMITS.text).join('') }
    if (!t) return fail('its text is empty (after removing invisible characters)')
    Object.assign(L, {
      text: t, font: get('font', oneOf(FONTS), 'Geist'), weight: get('weight', int(100, 900), 700), size: get('size', num(0.005, 0.5), 0.06),
      color: color('color', [255, 255, 255, 1]), align: get('align', oneOf(['left', 'center', 'right']), 'center'),
      w: get('w', num(0.01, 1.5), 0.8), h: get('h', num(0.005, 1.5), 0), lineHeight: get('lineHeight', num(0.7, 3), 1.12), tracking: get('tracking', num(-0.2, 1), 0),
      case: get('case', oneOf(['none', 'upper', 'lower']), 'none'), reveal: get('reveal', oneOf(['none', 'words', 'letters', 'lines']), 'none'),
      stagger: get('stagger', num(0, 2), 0.06), maxLines: get('maxLines', int(1, 6), 2), minSize: get('minSize', num(0.005, 0.5), 0),
    })
    if (L.case === 'upper') L.text = L.text.toLocaleUpperCase(); else if (L.case === 'lower') L.text = L.text.toLocaleLowerCase()
    if (!L.h) L.h = L.size * L.lineHeight * L.maxLines * (spec.short / spec.size[1])
    L.plate = null
    if (raw.plate !== undefined) {
      const p = raw.plate; if (!p || typeof p !== 'object') return fail('plate must be { color, pad, radius }')
      const c = parseColor(p.color ?? '#000000cc', spec.palette), pad = num(0, 0.2)(p.pad ?? 0.02), r = num(0, 0.2)(p.radius ?? 0)
      if (c.e || pad.e || r.e) return fail(`plate: ${c.e || pad.e || r.e}`)
      L.plate = { color: c.v, pad: pad.v, radius: r.v }
    }
  },
  rect(L, raw, get, color, fail, spec) {
    // a shape given only a stroke is an outline: its fill defaults to none, not white
    Object.assign(L, { w: get('w', num(0, 4), 0.2), h: get('h', num(0, 4), 0.1), color: color('color', raw.stroke !== undefined && raw.gradient === undefined ? [0, 0, 0, 0] : [255, 255, 255, 1]), radius: get('radius', num(0, 0.5), 0) })
    L.stroke = strokeOf(raw.stroke, spec, fail); L.gradient = raw.gradient === undefined ? null : stopsOf(raw.gradient, spec, fail)
  },
  ellipse(L, raw, get, color, fail, spec) {
    Object.assign(L, { w: get('w', num(0, 4), 0.2), h: get('h', num(0, 4), 0.2), color: color('color', raw.stroke !== undefined ? [0, 0, 0, 0] : [255, 255, 255, 1]) })
    L.stroke = strokeOf(raw.stroke, spec, fail)
  },
  line(L, raw, get, color, fail) {
    Object.assign(L, { from: get('from', point(), [0.2, 0.5]), to: get('to', point(), [0.8, 0.5]), width: get('width', num(0.0005, 0.2), 0.004), color: color('color', [255, 255, 255, 1]), cap: get('cap', oneOf(['round', 'butt', 'square']), 'round') })
  },
  image(L, raw, get, color, fail, spec) {
    if (typeof raw.src !== 'string' || !spec.assets[raw.src]) return fail(`src ${quote(String(raw.src), 30)} is not one of the spec's assets (${Object.keys(spec.assets).slice(0, 8).map((k) => quote(k, 30)).join(', ') || 'none'})`)
    Object.assign(L, { src: raw.src, w: get('w', num(0.001, 4), 0.2), h: get('h', num(0, 4), 0), fit: get('fit', oneOf(['contain', 'cover', 'stretch']), 'contain') })
  },
  logo3d(L, raw, get, color, fail) {
    if (raw.text === undefined && raw.shape === undefined) return fail('a logo3d needs text (extruded letters) or a shape (disc, ring, box, star)')
    if (raw.text !== undefined) { if (typeof raw.text !== 'string' || !clean(raw.text)) return fail('text must be the letters to extrude'); L.text = [...clean(raw.text)].slice(0, 24).join('') }
    else L.text = null
    Object.assign(L, { shape: get('shape', oneOf(SHAPES3D), 'disc'), font: get('font', oneOf(FONTS), 'Geist'), weight: Math.round(get('weight', num(100, 900), 700) / 100) * 100, size: get('size', num(0.02, 1), 0.3), depth: get('depth', num(0, 1), 0.25), color: color('color', [228, 30, 43, 1]), metalness: get('metalness', num(0, 1), 0.3), roughness: get('roughness', num(0, 1), 0.35), light: get('light', oneOf(['studio', 'soft', 'rim']), 'studio'), bevel: get('bevel', bool(), true) })
  },
  particles(L, raw, get, color, fail, spec) {
    Object.assign(L, { kind: get('kind', oneOf(PARTICLE_KINDS), 'confetti'), count: get('count', int(1, LIMITS.particles), 200), seed: get('seed', int(0, 2 ** 31), 1), burst: get('burst', bool(), true), speed: get('speed', num(0, 5), 1), vary: get('vary', num(0, 1), 0.6), gravity: get('gravity', num(-5, 5), 1), spread: get('spread', num(0, 360), 70), size: get('size', num(0.001, 0.2), 0.012), life: get('life', num(0.1, 60), 3), direction: get('direction', num(-360, 360), -90) })
    L.colors = [[255, 255, 255, 1]]
    if (raw.colors !== undefined) {
      if (!Array.isArray(raw.colors) || !raw.colors.length || raw.colors.length > 12) return fail('colors must be a list of 1–12 colours')
      const cs = raw.colors.map((c) => parseColor(c, spec.palette)); const e = cs.find((c) => c.e); if (e) return fail(`colors: ${e.e}`); L.colors = cs.map((c) => c.v)
    }
    L.area = [0, 0, 1, 1]
    if (raw.area !== undefined) { const a = raw.area; if (!Array.isArray(a) || a.length !== 4 || !a.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= -1 && n <= 2)) return fail('area must be [x, y, w, h], fractions of the frame'); L.area = a }
  },
  gradient(L, raw, get, color, fail, spec) {
    Object.assign(L, { kind: get('kind', oneOf(['linear', 'radial']), 'radial'), w: get('w', num(0, 4), 1), h: get('h', num(0, 4), 1), angle: get('angle', num(-360, 360), 0) })
    L.stops = stopsOf(raw.stops, spec, fail)
  },
}
function strokeOf(s, spec, fail) {
  if (s === undefined) return null
  if (!s || typeof s !== 'object') { fail('stroke must be { color, width }'); return null }
  const c = parseColor(s.color ?? '#ffffff', spec.palette), w = num(0.0005, 0.2)(s.width ?? 0.004)
  if (c.e || w.e) { fail(`stroke: ${c.e || w.e}`); return null }
  return { color: c.v, width: w.v }
}
function stopsOf(s, spec, fail) {
  if (!Array.isArray(s) || s.length < 2 || s.length > LIMITS.stops) { fail(`stops must be 2–${LIMITS.stops} pairs [offset 0–1, colour]`); return null }
  const out = []; let prev = -1
  for (const st of s) {
    if (!Array.isArray(st) || st.length !== 2 || typeof st[0] !== 'number' || !Number.isFinite(st[0]) || st[0] < 0 || st[0] > 1 || st[0] < prev) { fail('each stop is [offset 0–1, colour], offsets not decreasing'); return null }
    const c = parseColor(st[1], spec.palette); if (c.e) { fail(`stop colour: ${c.e}`); return null }
    out.push([st[0], c.v]); prev = st[0]
  }
  return out
}
