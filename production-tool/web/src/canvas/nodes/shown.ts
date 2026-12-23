// A node card can draw taller than its element: the step foot under the Storyboard and Film cards ("Claude decides" and
// the step's button; features/pt-step-controls.clan) and the head's boost zoomed out (boost.ts). The node layer measures
// each card as it draws (canvas px, NodeLayer) and keeps it here; whatever places things beside, under or clear of a card
// reads its drawn box, so nothing lands under its foot (final live test 2026-12-12: the Characters and Locations titles sat
// under the Storyboard and Film feet, and a new Storyboard landed on the old one). Nothing measured (no node layer, the
// tests): the element's own box, as before.

import type { CanvasElement } from '../core/canvasAdapter'

type Rect = { x: number; y: number; w: number; h: number }
export interface Drawn { elId: string; kind: string; elHeight: number; height: number }

let drawn = new Map<string, Drawn>()

export const shownCards = {
  /** The node layer's newest measures, every card it draws (the ones it no longer draws go). */
  replace(list: readonly Drawn[]) { drawn = new Map(list.map((d) => [d.elId, d])) },
  clear() { drawn = new Map() },
}

/** The height this element draws at: its card's when that is taller. */
export function shownHeight(e: Pick<CanvasElement, 'id' | 'height'>): number {
  return Math.max(e.height, drawn.get(e.id)?.height ?? 0)
}

/** The element's box as it draws. */
export function shownBox(e: Pick<CanvasElement, 'id' | 'x' | 'y' | 'width' | 'height'>): Rect {
  return { x: e.x, y: e.y, w: e.width, h: shownHeight(e) }
}

/** The element with its drawn height (for geometry that reads elements). */
export function asShown<E extends Pick<CanvasElement, 'id' | 'height'>>(e: E): E {
  const h = shownHeight(e)
  return h === e.height ? e : { ...e, height: h }
}

/** How tall a new card of this kind made `h` high will draw: as tall as the shortest card of its kind that draws taller
 *  than its element (that card is at its least height: the foot holds it open), else `h`. */
export function newCardHeight(kind: string, h: number): number {
  let least = Infinity
  for (const d of drawn.values()) if (d.kind === kind && d.height > d.elHeight + 1) least = Math.min(least, d.height)
  return Number.isFinite(least) ? Math.max(h, least) : h
}

/** What a card draws to (canvas px): its own box, or lower when what flows in it (the foot) runs past its bottom. Placed
 *  things (its tag on the edge, a popover) are not counted. */
export function measureCard(card: HTMLElement): number {
  let bottom = card.offsetHeight
  for (const c of Array.from(card.children) as HTMLElement[]) {
    const pos = getComputedStyle(c).position
    if (pos === 'absolute' || pos === 'fixed') continue
    const top = c.offsetParent === card ? c.offsetTop : c.offsetTop - card.offsetTop
    bottom = Math.max(bottom, top + c.offsetHeight)
  }
  return Math.ceil(bottom)
}
