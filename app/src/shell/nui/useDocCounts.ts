// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Reads each board's document so its card can say what it holds (boardCounts.ts has the words). With `fromDesk`,
// one desk read answers them all (deskRoute.ts) and only a document it cannot answer is opened.

import { useEffect, useState } from 'react'
import { hasServer, host } from '../../host'
import type { DeskData, LibraryItem } from '../../host'
import { askDesk, deskData } from './deskRoute'

/** What `read` makes of each document among `items` (its data's text), read once per change; `fromDesk` makes the
 *  same from its desk answer, when the desk has one. */
export function useDocCounts<T>(items: readonly LibraryItem[], read: (text: string) => T, fromDesk?: (a: DeskData) => T): Record<string, T> {
  const [counts, setCounts] = useState<Record<string, T>>({})
  const key = items.map(i => `${i.path}:${i.updated_at}`).join('|')
  useEffect(() => {
    if (!hasServer || typeof host.docOps !== 'function') return
    let live = true
    const old = (i: LibraryItem) => {
      void host.docOps!(i.path).then(d => d.data()).then(t => { if (live) setCounts(p => ({ ...p, [i.path]: read(t) })) }, () => {})
    }
    if (!fromDesk) items.forEach(old)
    else {
      void askDesk(host, items.map(i => i.path)).then(got => {
        if (!live) return
        const fresh: Record<string, T> = {}
        for (const i of items) {
          const a = deskData(got?.[i.path])
          if (a) fresh[i.path] = fromDesk(a)
          else old(i)
        }
        if (Object.keys(fresh).length) setCounts(p => ({ ...p, ...fresh }))
      })
    }
    return () => { live = false }
    // `key` stands for the items: read again only when one changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return counts
}

