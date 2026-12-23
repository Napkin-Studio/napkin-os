// The Set nodes on the canvas (features/set-node.clan; like campaign/ArtDirectorLayer.tsx): each set's card over its
// element, positioned and scaled with the view, and the room of the one that is open (set/sheet.ts). Double-click a
// card, its Open, or Enter on a selected one opens the room. Behind flags.set (default off): off, nothing draws.

import { lazy, Suspense, useEffect, useRef, useSyncExternalStore } from 'react'
import { useConfig, useDoc, useServices } from '../app/context'
import type { CanvasAdapter } from '../canvas/core/canvasAdapter'
import { setOfElement } from './card'
import { setOn } from './flag'
import { setOf, setsOf } from './model'
import { SetBoundary } from './SetBoundary'
import { SetCard } from './SetCard'
import { setSheet } from './sheet'
import './set.css'

// The room is its own chunk: the canvas loads without it until a set opens.
const SetRoom = lazy(() => import('./SetRoom').then((m) => ({ default: m.SetRoom })))

export function SetLayer({ canvas, tick }: { canvas: CanvasAdapter; tick: number }) {
  const doc = useDoc()
  const services = useServices()
  const { config } = useConfig()
  void tick
  const on = setOn(config)
  const open = useSyncExternalStore(setSheet.subscribe, setSheet.open)
  useSyncExternalStore(setSheet.subscribe, () => (open ? setSheet.workspace(open) : null))
  const root = useRef<HTMLDivElement>(null)
  const view = canvas.view()
  const cards = on ? canvas.elements().filter((e) => { const id = setOfElement(e); return !!id && !!setsOf(doc)[id] }) : []

  // Double-click a card, or Enter on a selected one, opens its room.
  useEffect(() => {
    const host = root.current?.parentElement
    if (!host || !on) return
    const at = (cx: number, cy: number) => {
      const p = canvas.viewportToScene({ x: cx, y: cy }, canvas.view())
      return canvas.elements().filter((e) => setOfElement(e) && p.x >= e.x && p.y >= e.y && p.x <= e.x + e.width && p.y <= e.y + e.height).at(-1)
    }
    const onDbl = (e: MouseEvent) => {
      const el = at(e.clientX, e.clientY)
      const id = setOfElement(el)
      if (!id || !setOf(services.doc.get(), id)) return
      e.preventDefault()
      e.stopPropagation()
      setSheet.openRoom(id)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.metaKey || e.ctrlKey || e.altKey || setSheet.open()) return
      const t = e.target as HTMLElement | null
      if (t?.closest?.('input, textarea, select, button, [contenteditable="true"]')) return
      const sel = canvas.view().selectedIds
      if (sel.length !== 1) return
      const id = setOfElement(canvas.elements().find((x) => x.id === sel[0]))
      if (!id || !setOf(services.doc.get(), id)) return
      e.preventDefault()
      setSheet.openRoom(id)
    }
    host.addEventListener('dblclick', onDbl, true)
    window.addEventListener('keydown', onKey)
    return () => {
      host.removeEventListener('dblclick', onDbl, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [canvas, services, on])

  if (!on) return null
  const moving = canvas.dragOffset?.() ?? null
  const openSet = open ? setOf(doc, open) : undefined
  return (
    <div ref={root} className="set-layer">
      {cards.map((el) => {
        const id = setOfElement(el)!
        const set = setsOf(doc)[id]!
        const off = moving?.ids.has(el.id) ? moving : null
        const left = (el.x + (off?.dx ?? 0) + view.scrollX) * view.zoom
        const top = (el.y + (off?.dy ?? 0) + view.scrollY) * view.zoom
        return (
          <div key={el.id} className="setcard-box" data-set={id} style={{ left, top, width: el.width, height: el.height, transform: `scale(${view.zoom})` }}>
            <SetCard doc={doc} set={set} workspace={setSheet.workspace(id)} selected={view.selectedIds.includes(el.id)} onOpen={() => setSheet.openRoom(id)} />
          </div>
        )
      })}
      {openSet && (
        <SetBoundary key={`b-${openSet.id}`} report={(e) => services.relay.log(e)} onBack={() => setSheet.close()}>
          <Suspense fallback={<div className="ov setroom" role="dialog" aria-label={`${openSet.name}: opening`} aria-busy="true" />}>
            <SetRoom key={openSet.id} set={openSet} onClose={() => setSheet.close()} />
          </Suspense>
        </SetBoundary>
      )}
    </div>
  )
}
