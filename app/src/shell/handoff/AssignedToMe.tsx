// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// "Assigned to me" on the desk, under "Pick up where you left off": the documents handed
// to this person that they have not finished, from the polled listing (re-read at once on
// `handoff-changed` while signed in; on sign-in it is simply in the first listing).
// In-app only. Nothing shows when nothing is assigned.

import type { LibraryItem } from '../../host/types'
import { assignedToMe } from './model'
import './handoff.css'

export function AssignedToMe({ items, me, onOpenDocument, now }: {
  items: readonly LibraryItem[]
  /** `name@agency`. */
  me: string | null
  onOpenDocument: (path: string) => void
  now?: Date
}) {
  const rows = assignedToMe(items, me, now)
  if (!rows.length) return null
  return (
    <div className="ho-mine">
      <h3>Assigned to me</h3>
      <div className="p33-pick-list" data-testid="assigned-to-me">
        {rows.map(r => (
          <button key={r.path} type="button" className="p33-pk" data-testid="assigned-row" onClick={() => onOpenDocument(r.path)}>
            <span><b>{r.title}</b><small>{r.sub}</small></span>
            <span className={`pk-st ${r.fresh ? 'needs' : ''}`}>{r.state}</span>
          </button>
        ))}
      </div>
    </div>
  )
}
