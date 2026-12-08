// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The pure half of shell/liveData.ts: hear `clan-data-changed` for one
// document and say so once per burst. Kept free of the host and React so a
// test drives it with a stand-in event source.

import { isFor } from './decisions/needs'

export type OnDataChanged = (event: 'clan-data-changed', cb: (p: { path?: unknown } | null) => void) => Promise<() => void>

/**
 * Listen on `on` for writes to `docPath`, and call `tell` once per burst,
 * `settleMs` after the last. Returns the way to stop.
 */
export function followRemoteWrites(on: OnDataChanged, docPath: string, tell: () => void, settleMs = 150): () => void {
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
