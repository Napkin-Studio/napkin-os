// The column the run box docks in at the right of the canvas (features/pt-producer.clan, canvas v2; owner 2026-12-11):
// while the Producer's box or the Update box is open, fit and reveal frame the work left of it, so nothing is hidden under
// it (live test round 3: the box hid the Locations board).

/** The column a docked box takes (styles.css .updatebox: 360 px wide, 20 px from the edge, and a 20 px gap). */
export const BOX_COLUMN_PX = 400

const open = new Set<string>()
let left = 0
const listeners = new Set<(px: number) => void>()

export const boxColumn = {
  /** Screen pixels at the left the tool rail covers (Character's rail inset): fit keeps the work right of it too. */
  left: (): number => left,
  setLeft(px: number) { left = px },
  /** Screen pixels at the right of the canvas the work keeps clear of now: the column while a box is open, else 0. */
  get: (): number => (open.size ? BOX_COLUMN_PX : 0),
  /** A box is open (`id`: which), or closed. */
  set(id: string, on: boolean) {
    const was = open.size ? BOX_COLUMN_PX : 0
    if (on) open.add(id)
    else open.delete(id)
    const now = open.size ? BOX_COLUMN_PX : 0
    if (now !== was) for (const cb of listeners) cb(now)
  },
  /** Hear when the column opens or closes (the canvas re-frames clear of a box that opens over the work). */
  subscribe(cb: (px: number) => void): () => void {
    listeners.add(cb)
    return () => void listeners.delete(cb)
  },
}

/** What "fit everything" frames: the things on the canvas, not the links and provenance arrows between them, which follow
 *  their ends and may keep no box of their own (a link at 0,0 stretched the fit to the origin: canvas v2 paired check). */
export function fitTargets<T extends { type: string; customData?: unknown }>(els: readonly T[]): T[] {
  return els.filter((e) => { const k = (e.customData as { kind?: string } | undefined)?.kind; return k !== 'link' && k !== 'provenance' })
}

/** Is anything (scene boxes) in view under the column at the right (`px` screen pixels), at this view? */
export function underColumn(els: readonly { x: number; y: number; width: number; height: number }[], vb: { minX: number; minY: number; maxX: number; maxY: number }, zoom: number, px: number): boolean {
  const colMin = vb.maxX - px / Math.max(1e-6, zoom)
  return els.some((e) => e.x + e.width > colMin && e.x < vb.maxX && e.y < vb.maxY && e.y + e.height > vb.minY)
}

/** The view that fits `b` (scene units) into a viewport `vp` (screen px), centred in what is left of it once `clear`
 *  (screen px on the left and right) is kept free: `zoomFactor` of the room, never past `maxZoom`. */
export function fitClear(b: { minX: number; minY: number; w: number; h: number }, vp: { width: number; height: number },
  opts: { zoomFactor: number; maxZoom?: number; clear?: { left?: number; right?: number } }): { zoom: number; scrollX: number; scrollY: number } {
  const left = opts.clear?.left ?? 0
  const right = opts.clear?.right ?? 0
  const room = Math.max(1, vp.width - left - right)
  const zoom = Math.min(opts.maxZoom ?? 30, Math.max(0.1, Math.min(room / Math.max(1, b.w), vp.height / Math.max(1, b.h)) * opts.zoomFactor))
  const cx = (left + room / 2) / zoom
  return { zoom, scrollX: cx - (b.minX + b.w / 2), scrollY: vp.height / (2 * zoom) - (b.minY + b.h / 2) }
}
