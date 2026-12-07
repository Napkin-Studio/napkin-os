// The Layers panel (features/delayering.clan design.base.panel): one for every tool. The Image editor mounts it in its
// Booth with its own edit layers on top (text, masks, fills), and the Art Director will mount it for a master's layers.
// Rows run front first: a thumbnail, the name (double-click to rename), the kind, a lock and an eye; the background
// last, with "guessed" on its filled pixels ("Hidden areas are a guess"). Drag a row by its grip to reorder it (one
// rank, layers/model.ts moveTo). A click picks the layer (Shift or Cmd adds); a click held alone opens it in the Booth.
// With no picture layers the panel is the section and its heading round the tool's own rows, exactly as before.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useBlobUrl } from '../ui/hooks'
import { KIND_WORDS, type LayerKind } from './types'
import './layers.css'

export interface PanelLayer {
  id: string
  name: string
  kind: LayerKind
  asset: string
  visible: boolean
  locked: boolean
  guessed?: boolean
  /** Set as type: its words are type now, the lettering hidden. */
  asType?: boolean
}

/** How long a click waits for a second one (a rename) before it opens the layer alone. */
const OPEN_AFTER_MS = 260

export function LayersPanel({ layers = [], picked = [], top, className = 'bsec lyr-panel', title = 'Layers', hint = 'top is front', extra, onPick, onOpen, onVisible, onLock, onRename, onMove }: {
  /** The picture's layers, front first. */
  layers?: readonly PanelLayer[]
  picked?: readonly string[]
  /** The tool's own rows, above the picture's layers (the editor's edit layers). */
  top?: ReactNode
  className?: string
  /** The section's heading and its hint (the Art Director: "The master's layers", "Layers on this size"). */
  title?: string
  hint?: string
  /** A tool's own line under a row (the Art Director: what the layer does on every size, its actions). */
  extra?: (l: PanelLayer) => ReactNode
  onPick?: (id: string, add: boolean) => void
  onOpen?: (id: string) => void
  onVisible?: (id: string, visible: boolean) => void
  onLock?: (id: string, locked: boolean) => void
  onRename?: (id: string, name: string) => void
  /** Move a layer to `toFront`: its place in the front-first list without it. */
  onMove?: (id: string, toFront: number) => void
}) {
  const rows = useRef(new Map<string, HTMLDivElement>())
  const [drag, setDrag] = useState<{ id: string; to: number } | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])

  /** Where a drag at clientY puts the layer: the front-first place among the others. */
  const placeAt = (id: string, y: number) => {
    const others = layers.filter((l) => l.id !== id)
    let i = 0
    for (const l of others) {
      const r = rows.current.get(l.id)?.getBoundingClientRect()
      if (r && y > r.top + r.height / 2) i++
    }
    return Math.min(i, others.length)
  }

  return (
    <section className={className} aria-label="Layers">
      <h4>{title} {hint && <span className="r faint">{hint}</span>}</h4>
      {top}
      {layers.length > 0 && (
        <div className="lyr-list" role="list" aria-label="The picture's layers">
          {layers.map((l, i) => {
            const on = picked.includes(l.id)
            const before = drag && drag.id !== l.id && layers.filter((x) => x.id !== drag.id).indexOf(l) === drag.to
            const last = drag && drag.to === layers.length - 1 && i === layers.length - 1 && l.id !== drag.id
            return (
              <div key={l.id} role="listitem" ref={(el) => { if (el) rows.current.set(l.id, el); else rows.current.delete(l.id) }}
                className={`lyr-row ${on ? 'on' : ''} ${l.visible ? '' : 'off'} ${drag?.id === l.id ? 'lyr-dragging' : ''} ${before ? 'lyr-dropbefore' : ''} ${last ? 'lyr-dropafter' : ''}`}
                aria-current={on || undefined} data-layer={l.id}>
                {onMove && !l.locked && (
                  <span className="lyr-grip" role="button" tabIndex={-1} aria-label={`Drag ${l.name} to reorder`} title="Drag to reorder"
                    onPointerDown={(e) => {
                      if (e.button !== 0) return
                      e.preventDefault()
                      ;(e.currentTarget as Element).setPointerCapture?.(e.pointerId)
                      setDrag({ id: l.id, to: placeAt(l.id, e.clientY) })
                    }}
                    onPointerMove={(e) => { if (drag?.id === l.id) setDrag({ id: l.id, to: placeAt(l.id, e.clientY) }) }}
                    onPointerUp={(e) => {
                      if (drag?.id !== l.id) return
                      const to = placeAt(l.id, e.clientY)
                      setDrag(null)
                      if (to !== i) onMove(l.id, to) // its place among the others is its own index: no move
                    }}
                    onPointerCancel={() => setDrag(null)}>⋮⋮</span>
                )}
                {renaming !== l.id && (
                  <button type="button" className="lyr-pick" aria-label={`Pick ${l.name}`} aria-pressed={on}
                    onClick={(e) => {
                      const add = e.shiftKey || e.metaKey || e.ctrlKey
                      onPick?.(l.id, add)
                      if (timer.current) clearTimeout(timer.current)
                      if (!add && onOpen) timer.current = setTimeout(() => { timer.current = null; onOpen(l.id) }, OPEN_AFTER_MS)
                    }}
                    onDoubleClick={() => {
                      if (timer.current) { clearTimeout(timer.current); timer.current = null }
                      if (onRename) setRenaming(l.id)
                    }} />
                )}
                <Thumb sha={l.asset} />
                <span className="lyr-name">
                  {renaming === l.id ? (
                    <input className="lyr-rename" aria-label={`Rename ${l.name}`} defaultValue={l.name} maxLength={200} autoFocus
                      onFocus={(e) => e.currentTarget.select()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur()
                        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); e.currentTarget.value = l.name; e.currentTarget.blur() }
                      }}
                      onBlur={(e) => {
                        const name = e.currentTarget.value.trim()
                        setRenaming(null)
                        if (name && name !== l.name) onRename?.(l.id, name)
                      }} />
                  ) : <span className="lyr-nm">{l.name}</span>}
                  <span className="lyr-sub">
                    <span className={`lyr-kind lyr-k-${l.kind}`}>{KIND_WORDS[l.kind]}</span>
                    {l.guessed && <span className="lyr-guess" title="Hidden areas are a guess">guessed</span>}
                    {l.asType && <span className="lyr-guess">set as type</span>}
                  </span>
                </span>
                {onLock && (
                  <button type="button" className={`lyr-lockbtn ${l.locked ? 'on' : ''}`} aria-label={`${l.locked ? 'Unlock' : 'Lock'} ${l.name}`} aria-pressed={l.locked}
                    title={l.locked ? 'Locked: clicks on the picture pass it' : 'Lock it in place'} onClick={() => onLock(l.id, !l.locked)}><LockIcon open={!l.locked} /></button>
                )}
                {onVisible && (
                  <button type="button" className="lyr-eye" aria-label={`${l.visible ? 'Hide' : 'Show'} ${l.name}`} aria-pressed={!l.visible}
                    onClick={() => onVisible(l.id, !l.visible)}><EyeIcon hidden={!l.visible} /></button>
                )}
                {extra && <div className="lyr-extra">{extra(l)}</div>}
              </div>
            )
          })}
          {layers.some((l) => l.guessed) && <p className="lyr-note faint">Hidden areas are a guess: what was behind a layer was filled in by the model.</p>}
        </div>
      )}
    </section>
  )
}

function Thumb({ sha }: { sha: string }) {
  const url = useBlobUrl(sha)
  return <span className="lyr-thumb">{url && <img src={url} alt="" draggable={false} />}</span>
}

const EyeIcon = ({ hidden }: { hidden: boolean }) => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M1.5 8 C3.5 4.5 12.5 4.5 14.5 8 C12.5 11.5 3.5 11.5 1.5 8 Z" fill="none" stroke="currentColor" strokeWidth="1.3" />
    {hidden ? <path d="M2.5 13.5 L13.5 2.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" /> : <circle cx="8" cy="8" r="2" fill="currentColor" />}
  </svg>
)

const LockIcon = ({ open }: { open: boolean }) => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    <rect x="2.5" y="6" width="9" height="6.5" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.2" />
    <path d={open ? 'M4.5 6 V4.3 a2.5 2.5 0 0 1 4.8 -1' : 'M4.5 6 V4.3 a2.5 2.5 0 0 1 5 0 V6'} fill="none" stroke="currentColor" strokeWidth="1.2" />
  </svg>
)
