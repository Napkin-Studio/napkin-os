// A video or audio file the person brought, named for the relay as it is (features/pt-media-inputs.clan): never fitted
// like a picture (jobs/assets.ts fitForSending), uploaded once per file with its own type. Part 3 sends a film's tracks
// with it (Render ad).

import type { AssetRef, InputMime, Mime, ProductionDocument, Sha256 } from '../contracts/types'
import { getBlob } from '../lib/blobs'
import type { Relay } from '../relay'
import { assetRef } from './assets'

const sent = new Map<string, Promise<AssetRef>>()

export function mediaRef(relay: Pick<Relay, 'upload'>, sha: string, doc?: Pick<ProductionDocument, 'assets'>): Promise<AssetRef> {
  // A media file the document knows goes the one way every job input goes (jobs/assets.ts: its media branch uploads it
  // unfitted, once, and shares the upload with a clip's motion and voice, part 2).
  const known = doc?.assets[sha]
  if (known && known.origin === 'uploaded' && (known.kind === 'audio' || known.kind === 'video')) return assetRef(relay as Relay, sha, doc)
  const going = sent.get(sha)
  if (going) return going
  const p = (async () => {
    const blob = await getBlob(sha)
    if (!blob) throw new Error('A sound file is missing from this browser. Add it again.')
    const known = doc?.assets[sha]
    const mime = (known?.mime ?? (blob.type || 'audio/mpeg')) as InputMime
    const up = await relay.upload(blob, mime)
    return { sha256: up.sha256 as Sha256, url: up.url, mime: mime as Mime }
  })()
  sent.set(sha, p)
  p.catch(() => sent.delete(sha))
  return p
}
