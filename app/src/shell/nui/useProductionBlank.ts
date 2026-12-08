// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Reads each untitled Production project's data for the client's Production page, as useLensDots does for
// Research's (features/prod-gallery.clan). The rule is productionBlank.ts. The desk read answers them all at
// once (deskRoute.ts); a project it cannot answer is opened.

import { useEffect, useState } from 'react'
import { host, hasServer } from '../../host'
import { PRODUCTION_UNTITLED, productionFilmBlank } from './productionBlank'
import { askDesk, deskData, deskFilmBlank } from './deskRoute'

/** Each Production project's blankness, by path: true blank, false not (or could not be read); absent while its
 *  read is out. Read again only when an item changes. */
export function useProductionBlank(items: readonly { path: string; updated_at: string; title: string }[]): Record<string, boolean> {
  const [blank, setBlank] = useState<Record<string, boolean>>({})
  // Only a film still called "Untitled project" can be blank: one with a name is a person's (summary.ts autoName).
  const read = items.filter(i => i.title === PRODUCTION_UNTITLED)
  const key = read.map(i => `${i.path}:${i.updated_at}`).join('|')
  useEffect(() => {
    if (!read.length) return
    let live = true
    const set = (path: string, b: boolean) => { if (live) setBlank(p => (p[path] === b ? p : { ...p, [path]: b })) }
    if (!hasServer || typeof host.docOps !== 'function') {
      for (const i of read) set(i.path, false)
      return () => { live = false }
    }
    const old = (path: string) => {
      void host.docOps!(path).then(async d => productionFilmBlank(await d.data(), d.manifest?.file_count)).then(b => set(path, b), () => set(path, false))
    }
    void askDesk(host, read.map(i => i.path)).then(got => {
      for (const i of read) {
        const a = deskData(got?.[i.path])
        if (a) set(i.path, deskFilmBlank(a))
        else old(i.path)
      }
    })
    return () => { live = false }
    // `key` stands for the items read: read again only when one changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return blank
}
