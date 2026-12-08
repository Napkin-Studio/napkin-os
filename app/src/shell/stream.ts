// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Following the host's event stream (features/catalog-push). The server pushes what changed (`clan-library-changed`,
// `apps-changed`, `clients-changed`, `clan-brand-changed`, `resync`) once it can, and the shell reads again on
// those instead of on a 5 s poll. Until the stream says it pushes (`Host.onStream`), and on a host that never
// does, every consumer polls exactly as before. These take the host as an argument, so tests pass a fake.

import { useEffect, useState } from 'react'
import type { Host, HostEvents } from '../host/types'

/** The part of the host the stream is read through; both are optional, a host without them never pushes. */
export type StreamHost = Partial<Pick<Host, 'on' | 'onStream'>>

export type StreamHandlers = { [K in keyof HostEvents]?: (payload: HostEvents[K]) => void }

/**
 * Listen to `handlers` on the host's stream, and to whether it pushes: `live` hears every change, `back` runs
 * when the stream is live again after it was live and dropped (what it missed meanwhile is read again).
 * Returns how to stop. A host that cannot listen, or refuses, is simply not followed.
 */
export function followStream(
  h: StreamHost,
  handlers: StreamHandlers,
  on: { live?: (live: boolean) => void; back?: () => void } = {},
): () => void {
  let stopped = false
  const offs: (() => void)[] = []
  const keep = (p: Promise<() => void> | undefined) => {
    // A host behind a proxy (index.ts's device host) answers every name with a promise; one that rejects is no stream.
    void Promise.resolve(p).then(off => {
      if (typeof off !== 'function') return
      if (stopped) off()
      else offs.push(off)
    }, () => {})
  }
  if (typeof h.on === 'function') {
    for (const [name, f] of Object.entries(handlers)) {
      if (f) keep(h.on(name as keyof HostEvents, f as (p: unknown) => void))
    }
  }
  if (typeof h.onStream === 'function') {
    let was = false
    let dropped = false
    try {
      keep(h.onStream(live => {
        if (stopped) return
        if (live === was) return
        if (!live) dropped = true
        const again = live && dropped
        was = live
        on.live?.(live)
        if (again) on.back?.()
      }))
    } catch { /* no stream */ }
  }
  return () => {
    stopped = true
    for (const off of offs.splice(0)) off()
  }
}

/** Whether the host's stream is live and pushing now: false until it says so, and on a host that never will. */
export function useStreamLive(h: StreamHost, enabled = true): boolean {
  const [live, setLive] = useState(false)
  useEffect(() => {
    if (!enabled) return
    return followStream(h, {}, { live: setLive })
  }, [h, enabled])
  return enabled && live
}
