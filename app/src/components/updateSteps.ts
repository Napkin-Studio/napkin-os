// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The steps of an Update and its Undo on one Portals row (features/portals-update-feedback.clan),
// apart from React and the host so the hooks (ContinueIn.tsx) and a test drive the same steps.

import type { UpdateFacts } from '../host/types'
import type { RowUpdate } from '../frame/portalsModel'

/** What an Update's reply makes of its row (features/portals-update-feedback.clan). */
export function rowOfReply(reply: UpdateFacts & { decision?: string | null }, at = Date.now()): RowUpdate {
  // A kit says its own versions (v2 → v3), as its row does before and after. Anything else counts this document's takes
  // of it (1 when made, one more per Update): never the source's own version, so the row does not say it as "v2"
  // (UAT 2026-12-21 R23: Portals said "Updated to v2" while the brief itself and every copy of it said v1).
  const takes = reply.kit_version == null
  if (reply.already) return { state: 'already', version: reply.kit_version ?? reply.taken ?? null, takes }
  return {
    state: 'updated', at, takes,
    from: reply.kit_version != null ? reply.kit_from ?? null : reply.from ?? null,
    to: reply.kit_version ?? reply.to ?? null,
    since: reply.since ?? [], decisionsSince: reply.decisions_since ?? reply.since?.length ?? 0,
    last: reply.last ?? null, decision: reply.decision ?? null, undo: !!reply.undo,
  }
}

export const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * One document's Update rows: each row's state, kept against the document it was asked in, and the
 * two calls that move it. Pure of React so the hooks below and a test drive the same steps.
 */
export function updateSteps(set: (key: string, u: RowUpdate | null) => void, get: (key: string) => RowUpdate | null | undefined, after: () => void) {
  return {
    /** Update: Updating… until the host answers; a second press while it is out does nothing. */
    update(key: string, call: () => Promise<UpdateFacts & { decision?: string | null }>) {
      if (get(key)?.state === 'updating') return
      set(key, { state: 'updating' })
      call().then(reply => { set(key, rowOfReply(reply)); after() }, e => set(key, { state: 'refused', message: messageOf(e) }))
    },
    /** Undo: "Undoing…" until the host has put it back and the hook has read what is there now
     *  (`settleUndone`), then idle, so the row reads changed again; the host's words in the row when refused.
     *  Clearing at once drew the read from before the Undo for a moment ("Locked · no change", UAT 2026-12-12). */
    undo(key: string, call: (decision: string) => Promise<unknown>) {
      const u = get(key)
      if (u?.state !== 'updated' || !u.decision || u.undoing) return
      set(key, { ...u, undoing: true })
      call(u.decision).then(() => { set(key, { ...u, undoing: true, undone: true }); after() }, e => set(key, { ...u, undoing: false, undoRefused: messageOf(e) }))
    },
  }
}


/** The rows whose Undo is done, dropped once a read that started after it has answered. */
export function settleUndone(by: Record<string, RowUpdate>): Record<string, RowUpdate> | null {
  const done = Object.keys(by).filter(k => { const u = by[k]; return u.state === 'updated' && !!u.undone })
  if (!done.length) return null
  const next = { ...by }
  for (const k of done) delete next[k]
  return next
}
