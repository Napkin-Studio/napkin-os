import type { DocAsset, Sha256 } from '../contracts/types'
import type { DocumentStore } from '../doc/types'
import { getBlob, putBlobAs } from './blobs'
import { sha256Of } from './hash'

export function posterSeekTime(duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0) return 0
  return duration < 2 ? duration / 2 : 1
}

export function posterAsset(video: DocAsset, sha: Sha256, bytes: number, w: number, h: number): DocAsset {
  return { sha256: sha, kind: 'image', mime: 'image/jpeg', bytes, w, h, origin: 'extracted', poster_of: video.sha256, ...(video.rights ? { rights: video.rights } : {}) }
}

/** Decode one local video frame and constrain its longest side before JPEG encoding. */
export async function videoPoster(blob: Blob): Promise<{ blob: Blob; w: number; h: number }> {
  const url = URL.createObjectURL(blob)
  const video = document.createElement('video')
  video.preload = 'metadata'
  video.muted = true
  video.src = url
  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve()
      video.onerror = () => reject(new Error('video metadata could not be loaded'))
    })
    const seek = posterSeekTime(video.duration)
    if (seek > 0) {
      await new Promise<void>((resolve, reject) => {
        video.onseeked = () => resolve()
        video.onerror = () => reject(new Error('video frame could not be decoded'))
        video.currentTime = seek
      })
    }
    const scale = Math.min(1, 1920 / Math.max(video.videoWidth, video.videoHeight))
    const w = Math.max(1, Math.round(video.videoWidth * scale))
    const h = Math.max(1, Math.round(video.videoHeight * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('canvas context unavailable')
    ctx.drawImage(video, 0, 0, w, h)
    const poster = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => b ? resolve(b) : reject(new Error('JPEG encoding failed')), 'image/jpeg', 0.85))
    return { blob: poster, w, h }
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** Best effort, idempotent backfill used when videos land, projects open, and exports are made. */
export async function ensureVideoPosters(store: DocumentStore): Promise<void> {
  for (const original of Object.values(store.get().assets)) {
    if (original.kind !== 'video' || original.poster) continue
    try {
      const source = await getBlob(original.sha256)
      if (!source) continue
      const made = await videoPoster(source)
      const sha = await sha256Of(made.blob) as Sha256
      await putBlobAs(sha, made.blob)
      const poster = posterAsset(original, sha, made.blob.size, made.w, made.h)
      await store.change((d) => {
        const video = d.assets[original.sha256]
        if (!video || video.kind !== 'video' || video.poster) return
        d.assets[sha] ??= poster
        video.poster = sha
      }, { action: 'create', rationale: 'extract a video poster', quiet: true })
    } catch (e) {
      console.warn(`could not make a poster for ${original.sha256}`, e)
    }
  }
}
