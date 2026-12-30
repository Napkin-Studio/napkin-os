// The send tray (features/art-director.clan; moved out of the Campaign board): what a paid size job
// will make, beside the picture it is for, never with a price. One size: that size's picture on the Art
// Director screen; several (Update sizes, Export at full size): the screen itself.

import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { placeBeside } from '../lib/place'
import { onScreen } from './pick'

/** What a send tray lists: who makes it, each size with its method and model (never a price), Send. */
export interface TrayOpen {
  who: 'wren' | 'rhea'
  title: string
  /** `paid`: this row costs (the person may untick it; QA 2026-11-17: paid board trays could not untick a row). */
  rows: { id: string; name: string; words: string; paid?: boolean }[]
  note?: string
  /** Sends the rows still ticked. */
  send(ids: string[]): Promise<void>
}

/**
 * The tray sits beside the picture it is for (placeBeside: at the picture's edge, right then left), on the
 * page like the tile's bar, so it is a fixed size at any zoom and never in a corner of the group. One
 * size: that tile's picture; several (Update sizes, Export at full size): the board itself.
 */
export function SendTray({ tray, setId, onClose }: { tray: TrayOpen; setId: string; onClose(): void }) {
  const [busy, setBusy] = useState(false)
  const [off, setOff] = useState<string[]>([])
  const ticked = tray.rows.filter((r) => !off.includes(r.id)).map((r) => r.id)
  const many = tray.rows.length > 1
  const panel = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = panel.current
    if (!el) return
    const one = tray.rows.length === 1 ? tray.rows[0]!.id : null
    // The Art Director screen is where the person is looking: the size's picture there, else the screen, else the card.
    const anchor = (one && document.querySelector(`.artdir [data-size="${CSS.escape(one)}"] .cb-pic`)) || document.querySelector('.artdir-stage') || document.querySelector(`[data-set="${CSS.escape(setId)}"]`)
    const a = anchor?.getBoundingClientRect()
    if (!a) return
    const view = { w: window.innerWidth, h: window.innerHeight }
    if (!onScreen(a, view)) { onClose(); return }
    const p = placeBeside(a, { w: el.offsetWidth, h: el.offsetHeight }, view)
    // Placed on the element itself after every render (the board moves with the canvas's view).
    el.style.left = `${p.left}px`
    el.style.top = `${p.top}px`
    el.style.visibility = 'visible'
  })
  return createPortal(
    <div ref={panel} className="cb-tray pt-panel" role="dialog" aria-label={tray.title} style={{ left: 0, top: 0, visibility: 'hidden' }} onPointerDown={(e) => e.stopPropagation()}>
      <div className="cb-trayhead"><b>{tray.title}</b><span className="faint">{tray.who === 'rhea' ? 'The Retouch agent' : 'The Camera agent'} will make</span></div>
      <div className="cb-trayrows" role="list">
        {tray.rows.map((r) => (
          <div key={r.id} className={`cb-trayrow ${off.includes(r.id) ? 'off' : ''}`} role="listitem">
            {many && <input type="checkbox" checked={!off.includes(r.id)} aria-label={`Send ${r.name}`}
              onChange={(e) => setOff((o) => (e.target.checked ? o.filter((x) => x !== r.id) : [...o, r.id]))} />}
            <span className="cb-trayname">{r.name}</span><span className="cf-dots" /><span className="cb-traywords">{r.words}</span></div>
        ))}
      </div>
      {tray.note && <p className="cb-hint">{tray.note}</p>}
      <div className="cb-row">
        <span className="pt-grow" />
        <button type="button" className="btn xs ghost" onClick={onClose}>Cancel</button>
        <button type="button" className="btn xs primary" disabled={busy || (many && !ticked.length)} onClick={() => { setBusy(true); void tray.send(ticked).finally(onClose) }}>
          {busy ? 'Sending…' : `Send ${!many ? '' : ticked.length}`.trim()}
        </button>
      </div>
    </div>,
    document.body,
  )
}
