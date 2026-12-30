// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A research's lens dots on its tool-home card (mock phase 2, "Tool homes"):
// one filled dot per lens it ran, one dashed dot per lens it skipped, read
// from the document's own selection (lenses_run, lenses_skipped). The desk read
// answers them all at once (deskRoute.ts); a document it cannot answer is opened.

import { useEffect, useState } from 'react'
import { hasServer, host } from '../../host'
import type { LibraryItem } from '../../host'
import { askDesk, deskData, deskDots } from './deskRoute'
import { lensDots, type Cov } from './lensDots'

export { lensDots, type Cov } from './lensDots'

/** The lens dots of each research among `items`, read once per change. */
export function useLensDots(items: readonly LibraryItem[]): Record<string, Cov[]> {
  const [dots, setDots] = useState<Record<string, Cov[]>>({})
  const key = items.map(i => `${i.path}:${i.updated_at}`).join('|')
  useEffect(() => {
    if (!hasServer || typeof host.docOps !== 'function') return
    let live = true
    const old = (i: LibraryItem) => {
      void host.docOps!(i.path).then(d => d.data()).then(t => { if (live) setDots(p => ({ ...p, [i.path]: lensDots(t) })) }, () => {})
    }
    void askDesk(host, items.map(i => i.path)).then(got => {
      if (!live) return
      const fresh: Record<string, Cov[]> = {}
      for (const i of items) {
        const a = deskData(got?.[i.path])
        if (a) fresh[i.path] = deskDots(a)
        else old(i)
      }
      if (Object.keys(fresh).length) setDots(p => ({ ...p, ...fresh }))
    })
    return () => { live = false }
    // `key` stands for the items: read again only when one changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return dots
}
