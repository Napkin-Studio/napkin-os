// The gate in front of the compiler. Everything Claude (or a person, or a pasted file) writes passes through here
// first, so the compiler only ever sees finite numbers in sane ranges. A bad value refuses its own item, never the
// scene: the item is left out with an `invalid_number` (or `invalid_camera`) error that names the field, and its
// siblings still build. The site and camera paths are checked the same way. Keys are put in a fixed order, so the
// same document always compiles to the same scene, however its JSON was written.

export const LIMITS = {
  coord: 100000,        // |any coordinate or length| in metres (100 km): past this, floats stop being exact
  siteMax: 20000,       // a site side, metres
  minSpacing: 0.5,      // every / pitch / panel, metres: closer than this is a unit slip, not a design
  maxCount: 200000,     // n of any one generator or crowd
  maxCells: 5000,       // rows × cols of a grid
  pathSeconds: 600,     // one camera move, seconds
  pathKeys: 500,
}

// fields that must be numbers when present (strings like "2m" are refused with a fix)
const NUM_KEYS = new Set(['w', 'd', 'h', 'span', 'r', 'n', 'rows', 'cols', 'width', 'storeys', 'gondolas', 'a', 'thick', 'hub_h', 'arm', 'pivot_h',
  'per_m2', 'count', 'every', 'panel', 'lift', 'yaw', 'x_off', 'gap_m', 'setback', 'offset', 'gap', 'sag', 'pitch', 'aisle', 'back', 'density_max',
  'crown_y', 'crown_r', 'keep_clear', 'max', 'seats', 'amp', 'period', 'turn_s_per_rev', 'inward', 'squash', 'spin', 'min_px', 'copies', 'deck'])
const PAIR_KEYS = new Set(['at', 'boarding'])                 // [x, z]
const VEC_KEYS = new Set(['ring', 'band', 'size', 'stall', 'len']) // arrays of numbers
const POINT_KEYS = new Set(['points', 'poly'])               // [[x, z], …]
const SPACING = ['every', 'pitch', 'panel']
const COUNTS = ['n', 'count', 'gondolas', 'storeys', 'seats', 'copies']
const NOT_MAGNITUDE = /^(color|colors|colour|tint|fg|bg|seed)$/   // colours are big numbers by nature
const ANGLE = /^(yaw|rot|rot_deg|deg|angle|heading|turn)$/          // angles wrap (1e6° is 280°): finite is enough
const SIZE_KEYS = ['w', 'd', 'h', 'span', 'r', 'thick', 'width']     // a size must be a finite number above 0

/** Deep-sort object keys (arrays keep their order: item order is the author's). */
export function canon(v) {
  if (Array.isArray(v)) return v.map(canon)
  if (v && typeof v === 'object' && v.constructor === Object) { const o = {}; for (const k of Object.keys(v).sort()) o[k] = canon(v[k]); return o }
  return v
}

const fmt = (v) => typeof v === 'string' ? JSON.stringify(v.length > 40 ? v.slice(0, 40) + '…' : v) : String(v)

/** Why this item can't be built, or null. Walks every field. */
function itemProblem(it) {
  const finiteIn = (v, lim = LIMITS.coord) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= lim
  const walk = (v, path, key) => {
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) return `${path} is ${v} (not a finite number)`
      if (!NOT_MAGNITUDE.test(key) && !ANGLE.test(key) && Math.abs(v) > LIMITS.coord) return `${path} = ${v.toExponential(1)} is beyond ${LIMITS.coord / 1000} km: check the units`
      return null
    }
    if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) { const p = walk(v[i], `${path}[${i}]`, key); if (p) return p } return null }
    if (v && typeof v === 'object') { for (const k of Object.keys(v)) { const p = walk(v[k], path ? `${path}.${k}` : k, k); if (p) return p } return null }
    return null
  }
  // sizes first: a zero, negative, endless or enormous size is invalid_size (and says which)
  for (const k of SIZE_KEYS) if (k in it && typeof it[k] === 'number') {
    const v = it[k]
    if (!Number.isFinite(v) || v <= 0) return { check: 'invalid_size', msg: `${k} = ${v} must be a number above 0` }
    if (v > LIMITS.coord) return { check: 'invalid_size', msg: `${k} = ${v.toExponential(1)} m is beyond ${LIMITS.coord / 1000} km: check the units`, huge: v }
  }
  const deep = walk(it, '', ''); if (deep) return deep
  for (const [k, v] of Object.entries(it)) {
    if (NUM_KEYS.has(k) && v != null && typeof v !== 'number' && !(k === 'deck' && typeof v === 'boolean')) {
      const m = typeof v === 'string' && /^\s*(-?[\d.]+)\s*(m|mm|cm|metres?|meters?|s|°|deg)?\s*$/.exec(v)
      return `${k} = ${fmt(v)} must be a plain number${m ? ` (write ${m[1]}, in ${k === 'yaw' ? 'degrees' : 'metres'})` : ''}`
    }
    if (PAIR_KEYS.has(k) && !(Array.isArray(v) && v.length === 2 && v.every((x) => finiteIn(x)))) return `${k} must be [x, z] in metres, got ${fmt(JSON.stringify(v))}`
    if (VEC_KEYS.has(k) && !(Array.isArray(v) && v.every((x) => finiteIn(x)))) return `${k} must be a list of numbers, got ${fmt(JSON.stringify(v))}`
    if (POINT_KEYS.has(k) && !(Array.isArray(v) && v.every((p) => Array.isArray(p) && p.length === 2 && p.every((x) => finiteIn(x))))) return `${k} must be a list of [x, z] points; one of them isn't`
    if ((k === 'from' || k === 'to') && v != null && !(finiteIn(v) || (Array.isArray(v) && v.length === 2 && v.every((x) => finiteIn(x))))) return `${k} must be a number or [x, z], got ${fmt(JSON.stringify(v))}`
  }
  if (it.zone) {
    const z = it.zone
    if (typeof z !== 'object') return 'zone must be { at, w, d } or { poly }'
    if (z.poly && !(Array.isArray(z.poly) && z.poly.length >= 3 && z.poly.every((p) => Array.isArray(p) && p.length === 2 && p.every((x) => finiteIn(x))))) return 'zone.poly must be 3 or more [x, z] points'
    if (!z.poly) { if (!(Array.isArray(z.at) && z.at.length === 2 && z.at.every((x) => finiteIn(x)))) return 'zone.at must be [x, z]'; for (const k of ['w', 'd']) if (!(finiteIn(z[k]) && z[k] > 0)) return `zone.${k} must be a size above 0` }
  }
  for (const k of SPACING) if (k in it && typeof it[k] === 'number' && it[k] < LIMITS.minSpacing) return `${k} = ${it[k]} m is closer than ${LIMITS.minSpacing} m: check the units`
  for (const k of COUNTS) if (k in it && typeof it[k] === 'number' && (it[k] > LIMITS.maxCount || it[k] < 0 || !Number.isInteger(it[k]))) return `${k} = ${it[k]} must be a whole number from 0 to ${LIMITS.maxCount.toLocaleString('en')}`
  if ((it.rows || 1) * (it.cols || 1) > LIMITS.maxCells) return `${it.rows} × ${it.cols} is more than ${LIMITS.maxCells} cells`
  if (it.rel != null) {
    if (typeof it.rel !== 'object' || Array.isArray(it.rel)) return 'rel must be { east_of: id, … }'
    const dirs = Object.keys(it.rel).filter((k) => ['east_of', 'west_of', 'north_of', 'south_of'].includes(k))
    if (!dirs.length) return 'rel names no direction (east_of, west_of, north_of, south_of)'
    if (dirs.includes('east_of') && dirs.includes('west_of')) return 'rel says both east_of and west_of: pick one'
    if (dirs.includes('north_of') && dirs.includes('south_of')) return 'rel says both north_of and south_of: pick one'
    for (const d of dirs) if (typeof it.rel[d] !== 'string') return `rel.${d} must be an item id`
  }
  return null
}

function aspectOf(a) {
  if (a == null) return undefined   // no aspect: drawn at the output's own shape; checks assume 16:9 and say so
  if (typeof a === 'number') return a
  const m = typeof a === 'string' && /^\s*(\d+(?:\.\d+)?)\s*[:/x×]\s*(\d+(?:\.\d+)?)\s*$/.exec(a); return m ? +m[1] / +m[2] : NaN
}

/** Check and tidy a whole plan. Returns { plan, issues } — plan is a canonical copy with bad items removed. */
export function prepare(raw) {
  const issues = []; const err = (check, id, msg, fix) => issues.push({ check, id, msg, level: 'error', ...(fix ? { fix } : {}) })
  const plan = canon(raw && typeof raw === 'object' ? raw : {})
  // the site: both sides finite and sane, else a fallback that says so
  const s = plan.site || {}, ok = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= LIMITS.siteMax
  if (!ok(s.w) || !ok(s.d)) {
    const good = ok(s.w) ? s.w : ok(s.d) ? s.d : 200
    err('invalid_site', 'site', `The site must be { w, d } in metres up to ${LIMITS.siteMax / 1000} km; got w ${fmt(s.w)}, d ${fmt(s.d)}. Using ${good} × ${good} m until it's fixed`, 'Give the site both sides')
    plan.site = { ...s, w: good, d: good }
  }
  // items
  const items = []
  if (plan.items != null && !Array.isArray(plan.items)) err('invalid_number', 'items', 'items must be a list')
  for (const it of Array.isArray(plan.items) ? plan.items : []) {
    if (!it || typeof it !== 'object' || Array.isArray(it)) { err('invalid_number', String(it), 'An item must be an object'); continue }
    if (it.id != null && typeof it.id !== 'string') { err('invalid_number', String(it.id), `id ${fmt(it.id)} must be text`); continue }
    const why = itemProblem(it)
    if (why) {
      const p = typeof why === 'string' ? { check: 'invalid_number', msg: why } : why, id = it.id || String(it.kind)
      err(p.check, id, `${id}: ${p.msg}. It is left out`, 'Fix that field')
      if (p.huge && p.huge > Math.max(plan.site.w, plan.site.d)) issues.push({ check: 'out_of_site', id, level: 'warn', msg: `${id} would be ${Math.round(p.huge / 1000).toLocaleString('en')} km across: it can't stand on the ${plan.site.w} × ${plan.site.d} m site` })
      continue
    }
    items.push(it)
  }
  plan.items = items
  // cameras
  const cams = []
  for (const c of Array.isArray(plan.cameras) ? plan.cameras : []) {
    const name = typeof c?.name === 'string' ? c.name : 'camera'
    const asp = aspectOf(c?.aspect)
    if (asp !== undefined && !(Number.isFinite(asp) && asp >= 0.2 && asp <= 5)) { err('invalid_camera', name, `Camera ${name}: aspect ${fmt(c.aspect)} must be like 16/9, 9/16 or "4:5"`, 'Fix the aspect'); continue }
    const deep = itemProblem({ pos: c.pos, look: c.look, fov: c.fov })
    if (!c.plan && !c.attach && deep) { err('invalid_camera', name, `Camera ${name}: ${deep}`, 'Fix the camera'); continue }
    cams.push(asp === undefined ? (({ aspect, ...rest }) => rest)(c) : { ...c, aspect: asp })
  }
  plan.cameras = cams
  // camera paths: keys with finite, increasing times (seconds), positions in range, and a sane length
  const paths = []
  for (const cp of Array.isArray(plan.camera_paths) ? plan.camera_paths : []) {
    const name = typeof cp?.name === 'string' ? cp.name : 'move', keys = cp?.keys
    const bad = !Array.isArray(keys) || keys.length < 2 ? 'needs at least two keys'
      : keys.length > LIMITS.pathKeys ? `has ${keys.length} keys (most is ${LIMITS.pathKeys})`
      : keys.find((k) => !(typeof k?.t === 'number' && Number.isFinite(k.t) && k.t >= 0)) ? `a key's time ${fmt(keys.find((k) => !(typeof k?.t === 'number' && Number.isFinite(k.t) && k.t >= 0))?.t)} is not a time in seconds`
      : keys.some((k, i) => i && !(k.t > keys[i - 1].t)) ? 'its key times must go up'
      : keys[keys.length - 1].t - keys[0].t > LIMITS.pathSeconds ? `it lasts ${(keys[keys.length - 1].t - keys[0].t).toExponential(2)} s; a move is at most ${LIMITS.pathSeconds} s (are the times in ms?)`
      : keys.map((k) => itemProblem({ pos: k.pos, look: k.look }) || (!(Array.isArray(k.pos) && k.pos.length === 3) ? 'a key has no [x, y, z] pos' : null)).find(Boolean)
    if (bad) { err('invalid_camera', name, `Camera move ${name} can't be used: ${bad}`, 'Fix the move'); continue }
    paths.push(cp)
  }
  plan.camera_paths = paths
  return { plan, issues }
}
