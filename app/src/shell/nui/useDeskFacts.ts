// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// What the desk reads of recent documents' own chains (deskData.ts DocFacts):
// who touched each last, what blocks its lock, what rests on thin evidence and whether
// what it was made from changed. One desk read answers them all (`GET /desk`,
// deskRoute.ts; features/catalog-push §6) with no document opened; a document it
// cannot answer, and all of them on a server without the route, the desk asks
// itself (Host.docOps), as before. At most MAX of them, and again only when one
// changes, or when a pushed event names one.

import { useCallback, useEffect, useRef, useState } from 'react'
import { hasServer, host } from '../../host'
import type { LibraryItem } from '../../host'
import { needsYou } from '../landing/model'
import type { DocFacts, Facts } from './deskData'
import { limiter, READING } from './limiter'
import { askDesk, deskFacts, deskFactsOf, factsOf, followDesk, meOf } from './deskRoute'

export { factsOf }

/** How many documents the desk reads: the newest, and every one that needs a call. */
export const MAX = 10

/** The documents worth reading, newest first: all that need a call, then the newest. */
export function worthReading(items: readonly LibraryItem[], max = MAX): LibraryItem[] {
  const out = items.filter(needsYou).slice(0, max)
  for (const i of items) {
    if (out.length >= max) break
    if (!out.includes(i)) out.push(i)
  }
  return out
}

const stampOf = (i: LibraryItem) => `${i.updated_at}:${i.state?.needs_you ?? 0}:${i.state?.locked ? 1 : 0}:${i.run?.state ?? ''}`

export function useDeskFacts(items: readonly LibraryItem[] | null, enabled: boolean): { facts: Facts; refresh: (path: string) => void } {
  const [facts, setFacts] = useState<Record<string, DocFacts>>({})
  const read = useRef(new Map<string, string>())
  const slot = useRef(limiter(READING))
  const ops = enabled && hasServer && typeof host.docOps === 'function'

  // The old read: one document, opened, at most READING at a time.
  const load = useCallback(async (item: LibraryItem) => {
    const stamp = stampOf(item)
    read.current.set(item.path, stamp)
    try {
      const [view, up] = await slot.current(async () => {
        const doc = await host.docOps!(item.path)
        return Promise.all([doc.decisions(), doc.upstream().catch(() => null)])
      })
      if (view.problem) return
      const f = factsOf(view, up)
      setFacts(prev => ({ ...prev, [item.path]: f }))
    } catch {
      // Not readable now (gone, another person's): read again when it changes.
      read.current.delete(item.path)
    }
  }, [])

  // The desk read: all of `list` in one call. What it cannot answer is read the old way; a chain that does not
  // read (`problem`) is skipped, as the old read skips it.
  const loadAll = useCallback(async (list: LibraryItem[]) => {
    const stamps = new Map(list.map(i => [i.path, stampOf(i)] as const))
    for (const [p, st] of stamps) read.current.set(p, st)
    const [got, me] = await Promise.all([askDesk(host, [...stamps.keys()]), meOf(host)])
    const fresh: Record<string, DocFacts> = {}
    for (const i of list) {
      // A newer read of it went out meanwhile: that one's answer is the one to keep.
      if (read.current.get(i.path) !== stamps.get(i.path)) continue
      const a = got?.[i.path]
      if (!a || 'error' in a) { void load(i); continue }
      const f = deskFacts(a)
      if (f) fresh[i.path] = deskFactsOf(f, me)
    }
    if (Object.keys(fresh).length) setFacts(prev => ({ ...prev, ...fresh }))
  }, [load])

  useEffect(() => {
    if (!ops || !items) return
    const todo = worthReading(items).filter(i => read.current.get(i.path) !== stampOf(i))
    if (todo.length) void loadAll(todo)
  }, [ops, items, loadAll])

  // A pushed change naming one it read makes it due again: read on the next listing (the same event reads the
  // listing again), once. `resync` or a reconnect makes all of them due.
  useEffect(() => {
    if (!ops) return
    return followDesk(host, () => read.current.keys(), paths => {
      if (paths) for (const p of paths) read.current.delete(p)
      else read.current.clear()
    })
  }, [ops])

  const refresh = useCallback((path: string) => {
    const i = items?.find(x => x.path === path)
    if (i) void loadAll([i])
  }, [items, loadAll])

  return { facts, refresh }
}
