// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The Portals panel's rows, as the approved mock draws them. The host (the
// shell's Pop, or Production's own float) gives it a place to open and a
// `close`; everything it shows comes from {@link portalsOf}.

import { useEffect, useState } from 'react'
import type { Portals as PortalsModel, PortalsChanges, PortalsMake, PortalsRow, WhatChanged } from './portalsModel'
import type { ToolKey } from './tools'
import './frame.css'

/** The tool's plate, small: its ground and its mark, beside the tool's name. */
export function ToolChip({ tool }: { tool: ToolKey | null }) {
  return <i className={`fr-chip${tool ? ` fr-t-${tool}` : ''}`} aria-hidden />
}

/** The tool's chip inside its portal ring (owner 2026-12-04, option A "Rings"): a ring in the tool's colours, dark at
 *  the centre, so each row reads as a way in. A document not made yet gets an empty dashed ring. */
export function Ring({ tool, unmade }: { tool: ToolKey | null; unmade?: boolean }) {
  return <span className={`fr-ring${tool ? ` fr-t-${tool}` : ''}${unmade ? ' fr-ring-new' : ''}`} aria-hidden><ToolChip tool={tool} /></span>
}

/** What changed, opened inside the row (features/portals-update-feedback.clan): the source's decisions since,
 *  newest first, in the Decisions story's words; the count alone when the story cannot be read. */
function Changes({ changes, close }: { changes: PortalsChanges; close: (refocus: boolean) => void }) {
  const [got, setGot] = useState<WhatChanged | null>(changes.read ? null : { lines: [], more: 0, noFacts: false, countOnly: true })
  useEffect(() => {
    let live = true
    changes.read?.().then(w => { if (live) setGot(w) }, () => { if (live) setGot({ lines: [], more: 0, noFacts: false, countOnly: true }) })
    return () => { live = false }
  }, [changes])
  if (!got) return <div className="fr-chg" data-testid="portals-changes"><p className="fr-quiet">Reading what changed…</p></div>
  const first = got.lines[0]?.id
  return (
    <div className="fr-chg" data-testid="portals-changes">
      {got.countOnly || !got.lines.length
        ? <p className="fr-quiet">{changes.count} decision{changes.count === 1 ? '' : 's'} since.</p>
        : (
          <ol className="fr-chg-list">
            {got.lines.map(l => <li key={l.id}><span className="fr-chg-at">{l.at}</span><span>{l.text}</span></li>)}
          </ol>
        )}
      {got.more > 0 && <p className="fr-quiet">{got.more} more: version and link records</p>}
      {got.noFacts && <p className="fr-quiet">None of these added facts or findings.</p>}
      {changes.openAt && first && (
        <button type="button" role="menuitem" className="fr-b" data-testid="portals-open-at"
          onClick={() => { close(true); changes.openAt!(first) }}>{changes.openLabel}</button>
      )}
    </div>
  )
}

function Row({ row, close }: { row: PortalsRow; close: (refocus: boolean) => void }) {
  const [showing, setShowing] = useState(false)
  return (
    <div className={`fr-row${row.tone ? ` fr-row-${row.tone}` : ''}`} data-testid="portals-row" data-key={row.key}>
      <Ring tool={row.tool} />
      <span className="fr-body">
      <span className="fr-tool">{row.toolName}</span>
      {row.open
        ? <button type="button" role="menuitem" className="fr-title" title={`Open ${row.title}`} onClick={() => { close(true); row.open!() }}>{row.title}</button>
        : <span className="fr-title">{row.title}</span>}
      <span className="fr-sub">{row.sub}</span>
      {row.note && <p className="fr-note">{row.note}</p>}
      {row.refused && <p className="fr-note fr-refused" role="status" data-testid="portals-refused">{row.refused}</p>}
      {(row.actions.some(a => a.label !== 'Open' || row.tone) || row.changes) && (
        <span className="fr-acts">
          {row.actions.map(a => (
            <button key={a.label} type="button" role="menuitem" className={a.tone === 'update' ? 'fr-b fr-b-update' : 'fr-b'}
              aria-label={a.said} title={a.hint} data-dogfood={`portals: ${a.label}`} disabled={a.disabled || undefined}
              onClick={() => { if (a.disabled) return; if (!a.stays) close(true); a.run() }}>{a.label}</button>
          ))}
          {row.changes && (
            <button type="button" role="menuitem" className="fr-b" aria-expanded={showing} data-testid="portals-what-changed"
              onClick={() => setShowing(v => !v)}>{showing ? 'Hide' : 'What changed'}</button>
          )}
        </span>
      )}
      {row.changes && showing && <Changes changes={row.changes} close={close} />}
      </span>
    </div>
  )
}

function Make({ m, close }: { m: PortalsMake; close: (refocus: boolean) => void }) {
  return (
    <div className="fr-make" data-testid="portals-make">
      <span className="fr-tool fr-tool-big"><Ring tool={m.tool} unmade />{m.name}</span>
      <small>{m.hint}{m.made > 0 && <> · <em>{m.made} already made</em></>}</small>
      <button type="button" role="menuitem" className="fr-b" aria-label={`${m.button} ${m.name}: ${m.hint}`}
        data-dogfood={`portals: make ${m.name}`} onClick={() => { close(true); m.run() }}>{m.button}</button>
    </div>
  )
}

/** The panel's contents: Made from, Made into, Make from this …, Full history.
 *  `linkTour`: the guided tours' hook on the link row, where a page's tour points at it (Production). */
export function PortalsPanel({ portals: p, close, linkTour }: { portals: PortalsModel; close: (refocus: boolean) => void; linkTour?: string }) {
  return (
    <div className="fr-portals" data-testid="portals-panel">
      {(p.madeFrom.length > 0 || p.link) && (
        <section className="fr-sec">
          <h4>Made from</h4>
          {p.madeFrom.map(r => <Row key={r.key} row={r} close={close} />)}
          {p.link && (
            <button type="button" role="menuitem" className="fr-linkrow" aria-disabled={p.link.disabled || undefined}
              data-testid="portals-link" data-tour={linkTour} title={p.link.hint}
              onClick={() => { if (!p.link!.disabled) p.link!.run() }}>
              <b>{p.link.label}</b><small>{p.link.hint}</small>
            </button>
          )}
          {p.link?.refused && <p className="fr-note fr-refused" role="status" data-testid="portals-link-refused">{p.link.refused}</p>}
        </section>
      )}
      {p.madeInto.length > 0 && (
        <section className="fr-sec">
          <h4>Made into</h4>
          {p.madeInto.map(r => <Row key={r.key} row={r} close={close} />)}
        </section>
      )}
      {p.empty && <section className="fr-sec"><p className="fr-quiet">{p.empty}</p></section>}
      {p.makeTitle && (
        <section className="fr-sec">
          <h4>{p.makeTitle} <span>· each opens a new document</span></h4>
          {p.warnings.map(w => <p key={w} className="fr-warn" data-testid="portals-warning">{w}</p>)}
          <div className="fr-mk">{p.make.map(m => <Make key={m.name} m={m} close={close} />)}</div>
        </section>
      )}
      {p.fresh && (
        <section className="fr-sec">
          <button type="button" role="menuitem" className="fr-linkrow" data-testid="portals-fresh"
            onClick={() => { close(true); p.fresh!.run() }}>
            <b>＋ {p.fresh.label}</b><small>{p.fresh.hint}</small>
          </button>
        </section>
      )}
      <div className="fr-hist">
        <button type="button" role="menuitem" data-testid="portals-history" onClick={() => { close(true); p.history.run() }}>{p.history.label}</button>
      </div>
    </div>
  )
}
