// How alike two storyboard frames look (features/make-together-continuous.clan, owner answer 3): a continuous move between
// frames that share little (another place, another light, nothing in common) swings or morphs between them, so the Make
// room warns before Make. Camera size alone is no measure: a wide that pushes in to a close-up is the move the owner chose.
// The measure is the correlation of two small grey thumbnails (-1 to 1). Live check 2026-12-23 (one made-up scene): a
// wide and a medium of it 0.96, a medium and its close-up 0.38, an unrelated picture 0.01-0.06. FAR_BELOW holds
// there; it is still to be checked on more scenes (open question in the feature record).

import { getBlob } from './blobs'

export const THUMB_W = 32
export const THUMB_H = 18
/** Below this the frames are called too far apart for one move (to calibrate in the live check). */
export const FAR_BELOW = 0.2
/** Below this a join is made through a frame partway (owner 2026-12-24): the medium and its close-up of the live
 *  check (0.38) lunged for the close-up in one part and cut to it; the wide and the medium (0.96) went smoothly. */
export const BRIDGE_BELOW = 0.6

/** The in-between frames a join of two frames this alike is made through: none, one, or two when they are far apart
 *  (kept joined anyway). Unread (undefined): none, as before. */
export function bridgesFor(alike: number | undefined): number {
  if (alike === undefined) return 0
  return alike < FAR_BELOW ? 2 : alike < BRIDGE_BELOW ? 1 : 0
}

/** The correlation of two grey thumbnails of the same size: 1 the same picture, about 0 nothing in common. */
export function likeness(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const n = Math.min(a.length, b.length)
  if (!n) return 0
  let ma = 0, mb = 0
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i] }
  ma /= n
  mb /= n
  let ab = 0, aa = 0, bb = 0
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma, y = b[i] - mb
    ab += x * y
    aa += x * x
    bb += y * y
  }
  // Two flat pictures (a blank and a blank) are alike when their levels are; one flat picture shares nothing with a busy one.
  if (aa < 1e-6 || bb < 1e-6) return aa < 1e-6 && bb < 1e-6 ? 1 - Math.min(1, Math.abs(ma - mb) / 255) : 0
  return ab / Math.sqrt(aa * bb)
}

/** A picture's grey thumbnail, or undefined where this browser cannot read it (tests, a missing blob). */
export async function thumbnail(blob: Blob): Promise<Float32Array | undefined> {
  if (typeof createImageBitmap === 'undefined' || typeof document === 'undefined') return undefined
  try {
    const bmp = await createImageBitmap(blob)
    const c = document.createElement('canvas')
    c.width = THUMB_W
    c.height = THUMB_H
    const ctx = c.getContext('2d')
    if (!ctx) return undefined
    ctx.drawImage(bmp, 0, 0, THUMB_W, THUMB_H)
    bmp.close?.()
    const px = ctx.getImageData(0, 0, THUMB_W, THUMB_H).data
    const out = new Float32Array(THUMB_W * THUMB_H)
    for (let i = 0; i < out.length; i++) out[i] = 0.299 * px[4 * i] + 0.587 * px[4 * i + 1] + 0.114 * px[4 * i + 2]
    return out
  } catch {
    return undefined
  }
}

const cache = new Map<string, Promise<number | undefined>>()

/** How alike two stored pictures look (by hash), or undefined when either cannot be read here. */
export function framesLikeness(shaA: string, shaB: string): Promise<number | undefined> {
  const key = `${shaA}|${shaB}`
  let p = cache.get(key)
  if (!p) {
    p = (async () => {
      const [a, b] = await Promise.all([getBlob(shaA), getBlob(shaB)])
      if (!a || !b) return undefined
      const [ta, tb] = await Promise.all([thumbnail(a), thumbnail(b)])
      return ta && tb ? likeness(ta, tb) : undefined
    })()
    cache.set(key, p)
  }
  return p
}
