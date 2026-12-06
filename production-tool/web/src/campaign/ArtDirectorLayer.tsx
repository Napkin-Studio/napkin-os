// The Art Director nodes on the canvas (features/art-director.clan, round 2): each format set's card over
// its element, positioned and scaled with the view like the node cards, and the Art Director screen of the
// one that is open. A project made before round 2 has its set inside a Campaign board (a frame of purpose
// formats); it opens as the card at the board's place, and the board goes (the sizes are untouched).

import { useEffect, useRef, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { ImageEditor } from '../stages/ImageEditor'
import { useDoc, useServices } from '../app/context'
import type { CanvasAdapter } from '../canvas/core/canvasAdapter'
import { systemUpdate } from '../doc/store'
import { boardCounts } from './boardWords'
import { sizesOf, staleSizes } from './make'
import { campaignSheet } from './sheet'
import { masterLabel } from './master'
import { oldBoardOf, setElements, tagOf } from './artDirector'
import { ArtDirectorCard } from './ArtDirectorCard'
import { cardSize } from './card'
import { ArtDirectorScreen } from './ArtDirectorScreen'
import { ArtDirectorBoundary } from './ArtDirectorBoundary'
import './campaign.css'

export function ArtDirectorLayer({ canvas, tick }: { canvas: CanvasAdapter; tick: number }) {
  const doc = useDoc()
  const services = useServices()
  void tick
  const view = canvas.view()
  const els = canvas.elements()
  const cards = setElements(els, doc)
  const open = useSyncExternalStore(campaignSheet.subscribe, campaignSheet.director)
  const editing = useSyncExternalStore(campaignSheet.subscribe, campaignSheet.editing)
  const root = useRef<HTMLDivElement>(null)

  // Round-1 boards become cards, once, where the board stood; the set and its sizes stay as they are.
  const olds = cards.map((el) => ({ el, old: oldBoardOf(el, els, doc) })).filter((x) => x.old)
  const oldKey = olds.map((x) => x.el.id).join(',')
  useEffect(() => {
    if (!olds.length) return
    canvas.transact((all) => all.map((e) => {
      const hit = olds.find((x) => x.el.id === e.id)
      if (hit) {
        const size = cardSize(sizesOf(services.doc.get(), tagOf(e)!.id!))
        return canvas.patch(e, { frameId: null, x: hit.old!.frame.x, y: hit.old!.frame.y, width: size.w, height: size.h })
      }
      const frame = olds.find((x) => x.old!.frame.id === e.id)
      if (frame) {
        return canvas.patch(e, { isDeleted: true })
      }
      return e
    }), { undoable: false })
    const boardIds = olds.map((x) => x.old!.boardId).filter((id): id is string => !!id)
    if (boardIds.length) void systemUpdate(services.doc, (x) => { for (const id of boardIds) delete x.boards[id] }, `turn ${boardIds.length} Campaign ${boardIds.length === 1 ? 'board' : 'boards'} into Art Director nodes`)
    // oldKey stands for the boards found; the transact reads the rest fresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [oldKey, canvas, services])

  // A card's element keeps the card's size as sizes come and go (a new length, a new format).
  const sizeKey = cards.map((el) => `${el.id}:${sizesOf(doc, tagOf(el)!.id!).length}`).join(',')
  useEffect(() => {
    const wrong = cards.filter((el) => !oldBoardOf(el, els, doc)).map((el) => ({ el, want: cardSize(sizesOf(doc, tagOf(el)!.id!)) }))
      .filter(({ el, want }) => Math.abs(el.width - want.w) >= 1 || Math.abs(el.height - want.h) >= 1)
    if (!wrong.length) return
    canvas.transact((all) => all.map((e) => {
      const w = wrong.find((x) => x.el.id === e.id)
      return w ? canvas.patch(e, { width: w.want.w, height: w.want.h }) : e
    }), { undoable: false })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sizeKey, canvas])

  // Double-click a card, or Enter on a selected one, opens its Art Director screen.
  useEffect(() => {
    const host = root.current?.parentElement
    if (!host) return
    const at = (cx: number, cy: number) => {
      const p = canvas.viewportToScene({ x: cx, y: cy }, canvas.view())
      return setElements(canvas.elements(), services.doc.get()).filter((e) => p.x >= e.x && p.y >= e.y && p.x <= e.x + e.width && p.y <= e.y + e.height).at(-1)
    }
    const onDbl = (e: MouseEvent) => {
      const el = at(e.clientX, e.clientY)
      if (!el) return
      e.preventDefault()
      e.stopPropagation()
      campaignSheet.openDirector(tagOf(el)!.id!)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.metaKey || e.ctrlKey || e.altKey || campaignSheet.director()) return
      const t = e.target as HTMLElement | null
      if (t?.closest?.('input, textarea, select, button, [contenteditable="true"]')) return
      const sel = canvas.view().selectedIds
      if (sel.length !== 1) return
      const el = setElements(canvas.elements(), services.doc.get()).find((x) => x.id === sel[0])
      if (!el) return
      e.preventDefault()
      campaignSheet.openDirector(tagOf(el)!.id!)
    }
    host.addEventListener('dblclick', onDbl, true)
    window.addEventListener('keydown', onKey)
    return () => {
      host.removeEventListener('dblclick', onDbl, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [canvas, services])

  const moving = canvas.dragOffset?.() ?? null
  const openSet = open ? doc.format_sets?.[open] : undefined
  return (
    <div ref={root} className="campaign-layer">
      {cards.map((el) => {
        const id = tagOf(el)!.id!
        const sizes = sizesOf(doc, id)
        const off = moving?.ids.has(el.id) ? moving : null
        const left = (el.x + (off?.dx ?? 0) + view.scrollX) * view.zoom
        const top = (el.y + (off?.dy ?? 0) + view.scrollY) * view.zoom
        const failed = (z: (typeof sizes)[number]) => !!z.job_id && (services.runner.liveInfo(z.job_id)?.state ?? doc.jobs[z.job_id]?.state) === 'failed'
        return (
          <div key={el.id} className="adc-box" data-set={id} style={{ left, top, width: el.width, height: el.height, transform: `scale(${view.zoom})` }}>
            <ArtDirectorCard title={masterLabel(doc, doc.format_sets[id]!.master)} sizes={sizes} counts={boardCounts(sizes, failed)}
              stale={staleSizes(doc, els, id).length} selected={view.selectedIds.includes(el.id)} onOpen={() => { void services.relay.log({ level: 'info', message: `Art Director: Open clicked on ${id} (set in document: ${!!doc.format_sets?.[id]}, sizes ${sizes.length})`, browser: navigator.userAgent.slice(0, 300) }).catch(() => undefined); campaignSheet.openDirector(id) }} />
          </div>
        )
      })}
      {/* One at a time: the screen, or a size of it in the image editor (slice B; the screen's keys and Escape would
          fight the editor's). Back from the editor opens the screen again on the size you were on. */}
      {openSet && !(editing && doc.sizes?.[editing]?.set_id === openSet.id) && (
        <ArtDirectorBoundary key={`b-${openSet.id}`} what="screen" report={(e) => services.relay.log(e)} onBack={() => campaignSheet.closeDirector()}>
          <ArtDirectorScreen key={openSet.id} set={openSet} canvas={canvas} title={masterLabel(doc, openSet.master)} startAt={campaignSheet.focus() ?? undefined}
            onClose={() => campaignSheet.closeDirector()} />
        </ArtDirectorBoundary>
      )}
      {openSet && editing && doc.sizes?.[editing]?.set_id === openSet.id && createPortal(
        <div className="ad-editor" onPointerDown={(e) => e.stopPropagation()}>
          <ArtDirectorBoundary what="image editor" report={(e) => services.relay.log(e)} onBack={() => campaignSheet.editSize(null)}>
          <ImageEditor key="size-editor" target={{ kind: 'size', sizeId: editing }} onBack={() => campaignSheet.editSize(null)}
            onTarget={(t) => { if (t.kind === 'size') campaignSheet.editSize(t.sizeId) }} onCanvas={() => campaignSheet.closeDirector()} />
          </ArtDirectorBoundary>
        </div>,
        document.body,
      )}
    </div>
  )
}
