import { quote } from './text.js'
// The gate in front of the compiler. Everything Claude (or a person, or a pasted file) writes passes through here
// first. Each kind has a schema: every field it may have, the type and range of each, and what it needs. A field
// the kind doesn't have, a value of the wrong type (a number written as text, a colour the renderer can't read, a
// list of the wrong length) or out of range refuses its own item, never the scene: the item is left out with an
// error that names the field, and its siblings still build. Nested fields (rel.gap_m, banner.w, wrap.h, zone.at)
// are checked the same way, so the compiler and the prefabs only ever see the types they expect.
// Values are put in one form (colours as numbers, a sign's colours as #rrggbb, keys in a fixed order), so the same
// document always compiles to the same scene, however its JSON was written.

export const LIMITS = {
  coord: 100000,        // |any coordinate or length| in metres (100 km): past this, floats stop being exact
  siteMax: 20000,       // a site side, metres
  minSpacing: 0.5,      // every / pitch / panel, metres: closer than this is a unit slip, not a design
  maxCount: 200000,     // n of any one crowd, walk or tree scatter
  maxPieces: 20000,     // n of one generator (stalls, poles, panels)
  maxCells: 5000,       // rows × cols of a grid
  pathSeconds: 600,     // one camera move, seconds
  pathKeys: 500,
  maxPoints: 5000,      // points of one path, fence or area
  textChars: 100000,    // a sign's text as written (the sign itself shows at most Atlas.MAX_GRAPHEMES)
}
const C = LIMITS.coord

/** Deep-sort object keys (arrays keep their order: item order is the author's). A copy, field by field: a key
 *  like __proto__ stays a plain field (so the schema sees it and refuses it), nothing nested deeper than 40 levels
 *  is copied (it becomes TOO_DEEP, which every schema refuses), and a document of more than 4 M values stops there
 *  (TOO_BIG): no input can overflow the stack or hold the page. */
export const TOO_DEEP = Object.freeze({ tooDeep: true }), TOO_BIG = Object.freeze({ tooBig: true })
// (a list longer than any field allows is refused unread; an entry may hold up to a million values, the whole plan
//  eight million, and the reader pauses between entries, so a huge input never holds the page)
const MAX_DEPTH = 40, MAX_NODES = 1e6, MAX_TOTAL = 8e6, MAX_LIST = 200000
// the plan's lists whose entries are each counted on their own: an item of 4 M values is refused alone, and the site,
// the cameras and the items after it are read as they are (the whole read still stops at MAX_TOTAL)
const OWN_BUDGET = new Set(['items', 'cameras', 'camera_paths'])
export function canon(v0) { const g = canonSteps(v0); let r; while (!(r = g.next()).done); return r.value }
export function* canonSteps(v0) {
  let nodes = 0, total = 0, since = 0
  const put = (o, k, v) => Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true })
  const top = v0 !== null && typeof v0 === 'object' && !Array.isArray(v0) && [Object.prototype, null].includes(Object.getPrototypeOf(v0))
  const go = (v, d) => {
    if (++nodes > MAX_NODES || ++total > MAX_TOTAL) return TOO_BIG
    if (v === null || typeof v !== 'object') return v
    if (d > MAX_DEPTH) return TOO_DEEP
    if (Array.isArray(v)) { if (v.length > MAX_LIST) return TOO_BIG; const a = new Array(v.length); for (let i = 0; i < v.length; i++) a[i] = go(v[i], d + 1); return a }
    const proto = Object.getPrototypeOf(v); if (proto !== Object.prototype && proto !== null) return v   // a canvas, an image: as it is
    // plain values (an id, a kind, a number) are read before lists and objects, so when the budget runs out it is
    // on the big field, and the entry's id and kind are still read to name it
    const ks = Object.keys(v).sort(), small = ks.filter((k) => v[k] === null || typeof v[k] !== 'object'), rest = ks.filter((k) => v[k] !== null && typeof v[k] === 'object')
    const t = {}; for (const k of small) t[k] = go(v[k], d + 1); for (const k of rest) t[k] = go(v[k], d + 1)
    const o = {}; for (const k of ks) put(o, k, t[k]); return o
  }
  if (!top) return go(v0, 0)
  // the document: the site and small fields first, then each list entry with a budget of its own
  const o = {}, keys = Object.keys(v0).sort((a, b) => (OWN_BUDGET.has(a) - OWN_BUDGET.has(b)) || (a < b ? -1 : a > b ? 1 : 0))
  for (const k of keys) {
    const v = v0[k]; nodes = 0
    if (OWN_BUDGET.has(k) && Array.isArray(v)) { total++; const a = new Array(v.length); for (let i = 0; i < v.length; i++) { const t0 = total; nodes = 1; a[i] = go(v[i], 2); if ((since += total - t0) > 150000) { since = 0; yield } } put(o, k, a) }
    else put(o, k, go(v, 1))
  }
  // (key order of the copy is the sorted order, as before)
  const out = {}; for (const k of Object.keys(o).sort()) put(out, k, o[k]); return out
}
const own = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k)

const short = (s) => (s && s.length > 60 ? s.slice(0, 60) + '…' : s)
// plan text in a message is always quoted (text.js quote): a value, a field name, an id, a camera's name
const fmt = (v) => typeof v === 'string' ? quote(v, 40) : v === TOO_DEEP ? 'nested too deeply' : Array.isArray(v) || (v && typeof v === 'object') ? quote(safeJSON(v), 60) : String(v)
const safeJSON = (v) => { try { return JSON.stringify(v) ?? String(v) } catch { return '(unreadable)' } }
// a plain field path (w, art.face.text, points[2]) is shown as it is; anything else is quoted as plan text
// (only names the schema itself knows: a field the plan made up is the plan's own text, so it is quoted)
let KNOWN = null
const knownKeys = () => {
  if (KNOWN) return KNOWN
  KNOWN = new Set(); const seen = new Set()
  const walk = (o, d) => { if (!o || typeof o !== 'object' || seen.has(o) || d > 10) return; seen.add(o); for (const [k, v] of Object.entries(o)) { if (v && typeof v === 'object' && 't' in v) KNOWN.add(k); walk(v, d + 1) } }
  walk([META, PLACE, S, ROWS, G, CAM, MOVE], 0); return KNOWN
}
const P = (path) => {
  const p = String(path || ''), m = /^[A-Za-z_][A-Za-z0-9_]{0,30}(\.[A-Za-z_][A-Za-z0-9_]{0,30}|\[\d{1,6}\]){0,8}$/.test(p)
  return m && p.split(/[.[\]]+/).filter((x) => x && !/^\d+$/.test(x)).every((x) => knownKeys().has(x)) ? p : quote(p || 'it', 80)
}
const nice = (n) => (Math.abs(n) >= 1e4 ? n.toLocaleString('en') : String(n))

// ── the schema language ──
// num: a number. size: above 0 (a zero or negative size is invalid_size). count: a whole number. lo/hi: the range.
const num = (o = {}) => ({ t: 'num', ...o })
const size = (hi = C, o = {}) => num({ size: true, hi, unit: 'm', ...o })
const coord = () => num({ lo: -C, hi: C, unit: 'm', coord: true })
const angle = () => num({ lo: -1e9, hi: 1e9, unit: 'degrees' })
const count = (hi = LIMITS.maxCount, lo = 0) => num({ int: true, lo, hi, count: true })
const spacing = (hi = C) => num({ lo: LIMITS.minSpacing, hi, unit: 'm', spacing: true })
const bool = () => ({ t: 'bool' })
const str = (max = 200) => ({ t: 'str', max })
const en = (...vals) => ({ t: 'enum', vals })
const ref = () => ({ t: 'ref' })
const color = () => ({ t: 'color' })   // a structure's colour: 0xE41E2B or "#E41E2B" (stored as a number)
const css = () => ({ t: 'css' })       // a sign's colour: "#E41E2B" or 0xE41E2B (stored as "#e41e2b")
const tuple = (...ts) => ({ t: 'tuple', ts })
const list = (of, max = 1000, min = 0) => ({ t: 'list', of, max, min })
const obj = (shape, o = {}) => ({ t: 'obj', shape, ...o })
const anyOf = (what, ...alts) => ({ t: 'any', what, alts })
const pair = () => tuple(coord(), coord())
const vec3 = () => tuple(coord(), coord(), coord())
const points = (min = 2) => list(pair(), LIMITS.maxPoints, min)
const ID = /^[\p{L}\p{M}\p{N}_\-[\]:]{1,80}$/u   // no . / # (they join an id to a slot or a piece)
const REF = /^[\p{L}\p{M}\p{N}_\-[\]:]{1,80}(\.[\p{L}\p{M}\p{N}_\-[\]]{1,40})?$/u

// a sign or a picture on a surface
const artSlot = obj({
  text: str(LIMITS.textChars), sub: str(2000), bg: css(), fg: css(), align: en('left', 'center', 'right'), min_px: num({ lo: 4, hi: 400 }), blank_ok: bool(),
  copies: count(8, 1), lang: str(20), image: str(200), fit: en('cover', 'fill', 'contain', 'stretch', 'tile'), safe: num({ lo: 0, hi: 1 }), owner: str(200),
})
artSlot.shape.tiles = list(anyOf('a picture or null', { t: 'null' }, artSlot), 64)
const artOf = (...slots) => obj(Object.fromEntries(slots.map((s) => [s, artSlot])))
const zone = obj({ at: pair(), w: size(), d: size(), yaw: angle(), poly: points(3) }, { need: (z) => z.poly ? null : !z.at ? 'needs at: [x, z] and w, d (or poly)' : z.w == null || z.d == null ? 'needs both w and d (or poly)' : null })
const face = () => anyOf('south, north, east, west, "path", { toward: [x, z] or an id } or { path: id }', en('south', 'north', 'east', 'west', 'path'), obj({ toward: anyOf('[x, z] or an item id', pair(), ref()), path: ref() }))
const relS = obj({ east_of: ref(), west_of: ref(), north_of: ref(), south_of: ref(), gap_m: num({ lo: 0, hi: 1000, unit: 'm' }) })

// every item may say these
// (name, label, title, note, owner: a person's words about the item, for the outliner; nothing builds from them)
const META = { id: str(80), kind: str(40), pinned: { t: 'pin' }, name: str(200), note: str(2000), label: str(200), title: str(200), owner: str(200) }
// a structure is placed by at (or on, attach, hang, rel) and turned by yaw or face
const PLACE = { at: pair(), yaw: angle(), face: face(), on: ref(), attach: ref(), hang: ref(), rel: relS, x_off: coord(), inside: ref(), overlap_ok: bool(), on_path_ok: bool(), tint: color(), closed: bool(), boarding: pair(), entrance: bool(), inward: num({ lo: -1, hi: 1 }) }
const truss = () => num({ lo: 0.2, hi: 2, unit: 'm' })   // a truss section: a real one is 0.3–0.6 m
const S = {
  stage: { w: size(), d: size(), h: size(), deck: size(6), towers: bool(), s: truss(), art: artOf('led', 'tower') },
  arch: { span: size(), h: size(), s: truss(), art: artOf('banner') },
  wheel: { r: size(200, { lo: 2 }), n: count(96, 6), gondolas: count(96), s: truss(), spin: num({ lo: -10, hi: 10 }), turn_s_per_rev: num({ lo: 1, hi: 3600, unit: 's' }), hub_h: size() },
  stall: { w: size(), d: size(), h: size(), color: color(), flags: bool(), art: artOf('fascia') },
  shop: { w: size(), d: size(), h: size(), storeys: count(8, 1), color: color(), awning: color(), flags: bool(), art: artOf('fascia') },
  toilet_block: { n: count(500, 1), w: size(), d: size(), h: size() },
  tent: { w: size(), d: size(), h: size(), color: color(), openings: list(anyOf('a side name (south, north, east, west, front, back, left or right) or { face, from, to }', en('south', 'north', 'east', 'west', 'front', 'back', 'left', 'right'), obj({ face: en('south', 'north', 'east', 'west', 'front', 'back', 'left', 'right'), side: en('south', 'north', 'east', 'west', 'front', 'back', 'left', 'right'), from: num({ lo: -1000, hi: 1000 }), to: num({ lo: -1000, hi: 1000 }), w: size(), at: coord() }, { need: (o) => o.face != null || o.side != null ? null : 'needs face (which wall it is in)' })), 16) },
  led_wall: { w: size(), h: size(), lift: num({ lo: 0, hi: 200, unit: 'm' }), thick: size(5), art: artOf('face') },
  banner: { w: size(), h: size(), lift: num({ lo: 0, hi: 200, unit: 'm' }), d: size(), art: artOf('face') },
  deck: { w: size(), d: size(), h: size(20) },
  prop: { w: size(), d: size(), h: size(), color: color() },
  ride: { pivot_h: size(200, { lo: 1 }), arm: size(200), swing_deg: num({ lo: 0, hi: 180, unit: 'degrees' }), period_s: num({ lo: 0.5, hi: 600, unit: 's' }), hull: tuple(size(), size(), size()) },
  line_array: { boxes: count(32, 1) },
  giant_can: { r: size(), h: size(), color: color(), art: artOf('label') },
}
S.sign = S.banner
const STRUCTS = Object.keys(S)
const ROWS = { names: list(str(400), LIMITS.maxPieces), sign: artSlot, flags: bool(), h: size(), storeys: count(8, 1) }
const G = {
  stall_grid: { ...ROWS, at: pair(), yaw: angle(), face: face(), stall: tuple(size(), size()), cols: count(500, 1), rows: count(500, 1), pitch: spacing(), aisle: size(), back: num({ lo: 0, hi: 1000, unit: 'm' }), color: color() },
  shop_row: { ...ROWS, along: ref(), size: tuple(size(), size()), from: coord(), to: coord(), side: en('left', 'right', 'both'), gap: num({ lo: 0, hi: 1000, unit: 'm' }), n: count(LIMITS.maxPieces), setback: num({ lo: -100, hi: 1000, unit: 'm' }), avoid_paths: bool(), colors: list(color(), 1000), awnings: list(color(), 1000) },
  row: { at: pair(), from: pair(), to: pair(), n: count(LIMITS.maxPieces, 1), size: tuple(size(), size()), piece: en(...STRUCTS), h: size(), storeys: count(8, 1), yaw: angle(), face: face() },
  pole_row: { along: ref(), points: points(), n: count(LIMITS.maxPieces, 1), every: spacing(), side: en('left', 'right', 'both', 'outer'), offset: num({ lo: -1000, hi: 1000, unit: 'm' }), h: size(200), yaw: angle(), face: face(),
    banner: obj({ w: size(), h: size(), fit: en('cover', 'fill', 'contain', 'stretch', 'tile') }, { need: (b) => b.w == null || b.h == null ? 'needs both w and h' : null }),
    art: list(anyOf('a sign or null', { t: 'null' }, artSlot), LIMITS.maxPieces), flag: obj({ w: size(20), h: size(20), colors: list(color(), 64, 1) }) },
  fence: { points: points(), loop: bool(), on_path_ok: bool(), panel: spacing(), thick: size(5), gaps: list(anyOf('{ item: id } or { at: [x, z], width }', obj({ item: ref() }, { need: (g) => g.item ? null : 'needs item' }), obj({ at: pair(), width: size() }, { need: (g) => g.at && g.width != null ? null : 'needs at and width' })), 500),
    wrap: obj({ ...artSlot.shape, h: size(20), images: list(artSlot, 1000) }) },
  banner_row: { along: anyOf('a fence id or a list of them', ref(), list(ref(), 100, 1)), every: spacing(), w: size(), h: size(), art: artSlot },
  bunting: { along: ref(), every: spacing(), h: size(200), sag: num({ lo: 0, hi: 50, unit: 'm' }), colors: list(color(), 64, 1), from_row: ref(), from: coord(), to: coord(), flag: size(5) },
  path: { points: points(), shape: en('circle', 'lemniscate'), center: pair(), r: size(), a: size(), samples: count(2000, 8), width: size(1000), curve: bool(), loop: bool(), closed: bool() },
  crowd_zone: { zone, n: count(), density_max: num({ lo: 0.05, hi: 10 }), face: anyOf('[x, z] or an item id', pair(), ref()), mood: str(24), queue: bool(), seated: bool(), keep_paths_clear: bool() },
  queue: { for: ref(), n: count(), len: tuple(count(1000), count(1000)) },
  walk: { along: ref(), n: count() },
  seated: {},
  table_rule: { zone, per_m2: num({ lo: 0.5, hi: 1e6, unit: 'm²' }), count: count(), max: count(), keep_clear: num({ lo: 0, hi: 100, unit: 'm' }), seats: count(16) },
  tree_scatter: { points: points(1), n: count(), ring: tuple(coord(), coord(), num({ lo: 0, hi: C, unit: 'm' }), size()), band: tuple(num({ lo: 0, hi: C, unit: 'm' }), size()), squash: num({ lo: 0.05, hi: 20 }), zone, keep_clear: num({ lo: 0, hi: 100, unit: 'm' }), crown_y: size(100), crown_r: size(100) },
}
G.stall_row = G.shop_row
const NEEDS = {
  stall_grid: ['at'], shop_row: ['along'], stall_row: ['along'], row: ['from', 'to'], fence: ['points'], banner_row: ['along'], bunting: ['along'], walk: ['along'],
  crowd_zone: ['zone'], table_rule: ['zone'],
  pole_row: (it) => it.along || it.points ? null : 'needs along (a path id) or points',
  path: (it) => it.points ? null : !it.shape ? 'needs points (or a shape)' : it.shape === 'circle' && it.r == null ? 'a circle needs r' : it.shape === 'lemniscate' && it.a == null ? 'a figure-eight needs a' : null,
  tree_scatter: (it) => it.points || it.ring || it.band || it.zone ? null : 'needs points, ring, band or zone',
}
export const SCHEMAS = Object.fromEntries([...Object.entries(S).map(([k, v]) => [k, { ...META, ...PLACE, ...v }]), ...Object.entries(G).map(([k, v]) => [k, { ...META, ...v }])])

/** What `pinned` means: false (or absent), true (everything but its look), or a list of what is locked. A value
 *  that is none of these ("true", 1, "yes") is read as true: an unclear pin locks, it never unlocks. */
export const PIN_PARTS = ['pos', 'at', 'rot', 'rot_deg', 'yaw', 'size']
export function pinOf(it) {
  const p = it?.pinned
  if (p == null || p === false) return false
  if (p === true) return true
  if (Array.isArray(p) && p.length && p.every((x) => PIN_PARTS.includes(x))) return p
  return true
}

// the CSS colour names (a sign's "white" / "black" / "gold" is how people write it)
const CSS_NAMES = Object.fromEntries(('aliceblue f0f8ff antiquewhite faebd7 aqua 00ffff aquamarine 7fffd4 azure f0ffff beige f5f5dc bisque ffe4c4 black 000000 blanchedalmond ffebcd blue 0000ff blueviolet 8a2be2 brown a52a2a burlywood deb887 cadetblue 5f9ea0 chartreuse 7fff00 chocolate d2691e coral ff7f50 cornflowerblue 6495ed cornsilk fff8dc crimson dc143c cyan 00ffff darkblue 00008b darkcyan 008b8b darkgoldenrod b8860b darkgray a9a9a9 darkgreen 006400 darkgrey a9a9a9 darkkhaki bdb76b darkmagenta 8b008b darkolivegreen 556b2f darkorange ff8c00 darkorchid 9932cc darkred 8b0000 darksalmon e9967a darkseagreen 8fbc8f darkslateblue 483d8b darkslategray 2f4f4f darkslategrey 2f4f4f darkturquoise 00ced1 darkviolet 9400d3 deeppink ff1493 deepskyblue 00bfff dimgray 696969 dimgrey 696969 dodgerblue 1e90ff firebrick b22222 floralwhite fffaf0 forestgreen 228b22 fuchsia ff00ff gainsboro dcdcdc ghostwhite f8f8ff gold ffd700 goldenrod daa520 gray 808080 green 008000 greenyellow adff2f grey 808080 honeydew f0fff0 hotpink ff69b4 indianred cd5c5c indigo 4b0082 ivory fffff0 khaki f0e68c lavender e6e6fa lavenderblush fff0f5 lawngreen 7cfc00 lemonchiffon fffacd lightblue add8e6 lightcoral f08080 lightcyan e0ffff lightgoldenrodyellow fafad2 lightgray d3d3d3 lightgreen 90ee90 lightgrey d3d3d3 lightpink ffb6c1 lightsalmon ffa07a lightseagreen 20b2aa lightskyblue 87cefa lightslategray 778899 lightslategrey 778899 lightsteelblue b0c4de lightyellow ffffe0 lime 00ff00 limegreen 32cd32 linen faf0e6 magenta ff00ff maroon 800000 mediumaquamarine 66cdaa mediumblue 0000cd mediumorchid ba55d3 mediumpurple 9370db mediumseagreen 3cb371 mediumslateblue 7b68ee mediumspringgreen 00fa9a mediumturquoise 48d1cc mediumvioletred c71585 midnightblue 191970 mintcream f5fffa mistyrose ffe4e1 moccasin ffe4b5 navajowhite ffdead navy 000080 oldlace fdf5e6 olive 808000 olivedrab 6b8e23 orange ffa500 orangered ff4500 orchid da70d6 palegoldenrod eee8aa palegreen 98fb98 paleturquoise afeeee palevioletred db7093 papayawhip ffefd5 peachpuff ffdab9 peru cd853f pink ffc0cb plum dda0dd powderblue b0e0e6 purple 800080 rebeccapurple 663399 red ff0000 rosybrown bc8f8f royalblue 4169e1 saddlebrown 8b4513 salmon fa8072 sandybrown f4a460 seagreen 2e8b57 seashell fff5ee sienna a0522d silver c0c0c0 skyblue 87ceeb slateblue 6a5acd slategray 708090 slategrey 708090 snow fffafa springgreen 00ff7f steelblue 4682b4 tan d2b48c teal 008080 thistle d8bfd8 tomato ff6347 turquoise 40e0d0 violet ee82ee wheat f5deb3 white ffffff whitesmoke f5f5f5 yellow ffff00 yellowgreen 9acd32').match(/\S+ \S+/g).map((p) => { const [k, h] = p.split(' '); return [k, parseInt(h, 16)] }))
let REFS_SEEN = null   // while one item is checked: every reference it makes ([field, id])
const unitHint = (u) => (u === 'degrees' ? 'degrees' : u === 's' ? 'seconds' : 'metres')
/** Check v against sch. Returns { v } (the value in its one form) or { e: { check, msg, huge? } }. */
function check(v, sch, path) {
  const bad = (msg, ck = 'invalid_number', extra) => ({ e: { check: ck, msg, field: path, ...extra } })
  if (v === TOO_DEEP || v === TOO_BIG) return bad(`${P(path)} is ${v === TOO_DEEP ? 'nested too deeply' : 'too big to read'}`, 'invalid_field')
  const Pp = P(path)
  switch (sch.t) {
    case 'num': {
      if (typeof v !== 'number') {
        const m = typeof v === 'string' && /^\s*(-?[\d.]+(?:e-?\d+)?)\s*(m|mm|cm|metres?|meters?|s|secs?|seconds?|°|deg|degrees)?\s*$/i.exec(v)
        return bad(`${Pp} = ${fmt(v)} must be a plain number${m ? ` (write ${m[1]}, in ${unitHint(sch.unit)})` : ''}`)
      }
      if (!Number.isFinite(v)) return bad(`${Pp} is ${v} (not a finite number)`, sch.size ? 'invalid_size' : 'invalid_number')
      if (sch.size) {
        if (v <= 0) return bad(`${Pp} = ${v} must be a number above 0`, 'invalid_size')
        if (v > sch.hi) return sch.hi >= C ? bad(`${Pp} = ${v.toExponential(1)} m is beyond ${C / 1000} km: check the units`, 'invalid_size', { huge: v }) : bad(`${Pp} = ${nice(v)} m is more than ${nice(sch.hi)} m`, 'invalid_size')
        if (sch.lo != null && v < sch.lo) return bad(`${Pp} = ${v} m is less than ${sch.lo} m`, 'invalid_size')
        return { v }
      }
      if (sch.count && !(Number.isInteger(v) && v >= sch.lo && v <= sch.hi)) return bad(`${Pp} = ${nice(v)} must be a whole number from ${nice(sch.lo)} to ${nice(sch.hi)}`)
      if (sch.spacing && v < sch.lo) return bad(`${Pp} = ${v} m is closer than ${sch.lo} m: check the units`)
      if (sch.coord && Math.abs(v) > C) return bad(`${Pp} = ${v.toExponential(1)} is beyond ${C / 1000} km: check the units`)
      if ((sch.lo != null && v < sch.lo) || (sch.hi != null && v > sch.hi)) return bad(`${Pp} = ${nice(v)} must be from ${nice(sch.lo)} to ${nice(sch.hi)}${sch.unit ? ' ' + sch.unit : ''}`)
      return { v }
    }
    case 'bool': return typeof v === 'boolean' ? { v } : bad(`${Pp} = ${fmt(v)} must be true or false`)
    case 'null': return v === null ? { v } : bad(`${Pp} must be null`)
    case 'str': return typeof v !== 'string' ? bad(`${Pp} = ${fmt(v)} must be text`) : v.length > sch.max ? bad(`${Pp} is ${v.length.toLocaleString('en')} characters (most is ${sch.max.toLocaleString('en')})`) : { v }
    case 'enum': return sch.vals.includes(v) ? { v } : bad(`${Pp} = ${fmt(v)} must be one of ${sch.vals.join(', ')}`)
    case 'ref': if (typeof v === 'string' && REF.test(v)) { REFS_SEEN?.push([path, v]); return { v } } return bad(`${Pp} = ${fmt(v)} must be an item id`)
    case 'color': case 'css': {
      let n = null
      if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xffffff) n = v
      else if (typeof v === 'string') {
        const m = /^\s*(?:#|0x)?([0-9a-f]{3}|[0-9a-f]{6})\s*$/i.exec(v)
        if (m) { const h = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1]; n = parseInt(h, 16) }
        else if (own(CSS_NAMES, v.trim().toLowerCase())) n = CSS_NAMES[v.trim().toLowerCase()]
      }
      if (n == null) return bad(`${Pp} = ${fmt(v)} must be a colour: "#E41E2B", 0xE41E2B or a colour name like "white"`)
      return { v: sch.t === 'color' ? n : '#' + n.toString(16).padStart(6, '0') }
    }
    case 'tuple': {
      if (!Array.isArray(v) || v.length !== sch.ts.length) return bad(`${Pp} must be ${sch.ts.length === 2 && sch.ts[0].coord ? '[x, z] in metres' : sch.ts.length === 3 && sch.ts[0].coord ? '[x, y, z] in metres' : `a list of ${sch.ts.length} numbers`}, got ${fmt(v)}`)
      const out = []; for (let i = 0; i < v.length; i++) { const r = check(v[i], sch.ts[i], `${path}[${i}]`); if (r.e) return r; out.push(r.v) } return { v: out }
    }
    case 'list': {
      if (!Array.isArray(v)) return bad(`${Pp} must be a list, got ${fmt(v)}`)
      if (v.length < sch.min) return bad(`${Pp} needs at least ${sch.min} ${sch.of.t === 'tuple' && sch.of.ts.length === 2 ? 'points' : 'entries'}`)
      if (v.length > sch.max) return bad(`${Pp} has ${v.length.toLocaleString('en')} entries (most is ${sch.max.toLocaleString('en')})`)
      const out = []; for (let i = 0; i < v.length; i++) { const r = check(v[i], sch.of, `${path}[${i}]`); if (r.e) return r; out.push(r.v) } return { v: out }
    }
    case 'obj': {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return bad(`${Pp} must be { ${Object.keys(sch.shape).slice(0, 4).join(', ')}${Object.keys(sch.shape).length > 4 ? ', …' : ''} }, got ${fmt(v)}`)
      const out = {}
      for (const k of Object.keys(v)) {
        if (!own(sch.shape, k)) return bad(`${P(path ? path + '.' + k : k)} is not a field here${didYouMean(k, Object.keys(sch.shape))}`, 'invalid_field')
        if (v[k] === undefined) continue
        const r = check(v[k], sch.shape[k], path ? `${path}.${k}` : k); if (r.e) return r; out[k] = r.v
      }
      const need = sch.need?.(out); if (need) return bad(`${Pp} ${need}`)
      return { v: out }
    }
    case 'keys': return { v }
    case 'any': {
      for (const a of sch.alts) { const r = check(v, a, path); if (!r.e) return r; if (sameShape(v, a)) return r }
      return bad(`${Pp} = ${fmt(v)} must be ${sch.what}`)
    }
  }
  return bad(`${Pp}: unknown type`)
}
// the alternative a value was clearly meant as (an object for an object): its own error is the useful one
const sameShape = (v, a) => (a.t === 'obj' && v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).some((k) => own(a.shape, k))) ||
  (a.t === 'list' && Array.isArray(v) && v.length > 0 && Array.isArray(v[0]) === (a.of?.t === 'tuple'))
function didYouMean(k, keys) {
  if (k.length > 40) return ''
  const d = (a, b) => { const m = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]); for (let j = 1; j <= b.length; j++) m[0][j] = j; for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return m[a.length][b.length] }
  const best = keys.map((x) => [x, d(k, x)]).sort((a, b) => a[1] - b[1])[0]
  return best && best[1] <= Math.max(1, Math.floor(k.length / 3)) ? ` (did you mean ${best[0]}?)` : ''
}

/** Check one item against its kind's schema. Returns { item, warn } (its fields in one form) or { problem: { check, msg } }.
 *  An unknown kind passes through untouched: the compiler says it has no such kit piece. */
export function checkItem(it) {
  const sch = own(SCHEMAS, it.kind) ? SCHEMAS[it.kind] : null; if (!sch) return { item: it, warn: [], refs: [] }
  const out = {}, warn = [], refs = []
  REFS_SEEN = refs
  try { return checkItem0(it, sch, out, warn, refs) } finally { REFS_SEEN = null }
}
function checkItem0(it, sch, out, warn, refs) {
  for (const k of Object.keys(it)) {
    if (it[k] === undefined) continue
    if (!own(sch, k)) return { problem: { check: 'invalid_field', field: k, msg: `${P(k)} is not something a ${it.kind.replace(/_/g, ' ')} has${didYouMean(k, Object.keys(sch))}` } }
    if (sch[k].t === 'pin') {
      const p = pinOf(it); if (it[k] !== false && JSON.stringify(it[k]) !== JSON.stringify(p)) warn.push(`pinned = ${fmt(it[k])} should be true, false or a list like ["pos"]; it is read as true (locked)`)
      out[k] = p; continue
    }
    const r = check(it[k], sch[k], k); if (r.e) return { problem: r.e }
    out[k] = r.v
  }
  if (out.id != null && !ID.test(out.id)) return { problem: { check: 'invalid_field', msg: `id ${fmt(out.id)} may use letters, digits, _ - : [ ] only (no spaces, dots or slashes)` } }
  const need = NEEDS[it.kind]
  const missing = typeof need === 'function' ? need(out) : need?.filter((k) => out[k] == null).map((k) => `needs ${k}`)[0]
  if (missing) return { problem: { check: 'invalid_number', msg: missing } }
  if ((out.rows || 1) * (out.cols || 1) > LIMITS.maxCells) return { problem: { check: 'invalid_number', msg: `${out.rows} × ${out.cols} is more than ${LIMITS.maxCells} cells` } }
  if (out.rel) {
    const dirs = Object.keys(out.rel).filter((k) => ['east_of', 'west_of', 'north_of', 'south_of'].includes(k))
    if (!dirs.length) return { problem: { check: 'invalid_number', msg: 'rel names no direction (east_of, west_of, north_of, south_of)' } }
    if (dirs.includes('east_of') && dirs.includes('west_of')) return { problem: { check: 'invalid_number', msg: 'rel says both east_of and west_of: pick one' } }
    if (dirs.includes('north_of') && dirs.includes('south_of')) return { problem: { check: 'invalid_number', msg: 'rel says both north_of and south_of: pick one' } }
  }
  if (it.kind === 'path' && out.closed != null) { if (out.loop == null) out.loop = out.closed; delete out.closed }
  return { item: out, warn, refs: refs.filter(([f]) => f !== 'id' && f !== 'kind') }
}

function aspectOf(a) {
  if (a == null) return undefined   // no aspect: drawn at the output's own shape; checks assume 16:9 and say so
  if (typeof a === 'number') return a
  const m = typeof a === 'string' && /^\s*(\d+(?:\.\d+)?)\s*[:/x×]\s*(\d+(?:\.\d+)?)\s*$/.exec(a); return m ? +m[1] / +m[2] : NaN
}
const CAM = obj({ name: str(80), pos: vec3(), look: vec3(), fov: num({ lo: 0.1, hi: 169.9, unit: 'degrees' }), aspect: anyOf('a number or "16:9"', num({ lo: 0.2, hi: 5 }), str(20)), plan: bool(), at: pair(), half: size(), attach: str(80), note: str(2000), mode: str(40) })
const KEY = obj({ t: num({ lo: 0, hi: 1e6, unit: 's' }), pos: vec3(), look: vec3(), fov: num({ lo: 0.1, hi: 169.9 }) })
const MOVE = obj({ name: str(80), keys: { t: 'keys' }, note: str(2000), camera: str(80), loop: bool() })
const TOP = new Set(['name', 'version', 'site', 'items', 'cameras', 'camera_paths', 'title', 'note', 'style'])

/** Check and tidy a whole plan. Returns { plan, issues } — plan is a canonical copy with bad items removed. */
// ids of the form unnamed[k] are the engine's own names for unnamed pinned items while pins are checked: a plan or
// a proposal can't use one, so nothing can pose as such a pin. (the engine's own copy is
// prepared with internal: true, which lets them through.)
export const RESERVED_ID = /^unnamed\[\d+\]$/
const drain = (g) => { let r; while (!(r = g.next()).done); return r.value }
export function prepareInternal(raw) { return drain(prepareSteps(raw, { internal: true })) }
export function prepare(raw) { return drain(prepareSteps(raw)) }
/** prepare a step at a time (compile runs it so: no task holds the page however big the plan) */
export function* prepareSteps(raw, { internal = false } = {}) {
  const issues = []; const err = (check, id, msg, fix) => issues.push({ check, id, msg, level: 'error', ...(fix ? { fix } : {}) })
  const isObj = raw && typeof raw === 'object' && !Array.isArray(raw)
  const plan = yield* canonSteps(isObj ? raw : {})
  if (!isObj) err('invalid_site', 'site', `The plan must be an object with a site and items; got ${fmt(raw)}`, 'Send a plan')
  for (const k of Object.keys(plan)) if (!TOP.has(k)) issues.push({ check: 'invalid_field', id: k, level: 'warn', msg: `The plan has a field ${P(k)} that nothing reads${didYouMean(k, [...TOP])}: it is ignored` })
  if (plan.version != null && !(Number.isInteger(plan.version) && plan.version >= 0)) { err('invalid_number', 'version', `version = ${fmt(plan.version)} must be a whole number`); delete plan.version }
  // the site: both sides finite and sane, else a fallback that says so
  const s = plan.site && typeof plan.site === 'object' ? plan.site : {}, ok = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= LIMITS.siteMax
  if (!ok(s.w) || !ok(s.d)) {
    const good = ok(s.w) ? s.w : ok(s.d) ? s.d : 200
    if (isObj) err('invalid_site', 'site', `The site must be { w, d } in metres up to ${LIMITS.siteMax / 1000} km; got w ${fmt(s.w)}, d ${fmt(s.d)}. Using ${good} × ${good} m until it's fixed`, 'Give the site both sides')
    plan.site = { w: good, d: good }
  } else plan.site = { w: s.w, d: s.d }
  // what the site is: an outdoor site (emergency lanes 4 m) or a stand at a show (aisles 1.2 m). Unsaid, a site 30 m
  // or less across is a stand. Any other field on the site is said and ignored.
  if (s.use != null && !['outdoor', 'stand'].includes(s.use)) err('invalid_field', 'site', `site.use = ${fmt(s.use)} must be "outdoor" or "stand"`, 'Fix site.use')
  plan.site.use = ['outdoor', 'stand'].includes(s.use) ? s.use : Math.max(plan.site.w, plan.site.d) <= 30 ? 'stand' : 'outdoor'
  for (const k of Object.keys(s)) if (!['w', 'd', 'use'].includes(k)) issues.push({ check: 'invalid_field', id: 'site', level: 'warn', msg: `The site has a field ${P(k)} that nothing reads: it is ignored` })
  // items
  const items = [], refsOf = new Map(); let nItem = 0
  if (plan.items != null && !Array.isArray(plan.items)) err('invalid_number', 'items', 'items must be a list')
  for (const it of Array.isArray(plan.items) ? plan.items : []) {
    if (!it || typeof it !== 'object' || Array.isArray(it)) { err('invalid_number', 'item', `An item must be an object; got ${fmt(it)}`); continue }
    if (it.id != null && typeof it.id !== 'string') { err('invalid_number', 'item', `id ${fmt(it.id)} must be text`); continue }
    if ((++nItem & 63) === 0) yield
    const r = checkItem(it), id = it.id || String(it.kind).slice(0, 40)
    if (!internal && typeof it.id === 'string' && RESERVED_ID.test(it.id)) { err('invalid_field', id, `${quote(id)}: this id is kept for the engine (it names unnamed pinned items while pins are checked). It is left out`, 'Choose another id'); continue }
    if (r.problem) {
      const p = r.problem
      err(p.check, id, `${quote(id)}: ${p.msg}. It is left out`, p.check === 'invalid_field' ? 'Remove or rename that field' : 'Fix that field')
      if (p.huge && p.huge > Math.max(plan.site.w, plan.site.d)) issues.push({ check: 'out_of_site', id, level: 'warn', msg: `${quote(id)} would be ${Math.round(p.huge / 1000).toLocaleString('en')} km across: it can't stand on the ${plan.site.w} × ${plan.site.d} m site` })
      continue
    }
    for (const w of r.warn) issues.push({ check: 'invalid_field', id, level: 'warn', msg: `${quote(id)}: ${w}` })
    if (r.refs?.length) refsOf.set(r.item, r.refs)
    items.push(r.item)
  }
  plan.items = items
  // cameras: each checked as a whole; a camera with a bad field is left out (the others still render)
  const cams = [], names = new Set()
  for (const c of Array.isArray(plan.cameras) ? plan.cameras : []) {
    const name = typeof c?.name === 'string' ? c.name.slice(0, 80) : c?.name == null ? 'camera' : String(c.name).slice(0, 80), Q = quote(name)
    const r = check(c, CAM, '')
    if (r.e) { const why = r.e.field === 'fov' ? `its field of view (${fmt(c.fov)}°) must be between 0 and 170°` : r.e.msg; err('invalid_camera', name, `Camera ${Q}: ${why}`, 'Fix the camera'); continue }
    const cc = r.v, asp = aspectOf(cc.aspect)
    if (asp !== undefined && !(Number.isFinite(asp) && asp >= 0.2 && asp <= 5)) { err('invalid_camera', name, `Camera ${Q}: aspect ${fmt(c.aspect)} must be like 16/9, 9/16 or "4:5"`, 'Fix the aspect'); continue }
    if (cc.attach != null && !/^[\p{L}\p{M}\p{N}_\-[\]:]{1,80}\.gondola\[\d{1,3}\]$/u.test(cc.attach)) { err('invalid_camera', name, `Camera ${Q}: attach = ${fmt(cc.attach)} must be like "wheel1.gondola[0]"`, 'Fix the camera'); continue }
    if (!cc.plan && (!cc.pos || !cc.look)) { err('invalid_camera', name, `Camera ${Q} needs pos and look ([x, y, z] in metres${cc.attach ? ', relative to its gondola' : ''})`, 'Fix the camera'); continue }
    if (names.has(name)) { err('dup_id', name, `Two cameras are called ${Q}: the second is left out`, 'Rename one'); continue }
    names.add(name)
    cams.push(asp === undefined ? (({ aspect, ...rest }) => rest)(cc) : { ...cc, aspect: asp })
  }
  plan.cameras = cams
  // camera moves: { name, keys } and nothing else; keys with finite, increasing times (seconds), positions in range,
  // and a sane length
  const paths = [], moveNames = new Set()
  for (const cp of Array.isArray(plan.camera_paths) ? plan.camera_paths : []) {
    const name = typeof cp?.name === 'string' ? cp.name.slice(0, 80) : cp?.name == null ? 'move' : String(cp.name).slice(0, 80), Q = quote(name)
    const shape = check(cp, MOVE, '')
    if (shape.e) { err('invalid_camera', name, `Camera move ${Q} can't be used: ${shape.e.msg}`, 'Fix the move'); continue }
    const keys = cp?.keys
    const kc = Array.isArray(keys) ? keys.map((k, i) => check(k, KEY, `keys[${i}]`)) : []
    const ke = kc.find((r) => r.e)?.e
    const bad = !Array.isArray(keys) || keys.length < 2 ? 'needs at least two keys'
      : keys.length > LIMITS.pathKeys ? `has ${keys.length} keys (most is ${LIMITS.pathKeys})`
      : ke && /^keys\[\d+\]\.t$/.test(ke.field) ? `a key's time ${fmt(keys.find((k) => !(typeof k?.t === 'number' && Number.isFinite(k.t) && k.t >= 0))?.t)} is not a time in seconds`
      : ke ? ke.msg
      : keys.some((k) => !Array.isArray(k.pos)) ? 'a key has no [x, y, z] pos'
      : keys.some((k) => typeof k.t !== 'number') ? 'a key has no time t'
      : keys.some((k, i) => i && !(k.t > keys[i - 1].t)) ? 'its key times must go up'
      : keys[keys.length - 1].t - keys[0].t > LIMITS.pathSeconds ? `it lasts ${(keys[keys.length - 1].t - keys[0].t).toExponential(2)} s; a move is at most ${LIMITS.pathSeconds} s (are the times in ms?)` : null
    if (bad) { err('invalid_camera', name, `Camera move ${Q} can't be used: ${bad}`, 'Fix the move'); continue }
    if (moveNames.has(name)) { err('dup_id', name, `Two camera moves are called ${Q}: the second is left out`, 'Rename one'); continue }
    moveNames.add(name)
    paths.push({ ...shape.v, name, keys: kc.map((r) => r.v) })
  }
  plan.camera_paths = paths
  return { plan, issues, refs: refsOf }
}
