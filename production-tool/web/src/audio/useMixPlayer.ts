// A MixPlayer kept with a screen: its files read from this browser, else from the relay's store by hash.

import { useEffect, useMemo, useState } from 'react'
import { useDoc, useServices } from '../app/context'
import type { ProductionDocument } from '../contracts/types'
import { getBlob } from '../lib/blobs'
import { resolveMediaUrl } from '../lib/media'
import type { SoundMix } from './kit'
import { MixPlayer } from './player'

export async function soundBytes(d: Pick<ProductionDocument, 'assets'>, sha: string): Promise<ArrayBuffer | undefined> {
  const here = await getBlob(sha).catch(() => undefined)
  if (here) return here.arrayBuffer()
  const url = d.assets[sha] ? await resolveMediaUrl(d.assets[sha]) : null
  if (!url) return undefined
  const res = await fetch(url)
  return res.ok ? res.arrayBuffer() : undefined
}

/** The player for `mix` (null: nothing to play), and what it could not read. `lengthS`: the ad's length, which cuts it.
 *  Give a new `mix` whenever the sound changes; a level moved while it plays is heard at once. */
export function useMixPlayer(mix: SoundMix | null, lengthS?: number): { player: MixPlayer; state: 'empty' | 'loading' | 'ready'; failed: string[] } {
  const doc = useDoc()
  const { doc: store } = useServices()
  const [player] = useState(() => new MixPlayer({ bytes: (sha) => soundBytes(store.get(), sha) }))
  const key = useMemo(() => JSON.stringify([mix, lengthS ?? null]), [mix, lengthS])
  const [done, setDone] = useState<{ key: string; failed: string[] } | null>(null)
  // Files that arrive later (another browser's take) are read when the document has them.
  const have = (mix?.layers ?? []).filter((l) => doc.assets[l.asset]).length
  useEffect(() => {
    let alive = true
    const [m, s] = JSON.parse(key) as [SoundMix | null, number | null]
    void player.set(m, s ?? undefined).then((failed) => { if (alive) setDone({ key, failed }) })
    return () => { alive = false }
  }, [player, key, have])
  useEffect(() => () => player.stop(), [player])
  return { player, state: !mix?.layers.length ? 'empty' : done?.key === key ? 'ready' : 'loading', failed: done?.key === key ? done.failed : [] }
}
