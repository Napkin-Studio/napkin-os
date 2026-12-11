// The canvas's dot grid by zoom (features/pt-producer.clan, canvas v2; owner 2026-12-11): 24 px apart in the canvas, but
// never closer than 14 px on screen (the spacing doubles as the view zooms out), and fainter the further out it is, so a
// zoomed-out canvas is never grey static (live test round 2 at 15%).

/** The closest the dots come on screen. */
export const GRID_MIN_PX = 14
/** The dots' spacing in the canvas at 100%. */
export const GRID_PX = 24

/** Where the dots are: their spacing on screen, their offset (they move with the canvas) and how strong they are (0..1). */
export function gridLook(view: { scrollX: number; scrollY: number; zoom: number }): { size: number; x: number; y: number; alpha: number } {
  const z = view.zoom > 0 ? view.zoom : 1
  let size = GRID_PX * z
  while (size < GRID_MIN_PX) size *= 2
  return { size, x: view.scrollX * z, y: view.scrollY * z, alpha: Math.max(0.35, Math.min(1, z * 1.25)) }
}
