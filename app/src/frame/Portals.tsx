// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The Portals panel's rows, as the approved mock draws them. The host (the
// shell's Pop, or Production's own float) gives it a place to open and a
// `close`; everything it shows comes from {@link portalsOf}.

import type { Portals as PortalsModel, PortalsMake, PortalsRow } from './portalsModel'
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

function Row({ row, close }: { row: PortalsRow; close: (refocus: boolean) => void }) {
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
      {row.actions.some(a => a.label !== 'Open' || row.tone) && (
        <span className="fr-acts">
          {row.actions.map(a => (
            <button key={a.label} type="button" role="menuitem" className={a.tone === 'update' ? 'fr-b fr-b-update' : 'fr-b'}
              aria-label={a.said} title={a.hint} data-dogfood={`portals: ${a.label}`}
              onClick={() => { close(true); a.run() }}>{a.label}</button>
          ))}
        </span>
      )}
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
      {m.assign && (
        <button type="button" role="menuitem" className="fr-b" aria-label={`${m.assign.label}: ${m.assign.hint}`} title={m.assign.hint}
          data-testid="portals-make-assign" data-dogfood={`portals: make and assign ${m.name}`}
          onClick={() => { close(true); m.assign!.run() }}>{m.assign.label}</button>
      )}
    </div>
  )
}

/** The panel's contents: Made from, Made into, Make from this …, Full history. */
export function PortalsPanel({ portals: p, close }: { portals: PortalsModel; close: (refocus: boolean) => void }) {
  return (
    <div className="fr-portals" data-testid="portals-panel">
      {(p.madeFrom.length > 0 || p.link) && (
        <section className="fr-sec">
          <h4>Made from</h4>
          {p.madeFrom.map(r => <Row key={r.key} row={r} close={close} />)}
          {p.link && (
            <button type="button" role="menuitem" className="fr-linkrow" aria-disabled={p.link.disabled || undefined}
              data-testid="portals-link" title={p.link.hint}
              onClick={() => { if (!p.link!.disabled) p.link!.run() }}>
              <b>{p.link.label}</b><small>{p.link.hint}</small>
            </button>
          )}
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
