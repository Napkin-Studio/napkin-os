// Compose an edit: footage and cards in a row, joined by cuts, ffmpeg transitions or graphic stingers, with cards
// and effects laid over the top. The prototype of what stitch would learn.
//   node compose.cjs <edit.json> <out.mp4>
//
// edit.json:
//   { "compose": 1, "size": [1920, 1080], "fps": 30,
//     "main": [ { "clip": "footage/a.mp4", "from": 0, "dur": 4 } | { "card": "specs/title.json", "dur": 3 },
//               { "transition": "cut" | "<xfade name>", "dur": 0.6 } | { "transition": { "stinger": "specs/s.json" } }, … ],
//     "overlays": [ { "card": "specs/lower-third.json", "at": 6.5, "dur": 3.9, "blend": "normal" | "screen" }, … ] }
// Paths are relative to the edit file. Every item is checked on its own: a bad one is left out (or a transition
// becomes a cut) with an issue that says why, and the rest is composed. A number that is wrong is never quietly
// changed: the item is left out with an issue that says which field and why.
//
// Footage is untrusted input. A clip must be a regular file (never a pipe or device: opening one would block) whose
// first bytes say it is an mp4/mov, Matroska/WebM or AVI container; ffmpeg reads it with that demuxer forced and only
// the file protocol allowed, so a playlist, a concat list or an image sequence named .mp4 can never make ffmpeg open
// another file. Every ffmpeg and ffprobe run has a timeout; one that fails or runs out refuses that item only.
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { execFileSync } = require('child_process')
const { render, closeAll } = require('./render.cjs')

// the ffmpeg xfade transitions on offer (a short, tested list)
const XFADE = ['fade', 'fadeblack', 'fadewhite', 'dissolve', 'wipeleft', 'wiperight', 'wipeup', 'wipedown', 'slideleft', 'slideright', 'slideup', 'slidedown',
  'smoothleft', 'smoothright', 'circleopen', 'circleclose', 'radial', 'zoomin', 'pixelize', 'hblur', 'diagtl', 'diagbr', 'squeezeh', 'squeezev', 'coverleft', 'coverright', 'revealleft', 'revealright']
const FPS = [24, 25, 30, 50, 60]
const MAX_JSON = 16 << 20           // an edit or a card spec bigger than this is refused, not read
const PROBE_MS = 20000              // ffprobe: 20 s
const ffMs = (mediaSecs) => (60 + 10 * Math.max(0, +mediaSecs || 0)) * 1000   // ffmpeg: 60 s + 10 s per second of media

// the containers a clip may be, told by its first bytes, and the demuxer each is read with (forced, never guessed:
// a guessed demuxer could be concat, hls or image2, which open other files named inside this one)
const CONTAINERS = [
  { fmt: 'mov', names: 'mov,mp4,m4a,3gp,3g2,mj2', opts: ['-enable_drefs', '0'], is: (b) => b.length >= 8 && ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot'].includes(b.toString('latin1', 4, 8)) },
  { fmt: 'matroska', names: 'matroska,webm', opts: [], is: (b) => b.length >= 4 && b.readUInt32BE(0) === 0x1A45DFA3 },
  { fmt: 'avi', names: 'avi', opts: [], is: (b) => b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'AVI ' },
]
// every input ffmpeg or ffprobe opens may use the file protocol only (no http, no data:, no subfile, no pipe)
const fileOnly = (args) => args.flatMap((a) => (a === '-i' ? ['-protocol_whitelist', 'file', a] : [a]))
const ff = (args, mediaSecs = 0) => execFileSync('ffmpeg', ['-nostdin', '-y', '-loglevel', 'error', ...fileOnly(args)], { maxBuffer: 1 << 30, timeout: ffMs(mediaSecs), killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'] })
const ffprobe = (args, f) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', ...args, '-of', 'json', '-i', f], { maxBuffer: 1 << 24, timeout: PROBE_MS, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'] }).toString())
const timedOut = (e) => e && (e.code === 'ETIMEDOUT' || e.signal === 'SIGKILL' || e.signal === 'SIGTERM')
// a file this composer wrote itself (a normalised segment, the result): read as mp4/mov
function probe(f) {
  const j = ffprobe(['-f', 'mov', '-enable_drefs', '0', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration'], f)
  const st = j.streams?.[0]; if (!st) throw new Error('no video stream')
  return { w: st.width, h: st.height, dur: +j.format.duration }
}
// open without blocking and without following a last symlink, and read only a regular file (a pipe, a device or a
// folder is refused before anything reads it); at most max bytes
const OPEN = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0)
function readRegular(f, max, nofollow = true) {
  const fd = fs.openSync(f, OPEN | (nofollow ? fs.constants.O_NOFOLLOW || 0 : 0))
  try {
    const st = fs.fstatSync(fd)
    if (!st.isFile()) { const e = new Error('not a regular file'); e.code = 'NOT_FILE'; throw e }
    const n = Math.min(st.size, max), b = Buffer.alloc(n); let o = 0
    while (o < n) { const k = fs.readSync(fd, b, o, n - o, o); if (!k) break; o += k }
    return { buf: b.subarray(0, o), size: st.size }
  } finally { fs.closeSync(fd) }
}

async function compose(editPath, out, opts = {}) {
  // every piece of text from the edit that goes into a message goes through quote: cleaned of control and bidi
  // characters, brackets turned to ( ), cut, and put between " "
  const { quote } = await import('../engine/text.js')
  const q = (s, n = 60) => quote(String(s), n)
  const shown = (v, n = 30) => q(typeof v === 'string' ? v : JSON.stringify(v) ?? String(v), n)    // a value as given
  const issues = [], err = (check, id, msg, fix, level = 'error') => issues.push({ check, id, level, msg, fix })
  const refuse = () => ({ ok: false, out: null, issues })
  // ---- the edit itself ---------------------------------------------------------------------------------------------
  let E, text
  try {
    const r = readRegular(editPath, MAX_JSON, false)
    if (r.size > MAX_JSON) { err('too_big', 'edit', `The edit is ${r.size} bytes; at most ${MAX_JSON} are read`, 'Split the edit'); return refuse() }
    text = r.buf.toString('utf8')
  } catch (e) { err('missing_file', 'edit', e.code === 'NOT_FILE' ? 'The edit is not a regular file' : `The edit can't be read (${q(e.code || e.message, 40)})`, 'Give the path of an edit file'); return refuse() }
  try { E = JSON.parse(text) } catch (e) { err('not_json', 'edit', `The edit is not valid JSON: ${q(e.message, 120)}`, 'Fix the JSON'); return refuse() }
  if (!E || typeof E !== 'object' || Array.isArray(E)) { err('invalid_edit', 'edit', `An edit is an object ({ "compose": 1, "main": [...] }); this is ${E === null ? 'null' : Array.isArray(E) ? 'a list' : typeof E}`, 'Make the edit a JSON object'); return refuse() }
  // the edit's own size and rate are never guessed: a wrong one refuses the edit
  const sizeOk = Array.isArray(E.size) && E.size.length === 2 && E.size.every((n) => Number.isInteger(n) && n >= 16 && n <= 3840 && n % 2 === 0)
  if (E.size !== undefined && !sizeOk) err('invalid_field', 'edit', `size must be [width, height], whole even numbers of pixels from 16 to 3840 (it is ${shown(E.size)}): nothing is composed`, 'Fix size')
  if (E.fps !== undefined && !FPS.includes(E.fps)) err('invalid_field', 'edit', `fps must be one of ${FPS.join(', ')} (it is ${shown(E.fps)}): nothing is composed`, 'Fix fps')
  if (E.main !== undefined && !Array.isArray(E.main)) err('invalid_field', 'edit', 'main must be a list of items: nothing is composed', 'Fix main')
  if (E.overlays !== undefined && !Array.isArray(E.overlays)) err('invalid_field', 'edit', 'overlays must be a list of overlays: nothing is composed', 'Fix overlays')
  if (issues.length) return refuse()
  const [W, H] = sizeOk ? E.size : [1920, 1080], fps = E.fps ?? 30, frame = 1 / fps
  const base = path.dirname(path.resolve(editPath)), work = out + '.work'; fs.mkdirSync(work, { recursive: true })
  // files are read only from inside the project root: the caller's choice (opts.root), never the edit's. By default
  // the folder above the edit's own folder
  const root = path.resolve(opts.root || path.dirname(base))
  const inside = (p) => { const f = path.resolve(base, String(p)); let real; try { real = fs.realpathSync(f) } catch { real = f } return real.startsWith(root + path.sep) ? real : null }
  const cards = new Map()
  // a card item's dur sets the card's length: layers that end with the card (no end of their own) still play their
  // exit, so a lower third made for 5 s fits a 3.9 s gap without being cut mid-animation. A wrong dur refuses the item
  // (false); none keeps the card's own length (undefined)
  const durOf = (it, id) => {
    if (it.dur === undefined) return undefined
    if (typeof it.dur === 'number' && Number.isFinite(it.dur) && it.dur >= 0.1 && it.dur <= 60) return it.dur
    err('invalid_field', id, `dur must be 0.1–60 s (it is ${shown(it.dur)}): left out`, 'Fix dur'); return false
  }
  async function card(ref, id, dur) {        // render a card once (keyed by its content); null if it can't be used
    let spec = ref
    if (typeof ref === 'string') {
      const f = inside(ref); let r = null
      try { if (f) r = readRegular(f, MAX_JSON) } catch { r = null }
      if (!r) { err('missing_file', id, `${q(ref)} is not a file inside the project: left out`, 'Fix the path'); return null }
      if (r.size > MAX_JSON) { err('too_big', id, `${q(ref)} is ${r.size} bytes; a card is at most ${MAX_JSON}: left out`, 'Make the card smaller'); return null }
      try { spec = JSON.parse(r.buf.toString('utf8')) } catch (e) { err('not_json', id, `${q(ref)} is not valid JSON (${q(e.message, 80)}): left out`, 'Fix the card'); return null }
    }
    const { prepare } = await import('../engine/spec.js')
    let pre; try { pre = prepare(spec) } catch (e) { err('invalid_card', id, `The card can't be read (${q(e.message, 80)}): left out`, 'Fix the card'); return null }
    if (!pre.ok) { for (const i of pre.issues) issues.push({ ...i, id: `${id}/${i.id}` }); return null }
    if (spec && typeof spec === 'object' && !Array.isArray(spec)) spec = { ...spec, size: [W, H], fps, ...(dur ? { duration: dur } : {}) }   // the card takes the edit's size and rate
    const key = crypto.createHash('sha1').update(JSON.stringify(spec)).digest('hex').slice(0, 12)
    if (!cards.has(key)) {
      const transparent = !spec?.background || spec.background === 'transparent'
      const o = path.join(work, `card-${key}.${transparent ? 'mov' : 'mp4'}`)
      cards.set(key, render(spec, o, { pages: 4 }).then((r) => { for (const i of r.issues) issues.push({ ...i, id: `${id}/${i.id}` }); return r.ok ? r : null },
        (e) => { err(timedOut(e) ? 'timeout' : 'render_failed', id, `The card could not be rendered (${q(e && e.message, 80)}): left out`, 'Check the card on its own with render'); return null }))
    }
    return cards.get(key)
  }
  // a clip: its numbers, then the file (inside the project, a regular file, a video container on the list, read
  // with that container's demuxer only), then its range. Returns { file, demux, from, dur } or null with an issue
  function clip(it, id) {
    if (typeof it.clip !== 'string' || !it.clip) { err('invalid_field', id, `clip must be the path of a video file (it is ${shown(it.clip)}): left out`, 'Fix clip'); return null }
    if (it.from !== undefined && !(typeof it.from === 'number' && Number.isFinite(it.from) && it.from >= 0)) { err('invalid_field', id, `from must be a number of seconds, 0 or more (it is ${shown(it.from)}): left out`, 'Fix from'); return null }
    if (it.dur !== undefined && !(typeof it.dur === 'number' && Number.isFinite(it.dur) && it.dur >= frame)) { err('invalid_field', id, `dur must be a number of seconds, at least one frame (${frame.toFixed(4)} s) (it is ${shown(it.dur)}): left out`, 'Fix dur'); return null }
    const f = inside(it.clip); let head
    try { if (f) head = readRegular(f, 64).buf } catch (e) {
      if (e.code === 'NOT_FILE' || e.code === 'ELOOP') { err('bad_clip', id, `${q(it.clip)} is not a regular file (a pipe, a device, a folder or a link): left out`, 'Use an mp4 or mov file'); return null }
    }
    if (!head) { err('missing_file', id, `${q(it.clip)} is not a file inside the project: left out`, 'Fix the path'); return null }
    const C = CONTAINERS.find((c) => c.is(head))
    if (!C) { err('bad_clip', id, `${q(it.clip)} is not an mp4, mov, mkv, webm or avi video (a still image, a playlist or a list of files is not a clip): left out`, 'Use an mp4 or mov'); return null }
    const demux = ['-f', C.fmt, ...C.opts]
    let j; try { j = ffprobe([...demux, '-select_streams', 'v:0', '-show_entries', 'stream=codec_type,width,height:format=format_name,duration'], f) } catch (e) {
      if (timedOut(e)) err('timeout', id, `${q(it.clip)} could not be read in ${PROBE_MS / 1000} s: left out`, 'Use an mp4 or mov')
      else err('bad_clip', id, `${q(it.clip)} has no video ffmpeg can read: left out`, 'Use an mp4 or mov')
      return null
    }
    const st = j.streams?.[0], d = +j.format?.duration
    if (j.format?.format_name !== C.names) { err('bad_clip', id, `${q(it.clip)} is not an mp4, mov, mkv, webm or avi video: left out`, 'Use an mp4 or mov'); return null }
    if (!st || st.codec_type !== 'video' || !(st.width > 0 && st.height > 0)) { err('bad_clip', id, `${q(it.clip)} has no video stream: left out`, 'Use a clip with video'); return null }
    if (!(Number.isFinite(d) && d > 0)) { err('bad_clip', id, `${q(it.clip)} has no length ffmpeg can read: left out`, 'Use an mp4 or mov'); return null }
    const from = it.from ?? 0
    let dur = it.dur ?? d - from
    if (from >= d) { err('bad_range', id, `from ${from} s is past the end of ${q(it.clip)} (${d.toFixed(2)} s): left out`, 'Fix from'); return null }
    if (from + dur > d + 1e-3) { err('bad_range', id, `${q(it.clip)} is ${d.toFixed(2)} s; from ${from} for ${dur} s runs past it: cut to ${(d - from).toFixed(2)} s`, 'Shorten dur', 'warn'); dur = d - from }
    if (dur < frame) { err('bad_range', id, `${q(it.clip)} has less than a frame left after from ${from} s: left out`, 'Fix from'); return null }
    return { file: f, demux, from, dur }
  }
  // every segment made the same: size, rate, range, pixel format. Null (with an issue) if ffmpeg fails or runs out
  let nseg = 0
  function normalise(s) {
    s.norm = path.join(work, `seg${nseg++}.mp4`)
    try {
      ff([...(s.demux || []), '-ss', String(s.from), '-t', String(s.dur), '-i', s.file, '-f', 'lavfi', '-t', String(s.dur), '-i', `color=c=black:s=${W}x${H}:r=${fps}`,
        '-filter_complex', `[0:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps}[v];[1:v][v]overlay=shortest=1,format=yuv420p,trim=duration=${s.dur},setpts=PTS-STARTPTS`,
        '-an', '-c:v', 'libx264', '-crf', '12', '-preset', 'veryfast', s.norm], s.dur)
      s.real = probe(s.norm).dur
      if (!(Number.isFinite(s.real) && s.real > 0)) throw new Error('empty')
      return s
    } catch (e) {
      if (timedOut(e)) err('timeout', s.id, `Reading this item took longer than ${ffMs(s.dur) / 1000} s: left out`, 'Use a shorter or simpler clip')
      else err('bad_clip', s.id, 'ffmpeg could not read this item\'s video: left out', 'Use an mp4 or mov')
      return null
    }
  }

  // ---- main: segments and the joins between them --------------------------------------------------------------
  const segs = [], joins = []
  let pending = null
  for (const [k, it] of (E.main || []).entries()) {
    const id = `main[${k}]`
    if (it && typeof it === 'object' && it.transition !== undefined) {
      if (!segs.length) { err('transition_first', id, 'A transition needs something before it: left out', 'Put it between two items', 'warn'); continue }
      if (pending) err('two_transitions', id, 'Two transitions in a row: the second is used', 'Keep one', 'warn')
      const T = it.transition
      if (typeof T === 'string') {
        if (T === 'cut') pending = { kind: 'cut', id }
        else if (!XFADE.includes(T)) { err('invalid_transition', id, `${q(T)} is not a transition (cut, ${XFADE.join(', ')}, or { stinger }): it is a cut`, 'Use one of those'); pending = { kind: 'cut', id } }
        else { const d = typeof it.dur === 'number' && Number.isFinite(it.dur) && it.dur > 0 && it.dur <= 5 ? it.dur : (it.dur !== undefined && err('invalid_field', id, `dur must be 0–5 s (it is ${shown(it.dur)}): 0.5 s is used`, 'Fix dur', 'warn'), 0.5); pending = { kind: 'xfade', name: T, dur: d, id } }
      } else if (T && typeof T === 'object' && T.stinger !== undefined) {
        const r = await card(T.stinger, id)
        if (!r) { pending = { kind: 'cut', id }; continue }
        if (!r.cover) { err('stinger_no_cover', id, 'A stinger must say when it covers the frame ("cover": [from, to]): it is a cut', 'Add cover to the stinger\'s spec'); pending = { kind: 'cut', id }; continue }
        if (r.issues.some((i) => i.check === 'stinger_gap')) { err('stinger_gap', id, 'The stinger does not cover the whole frame in its cover window: the cut would show, so it is a plain cut', 'Fix the stinger'); pending = { kind: 'cut', id }; continue }
        pending = { kind: 'stinger', r, id }
      } else { err('invalid_transition', id, 'transition must be a name or { "stinger": spec }: it is a cut', 'Fix it'); pending = { kind: 'cut', id } }
      continue
    }
    let seg = null
    if (it && typeof it === 'object' && it.clip !== undefined) {
      const c = clip(it, id); if (!c) continue
      seg = { id, ...c }
    } else if (it && typeof it === 'object' && it.card !== undefined) {
      const d = durOf(it, id); if (d === false) continue
      const r = await card(it.card, id, d); if (!r) continue
      if (r.alpha) err('card_transparent', id, 'This card has a transparent background; in the main row it is shown over black', 'Give it a background, or use it as an overlay', 'warn')
      seg = { id, file: r.out, from: 0, dur: r.duration }
    } else { err('invalid_item', id, 'An item is { clip }, { card } or { transition }: left out', 'Fix it'); continue }
    if (!normalise(seg)) continue
    if (pending && pending.kind === 'xfade') {
      // a transition overlaps the two items it joins; with the one before it, it must leave at least a frame of the
      // item between them on its own, or the two would overlap each other
      const prev = segs[segs.length - 1], before = joins[segs.length - 1], d0 = before && before.kind === 'xfade' ? before.dur : 0
      if (pending.dur + frame > Math.min(prev.real, seg.real) + 1e-6) { err('transition_long', pending.id, `The ${pending.name} (${pending.dur} s) is as long as a clip it joins: it is a cut`, 'Shorten it'); pending = { kind: 'cut', id: pending.id } }
      else if (d0 + pending.dur + frame > prev.real + 1e-6) { err('transition_long', pending.id, `The ${pending.name} (${pending.dur} s) and the ${before.name} (${d0} s) before it would overlap: together they are longer than ${prev.id} (${prev.real.toFixed(2)} s) between them. This one is a cut`, 'Shorten one of them so that both fit inside it with a frame to spare'); pending = { kind: 'cut', id: pending.id } }
    }
    joins.push(segs.length ? (pending || { kind: 'cut' }) : null); segs.push(seg); pending = null
  }
  if (pending) err('transition_last', pending.id, 'A transition needs something after it: left out', 'Put it between two items, or remove it', 'warn')
  if (!segs.length) { err('empty', 'edit', 'The main row has nothing to show', 'Add clips or cards'); return refuse() }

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
  let n = segs.length, work0 = total
  const extra = []
  for (const s of stingers) {
    const mid = (s.r.cover[0] + s.r.cover[1]) / 2, start = s.at - mid
    if (start < 0 || start + s.r.duration > total) { err('stinger_edge', s.id, 'The stinger would run past the start or end of the edit: it is a cut', 'Give it room either side', 'warn'); continue }
    extra.push('-i', s.r.out); work0 += s.r.duration
    chain.push(`[${n}:v]fps=${fps},settb=AVTB,setpts=PTS-STARTPTS+${start.toFixed(4)}/TB[st${n}]`, `${cur}[st${n}]overlay=eof_action=pass:format=auto[s${n}]`)
    cur = `[s${n}]`; n++
  }
  chain.push(`${cur}format=yuv420p[base]`)
  const failed = (e, what) => { err(timedOut(e) ? 'timeout' : 'compose_failed', 'edit', `ffmpeg ${timedOut(e) ? 'ran out of time' : 'failed'} ${what}`, 'Report this, with the edit'); return { ...refuse(), duration: +total.toFixed(3), segments: segs.length } }
  // base: the edit before overlays, kept to measure contrast of overlay text against the real footage
  const baseOut = path.join(work, 'base.mp4')
  try { ff([...ins, ...extra, '-filter_complex', chain.join(';'), '-map', '[base]', '-c:v', 'libx264', '-crf', '12', '-preset', 'veryfast', '-r', String(fps), baseOut], work0) } catch (e) { return failed(e, 'joining the main row') }

  // ---- overlays -------------------------------------------------------------------------------------------------
  const ovs = []
  for (const [k, o] of (E.overlays || []).entries()) {
    const id = `overlays[${k}]`
    if (!o || typeof o !== 'object' || o.card === undefined) { err('invalid_item', id, 'An overlay is { card, at }: left out', 'Fix it'); continue }
    const at0 = typeof o.at === 'number' && Number.isFinite(o.at) && o.at >= 0 ? o.at : null
    // an overlay starts on a frame: at goes to the nearest one (it is drawn from that frame, all of it)
    const f0 = at0 === null ? null : Math.round(at0 * fps), at = f0 === null ? null : f0 / fps
    if (at === null || at >= total - 1e-9) { err('bad_range', id, `at must be a time inside the edit (0–${total.toFixed(2)} s), it is ${shown(o.at)}: left out`, 'Fix at'); continue }
    if (Math.abs(at - at0) > 1e-6) err('at_snapped', id, `at ${at0} s falls between frames at ${fps} fps: the overlay starts on frame ${f0}, at ${at.toFixed(4)} s`, `Give at in whole frames (1/${fps} s)`, 'warn')
    const blend = o.blend === undefined ? 'normal' : ['normal', 'screen'].includes(o.blend) ? o.blend : (err('invalid_field', id, `blend must be normal or screen (it is ${shown(o.blend)}): normal is used`, 'Fix blend', 'warn'), 'normal')
    const d = durOf(o, id); if (d === false) continue
    const r = await card(o.card, id, d); if (!r) continue
    if (at + r.duration > total + 1e-3) err('bad_range', id, `The overlay runs ${(at + r.duration - total).toFixed(2)} s past the end of the edit: it is cut there`, 'Start it earlier', 'warn')
    if (blend === 'normal' && !r.alpha) err('overlay_opaque', id, 'This overlay card has a solid background: it hides the footage under it', 'Make its background transparent, or blend it with screen', 'warn')
    ovs.push({ id, at, frame: f0, blend, r })
  }
  const oin = ['-i', baseOut], oc = []; let oc0 = '[0:v]'
  ovs.forEach((o, k) => {
    oin.push('-i', o.r.out); const i = k + 1
    if (o.blend === 'screen') {
      // the card counts as much as it is opaque: flattened onto black (premultiplied by its alpha) before the screen,
      // so 10 % white lifts black to 10 %, not to white
      oc.push(`[${i}:v]fps=${fps},format=gbrap,premultiply=inplace=1,format=gbrp,tpad=start=${o.frame}:color=black,tpad=stop_mode=add:stop_duration=${Math.max(0, total).toFixed(2)}:color=black,trim=duration=${total.toFixed(4)}[ov${i}]`)
      // the base goes to RGB and back with its chroma doubled (neighbour) and averaged back (area), which returns the
      // same 4:2:0 picture; the default (bicubic both ways) smeared chroma edges and moved RGB values by up to ~30
      oc.push(`${oc0}scale=flags=neighbor+accurate_rnd,format=yuv444p,scale=flags=accurate_rnd,format=gbrp[b${i}]`,
        `[b${i}][ov${i}]blend=all_mode=screen:shortest=0,scale=flags=accurate_rnd,format=yuv444p,scale=flags=area+accurate_rnd,format=yuv420p[o${i}]`)
    } else oc.push(`[${i}:v]fps=${fps},settb=AVTB,setpts=PTS-STARTPTS+${o.frame}/(${fps}*TB)[ov${i}]`, `${oc0}[ov${i}]overlay=eof_action=pass:format=auto[o${i}]`)
    oc0 = `[o${i}]`
  })
  oc.push(`${oc0}format=yuv420p,trim=duration=${total.toFixed(4)}[final]`)
  try { ff([...oin, '-filter_complex', oc.join(';'), '-map', '[final]', '-c:v', 'libx264', '-crf', '16', '-preset', 'medium', '-r', String(fps), '-movflags', '+faststart', out], total * (1 + ovs.length)) } catch (e) { return failed(e, 'laying the overlays') }

  // ---- checks on the result -------------------------------------------------------------------------------------
  // a check that can't run is an issue, never a crash: the edit is made
  try {
    const got = probe(out).dur
    if (Math.abs(got - total) > 1.5 / fps) err('duration', 'edit', `The edit should be ${total.toFixed(2)} s; the file is ${got.toFixed(2)} s`, 'Report this: the composer lost or gained frames')
  } catch (e) { err('check_failed', 'edit', 'The finished file could not be read back to check its length', 'Report this', 'warn') }
  try {
    // overlay text over the real footage: the card's drawn pixels laid over the shot at that moment, then the same
    // measure as the card's own (checks.ringContrast: the letters' pixels against a ring around them)
    const { ringContrast, flashCells, flashCheck } = await import('../engine/checks.js')
    const rgba = (file) => ff(['-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'])
    const worstC = new Map()
    for (const o of ovs) for (const T of o.r.texts || []) {
      const tt = o.at + T.t; if (tt >= total || !T.region || !T.mask || !T.full) continue
      const [rx, ry, rw, rh] = T.region, B = grab(baseOut, tt, W, H), A = rgba(T.full), M = rgba(T.mask)
      const C = new Uint8ClampedArray(rw * rh * 4)
      for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
        const i = (y * rw + x) * 4, j = ((ry + y) * W + rx + x) * 4, a = A[i + 3] / 255
        for (let c = 0; c < 3; c++) C[i + c] = Math.round(A[i + c] * a + B[j + c] * (1 - a))
        C[i + 3] = 255
      }
      const c = ringContrast(C, M, rw, rh, Math.max(2, Math.round(T.px * 0.06))), need = T.big ? 3 : 4.5
      if (!c || c.unknown || c.p10 >= need) continue
      const id = `${o.id}/${T.id}`, prev = worstC.get(id)
      if (!prev || c.median < prev.c.median) worstC.set(id, { c, tt, T, need })
    }
    for (const [id, { c, tt, T, need }] of worstC) err('contrast', id, `Over the footage at ${tt.toFixed(2)} s, ${q(T.id)} has ${c.median.toFixed(1)}:1 contrast with what is around it (${c.p10.toFixed(1)}:1 at its worst parts); ${T.big ? 'large' : 'small'} text needs ${need}:1`, 'Add a plate or a shadow, or move it over a calmer part of the shot', c.median < need ? 'error' : 'warn')
    // flashes over the whole edit, on the same grid as a card's: fast cuts between bright and dark shots, or red ones,
    // can flash even when no card does
    let secs = 600; try { secs = probe(out).dur } catch {}
    const raw = ff(['-i', out, '-vf', `fps=${fps},scale=256:144:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], secs), fsz = 256 * 144 * 4, cells = []
    for (let o = 0; o + fsz <= raw.length; o += fsz) cells.push(flashCells(raw.subarray(o, o + fsz), 256, 144))
    const fl = flashCheck(cells, fps)
    if (fl.count > 3) err('flashes', 'edit', `${fl.kind === 'red' ? 'Saturated red flashes' : 'Flashes'}: ${fl.count} in one second from ${fl.at.toFixed(2)} s, over ${Math.round(fl.area * 100)} % of a field of view: more than 3 a second can trigger seizures (WCAG 2.3.1)`, 'Space the bright changes out')
  } catch (e) { err('check_failed', 'edit', `The checks on the finished edit (contrast over the footage, flashes) could not run: ${timedOut(e) ? 'ffmpeg ran out of time' : q(e && e.message, 80)}`, 'Report this', 'warn') }
  const report = { ok: !issues.some((i) => i.level === 'error'), out, duration: +total.toFixed(3), segments: segs.length, stingers: stingers.length, overlays: ovs.length, overlayAt: ovs.map((o) => +o.at.toFixed(6)), issues }
  fs.writeFileSync(out + '.report.json', JSON.stringify(report, null, 1))
  return report
}

function grab(file, t, W, H) { return ff(['-ss', t.toFixed(4), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], 1) }

module.exports = { compose, XFADE }
if (require.main === module) {
  const [edit, out] = process.argv.slice(2), ri = process.argv.indexOf('--root')
  ;(async () => {
    const r = await compose(edit, path.resolve(out), { root: ri > 0 ? process.argv[ri + 1] : undefined })
    console.log(JSON.stringify({ ok: r.ok, out: r.out, duration: r.duration, segments: r.segments, stingers: r.stingers, overlays: r.overlays, issues: r.issues.map((i) => `${i.level} ${i.check} ${i.id}: ${i.msg}`) }, null, 1))
    await closeAll(); process.exit(0)
  })().catch(async (e) => { console.error(e); await closeAll(); process.exit(1) })
}
