// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The brand flow of one open document, as a React hook: it listens for `clan:file-added` from the app's own frame (and only that frame),
// feeds each file to the flow, and gives the entries to draw.

import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { ports } from './brandApi'
import { BrandFlow, fileFrom, newlyDone, type Entry, type Store } from './brandFlow'
import { BRAND_CHANGED } from '../brandChanged'

const session = (): Store | null => { try { return typeof window === 'undefined' ? null : window.sessionStorage } catch { return null } }

/** The app's frame: the one iframe the shell draws for the open document. */
const appFrame = (): Window | null => (document.querySelector('iframe.ch-frame') as HTMLIFrameElement | null)?.contentWindow ?? null

export function useBrandFlow(doc: string, client: { id: string; name: string } | null): { entries: readonly Entry[]; flow: BrandFlow } {
  const clientId = client?.id ?? null, clientName = client?.name ?? ''
  const flow = useMemo(() => new BrandFlow(ports, { doc, client: clientId ? { id: clientId, name: clientName } : null, store: session() }), [doc, clientId, clientName])
  useEffect(() => {
    flow.revive()
    flow.resumeAll()
    const onMessage = (e: MessageEvent) => {
      const f = fileFrom(e.data)
      if (!f || !e.source || e.source !== appFrame()) return
      void flow.fileAdded(f)
    }
    window.addEventListener('message', onMessage)
    return () => { window.removeEventListener('message', onMessage); flow.dispose() }
  }, [flow])
  const entries = useSyncExternalStore(flow.subscribe, flow.snapshot, flow.snapshot)
  // A build that has just landed: the page reads its Brand chip again now (`clan:brand-changed`, content-free), so its
  // Booth names the new Brand Clan instead of "no Brand Clan yet" (features/brand-build-host-save.clan).
  const told = useRef(new Set<string>())
  useEffect(() => {
    if (newlyDone(entries, told.current).length) appFrame()?.postMessage(BRAND_CHANGED, '*')
  }, [entries])
  return { entries, flow }
}
