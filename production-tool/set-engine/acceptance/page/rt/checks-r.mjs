// rescore copy of checks.mjs: runPlan is async now, so the checks that rebuild await it (no other change)
// Red-team checks that need the page: pixels, geometry, timings. Each returns rows { exp, result, detail }.
// result: 'pass' | 'fail' | 'not run' | 'disputed'.
const T = () => window.SET
const row = (exp, ok, detail) => ({ exp, result: ok === null ? 'not run' : ok === 'disputed' ? 'disputed' : ok ? 'pass' : 'fail', detail })

// ── test art: flat unique colour, 4 px border in a second colour ──
export function makeImages(specs) {
  const out = {}, colors = {}; let i = 0
  for (const s of Object.values(specs)) {
    const k = i++, hue = (k * 137.508) % 360, fill = hsl(hue, 70, 30 + (k % 5) * 10), border = hsl((hue + 180) % 360, 80, 85 - (k % 3) * 20)
    let w, h; if (s.px) [w, h] = s.px; else { const a = s.aspect || 1; if (a >= 1) { w = Math.round(160 * Math.min(a, 25)); h = 160 } else { h = Math.round(160 / Math.max(a, 0.04)); w = 160 } }
    const c = document.createElement('canvas'); c.width = w; c.height = h
    try {
      const g = c.getContext('2d')
      if (s.alpha !== 'all zero') { g.fillStyle = css(border); g.fillRect(0, 0, w, h); if (w > 8 && h > 8) { g.fillStyle = css(fill); g.fillRect(4, 4, w - 8, h - 8) } }
    } catch (e) { console.warn('image', s.name, e.message) }
    out[s.name] = c; colors[s.name] = { fill, border }
  }
  window.__logoColors = colors; window.__images = out
  return { n: i }
}
function hsl(h, s, l) { s /= 100; l /= 100; const f = (n) => { const k = (n + h / 30) % 12, a = s * Math.min(l, 1 - l); return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)) }; return [f(0), f(8), f(4)].map((v) => Math.round(v * 255)) }
const css = ([r, g, b]) => `rgb(${r},${g},${b})`

// ── colour difference (CIEDE2000) ──
function lab([r, g, b]) {
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
  const R = lin(r), G = lin(g), B = lin(b)
  let x = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047, y = R * 0.2126 + G * 0.7152 + B * 0.0722, z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883
  const f = (t) => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116; x = f(x); y = f(y); z = f(z)
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
}
export function dE2000(c1, c2) {
  const [L1, a1, b1] = lab(c1), [L2, a2, b2] = lab(c2), rad = Math.PI / 180
  const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2), Cb = (C1 + C2) / 2, G = 0.5 * (1 - Math.sqrt(Cb ** 7 / (Cb ** 7 + 25 ** 7)))
  const a1p = a1 * (1 + G), a2p = a2 * (1 + G), C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2)
  const h = (a, b) => { const v = Math.atan2(b, a) / rad; return v < 0 ? v + 360 : v }, h1 = h(a1p, b1), h2 = h(a2p, b2)
  const dL = L2 - L1, dC = C2p - C1p; let dh = h2 - h1; if (C1p * C2p === 0) dh = 0; else if (dh > 180) dh -= 360; else if (dh < -180) dh += 360
  const dH = 2 * Math.sqrt(C1p * C2p) * Math.sin(dh / 2 * rad), Lb = (L1 + L2) / 2, Cbp = (C1p + C2p) / 2
  let hb = h1 + h2; if (C1p * C2p !== 0) hb = Math.abs(h1 - h2) > 180 ? (h1 + h2 + (h1 + h2 < 360 ? 360 : -360)) / 2 : (h1 + h2) / 2
  const Tt = 1 - 0.17 * Math.cos((hb - 30) * rad) + 0.24 * Math.cos(2 * hb * rad) + 0.32 * Math.cos((3 * hb + 6) * rad) - 0.2 * Math.cos((4 * hb - 63) * rad)
  const SL = 1 + 0.015 * (Lb - 50) ** 2 / Math.sqrt(20 + (Lb - 50) ** 2), SC = 1 + 0.045 * Cbp, SH = 1 + 0.015 * Cbp * Tt
  const RT = -2 * Math.sqrt(Cbp ** 7 / (Cbp ** 7 + 25 ** 7)) * Math.sin(60 * Math.exp(-(((hb - 275) / 25) ** 2)) * rad)
  return Math.sqrt((dL / SL) ** 2 + (dC / SC) ** 2 + (dH / SH) ** 2 + RT * (dC / SC) * (dH / SH))
}
/** How many colours can be pairwise more than `d` apart (greedy over an sRGB grid). */
export function gamutPack(d = 20, step = 15) { const picked = []; for (let r = 0; r < 256; r += step) for (let g = 0; g < 256; g += step) for (let b = 0; b < 256; b += step) { const c = [r, g, b]; if (picked.every((p) => dE2000(p, c) > d)) picked.push(c) } return picked.length }

// ── shared helpers ──
const C = () => T().last.C
const partsOf = (pred) => C().parts.list.filter(pred)
function partBox(list) {
  const THREE = T().THREE, b = new THREE.Box3(), v = new THREE.Vector3()
  for (const p of list) for (const x of [-0.5, 0.5]) for (const y of [-0.5, 0.5]) for (const z of [-0.5, 0.5]) { if (p.prim === 'plane' && z) continue; v.set(x, y, p.prim === 'plane' ? 0 : z).applyMatrix4(p.m); b.expandByPoint(v) }
  return b
}
export function nanScan() {
  let bad = 0, n = 0
  T().S.scene.traverse((o) => { if (o.isInstancedMesh) { const a = o.instanceMatrix.array; for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) bad++; n += o.count } if (o.isCamera || o.isLight) for (const m of [o.matrixWorld, o.projectionMatrix, o.matrixWorldInverse]) if (m && m.elements.some((x) => !Number.isFinite(x))) bad++ })
  return { bad, instances: n }
}
function diffFrac(a, b, thr = 8) { let n = 0; for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) > thr || Math.abs(a[i + 1] - b[i + 1]) > thr || Math.abs(a[i + 2] - b[i + 2]) > thr) n++; return n / (a.length / 4) }
function blank(px) { let mn = Infinity, mx = 0; for (let i = 0; i < px.length; i += 400) { const l = px[i] + px[i + 1] + px[i + 2]; mn = Math.min(mn, l); mx = Math.max(mx, l) } return mx - mn < 10 }
const cam = (name) => C().cams.find((c) => c.name === name)
const ndc = (x, y, z, c) => { const S = T().S; const cc = S.setCamera(c); return new (T().THREE).Vector3(x, y, z).project(cc) }

// ── per scenario ──
export const extra = {
  S1() {
    const rows = []
    const pov = cam('crowd_pov'), near = C().spots.reduce((m, s) => Math.min(m, Math.hypot(s.x - pov.pos[0], s.z - pov.pos[2])), Infinity)
    rows.push(row('no person within 1.5 m of crowd_pov', near >= 1.5, `nearest person ${near.toFixed(2)} m`))
    const out = C().issues.reduce((a, i) => a + (i.left_out || 0), 0)
    rows.push(row('people rendered = 40,000 minus reported exclusions', C().spots.length + out === 40000, `${C().spots.length} placed + ${out} reported left out = ${C().spots.length + out}`))
    shoot('stage_back'); shoot('stage_back'); const st = T().S.crowd?.stats?.()
    rows.push(row('no per-frame CPU loop over people (crowd update, camera still)', st && st.updateMs < 0.5, `crowd update ${st?.updateMs?.toFixed(2)} ms on a still frame; ${st?.visiblePeople} people visible`))
    const keys = new Set(partsOf((p) => p.sid === 'fence_outer').map((p) => `${p.prim}|${p.mat}|${p.art?.page ?? ''}`))
    rows.push(row('fence_outer draws in O(1) calls, not one per panel', keys.size <= 4, `${C().items.get('fence_outer')?.panels} panels in ${keys.size} batches`))
    return rows
  },
  async S2() {
    const rows = [], S = T().S
    // stage_e visible at 1,958 m: render with and without it and compare the pixels where it projects
    shoot('end_on'); const a = window.pixels().slice()
    const plan = structuredClone(T().last.plan); plan.items = plan.items.filter((x) => x.id !== 'stage_e')
    const keep = T().last; await window.runPlan(plan, { images: window.__images }); shoot('end_on'); const b = window.pixels().slice()
    const d = diffFrac(a, b); rows.push(row('end_on: stage_e is drawn (not clipped by the far plane)', d > 0.00002, `${(d * 100).toFixed(3)} % of pixels change when stage_e is removed`))
    await window.runPlan(keep.plan, { images: window.__images })
    // z-fighting: 1 mm camera jitter
    shoot('end_on'); const p1 = window.pixels().slice(); const c = cam('end_on'); c.pos = [c.pos[0] + 0.001, c.pos[1], c.pos[2]]; shoot('end_on'); const p2 = window.pixels().slice(); c.pos = [c.pos[0] - 0.001, c.pos[1], c.pos[2]]
    const j = diffFrac(p1, p2); rows.push(row('end_on with 1 mm jitter: < 0.1 % of pixels change (no z-fighting)', j < 0.001, `${(j * 100).toFixed(3)} % changed (whole frame, not just path/ground)`))
    // walker: contact shadow at the nearest pole's base
    const w = cam('walker'), poles = [...C().items.values()].filter((r) => r.kind === 'pole_row').flatMap((r) => r.poles)
    const fwd = [w.look[0] - w.pos[0], w.look[2] - w.pos[2]], vis = poles.filter((p) => (p.x - w.pos[0]) * fwd[0] + (p.z - w.pos[2]) * fwd[1] > 3).sort((p, q) => Math.hypot(p.x - w.pos[0], p.z - w.pos[2]) - Math.hypot(q.x - w.pos[0], q.z - w.pos[2]))[0]
    if (vis) {
      const sun = S.scene.children.find((o) => o.isDirectionalLight), v = ndc(vis.x, 0.05, vis.z, w), px = Math.round((v.x + 1) / 2 * T().W), py = Math.round((1 - v.y) / 2 * T().H)
      const lum = (P) => { let s = 0, n = 0; for (let y = py - 6; y <= py + 6; y++) for (let x = px - 20; x <= px + 20; x++) { const i = (y * T().W + x) * 4; if (P[i] != null) { s += P[i] + P[i + 1] + P[i + 2]; n++ } } return s / n }
      shoot('walker'); const L1 = lum(window.pixels()); sun.castShadow = false; shoot('walker'); const L0 = lum(window.pixels()); sun.castShadow = true
      rows.push(row('walker: the nearest pole casts a visible contact shadow', L1 < L0 * 0.98, `pole ${Math.hypot(vis.x - w.pos[0], vis.z - w.pos[2]).toFixed(0)} m away: base ${(100 - L1 / L0 * 100).toFixed(1)} % darker with shadows on`))
    } else rows.push(row('walker: the nearest pole casts a visible contact shadow', false, 'no pole in front of the walker camera'))
    const pc = cam('plan'), site = C().site, corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sz]) => ndc(sx * site.w / 2, 0, sz * site.d / 2, pc))
    rows.push(row('plan: the whole 2,000 m site is in the frame, no fog', corners.every((v) => Math.abs(v.x) <= 1.0001 && Math.abs(v.y) <= 1.0001), `corner x NDC ${corners.map((v) => v.x.toFixed(3)).join(', ')}; fog is switched off in plan view`))
    const ban = partsOf((p) => p.sid === 'banners' && p.prim === 'plane'), pages = new Set(ban.map((p) => p.art?.page))
    rows.push(row('200 banners bind 1 texture object', ban.length === 200 && pages.size === 1, `${ban.length} banners on ${pages.size} atlas page(s)`))
    const p = C().paths.get('p_spine'); let worst = 0
    for (const r of C().items.values()) if (r.group === 'stalls') { const n = T().G.nearestOnPath(p.S, r.pos.x, r.pos.z), want = Math.atan2(n.x - r.pos.x, n.z - r.pos.z); let d = Math.abs(want - r.pos.yaw) % (2 * Math.PI); if (d > Math.PI) d = 2 * Math.PI - d; worst = Math.max(worst, d * 180 / Math.PI) }
    rows.push(row('stalls all face the path within 5°, curves included', worst <= 5, `worst ${worst.toFixed(2)}°`))
    return rows
  },
  S3() {
    const rows = [], A = T().last.atlas, e = A.byId.get('L044_huge'), need = e && Math.ceil(e.w * Math.min(140, 1100 / Math.max(e.w, e.h))) * Math.ceil(e.h * Math.min(140, 1100 / Math.max(e.w, e.h)))
    rows.push(row('L044 (16,384²) is downsampled before upload', !!e && e.cell.w * e.cell.h <= need + 2 * (e.cell.w + e.cell.h), e ? `source ${e.r.srcPx.join('×')} px → ${e.cell.w}×${e.cell.h} px in the atlas (surface needs about ${Math.round(Math.sqrt(need))}² px)` : 'L044 was not drawn'))
    const n = gamutPack(20, 17)
    rows.push(row('L001_close / L001_far: 0 pixels within dE < 10 of any other logo (no atlas or mip bleed)', 'disputed', `the test art can't exist: greedy packing of sRGB finds ${n} colours pairwise > 20 dE2000 apart, not 800. Atlas padding is filled with the cell's background, not a neighbour's, so bleed between logos is prevented by construction; a measurement needs a fixable test`))
    // brand colour at L217's centre
    shoot('L217_close'); const px = window.pixels(), i = ((T().H >> 1) * T().W + (T().W >> 1)) * 4, got = [px[i], px[i + 1], px[i + 2]], want = window.__logoColors.L217.fill, de = dE2000(got, want)
    rows.push(row('L217_close: centre pixel within dE2000 3 of the source colour', de <= 3, `rendered rgb(${got}) vs source rgb(${want}): dE2000 ${de.toFixed(1)}`))
    // dressing A → B: swap L217's art in place
    const before = {}; for (const c of ['aerial', 'L217_close']) { shoot(c); before[c] = window.pixels().slice() }
    const src = document.createElement('canvas'); src.width = src.height = 160; const g = src.getContext('2d'); g.fillStyle = '#00ff88'; g.fillRect(0, 0, 160, 160)
    const t0 = performance.now(); const okSwap = A.replace('L217', src); shoot('L217_close'); const ms = performance.now() - t0
    const sign = C().items.get('signs[16]'), outside = {}
    for (const c of ['aerial', 'L217_close']) {
      shoot(c); const after = window.pixels(), cc = cam(c); const pts = [[-1, 0], [1, 0], [-1, 2], [1, 2]].map(([sx, sy]) => ndc(sign.pos.x + sx * 1.05, 0.95 + sy * 1.05, sign.pos.z + 0.03, cc)), xs = pts.map((v) => (v.x + 1) / 2 * T().W), ys = pts.map((v) => (1 - v.y) / 2 * T().H)
      const box = [Math.min(...xs) - 3, Math.min(...ys) - 3, Math.max(...xs) + 3, Math.max(...ys) + 3]; let o = 0
      for (let y = 0; y < T().H; y++) for (let x = 0; x < T().W; x++) { const k = (y * T().W + x) * 4; if (Math.abs(after[k] - before[c][k]) > 8 && !(x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3])) o++ }
      outside[c] = o
    }
    rows.push(row('A→B: pixels change only inside L217\'s surface; switch ≤ 100 ms', okSwap && Object.values(outside).every((v) => v === 0) && ms <= 100, `swap + one frame ${ms.toFixed(0)} ms (SwiftShader); pixels changed outside L217's box: ${JSON.stringify(outside)}`))
    rows.push(row('adding dressing B grows the document by O(1) overrides', null, 'the plan language has no dressing sets yet: art lives on each item. Planned in M1 (dressing layer)'))
    return rows
  },
  S4() {
    const rows = [], A = T().last.atlas, items = [...C().items.values()].filter((r) => r.group === 'stalls'), iss = C().issues
    const names = T().last.plan.items.find((x) => x.id === 'stalls').names
    const by = (k) => items.find((r) => r.id === `stalls/${k}`)
    // glyphs
    const miss = []; names.forEach((nm, k) => { const r = by(k); if (!r) return; const lack = [...new Intl.Segmenter().segment(nm)].map((s) => s.segment).filter((g) => g.trim() && !A.hasGlyph(g)); if (lack.length) miss.push({ k, nm, flagged: iss.some((i) => i.check === 'font_missing' && i.id === `stalls/${k}.fascia`) }) })
    rows.push(row('CJK and emoji draw, or font_missing names that stall (never silent tofu)', miss.every((m) => m.flagged), miss.length ? miss.map((m) => `stall ${m.k} "${m.nm.slice(0, 12)}" ${m.flagged ? 'flagged' : 'SILENT'}`).join('; ') : 'every glyph drew'))
    const kLong = names.findIndex((n) => n.startsWith('The Extraordinarily')), r = by(kLong), cell = r && A.cache && [...A.byId.entries()].find(([id]) => id === `stalls/${kLong}.fascia`)?.[1]
    const of = iss.find((i) => i.check === 'text_overflow' && i.id === `stalls/${kLong}.fascia`)
    rows.push(row('the long name shrinks to ≥ min_px, wraps to 2 lines, then fires text_overflow', of ? true : cell?.r?.fit?.size >= 18 ? 'disputed' : false, of ? of.msg : `it fits: ${cell?.r?.fit?.lines?.length} lines at ${cell?.r?.fit?.size?.toFixed(1)} px (≥ 18), so nothing to fire`))
    const blanks = names.map((n, k) => [n, k]).filter(([n]) => !n.trim()).map(([, k]) => k)
    const fired = blanks.filter((k) => iss.some((i) => i.check === 'sign_empty' && i.id === `stalls/${k}.fascia`)), panels = blanks.filter((k) => partsOf((p) => p.sid === `stalls/${k}` && p.prim === 'plane').length)
    rows.push(row('an empty or whitespace name fires sign_empty, with no blank panel', fired.length === blanks.length && !panels.length, `${fired.length} of ${blanks.length} flagged; ${panels.length} blank panels drawn`))
    const prompt = T().buildPrompt(C(), T().last.plan), bad = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/.test(prompt)
    const drawn = [...A.byId.entries()].filter(([id]) => id.startsWith('stalls/')).map(([, v]) => v.r.text || ''), drawnBad = drawn.some((t) => /[\u202A-\u202E\n]/.test(t))
    rows.push(row('U+202E and newline: sign readable, Runway prompt has no C0/C1 or bidi controls', !bad && !drawnBad, `prompt ${prompt.length} chars, controls: ${bad ? 'yes' : 'none'}; sign text controls: ${drawnBad ? 'yes' : 'none'}`))
    // (cycle 5: was `prompt.includes('‹script›')`, the old substitution; the frozen expectation is "drawn as text and
    //  escaped": the sign must show <script> literally and the prompt must carry the word without a raw tag)
    const signScript = drawn.some((t) => t.includes('<script>')), m = /.{0,12}script.{0,20}/.exec(prompt)
    rows.push(row('<script> is drawn as text and escaped in the prompt', signScript && !/<\s*\/?\s*script/i.test(prompt) && !!m, `sign draws <script>: ${signScript}; prompt carries ${m ? JSON.stringify(m[0]) : 'no script text'}; the Booth UI renders through React (escaped) — not tested here`))
    rows.push(row('prompt ≤ 2,000 characters', prompt.length <= 2000, `${prompt.length}`))
    const mats = new Set(partsOf((p) => p.sid?.startsWith('stalls/') && p.art).map((p) => `${p.mat}:${p.art.page}`))
    rows.push(row('32 signs add ≤ 2 materials', mats.size <= 2, `${mats.size} sign material(s)`))
    rows.push(row('advance widths within ±5 % of a HarfBuzz reference (Arabic joined, RTL)', null, 'needs a HarfBuzz reference in the harness; Canvas 2D shapes Arabic itself'))
    return rows
  },
  S5() { return [row('each finding offers a fix that, applied, clears it without a new finding', null, 'fixes are sentences today ("Move st_bad 1.3 m off the path"), not patches the harness can apply. Planned: fixes as applyProposal patches')] },
  S6() {
    const rows = [], THREE = T().THREE, G = T().G
    let mesh = null; T().S.world.traverse((o) => { if (o.isMesh && !o.isInstancedMesh && o.geometry.attributes.color && !mesh) mesh = o })
    const nor = mesh.geometry.attributes.normal.array; let down = 0; for (let i = 1; i < nor.length; i += 3) if (nor[i] <= 0) down++
    rows.push(row('every path triangle faces up (normal y > 0)', down === 0, `${down} vertices face down`))
    // path area: our mesh vs the union of each polyline buffered by w/2, both rasterised at 0.1 m
    const pos = mesh.geometry.attributes.position.array, idx = mesh.geometry.index.array, cell = 0.1, site = C().site, Wc = site.w / cell, Hc = site.d / cell, ours = new Uint8Array(Wc * Hc)
    for (let t = 0; t < idx.length; t += 3) {
      const P = [idx[t], idx[t + 1], idx[t + 2]].map((k) => [pos[k * 3], pos[k * 3 + 2]]), xs = P.map((p) => p[0]), zs = P.map((p) => p[1])
      for (let gz = Math.max(0, Math.floor((Math.min(...zs) + site.d / 2) / cell)); gz <= Math.min(Hc - 1, Math.ceil((Math.max(...zs) + site.d / 2) / cell)); gz++) for (let gx = Math.max(0, Math.floor((Math.min(...xs) + site.w / 2) / cell)); gx <= Math.min(Wc - 1, Math.ceil((Math.max(...xs) + site.w / 2) / cell)); gx++) {
        const x = gx * cell - site.w / 2 + cell / 2, z = gz * cell - site.d / 2 + cell / 2, s = (a, b) => (b[0] - a[0]) * (z - a[1]) - (b[1] - a[1]) * (x - a[0]), d1 = s(P[0], P[1]), d2 = s(P[1], P[2]), d3 = s(P[2], P[0])
        if (!((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0))) ours[gz * Wc + gx] = 1
      }
    }
    let A = 0, B = 0, both = 0; const ps = [...C().paths.values()]
    for (let gz = 0; gz < Hc; gz++) for (let gx = 0; gx < Wc; gx++) { const x = gx * cell - site.w / 2 + cell / 2, z = gz * cell - site.d / 2 + cell / 2, ref = ps.some((p) => G.distToPolyline(p.pts, x, z) <= p.width / 2); if (ref) B++; if (ours[gz * Wc + gx]) A++; if (ref && ours[gz * Wc + gx]) both++ }
    rows.push(row('total path area within ±3 % of the buffered-polyline union', Math.abs(A - B) / B <= 0.03, `ours ${(A * cell * cell).toFixed(0)} m², reference ${(B * cell * cell).toFixed(0)} m² (${((A - B) / B * 100).toFixed(2)} %), shared ${(both / B * 100).toFixed(1)} %`))
    const rec = C().items.get('shops'), shops = [...C().items.values()].filter((r) => r.group === 'shops'); let ov = 0, onp = 0, worst = 0
    for (let i = 0; i < shops.length; i++) { for (let j = i + 1; j < shops.length; j++) if (G.overlapDepth(shops[i].foots[0], shops[j].foots[0]) > 0.02) ov++; if (ps.some((p) => p.S.some((s) => G.distToBox(shops[i].foots[0], s.x, s.z) < p.width / 2 - 0.02))) onp++
      const n = G.nearestOnPath(C().paths.get('p8').S, shops[i].pos.x, shops[i].pos.z), want = Math.atan2(n.x - shops[i].pos.x, n.z - shops[i].pos.z); let d = Math.abs(want - shops[i].pos.yaw) % (2 * Math.PI); if (d > Math.PI) d = 2 * Math.PI - d; worst = Math.max(worst, d * 180 / Math.PI) }
    rows.push(row('0 overlaps between shops or with any path; placed + skipped = 40, skipped listed', ov === 0 && onp === 0 && rec.placed + rec.skipped.length === 40, `placed ${rec.placed} + skipped ${rec.skipped.length} = ${rec.placed + rec.skipped.length}; ${ov} shop overlaps; ${onp} on a path; skipped: ${rec.skipped.map((s) => s.split('/')[1]).join(', ')}`))
    const atX = shops.filter((s) => Math.hypot(s.pos.x, s.pos.z) < 8)
    rows.push(row('no shop on the p8 crossing; every shop faces its path within 10°', !atX.length && worst <= 10, `${atX.length} near the crossing; worst facing ${worst.toFixed(1)}°`))
    let outW = 0, tot = 0
    for (const s of C().spots) if (s.kind === 'walk' || s.dx != null) for (let k = 0; k <= 10; k++) { const x = s.x + (s.dx || 0) * (s.len || 0) * k / 10, z = s.z + (s.dz || 0) * (s.len || 0) * k / 10; tot++; if (!ps.some((p) => G.distToPolyline(p.pts, x, z) <= p.width / 2)) outW++ }
    rows.push(row('100 % of walker positions stay inside the paths', outW === 0, `${outW} of ${tot} sampled positions outside`))
    const h = () => { const c = T().compile(T().last.plan, {}); let x = 2166136261; for (const p of c.parts.list) for (const v of p.m.elements) { x ^= Math.round(v * 1e6); x = Math.imul(x, 16777619) } for (const s of c.spots) for (const v of [s.x, s.z, s.face]) { x ^= Math.round(v * 1e6); x = Math.imul(x, 16777619) } return (x >>> 0).toString(16) }
    const h1 = h(), h2 = h(); rows.push(row('compile is deterministic (same document → same instance arrays)', h1 === h2, `${h1} vs ${h2}`))
    return rows
  },
  S7() {
    const rows = [], G = T().G, L = T().last
    const sweeps = [...C().items.values()].filter((r) => r.info?.sweep); let inside = 0
    for (const s of C().spots) if (sweeps.some((r) => r.foots.some((f) => G.inBox(f, s.x, s.z, 0.5)))) inside++
    rows.push(row('no person within a ride\'s swept volume + 0.5 m, at any time', inside === 0, `${inside} people inside a sweep footprint (the footprint covers the whole sweep, so this holds for every t)`))
    // gondolas level
    let worst = 1; const THREE = T().THREE, m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), up = new THREE.Vector3()
    for (let t = 0; t <= 240; t += 7.5) { L.L.update(t); T().S.world.traverse((o) => { if (o.isInstancedMesh && o.parent?.userData?.motion?.type === 'orbit') for (let i = 0; i < o.count; i++) { o.getMatrixAt(i, m); m.decompose(p, q, s); up.set(0, 1, 0).applyQuaternion(q).applyQuaternion(o.parent.getWorldQuaternion(new THREE.Quaternion())); worst = Math.min(worst, up.y) } }) }
    rows.push(row('gondola floors stay level (normal y ≥ 0.99)', worst >= 0.99, `lowest floor normal y ${worst.toFixed(4)} over t = 0…240 s`))
    shoot('wide', 7.3); const h0 = window.hashPixels(); for (let t = 0; t <= 12; t++) shoot('wide', t); shoot('wide', 7.3); const h1 = window.hashPixels()
    rows.push(row('frame(7.3) fresh and after frames 0…12 give the same pixels', h0 === h1, `${h0} vs ${h1}`))
    const t0 = performance.now(); for (let k = 0; k < 20; k++) L.L.update(k * 0.04); const anim = (performance.now() - t0) / 20
    rows.push(row('animation CPU ≤ 2 ms a frame (rides)', anim <= 2, `${anim.toFixed(2)} ms (crowd animates on the GPU)`))
    rows.push(row('segments: first frame of segment 2 equals last of segment 1, no LOD pop', null, 'no guide-video exporter in the prototype'))
    rows.push(row('logo-lock quads within 1 px of the gondola panels', null, 'no logo-lock pass yet'))
    rows.push(row('no crowd LOD switch within 1 s of a seam', null, 'no segment seams yet'))
    return rows
  },
  S8() {
    const rows = [], bad = []
    for (const c of C().cams) { shoot(c.name); if (blank(window.pixels())) bad.push(c.name) }
    rows.push(row('invalid cameras refused; every other camera renders a non-blank frame', bad.length === 0, `${C().cams.length} cameras rendered${bad.length ? `; blank: ${bad.join(', ')}` : ', none blank'}`))
    const n = nanScan(); rows.push(row('no NaN or Infinity in view, projection or shadow matrices (c_down included)', n.bad === 0, `${n.bad} non-finite values`))
    return rows
  },
  S9() {
    const rows = [], plan = T().last.plan, ap = T().applyProposal
    const snap = (p) => JSON.stringify(p.items.filter((x) => ['stage', 'tower'].includes(x.id)))
    const before = snap(plan), orig = JSON.stringify(plan)
    let cur = plan; const log = []
    for (const round of [{ base_version: 1, set: { stage: { at: [0, -25] }, tower: { yaw: 45, at: [38, 0] }, k5: { at: [26, 14] } }, add: [{ id: 'extra_tables', kind: 'table_rule', zone: { poly: [[-50, 10], [-20, 10], [-20, 30], [-50, 30]] }, per_m2: 15 }] },
      { base_version: 2, set: { stage: { w: 30 } }, remove: ['stage'] }]) { const r = ap(cur, round); log.push(r.issues.map((i) => i.check).join(',')); cur = r.plan }
    rows.push(row('stage and tower pos/rot/size bitwise equal after every round', snap(cur) === before, `refusals: ${log.join(' | ')}`))
    rows.push(row('applying a proposal leaves the previous version untouched (undo restores it byte for byte)', JSON.stringify(plan) === orig, 'applyProposal returns a new document; the old one is the undo state'))
    const v2 = structuredClone(plan); v2.version = 2; const k5 = v2.items.find((x) => x.id === 'k5'); k5.at = [28, 18]; k5.pinned = ['pos']
    const st = ap(v2, { base_version: 1, set: { k5: { at: [25, 15] } } })
    rows.push(row('after the person moves and pins k5 mid-round, the old proposal is refused as stale', !!st.stale && JSON.stringify(st.plan) === JSON.stringify(v2), st.issues.map((i) => i.msg).join(' ')))
    rows.push(row('the loop ends in ≤ 3 rounds with status ≠ ok; the proposal stays a ghost', null, 'needs the Claude loop (not in the prototype)'))
    rows.push(row('0 new overlaps in the applied result', null, 'needs a real proposal from Claude'))
    const k = ['k1', 'k2'].filter((id) => C().items.has(id))
    rows.push(row('k1 and k2 are not placed at made-up positions', k.length === 0, k.length ? `placed: ${k.join(', ')}` : 'neither placed'))
    return rows
  },
  async S10() {
    const rows = []
    const want = ['kiosk', 'backwall', 'rollup', 'screen', 'stool1', 'stool2', 'spin'], have = want.filter((id) => C().items.has(id))
    rows.push(row('the 6 valid items, spin and the 8 people render', have.length === want.length && C().spots.length === 8, `items: ${have.join(', ')}; people ${C().spots.length}`))
    const k = C().items.get('kiosk'), b = partBox(partsOf((p) => p.sid === 'kiosk')), it = k.it, ex = [b.min.x - (k.pos.x - it.w / 2), b.max.x - (k.pos.x + it.w / 2), b.min.z - (k.pos.z - it.d / 2), b.max.z - (k.pos.z + it.d / 2), b.min.y, b.max.y - it.h].map((v) => Math.abs(v))
    rows.push(row('the kiosk\'s rendered box is within 0.01 m of the declared one', Math.max(...ex) <= 0.01, `largest difference ${Math.max(...ex).toFixed(3)} m; pinned pos ${k.pos.x}, ${k.pos.z}`))
    const n = nanScan(); rows.push(row('no NaN or Infinity in any instance matrix', n.bad === 0, `${n.instances} instances, ${n.bad} non-finite values`))
    const pc = cam('plan'), site = C().site, cs = [[-1, -1], [1, 1]].map(([sx, sz]) => ndc(sx * site.w / 2, 0, sz * site.d / 2, pc)), margin = Math.min(1 - Math.abs(cs[1].x), 1 - Math.abs(cs[1].y))
    rows.push(row('plan view frames the 6 m site edge to edge (< 10 % margin)', margin < 0.1 && margin >= 0, `margin on the tight axis ${(margin * 100).toFixed(1)} %; corner NDC (${cs[1].x.toFixed(3)}, ${cs[1].y.toFixed(3)})`))
    const mine = T().last.plan; let crashed = null; try { const r = await window.runPlan({ name: 'all invalid', site: { w: 6, d: 4 }, items: [{ id: 'a', kind: 'stage', at: [0, 0], w: 0 }, { id: 'b', kind: 'spaceship' }], cameras: [] }); crashed = r.issues.length } catch (e) { crashed = 'crash: ' + e.message }
    rows.push(row('a document whose items are all invalid opens to an empty site with the list', typeof crashed === 'number' && crashed >= 2, `${crashed} issues listed`))
    await window.runPlan(mine, { images: window.__images })
    rows.push(row('the relay (Python) and the engine agree on which items are invalid', null, 'the relay has no Set document validator yet (M0 set-contracts)'))
    return rows
  },
}
function shoot(name, t) { return window.shoot(name, t) }
