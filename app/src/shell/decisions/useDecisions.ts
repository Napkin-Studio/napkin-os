// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The host's decision view of the open document, read once for the whole
// shell: the decision panel renders it, and the top bar and client review
// read the lock and the client's answers from it.

import { useCallback, useEffect, useRef, useState } from 'react'
import { host } from '../../host'
import type { DecisionsView } from '../../host'
import { isFor } from './needs'

// The selectors are pure (needs.ts) so the bar's tests can use them with no host.
export { needsOf, docStateOf, isFor } from './needs'

export interface Decisions {
  view: DecisionsView | null
  error: string | null
  reload: () => void
}

/**
 * `enabled` is false while the document's page is still coming in
 * (shell/frameGate.ts): nothing is read until it is, and the bar and the
 * drawer show their empty state meanwhile ("Reading…", no count).
 */
export function useDecisions(docPath: string, enabled = true): Decisions {
  // Keyed by the document it was read for, so a new document never shows the
  // old one's view while its own is on the way.
  const [got, setGot] = useState<{ docPath: string; view: DecisionsView | null; error: string | null }>(
    { docPath, view: null, error: null },
  )

  const reload = useCallback(() => {
    host.getDecisions().then(
      v => setGot({ docPath, view: v, error: null }),
      e => setGot(g => ({ docPath, view: g.docPath === docPath ? g.view : null, error: String(e instanceof Error ? e.message : e) })),
    )
  }, [docPath])

  useEffect(() => { if (enabled) reload() }, [reload, enabled])
  const on = useRef(enabled)
  useEffect(() => { on.current = enabled }, [enabled])

  // Every write the host fans out can change the chain: this document's
  // writes, that is. The events come on one stream for the whole workspace and
  // name their document (os-layer.md §8.4).
  useEffect(() => {
    // Not before the page is in: the first read follows it anyway.
    const mineOnly = (p: { path?: unknown } | null) => { if (on.current && isFor(p, docPath)) reload() }
    const offs = [
      host.on('clan-data-changed', mineOnly),
      host.on('clan-patch-saved', mineOnly),
      host.on('clan-title-changed', () => { if (on.current) reload() }),
    ]
    return () => { for (const off of offs) off.then(f => f()).catch(() => {}) }
  }, [reload, docPath])

  const mine = got.docPath === docPath
  return { view: mine ? got.view : null, error: mine ? got.error : null, reload }
}
