// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The landing's data in React: read once, again when the window is focused or
// becomes visible, and on a slow poll while the landing is on screen. Never per
// circle. If the very first read fails the host predates the library route and
// the shell keeps the Launcher as home; a later failure keeps what is shown.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { addClient, adoptNames, loadArchived, loadLegacy, loadLanding, renameClient, setArchived, type LandingData, type LandingHost, type ManageHost } from './store'
import { makeSettler, markOpen, type SettleHost } from './settle'
import type { StreamHost } from '../stream'
import { followLanding, leanRead, pollEvery, somethingRuns } from './push'
import type { ClientMaterial, ClientRecord, LegacyName } from '../../host'
import { coalesced } from '../inflight'

export type LandingState = 'loading' | 'ready' | 'unavailable'

export { POLL_MS, PUSH_POLL_MS } from './push'

/** Looking after the registry from the screen; each write re-reads the landing and answers with the host's words on a refusal. */
export interface Manage {
  rename: (id: string, name: string) => Promise<string | null>
  archive: (id: string) => Promise<string | null>
  restore: (id: string) => Promise<string | null>
  archived: () => Promise<ClientRecord[]>
  legacy: () => Promise<LegacyName[]>
  adopt: (names: string[]) => Promise<{ words: string } | { error: string }>
}

/**
 * `openPath` is the document open in the shell, if any: its page polls its own
 * jobs, so the watcher leaves them to it (settle.ts). `skipAppsClients`: a document is open, so while the stream
 * pushes their changes the reads leave `/apps` and `/clients` out (App.tsx).
 */
export function useLanding(host: LandingHost & ManageHost & SettleHost & StreamHost, active: boolean, enabled = true, openPath: string | null = null, skipAppsClients = false) {
  const [state, setState] = useState<LandingState>('loading')
  const [data, setData] = useState<LandingData | null>(null)
  const seq = useRef(0)
  const apps = useRef<string[] | undefined>(undefined)
  // Jobs that finished after their page closed land on the next read (settle.ts).
  const settler = useMemo(() => makeSettler(host), [host])
  const open = useRef<string | null>(openPath)
  useEffect(() => { open.current = openPath; markOpen(openPath) }, [openPath])
  useEffect(() => () => markOpen(null), [])
  // Push (features/catalog-push): whether the stream is live, and whether a read may keep the last apps and clients.
  const [live, setLive] = useState(false)
  const lean = useRef(false)
  const last = useRef<LandingData | null>(null)
  useEffect(() => { lean.current = skipAppsClients && live }, [skipAppsClients, live])

  const reload = useCallback(async () => {
    const n = ++seq.current
    const keep = leanRead(lean.current, true, last.current?.clients)
    try {
      // One landing read in flight: a poll or a focus while one waits shares the next read.
      const d = await coalesced(host, 'landing', () => loadLanding(host, apps.current, keep))
      if (n !== seq.current) return
      apps.current = d.apps
      last.current = d
      setData(d)
      setState('ready')
      markOpen(open.current)   // still open here: another tab's desk leaves its jobs to this page
      void settler.settle(d.items, open.current)
    } catch {
      if (n !== seq.current) return
      // Only the first read decides the home; a blip later keeps what is on screen.
      setState(s => (s === 'loading' ? 'unavailable' : s))
    }
  }, [host, settler])

  // The initial read, and the slow poll while the landing is the screen.
  useEffect(() => {
    // The device's own home asks nothing of the studio (and must not load the
    // WebAssembly host just to find out).
    if (!enabled) return
    // The load from the host: state is set when it answers.
    void reload()
    if (!active) return
    const wake = () => { if (!document.hidden) void reload() }
    window.addEventListener('focus', wake)
    document.addEventListener('visibilitychange', wake)
    return () => {
      window.removeEventListener('focus', wake)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [reload, active, enabled])

  // The poll: every 5 s, or every 60 s while the stream pushes what changed and nothing in the listing runs
  // (a run's state or an unsettled job is not a library write, so it keeps the 5 s poll; settle.ts asks each read).
  const running = somethingRuns(data?.items)
  useEffect(() => {
    if (!enabled || !active) return
    const id = window.setInterval(() => { if (!document.hidden) void reload() }, pollEvery(live, running))
    return () => window.clearInterval(id)
  }, [reload, active, enabled, live, running])

  // Pushed changes (features/catalog-push): the library on `clan-library-changed`, everything on `apps-changed`,
  // `clients-changed`, `resync` and a reconnect (whatever it missed). A server that sends none leaves the poll above.
  const whole = useCallback(() => {
    const was = lean.current
    lean.current = false
    const done = reload()  // reads `lean` before its first await
    lean.current = was
    return done
  }, [reload])
  useEffect(() => {
    if (!enabled || !active) return
    return followLanding(host, {
      library: () => { void reload() },
      whole: () => { void whole() },
      live: setLive,
      items: () => last.current?.items,
      shown: () => !document.hidden,
    })
  }, [host, reload, whole, active, enabled])

  const add = useCallback(async (name: string, material?: ClientMaterial) => {
    const refused = await addClient(host, name, material)
    if (!refused) await reload()
    return refused
  }, [host, reload])

  const manage = useMemo<Manage>(() => ({
    rename: async (id, name) => {
      const refused = await renameClient(host, id, name)
      if (!refused) await reload()
      return refused
    },
    archive: async id => {
      const refused = await setArchived(host, id, true)
      if (!refused) await reload()
      return refused
    },
    restore: async id => {
      const refused = await setArchived(host, id, false)
      if (!refused) await reload()
      return refused
    },
    archived: () => loadArchived(host),
    legacy: () => loadLegacy(host),
    adopt: async names => {
      const r = await adoptNames(host, names)
      if ('error' in r) return r
      await reload()
      return { words: r.words }
    },
  }), [host, reload])

  return { state, data, reload, add, manage, live }
}
