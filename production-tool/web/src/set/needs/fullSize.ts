// A drawing at the size it came in (features/producer-reads-all.clan). A picture on the canvas is kept at 1,536 px, the
// most any picture model reads; a site plan at that size loses its dimension lines. So this browser also keeps the file
// as it was added, beside the picture and never in the document, for the Producer's closer cuts. Another browser does
// not have it and cuts the picture itself: the list then says which size was read.
import { idbGet, idbPut } from '../../lib/idb'

const key = (sha: string) => `full:${sha}`
/** Past this a file is not worth its room in the browser. */
export const FULL_MAX_BYTES = 40 * 1024 * 1024

/** Keep the file a picture was made from, when making it threw pixels away and nothing was added round it. */
export async function keepFull(sha: string, original: Blob, was: { w: number; h: number }): Promise<void> {
  if (original.size > FULL_MAX_BYTES || typeof createImageBitmap === 'undefined') return
  try {
    const bmp = await createImageBitmap(original)
    const { width, height } = bmp
    bmp.close?.()
    // (a padded picture is another shape: a place on it is not the same place on the file)
    if (Math.max(width, height) <= Math.max(was.w, was.h) * 1.1 || Math.abs(width / height - was.w / was.h) > 0.01) return
    await idbPut('blobs', key(sha), original)
  } catch { /* the picture itself still goes */ }
}

export const fullOf = (sha: string): Promise<Blob | undefined> => idbGet<Blob>('blobs', key(sha)).catch(() => undefined)
