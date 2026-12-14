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
import { modelChoicesFor, modelWhere } from '../capabilities'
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
import { adjustCrop, browserPreview, changeMethod, channelOfSize, hideLayerOnSize, isEdited, isSuggestion, placeLayersOnSize, plansHolding, redoSize, redoWithWords, resetSizeToPlan, sendSize, setLocked, setProtect, sizeSeconds, sizesOf, staleSizes, updateSizes, upscaleForDelivery, type BrowserPreview, type CampaignDeps } from './make'
import { advanceMasterSplit, masterSplitState, type MasterSplitDeps } from './masterLayers'
import { MasterLayers } from './MasterLayersSection'
import { masterStack, placedMoves, stackFresh, type MasterStack } from './relayout'
import { currentMasterAsset } from './master'
import { SizeCompose } from './SizeCompose'
import { SizeLayerOne, SizeLayersPanel, SizeLayerStage } from './SizeLayers'
import { availableMethods, METHOD_WORD, methodModels, methodWords, modelLabel, PAID, updateWords, type MethodModel } from './rules'
import { BoothBox } from '../ui/booth/BoothParts'
import { MethodMenu } from './MethodMenu'
import { campaignSheet } from './sheet'
import { FilmTools } from './FilmTile'
import { TypeEditor } from './TypeEditor'
import { filmWords } from './film'
import { sizeFileName } from './sizeWords'
import { Tile } from './SizeTile'
import { filtered, isLive, STATUS, stageBox, tileName, UPDATING, type Filter } from './artDirector'
import { SendTray, type TrayOpen } from './SendTray'
import { PlannerChoice } from './PlannerChoice'
import { defaultPlanner, PLANNER_LABEL, rememberPlanner } from './planner'
import { miniBox } from './card'
import './campaign.css'

const LOCAL_PERSON: PersonRef = 'human:p_local'

function Thumb({ size, set, on, onPick, preview, ms }: { size: Size; set: FormatSet; on: boolean; onPick(): void; preview: BrowserPreview | null; ms?: MasterStack }) {
  const url = useBlobUrl(size.media === 'image' ? size.asset : undefined)
  const b = miniBox(size, 56, 120)
  const f = formatById(size.format.format_id)
  // A relaid size laid out again shows its preview composed here (make.browserPreview), not the old picture dimmed.
  const composed = !!preview && !!ms
  const cls = composed && size.status === 'making' ? 'updating' : size.status ?? 'notmade'
  return (
    <button type="button" className={`artdir-thumb ${on ? 'on' : ''} ${cls}`} style={{ width: b.w, height: b.h }} onClick={onPick}
      aria-label={f ? shortName(f.format) : size.format.format_id} aria-current={on ? 'true' : undefined}>
      {url ? <img src={url} alt="" draggable={false} /> : size.media === 'video' ? <span className="artcard-film">▶</span> : null}
      {composed && <SizeCompose ms={ms} size={size} set={set} w={b.w} h={b.h} />}
      <i className={`artcard-dot ${size.status === 'ready' ? 'ok' : size.status === 'look' ? 'look' : size.status === 'making' ? 'run' : 'none'}`} />
    </button>
  )
}

/** The layout's boxes over the picture: where the line, the logo and the legal go on this size. */
function LayoutBoxes({ size, set, w, h }: { size: Size; set: FormatSet; w: number; h: number }) {
  const doc = useDoc()
  const laid = layoutType(layoutInput(doc, set, size))
  return (
    <div className="artdir-boxes" aria-hidden="true">
      {laid.map((l, i) => (
        <span key={i} className="artdir-box" style={{ left: l.box.x * w, top: l.box.y * h, width: l.box.w * w, height: l.box.h * h }}>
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
  // The master's layers (features/delayering.clan, phase 2c; behind flags.layers): split here, re-laid per size.
  const layersOn = config?.flags?.layers === true
  const splitDeps: MasterSplitDeps = { doc: services.doc, runner: services.runner, relay: services.relay, ui: services.ui }
  const splitter = config ? modelChoicesFor('delayer', config)[0] : undefined
  const booth = useBooth('room')
  const safe = useSyncExternalStore(campaignSheet.subscribe, campaignSheet.safeAreas)
  const root = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)

  const sizes = sizesOf(doc, set.id)
  const stale = staleSizes(doc, canvas.elements(), set.id)
  const ms = layersOn ? masterStack(doc, set) : undefined
  const layered = ms && stackFresh(set, ms) && ms.layers.length > 1 ? ms : undefined
  // The split found the master's own logo (UAT 2026-12-07): it counts as the set's logo when the Brand board has none.
  const masterLogo = !!layered?.layers.some((l) => l.kind === 'logo' && l.visible !== false)
  const splitState = layersOn ? masterSplitState(doc, set.id, (id) => services.runner.liveInfo(id)?.state) : { kind: 'none' as const }
  // A split whose read landed or failed while this browser was away: its layers land now (each step goes once).
  useEffect(() => {
    if (splitState.kind === 'reading') void advanceMasterSplit(splitDeps, set.id).catch(() => undefined)
  })
  const staleIds = useMemo(() => new Set(stale.map((s) => s.id)), [stale])
  // Relaid sizes composed in this browser (owner, 2026-12-07): laid out again at once while the relay makes the file, and
  // the ones out of date by the master's layers alone as Update sizes will lay them (they stay out of date).
  const masterNow = currentMasterAsset(doc, canvas.elements(), set) ?? set.master.asset
  const previewOf = (z: Size) => (failedNow(z) ? null : browserPreview(doc, set, z, layered, { stale: staleIds.has(z.id), now: masterNow, layers: layersOn }))
  const holding = plansHolding(doc, canvas.elements(), set, stale, layersOn)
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
  const [showLayers, setShowLayers] = useState(false)
  const [lyrPicked, setLyrPicked] = useState<string[]>([])

  const list = filtered(sizes, filter)
  const index = Math.max(0, list.findIndex((s) => s.id === currentId))
  const cur: Size | undefined = list[index]
  const go = (id: string) => { setCurrentId(id); setView('size'); setAdjusting(null); setTyping(null); setMethodOpen(false); setLyrPicked([]) }
  const step = (d: number) => { if (list.length) go(list[(index + d + list.length) % list.length]!.id) }

  const say = useCallback((t: string) => {
    setNote(t)
    setTimeout(() => setNote(null), 4000)
  }, [])

  // The top bar reads "› Canvas › Art Director" while this is open; Canvas closes it.
  useCanvasPage('Art Director', onClose)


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
        if (lyrPicked.length) { setLyrPicked([]); return }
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
  // A relaid size out of date by the master's layers alone keeps its plan: laid out again, free, never planned again.
  const trayWords = (s: Size) => holding.has(s.id) ? { words: `${METHOD_WORD.relayout} · its plan kept`, paid: false } : updateWords(s, !!layered, models)
  const update = () => {
    const paid = staleRemake.filter((s) => trayWords(s).paid)
    const go2 = (only?: string[]) => void updateSizes(deps, set.id, by, only, { available: availableMethods(models), layers: layersOn }).then((n) => say(`Updating ${n} ${n === 1 ? 'size' : 'sizes'}${keptWords}`))
    if (!paid.length) return go2()
    setTray({
      who: 'wren', title: 'Update sizes',
      rows: staleRemake.map((s) => ({ id: s.id, name: tileName(s), ...trayWords(s) })),
      note: `Locked sizes stay as they are. An unticked size stays out of date.${staleEdited.length ? ' Sizes edited by hand stay as they are.' : ''}${layered && staleRemake.some((s) => !holding.has(s.id)) ? ' The master has layers: the planner may re-lay a size from them instead of redrawing it, and keeps what you placed.' : ''}${staleRemake.some((s) => holding.has(s.id)) ? ' A size whose plan is kept is laid out again from the layers, free.' : ''}`,
      send: async (ids) => go2(ids),
    })
  }
  const remakeEdited = () => setTray({
    who: 'wren', title: 'Remake those too',
    rows: staleEdited.map((s) => ({ id: s.id, name: tileName(s), words: methodWords(s.method, models), paid: PAID.has(s.method) })),
    note: EDITED_NOTE,
    send: async (ids) => { if (ids.length) void updateSizes(deps, set.id, by, ids, { withEdited: true, available: availableMethods(models), layers: layersOn }).then((n) => say(`Making ${n} ${n === 1 ? 'size' : 'sizes'} again from the master`)) },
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
  const curPreview = cur ? previewOf(cur) : null
  const statusWord = status === 'failed' ? 'Failed' : status === 'making' && curPreview && cur?.asset ? UPDATING : status ? STATUS[status] : 'Not made'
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
    const go3 = () => redoWithWords(deps, s.id, words, availableMethods(models), layersOn).then(() => say('Planning it again with your words'))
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
    <div ref={root} className="ov artdir" role="dialog" aria-label="Art Director" onPointerDown={(e) => e.stopPropagation()}>
      <header className="ov-head artdir-head">
        <BandBack label="Canvas" onClick={onClose} />
        <span className="band-sep" aria-hidden="true" />
        <div className="artdir-filters" role="group" aria-label="Show">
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
        {layered && <button type="button" className={`btn xs ${showLayers ? 'on' : ''}`} aria-pressed={showLayers} title="Each of the master's layers on a re-laid size: click one to move or scale it on this size"
          onClick={() => { setShowLayers(!showLayers); setLyrPicked([]) }}>Layers</button>}
        <button type="button" className="btn xs" onClick={() => void exportAll()}>Export zip</button>
      </header>

      <div className="booth-row artdir-row">
        <div className="artdir-surface">
          <div className="artdir-pos pt-mono">{cur ? `${index + 1} / ${list.length} · ${LANES.find((l) => l.channel === channelOfSize(cur))?.label ?? ''}` : ''}</div>
          <div ref={stageRef} className="artdir-stage">
            {list.length > 1 && <button type="button" className="artdir-arrow prev" aria-label="Previous size" onClick={() => step(-1)}>‹</button>}
            {cur ? (
              <div className="artdir-pic" style={{ width: box.w, height: box.h }}>
                <Tile key={cur.id} bare size={cur} set={set} box={{ x: 0, y: 0, w: box.w, h: box.h }} masterUrl={masterUrl} safe={safe} stale={staleIds.has(cur.id)} zoom={1}
                  preview={curPreview} ms={layered}
                  picked={false} flagsOpen={false} adjusting={adjustingNow?.crop ?? null} typing={typing === cur.id}
                  onPick={() => setView('size')}
                  onAdjust={(crop) => setAdjusting(crop ? { id: cur.id, crop } : null)}
                  onAdjustDone={(crop) => { setAdjusting(null); void adjustCrop(deps, cur.id, crop, by) }}
                  onLock={(on) => void setLocked(services.doc, cur.id, on)}
                  onType={(on) => setTyping(on ? cur.id : null)}
                  onIgnore={(code) => ignore(cur, code)}
                  models={models} onTray={setTray} deps={deps} by={by} say={say} />
                {boxes && cur.media === 'image' && <LayoutBoxes size={cur} set={set} w={box.w} h={box.h} />}
                {showLayers && layered && cur.media === 'image' && cur.method === 'relayout' && (
                  <SizeLayerStage key={cur.id} ms={layered} size={cur} w={box.w} h={box.h} picked={lyrPicked} onPick={(ids) => setLyrPicked((was) => (was.join() === ids.join() ? was : ids))}
                    onMoved={(moved) => void placeLayersOnSize(deps, cur.id, placedMoves(moved)).then(() => say('Placed on this size · laying it out again'))} />
                )}
              </div>
            ) : <p className="faint">{filter === 'look' ? 'Nothing needs a look.' : 'No sizes yet.'}</p>}
            {list.length > 1 && <button type="button" className="artdir-arrow next" aria-label="Next size" onClick={() => step(1)}>›</button>}
          </div>
          {cur && (
            <div className="artdir-cap">
              <b>{f ? shortName(f.format) : cur.format.format_id}{sizeSeconds(doc, cur) ? ` · ${sizeSeconds(doc, cur)} s` : ''}</b>
              <span className="pt-mono faint">{f ? sizeWords(f.format) : `${cur.delivery.width}×${cur.delivery.height}`}</span>
              <span className={`artdir-status ${status ?? 'notmade'}`}>{statusWord}</span>
            </div>
          )}
          <div className="artdir-strip" aria-label="Every size">
            {groups.map((g) => (
              <div key={g.channel} className="artdir-sgroup">
                <span className="artdir-slabel">{g.label}</span>
                <div className="artdir-sthumbs">{g.sizes.map((s) => <Thumb key={s.id} size={s} set={set} on={s.id === cur?.id} onPick={() => go(s.id)} preview={previewOf(s)} ms={layered} />)}</div>
              </div>
            ))}
          </div>
        </div>

        <Booth state={booth} earned>
          {view === 'size' && cur && layered && showLayers && lyrPicked.length === 1 && cur.method === 'relayout' ? (
            <SizeLayerOne ms={layered} size={cur} id={lyrPicked[0]!} onBack={() => setLyrPicked([])}
              onHide={(hidden) => void hideLayerOnSize(deps, cur.id, lyrPicked[0]!, hidden)}
              onReset={() => void resetSizeToPlan(deps, cur.id, lyrPicked[0]!).then(() => say('Back to the plan'))} />
          ) : view === 'size' && cur ? (
            <>
              <div className="sp-crumb"><button type="button" onClick={() => setView('set')}>← Art Director</button><span>›</span><b>{f ? shortName(f.format) : cur.format.format_id}</b>
                <button type="button" className="x" onClick={onClose} title="Back to the canvas (Esc)" aria-label="Close Art Director">×</button></div>
              <div className="artdir-bhead">
                <b>{f ? shortName(f.format) : cur.format.format_id}</b>
                <span className="faint">{f ? sizeWords(f.format) : `${cur.delivery.width}×${cur.delivery.height}`} · {LANES.find((l) => l.channel === channelOfSize(cur))?.label}</span>
                {failed && job?.error?.message && <span className="artdir-fail" role="note">{job.error.message}</span>}
              </div>
              {cur.media === 'image' && (
                <div className="bsec artdir-plan">
                  <h4>Plan for this size</h4>
                  {cur.plan ? <p className="artdir-planwords">{cur.plan.words}</p> : <p className="faint">{cur.status === 'making' && !cur.asset ? 'Planning…' : 'No plan: made by the house rules for this shape.'}</p>}
                  {cur.plan?.notes && <p className="faint artdir-asked">You asked: “{cur.plan.notes}”</p>}
                  {cur.plan && cur.plan.method !== cur.method && !isSuggestion(cur) && <p className="faint">Its method was changed by hand since: the type follows the house layout.</p>}
                  {cur.plan?.by === 'rules' && <p className="faint">From the house rules.</p>}
                </div>
              )}
              {layered && cur.media === 'image' && (
                <div className="bsec lyr-method">
                  <h4>Method</h4>
                  <div className="lyr-row2" role="group" aria-label="Method for this size">
                    <button type="button" className={`btn xs ${cur.method === 'relayout' ? 'on' : ''}`} aria-pressed={cur.method === 'relayout'} disabled={!!cur.locked || status === 'making'}
                      onClick={() => cur.method !== 'relayout' && pickMethod(cur, 'relayout')}>Re-lay layers</button>
                    <button type="button" className={`btn xs ${cur.method === 'regenerate' ? 'on' : ''}`} aria-pressed={cur.method === 'regenerate'} disabled={!!cur.locked || status === 'making' || !models.regenerate}
                      onClick={() => cur.method !== 'regenerate' && pickMethod(cur, 'regenerate')}>Redraw</button>
                  </div>
                  <p className="faint">{cur.method_by === 'person' && cur.plan ? `Your choice; the plan said ${METHOD_WORD[cur.plan.method].toLowerCase()}. A new plan keeps yours.`
                    : cur.plan ? `As the plan chose.` : 'The plan chooses per size.'}</p>
                </div>
              )}
              {layered && cur.media === 'image' && cur.method === 'relayout' && (
                <SizeLayersPanel ms={layered} size={cur} picked={lyrPicked}
                  onPick={(id) => { setShowLayers(true); setLyrPicked([id]) }}
                  onHide={(id, hidden) => void hideLayerOnSize(deps, cur.id, id, hidden).then(() => say(hidden ? 'Hidden on this size' : 'Shown on this size'))}
                  onReset={(id) => void resetSizeToPlan(deps, cur.id, id).then(() => say('Back to the plan'))} />
              )}
              {suggestions.some((s) => s.id === cur.id) && (
                <div className="bsec artdir-suggest">
                  <h4>Suggested</h4>
                  <p>The plan would make this size by {METHOD_WORD[cur.plan!.method].toLowerCase()}{cur.plan!.model ? ` on ${modelLabel(cur.plan!.model)}` : ''}; it is {METHOD_WORD[cur.method].toLowerCase()} for now.</p>
                  <div className="artdir-acts"><button type="button" className="btn sm primary" onClick={() => suggestTray([cur])}>Make it so…</button></div>
                </div>
              )}
              <div className="bsec">
                <h4>Made with</h4>
                <p className="artdir-made">{cur.media === 'video' ? filmWords(set, cur) : madeWith(cur)}{isEdited(cur) ? ' · edited by hand' : ''}</p>
              </div>
              <div className="bsec">
                <h4>Checks</h4>
                {checks.length === 0 ? <p className="faint">Nothing flagged on this size.</p> : (
                  <div className="artdir-checks">
                    {checks.map(([code, c]) => (
                      <div key={code} className={`artdir-check ${c!.result}`}>
                        <span className="artdir-ck" aria-hidden="true">!</span>
                        <span className="artdir-cktext">{c!.result === 'unverified' ? <><b>Cannot verify.</b> {c!.note}</> : c!.note}</span>
                        <span className="artdir-ckacts">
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
                  <div className="artdir-acts">
                    <button type="button" className="btn sm ghost" onClick={() => setAdjusting({ id: cur.id, crop: zoomCrop(adjustingNow.crop, 1 / 1.15, master) })} aria-label="Closer">+</button>
                    <button type="button" className="btn sm ghost" onClick={() => setAdjusting({ id: cur.id, crop: zoomCrop(adjustingNow.crop, 1.15, master) })} aria-label="Wider">−</button>
                    <button type="button" className="btn sm ghost" onClick={() => { setAdjusting(null); void adjustCrop(deps, cur.id, null, by) }}>Reset</button>
                    <button type="button" className="btn sm ghost" onClick={() => setAdjusting(null)}>Cancel</button>
                    <button type="button" className="btn sm primary" onClick={() => { setAdjusting(null); void adjustCrop(deps, cur.id, adjustingNow.crop, by); say('Crop saved · making it again') }}>Done</button>
                  </div>
                </div>
              ) : typing === cur.id ? (
                <div className="bsec artdir-type">
                  <h4>Edit type</h4>
                  <TypeEditor size={cur} set={set} deps={deps} by={by} zoom={1} onClose={() => setTyping(null)} />
                </div>
              ) : cur.media === 'video' ? (
                <div className="bsec artdir-film">
                  <FilmTools size={cur} set={set} deps={deps} by={by} say={say} onTray={setTray} onLock={(on) => void setLocked(services.doc, cur.id, on)} />
                </div>
              ) : (
                <div className="bsec">
                  <BoothBox key={cur.id} placeholder="Tell it what to change on this size…" button="Redo" scope={<span className="faint">This size only</span>}
                    disabled={status === 'making' || !!cur.locked} hint={cur.locked ? 'Unlock it first.' : undefined}
                    onSend={(words) => redoWords(cur, words)} />
                  <div className="artdir-acts artdir-editor-go">
                    <button type="button" className="btn sm primary" disabled={!cur.plate || status === 'making'}
                      title={!cur.plate ? 'Make this size first: the editor opens its picture without type' : status === 'making' ? 'It is being made' : 'Its picture without type, with the type and the safe area drawn over it'}
                      onClick={() => campaignSheet.editSize(cur.id)}>Edit in image editor</button>
                  </div>
                  <h4>Change it</h4>
                  <div className="artdir-acts">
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
                  <div className="artdir-acts">
                    <button type="button" className="btn sm" onClick={() => void setLocked(services.doc, cur.id, !cur.locked)}>{cur.locked ? 'Unlock' : 'Lock'}</button>
                    {(status === 'ready' || status === 'look') && (
                      <FinalToggle of={{ kind: 'size', id: cur.id }} asset={sizeFinalAsset(cur)} extra={{ set_id: cur.set_id, format: cur.format, channel: channelOfSize(cur) }} />
                    )}
                    {curUrl && <a className="btn sm" href={curUrl} download={sizeFileName(cur)}>Download</a>}
                  </div>
                </div>
              )}
              <p className="faint artdir-keys">← → move between sizes · S safe areas</p>
            </>
          ) : (
            <>
              <div className="sp-crumb"><button type="button" onClick={onClose}>← Canvas</button><span>›</span><b>Art Director</b>
                <button type="button" className="x" onClick={onClose} title="Back to the canvas (Esc)" aria-label="Close Art Director">×</button></div>
              <div className="artdir-bhead">
                <b>{title} · {sizes.length} {sizes.length === 1 ? 'size' : 'sizes'}</b>
                <span className="faint">{countLine(sizes.length, counts)}</span>
              </div>
              {suggestions.length > 0 && (
                <div className="bsec artdir-suggest">
                  <h4>Suggested by the plan · {suggestions.length}</h4>
                  <p>{suggestions.length === 1 ? 'One size the plan would make' : `${suggestions.length} sizes the plan would make`} by extending or redrawing; for now they are free crops or layouts.</p>
                  <div className="artdir-acts"><button type="button" className="btn sm primary" onClick={() => suggestTray(suggestions)}>Review…</button></div>
                </div>
              )}
              {stale.length > 0 && (
                <div className="bsec">
                  <h4>Out of date</h4>
                  <p>{layered && stale.every((z) => z.status === 'stale')
                    ? stale.every((z) => holding.has(z.id))
                      ? `${stale.length} ${stale.length === 1 ? 'size was' : 'sizes were'} made before the master's layers changed: Update sizes lays ${stale.length === 1 ? 'it' : 'them'} out again from its layers, with ${stale.length === 1 ? 'its plan' : 'their plans'}, free.`
                      : stale.some((z) => holding.has(z.id))
                        ? `${stale.length} sizes were made before the master's layers changed: Update sizes lays out again the ${stale.filter((z) => holding.has(z.id)).length} whose plans still hold, free, and plans the rest again from its layers.`
                        : `${stale.length} ${stale.length === 1 ? 'size was' : 'sizes were'} made before the master's layers changed: Update sizes plans ${stale.length === 1 ? 'it' : 'them'} again from its layers.`
                    : `${stale.length} ${stale.length === 1 ? 'size was' : 'sizes were'} made from an earlier master.`}</p>
                  {staleRemake.length > 0 && <div className="artdir-acts"><button type="button" className="btn sm primary" onClick={update}>Update sizes</button></div>}
                  {staleEdited.length > 0 && (
                    <>
                      <p className="faint">{staleEdited.length} edited by hand {staleEdited.length === 1 ? 'stays' : 'stay'} as {staleEdited.length === 1 ? 'it is' : 'they are'}: Update sizes skips {staleEdited.length === 1 ? 'it' : 'them'}.</p>
                      <div className="artdir-acts"><button type="button" className="btn sm" onClick={remakeEdited}>Remake those too</button></div>
                    </>
                  )}
                </div>
              )}
              {layersOn && set.master.asset && sizes.some((z) => z.media === 'image') && (
                <MasterLayers set={set} ms={ms} state={splitState} deps={splitDeps} by={by} brandLogo={!!brandKit(doc, set.id).logo}
                  model={splitter ? modelWhere(splitter.provider, splitter.model) : undefined} onTray={setTray} say={say} />
              )}
              {sizes.some((z) => z.media === 'image') && config?.allow?.claude !== false && config?.flags?.artDirectorPlan !== false && (
                <div className="bsec">
                  <h4>Planner</h4>
                  <p className="faint">Plans each size before it is made: {PLANNER_LABEL[set.planner ?? defaultPlanner(config)]}. A change is used on the next plan (Update sizes, Redo with words).</p>
                  <PlannerChoice value={set.planner ?? defaultPlanner(config)} onChange={(p) => {
                    rememberPlanner(by, p)
                    void updateDoc(services.doc, (x) => { const f = x.format_sets[set.id]; if (f) f.planner = p },
                      `set_planner ${p}`, p === 'fable' ? 'the person chose Fable 5.2 on the global route after its warning' : 'the person chose Opus 5.5 on the EU route')
                      .then(() => say(`Planner: ${PLANNER_LABEL[p]}`))
                  }} />
                </div>
              )}
              <div className="bsec">
                <h4>Formats</h4>
                <div className="artdir-acts">
                  {channels.map((l) => <button key={l.channel} type="button" className="btn xs" onClick={() => { setFilter(l.channel); setView('size') }}>{l.label} · {sizes.filter((s) => channelOfSize(s) === l.channel).length}</button>)}
                </div>
              </div>
              {sizes.some((z) => z.media === 'image') && (
                <div className="bsec">
                  <h4>On every size</h4>
                  <div className="artdir-rows">
                    <div><span className="faint">Line</span><span>{set.copy?.line ?? 'none'}</span></div>
                    <div><span className="faint">Legal</span><span>{set.copy?.legal ?? 'none'}</span></div>
                    <div><span className="faint">Must stay</span><span>{set.protect?.boxes?.length ? set.protect.boxes.map((b) => b.label || b.role).join(' · ') : set.protect?.keep_middle ? 'the middle' : 'nothing marked'}</span></div>
                  </div>
                  <div className="artdir-acts">
                    <button type="button" className="btn sm" onClick={() => setProtectOpen(true)}>What must stay…</button>
                    {noLogoYet.length > 0 && !!brandKit(doc, set.id).logo && (
                      <button type="button" className="btn sm" onClick={() => { for (const z of noLogoYet) void sendSize(deps, set.id, z.id, by, { retype: true }); say(`Drawing the logo on ${noLogoYet.length} ${noLogoYet.length === 1 ? 'size' : 'sizes'}`) }}>
                        Draw the logo again · {noLogoYet.length}</button>
                    )}
                  </div>
                  {!brandKit(doc, set.id).logo && (masterLogo
                    ? <p className="faint">The logo is the master's own Logo layer: kept exactly on every size re-laid from the layers.</p>
                    : <p className="faint">No logo on the Brand board or a linked Brand Clan: no size has one.</p>)}
                </div>
              )}
              <div className="bsec">
                <h4>Deliver</h4>
                <div className="artdir-acts">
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
      {note && <div className="cb-note artdir-note" role="status">{note}</div>}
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
