// The Art Director screen (features/art-director.clan, round 2; mock artboard 2): one size at a time,
// like slides, with previous / next and a strip of every size below (filter by channel or Needs a look).
// The Booth shows the size you are on (how it was made, its checks, its actions) or, from its crumb, the
// set (out of date, What must stay, the logo, exports). It replaces the Campaign board's Sizes overview and
// reads the same sizes, so every action here is the one the board had.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { BandBack } from '../ui/shell/ShellBar'
import { useCanvasPage } from '../ui/chrome/canvasPage'
import { escapeStep, leaveText } from '../ui/chrome/escapeBack'
import { useConfig, useDoc, useServices, useUi } from '../app/context'
import { modelChoicesFor } from '../capabilities'
import type { CanvasAdapter } from '../canvas/core/canvasAdapter'
import type { FormatCheckCode, FormatSet, PersonRef, PxBox, Size, SizeMethod } from '../contracts/types'
import { updateDoc } from '../doc/store'
import { download } from '../export'
import { useBlobUrl } from '../ui/hooks'
import { useProjectName } from '../ui/useDownload'
import { FinalToggle } from '../ui/finals/FinalToggle'
import { sizeFinalAsset } from '../doc/finals'
import { Booth } from '../ui/booth/Booth'
import { useBooth } from '../ui/booth/useBooth'
import { brandKit, layoutInput, layoutType } from './layout'
import { boardCounts, countLine } from './boardWords'
import { ProtectSheet } from './ProtectSheet'
import { zoomCrop } from './crop'
import { fullPlan } from './delivery'
import { exportSizes } from './exportZip'
import { formatById, LANES, shortName, sizeWords } from './formats'
import { adjustCrop, changeMethod, channelOfSize, isEdited, isSuggestion, redoSize, redoWithWords, sendSize, setLocked, setProtect, sizeSeconds, sizesOf, staleSizes, updateSizes, upscaleForDelivery, type CampaignDeps } from './make'
import { availableMethods, METHOD_WORD, methodModels, methodWords, modelLabel, PAID, type MethodModel } from './rules'
import { BoothBox } from '../ui/booth/BoothParts'
import { MethodMenu } from './MethodMenu'
import { campaignSheet } from './sheet'
import { FilmTools } from './FilmTile'
import { TypeEditor } from './TypeEditor'
import { filmWords } from './film'
import { sizeFileName } from './sizeWords'
import { Tile } from './SizeTile'
import { filtered, isLive, STATUS, stageBox, tileName, type Filter } from './artDirector'
import { SendTray, type TrayOpen } from './SendTray'
import { miniBox } from './card'
import './campaign.css'

const LOCAL_PERSON: PersonRef = 'human:p_local'

function Thumb({ size, on, onPick }: { size: Size; on: boolean; onPick(): void }) {
  const url = useBlobUrl(size.media === 'image' ? size.asset : undefined)
  const b = miniBox(size, 56, 120)
  const f = formatById(size.format.format_id)
  return (
    <button type="button" className={`ad-thumb ${on ? 'on' : ''} ${size.status ?? 'notmade'}`} style={{ width: b.w, height: b.h }} onClick={onPick}
      aria-label={f ? shortName(f.format) : size.format.format_id} aria-current={on ? 'true' : undefined}>
      {url ? <img src={url} alt="" draggable={false} /> : size.media === 'video' ? <span className="adc-film">▶</span> : null}
      <i className={`adc-dot ${size.status === 'ready' ? 'ok' : size.status === 'look' ? 'look' : size.status === 'making' ? 'run' : 'none'}`} />
    </button>
  )
}

/** The layout's boxes over the picture: where the line, the logo and the legal go on this size. */
function LayoutBoxes({ size, set, w, h }: { size: Size; set: FormatSet; w: number; h: number }) {
  const doc = useDoc()
  const laid = layoutType(layoutInput(doc, set, size))
  return (
    <div className="ad-boxes" aria-hidden="true">
      {laid.map((l, i) => (
        <span key={i} className="ad-box" style={{ left: l.box.x * w, top: l.box.y * h, width: l.box.w * w, height: l.box.h * h }}>
          <i>{l.kind === 'line' ? 'Line' : l.kind === 'logo' ? 'Logo' : l.kind === 'legal' ? 'Legal' : l.kind}</i>
        </span>
      ))}
    </div>
  )
}

/** What a remake of a size edited by hand says before it is sent: the edit is not lost, it stays among its versions. */
export const EDITED_NOTE = 'Edited by hand: it is made again from the master. The edit stays among its versions in the image editor.'

export function ArtDirectorScreen({ set, canvas, title, startAt, onClose }: { set: FormatSet; canvas: CanvasAdapter; title: string; startAt?: string; onClose(): void }) {
  const doc = useDoc()
  const ui = useUi()
  const services = useServices()
  const project = useProjectName()
  const { config } = useConfig()
  const by: PersonRef = ui.me ? `human:${ui.me.participantId}` : LOCAL_PERSON
  const deps: CampaignDeps = { canvas, doc: services.doc, runner: services.runner, relay: services.relay }
  const models = methodModels(config)
  const upscaler = modelChoicesFor('upscale', config)[0]
  const booth = useBooth('room')
  const safe = useSyncExternalStore(campaignSheet.subscribe, campaignSheet.safeAreas)
  const root = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)

  const sizes = sizesOf(doc, set.id)
  const stale = staleSizes(doc, canvas.elements(), set.id)
  const staleIds = useMemo(() => new Set(stale.map((s) => s.id)), [stale])
  const masterUrl = useBlobUrl(set.master.asset)
  const failedNow = (z: Size) => !!z.job_id && (services.runner.liveInfo(z.job_id)?.state ?? doc.jobs[z.job_id]?.state) === 'failed'
  const counts = boardCounts(sizes, failedNow)

  const [filter, setFilter] = useState<Filter>('all')
  const [currentId, setCurrentId] = useState<string | null>(startAt ?? null)
  const [view, setView] = useState<'size' | 'set'>('size')
  const [boxes, setBoxes] = useState(false)
  const [adjusting, setAdjusting] = useState<{ id: string; crop: PxBox } | null>(null)
  const [typing, setTyping] = useState<string | null>(null)
  const [methodOpen, setMethodOpen] = useState(false)
  const [tray, setTray] = useState<TrayOpen | null>(null)
  const [protectOpen, setProtectOpen] = useState(false)
  const [fullWanted, setFullWanted] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [room, setRoom] = useState({ w: 800, h: 420 })

  const list = filtered(sizes, filter)
  const index = Math.max(0, list.findIndex((s) => s.id === currentId))
  const cur: Size | undefined = list[index]
  const go = (id: string) => { setCurrentId(id); setView('size'); setAdjusting(null); setTyping(null); setMethodOpen(false) }
  const step = (d: number) => { if (list.length) go(list[(index + d + list.length) % list.length]!.id) }

  const say = useCallback((t: string) => {
    setNote(t)
    setTimeout(() => setNote(null), 4000)
  }, [])

  // The top bar reads "› Canvas › Art Director" while this is open; Canvas closes it.
  useCanvasPage('Art Director', onClose)

  // Guard (UAT 2026-12-06): in the owner's sessions the screen's two blocks (its band and its row) came out with
  // display: none while the screen itself showed, so nothing was drawn. Whatever hides them, they are switched back on
  // and what hid them is logged once (the style attribute, and any style rule that matches with display: none).
  useLayoutEffect(() => {
    const ad = root.current
    if (!ad) return
    let told = false
    const fix = () => {
      for (const el of Array.from(ad.children) as HTMLElement[]) {
        if (!el.classList.contains('ov-head') && !el.classList.contains('booth-row')) continue
        if (getComputedStyle(el).display !== 'none') continue
        if (!told) {
          told = true
          const rules: string[] = []
          for (const sheet of Array.from(document.styleSheets)) {
            let list: CSSRuleList
            try { list = sheet.cssRules } catch { continue }
            for (const rule of Array.from(list)) {
              const st = rule as CSSStyleRule
              if (st.selectorText && /display\s*:\s*none/.test(st.cssText)) { try { if (el.matches(st.selectorText)) rules.push(`${(sheet.href ?? 'inline').split('/').pop()}: ${st.selectorText}`.slice(0, 120)) } catch { /* a selector this browser cannot match */ } }
            }
          }
          void services.relay.log({ level: 'error', message: `Art Director: a block was hidden and is shown again: ${String(el.className)} style="${el.getAttribute('style') ?? ''}" hidden=${el.hidden} rules=[${rules.join(' | ')}] animations=${el.getAnimations().length}`.slice(0, 2000) }).catch(() => undefined)
        }
        el.style.setProperty('display', 'flex', 'important')
      }
    }
    fix()
    const mo = new MutationObserver(fix)
    mo.observe(ad, { attributes: true, subtree: false, childList: true, attributeFilter: ['style', 'class', 'hidden'] })
    for (const el of Array.from(ad.children)) mo.observe(el, { attributes: true, attributeFilter: ['style', 'class', 'hidden'] })
    const t = setInterval(fix, 1000)
    return () => { mo.disconnect(); clearInterval(t) }
    // Once, as it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Temporary diagnostic (UAT 2026-12-06: the screen showed blank in one browser only): what was drawn, 1.5 s after it
  // opened, to the relay's log. Remove once that is understood.
  useEffect(() => {
    const t = setTimeout(() => {
      const r = (el: Element | null | undefined) => { const b = el?.getBoundingClientRect(); return b ? [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)] : null }
      const at = (x: number, y: number) => { const el = document.elementFromPoint(x, y); return el ? `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 36)}` : null }
      const ad = root.current
      const info = {
        inBody: !!ad && document.body.contains(ad), style: ad ? (() => { const c = getComputedStyle(ad); return [c.display, c.visibility, c.opacity, c.zIndex] })() : null,
        screen: r(ad), stage: r(stageRef.current), pic: r(ad?.querySelector('.ad-pic')), booth: r(ad?.querySelector('.booth')),
        centre: at(innerWidth / 2, innerHeight / 2), left: at(innerWidth * 0.3, innerHeight / 2),
        thumbs: ad?.querySelectorAll('.ad-thumb').length ?? 0, win: [innerWidth, innerHeight, devicePixelRatio], sizes: sizes.length, list: list.length, cur: cur?.format.format_id ?? null,
      }
      void services.relay.log({ level: 'info', message: `Art Director opened: ${JSON.stringify(info)}`.slice(0, 2000), browser: navigator.userAgent.slice(0, 300) }).catch(() => undefined)
      // The chain from the screen down to the stage, and the screen's children: display, box, class (blank-screen hunt).
      const d = (el: Element | null | undefined) => el ? `${String(el.className).slice(0, 18)}:${getComputedStyle(el).display}:${r(el)?.slice(2).join('x')}` : '-'
      const chain: string[] = []
      for (let el: Element | null = stageRef.current; el && el !== ad?.parentElement; el = el.parentElement) chain.push(d(el))
      const kids = ad ? [...ad.children].map(d) : []
      void services.relay.log({ level: 'info', message: `Art Director layout: screens=${document.querySelectorAll('.ad').length} kids=[${kids.join(' | ')}] chain=[${chain.join(' < ')}]`.slice(0, 2000) }).catch(() => undefined)
    }, 1500)
    return () => clearTimeout(t)
    // Once, as it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The stage's room: the picture is as large as fits beside the arrows.
  useLayoutEffect(() => {
    const el = stageRef.current
    if (!el) return
    const measure = () => setRoom({ w: el.clientWidth - 140, h: el.clientHeight - 24 })
    measure()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    ro?.observe(el)
    return () => ro?.disconnect()
  }, [])

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      const t = e.target as HTMLElement | null
      const inField = !!t?.closest?.('input, textarea, select, [contenteditable="true"]')
      if (e.key === 'Escape') {
        if (tray || protectOpen) return
        if (adjusting) { setAdjusting(null); return }
        if (typing) { setTyping(null); return }
        if (methodOpen) { setMethodOpen(false); return }
        const s = escapeStep(e.target, document, root.current)
        if (s === 'text') leaveText(e.target)
        else if (s === 'back') onClose()
        return
      }
      if (inField || adjusting || typing || tray || protectOpen || campaignSheet.editing() || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === 'ArrowRight') { e.preventDefault(); step(1) }
      if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1) }
      if (e.key === 's' || e.key === 'S') { e.preventDefault(); campaignSheet.toggleSafeAreas() }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  // Every render: the keys read this render's size list and position.
  })

  // ── The set's actions (the Campaign board's header, moved here) ──────────────────────────────────
  const noLogoYet = sizes.filter((z) => z.media === 'image' && !z.locked && z.checks?.logo_present?.result === 'flag' && !z.checks.logo_present.ignored && z.render?.drawn !== undefined)
  const exportAll = async (full = false) => {
    try {
      const out = await exportSizes(doc, set.id, project || doc.project.title, undefined, full ? { model: upscaler?.label ?? 'Magnific' } : undefined)
      download(out.blob, out.name)
      say(`Exported ${out.files} ${out.files === 1 ? 'size' : 'sizes'}${full ? ' at full size' : ''}${out.missing ? ` · ${out.missing} not in this browser` : ''}`)
    } catch (e) {
      say(e instanceof Error ? e.message : 'The export did not work.')
    }
  }
  const plans = sizes.map((s) => ({ s, plan: fullPlan(s) }))
  const toUpscale = plans.filter((p) => p.plan?.kind === 'upscale')
  const upscaling = sizes.filter((s) => s.full?.job_id && !s.full.asset && s.full.from === s.asset && isLive(services.runner, doc, s.full.job_id))
  const exportFull = () => {
    if (!toUpscale.length) { void exportAll(true); return }
    if (!upscaler) { say('Upscaling is off for your agency: Export zip has the previews.'); return }
    setTray({
      who: 'rhea', title: 'Export at full size',
      rows: toUpscale.map(({ s, plan }) => ({ id: s.id, name: tileName(s), words: `Upscale ×${plan!.kind === 'upscale' ? plan!.scale : 4} · ${upscaler.label}`, paid: true })),
      note: `${plans.filter((p) => p.plan && p.plan.kind !== 'upscale').length} more go as they are. An unticked size goes at preview size. The type is drawn again at full size on our server.`,
      send: async (ids) => {
        setFullWanted(true)
        const picked = toUpscale.filter(({ s }) => ids.includes(s.id))
        for (const { s, plan } of picked) if (plan?.kind === 'upscale') await upscaleForDelivery(deps, s.id, plan.scale)
        if (!picked.length) void exportAll(true)
        else say(`Upscaling ${picked.length} for delivery`)
      },
    })
  }
  // Update sizes skips sizes edited by hand and says so (owner 2026-12-05); Remake those too makes them again.
  const staleEdited = stale.filter(isEdited)
  const staleRemake = stale.filter((s) => !isEdited(s))
  const keptWords = staleEdited.length ? ` · ${staleEdited.length} edited by hand ${staleEdited.length === 1 ? 'stays' : 'stay'} as ${staleEdited.length === 1 ? 'it is' : 'they are'}` : ''
  const update = () => {
    const paid = staleRemake.filter((s) => PAID.has(s.method))
    const go2 = (only?: string[]) => void updateSizes(deps, set.id, by, only, { available: availableMethods(models) }).then((n) => say(`Updating ${n} ${n === 1 ? 'size' : 'sizes'}${keptWords}`))
    if (!paid.length) return go2()
    setTray({
      who: 'wren', title: 'Update sizes',
      rows: staleRemake.map((s) => ({ id: s.id, name: tileName(s), words: methodWords(s.method, models), paid: PAID.has(s.method) })),
      note: `Locked sizes stay as they are. An unticked size stays out of date.${staleEdited.length ? ' Sizes edited by hand stay as they are.' : ''}`,
      send: async (ids) => go2(ids),
    })
  }
  const remakeEdited = () => setTray({
    who: 'wren', title: 'Remake those too',
    rows: staleEdited.map((s) => ({ id: s.id, name: tileName(s), words: methodWords(s.method, models), paid: PAID.has(s.method) })),
    note: EDITED_NOTE,
    send: async (ids) => { if (ids.length) void updateSizes(deps, set.id, by, ids, { withEdited: true, available: availableMethods(models) }).then((n) => say(`Making ${n} ${n === 1 ? 'size' : 'sizes'} again from the master`)) },
  })
  const ignore = (s: Size, code: FormatCheckCode) => void updateDoc(services.doc, (x) => {
    const c = x.sizes[s.id]?.checks?.[code]
    if (c) c.ignored = { by, at: new Date().toISOString() }
    const sz = x.sizes[s.id]
    if (sz && sz.status === 'look' && !Object.values(sz.checks ?? {}).some((k) => k && k.result === 'flag' && !k.ignored)) sz.status = 'ready'
  }, `ignore the Review agent's ${code} check on sizes[${s.id}]`)

  // ── The current size ─────────────────────────────────────────────────────────────────────────────
  const curUrl = useBlobUrl(cur && cur.status !== 'making' ? cur.asset : undefined)
  const f = cur ? formatById(cur.format.format_id) : undefined
  const job = cur?.job_id ? doc.jobs[cur.job_id] : undefined
  const live = cur?.job_id ? services.runner.liveInfo(cur.job_id)?.state ?? job?.state : undefined
  const failed = live === 'failed'
  const status = !cur ? undefined : failed ? 'failed' : (cur.status === 'ready' || cur.status === 'look') && staleIds.has(cur.id) ? 'stale' : cur.status
  const statusWord = status === 'failed' ? 'Failed' : status ? STATUS[status] : 'Not made'
  const box = cur ? stageBox(cur, room) : { w: 0, h: 0 }
  const checks = cur ? Object.entries(cur.checks ?? {}).filter(([, c]) => c && (c.result === 'flag' || c.result === 'unverified')) : []
  const adjustingNow = adjusting && cur && adjusting.id === cur.id ? adjusting : null
  const master = { w: set.master.w ?? 1, h: set.master.h ?? 1 }
  const paidTray = (s: Size, method: SizeMethod, head: string, send: () => Promise<unknown>) => setTray({
    who: 'wren', title: head, rows: [{ id: s.id, name: tileName(s), words: methodWords(method, models), paid: PAID.has(method) }],
    note: isEdited(s) ? EDITED_NOTE : method === 'extend' ? 'Keeps the picture exactly and makes its new edges.' : method === 'crop' || method === 'layout' ? 'Made again from the master.' : 'Remakes the picture at this shape from the master.',
    send: async (ids) => { if (ids.length) await send() },
  })
  // The plan's suggestions (owner, 2026-12-06): a size sent free whose plan would make it by a paid method. Offered
  // through the send tray with the model named; never sent on its own. Edited and locked sizes are left alone.
  const suggestions = sizes.filter((s) => isSuggestion(s) && !s.locked && !isEdited(s))
  const suggestWords = (s: Size) => `${METHOD_WORD[s.plan!.method]} · ${s.plan!.model ? modelLabel(s.plan!.model) : methodWords(s.plan!.method, models)}`
  const suggestTray = (list: Size[]) => setTray({
    who: 'wren', title: list.length === 1 ? 'Suggested by the plan' : `${list.length} suggestions from the plan`,
    rows: list.map((s) => ({ id: s.id, name: tileName(s), words: suggestWords(s), paid: true })),
    note: 'Each stays as it is now until you send it. An unticked size stays as it is.',
    send: async (ids) => {
      const go = list.filter((s) => ids.includes(s.id))
      for (const s of go) await changeMethod(deps, s.id, s.plan!.method, by).catch((e) => say(e instanceof Error ? e.message : 'That size could not be sent.'))
      if (go.length) say(`Making ${go.length} ${go.length === 1 ? 'size' : 'sizes'} as the plan suggests`)
    },
  })
  // Redo with words (slice E): to the planner for this size only, which rewrites its plan; then it is made again. A paid
  // size, or one edited by hand, says so in the tray first.
  const redoWords = (s: Size, words: string) => {
    const go3 = () => redoWithWords(deps, s.id, words, availableMethods(models)).then(() => say('Planning it again with your words'))
    if (PAID.has(s.method) || isEdited(s)) {
      setTray({
        who: 'wren', title: 'Redo with your words', rows: [{ id: s.id, name: tileName(s), words: methodWords(s.method, models), paid: PAID.has(s.method) }],
        note: `${isEdited(s) ? `${EDITED_NOTE} ` : ''}Your words go to the planner, which rewrites this size's plan; the picture model never sees them.`,
        send: async (ids) => { if (ids.length) await go3() },
      })
      return true
    }
    void go3()
    return true
  }
  const madeWith = (s: Size) => {
    const planned = s.plan?.model && s.plan.method === s.method && PAID.has(s.method) ? modelLabel(s.plan.model) : undefined
    return planned ? `${METHOD_WORD[s.method]} · ${planned}` : methodWords(s.method, models)
  }
  const pickMethod = (s: Size, m: SizeMethod) => {
    setMethodOpen(false)
    // A size edited by hand is never remade silently: the tray says the edit goes (it stays among its versions).
    if (PAID.has(m) || isEdited(s)) paidTray(s, m, 'Change method', () => changeMethod(deps, s.id, m, by))
    else void changeMethod(deps, s.id, m, by).then(() => say(`${METHOD_WORD[m]} · making it again`))
  }
  const channels = LANES.filter((l) => sizes.some((s) => channelOfSize(s) === l.channel))
  const looks = sizes.filter((s) => s.status === 'look').length
  const groups = LANES.map((l) => ({ ...l, sizes: list.filter((s) => channelOfSize(s) === l.channel) })).filter((g) => g.sizes.length)

  return createPortal(
    <div ref={root} className="ov ad" role="dialog" aria-label="Art Director" onPointerDown={(e) => e.stopPropagation()}>
      <header className="ov-head ad-head">
        <BandBack label="Canvas" onClick={onClose} />
        <span className="band-sep" aria-hidden="true" />
        <div className="ad-filters" role="group" aria-label="Show">
          <button type="button" className={`btn xs ${filter === 'all' ? 'on' : ''}`} aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>All <span className="pt-mono">{sizes.length}</span></button>
          {channels.map((l) => {
            const n = sizes.filter((s) => channelOfSize(s) === l.channel).length
            return <button key={l.channel} type="button" className={`btn xs ${filter === l.channel ? 'on' : ''}`} aria-pressed={filter === l.channel} onClick={() => setFilter(l.channel)}>{l.label} <span className="pt-mono">{n}</span></button>
          })}
          {looks > 0 && <button type="button" className={`btn xs ${filter === 'look' ? 'on' : ''}`} aria-pressed={filter === 'look'} onClick={() => setFilter('look')}>Needs a look <span className="pt-mono">{looks}</span></button>}
        </div>
        <span className="pt-grow" />
        <button type="button" className={`btn xs ${safe ? 'on' : ''}`} aria-pressed={safe} title="Safe areas (S)" onClick={() => campaignSheet.toggleSafeAreas()}>Safe areas <kbd>S</kbd></button>
        <button type="button" className={`btn xs ${boxes ? 'on' : ''}`} aria-pressed={boxes} title="Where the line, the logo and the legal go" onClick={() => setBoxes(!boxes)}>Layout boxes</button>
        <button type="button" className="btn xs" onClick={() => void exportAll()}>Export zip</button>
      </header>

      <div className="booth-row ad-row">
        <div className="ad-surface">
          <div className="ad-pos pt-mono">{cur ? `${index + 1} / ${list.length} · ${LANES.find((l) => l.channel === channelOfSize(cur))?.label ?? ''}` : ''}</div>
          <div ref={stageRef} className="ad-stage">
            {list.length > 1 && <button type="button" className="ad-arrow prev" aria-label="Previous size" onClick={() => step(-1)}>‹</button>}
            {cur ? (
              <div className="ad-pic" style={{ width: box.w, height: box.h }}>
                <Tile bare size={cur} set={set} box={{ x: 0, y: 0, w: box.w, h: box.h }} masterUrl={masterUrl} safe={safe} stale={staleIds.has(cur.id)} zoom={1}
                  picked={false} flagsOpen={false} adjusting={adjustingNow?.crop ?? null} typing={typing === cur.id}
                  onPick={() => setView('size')}
                  onAdjust={(crop) => setAdjusting(crop ? { id: cur.id, crop } : null)}
                  onAdjustDone={(crop) => { setAdjusting(null); void adjustCrop(deps, cur.id, crop, by) }}
                  onLock={(on) => void setLocked(services.doc, cur.id, on)}
                  onType={(on) => setTyping(on ? cur.id : null)}
                  onIgnore={(code) => ignore(cur, code)}
                  models={models} onTray={setTray} deps={deps} by={by} say={say} />
                {boxes && cur.media === 'image' && <LayoutBoxes size={cur} set={set} w={box.w} h={box.h} />}
              </div>
            ) : <p className="faint">{filter === 'look' ? 'Nothing needs a look.' : 'No sizes yet.'}</p>}
            {list.length > 1 && <button type="button" className="ad-arrow next" aria-label="Next size" onClick={() => step(1)}>›</button>}
          </div>
          {cur && (
            <div className="ad-cap">
              <b>{f ? shortName(f.format) : cur.format.format_id}{sizeSeconds(doc, cur) ? ` · ${sizeSeconds(doc, cur)} s` : ''}</b>
              <span className="pt-mono faint">{f ? sizeWords(f.format) : `${cur.delivery.width}×${cur.delivery.height}`}</span>
              <span className={`ad-status ${status ?? 'notmade'}`}>{statusWord}</span>
            </div>
          )}
          <div className="ad-strip" aria-label="Every size">
            {groups.map((g) => (
              <div key={g.channel} className="ad-sgroup">
                <span className="ad-slabel">{g.label}</span>
                <div className="ad-sthumbs">{g.sizes.map((s) => <Thumb key={s.id} size={s} on={s.id === cur?.id} onPick={() => go(s.id)} />)}</div>
              </div>
            ))}
          </div>
        </div>

        <Booth state={booth} earned>
          {view === 'size' && cur ? (
            <>
              <div className="sp-crumb"><button type="button" onClick={() => setView('set')}>← Art Director</button><span>›</span><b>{f ? shortName(f.format) : cur.format.format_id}</b>
                <button type="button" className="x" onClick={onClose} title="Back to the canvas (Esc)" aria-label="Close Art Director">×</button></div>
              <div className="ad-bhead">
                <b>{f ? shortName(f.format) : cur.format.format_id}</b>
                <span className="faint">{f ? sizeWords(f.format) : `${cur.delivery.width}×${cur.delivery.height}`} · {LANES.find((l) => l.channel === channelOfSize(cur))?.label}</span>
                {failed && job?.error?.message && <span className="ad-fail" role="note">{job.error.message}</span>}
              </div>
              {cur.media === 'image' && (
                <div className="bsec ad-plan">
                  <h4>Plan for this size</h4>
                  {cur.plan ? <p className="ad-planwords">{cur.plan.words}</p> : <p className="faint">{cur.status === 'making' && !cur.asset ? 'Planning…' : 'No plan: made by the house rules for this shape.'}</p>}
                  {cur.plan?.notes && <p className="faint ad-asked">You asked: “{cur.plan.notes}”</p>}
                  {cur.plan && cur.plan.method !== cur.method && !isSuggestion(cur) && <p className="faint">Its method was changed by hand since: the type follows the house layout.</p>}
                  {cur.plan?.by === 'rules' && <p className="faint">From the house rules.</p>}
                </div>
              )}
              {suggestions.some((s) => s.id === cur.id) && (
                <div className="bsec ad-suggest">
                  <h4>Suggested</h4>
                  <p>The plan would make this size by {METHOD_WORD[cur.plan!.method].toLowerCase()}{cur.plan!.model ? ` on ${modelLabel(cur.plan!.model)}` : ''}; it is {METHOD_WORD[cur.method].toLowerCase()} for now.</p>
                  <div className="ad-acts"><button type="button" className="btn sm primary" onClick={() => suggestTray([cur])}>Make it so…</button></div>
                </div>
              )}
              <div className="bsec">
                <h4>Made with</h4>
                <p className="ad-made">{cur.media === 'video' ? filmWords(set, cur) : madeWith(cur)}{isEdited(cur) ? ' · edited by hand' : ''}</p>
              </div>
              <div className="bsec">
                <h4>Checks</h4>
                {checks.length === 0 ? <p className="faint">Nothing flagged on this size.</p> : (
                  <div className="ad-checks">
                    {checks.map(([code, c]) => (
                      <div key={code} className={`ad-check ${c!.result}`}>
                        <span className="ad-ck" aria-hidden="true">!</span>
                        <span className="ad-cktext">{c!.result === 'unverified' ? <><b>Cannot verify.</b> {c!.note}</> : c!.note}</span>
                        <span className="ad-ckacts">
                          {c!.result === 'flag' && !c!.ignored && code === 'look_match' && PAID.has(cur.method) && !cur.locked && (
                            <button type="button" className="btn xs" onClick={() => paidTray(cur, cur.method, 'Redo to match', () => redoSize(deps, cur.id, by))}>Redo</button>
                          )}
                          {c!.result === 'flag' && !c!.ignored && code === 'logo_present' && cur.render?.drawn !== undefined && !!brandKit(doc, set.id).logo && (
                            <button type="button" className="btn xs" onClick={() => void sendSize(deps, set.id, cur.id, by, { retype: true })}>Draw again</button>
                          )}
                          {c!.result === 'unverified' ? null : c!.ignored ? <span className="faint">Ignored</span> : <button type="button" className="btn xs ghost" onClick={() => ignore(cur, code as FormatCheckCode)}>Ignore</button>}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              {adjustingNow ? (
                <div className="bsec">
                  <h4>Adjust crop</h4>
                  <p className="faint">Drag the picture to move it · scroll to zoom</p>
                  <div className="ad-acts">
                    <button type="button" className="btn sm ghost" onClick={() => setAdjusting({ id: cur.id, crop: zoomCrop(adjustingNow.crop, 1 / 1.15, master) })} aria-label="Closer">+</button>
                    <button type="button" className="btn sm ghost" onClick={() => setAdjusting({ id: cur.id, crop: zoomCrop(adjustingNow.crop, 1.15, master) })} aria-label="Wider">−</button>
                    <button type="button" className="btn sm ghost" onClick={() => { setAdjusting(null); void adjustCrop(deps, cur.id, null, by) }}>Reset</button>
                    <button type="button" className="btn sm ghost" onClick={() => setAdjusting(null)}>Cancel</button>
                    <button type="button" className="btn sm primary" onClick={() => { setAdjusting(null); void adjustCrop(deps, cur.id, adjustingNow.crop, by); say('Crop saved · making it again') }}>Done</button>
                  </div>
                </div>
              ) : typing === cur.id ? (
                <div className="bsec ad-type">
                  <h4>Edit type</h4>
                  <TypeEditor size={cur} set={set} deps={deps} by={by} zoom={1} onClose={() => setTyping(null)} />
                </div>
              ) : cur.media === 'video' ? (
                <div className="bsec ad-film">
                  <FilmTools size={cur} set={set} deps={deps} by={by} say={say} onTray={setTray} onLock={(on) => void setLocked(services.doc, cur.id, on)} />
                </div>
              ) : (
                <div className="bsec">
                  <BoothBox key={cur.id} placeholder="Tell it what to change on this size…" button="Redo" scope={<span className="faint">This size only</span>}
                    disabled={status === 'making' || !!cur.locked} hint={cur.locked ? 'Unlock it first.' : undefined}
                    onSend={(words) => redoWords(cur, words)} />
                  <div className="ad-acts ad-editor-go">
                    <button type="button" className="btn sm primary" disabled={!cur.plate || status === 'making'}
                      title={!cur.plate ? 'Make this size first: the editor opens its picture without type' : status === 'making' ? 'It is being made' : 'Its picture without type, with the type and the safe area drawn over it'}
                      onClick={() => campaignSheet.editSize(cur.id)}>Edit in image editor</button>
                  </div>
                  <h4>Change it</h4>
                  <div className="ad-acts">
                    <button type="button" className="btn sm" disabled={!cur.crop || cur.method !== 'crop' || isEdited(cur)} title={isEdited(cur) ? 'Edited by hand: change it in the image editor' : cur.method !== 'crop' ? 'Only a crop is moved by hand' : undefined}
                      onClick={() => setAdjusting({ id: cur.id, crop: cur.crop! })}>Adjust crop</button>
                    <button type="button" className="btn sm" onClick={() => setTyping(cur.id)}>Edit type</button>
                    <span className="cb-menuwrap">
                      <button type="button" className="btn sm" aria-haspopup="menu" aria-expanded={methodOpen} onClick={() => setMethodOpen(!methodOpen)}>Change method</button>
                      {methodOpen && <div className="cb-menu pt-panel" role="menu"><MethodMenu set={set} size={cur} models={models as Partial<Record<SizeMethod, MethodModel>>} onPick={(m) => pickMethod(cur, m)} /></div>}
                    </span>
                    <button type="button" className="btn sm" disabled={!PAID.has(cur.method) || !models[cur.method] || status === 'making' || !!cur.locked}
                      title={!PAID.has(cur.method) ? 'A crop is the same each time: Redo is another take of Extend or Regenerate.' : cur.locked ? 'Unlock it first' : undefined}
                      onClick={() => paidTray(cur, cur.method, 'Redo', () => redoSize(deps, cur.id, by))}>Redo</button>
                    {status === 'failed' && !PAID.has(cur.method) && (
                      <button type="button" className="btn sm" onClick={() => void sendSize(deps, set.id, cur.id, by, { retype: isEdited(cur) }).then(() => say('Making it again'))}>Try again</button>
                    )}
                  </div>
                  <div className="ad-acts">
                    <button type="button" className="btn sm" onClick={() => void setLocked(services.doc, cur.id, !cur.locked)}>{cur.locked ? 'Unlock' : 'Lock'}</button>
                    {(status === 'ready' || status === 'look') && (
                      <FinalToggle of={{ kind: 'size', id: cur.id }} asset={sizeFinalAsset(cur)} extra={{ set_id: cur.set_id, format: cur.format, channel: channelOfSize(cur) }} />
                    )}
                    {curUrl && <a className="btn sm" href={curUrl} download={sizeFileName(cur)}>Download</a>}
                  </div>
                </div>
              )}
              <p className="faint ad-keys">← → move between sizes · S safe areas</p>
            </>
          ) : (
            <>
              <div className="sp-crumb"><button type="button" onClick={onClose}>← Canvas</button><span>›</span><b>Art Director</b>
                <button type="button" className="x" onClick={onClose} title="Back to the canvas (Esc)" aria-label="Close Art Director">×</button></div>
              <div className="ad-bhead">
                <b>{title} · {sizes.length} {sizes.length === 1 ? 'size' : 'sizes'}</b>
                <span className="faint">{countLine(sizes.length, counts)}</span>
              </div>
              {suggestions.length > 0 && (
                <div className="bsec ad-suggest">
                  <h4>Suggested by the plan · {suggestions.length}</h4>
                  <p>{suggestions.length === 1 ? 'One size the plan would make' : `${suggestions.length} sizes the plan would make`} by extending or redrawing; for now they are free crops or layouts.</p>
                  <div className="ad-acts"><button type="button" className="btn sm primary" onClick={() => suggestTray(suggestions)}>Review…</button></div>
                </div>
              )}
              {stale.length > 0 && (
                <div className="bsec">
                  <h4>Out of date</h4>
                  <p>{stale.length} {stale.length === 1 ? 'size was' : 'sizes were'} made from an earlier master.</p>
                  {staleRemake.length > 0 && <div className="ad-acts"><button type="button" className="btn sm primary" onClick={update}>Update sizes</button></div>}
                  {staleEdited.length > 0 && (
                    <>
                      <p className="faint">{staleEdited.length} edited by hand {staleEdited.length === 1 ? 'stays' : 'stay'} as {staleEdited.length === 1 ? 'it is' : 'they are'}: Update sizes skips {staleEdited.length === 1 ? 'it' : 'them'}.</p>
                      <div className="ad-acts"><button type="button" className="btn sm" onClick={remakeEdited}>Remake those too</button></div>
                    </>
                  )}
                </div>
              )}
              <div className="bsec">
                <h4>Formats</h4>
                <div className="ad-acts">
                  {channels.map((l) => <button key={l.channel} type="button" className="btn xs" onClick={() => { setFilter(l.channel); setView('size') }}>{l.label} · {sizes.filter((s) => channelOfSize(s) === l.channel).length}</button>)}
                </div>
              </div>
              {sizes.some((z) => z.media === 'image') && (
                <div className="bsec">
                  <h4>On every size</h4>
                  <div className="ad-rows">
                    <div><span className="faint">Line</span><span>{set.copy?.line ?? 'none'}</span></div>
                    <div><span className="faint">Legal</span><span>{set.copy?.legal ?? 'none'}</span></div>
                    <div><span className="faint">Must stay</span><span>{set.protect?.boxes?.length ? set.protect.boxes.map((b) => b.label || b.role).join(' · ') : set.protect?.keep_middle ? 'the middle' : 'nothing marked'}</span></div>
                  </div>
                  <div className="ad-acts">
                    <button type="button" className="btn sm" onClick={() => setProtectOpen(true)}>What must stay…</button>
                    {noLogoYet.length > 0 && !!brandKit(doc, set.id).logo && (
                      <button type="button" className="btn sm" onClick={() => { for (const z of noLogoYet) void sendSize(deps, set.id, z.id, by, { retype: true }); say(`Drawing the logo on ${noLogoYet.length} ${noLogoYet.length === 1 ? 'size' : 'sizes'}`) }}>
                        Draw the logo again · {noLogoYet.length}</button>
                    )}
                  </div>
                  {!brandKit(doc, set.id).logo && <p className="faint">No logo on the Brand board or a linked Brand Clan: no size has one.</p>}
                </div>
              )}
              <div className="bsec">
                <h4>Deliver</h4>
                <div className="ad-acts">
                  <button type="button" className="btn sm" onClick={() => void exportAll()}>Export zip</button>
                  {upscaling.length > 0
                    ? <span className="faint" role="status">Upscaling {upscaling.length} for delivery…</span>
                    : fullWanted && !toUpscale.length
                      ? <button type="button" className="btn sm primary" onClick={() => { setFullWanted(false); void exportAll(true) }}>Full size ready · Download</button>
                      : <button type="button" className="btn sm" onClick={exportFull} title="Each size at its delivery size: Magnific upscales what needs it">Export at full size</button>}
                </div>
              </div>
              <p className="faint">Pick a size in the strip to see it here.</p>
            </>
          )}
        </Booth>
      </div>
      {note && <div className="cb-note ad-note" role="status">{note}</div>}
      {protectOpen && (
        <ProtectSheet set={set} onClose={() => setProtectOpen(false)} onSave={(p) => {
          setProtectOpen(false)
          void setProtect(deps, set.id, p, by).then((r) => say(`${r.stale ? `Kept · ${r.again} crops made again · ${r.stale} out of date, Update sizes remakes them` : `Kept · ${r.again} crops made again`}${r.kept ? ` · ${r.kept} edited by hand left as ${r.kept === 1 ? 'it is' : 'they are'}` : ''}`))
        }} />
      )}
      {tray && <SendTray tray={tray} setId={set.id} onClose={() => setTray(null)} />}
    </div>,
    document.body,
  )
}
