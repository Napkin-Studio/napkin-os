// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The steps of an Update and its Undo on one Portals row (features/portals-update-feedback.clan),
// apart from React and the host so the hooks (ContinueIn.tsx) and a test drive the same steps.

import type { UpdateFacts } from '../host/types'
import type { RowUpdate } from '../frame/portalsModel'

/** What an Update's reply makes of its row (features/portals-update-feedback.clan). */
export function rowOfReply(reply: UpdateFacts & { decision?: string | null }, at = Date.now()): RowUpdate {
  if (reply.already) return { state: 'already', version: reply.kit_version ?? reply.taken ?? null }
  return {
    state: 'updated', at,
    from: reply.from ?? null, to: reply.to ?? null,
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
    /** Undo: back to idle (the row reads changed again) once put back; the host's words in the row when refused. */
    undo(key: string, call: (decision: string) => Promise<unknown>) {
      const u = get(key)
      if (u?.state !== 'updated' || !u.decision || u.undoing) return
      set(key, { ...u, undoing: true })
      call(u.decision).then(() => { set(key, null); after() }, e => set(key, { ...u, undoing: false, undoRefused: messageOf(e) }))
    },
  }
}

