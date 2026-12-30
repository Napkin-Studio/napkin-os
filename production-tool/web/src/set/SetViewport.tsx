// The viewport (ui-spec §2): the engine's view on a canvas, and one SVG layer over it for labels, the drag's
// measurements and the snap line (overlays are one layer, never DOM per label; ui-spec §13b). Direct manipulation:
// the Select and Move tools drag items on the ground (snapped to 0.5 m, Ctrl/Cmd holds the snap off, Shift locks the
// axis), Rotate turns the first selected item in 15° steps, Size drags its width and depth. Release writes ONE step
// (with its auto-pin). Wheel zooms to the cursor; right or middle drag pans (and a left drag on the empty ground).
// A drag on nothing with the Select tool (or Shift) draws a box: what it holds is selected (Shift adds).
// Orbit (3D): the same tools and the same writes, on what is already selected: the set fills the view there, so a drag
// that starts on anything else turns the camera like one on the empty ground, and a click selects (#534). The selection
// is outlined in the overlay, and the selected item's handle (a ring on the ground) takes a drag.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { Built, BuiltItem, SetEngine, SetIssue, SetView, ViewMode, ViewState } from './engine'
import { dragOffset, gapWords, laneOf, moveWords, nearestGaps, snap, snapAngle } from './measure'
import { KIT_TYPE, kitDrag } from './kitDrag'
import { handleOf } from './orbitMath'
import { corners } from './planView'
import { fmt, isPinned, itemName, namedInView, toPlan, type SetEntity, type SetItem, type Vec2 } from './model'
import { useBlobUrl } from '../ui/hooks'
import { onUnderlay, type SetUnderlay } from './underlay'
import { cornersOf, moveCorner, snapPt, type Drawing } from './corners'

export type Tool = 'select' | 'move' | 'rotate' | 'size'

export interface ViewportActions {
  select(ids: string[], how: 'only' | 'toggle'): void
  /** Write a drag's result for each item (at, points or zone): one step, with the `at` auto-pin. */
  place(per: Record<string, Partial<SetItem>>): void
  turn(id: string, yaw: number): void
  resize(id: string, fields: Record<string, number>): void
  /** A Kit tile dropped on the ground: a new item of that kind there. */
  drop?(kind: string, at: Vec2): void
  /** The drawing under the plan dragged to a new place (its middle): one step. */
  underlayMove?(at: Vec2): void
  /** A point clicked on the ground while the scale is being set. */
  calPoint?(g: Vec2): void
  /** Draw corners (features/set-kit-more.clan): a corner clicked (snapped), `near` when it is on the first corner. */
  drawClick?(g: Vec2, near: boolean): void
  /** A double-click while drawing: close the shape. */
  drawClose?(): void
}

interface Drag {
  kind: 'move' | 'rotate' | 'size' | 'pan' | 'orbit' | 'box' | 'underlay' | 'corner'
  /** A corner knob's drag: which corner of the selected outline or zone. */
  corner?: number
  x0: number
  y0: number
  g0: Vec2 | null
  ids: string[]
  started: boolean
  button: number
  /** A press on nothing: a click (no drag) clears the selection; a drag only moves the camera. */
  clear?: boolean
  /** A press on an item that a drag does not take (Orbit, not selected yet): a click selects it. */
  hit?: string
  /** A box select adds to the selection (Shift). */
  add?: boolean
}

const LABEL_MAX = 60

/** A picture from this browser's blob store, decoded for the canvas; null until it is, or when it cannot be. */
function usePicture(sha: string | undefined): HTMLImageElement | null {
  const url = useBlobUrl(sha)
  const [got, setGot] = useState<{ url: string; img: HTMLImageElement } | null>(null)
  useEffect(() => {
    if (!url || typeof Image === 'undefined') return
    let alive = true
    const img = new Image()
    img.onload = () => { if (alive) setGot({ url, img }) }
    img.src = url
    return () => { alive = false }
  }, [url])
  return got && got.url === url ? got.img : null
}

export function SetViewport({ engine, set, built, state, tool, frameReq, onView, actions, onReady, underlay, cal, draw }: {
  engine: SetEngine
  set: SetEntity
  built: Built | null
  state: Omit<ViewState, 'ghost'>
  tool: Tool
  /** Bump to frame: the ids, or null for the whole site. */
  frameReq: { n: number; ids: string[] | null }
  onView(v: SetView | null): void
  actions: ViewportActions
  onReady?(): void
  /** The drawing under the plan and its picture's hash (features/set-underlay.clan); drawn in Plan only. */
  underlay?: { u: SetUnderlay; asset: string } | null
  /** The scale is being set: a click on the plan gives a point (the points so far are marked). */
  cal?: readonly Vec2[] | null
  /** Corners being drawn on the plan (the Draw tool): the corners so far, and the rubber band to the pointer. */
  draw?: Drawing | null
}) {
  const wrap = useRef<HTMLDivElement>(null)
  const [canvasEl, setCanvasEl] = useState<HTMLCanvasElement | null>(null)
  const [size, setSize] = useState({ w: 800, h: 500 })
  const [ghost, setGhost] = useState<Map<string, Partial<SetItem>> | null>(null)
  const [tag, setTag] = useState<{ x: number; y: number; text: string } | null>(null)
  const [dropping, setDropping] = useState<{ kind: string; at: Vec2 } | null>(null)
  const [band, setBand] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const [lost, setLost] = useState(false)
  const [ghostU, setGhostU] = useState<SetUnderlay | null>(null)
  const [hoverG, setHoverG] = useState<Vec2 | null>(null)
  const picture = usePicture(underlay?.asset)
  const drag = useRef<Drag | null>(null)
  const plan = useMemo(() => toPlan(set), [set])
  const lane = laneOf(set.site)

  // One view per mount (per-instance engine state: the card's preview has its own). The canvas is keyed by the mode:
  // a 2D canvas never becomes a WebGL one, so Plan and Orbit each get their own canvas and view.
  const mode = state.mode
  // (Until the new canvas mounts, the old one still carries the old mode: no view is made on it.)
  const view = useMemo(() => (canvasEl && canvasEl.dataset.mode === mode ? engine.view(canvasEl, mode) : null), [engine, canvasEl, mode])
  useEffect(() => {
    onView(view)
    if (import.meta.env.DEV) (window as unknown as { __setView?: SetView | null }).__setView = view   // the e2e's handle on the view
    // The browser can close a 3D canvas (too many open, the graphics driver restarted): say so instead of a blank view.
    const gone = () => setLost(true)
    canvasEl?.addEventListener('webglcontextlost', gone)
    return () => { canvasEl?.removeEventListener('webglcontextlost', gone); view?.dispose(); onView(null) }
    // onView is the room's setter; the view lives as long as the engine and the canvas.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view])
  const noop = useCallback(() => () => {}, [])
  const camera = useSyncExternalStore(view?.subscribe ?? noop, () => view?.version() ?? 0)

  // A view that cannot draw goes to the boundary round it (set/SetBoundary.tsx ViewBoundary): a message and a way back.
  const problem = lost ? 'The browser closed the 3D view' : view?.problem?.() ?? null
  if (problem) throw new Error(problem)

  useLayoutEffect(() => {
    const el = wrap.current
    if (!el) return
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight })
    measure()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    ro?.observe(el)
    return () => ro?.disconnect()
  }, [])
  useLayoutEffect(() => { view?.resize(size.w, size.h) }, [view, size.w, size.h])

  // Frame on open (the whole site) and on request (F, Home, Show, a double-click).
  const framed = useRef<SetView | null>(null)
  useEffect(() => {
    if (!view || !built || framed.current === view) return
    framed.current = view
    // a new view (opening, or Plan ⇄ Orbit) frames the selection, else the whole site
    view.frame(state.selected.length ? state.selected : null, set.site, built)
    onReady?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, built])
  useEffect(() => {
    if (!view || !built || !frameReq.n) return
    view.frame(frameReq.ids, set.site, built)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frameReq.n])

  // The drawing under the plan as this frame draws it (a drag in progress moves it before it is written): Plan only.
  const under = useMemo(() => (mode === 'plan' && picture && underlay && !underlay.u.hidden ? { image: picture, u: ghostU ?? underlay.u } : null), [mode, picture, underlay, ghostU])

  // Rendering is on demand: when the plan, the build or the room's state changes.
  useEffect(() => {
    if (!built || !view) return
    view.draw(plan, built, { ...state, ghost, underlay: under })
  }, [view, plan, built, state, ghost, under])

  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvasEl!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  const onPointerDown = (e: React.PointerEvent) => {
    const v = view
    if (!v || !built) return
    const p = local(e)
    const g = v.ground(p.x, p.y)
    ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
    // right drag pans; middle drag pans the plan and turns Orbit around the site
    if (e.button === 1 || e.button === 2) { drag.current = { kind: e.button === 1 && mode === 'orbit' ? 'orbit' : 'pan', x0: p.x, y0: p.y, g0: g, ids: [], started: false, button: e.button }; return }
    // Setting the drawing's scale: a click is a point of the known length, on an item or not.
    if (cal && mode === 'plan') { if (g) actions.calPoint?.(g); return }
    // Drawing corners: a click is a corner (on the first corner, with three or more, it closes the shape).
    if (draw && mode === 'plan') {
      if (!g) return
      const first = draw.pts[0], fs = first ? v.screen(first[0], first[1]) : null
      actions.drawClick?.(snapPt(g, e.ctrlKey || e.metaKey), !!fs && Math.hypot(fs.x - p.x, fs.y - p.y) <= 9)
      return
    }
    // A corner knob of the one selected outline or drawn area (Plan): its drag moves that corner.
    if (mode === 'plan' && state.selected.length === 1 && tool !== 'rotate') {
      const id = state.selected[0]!, P = cornersOf(set.items[id])
      const k = P ? P.findIndex(([x, z]) => { const q = v.screen(x, z); return !!q && Math.hypot(q.x - p.x, q.y - p.y) <= 7 }) : -1
      if (k >= 0) { drag.current = { kind: 'corner', x0: p.x, y0: p.y, g0: g, ids: [id], started: false, button: 0, corner: k }; return }
    }
    const hit = v.pick(p.x, p.y)
    const multi = e.shiftKey || e.metaKey || e.ctrlKey
    // The drawing under the plan, not locked: a drag that starts on it and on no item moves it (a click still clears).
    if (!hit && !multi && under && !under.u.locked && g && onUnderlay(under.u, g)) {
      drag.current = { kind: 'underlay', x0: p.x, y0: p.y, g0: g, ids: [], started: false, button: 0, clear: true }
      return
    }
    if (!hit || (mode === 'orbit' && !multi && !state.selected.includes(hit))) {
      // on nothing: the Select tool (or Shift) draws a box to select; the others move the camera
      const box = tool === 'select' || e.shiftKey
      drag.current = { kind: box ? 'box' : mode === 'orbit' ? 'orbit' : 'pan', x0: p.x, y0: p.y, g0: g, ids: [], started: false, button: 0, clear: !hit && !e.shiftKey, add: e.shiftKey, ...(hit ? { hit } : {}) }
      return
    }
    let ids = state.selected.includes(hit) ? [...state.selected] : [hit]
    if (multi) { actions.select([hit], 'toggle'); ids = state.selected.includes(hit) ? state.selected.filter((x) => x !== hit) : [...state.selected, hit] }
    else if (!state.selected.includes(hit)) actions.select([hit], 'only')
    const kind = tool === 'rotate' ? 'rotate' : tool === 'size' ? 'size' : 'move'
    drag.current = { kind, x0: p.x, y0: p.y, g0: g, ids: kind === 'move' ? ids : [hit], started: false, button: 0 }
  }

  const onPointerMove = (e: React.PointerEvent) => {
    const v = view
    const d = drag.current
    if (!v || !built) return
    const p = local(e)
    if (draw && mode === 'plan' && !d) { const g = v.ground(p.x, p.y); setHoverG(g ? snapPt(g, e.ctrlKey || e.metaKey) : null); return }
    if (!d) return
    if (!d.started && Math.hypot(p.x - d.x0, p.y - d.y0) < 4) return
    d.started = true
    if (d.kind === 'pan') { v.pan(p.x - d.x0, p.y - d.y0); d.x0 = p.x; d.y0 = p.y; return }
    if (d.kind === 'orbit') { v.orbit(p.x - d.x0, p.y - d.y0); d.x0 = p.x; d.y0 = p.y; return }
    if (d.kind === 'box') { setBand({ x0: d.x0, y0: d.y0, x1: p.x, y1: p.y }); return }
    const g = v.ground(p.x, p.y)
    if (!g || !d.g0) return
    if (d.kind === 'underlay') {
      if (!underlay) return
      const dx = g[0] - d.g0[0], dz = g[1] - d.g0[1]
      setGhostU({ ...underlay.u, at: [underlay.u.at[0] + dx, underlay.u.at[1] + dz] })
      setTag({ x: p.x + 14, y: p.y + 14, text: moveWords(dx, dz).replace(/^Move/, 'Move the drawing') })
      return
    }
    const items = d.ids.map((id) => ({ id, it: set.items[id] })).filter((x): x is { id: string; it: SetItem } => !!x.it)
    if (d.kind === 'corner') {
      const { id, it } = items[0] ?? {}
      const q = snapPt(g, e.ctrlKey || e.metaKey), m = id && it ? moveCorner(it, d.corner ?? -1, q) : null
      if (id && m) { setGhost(new Map([[id, m]])); setTag({ x: p.x + 14, y: p.y + 14, text: `Corner ${fmt(q[0])}, ${fmt(q[1])} m` }) }
      return
    }
    if (d.kind === 'move') {
      const [dx, dz] = dragOffset(g[0] - d.g0[0], g[1] - d.g0[1], { snap: !(e.ctrlKey || e.metaKey), lock: e.shiftKey })
      const m = new Map<string, Partial<SetItem>>()
      for (const { id, it } of items) {
        if (it.at) m.set(id, { at: [it.at[0] + dx, it.at[1] + dz] })
        else if (Array.isArray(it.outline)) m.set(id, { outline: (it.outline as Vec2[]).map(([x, z]) => [x + dx, z + dz] as Vec2) })
        else if (it.points) m.set(id, { points: it.points.map(([x, z]) => [x + dx, z + dz] as Vec2) })
        else if ((it.zone as { at?: Vec2 } | undefined)?.at) { const z = it.zone as { at: Vec2 }; m.set(id, { zone: { ...z, at: [z.at[0] + dx, z.at[1] + dz] } }) }
      }
      setGhost(m)
      setTag({ x: p.x + 14, y: p.y + 14, text: moveWords(dx, dz) })
      return
    }
    const { id, it } = items[0] ?? {}
    if (!id || !it?.at) return
    if (d.kind === 'rotate') {
      const deg = (Math.atan2(g[0] - it.at[0], g[1] - it.at[1]) * 180) / Math.PI
      const yaw = snapAngle(deg, e.shiftKey)
      setGhost(new Map([[id, { yaw }]]))
      setTag({ x: p.x + 14, y: p.y + 14, text: `Turn ${yaw}°` })
      return
    }
    // size: the footprint's half sizes follow the pointer in the item's own frame
    const yaw = (n(it.yaw, 0) * Math.PI) / 180
    const dx = g[0] - it.at[0], dz = g[1] - it.at[1]
    const lx = dx * Math.cos(yaw) - dz * Math.sin(yaw), lz = dx * Math.sin(yaw) + dz * Math.cos(yaw)
    const step = e.ctrlKey || e.metaKey ? 0.1 : 0.5
    const fields: Record<string, number> = it.r !== undefined
      ? { r: Math.max(0.5, snap(Math.hypot(dx, dz), step)) }
      : it.span !== undefined ? { span: Math.max(1, snap(2 * Math.abs(lx), step)) }
        : { w: Math.max(0.5, snap(2 * Math.abs(lx), step)), d: Math.max(0.5, snap(2 * Math.abs(lz), step)) }
    setGhost(new Map([[id, fields]]))
    setTag({ x: p.x + 14, y: p.y + 14, text: Object.entries(fields).map(([k, val]) => `${k} ${fmt(val)} m`).join(' · ') })
  }

  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current
    drag.current = null
    ;(e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId)
    const g = ghost
    setGhost(null)
    setTag(null)
    if (d && !d.started && d.clear) actions.select([], 'only')
    if (d && !d.started && d.hit && e.type !== 'pointercancel') actions.select([d.hit], 'only')
    if (d?.kind === 'underlay') {
      const moved = ghostU
      setGhostU(null)
      if (d.started && moved && e.type !== 'pointercancel') actions.underlayMove?.(moved.at)
      return
    }
    if (d?.kind === 'box') {
      setBand(null)
      if (d.started && built && view) {
        const p = local(e), x0 = Math.min(d.x0, p.x), x1 = Math.max(d.x0, p.x), y0 = Math.min(d.y0, p.y), y1 = Math.max(d.y0, p.y)
        // an item is in the box when its middle is (plan and Orbit alike: where it is drawn)
        const inBox = [...built.items.values()].filter((b) => {
          if (state.hidden.has(b.id)) return false
          const c = centreOf(b), s = c && view.screen(c[0], c[1], b.h / 2)
          return !!s && s.x >= x0 && s.x <= x1 && s.y >= y0 && s.y <= y1
        }).map((b) => b.id)
        actions.select(d.add ? [...new Set([...state.selected, ...inBox])] : inBox, 'only')
      }
      return
    }
    if (!d?.started || !g?.size) return
    if (d.kind === 'move' || d.kind === 'corner') {
      // Items with a place move by `at`; a path, fence or zone by its points or area: all in one step. (A corner's
      // drag writes the outline or the zone's corners the same way.)
      actions.place(Object.fromEntries(g))
    } else if (d.kind === 'rotate') {
      const [id, x] = [...g][0]!
      if (typeof x.yaw === 'number') actions.turn(id, x.yaw)
    } else if (d.kind === 'size') {
      const [id, x] = [...g][0]!
      actions.resize(id, x as Record<string, number>)
    }
  }

  const onWheel = (e: React.WheelEvent) => {
    const v = view
    if (!v) return
    const p = local(e)
    v.zoom(Math.exp(-e.deltaY * 0.0015), p.x, p.y)
  }

  // A Kit tile dragged in: where it would land is outlined; the drop places it (snapped to 0.5 m).
  const dropPoint = (e: React.DragEvent): Vec2 | null => {
    const g = view?.ground(local(e).x, local(e).y)
    return g ? [snap(g[0], 0.5), snap(g[1], 0.5)] : null
  }
  const onDragOver = (e: React.DragEvent) => {
    if (!actions.drop || !e.dataTransfer.types.includes(KIT_TYPE)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    const at = dropPoint(e)
    const kind = kitDrag.kind
    setDropping(kind && at ? { kind, at } : null)
  }
  const onDrop = (e: React.DragEvent) => {
    const kind = e.dataTransfer.getData(KIT_TYPE) || kitDrag.kind
    setDropping(null)
    if (!actions.drop || !kind) return
    e.preventDefault()
    e.stopPropagation()
    const at = dropPoint(e)
    if (at) actions.drop(kind, at)
  }

  const onDoubleClick = (e: React.MouseEvent) => {
    const v = view
    if (draw && mode === 'plan') { actions.drawClose?.(); return }
    if (!v || !built) return
    const p = local(e)
    const hit = v.pick(p.x, p.y)
    if (hit) v.frame([hit], set.site, built)
  }

  // The overlay: labels (culled), the drag's live measurements, the shown issue's mark.
  const v = view
  const labels = useMemo(() => {
    if (!v || !built) return []
    const out: { id: string; x: number; y: number; name: string; facts: string; pinned: boolean; on: boolean; b: BuiltItem }[] = []
    for (const b of built.items.values()) {
      if (state.hidden.has(b.id) || b.group === 'paths') continue
      const it = set.items[b.id]
      // Dressing is named when selected, or when it is a single thing somebody named (model.namedInView).
      if (!state.selected.includes(b.id) && !namedInView(b.group, it)) continue
      const g = ghost?.get(b.id)
      const at = (g?.at as Vec2 | undefined) ?? centreOf(b)
      if (!at) continue
      const s = v.screen(at[0], at[1], b.h + 0.6)
      if (!s || s.x < -40 || s.y < -20 || s.x > size.w + 40 || s.y > size.h + 20) continue
      out.push({ id: b.id, x: s.x, y: s.y, name: itemName(b.id, it), facts: b.facts, pinned: isPinned(it), on: state.selected.includes(b.id), b })
    }
    // The selected first, then the biggest; a label that would cover one already placed is left out (the outliner
    // still names it). A label's box is estimated from its text: no DOM reads.
    const placed: { x: number; y: number; w: number }[] = []
    const kept = []
    for (const l of out.sort((a, c) => Number(c.on) - Number(a.on) || area(c.b) - area(a.b))) {
      const w = (l.name.length + l.facts.length) * 6.6 + 24
      if (!l.on && placed.some((p) => Math.abs(p.x - l.x) < (p.w + w) / 2 && Math.abs(p.y - l.y) < 22)) continue
      placed.push({ x: l.x, y: l.y, w })
      kept.push(l)
      if (kept.length >= LABEL_MAX) break
    }
    return kept
    // camera: the view moved (its version), read again
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v, built, set, state.hidden, state.selected, ghost, size, camera])

  const gaps = useMemo(() => {
    if (!ghost || !built || !v) return []
    const mine: BuiltItem[] = []
    for (const [id, g] of ghost) {
      const it = set.items[id]
      if (it && (g.at || g.w || g.d || g.yaw !== undefined)) mine.push(engine.outline({ ...it, ...g, id } as SetItem & { id: string }))
    }
    const others = [...built.items.values()].filter((b) => !ghost.has(b.id) && (b.group === 'structures' || b.group === 'rows' || b.group === 'dressing'))
    return nearestGaps(mine.flatMap((m) => m.foots), others, lane).map((gp) => {
      const a = v.screen(gp.a[0], gp.a[1]), b = v.screen(gp.b[0], gp.b[1])
      return a && b ? { ...gp, sa: a, sb: b } : null
    }).filter((x): x is NonNullable<typeof x> => !!x)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ghost, built, v, set, engine, lane, camera])

  const issueMark = state.issue && built && v ? markOf(state.issue, built, v) : null
  const dropShape = useMemo(() => {
    if (!dropping || !v) return ''
    const b = engine.outline({ ...engine.defaults(dropping.kind, dropping.at), id: '+' } as SetItem & { id: string })
    return b.foots.map((f) => (mode === 'orbit' ? boxPath(v, corners(f), Math.max(0.2, b.h)) : linePath(v, [...corners(f), corners(f)[0]!], 0))).join('')
      + (b.line ? linePath(v, b.line, 0.1) : '') + (b.poly ? linePath(v, [...b.poly, b.poly[0]!], 0.1) : '')
    // camera: the view moved
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dropping, v, engine, mode, camera])

  // The scale being set: the points clicked so far, and the line between them.
  const calMarks = useMemo(() => (cal && v && mode === 'plan' ? cal.map(([x, z]) => v.screen(x, z)).filter((q): q is { x: number; y: number } => !!q) : []),
    // camera: the view moved
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cal, v, mode, camera, size])

  // Drawing corners: the corners so far, the rubber band to the pointer, the shape it would close to. And the corner
  // knobs of the one selected outline or drawn area (Plan).
  const drawMarks = useMemo(() => {
    if (!v || mode !== 'plan') return null
    const S = (p: Vec2) => v.screen(p[0], p[1])
    if (draw) {
      const pts = draw.pts.map(S).filter((q): q is { x: number; y: number } => !!q)
      const band = hoverG ? S(hoverG) : null
      const line = [...pts, ...(band ? [band] : [])]
      const d = line.map((q, i) => `${i ? 'L' : 'M'}${q.x.toFixed(1)} ${q.y.toFixed(1)}`).join('')
      return { pts, d, fill: line.length >= 3 ? d + 'Z' : '', knobs: [] as { x: number; y: number }[] }
    }
    if (state.selected.length !== 1 || tool === 'rotate') return null
    const id = state.selected[0]!, it = set.items[id], g = ghost?.get(id)
    const P = cornersOf(it && g ? ({ ...it, ...g } as SetItem) : it)
    return P ? { pts: [], d: '', fill: '', knobs: P.map(S).filter((q): q is { x: number; y: number } => !!q) } : null
    // camera: the view moved
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v, mode, draw, hoverG, state.selected, set, ghost, tool, camera, size])

  // Orbit: the selection outlined (where a drag would put it), and the one selected item's handle for the tool.
  const marks = useMemo(() => {
    if (mode !== 'orbit' || !v || !built) return null
    const shape = (id: string) => {
      const b = built.items.get(id), it = set.items[id], g = ghost?.get(id)
      return b && it && g ? { ...b, ...engine.outline({ ...it, ...g, id } as SetItem & { id: string }), h: b.h } : b
    }
    let boxes = ''
    for (const id of state.selected) {
      const b = shape(id)
      if (!b || state.hidden.has(id)) continue
      for (const f of b.foots.slice(0, 80)) boxes += boxPath(v, corners(f), Math.max(0.2, b.h))
      if (b.line) boxes += linePath(v, b.line, 0.1)
      if (b.poly) boxes += linePath(v, [...b.poly, b.poly[0]!], 0.1)
    }
    let handle = '', knobs: { x: number; y: number }[] = []
    const one = state.selected.length === 1 ? shape(state.selected[0]!) : undefined
    const hd = tool !== 'select' ? handleOf(one) : null
    if (hd && one) {
      const ring: Vec2[] = Array.from({ length: 49 }, (_, i) => [hd.c[0] + hd.r * Math.cos((i / 48) * Math.PI * 2), hd.c[1] + hd.r * Math.sin((i / 48) * Math.PI * 2)])
      handle = linePath(v, ring, 0.05)
      const at = (a: number) => v.screen(hd.c[0] + hd.r * Math.sin(a), hd.c[1] + hd.r * Math.cos(a), 0.05)
      const yaw = ((Number(set.items[one.id]?.yaw) || 0) * Math.PI) / 180
      const pts = tool === 'move' ? [0, 1, 2, 3].map((k) => at((k * Math.PI) / 2)) : tool === 'rotate' ? [at(yaw)] : one.foots.length === 1 ? corners(one.foots[0]!).map(([x, z]) => v.screen(x, z, 0.05)) : []
      knobs = pts.filter((q): q is { x: number; y: number } => !!q)
    }
    return { boxes, handle, knobs }
    // camera: the view moved (its version), draw again
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, v, built, set, state.selected, state.hidden, ghost, tool, engine, camera, size])

  return (
    <div ref={wrap} className="sv" data-tool={draw && mode === 'plan' ? 'draw' : tool} data-set-cal={cal && mode === 'plan' ? '' : undefined} data-set-underlay={under ? under.u.ref : undefined} onDragOver={onDragOver} onDragLeave={() => setDropping(null)} onDrop={onDrop}>
      <canvas key={mode} ref={setCanvasEl} className="sv-canvas" role="application" tabIndex={0} data-mode={mode}
        aria-label={`The set "${set.name}", ${mode === 'orbit' ? 'in 3D: drag to turn around it' : 'seen from above'}. Select items in the Items panel; move them with the arrow keys. W, A, S and D move the view.`}
        style={{ width: size.w, height: size.h }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        onWheel={onWheel} onDoubleClick={onDoubleClick} onContextMenu={(e) => e.preventDefault()} data-set-viewport="" />
      <svg className="sv-over" width={size.w} height={size.h} aria-hidden="true">
        {dropShape && <path d={dropShape} className="sv-sel drop" data-set-drop="" />}
        {band && <rect x={Math.min(band.x0, band.x1)} y={Math.min(band.y0, band.y1)} width={Math.abs(band.x1 - band.x0)} height={Math.abs(band.y1 - band.y0)} className="sv-band" data-set-band="" />}
        {marks?.handle && <path d={marks.handle} className={`sv-handle ${tool}`} data-set-handle={tool} />}
        {marks?.knobs.map((k, i) => <rect key={i} x={k.x - 4} y={k.y - 4} width={8} height={8} rx={tool === 'rotate' ? 4 : 1} className="sv-knob" />)}
        {marks?.boxes && <path d={marks.boxes} className="sv-sel" data-set-outline="" />}
        {issueMark && <circle cx={issueMark.x} cy={issueMark.y} r={issueMark.r} className={`sv-mark ${state.issue!.level}`} />}
        {calMarks.length === 2 && <line x1={calMarks[0]!.x} y1={calMarks[0]!.y} x2={calMarks[1]!.x} y2={calMarks[1]!.y} className="sv-calline" />}
        {calMarks.map((q, i) => <circle key={i} cx={q.x} cy={q.y} r={5} className="sv-calpoint" data-set-calpoint="" />)}
        {drawMarks?.fill && <path d={drawMarks.fill} className="sv-drawfill" />}
        {drawMarks?.d && <path d={drawMarks.d} className="sv-drawline" data-set-drawline="" />}
        {drawMarks?.pts.map((q, i) => <circle key={i} cx={q.x} cy={q.y} r={i ? 4 : 6} className={`sv-drawpt ${i ? '' : 'first'}`} data-set-drawpt="" />)}
        {drawMarks?.knobs.map((q, i) => <circle key={i} cx={q.x} cy={q.y} r={5} className="sv-cknob" data-set-corner={i} />)}
        {gaps.map((g) => (
          <g key={g.to} className={`sv-gap ${g.short && g.m > 0 ? 'short' : ''}`}>
            <line x1={g.sa.x} y1={g.sa.y} x2={g.sb.x} y2={g.sb.y} />
            <text x={(g.sa.x + g.sb.x) / 2} y={(g.sa.y + g.sb.y) / 2 - 6}>{gapWords(g, lane)}</text>
          </g>
        ))}
      </svg>
      <div className="sv-labels" aria-hidden="true">
        {labels.map((l) => (
          <span key={l.id} className={`sv-label ${l.on ? 'on' : ''}`} style={{ transform: `translate(${Math.round(l.x)}px, ${Math.round(l.y)}px) translate(-50%, -50%)` }}>
            <b>{l.name}</b>{l.facts && <i className="pt-mono">{l.facts}</i>}{l.pinned && <svg width="10" height="10" viewBox="0 0 12 12"><path d="M4 1h4l-.6 3.4L9.5 6.5h-3V11L6 11.5 5.5 11V6.5h-3l2.1-2.1z" fill="currentColor" /></svg>}
          </span>
        ))}
      </div>
      {tag && <span className="sv-tag pt-mono" style={{ left: tag.x, top: tag.y }}>{tag.text}</span>}
    </div>
  )
}

const n = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d)
const area = (b: BuiltItem) => b.foots.reduce((s, f) => s + f.hw * f.hd, 0) + (b.area ?? 0) / 4

function centreOf(b: BuiltItem): Vec2 | null {
  if (b.foots.length) {
    const xs = b.foots.map((f) => f.cx), zs = b.foots.map((f) => f.cz)
    return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...zs) + Math.max(...zs)) / 2]
  }
  if (b.poly?.length) return [b.poly.reduce((s, p) => s + p[0], 0) / b.poly.length, b.poly.reduce((s, p) => s + p[1], 0) / b.poly.length]
  if (b.line?.length) return b.line[Math.floor(b.line.length / 2)]!
  return null
}

/** A footprint as a box from the ground to height h, as SVG path data in the view (edges behind the camera dropped). */
function boxPath(v: SetView, cs: Vec2[], h: number): string {
  const lo = cs.map(([x, z]) => v.screen(x, z, 0)), hi = cs.map(([x, z]) => v.screen(x, z, h))
  if ([...lo, ...hi].some((p) => !p)) return ''
  const P = (p: { x: number; y: number } | null) => `${p!.x.toFixed(1)} ${p!.y.toFixed(1)}`
  return `M${lo.map(P).join('L')}Z M${hi.map(P).join('L')}Z ${lo.map((p, i) => `M${P(p)}L${P(hi[i]!)}`).join(' ')} `
}
/** A line on the ground (at height y) as SVG path data; a point behind the camera breaks it. */
function linePath(v: SetView, pts: readonly Vec2[], y: number): string {
  let d = '', pen = false
  for (const [x, z] of pts) {
    const p = v.screen(x, z, y)
    if (!p) { pen = false; continue }
    d += `${pen ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`
    pen = true
  }
  return d ? d + ' ' : ''
}

function markOf(issue: SetIssue, built: Built, v: SetView): { x: number; y: number; r: number } | null {
  const pts = [issue.id, ...(issue.ids ?? [])].map((id) => built.items.get(id)).filter((b): b is BuiltItem => !!b).map(centreOf).filter((p): p is Vec2 => !!p)
  if (!pts.length) return null
  const c: Vec2 = [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length]
  const s = v.screen(c[0], c[1])
  if (!s) return null
  const far = Math.max(18, ...pts.map((p) => { const q = v.screen(p[0], p[1]); return q ? Math.hypot(q.x - s.x, q.y - s.y) + 24 : 0 }))
  return { x: s.x, y: s.y, r: far }
}

export type { ViewMode }
