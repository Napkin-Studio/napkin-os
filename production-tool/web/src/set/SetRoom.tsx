// The Set room (features/set-node.clan; ui-spec §1.2-§5, §10, §13): the full-screen editor opened from a set's card,
// an overlay over the canvas through set/sheet.ts (no route, no StageName). Layout workspace: the outliner, kit and
// refs on the left, the viewport with its dock of checks below, the Booth on the right with the Inspector at its top.
// Every person's action is one LocalUndo step written as field patches to sets[id].items/<id>/<field>; a person's edit
// pins what it changed (auto-pin, owner O7; their own setting turns it off). Look and Shots come with later features.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { useDoc, useServices, useUi } from '../app/context'
import { useCanvasPage } from '../ui/chrome/canvasPage'
import { leaveText, textOf } from '../ui/chrome/escapeBack'
import { BandBack } from '../ui/shell/ShellBar'
import { UndoButtons } from '../ui/UndoButtons'
import { Booth } from '../ui/booth/Booth'
import { useBooth } from '../ui/booth/useBooth'
import { boothKey } from '../ui/booth/state'
import { useColorScheme } from '../ui/hooks'
import { ChecksDock } from './ChecksDock'
import { checksLine } from './checks'
import { checkCounts } from './checks'
import type { Built, SetIssue, SetView, ViewMode } from './engine'
import { ViewBoundary } from './SetBoundary'
import { autoPinOn, useSetEngine } from './useSetEngine'
import { Inspector, PinGlyph, type InspectorActions } from './Inspector'
import { Kit, Outliner, Refs, type LeftTab } from './LeftPanel'
import { Quantities } from './Quantities'
import { linkedRefs } from './refs'
import { laneOf } from './measure'
import {
  addItem, changeSet, deleteItems, duplicateItems, isPinned, itemName, itemsInOrder, pinParts, placeItems, renameItem, setFields, setPhases, setPinned,
  toPlan, turnItem, writeAccepted, type SetEntity, type SetItem, type Vec2,
} from './model'
import { PhaseBar } from './PhaseBar'
import { phasesOf, setAtPhase } from './phases'
import { WORKSPACES, setSheet, type Workspace } from './sheet'
import { SetAgentCards } from './agent/AgentCards'
import { AskBox } from './agent/AskBox'
import { focusAsk } from './agent/store'
import { Ghosts } from './agent/Ghosts'
import { useSetAgent } from './agent/useSetAgent'
import { NeedsCard } from './needs/NeedsCard'
import { NeedsPanel } from './needs/NeedsPanel'
import { estimateWords } from './needs/estimate'
import { useNeeds } from './needs/useNeeds'
import { SetViewport, type Tool } from './SetViewport'
import { ScaleSteps, UnderlayPanel } from './UnderlayPanel'
import { calibrate, changeUnderlay, fitUnderlay, putUnderlay, removeUnderlay, underlayOf, type SetUnderlay } from './underlay'
import { getBlob } from '../lib/blobs'
import { useShots } from './views/useShots'
import { overlayOutside, useWalk } from './walk'
import { click, DRAW_KINDS, finish, type DrawKind, type Drawing } from './corners'
import './set.css'

const TOOLS: readonly { id: Tool; label: string; key: string; icon: string }[] = [
  { id: 'select', label: 'Select', key: 'Q', icon: 'M5 3l14 8-6 2-2 6z' },
  { id: 'move', label: 'Move', key: 'G', icon: 'M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3' },
  { id: 'rotate', label: 'Turn', key: 'E', icon: 'M20 12a8 8 0 1 1-2.3-5.6M20 4v4h-4' },
  { id: 'size', label: 'Size', key: 'R', icon: 'M4 20l16-16M4 20v-6M4 20h6M20 4v6M20 4h-6' },
]

const DRAW_ICON = 'M4 18l5-12 6 8 5-6M4 18h16'

const noStats = () => () => {}

/** "Pinned where you put it" says itself once per page (ui-spec §5). */
let pinToastSaid = false

export function SetRoom({ set, onClose }: { set: SetEntity; onClose(): void }) {
  const services = useServices()
  const ui = useUi()
  const doc = useDoc()
  const engine = useSetEngine()
  const dark = useColorScheme() === 'dark'
  const booth = useBooth('room')
  const root = useRef<HTMLDivElement>(null)
  const [workspace, setWorkspace] = useState<Workspace>(() => setSheet.workspace(set.id))
  const [picked, setSelected] = useState<string[]>([])
  const [tool, setTool] = useState<Tool>('move')
  const [left, setLeft] = useState<LeftTab>('items')
  const [leftOpen, setLeftOpen] = useState(true)
  const [wideQuantities, setWideQuantities] = useState(false)
  // The checks line opens by itself when something needs a look, until the person opens or closes it (null: by itself).
  const [dockChoice, setDockChoice] = useState<boolean | null>(null)
  const [keysOpen, setKeysOpen] = useState(false)
  const [issue, setIssue] = useState<SetIssue | null>(null)
  const [hidden, setHidden] = useState<Set<string>>(new Set())
  const [toast, setToast] = useState<{ text: string; undo?: () => void } | null>(null)
  // The set as built whole (the Producer's checks, the outliner's groups) and, when a phase is shown, as it stands in it.
  const [builtAll, setBuiltAll] = useState<Built | null>(null)
  const [builtPhase, setBuiltPhase] = useState<{ phase: string; built: Built } | null>(null)
  // The build phase shown (features/set-phases.clan): null is All. A phase that is gone (removed, undone) is All again.
  const [phaseChoice, setPhase] = useState<string | null>(null)
  const phases = useMemo(() => phasesOf(set), [set])
  const phase = phaseChoice && phases.some((p) => p.id === phaseChoice) ? phaseChoice : null
  // Roofs off in the 3D view (issue #558): the room's own, never saved, never in a sent view.
  const [roofOff, setRoofOff] = useState(false)
  // Site marks off in the 3D view (features/set-kit-more.clan): the room's own, like roofs; a still never shows them.
  const [marksOff, setMarksOff] = useState(false)
  // Draw corners (K): the menu open, and the corners being drawn on the plan.
  const [drawMenu, setDrawMenu] = useState(false)
  const [draw, setDraw] = useState<Drawing | null>(null)
  const [view, setView] = useState<SetView | null>(null)
  const [frameReq, setFrameReq] = useState<{ n: number; ids: string[] | null }>({ n: 0, ids: null })
  const [mode, setMode] = useState<ViewMode>('plan')
  // The drawing under the plan (features/set-underlay.clan): the scale being set (the points clicked so far), and the
  // opacity the slider shows before it is written.
  const [cal, setCal] = useState<Vec2[] | null>(null)
  const [opacityDraft, setOpacityDraft] = useState<number | null>(null)
  const autoPin = autoPinOn(ui.setAutoPin, ui.me?.participantId)
  const opts = useMemo(() => ({ autoPin }), [autoPin])
  const store = services.doc
  // The Set agent (features/set-agent.clan): its rounds, its proposal card, its ghosts.
  const agent = useSetAgent(set, engine, builtAll)
  // What the job needs, read from everything linked, and the staged build from it (features/producer-reads-all.clan).
  const needs = useNeeds(set, engine, builtAll)

  // The top bar reads "› Canvas › Set" while this is open; Canvas closes it.
  useCanvasPage('Set', onClose)

  // Compile on every change of the plan (the engine yields; the room never holds meshes).
  const plan = useMemo(() => toPlan(set), [set])
  useEffect(() => {
    if (!engine) return
    let alive = true
    engine.compile(plan).then((b) => alive && setBuiltAll(b)).catch((e) => console.error('the set could not be built', e))
    return () => { alive = false }
  }, [engine, plan])
  // The site as it stands in the phase shown: what the view draws and what the checks are run on.
  const shown = useMemo(() => setAtPhase(set, phase), [set, phase])
  useEffect(() => {
    if (!engine || !phase) return
    let alive = true
    engine.compile(toPlan(shown)).then((b) => alive && setBuiltPhase({ phase, built: b })).catch((e) => console.error('the phase could not be built', e))
    return () => { alive = false }
  }, [engine, shown, phase])
  // (while a phase just picked is being built, the view keeps the last one it showed: no empty frame between two)
  const built = phase ? builtPhase?.built ?? builtAll : builtAll
  const away = useMemo(() => new Set(phase ? Object.keys(set.items).filter((id) => !shown.items[id]) : []), [phase, set.items, shown])

  // Selection follows the plan: an item taken out (undo, someone else) leaves it.
  const selected = useMemo(() => picked.filter((id) => set.items[id]), [picked, set.items])

  const say = useCallback((text: string, undo?: () => void) => {
    setToast({ text, undo })
    setTimeout(() => setToast((t) => (t?.text === text ? null : t)), 5000)
  }, [])
  // The Shots workspace (features/set-views.clan): its list, inspector, look-through, band menu and keys.
  const shotsUi = useShots({ set, built: builtAll, view, workspace, viewSize: () => ({ w: view_w(), h: view_h() }), toShots: () => pick('shots'), say })
  const pinnedNow = useCallback((ids: readonly string[], part: 'at' | 'yaw' | 'size') => {
    if (!autoPin || pinToastSaid) return
    if (ids.every((id) => pinParts(set.items[id]?.pinned).has(part))) return
    pinToastSaid = true
    say('Pinned where you put it. The Producer won’t move it.', () => void setPinned(store, set.id, ids, false))
  }, [autoPin, say, set.items, set.id, store])

  const select = useCallback((ids: string[], how: 'only' | 'toggle' | 'range') => {
    setIssue(null)
    if (how === 'only') { setSelected(ids); return }
    if (how === 'toggle') { setSelected((s) => (s.includes(ids[0]!) ? s.filter((x) => x !== ids[0]) : [...s, ids[0]!])); return }
    // range: from the last selected to this one, in the outliner's order
    const order = itemsInOrder(set).map((x) => x.id)
    setSelected((s) => {
      const a = order.indexOf(s.at(-1) ?? ids[0]!), b = order.indexOf(ids[0]!)
      return [...new Set([...s, ...order.slice(Math.min(a, b), Math.max(a, b) + 1)])]
    })
  }, [set])

  const frame = useCallback((ids: string[] | null) => setFrameReq((f) => ({ n: f.n + 1, ids })), [])

  // ── writes: each is one undo step ──────────────────────────────────────────────────────────────────
  const place = (per: Record<string, Partial<SetItem>>) => { pinnedNow(Object.keys(per), 'at'); void placeItems(store, set.id, per, opts) }
  const turn = (id: string, yaw: number) => { pinnedNow([id], 'yaw'); void turnItem(store, set.id, id, yaw, opts) }
  const resize = (id: string, fields: Record<string, unknown>) => { pinnedNow([id], 'size'); void setFields(store, set.id, [id], fields, opts) }
  const nudge = (dx: number, dz: number) => {
    const per: Record<string, Partial<SetItem>> = {}
    for (const id of selected) {
      const it = set.items[id]
      if (it?.at) per[id] = { at: [it.at[0] + dx, it.at[1] + dz] }
      else if (it?.points) per[id] = { points: it.points.map(([x, z]) => [x + dx, z + dz] as Vec2) }
    }
    if (Object.keys(per).length) place(per)
  }
  const togglePin = (ids: readonly string[]) => {
    const all = ids.every((id) => isPinned(set.items[id]))
    void setPinned(store, set.id, ids, !all)
  }
  const placeKind = async (kind: string, where?: Vec2) => {
    if (!engine) return
    const c = where ?? (view ? view.ground(view_w() / 2, view_h() / 2) : null)
    const at: Vec2 = c ? [Math.round(c[0] * 2) / 2, Math.round(c[1] * 2) / 2] : [0, 0]
    const id = await addItem(store, set.id, engine.defaults(kind, at))
    if (id) { setSelected([id]); setLeft('items') }
  }
  // ── the drawing under the plan: each write is one undo step ─────────────────────────────────────────
  const saved = underlayOf(doc, set)
  const under = useMemo(() => (saved && opacityDraft !== null ? { ...saved, u: { ...saved.u, opacity: opacityDraft } } : saved),
    // (saved is made new on every render: its parts say when it changed)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [saved?.u, saved?.asset, saved?.name, opacityDraft])
  const changeUnder = (next: SetUnderlay, words: string) => void changeUnderlay(store, set.id, next, words)
  const putUnder = async (r: { id: string; asset: string; name: string }) => {
    // The picture's own pixels, read from its bytes (the Plan view draws those); the asset's record when they are not here.
    let px: Vec2 | null = null
    try {
      const blob = await getBlob(r.asset)
      const bmp = blob ? await createImageBitmap(blob) : null
      if (bmp) { px = [bmp.width, bmp.height]; bmp.close() }
    } catch { px = null }
    const a = doc.assets?.[r.asset]
    if (!px && a?.w && a?.h) px = [a.w, a.h]
    if (!px) { say(`“${r.name}” can’t go under the plan: it is not a picture this browser can open.`); return }
    await putUnderlay(store, set.id, fitUnderlay(r.id, px, set.site))
    setMode('plan')
    setCal(null)
    say('The drawing is under the plan. Set its scale next, so what you trace is the real size.')
  }
  const scaleUnder = (on: boolean) => {
    if (!on) { setCal(null); return }
    if (saved?.u.hidden) changeUnder({ ...saved.u, hidden: false }, 'show the drawing')
    setMode('plan')
    setCal([])
  }
  const setScale = (metres: number): boolean => {
    const next = saved && cal?.length === 2 ? calibrate(saved.u, cal[0]!, cal[1]!, metres) : null
    if (!next) return false
    changeUnder(next, 'set the scale of the drawing')
    setCal(null)
    say(`Scale set: the drawing is ${Math.round(next.px[0] * next.m_per_px * 10) / 10} m wide. Move it into place, then lock it.`)
    return true
  }

  // ── draw corners (features/set-kit-more.clan): an outline, an area, a keep-out or water, one step when it closes ──
  const startDraw = (kind: DrawKind) => {
    setDrawMenu(false)
    setCal(null)
    setMode('plan')
    const target = kind === 'outline' && selected.length === 1 && set.items[selected[0]!]?.kind === 'existing' ? selected[0]! : null
    setDraw({ kind, pts: [], target })
  }
  const closeDraw = async (d: Drawing) => {
    const r = finish(d, set.items)
    if ('error' in r) { say(r.error); return }
    setDraw(null)
    if ('set' in r) { await setFields(store, set.id, [r.set.id], r.set.fields, opts, r.words); setSelected([r.set.id]); return }
    const id = await addItem(store, set.id, r.add, { words: r.words })
    if (id) { setSelected([id]); setLeft('items') }
  }
  const drawClick = (g: Vec2, near: boolean) => { if (!draw) return; const r = click(draw, g, near); if (r.close) void closeDraw(r.d); else setDraw(r.d) }
  const drawOn = workspace === 'layout' && mode === 'plan' ? draw : null

  // The scale is set in Layout's Plan view only (the drawing is drawn nowhere else).
  const calOn = workspace === 'layout' && mode === 'plan' && saved ? cal : null

  const view_w = () => root.current?.querySelector('.sv')?.clientWidth ?? 800
  const view_h = () => root.current?.querySelector('.sv')?.clientHeight ?? 500

  const fix = async (i: SetIssue) => {
    if (!engine || !i.fix_patch) return
    const { accepted, refused } = await engine.accept(plan, i.fix_patch)
    const ok = await writeAccepted(store, set.id, accepted, `fix "${i.id}": ${i.fix_words ?? i.check.replace(/_/g, ' ')}`)
    say(ok ? `Fixed: ${i.fix_words ?? i.msg}` : refused[0]?.why ?? 'Nothing to change: the set moved on since this check.')
  }
  const showIssue = (i: SetIssue) => {
    const ids = [...new Set([i.id, ...(i.ids ?? [])])].filter((id) => set.items[id])
    setSelected(ids)
    setIssue(i)
    if (ids.length) frame(ids)
  }

  const inspector: InspectorActions = {
    setFields: (fields) => { const parts = Object.keys(fields); if (parts.some((p) => ['at', 'points', 'zone'].includes(p))) pinnedNow(selected, 'at'); void setFields(store, set.id, selected, fields, opts) },
    setPinned: (p) => void setPinned(store, set.id, selected, p),
    rename: (label) => { if (selected[0]) void renameItem(store, set.id, selected[0], label) },
    setName: (name) => { const t = name.trim().slice(0, 200); if (t) void changeSet(store, set.id, (s) => { s.name = t }, `rename the set "${t}"`) },
    setSite: (site) => void changeSet(store, set.id, (s) => { s.site = { ...s.site, ...site } }, 'change the site'),
    setPhase: (fields) => void setFields(store, set.id, selected, fields, { autoPin: false }, `set when ${selected.length === 1 ? `"${itemName(selected[0]!, set.items[selected[0]!])}"` : `${selected.length} items`} ${'phase_in' in fields ? 'go in' : 'come out'}`),
    showIssue,
    deselect: () => setSelected([]),
    drawCorners: (kind) => startDraw(kind),
  }

  const pick = (w: Workspace) => {
    if (w !== 'layout' && w !== 'shots') return
    setWorkspace(w)
    setSheet.setWorkspace(set.id, w)
  }

  // W A S D move the view (walk.ts), Shift three times as fast; Look through walks its own camera.
  useWalk(!!view && !shotsUi.overlay, view, { step: (r, f, fast) => view?.walk(r * (fast ? 3 : 1), f * (fast ? 3 : 1)), end: () => {} })

  // ── keys (ui-spec §13.1; W and S were tools there until the walk took them, 2026-12-22); ignored while a text field has focus ─────────────────────────────────────
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      const t = e.target as HTMLElement | null
      const inField = !!t?.closest?.('input, textarea, select, [contenteditable="true"]')
      if (shotsUi.onKey(e, inField)) return
      if (e.key === 'Escape') {
        if (draw) { setDraw(null); return }
        if (drawMenu) { setDrawMenu(false); return }
        if (cal) { setCal(null); return }
        if (issue) { setIssue(null); return }
        // A menu or popover open over the room takes it (Floats are portalled outside the room); the room's own
        // lists (the checks dock is a listbox) do not hold it.
        if (overlayOutside(root.current)) return
        if (textOf(e.target)) { leaveText(e.target); return }
        // Esc never leaves the room: one press too many threw people out of it mid-work (#535). "← Canvas" does.
        if (selected.length) setSelected([])
        return
      }
      if (inField) return
      const mod = e.metaKey || e.ctrlKey
      const k = e.key
      if (mod && (k === 'd' || k === 'D')) { e.preventDefault(); void duplicateItems(store, set.id, selected).then((ids) => ids.length && setSelected(ids)); return }
      if (mod && (k === 'f' || k === 'F')) { e.preventDefault(); setLeft('items'); setLeftOpen(true); setTimeout(() => (root.current?.querySelector('[data-set-find]') as HTMLInputElement | null)?.focus()); return }
      if (mod || e.altKey && k !== 'h' && k !== 'H') return
      const inView = !!t?.closest?.('[data-set-viewport]')
      const step = e.shiftKey ? 5 : 0.5
      // while drawing corners: Backspace takes the last one back, Enter closes the shape
      if (draw && (k === 'Backspace' || k === 'Delete')) { e.preventDefault(); setDraw({ ...draw, pts: draw.pts.slice(0, -1) }); return }
      if (draw && k === 'Enter') { e.preventDefault(); void closeDraw(draw); return }
      switch (k) {
        case 'q': case 'Q': setTool('select'); break
        case 'g': case 'G': setTool('move'); break
        case 'e': case 'E': setTool('rotate'); break
        case 'r': case 'R': setTool('size'); break
        case 'k': case 'K': if (workspace === 'layout') setDrawMenu((o) => !o); break
        case 'o': case 'O': if (view?.modes.includes('orbit')) setMode('orbit'); break
        case 't': case 'T': setMode('plan'); break
        case 'p': case 'P': if (selected.length) togglePin(selected); break
        case 'f': case 'F': if (selected.length) frame(selected); break
        case 'Home': frame(null); break
        case 'Delete': case 'Backspace': if (selected.length) { e.preventDefault(); void deleteItems(store, set.id, selected) } break
        case 'h': case 'H':
          if (e.altKey) setHidden(new Set())
          else if (selected.length) setHidden((h) => new Set([...h, ...selected]))
          break
        case 'ArrowLeft': if (selected.length) { e.preventDefault(); nudge(-step, 0) } break
        case 'ArrowRight': if (selected.length) { e.preventDefault(); nudge(step, 0) } break
        case 'ArrowUp': if (selected.length) { e.preventDefault(); nudge(0, -step) } break
        case 'ArrowDown': if (selected.length) { e.preventDefault(); nudge(0, step) } break
        case '[': case ']':
          if (inView && selected.length === 1 && set.items[selected[0]!]?.at) { e.preventDefault(); turn(selected[0]!, (Number(set.items[selected[0]!]!.yaw) || 0) + (k === ']' ? 15 : -15)) }
          else if (k === '[') setLeftOpen((o) => !o)
          else booth.setOpen(!booth.open)
          break
        case '1': pick('layout'); break
        case '3': pick('shots'); break
        default: return
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  const counts = checkCounts(built?.issues ?? [])
  const line = checksLine(built?.issues ?? [])
  const agentBusy = agent.run?.phase === 'running' || agent.run?.phase === 'review'
  const dockOpen = dockChoice ?? line.level !== 'clear'
  const refs = linkedRefs(doc, set.id)
  // (an item that does not stand in the phase shown is not in the view: it stays selected for the panels only)
  const inView = useMemo(() => (away.size ? selected.filter((id) => !away.has(id)) : selected), [selected, away])
  const state = useMemo(() => ({ mode, selected: inView, hover: null, hidden, issue, lane: laneOf(set.site), dark, boxes: mode !== 'orbit', roofOff, marksOff }), [mode, inView, hidden, issue, set.site, dark, roofOff, marksOff])
  const phaseName = phase ? phases.find((p) => p.id === phase)?.name : undefined
  // Orbit's chip reads the renderer's own numbers after each frame (the plan view has none)
  const stats = useSyncExternalStore(view?.subscribeStats ?? noStats, () => (view?.subscribeStats ? view.stats() : null))
  const sel1 = selected.length === 1 ? set.items[selected[0]!] : undefined
  const announce = sel1 ? `${itemName(selected[0]!, sel1)}, ${sel1.kind.replace(/_/g, ' ')}${built?.items.get(selected[0]!)?.facts ? `, ${built.items.get(selected[0]!)!.facts} metres` : ''}${isPinned(sel1) ? ', pinned' : ''}`
    : selected.length ? `${selected.length} items selected` : ''

  return createPortal(
    <div ref={root} className="ov setroom" role="dialog" aria-label={`Set: ${set.name}`} onPointerDown={(e) => e.stopPropagation()} data-set-room={set.id}>
      <header className="ov-head setroom-band">
        <BandBack label="Canvas" onClick={onClose} esc={false} />
        <span className="band-sep" aria-hidden="true" />
        <div className="sr-ws" role="tablist" aria-label="Workspaces">
          {/* Only the workspaces that work: Look comes back when it does (the owner's cleaner room, 2026-12-20). */}
          {WORKSPACES.filter((w) => w.id === 'layout' || w.id === 'shots').map((w) => (
            <button key={w.id} type="button" role="tab" aria-selected={workspace === w.id}
              className={`sr-wsbtn ${workspace === w.id ? 'on' : ''}`} data-tip={`${w.label} (${w.key})`} onClick={() => pick(w.id)}>{w.label}</button>
          ))}
        </div>
        <span className="band-sep" aria-hidden="true" />
        <div className="sr-tools" role="toolbar" aria-label="Tools">
          {TOOLS.map((t) => (
            <button key={t.id} type="button" className={`sr-tool ${tool === t.id ? 'on' : ''}`} aria-pressed={tool === t.id} aria-label={`${t.label} (${t.key})`} data-tip={`${t.label} (${t.key})`} onClick={() => setTool(t.id)}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={t.icon} /></svg>
            </button>
          ))}
          {workspace === 'layout' && (
            <span className="sr-drawwrap">
              <button type="button" className={`sr-tool ${draw || drawMenu ? 'on' : ''}`} aria-haspopup="menu" aria-expanded={drawMenu} aria-label="Draw corners (K)" data-tip="Draw corners (K)" data-set-draw=""
                onClick={() => setDrawMenu((o) => !o)}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={DRAW_ICON} /></svg>
              </button>
              {drawMenu && (
                <div className="pt-panel pt-menu sr-drawmenu" role="menu" aria-label="Click the corners of…">
                  <div className="vw-mhead">Click the corners of…</div>
                  {DRAW_KINDS.map((d) => <button key={d.kind} type="button" role="menuitem" className="pt-menurow" onClick={() => startDraw(d.kind)}>{d.label}<span className="faint">{d.hint}</span></button>)}
                </div>
              )}
            </span>
          )}
        </div>
        <span className="pt-grow" />
        <button type="button" className={`sr-checks ${line.level}`} aria-label={`${counts.errors} errors, ${counts.warnings} warnings: open the checks`} onClick={() => setDockChoice(true)}>
          <i className="sr-dot" aria-hidden="true" />{line.level === 'clear' ? 'All clear' : line.words}{phaseName ? ` · in ${phaseName}` : ''}
        </button>
        {shotsUi.menu}
        <UndoButtons />
        {agent.run?.phase === 'review'
          ? <button type="button" className="btn primary sr-ask" onClick={() => { booth.setOpen(true); root.current?.querySelector('[data-set-agent]')?.scrollIntoView({ block: 'nearest' }) }}>Review proposal ({agent.run.rows?.length ?? 0})</button>
          : <button type="button" className="btn primary sr-ask" data-tip="Ask the Producer (/)" onClick={() => { booth.setOpen(true); focusAsk() }}>Ask the Producer</button>}
      </header>

      <div className="booth-row setroom-row">
        <aside className={`sl ${leftOpen ? (left === 'quantities' && workspace !== 'shots' && wideQuantities ? 'wide' : '') : 'rail'}`} aria-label="Items, kit, refs, quantities and needs">
          {leftOpen && workspace === 'shots' ? <div className="sl-body">{shotsUi.panel}</div> : leftOpen ? (
            <>
              <div className="sl-tabs" role="tablist">
                {([['items', 'Items'], ['kit', 'Kit'], ['refs', 'Refs'], ['quantities', 'Quantities'], ['needs', 'Needs']] as const).map(([id, label]) => (
                  <button key={id} type="button" role="tab" aria-selected={left === id} className={left === id ? 'on' : ''} onClick={() => setLeft(id)}>
                    {label}{id === 'refs' && refs.length > 0 && <span className="pt-mono faint"> {refs.length}</span>}
                  </button>
                ))}
                <span className="pt-grow" />
                <button type="button" className="sl-hide" aria-label="Hide the panel ([)" title="Hide the panel ([)" onClick={() => setLeftOpen(false)}>‹</button>
              </div>
              <div className="sl-body">
                {left === 'items' && <Outliner set={set} built={built} selected={selected} hidden={hidden} away={away} groups={builtAll}
                  actions={{
                    select, frame, togglePin: (id) => togglePin([id]), rename: (id, label) => void renameItem(store, set.id, id, label),
                    toggleHide: (id) => setHidden((h) => { const n = new Set(h); if (n.has(id)) n.delete(id); else n.add(id); return n }),
                  }} />}
                {left === 'kit' && engine && <Kit engine={engine} onPlace={(k) => void placeKind(k)} />}
                {left === 'refs' && under && <UnderlayPanel under={under} scaling={!!calOn} plan={mode === 'plan'}
                  actions={{ change: changeUnder, remove: () => { setCal(null); void removeUnderlay(store, set.id) }, scale: scaleUnder, previewOpacity: setOpacityDraft }} />}
                {left === 'refs' && <Refs doc={doc} setId={set.id} under={{ ref: saved?.u.ref ?? null, put: (r) => void putUnder(r) }} />}
                {left === 'needs' && <NeedsPanel set={set} needs={needs} onShow={(ids) => { const there = ids.filter((id) => set.items[id]); if (there.length) { select(there, 'only'); frame(there) } }} />}
                {left === 'quantities' && <Quantities lines={built?.quantities ?? (built ? [] : null)} setName={phaseName ? `${set.name} (${phaseName})` : set.name} selected={selected} onSelect={(ids) => { select(ids, 'only'); frame(ids) }} wide={wideQuantities} onWide={setWideQuantities} />}
              </div>
            </>
          ) : <button type="button" className="sl-show" aria-label="Show the panel ([)" title="Show the panel ([)" onClick={() => setLeftOpen(true)}>›</button>}
        </aside>

        <main className="sr-main">
          <div className="sr-view">
            {engine ? (
              <ViewBoundary key={mode} what={`The Set's ${mode} view`} report={(e) => services.relay.log(e)}
                back={mode === 'orbit' ? { label: 'Go to Plan', go: () => setMode('plan') } : undefined}>
                <SetViewport engine={engine} set={shown} built={built} state={state} tool={tool} frameReq={frameReq} onView={setView}
                  underlay={workspace === 'layout' ? under : null} cal={calOn} draw={drawOn}
                  actions={{
                    select: (ids, how) => select(ids, how), place, turn, resize, drop: (kind, at) => void placeKind(kind, at),
                    underlayMove: (at) => { if (saved) changeUnder({ ...saved.u, at }, 'move the drawing') },
                    calPoint: (g) => setCal((c) => (c && c.length < 2 ? [...c, g] : c)),
                    drawClick, drawClose: () => { if (draw) void closeDraw(draw) },
                  }} />
              </ViewBoundary>
            ) : <div className="sv sv-loading" role="status">Loading the set…</div>}
            <div className="sv-chrome">
              <PhaseBar set={set} phase={phase} onPhase={setPhase} onChange={(list, words) => void setPhases(store, set.id, list, words)} />
              {/* The budget is the 3D scene's (ui-spec §2.6): the plan view draws in 2D and has none. */}
              {mode === 'orbit' && view?.subscribeStats && (
                <span className="sv-budget pt-mono" title="Frame rate and the scene's draw calls, triangles and texture memory">
                  <i className={`sv-dot ${stats && stats.calls > 255 ? 'warn' : 'ok'}`} />{stats ? `${stats.fps} fps · ${stats.calls}/300 calls · ${(stats.tris / 1e6).toFixed(1)} M tris · ${stats.mb} MB` : '…'}
                </span>
              )}
              <span className="pt-grow" />
              {mode === 'orbit' && (
                <button type="button" className={`sv-roof ${roofOff ? 'on' : ''}`} aria-pressed={roofOff} data-set-roof={roofOff ? 'off' : 'on'}
                  title="See inside tents: hides their roofs in this view only. Sent views keep their roofs unless a shot says otherwise."
                  onClick={() => setRoofOff((r) => !r)}>{roofOff ? 'Roofs off' : 'Roofs on'}</button>
              )}
              {mode === 'orbit' && (
                <button type="button" className={`sv-roof ${marksOff ? '' : 'on'}`} aria-pressed={!marksOff} data-set-marks={marksOff ? 'off' : 'on'}
                  title="Plain areas and keep-outs: shown in the room, never in a still"
                  onClick={() => setMarksOff((m) => !m)}>Site marks</button>
              )}
              <div className="sv-modes" role="radiogroup" aria-label="View">
                {([['plan', 'Plan', 'T'], ['orbit', 'Orbit', 'O']] as const).map(([m, label, key]) => {
                  const can = !view || view.modes.includes(m)
                  return <button key={m} type="button" role="radio" aria-checked={mode === m} aria-disabled={can ? undefined : 'true'} className={mode === m ? 'on' : ''}
                    data-tip={can ? `${label} (${key})` : `${label}: the 3D view is not on yet`} onClick={() => can && setMode(m)}>{label}</button>
                })}
              </div>
            </div>
            {agent.run?.phase === 'review' && <Ghosts view={view} rows={agent.run.rows ?? []} ticked={agent.run.ticked ?? new Set()} preview={agent.preview?.built ?? null} built={built} hover={agent.hover} />}
            <div className="sv-corner">
              <span className="sv-snap pt-mono" title="Snap: grid 0.5 m, turns 15°. Hold Ctrl to place freely">Snap 0.5 m</span>
              <button type="button" className="sv-keys" aria-expanded={keysOpen} aria-label="Keys and mouse" title="Keys and mouse" onClick={() => setKeysOpen((o) => !o)}>?</button>
            </div>
            {toast && (
              <div className="sv-toast" role="status">
                {toast.undo && <PinGlyph />} {toast.text}{toast.undo && <button type="button" className="linklike" onClick={() => { toast.undo!(); setToast(null) }}>Unpin</button>}
              </div>
            )}
            {built && !Object.keys(set.items).length && agent.run?.phase !== 'running' && agent.run?.phase !== 'review' && !needs.run && (
              <div className="sv-empty pt-panel">
                <b>An empty site, {set.site.w} × {set.site.d} m</b>
                <p>{needs.linked ? 'The Producer reads everything linked to this set, lists what the job needs for you to correct, then builds it in stages and checks it.' : 'The Producer can block it out from your words, or link a brief and drawings to this set on the canvas and it reads them all.'}</p>
                <div className="sv-empty-acts">
                  {needs.linked > 0 && <button type="button" className="btn sm primary" onClick={() => { booth.setOpen(true); needs.read() }}>Build from everything linked</button>}
                  <button type="button" className={`btn sm ${needs.linked ? '' : 'primary'}`} onClick={() => { booth.setOpen(true); focusAsk() }}>Describe it</button>
                  <button type="button" className="btn sm" onClick={() => { setLeft('kit'); setLeftOpen(true) }}>Open the Kit</button>
                </div>
                {needs.linked > 0 && needs.estimate && <p className="faint" data-needs-estimate="">{estimateWords(needs.estimate)} in all. You see the list before anything is built.</p>}
                {needs.toRead.length > 0 && <details className="sn-toread"><summary>What is read ({needs.toRead.filter((s) => !s.not).length} of {needs.toRead.length})</summary><ul className="sn-list">{needs.toRead.map((s, i) => <li key={i}>{s.name}{s.not && <span className="faint"> Not read. {s.not}</span>}</li>)}</ul></details>}
              </div>
            )}
            {drawOn && (
              <div className="sv-hint" role="status" data-set-drawhint="">
                <b>{DRAW_KINDS.find((d) => d.kind === drawOn.kind)?.name}</b>
                <span>{drawOn.pts.length ? `${drawOn.pts.length} corners · double-click, or click the first corner, to close · Backspace takes the last one back` : 'Click each corner on the plan'}</span>
                <button type="button" className="btn sm ghost" onClick={() => setDraw(null)}>Cancel <kbd>Esc</kbd></button>
              </div>
            )}
            {calOn && <ScaleSteps points={calOn.length} onSet={setScale} onCancel={() => setCal(null)} />}
            {keysOpen && (
              <div className="sv-hints pt-panel" role="note">
                {mode === 'orbit'
                  ? <><span>Drag to turn the view · Click an item, then drag it to move it</span><span>Wheel zoom · Right-drag pan</span></>
                  : <span>Drag to move · Wheel zoom · Right-drag pan</span>}
                <span><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> {mode === 'orbit' ? 'to move around' : 'to slide the view'} · <kbd>Shift</kbd> faster</span>
                <span><kbd>F</kbd> frame · <kbd>G</kbd> move · <kbd>E</kbd> turn · <kbd>R</kbd> size · <kbd>K</kbd> draw corners · <kbd>P</kbd> pin · <kbd>/</kbd> ask · <kbd>Esc</kbd> deselect</span>
              </div>
            )}
            {shotsUi.overlay}
            <div className="sr-live sr-only" role="status" aria-live="polite">{announce}{built ? ` · ${counts.errors} errors, ${counts.warnings} warnings` : ''}</div>
          </div>
          <ChecksDock open={dockOpen} issues={built?.issues ?? []} selected={selected} shown={issue}
            onToggle={() => setDockChoice(!dockOpen)}
            onShow={showIssue} onFix={(i) => void fix(i)}
            onAsk={(i) => { booth.setOpen(true); agent.ask({ words: `Fix this without moving anything pinned: ${i.msg}`, scope: [...new Set([i.id, ...(i.ids ?? [])])].filter((id) => set.items[id]), issues: [i] }) }} />
        </main>

        <Booth state={booth} earned count={agent.run?.phase === 'review' ? 1 : 0}
          footer={<AskBox agent={agent} set={set} selected={selected} issues={built?.issues ?? []} onDeselect={(id) => setSelected((s) => s.filter((x) => x !== id))} />}>
          {/* One pane at a time (the owner's cleaner room, 2026-12-20): the Producer's round while it runs or waits for
              review, else the shot, else the clicked item, else the set. */}
          <NeedsCard set={set} needs={needs} onList={() => { setLeft('needs'); setLeftOpen(true) }} />
          {agentBusy ? <SetAgentCards agent={agent} set={set} onFrame={(ids) => { setSelected(ids); frame(ids) }} />
            : <>
              {/* the shot picked comes first, so a note never pushes its fields below the fold (#561) */}
              {shotsUi.inspector}
              <SetAgentCards agent={agent} set={set} onFrame={(ids) => { setSelected(ids); frame(ids) }} />
              {!shotsUi.inspector && (engine && <Inspector set={set} ids={selected} built={built} schemaOf={(k) => engine.schemaOf(k)} actions={inspector} />)}
              {!selected.length && !shotsUi.inspector && <AutoPinSetting on={autoPin} participantId={ui.me?.participantId} />}
            </>}
        </Booth>
      </div>
    </div>,
    document.body,
  )
}

/** The person's auto-pin setting (owner O7: on by default, per person). */
function AutoPinSetting({ on, participantId }: { on: boolean; participantId?: string }) {
  const { ui } = useServices()
  return (
    <label className="si-autopin">
      <button type="button" role="switch" aria-checked={on} className={`si-switch ${on ? 'on' : ''}`} aria-label="Pin what I move"
        onClick={() => ui.update((u) => {
          const k = boothKey(participantId)
          const next = { ...u.setAutoPin }
          if (on) next[k] = 'off'
          else delete next[k]
          u.setAutoPin = next
        })}><i /></button>
      <span>Pin what I move, so the Producer won’t move it</span>
    </label>
  )
}
