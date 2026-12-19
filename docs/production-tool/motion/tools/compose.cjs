// Compose an edit: footage and cards in a row, joined by cuts, ffmpeg transitions or graphic stingers, with cards
// and effects laid over the top. The prototype of what stitch would learn.
//   node compose.cjs <edit.json> <out.mp4>
//
// edit.json:
//   { "compose": 1, "size": [1920, 1080], "fps": 30,
//     "main": [ { "clip": "footage/a.mp4", "from": 0, "dur": 4 } | { "card": "specs/title.json" },
//               { "transition": "cut" | "<xfade name>", "dur": 0.6 } | { "transition": { "stinger": "specs/s.json" } }, … ],
//     "overlays": [ { "card": "specs/lower-third.json", "at": 6.5, "blend": "normal" | "screen" }, … ] }
// Paths are relative to the edit file. Every item is checked on its own: a bad one is left out (or a transition
// becomes a cut) with an issue that says why, and the rest is composed.
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { execFileSync } = require('child_process')
const { render, closeAll, flashesNode } = require('./render.cjs')

// the ffmpeg xfade transitions on offer (a short, tested list)
const XFADE = ['fade', 'fadeblack', 'fadewhite', 'dissolve', 'wipeleft', 'wiperight', 'wipeup', 'wipedown', 'slideleft', 'slideright', 'slideup', 'slidedown',
  'smoothleft', 'smoothright', 'circleopen', 'circleclose', 'radial', 'zoomin', 'pixelize', 'hblur', 'diagtl', 'diagbr', 'squeezeh', 'squeezev', 'coverleft', 'coverright', 'revealleft', 'revealright']
const FPS = [24, 25, 30, 50, 60]
const q = (s, n = 60) => JSON.stringify(String(s).slice(0, n))

function probe(f) {
  const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate:format=duration', '-of', 'json', f]).toString())
  const st = j.streams?.[0]; if (!st) throw new Error('no video stream')
  return { w: st.width, h: st.height, dur: +j.format.duration }
}
const ff = (args) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { maxBuffer: 1 << 30 })

async function compose(editPath, out, opts = {}) {
  const base = path.dirname(path.resolve(editPath)), issues = [], err = (check, id, msg, fix, level = 'error') => issues.push({ check, id, level, msg, fix })
  let E; try { E = JSON.parse(fs.readFileSync(editPath, 'utf8')) } catch (e) { return { ok: false, issues: [{ check: 'not_json', id: 'edit', level: 'error', msg: `The edit is not valid JSON: ${q(e.message, 120)}` }] } }
  const size = Array.isArray(E.size) && E.size.length === 2 && E.size.every((n) => Number.isInteger(n) && n >= 16 && n <= 3840) ? E.size.map((n) => n + (n % 2)) : (E.size !== undefined && err('invalid_field', 'edit', 'size must be [width, height]: 1920×1080 is used', 'Fix size'), [1920, 1080])
  const fps = FPS.includes(E.fps) ? E.fps : (E.fps !== undefined && err('invalid_field', 'edit', `fps must be one of ${FPS.join(', ')}: 30 is used`, 'Fix fps'), 30)
  const [W, H] = size, work = out + '.work'; fs.mkdirSync(work, { recursive: true })
  // files are read only from inside the project root: the caller's choice (opts.root), never the edit's. By default
  // the folder above the edit's own folder
  const root = path.resolve(opts.root || path.dirname(base))
  const inside = (p) => { const f = path.resolve(base, String(p)); let real; try { real = fs.realpathSync(f) } catch { real = f } return real.startsWith(root + path.sep) ? real : null }
  const cards = new Map()
  async function card(ref, id) {             // render a card once (keyed by its content); null if it can't be used
    const f = typeof ref === 'string' ? inside(ref) : null
    let spec = ref
    if (typeof ref === 'string') {
      if (!f || !fs.existsSync(f) || !fs.statSync(f).isFile()) { err('missing_file', id, `${q(ref)} is not a file inside the project: left out`, 'Fix the path'); return null }
      try { spec = JSON.parse(fs.readFileSync(f, 'utf8')) } catch (e) { err('not_json', id, `${q(ref)} is not valid JSON (${q(e.message, 80)}): left out`, 'Fix the card'); return null }
    }
    const { prepare } = await import('../engine/spec.js')
    const pre = prepare(spec)
    if (!pre.ok) { for (const i of pre.issues) issues.push({ ...i, id: `${id}/${i.id}` }); return null }
    if (spec && typeof spec === 'object' && !Array.isArray(spec)) spec = { ...spec, size: size, fps }   // the card takes the edit's size and rate
    const key = crypto.createHash('sha1').update(JSON.stringify(spec)).digest('hex').slice(0, 12)
    if (!cards.has(key)) {
      const transparent = !spec?.background || spec.background === 'transparent'
      const o = path.join(work, `card-${key}.${transparent ? 'mov' : 'mp4'}`)
      cards.set(key, render(spec, o, { pages: 4 }).then((r) => { for (const i of r.issues) issues.push({ ...i, id: `${id}/${i.id}` }); return r.ok ? r : null }))
    }
    return cards.get(key)
  }

  // ---- main: segments and the joins between them --------------------------------------------------------------
  const segs = [], joins = []
  let pending = null
  for (const [k, it] of (Array.isArray(E.main) ? E.main : []).entries()) {
    const id = `main[${k}]`
    if (it && it.transition !== undefined) {
      if (!segs.length) { err('transition_first', id, 'A transition needs something before it: left out', 'Put it between two items', 'warn'); continue }
      if (pending) err('two_transitions', id, 'Two transitions in a row: the second is used', 'Keep one', 'warn')
      const T = it.transition
      if (typeof T === 'string') {
        if (T === 'cut') pending = { kind: 'cut' }
        else if (!XFADE.includes(T)) { err('invalid_transition', id, `${q(T)} is not a transition (cut, ${XFADE.join(', ')}, or { stinger }): it is a cut`, 'Use one of those') ; pending = { kind: 'cut' } }
        else { const d = typeof it.dur === 'number' && Number.isFinite(it.dur) && it.dur > 0 && it.dur <= 5 ? it.dur : (it.dur !== undefined && err('invalid_field', id, 'dur must be 0–5 s: 0.5 s is used', 'Fix dur', 'warn'), 0.5); pending = { kind: 'xfade', name: T, dur: d, id } }
      } else if (T && typeof T === 'object' && T.stinger !== undefined) {
        const r = await card(T.stinger, id)
        if (!r) { pending = { kind: 'cut' }; continue }
        if (!r.cover) { err('stinger_no_cover', id, 'A stinger must say when it covers the frame ("cover": [from, to]): it is a cut', 'Add cover to the stinger\'s spec'); pending = { kind: 'cut' }; continue }
        if (r.issues.some((i) => i.check === 'stinger_gap')) { err('stinger_gap', id, 'The stinger does not cover the whole frame in its cover window: the cut would show, so it is a plain cut', 'Fix the stinger'); pending = { kind: 'cut' }; continue }
        pending = { kind: 'stinger', r, id }
      } else { err('invalid_transition', id, 'transition must be a name or { "stinger": spec }: it is a cut', 'Fix it'); pending = { kind: 'cut' } }
      continue
    }
    let seg = null
    if (it && it.clip !== undefined) {
      const f = inside(it.clip); if (!f || !fs.existsSync(f)) { err('missing_file', id, `${q(it.clip)} is not a file inside the project: left out`, 'Fix the path'); continue }
      let p; try { p = probe(f) } catch (e) { err('bad_clip', id, `${q(it.clip)} has no video ffmpeg can read: left out`, 'Use an mp4 or mov'); continue }
      const from = typeof it.from === 'number' && it.from >= 0 && Number.isFinite(it.from) ? it.from : 0
      let dur = typeof it.dur === 'number' && it.dur > 0 && Number.isFinite(it.dur) ? it.dur : p.dur - from
      if (from >= p.dur) { err('bad_range', id, `from ${from} s is past the end of ${q(it.clip)} (${p.dur.toFixed(2)} s): left out`, 'Fix from'); continue }
      if (from + dur > p.dur + 1e-3) { err('bad_range', id, `${q(it.clip)} is ${p.dur.toFixed(2)} s; from ${from} for ${dur} s runs past it: cut to ${(p.dur - from).toFixed(2)} s`, 'Shorten dur', 'warn'); dur = p.dur - from }
      seg = { id, file: f, from, dur }
    } else if (it && it.card !== undefined) {
      const r = await card(it.card, id); if (!r) continue
      if (r.alpha) err('card_transparent', id, 'This card has a transparent background; in the main row it is shown over black', 'Give it a background, or use it as an overlay', 'warn')
      seg = { id, file: r.out, from: 0, dur: r.duration }
    } else { err('invalid_item', id, 'An item is { clip }, { card } or { transition }: left out', 'Fix it'); continue }
    if (pending && pending.kind === 'xfade') {
      const prev = segs[segs.length - 1]
      if (pending.dur >= Math.min(prev.dur, seg.dur)) { err('transition_long', pending.id, `The ${pending.name} (${pending.dur} s) is as long as a clip it joins: it is a cut`, 'Shorten it'); pending = { kind: 'cut' } }
    }
    joins.push(segs.length ? (pending || { kind: 'cut' }) : null); segs.push(seg); pending = null
  }
  if (!segs.length) { err('empty', 'edit', 'The main row has nothing to show', 'Add clips or cards'); return { ok: false, issues } }

  // ---- normalise every segment: size, rate, range, pixel format -----------------------------------------------
  segs.forEach((s, k) => {
    s.norm = path.join(work, `seg${k}.mp4`)
    ff(['-ss', String(s.from), '-t', String(s.dur), '-i', s.file, '-f', 'lavfi', '-t', String(s.dur), '-i', `color=c=black:s=${W}x${H}:r=${fps}`,
      '-filter_complex', `[0:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps}[v];[1:v][v]overlay=shortest=1,format=yuv420p,trim=duration=${s.dur},setpts=PTS-STARTPTS`,
      '-an', '-c:v', 'libx264', '-crf', '12', '-preset', 'veryfast', s.norm])
    s.real = probe(s.norm).dur
  })
  // ---- the main row: xfades overlap, cuts and stingers butt -------------------------------------------------------
  const ins = segs.flatMap((s) => ['-i', s.norm]), chain = []
  // every input and every join on one timebase and rate: xfade refuses inputs that differ
  segs.forEach((s, k) => chain.push(`[${k}:v]fps=${fps},settb=AVTB,setpts=PTS-STARTPTS[v${k}]`))
  let cur = '[v0]', t = segs[0].real, stingers = []
  for (let k = 1; k < segs.length; k++) {
    const J = joins[k], o = `[m${k}]`
    if (J.kind === 'xfade') { chain.push(`${cur}[v${k}]xfade=transition=${J.name}:duration=${J.dur}:offset=${(t - J.dur).toFixed(4)},settb=AVTB${o}`); t += segs[k].real - J.dur }
    else { chain.push(`${cur}[v${k}]concat=n=2:v=1:a=0,settb=AVTB${o}`); if (J.kind === 'stinger') stingers.push({ at: t, r: J.r, id: J.id }); t += segs[k].real }
    cur = o
  }
  const total = t
  // stingers: each laid so the middle of its cover window falls on the cut
  let n = segs.length
  const extra = []
  for (const s of stingers) {
    const mid = (s.r.cover[0] + s.r.cover[1]) / 2, start = s.at - mid
    if (start < 0 || start + s.r.duration > total) { err('stinger_edge', s.id, 'The stinger would run past the start or end of the edit: it is a cut', 'Give it room either side', 'warn'); continue }
    extra.push('-i', s.r.out)
    chain.push(`[${n}:v]fps=${fps},settb=AVTB,setpts=PTS-STARTPTS+${start.toFixed(4)}/TB[st${n}]`, `${cur}[st${n}]overlay=eof_action=pass:format=auto[s${n}]`)
    cur = `[s${n}]`; n++
  }
  chain.push(`${cur}format=yuv420p[base]`)
  // base: the edit before overlays, kept to measure contrast of overlay text against the real footage
  const baseOut = path.join(work, 'base.mp4')
  ff([...ins, ...extra, '-filter_complex', chain.join(';'), '-map', '[base]', '-c:v', 'libx264', '-crf', '12', '-preset', 'veryfast', '-r', String(fps), baseOut])

  // ---- overlays -------------------------------------------------------------------------------------------------
  const ovs = []
  for (const [k, o] of (Array.isArray(E.overlays) ? E.overlays : []).entries()) {
    const id = `overlays[${k}]`
    if (!o || o.card === undefined) { err('invalid_item', id, 'An overlay is { card, at }: left out', 'Fix it'); continue }
    const at = typeof o.at === 'number' && Number.isFinite(o.at) && o.at >= 0 ? o.at : null
    if (at === null || at >= total) { err('bad_range', id, `at must be a time inside the edit (0–${total.toFixed(2)} s): left out`, 'Fix at'); continue }
    const blend = o.blend === undefined ? 'normal' : ['normal', 'screen'].includes(o.blend) ? o.blend : (err('invalid_field', id, 'blend must be normal or screen: normal is used', 'Fix blend', 'warn'), 'normal')
    const r = await card(o.card, id); if (!r) continue
    if (at + r.duration > total + 1e-3) err('bad_range', id, `The overlay runs ${(at + r.duration - total).toFixed(2)} s past the end of the edit: it is cut there`, 'Start it earlier', 'warn')
    if (blend === 'normal' && !r.alpha) err('overlay_opaque', id, 'This overlay card has a solid background: it hides the footage under it', 'Make its background transparent, or blend it with screen', 'warn')
    ovs.push({ id, at, blend, r })
  }
  const oin = ['-i', baseOut], oc = []; let oc0 = '[0:v]'
  ovs.forEach((o, k) => {
    oin.push('-i', o.r.out); const i = k + 1
    if (o.blend === 'screen') {
      oc.push(`[${i}:v]format=gbrp,tpad=start_duration=${o.at.toFixed(4)}:color=black,tpad=stop_mode=add:stop_duration=${Math.max(0, total).toFixed(2)}:color=black,trim=duration=${total.toFixed(4)}[ov${i}]`)
      oc.push(`${oc0}format=gbrp[b${i}]`, `[b${i}][ov${i}]blend=all_mode=screen:shortest=0[o${i}]`)
    } else oc.push(`[${i}:v]fps=${fps},settb=AVTB,setpts=PTS-STARTPTS+${o.at.toFixed(4)}/TB[ov${i}]`, `${oc0}[ov${i}]overlay=eof_action=pass:format=auto[o${i}]`)
    oc0 = `[o${i}]`
  })
  oc.push(`${oc0}format=yuv420p,trim=duration=${total.toFixed(4)}[final]`)
  ff([...oin, '-filter_complex', oc.join(';'), '-map', '[final]', '-c:v', 'libx264', '-crf', '16', '-preset', 'medium', '-r', String(fps), '-movflags', '+faststart', out])

  // ---- checks on the result -------------------------------------------------------------------------------------
  const got = probe(out).dur
  if (Math.abs(got - total) > 1.5 / fps) err('duration', 'edit', `The edit should be ${total.toFixed(2)} s; the file is ${got.toFixed(2)} s`, 'Report this: the composer lost or gained frames')
  // overlay text over the real footage: the same contrast measure as the card's, now with the real background
  for (const o of ovs) for (const T of o.r.texts || []) {
    const tt = o.at + T.t; if (tt >= total) continue
    const B = grab(baseOut, tt, W, H)
    // what is behind the text: the footage, with the card's other layers (its plate, its shadow) over it
    if (T.under) { const U = ff(['-i', T.under, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-']); for (let i = 0; i + 3 < B.length && i + 3 < U.length; i += 4) { const a = U[i + 3] / 255; if (a) for (let c = 0; c < 3; c++) B[i + c] = Math.round(B[i + c] * (1 - a) + U[i + c] * a) } }
    if (!T.mask) continue
    const M = ff(['-i', T.mask, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'])
    const c = contrastNode(M, B, T.box, W, T.color)
    if (c && c.p10 < (T.big ? 3 : 4.5)) err('contrast', `${o.id}/${T.id}`, `Over the footage at ${tt.toFixed(2)} s, ${q(T.id)} has ${c.median.toFixed(1)}:1 contrast (${c.p10.toFixed(1)}:1 at its worst parts); ${T.big ? 'large' : 'small'} text needs ${T.big ? 3 : 4.5}:1`, 'Add a plate or a shadow, or move it over a calmer part of the shot', c.median < (T.big ? 3 : 4.5) ? 'error' : 'warn')
  }
  // flashes over the whole edit: fast cuts between bright and dark shots can flash even when no card does
  const lums = lumFrames(out, fps)
  const fl = flashesNode(lums, fps)
  if (fl.count > 3) err('flashes', 'edit', `${fl.count} flashes in one second from ${fl.at.toFixed(2)} s: more than 3 a second can trigger seizures (WCAG 2.3.1)`, 'Space the bright changes out')
  const report = { ok: !issues.some((i) => i.level === 'error'), out, duration: +total.toFixed(3), segments: segs.length, stingers: stingers.length, overlays: ovs.length, issues }
  fs.writeFileSync(out + '.report.json', JSON.stringify(report, null, 1))
  return report
}

function grab(file, t, W, H) { return ff(['-ss', t.toFixed(4), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-']) }
function lumFrames(file, fps) {
  const raw = ff(['-i', file, '-vf', `fps=${fps},scale=64:36:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])
  const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }
  const out = []
  for (let o = 0; o + 64 * 36 * 3 <= raw.length; o += 64 * 36 * 3) {
    const q = [0, 0, 0, 0, 0], n = [0, 0, 0, 0, 0]
    for (let y = 0; y < 36; y++) for (let x = 0; x < 64; x++) { const i = o + (y * 64 + x) * 3, l = 0.2126 * f(raw[i]) + 0.7152 * f(raw[i + 1]) + 0.0722 * f(raw[i + 2]), k = 1 + (y < 18 ? 0 : 2) + (x < 32 ? 0 : 1); q[0] += l; n[0]++; q[k] += l; n[k]++ }
    out.push(q.map((v, k) => v / n[k]))
  }
  return out
}
function contrastNode(M, B, box, W, color) {     // as checks.js contrastOf: M's alpha marks the letters, B is behind them
  const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }, L = (r, g, b) => 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
  const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), lt = L(...color)
  const [x0, y0, x1, y1] = box.map(Math.round), rs = []
  for (let y = Math.max(0, y0); y < y1; y++) for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) {
    const i = (y * W + x) * 4; if (i + 3 >= M.length || i + 3 >= B.length) break
    if (M[i + 3] < 200) continue
    rs.push(ratio(lt, L(B[i], B[i + 1], B[i + 2])))
  }
  if (rs.length < 20) return null
  rs.sort((a, b) => a - b)
  return { p10: rs[Math.floor(rs.length * 0.1)], median: rs[Math.floor(rs.length / 2)], n: rs.length }
}

module.exports = { compose, XFADE }
if (require.main === module) {
  const [edit, out] = process.argv.slice(2), ri = process.argv.indexOf('--root')
  ;(async () => {
    const r = await compose(edit, path.resolve(out), { root: ri > 0 ? process.argv[ri + 1] : undefined })
    console.log(JSON.stringify({ ok: r.ok, out: r.out, duration: r.duration, segments: r.segments, stingers: r.stingers, overlays: r.overlays, issues: r.issues.map((i) => `${i.level} ${i.check} ${i.id}: ${i.msg}`) }, null, 1))
    await closeAll(); process.exit(0)
  })().catch(async (e) => { console.error(e); await closeAll(); process.exit(1) })
}
