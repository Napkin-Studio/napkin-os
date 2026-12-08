// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The banner over an assigned document, in the shell's document bar (around the frame, so
// no tool changes): "Assigned to Keith · by Sam · 2 days ago", with Reassign, Recall, the
// sender's status (each person, with links to their copies) and, for an assignee, Done.
// A convention, not a lock: nothing here stops anyone editing.

import { useState } from 'react'
import { bannerOf, statusLine, statusRows, type Handoff, type Roster } from './model'
import './handoff.css'

export interface BannerProps {
  handoff: Handoff | null
  copies: Record<string, string>
  roster: Roster | null
  me: string | null
  busy?: boolean
  error?: string | null
  /** The time to read "2 days ago" against (tests). */
  now?: Date
  onReassign: () => void
  onRecall: () => void
  onDone: () => void
  onOpenDocument?: (path: string) => void
  onDismissError?: () => void
  /** Show the status panel from the start (tests). */
  statusOpen?: boolean
}

export function HandoffBanner(p: BannerProps) {
  const [open, setOpen] = useState(!!p.statusOpen)
  const b = bannerOf(p.handoff, { roster: p.roster, me: p.me, now: p.now })
  const rows = p.handoff ? statusRows(p.handoff, p.copies, p.roster) : []
  if (!b && !p.error) return null
  return (
    <div className="ho-band" data-testid="handoff-banner">
      {b && (
        <div className={`ch-banner ch-banner-note ho-banner ho-${b.kind}`} role="status">
          <span className="ch-banner-dot" aria-hidden />
          <span className="ch-banner-text">
            <strong data-testid="handoff-text">{b.text}</strong>
            <span className="ho-sub">{b.sub}</span>
            {b.note && <span className="ho-note" data-testid="handoff-note"> · “{b.note}”</span>}
            {b.gone.map(g => <span key={g} className="ho-gone" data-testid="handoff-gone"> · {g}</span>)}
          </span>
          {rows.length > 0 && (
            <button type="button" className="ch-link" aria-expanded={open} data-testid="handoff-status-toggle"
              title={statusLine(rows)} onClick={() => setOpen(o => !o)}>Status</button>
          )}
          {b.kind === 'live' && b.mine && (
            <button type="button" className="ch-link" disabled={p.busy} data-testid="handoff-done"
              title="You finished without making a copy" onClick={p.onDone}>Done</button>
          )}
          {b.kind === 'live' && (
            <>
              <button type="button" className="ch-link" disabled={p.busy} data-testid="handoff-reassign" onClick={p.onReassign}>Reassign</button>
              <button type="button" className="ch-link" disabled={p.busy} data-testid="handoff-recall" onClick={p.onRecall}>Recall</button>
            </>
          )}
        </div>
      )}
      {b && open && rows.length > 0 && (
        <ul className="ho-status" data-testid="handoff-status" aria-label="Where each person is">
          {rows.map(r => (
            <li key={r.key}>
              <b>{r.name}</b>: {r.words}
              {r.copies.map(c => (
                p.onOpenDocument
                  ? <button key={c.doc} type="button" className="ch-link ho-copy" onClick={() => p.onOpenDocument!(c.doc)}>{c.title} →</button>
                  : <span key={c.doc} className="ho-copy">{c.title}</span>
              ))}
            </li>
          ))}
          {b.kind === 'live' && (
            <li className="ho-recall-row">
              <button type="button" className="ch-link" disabled={p.busy} onClick={p.onRecall}>Recall</button>
              <small>Anyone can recall; copies already made stay.</small>
            </li>
          )}
        </ul>
      )}
      {p.error && (
        <div className="ch-banner" role="alert" data-testid="handoff-error">
          <span className="ch-banner-dot" aria-hidden />
          <span className="ch-banner-text"><strong>Could not change the handoff.</strong>{p.error}</span>
          {p.onDismissError && <button type="button" className="ch-link" onClick={p.onDismissError}>Dismiss</button>}
        </div>
      )}
    </div>
  )
}
