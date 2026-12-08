// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Other people's writes reach the open page (features/multi-user-sync.clan;
// baseline C1: the other person's page stayed stale until a reload, 6/6).
//
// Every write the host fans out arrives on one event stream for the workspace
// and names its document (os-layer.md §8.4). Until now only the decision
// view listened (decisions/useDecisions.ts). This tells the app frame too, on
// each `clan-data-changed` for its own document: the frame's bridge reads the
// document again from the host (clan://document-now) when the page asked to
// follow remote writes (`clan.followRemote(true)`; Brief Maker does), and
// ignores it otherwise. A burst of writes is one read, `settleMs` after the
// last.

import { useEffect } from 'react'
import { host } from '../host'
import { remoteDataChanged } from './appExport'
import { isFor } from './decisions/needs'

type On = (event: 'clan-data-changed', cb: (p: { path?: unknown } | null) => void) => Promise<() => void>

/**
 * Listen on `on` for writes to `docPath`, and call `tell` once per burst. Pure
 * of React and the host, so a test can drive it. Returns the way to stop.
 */
export function followRemoteWrites(on: On, docPath: string, tell: () => void, settleMs = 150): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  const off = on('clan-data-changed', p => {
    if (stopped || !isFor(p, docPath)) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => { timer = null; if (!stopped) tell() }, settleMs)
  })
  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
    off.then(f => f()).catch(() => {})
  }
}

/** The shell's hook: while the document's page is in, its frame hears of every write to it. */
export function useLiveData(docPath: string, enabled = true) {
  useEffect(() => {
    if (!enabled) return
    return followRemoteWrites(host.on as unknown as On, docPath, remoteDataChanged)
  }, [docPath, enabled])
}
