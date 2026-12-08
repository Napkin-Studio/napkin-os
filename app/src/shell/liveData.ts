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
import { editLockChanged, remoteDataChanged } from './appExport'
import { relayEditLocks, type OnEditLock } from './editLocks'
import { followRemoteWrites, type OnDataChanged } from './followRemote'

export { followRemoteWrites } from './followRemote'

/** The shell's hook: while the document's page is in, its frame hears of every write to it. */
export function useLiveData(docPath: string, enabled = true) {
  useEffect(() => {
    if (!enabled) return
    const stopWrites = followRemoteWrites(host.on as unknown as OnDataChanged, docPath, remoteDataChanged)
    // Who is editing which field of it (shell/editLocks.ts): the frame cannot hear the stream itself.
    const stopLocks = relayEditLocks(host.on as unknown as OnEditLock, docPath, editLockChanged)
    return () => { stopWrites(); stopLocks() }
  }, [docPath, enabled])
}
