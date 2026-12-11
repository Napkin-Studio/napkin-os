// The column the run box docks in at the right of the canvas (features/pt-producer.clan, canvas v2; owner 2026-12-11):
// while the Producer's box or the Update box is open, fit and reveal frame the work left of it, so nothing is hidden under
// it (live test round 3: the box hid the Locations board).

/** The column a docked box takes (styles.css .updatebox: 360 px wide, 20 px from the edge, and a 20 px gap). */
export const BOX_COLUMN_PX = 400

const open = new Set<string>()
let left = 0

export const boxColumn = {
  /** Screen pixels at the left the tool rail covers (Character's rail inset): fit keeps the work right of it too. */
  left: (): number => left,
  setLeft(px: number) { left = px },
  /** Screen pixels at the right of the canvas the work keeps clear of now: the column while a box is open, else 0. */
  get: (): number => (open.size ? BOX_COLUMN_PX : 0),
  /** A box is open (`id`: which), or closed. */
  set(id: string, on: boolean) {
    if (on) open.add(id)
    else open.delete(id)
  },
}

/** What "fit everything" frames: the things on the canvas, not the links and provenance arrows between them, which follow
 *  their ends and may keep no box of their own (a link at 0,0 stretched the fit to the origin: canvas v2 paired check). */
export function fitTargets<T extends { type: string; customData?: unknown }>(els: readonly T[]): T[] {
  return els.filter((e) => { const k = (e.customData as { kind?: string } | undefined)?.kind; return k !== 'link' && k !== 'provenance' })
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
