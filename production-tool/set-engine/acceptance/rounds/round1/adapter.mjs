// Turns a red-team scenario into our plan language. This is translation only (renaming fields, expanding a grid
// of signs into signs, resolving "the 41st pole"); it never decides where things go or whether they're valid —
// that's the engine's job, and the engine is what's under test. Every place the scenario's form had no direct
// equivalent is written to `notes`, so the scorecard can say what was translated how.
const DIRS = new Set(['north', 'south', 'east', 'west'])
const RED = '#E41E2B'

export function adapt(sc) {
  const notes = [], images = {}, items = [], refs = {}
  const byId = Object.fromEntries((sc.items || []).filter((x) => x.id).map((x) => [x.id, x]))
  const pathW = (id) => byId[id]?.w ?? 6
  const face = (f) => (f == null ? undefined : DIRS.has(f) ? f : f === 'path' ? 'path' : f === 'stage' ? { toward: (sc.items.find((x) => x.kind === 'stage') || {}).id } : undefined)
  const logo = (name, spec = {}) => { images[name] ||= { name, ...spec }; return { image: name } }
  const base = (it) => {
    const o = { id: it.id, kind: it.kind }
    for (const k of ['w', 'd', 'h', 'span', 'r', 'gondolas', 'hub_h', 'storeys', 'thick', 'closed', 'openings', 'attach', 'hang', 'on', 'rel', 'x_off', 'turn_s_per_rev', 'arm', 'swing_deg', 'period_s', 'hull', 'owner']) if (k in it) o[k] = it[k]
    if (it.pos) { o.at = [it.pos[0], it.pos[2]]; if (it.pos[1] && ['led_wall', 'banner', 'sign'].includes(it.kind)) o.lift = it.pos[1] }
    if (it.front) o.face = face(it.front)
    if ('rot_deg' in it) o.yaw = it.rot_deg
    if (it.pinned) o.pinned = it.pinned
    if (it.units) o.n = it.units
    if (it.deck_h) o.deck = it.deck_h
    if (it.role === 'entrance') o.entrance = true
    return o
  }
  for (const it of sc.items || []) {
    const o = base(it)
    switch (it.kind) {
      case 'path': {
        Object.assign(o, { width: it.w, points: it.points, curve: it.curve === 'smooth', shape: it.shape, center: it.center, a: it.a, r: it.r, samples: it.samples, loop: it.closed && !it.shape })
        delete o.w; items.push(o); break
      }
      case 'fence': {
        const f = { id: it.id, kind: 'fence', points: it.polygon || it.points, loop: !!it.polygon, panel: it.panel_m, thick: it.thick, gaps: (it.gates || []).map((g) => ({ at: g.at, width: g.w })) }
        if (it.wrap_art) f.wrap = { text: 'SUMMER SOUND', bg: RED }
        if (it.wrap?.art_range) { const panel = it.panel_m || 2.5; f.wrap = { h: it.wrap.h, images: range(it.wrap.art_range).map((n) => ({ ...logo(n, { aspect: (panel - 0.05) / (it.wrap.h || 0.75) }), owner: n })) }; refs.wrap = it.id }
        items.push(f); break
      }
      case 'stage': items.push({ ...o, art: { led: { text: 'Coca-Cola', sub: 'SUMMER SOUND', bg: RED }, tower: { text: 'SUMMER SOUND', bg: RED } } }); break
      case 'arch': items.push({ ...o, entrance: o.entrance ?? true, art: it.sign ? { banner: { text: it.sign, bg: RED } } : undefined }); break
      case 'led_wall': {
        if (it.subkind === 'led_tower') { items.push({ ...o, kind: 'banner', d: it.d, lift: 0 }); notes.push(`${it.id}: an LED tower is drawn as a ${it.w}×${it.d}×${it.h} m tower (banner kind with depth)`); break }
        const led = { ...o, h: it.h, lift: o.lift ?? (it.attach ? undefined : 0) }
        if (it.art_range) { led.art = { face: { tiles: range(it.art_range).map((n) => ({ ...logo(n, { aspect: (it.w / range(it.art_range).length) / it.h }), fit: 'fill' })) } }; refs.led = it.id }
        else led.art = { face: { text: 'SUMMER SOUND', bg: RED } }
        if (it.pos && it.attach) notes.push(`${it.id}: has both a position and attach; the position is used and the attach only allows the overlap`)
        items.push(led); break
      }
      case 'banner': case 'sign': {
        if (it.along) { items.push({ id: it.id, kind: 'banner_row', along: it.along, every: it.every_m, w: it.w, h: it.h, art: logo(it.art, { aspect: it.w / it.h }) }); break }
        if (it.ref) { refs[it.id] = it; break }   // a logo swapped onto a pole banner or the wrap: patched below
        if (it.grid) {
          const g = it.grid, names = range(it.art_range); let k = 0
          for (let r = 0; r < g.rows; r++) for (let c = 0; c < g.cols; c++, k++) items.push({ id: `${it.id}[${k}]`, kind: 'sign', at: [g.x0 + c * g.step, g.z0 + r * g.step], w: it.w, h: it.h, lift: it.post_h, face: face(it.front), art: { face: { ...logo(names[k], { aspect: it.w / it.h }), fit: 'fill', owner: names[k] } } })
          notes.push(`${it.id}: the ${g.cols}×${g.rows} grid is written out as ${k} signs (row-major from the north-west)`); break
        }
        const b = { ...o, kind: 'banner', lift: o.lift ?? 0 }
        if (it.subkind === 'banner_tower') { b.d = it.d; b.lift = 0 }
        if (it.subkind === 'wall') { b.d = it.thick; delete b.thick }
        if (it.art) b.art = { face: { ...logo(it.art, { aspect: it.art_aspect ?? it.w / it.h }), fit: it.fit || 'fill' } }
        items.push(b); break
      }
      case 'stall_grid': {
        const [sw, sd, sh] = it.stall || [4, 3, 2.8]
        if (it.center) { items.push({ id: it.id, kind: 'stall_grid', at: [it.center[0], it.center[2]], cols: it.cols, rows: it.rows, stall: [sw, sd], h: sh, names: [], sign: { sub: 'with Coca-Cola', bg: RED } }); notes.push(`${it.id}: stalls face their aisles (front: path)`); break }
        if (it.along) {
          const offset = (it.offset_m ?? (pathW(it.along) / 2 + 1)) - pathW(it.along) / 2
          const st = it.sign_template, names = (sc.items.find((x) => x.kind === 'sign' && x.for === it.id) || {}).names
          items.push({ id: it.id, kind: 'stall_row', along: it.along, n: it.n, size: [sw, sd], h: sh, setback: offset, gap: it.every_m ? Math.max(0, it.every_m - sw) : undefined, names: names || [], sign: st ? { sub: st.strip, bg: RED, min_px: st.min_px } : { sub: 'with Coca-Cola', bg: RED } })
          notes.push(`${it.id}: "offset_m ${it.offset_m ?? '–'}" read as centre line to stall front (setback ${offset} m from the path edge)`); break
        }
        if (it.x && it.z) { // a single line of stalls filling a rectangle
          const x = (it.x[0] + it.x[1]) / 2, n = it.rows * it.cols, d = it.x[1] - it.x[0], w = (it.z[1] - it.z[0]) / n
          items.push({ id: it.id, kind: 'row', piece: 'stall', from: [x, it.z[0]], to: [x, it.z[1]], n, size: [w, d], h: sh, face: face(it.front) })
          notes.push(`${it.id}: a column of ${n} stalls filling x ${it.x.join('–')}, z ${it.z.join('–')} (each ${w} m wide, ${d} m deep)`); break
        }
        break
      }
      case 'shop_row': {
        if (it.along) { items.push({ id: it.id, kind: 'shop_row', along: it.along, from: it.from_m, to: it.to_m, n: it.n, size: [it.w || 7, it.d || 6], storeys: it.storeys, setback: it.offset_m != null ? it.offset_m - pathW(it.along) / 2 : undefined, side: 'both' }); break }
        if (it.pos && it.len) { const [x, , z] = it.pos, half = it.len / 2; items.push({ id: it.id, kind: 'row', piece: 'shop', from: [x - half, z], to: [x + half, z], n: it.n, size: [it.len / it.n, it.d || 6], storeys: 1, face: face(it.front) }); notes.push(`${it.id}: a terrace of ${it.n} shops along x, centred on pos`); break }
        break
      }
      case 'toilet_block': items.push({ ...o, closed: it.closed }); break
      case 'table_rule': {
        if (it.subkind === 'stool') { for (const [x, z] of it.points) items.push({ id: it.id, kind: 'prop', at: [x, z], w: 0.4, d: 0.4, h: 0.7 }); notes.push(`${it.id}: a stool is a 0.4 m prop`); break }
        const zone = Array.isArray(it.area) ? { poly: it.area } : { poly: byId[it.area]?.polygon }
        items.push({ id: it.id, kind: 'table_rule', zone, per_m2: it.per_m2, count: it.count, keep_clear: it.keep_clear_m, seats: 4 }); break
      }
      case 'tree_scatter': items.push(it.points ? { id: it.id, kind: 'tree_scatter', points: it.points, crown_r: it.crown_r, crown_y: it.crown_y } : { id: it.id, kind: 'tree_scatter', n: it.n, band: it.band_from_edge_m }); break
      case 'pole_row': {
        if (it.rows_z) { // S3: rows of poles carrying logo banners
          const names = range(it.art_range); let k = 0
          it.rows_z.forEach((z, r) => { const art = names.slice(k, k + it.per_row).map((n) => ({ ...logo(n, { aspect: it.banner.w / it.banner.h }), owner: n })); items.push({ id: `${it.id}_r${r}`, kind: 'pole_row', points: [[it.x_from, z], [it.x_to, z]], n: it.per_row, h: it.h, face: face(it.front), banner: { w: it.banner.w, h: it.banner.h, fit: it.banner.fit }, art }); k += it.per_row })
          refs.poles = { prefix: `${it.id}_r`, per: it.per_row }; break
        }
        if (it.points) { items.push({ id: it.id, kind: 'pole_row', points: it.points, every: it.every_m, h: it.h, flag: it.flag ? { w: it.flag.w, h: it.flag.h } : undefined }); break }
        for (const p of [].concat(it.along)) items.push({ id: [].concat(it.along).length > 1 ? `${it.id}:${p}` : it.id, kind: 'pole_row', along: p, every: it.every_m, h: it.h, side: it.sides === 'outer' ? 'outer' : it.sides === 'both' ? 'both' : undefined, offset: it.offset_m != null ? it.offset_m - pathW(p) / 2 : undefined })
        break
      }
      case 'wheel': items.push({ ...o, yaw: it.plane === 'x-y' ? 90 : o.yaw, boarding: it.boarding && [it.boarding[0], it.boarding[2]] }); break
      case 'ride': items.push({ ...o, at: [it.pivot[0], it.pivot[2]], pivot_h: it.pivot[1], yaw: it.plane === 'x-y' ? 0 : 90 }); break
      case 'crowd_zone': items.push({ id: it.id, kind: 'crowd_zone', zone: { poly: it.polygon }, n: 0 }); notes.push(`${it.id}: an area with no count is an area for tables, with no people`); break
      default: items.push(o)    // stall, tent, deck, line_array, unknown kinds: as they are
    }
  }
  // "L041 on the 41st pole": patch the pole banner's art
  for (const [id, it] of Object.entries(refs)) {
    if (!it?.ref) continue
    const m = /^(\w+)\[(\d+)\]$/.exec(it.ref)
    const spec = Object.fromEntries(Object.entries({ aspect: it.art_aspect, px: it.art_px, alpha: it.art_alpha }).filter(([, v]) => v !== undefined)); images[it.art] = { name: it.art, ...spec }
    if (m && refs.poles) { const k = +m[2], row = items.find((x) => x.id === `${refs.poles.prefix}${Math.floor(k / refs.poles.per)}`); row.art[k % refs.poles.per] = { ...logo(it.art, { aspect: it.art_aspect, px: it.art_px, alpha: it.art_alpha }), fit: it.fit, owner: id } }
    else if (it.ref === refs.wrap) { const f = items.find((x) => x.id === refs.wrap); f.wrap.images[0] = { ...logo(it.art, { aspect: it.art_aspect }), fit: it.fit, owner: id }; notes.push(`${id}: put on the wrap's first panel, fit ${it.fit}`) }
  }
  // crowds
  for (const c of sc.crowd || []) {
    const rule = c.rule || ''
    if (rule === 'walk_paths' || c.on) {
      const ps = [].concat(c.on), w = ps.map((p) => pathLen(byId[p]) * (byId[p]?.w ?? 6)), tot = w.reduce((a, b) => a + b, 0)
      ps.forEach((p, i) => items.push({ id: `${c.id}:${p}`, kind: 'walk', along: p, n: Math.round(c.count * w[i] / tot) })); continue
    }
    if (rule === 'queue_at_counters' && !c.polygon) { items.push({ id: c.id, kind: 'queue', n: c.count }); continue }
    if (rule.startsWith('queue_at:')) { items.push({ id: c.id, kind: 'queue', for: rule.slice(9).split('.')[0], n: c.count }); continue }
    const z = { id: c.id, kind: 'crowd_zone', zone: { poly: c.polygon }, n: c.count, mood: 'stand' }
    if (rule.startsWith('face:')) { z.face = rule.slice(5); z.mood = 'fan' }
    if (rule.includes('queue_at_counters')) z.queue = true
    if (rule.includes('seated')) z.seated = true
    items.push(z)
  }
  const cameras = (sc.cameras || []).map((c) => c.mode === 'plan' ? { name: c.name, plan: true } : { ...c })
  const strip = (o) => Array.isArray(o) ? o.map(strip) : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => [k, strip(v)])) : o
  return { plan: strip({ name: `${sc.id} ${sc.title}`, version: 1, site: sc.site, items, cameras, camera_paths: sc.camera_paths }), images, notes }
}
function range([a, b]) { const p = a.match(/^\D+/)[0], n0 = +a.slice(p.length), n1 = +b.slice(p.length), w = a.length - p.length; return Array.from({ length: n1 - n0 + 1 }, (_, i) => p + String(n0 + i).padStart(w, '0')) }
function pathLen(p) { if (!p) return 1; if (p.shape === 'circle') return 2 * Math.PI * p.r; if (p.shape === 'lemniscate') return 5.24 * p.a; let L = 0; for (let i = 1; i < p.points.length; i++) L += Math.hypot(p.points[i][0] - p.points[i - 1][0], p.points[i][1] - p.points[i - 1][1]); return L || 1 }
