// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The plate's card, and How <Tool> works (features/os-bar-portals.clan). The
// host gives the card a place to open (the shell's Pop, Production's float)
// and a `close`; what it shows comes from toolCardOf.

import { useEffect, useRef, useState } from 'react'
import { findRows, shownRows, type CardRow, type ToolCard as ToolCardModel } from './toolCardModel'
import { HOW_IT_WORKS } from './howItWorks'
import { TOOL_NAME, type ToolKey } from './tools'
import './frame.css'

function Row({ r, close }: { r: CardRow; close: (refocus: boolean) => void }) {
  return (
    <button type="button" role="menuitem" className="fr-cr" data-testid="card-row" aria-current={r.current || undefined}
      onClick={() => { close(true); if (!r.current) r.open() }}>
      <span className="fr-cr-t">{r.title}</span>
      <span className="fr-cr-w">{r.when}</span>
      <span className="fr-cr-s">
        {r.current && <i className="fr-cr-this">This one</i>}
        {r.current && ' · '}
        <span className={r.tone ? `fr-cr-${r.tone}` : undefined}>{r.state}</span>
      </span>
    </button>
  )
}

export function ToolCardPanel({ tool, card, close }: { tool: ToolKey; card: ToolCardModel; close: (refocus: boolean) => void }) {
  const [query, setQuery] = useState('')
  const [picking, setPicking] = useState(false)
  const rows = card.find ? findRows(card.rows, query) : card.rows
  const shown = query ? rows : shownRows(rows)
  if (picking && card.picker) {
    const { briefs, research } = card.picker
    return (
      <div className={`fr-card fr-t-${tool}`} data-testid="tool-card">
        <div className="fr-card-hd"><b>New Territories from…</b><span>Territories start from a brief or research. Pick one of this client’s.</span></div>
        <h4>Briefs</h4>
        {briefs.length ? briefs.map(r => <Row key={r.path} r={r} close={close} />) : <p className="fr-quiet fr-card-pad">No briefs yet.</p>}
        <h4>Research</h4>
        {research.length ? research.map(r => <Row key={r.path} r={r} close={close} />) : <p className="fr-quiet fr-card-pad">No research yet.</p>}
        <div className="fr-card-acts"><button type="button" role="menuitem" className="fr-ca fr-ca-q" onClick={() => setPicking(false)}>Back</button></div>
      </div>
    )
  }
  return (
    <div className={`fr-card fr-t-${tool}`} data-testid="tool-card">
      <div className="fr-card-hd"><b>{card.name}{tool === 'brief' && <i>.</i>}</b><span>{card.description}</span></div>
      <h4>{card.listTitle}</h4>
      {card.find && (
        <label className="fr-card-find">
          <span aria-hidden>⌕</span>
          <input type="search" value={query} placeholder={`Find a ${tool === 'prod' ? 'production' : 'document'}`} aria-label="Find one"
            data-testid="card-find" onChange={e => setQuery(e.target.value)}
            onKeyDown={e => { if (e.key !== 'Escape' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') e.stopPropagation() }} />
        </label>
      )}
      {shown.length ? shown.map(r => <Row key={r.path} r={r} close={close} />) : <p className="fr-quiet fr-card-pad">{query ? `Nothing called “${query.trim()}”.` : card.empty}</p>}
      <div className="fr-card-acts">
        {card.onNew && <button type="button" role="menuitem" className="fr-ca fr-ca-new" data-testid="card-new" onClick={() => { close(true); card.onNew!() }}>＋ {card.newLabel}</button>}
        {card.picker && <button type="button" role="menuitem" className="fr-ca fr-ca-new" data-testid="card-new" onClick={() => setPicking(true)}>＋ {card.newLabel}</button>}
        {card.onAll && <button type="button" role="menuitem" className="fr-ca" data-testid="card-all" onClick={() => { close(true); card.onAll!() }}>{card.allLabel}</button>}
        <button type="button" role="menuitem" className="fr-ca fr-ca-q" data-testid="card-how" onClick={() => { close(false); card.onHow() }}>{card.howLabel}</button>
      </div>
    </div>
  )
}

/** How <Tool> works: a small panel over the open tool, in the tool's own look. Esc, the close button or a click outside closes it. */
export function HowItWorksPanel({ tool, onClose }: { tool: ToolKey; onClose: () => void }) {
  const h = HOW_IT_WORKS[tool]
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.focus({ preventScroll: true })
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose])
  return (
    <div className="fr-how-veil" data-testid="how-it-works" onPointerDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={ref} className={`fr-how fr-t-${tool}`} role="dialog" aria-modal="true" aria-label={`How ${TOOL_NAME[tool]} works`} tabIndex={-1}>
        <div className="fr-card-hd"><b>How {TOOL_NAME[tool]} works</b><span>{h.lead}</span></div>
        <ol className="fr-how-steps">
          {h.steps.map(([name, line]) => <li key={name}><b>{name}</b><span>{line}</span></li>)}
        </ol>
        <p className="fr-how-next">{h.next}</p>
        <div className="fr-card-acts"><button type="button" className="fr-ca fr-ca-q" onClick={onClose}>Close</button></div>
      </div>
    </div>
  )
}
