// Injected into the running Production Tool for the recording: a mock Set node on the real canvas.
// Nothing here is in the repo. window.demo(seg, t) draws the injected state for time t.
(() => {
  const CAT = 'http://127.0.0.1:8765/'
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x))
  const ease = (x) => { x = clamp(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2 }
  const eout = (x) => 1 - Math.pow(1 - clamp(x), 3)
  const seg = (t, a, b) => clamp((t - a) / (b - a))
  const lerp = (a, b, k) => a + (b - a) * k

  // Catapult's look on the tool, as the shell would apply it, and the project's name.
  const pill = [...document.querySelectorAll('*')].find((e) => e.childElementCount === 0 && e.textContent.trim() === 'Napkin Studio' && e.getBoundingClientRect().y < 60)
  if (pill) pill.innerHTML = '<img src="' + CAT + 'catapult.svg" style="height:12px;vertical-align:-1px">'
  const crumb = [...document.querySelectorAll('*')].find((e) => e.childElementCount === 0 && e.getBoundingClientRect().y < 60 && /^(Untitled project|Coca-Cola Summer Sound)/.test(e.textContent.trim()))
  if (crumb) crumb.textContent = 'Coca-Cola Summer Sound'
  const av = [...document.querySelectorAll('*')].find((e) => e.childElementCount === 0 && e.textContent.trim() === 'GU')
  if (av) av.textContent = 'SS'
  const dev = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Dev:'))
  if (dev) dev.style.display = 'none'

  const css = document.createElement('style')
  css.textContent = `
  #sn { position: fixed; z-index: 30; width: 400px; transform-origin: 50% 50%; }
  #sn .bl-card { position: relative !important; inset: auto !important; height: auto; width: 400px; border-color: #C61566; }
  #sn .sn-body { padding: 10px 12px 12px; }
  #sn .sn-ag { display: flex; align-items: center; gap: 8px; font: 600 10.5px 'Geist Mono', monospace; letter-spacing: .14em; color: var(--muted); margin: 2px 0 10px; }
  #sn .sn-ag i { width: 9px; height: 9px; border-radius: 50%; background: #C61566; }
  #sn .sn-prev { position: relative; height: 196px; border-radius: 8px; overflow: hidden; background: #07070a; border: 1px solid var(--line); }
  #sn .sn-grid { position: absolute; left: -40%; right: -40%; bottom: -30%; height: 130%; transform: perspective(380px) rotateX(62deg); transform-origin: 50% 100%;
     background-image: linear-gradient(rgba(255,255,255,.14) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,.14) 1px, transparent 1px); background-size: 34px 34px; }
  #sn .sn-ph { position: absolute; left: 0; right: 0; bottom: 14px; text-align: center; font-size: 12.5px; color: var(--muted); }
  #sn .sn-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; opacity: 0; }
  #sn .sn-foot { margin-top: 9px; font: 500 11px 'Geist Mono', monospace; color: var(--muted); display: flex; justify-content: space-between; }
  #sn .sn-port { position: absolute; right: -7px; top: 50%; width: 13px; height: 13px; border-radius: 50%; background: #000; border: 2px solid #C61566; transform: translateY(-50%); }
  #sn .bl-r { color: #C61566; }
  #snlink { position: fixed; left: 0; top: 0; width: 100vw; height: 100vh; z-index: 32; pointer-events: none; }
  .sn-chip { margin-left: 8px; padding: 2px 8px; border-radius: 999px; border: 1px solid #C61566; font: 600 10.5px 'Geist Mono', monospace; letter-spacing: .06em; color: var(--ink); }
  #snmenu { display: flex; align-items: center; gap: 10px; }
  #snmenu .t { margin-left: auto; font: 500 11px 'Geist Mono', monospace; color: #C61566; }
  #snmenu.hov { background: color-mix(in srgb, var(--ink) 9%, transparent); }
  #snrefs { position: fixed; z-index: 31; background: var(--card); border-top: 1px solid var(--line); padding: 10px 12px 12px; opacity: 0; }
  #snrefs .h { font: 600 10.5px 'Geist Mono', monospace; letter-spacing: .14em; color: var(--muted); display: flex; justify-content: space-between; }
  #snrefs .h b { color: #C61566; font-weight: 600; }
  #snrefs .row { display: flex; gap: 10px; margin-top: 9px; }
  #snrefs .slot { flex: 1; } #snrefs .slot div { height: 92px; border-radius: 7px; border: 1px dashed var(--line); }
  #snrefs .slot span { display: block; margin-top: 5px; font: 500 11px 'Geist Mono', monospace; color: var(--muted); }
  .snfly { position: fixed; z-index: 40; width: 200px; height: 112px; border-radius: 7px; object-fit: cover; border: 1px solid #C61566; box-shadow: 0 12px 30px rgba(0,0,0,.55); opacity: 0; }
  #sncur { position: fixed; left: 0; top: 0; width: 26px; height: 26px; z-index: 2147483500; pointer-events: none; }
  #snring { position: fixed; width: 34px; height: 34px; margin: -17px 0 0 -17px; border-radius: 50%; border: 2px solid #fff; z-index: 99; opacity: 0; pointer-events: none; }
  #snzoom { position: fixed; z-index: 2147483000; background: #000; border: 1px solid #C61566; border-radius: 6px; opacity: 0; pointer-events: none; }
  #snveil { position: fixed; inset: 0; z-index: 2147483600; background: #000; pointer-events: none; }
  #sntoast { position: fixed; left: 50%; top: 84px; transform: translateX(-50%); z-index: 50; padding: 10px 16px; border-radius: 10px; background: #0a0a0b; border: 1px solid #C61566; font-weight: 600; font-size: 14px; opacity: 0; color: #fff; }
  .rf { position: fixed; z-index: 29; width: 150px; }
  .rf .bl-card { position: relative !important; inset: auto !important; width: 150px; height: auto; }
  .rf .bl-cardhead b { font: 600 11.5px 'Geist Mono', monospace; letter-spacing: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 118px; }
  .rf .im { margin: 0 8px 8px; height: 96px; border-radius: 6px; overflow: hidden; background: #0a0a0a; border: 1px solid var(--line); display: grid; place-items: center; }
  .rf .im img { width: 100%; height: 100%; object-fit: cover; } .rf .im img.tall { width: auto; height: 100%; object-fit: contain; }
  .rf .meta { margin: -2px 10px 9px; font: 500 10px 'Geist Mono', monospace; color: var(--muted); }
  .rf .op { position: absolute; left: 50%; bottom: -7px; width: 12px; height: 12px; border-radius: 50%; background: #000; border: 2px solid var(--muted); transform: translateX(-50%); }
  .rf.mf .op { left: -7px; top: 50%; bottom: auto; transform: translateY(-50%); }
  .rf.on .bl-card { border-color: #C61566; } .rf.on .op { border-color: #C61566; }
  #sn .sn-in { position: absolute; left: -7px; top: 50%; width: 13px; height: 13px; border-radius: 50%; background: #000; border: 2px solid #C61566; transform: translateY(-50%); }
  #rlinks { position: fixed; left: 0; top: 0; width: 100vw; height: 100vh; z-index: 28; pointer-events: none; }
  .rlab { position: fixed; z-index: 33; transform: translate(-50%, -50%); padding: 3px 9px; border-radius: 999px; background: #000; border: 1px solid #C61566; font: 600 10.5px 'Geist Mono', monospace; letter-spacing: .08em; color: #fff; opacity: 0; white-space: nowrap; }
  #chooser { position: fixed; z-index: 45; width: 330px; background: #0d0d0f; border: 1px solid #C61566; border-radius: 12px; box-shadow: 0 18px 50px rgba(0,0,0,.7); padding: 12px; opacity: 0; color: #fff; }
  #chooser .q { font-weight: 600; font-size: 14px; } #chooser .q span { font: 600 12px 'Geist Mono', monospace; color: #C61566; }
  #chooser .why { margin: 4px 0 10px; font: 500 10.5px 'Geist Mono', monospace; color: var(--muted); }
  #chooser .o { display: flex; align-items: center; gap: 9px; padding: 7px 8px; border-radius: 8px; font-size: 13px; color: #d8d8dc; }
  #chooser .o kbd { width: 20px; height: 20px; display: grid; place-items: center; border-radius: 5px; border: 1px solid var(--line); font: 600 11px 'Geist Mono', monospace; color: var(--muted); }
  #chooser .o small { margin-left: auto; font: 500 10.5px 'Geist Mono', monospace; color: var(--muted); }
  #chooser .o.on { background: #1d0a14; outline: 1px solid #C61566; color: #fff; } #chooser .o.on kbd { border-color: #C61566; color: #fff; }
  #chooser .nm { margin-top: 10px; display: flex; align-items: center; gap: 8px; font: 500 11px 'Geist Mono', monospace; color: var(--muted); }
  #chooser .nm b { flex: 1; padding: 6px 8px; border-radius: 7px; border: 1px solid var(--line); color: #fff; font-weight: 600; }
  #chooser .nm i { font-style: normal; padding: 5px 9px; border-radius: 7px; background: #C61566; color: #fff; font-weight: 600; }
  #chooser.hit .nm i { background: #fff; color: #000; }
  .rf.mf .bl-card { border-style: dashed; border-color: #C61566; }
  `
  document.head.appendChild(css)

  const sbHead = [...document.querySelectorAll('.bl-cardhead')].find((h) => h.querySelector('b')?.textContent.trim() === 'Storyboard')
  const sbCard = sbHead.closest('.bl-card')
  const SB = sbCard.getBoundingClientRect()
  const plusBtn = [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.title || '').includes('Node'))
  const PL = plusBtn.getBoundingClientRect()

  const SN = { left: 650, top: 150, w: 400 }
  const REFS = [
    { name: 'parkland_map', img: 'ref_map.png', meta: 'PNG · 4:3 drawing', x: 96, y: 96, contain: true },
    { name: 'IMG_4471.jpg', img: 'ref_wood.png', meta: 'JPG · 512 px', x: 270, y: 96 },
    { name: 'coke_banner', img: 'ref_banner.png', meta: 'PNG · 6:14', x: 444, y: 96, tall: true },
    { name: 'led_artwork', img: 'ref_ledart.png', meta: 'made for · LED wall · 2:1', x: 1210, y: 150 },
  ]
  document.body.insertAdjacentHTML('beforeend', `
    <svg id="snlink"><path id="snpath" fill="none" stroke="#C61566" stroke-width="1.6" stroke-linecap="round"/><circle id="snend" r="4.5" fill="#C61566" opacity="0"/>
      <g id="snlab" opacity="0"><rect rx="9" ry="9" fill="#000" stroke="#C61566"/><text fill="#fff" font-family="Geist Mono, monospace" font-size="11" font-weight="600" letter-spacing=".6"></text></g></svg>
    <div id="sn" style="left:${SN.left}px;top:${SN.top}px;opacity:0">
      <article class="bl-card"><div class="bl-cardhead">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0"><path d="M12 3 20 7.5v9L12 21l-8-4.5v-9z"/><path d="M12 12 20 7.5M12 12v9M12 12 4 7.5"/></svg>
        <b>Set</b><span class="bl-kind">· 3D</span><span class="pt-grow"></span><span class="bl-r" id="snr">new</span></div>
        <div class="sn-body"><div class="sn-ag"><i></i>SET AGENT</div>
          <div class="sn-prev"><div class="sn-grid"></div><div class="sn-ph" id="snph">Open to build a set from the kit</div><img class="sn-img" id="snimg" src="${CAT}cam2.png"></div>
          <div class="sn-foot"><span id="snf1">Kit · 15 bricks · 9 prefabs · people</span><span id="snf2"></span></div></div>
      </article><div class="sn-port"></div><div class="sn-in"></div></div>
    <div id="snrefs"><div class="h"><span>SHOT REFERENCES</span><b>FROM SET</b></div><div class="row">
      <div class="slot"><div></div><span>1 · Crowd POV</span></div><div class="slot"><div></div><span>2 · Drone</span></div><div class="slot"><div></div><span>3 · Front of house</span></div></div></div>
    ${[0, 1, 2].map((i) => `<img class="snfly" id="snfly${i}" src="${CAT}cam${i}.png">`).join('')}
    <div id="snzoom"></div><div id="sntoast"></div>
    <div id="snring"></div>
    <svg id="sncur" viewBox="0 0 26 26"><path d="M4 2 L4 21 L9 16.5 L12.5 24 L15.6 22.6 L12.2 15.3 L19 15.3 Z" fill="#fff" stroke="#000" stroke-width="1.4" stroke-linejoin="round"/></svg>
    <div id="snveil"></div>
    <svg id="rlinks">${[0,1,2,3].map((i) => `<path id="rl${i}" fill="none" stroke="#C61566" stroke-width="1.6" stroke-linecap="round"/>`).join('')}</svg>
    ${[0,1,2,3].map((i) => `<div class="rlab" id="rlab${i}"></div>`).join('')}
    ${REFS.map((r, i) => `<div class="rf" id="rf${i}" style="left:${r.x}px;top:${r.y}px"><article class="bl-card"><div class="bl-cardhead">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" style="flex-shrink:0"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 17-5-5-9 8"/></svg>
      <b id="rfn${i}">${r.name}</b></div><div class="im"><img src="${CAT}${r.img}" style="${r.tall ? 'width:41px;height:96px;object-fit:fill' : r.contain ? 'object-fit:contain' : ''}"></div><div class="meta" id="rfm${i}">${r.meta}</div></article><div class="op"></div></div>`).join('')}
    <div id="chooser"><div class="q">Use <span>IMG_4471.jpg</span> as…</div><div class="why">no name match · square · seamless · no text</div>
      <div class="o on"><kbd>1</kbd>Texture<small>tiles on a surface</small></div><div class="o"><kbd>2</kbd>Site map<small>underlay</small></div>
      <div class="o"><kbd>3</kbd>Artwork<small>brand surfaces</small></div><div class="o"><kbd>4</kbd>Reference<small>look only</small></div>
      <div class="nm">Name <b>deck_texture</b><i>↵ Link</i></div></div>`)
  const $ = (s) => document.querySelector(s)
  const snEl = $('#sn')
  const snRect = () => snEl.querySelector('.bl-card').getBoundingClientRect()
  const port = () => { const r = snRect(); return { x: r.right, y: r.top + r.height / 2 } }
  const inPt = { x: SB.left + 360, y: SB.top }

  const chip = document.createElement('span'); chip.className = 'sn-chip'; chip.textContent = '◆ Set'; chip.style.opacity = 0
  sbHead.insertBefore(chip, sbHead.querySelector('.pt-grow'))
  const sbR = sbHead.querySelector('.bl-r'); const sbR0 = sbR ? sbR.textContent : ''

  function cursor(x, y, clicks, t) {
    $('#sncur').style.transform = `translate(${x - 4}px, ${y - 2}px)`
    const ring = $('#snring'); const lc = clicks.filter((c) => t >= c).pop()
    if (lc !== undefined && t - lc < 0.45) { const k = (t - lc) / 0.45; ring.style.left = x + 'px'; ring.style.top = y + 'px'; ring.style.opacity = 1 - k; ring.style.transform = `scale(${0.5 + k})` } else ring.style.opacity = 0
  }
  function path(keys, t) {
    let i = 0; while (i < keys.length - 2 && t > keys[i + 1].t) i++
    const a = keys[i], b = keys[i + 1], k = ease((t - a.t) / (b.t - a.t))
    const A = typeof a.p === 'function' ? a.p() : a.p, B = typeof b.p === 'function' ? b.p() : b.p
    return { x: lerp(A.x, B.x, k), y: lerp(A.y, B.y, k) }
  }
  function linkPath(to, k) {
    const a = port(), b = to
    const d = `M${a.x},${a.y} C${a.x + 110},${a.y} ${b.x},${b.y - 140} ${b.x},${b.y}`
    const p = $('#snpath'); p.setAttribute('d', d)
    const L = p.getTotalLength(); p.style.strokeDasharray = `${L * k} ${L + 10}`
    return p
  }
  function label(text, k) {
    const g = $('#snlab'), p = $('#snpath'); const L = p.getTotalLength(); const m = p.getPointAtLength(L * 0.5)
    const tx = g.querySelector('text'); tx.textContent = text
    const w = text.length * 7.1 + 20
    g.querySelector('rect').setAttribute('x', m.x - w / 2); g.querySelector('rect').setAttribute('y', m.y - 11); g.querySelector('rect').setAttribute('width', w); g.querySelector('rect').setAttribute('height', 22)
    tx.setAttribute('x', m.x - w / 2 + 10); tx.setAttribute('y', m.y + 4)
    g.setAttribute('opacity', k)
  }
  function menuItem(hover) {
    if ($('#snmenu')) { $('#snmenu').classList.toggle('hov', hover); return $('#snmenu') }
    const film = [...document.querySelectorAll('button,[role=menuitem]')].find((b) => /^Film\s*new/.test(b.textContent.trim()))
    if (!film) return null
    const it = film.cloneNode(true); it.id = 'snmenu'
    it.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 20 7.5v9L12 21l-8-4.5v-9z"/><path d="M12 12 20 7.5M12 12v9M12 12 4 7.5"/></svg><span>Set</span><span class="t">3D · new</span>`
    film.after(it); return it
  }

  const rfEl = (i) => $('#rf' + i)
  const rfPort = (i) => { const r = rfEl(i).querySelector('.bl-card').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.bottom } }
  const snIn = () => { const r = snRect(); return { x: r.left, y: r.top + r.height / 2 } }
  function rlink(i, a, b, k, dashed, text, lk) {
    const p = $('#rl' + i)
    if (!a) { p.setAttribute('d', ''); $('#rlab' + i).style.opacity = 0; return }
    const dx = Math.max(60, Math.abs(b.x - a.x) * 0.5)
    if (i < 3) p.setAttribute('d', `M${a.x},${a.y} C${a.x},${a.y + 55} ${b.x - 80},${b.y} ${b.x},${b.y}`)
    else p.setAttribute('d', `M${a.x},${a.y} C${a.x + dx},${a.y} ${b.x - dx},${b.y} ${b.x},${b.y}`)
    p.setAttribute('stroke-dasharray', dashed ? '5 5' : 'none')
    const l = $('#rlab' + i)
    if (text) { const L = p.getTotalLength(); const m = i < 3 && lk >= 0 ? (t => ({ x: p.getPointAtLength(0).x, y: p.getPointAtLength(0).y + 22 }))() : p.getPointAtLength(L * 0.5); l.textContent = text; l.style.left = m.x + 'px'; l.style.top = m.y + 'px'; l.style.opacity = lk } else l.style.opacity = 0
  }
  const DR = [ // drags from each picture to the Set: [start, drop]
    [4.0, 5.0], [5.6, 6.6], [8.3, 9.3],
  ]
  const LAB = ['SITE MAP', 'TEXTURE', 'ARTWORK']
  const ENTER = 7.75
  const A2T = (t) => t // timeline helper
  const A = { // canvas → open the Set
    cur: [
      { t: 0, p: { x: 1180, y: 360 } }, { t: 0.9, p: { x: 1180, y: 360 } }, { t: 1.85, p: { x: PL.left + PL.width / 2, y: PL.top + PL.height / 2 } },
      { t: 2.2, p: { x: PL.left + PL.width / 2 + 8, y: PL.top + PL.height / 2 - 4 } },
      { t: 2.9, p: () => { const m = $('#snmenu'); if (m) window.__mr = m.getBoundingClientRect(); const r = window.__mr; if (!r) return { x: 150, y: 860 }; return { x: r.left + 70, y: r.top + r.height / 2 } } },
      { t: 3.3, p: () => { const r = window.__mr; if (!r) return { x: 150, y: 860 }; return { x: r.left + 72, y: r.top + r.height / 2 } } },
      { t: 3.95, p: () => rfPort(0) }, { t: 4.0, p: () => rfPort(0) }, { t: 5.0, p: snIn },
      { t: 5.55, p: () => rfPort(1) }, { t: 5.6, p: () => rfPort(1) }, { t: 6.6, p: snIn },
      { t: 7.1, p: () => { const r = $('#chooser').getBoundingClientRect(); return { x: r.left + 120, y: r.top + 84 } } },
      { t: 7.6, p: () => { const r = $('#chooser').getBoundingClientRect(); return { x: r.left + 290, y: r.bottom - 26 } } },
      { t: 8.25, p: () => rfPort(2) }, { t: 8.3, p: () => rfPort(2) }, { t: 9.3, p: snIn },
      { t: 9.9, p: () => port() }, { t: 10.0, p: () => port() },
      { t: 11.1, p: { x: inPt.x, y: inPt.y + 6 } }, { t: 11.5, p: { x: inPt.x + 10, y: inPt.y + 12 } },
      { t: 12.2, p: () => { const r = snRect(); return { x: r.left + 200, y: r.top + 150 } } }, { t: 14, p: () => { const r = snRect(); return { x: r.left + 200, y: r.top + 150 } } },
    ],
    clicks: [1.9, 3.0, 4.0, 5.6, ENTER, 8.3, 10.0, 12.4, 12.6],
  }
  window.demo = (sg, t) => {
    if (sg === 'A') {
      // the Set entry in the real add menu, while it is open
      const mi = menuItem(t > 2.75 && t < 3.05)
      // the node appears where it was dropped
      const k = eout(seg(t, 3.1, 3.55))
      snEl.style.opacity = t > 3.1 ? k : 0
      snEl.style.transform = `scale(${0.94 + 0.06 * k})`
      // the link, dragged from the Set's port into the Storyboard
      const c = path(A.cur, t)
      // pictures → Set: drag each one in; named ones link at once, the unnamed one asks
      for (let i = 0; i < 3; i++) {
        const [d0, d1] = DR[i]
        const done = i === 1 ? t >= ENTER : t >= d1 + 0.05
        if (t >= d0 && t < d1 + 0.05) rlink(i, rfPort(i), { x: c.x, y: c.y }, 1, true, null)
        else if (i === 1 && t >= d1 && t < ENTER) rlink(i, rfPort(i), snIn(), 1, true, null)
        else if (done) rlink(i, rfPort(i), snIn(), 1, false, LAB[i], eout(seg(t, i === 1 ? ENTER : d1, (i === 1 ? ENTER : d1) + 0.35)))
        else rlink(i, null)
        rfEl(i).classList.toggle('on', t >= d0)
      }
      rlink(3, null); rfEl(3).style.display = 'none'
      if (t >= ENTER) { $('#rfn1').textContent = 'deck_texture'; $('#rfm1').textContent = 'texture · 512 px' } else { $('#rfn1').textContent = 'IMG_4471.jpg'; $('#rfm1').textContent = 'JPG · 512 px' }
      const ch = $('#chooser'); const si = snIn()
      ch.style.left = si.x - 350 + 'px'; ch.style.top = si.y + 40 + 'px'
      ch.style.opacity = t >= 6.62 && t < ENTER + 0.35 ? Math.min(eout(seg(t, 6.62, 6.8)), 1 - seg(t, ENTER + 0.15, ENTER + 0.35)) : 0
      ch.style.transform = `translateY(${(1 - eout(seg(t, 6.62, 6.85))) * 8}px)`
      ch.classList.toggle('hit', t >= ENTER)
      const to = $('#sntoast')
      const msgs = [[5.0, 5.6, 'parkland_map → Site map · read from its name'], [ENTER, ENTER + 0.6, 'IMG_4471.jpg → Texture · renamed deck_texture'], [9.3, 9.9, 'coke_banner → Artwork · read from its name']]
      const mm = msgs.find(([a, b]) => t >= a && t < b + 0.3)
      if (mm) { to.textContent = mm[2]; to.style.opacity = Math.min(seg(t, mm[0], mm[0] + 0.15), 1 - seg(t, mm[1], mm[1] + 0.3)) } else to.style.opacity = 0
      const nl = [5.0, ENTER, 9.3].filter((x) => t >= x).length
      $('#snf1').textContent = nl ? `${nl} ref${nl > 1 ? 's' : ''} linked · ` + ['site map', 'texture', 'artwork'].slice(0, nl).join(', ') : 'Kit · 15 bricks · 9 prefabs · people'
      $('#snr').textContent = nl ? `${nl} in` : 'new'
      // Set → Storyboard
      if (t >= 10.0 && t < 11.15) { const p = linkPath({ x: c.x, y: c.y }, 1); p.style.strokeDasharray = 'none'; p.setAttribute('stroke-dasharray', '5 5') }
      else if (t >= 11.15) { const p = linkPath(inPt, 1); p.removeAttribute('stroke-dasharray'); p.style.strokeDasharray = 'none' }
      else { $('#snpath').setAttribute('d', '') }
      $('#snend').setAttribute('opacity', t >= 11.15 ? 1 : 0); $('#snend').setAttribute('cx', inPt.x); $('#snend').setAttribute('cy', inPt.y)
      if (t >= 11.15) label('VIEWS → SHOT REFS', eout(seg(t, 11.2, 11.6))); else $('#snlab').setAttribute('opacity', 0)
      chip.style.opacity = eout(seg(t, 11.2, 11.6))
      cursor(c.x, c.y, A.clicks, t)
      // double-click opens the Set: the card grows to fill the screen
      const z = ease(seg(t, 12.7, 13.5)); const zm = $('#snzoom'); const r = snRect()
      if (t > 12.7) { zm.style.opacity = Math.min(1, z * 3); zm.style.left = lerp(r.left, 0, z) + 'px'; zm.style.top = lerp(r.top, 0, z) + 'px'; zm.style.width = lerp(r.width, innerWidth, z) + 'px'; zm.style.height = lerp(r.height, innerHeight, z) + 'px' } else zm.style.opacity = 0
      $('#sncur').style.opacity = t > 13.2 ? 0 : 1
      $('#snveil').style.opacity = Math.max(1 - eout(seg(t, 0, 0.5)), seg(t, 13.35, 13.6))
      return !!mi
    }
    if (sg === 'C') { // back on the canvas: the views land in the Storyboard
      snEl.style.opacity = 1; snEl.style.transform = 'none'
      $('#snimg').style.opacity = 1; $('#snph').style.opacity = 0; $('#snr').textContent = '3 views'
      const p = linkPath(inPt, 1); p.style.strokeDasharray = 'none'; $('#snend').setAttribute('opacity', 1); $('#snend').setAttribute('cx', inPt.x); $('#snend').setAttribute('cy', inPt.y)
      label('VIEWS → SHOT REFS', 1); chip.style.opacity = 1
      $('#rfn1').textContent = 'deck_texture'; $('#rfm1').textContent = 'texture · 512 px'
      for (let i = 0; i < 3; i++) { rfEl(i).classList.add('on'); rlink(i, rfPort(i), snIn(), 1, false, LAB[i], 1) }
      const lf = rfEl(3); lf.style.display = ''; lf.classList.add('on', 'mf'); const lr = lf.querySelector('.bl-card').getBoundingClientRect(); const sr = snRect()
      rlink(3, { x: sr.right, y: sr.top + 60 }, { x: lr.left, y: lr.top + lr.height / 2 }, 1, true, 'MADE FOR · LED WALL', 1)
      $('#snf1').textContent = '3 refs · 9 prefabs · 1,838 people'; $('#snf2').textContent = '0 credits'
      const rf = $('#snrefs'); const SBn = sbCard.getBoundingClientRect()
      rf.style.left = SBn.left + 1 + 'px'; rf.style.top = SBn.top + 36 + 'px'; rf.style.width = SBn.width - 2 + 'px'; rf.style.height = SBn.height - 37 + 'px'
      rf.style.opacity = eout(seg(t, 0.6, 1.0))
      const slots = [...rf.querySelectorAll('.slot div')]
      const src = snRect()
      ;[0, 1, 2].map((i) => {
        const f = $('#snfly' + i); const k = ease(seg(t, 1.0 + i * 0.35, 1.9 + i * 0.35)); const s = slots[i].getBoundingClientRect()
        const ax = src.left + 100, ay = src.top + 70
        const mx = lerp(ax, s.left, k), my = lerp(ay, s.top, k) - Math.sin(k * Math.PI) * 60
        f.style.opacity = t > 1.0 + i * 0.35 ? 1 : 0
        f.style.left = mx + 'px'; f.style.top = my + 'px'; f.style.width = lerp(200, s.width, k) + 'px'; f.style.height = lerp(112, s.height, k) + 'px'
      })
      if (sbR) sbR.textContent = t > 2.8 ? '3 shots · 15 s' : sbR0
      const to = $('#sntoast'); to.textContent = 'Storyboard has 3 shot references from the Set · ready for Make film'
      to.style.opacity = Math.min(seg(t, 3.0, 3.3), 1 - seg(t, 5.6, 5.9))
      const mfb = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Make film'); const mr = mfb ? mfb.getBoundingClientRect() : { left: SBn.left + 240, top: SBn.top - 50, width: 0, height: 20 }
      const mf = { x: mr.left + mr.width / 2, y: mr.top + mr.height / 2 }
      const c = path([{ t: 0, p: { x: 1300, y: 420 } }, { t: 3.4, p: { x: 1300, y: 420 } }, { t: 4.6, p: mf }, { t: 9, p: { x: mf.x + 3, y: mf.y + 3 } }], t)
      cursor(c.x, c.y, [4.75], t)
      $('#snveil').style.opacity = Math.max(1 - eout(seg(t, 0, 0.5)), ease(seg(t, 5.6, 6.0)))
      return true
    }
  }
})()
