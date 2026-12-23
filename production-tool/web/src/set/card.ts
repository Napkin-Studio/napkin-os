// The Set node's card on the canvas: its box and how an element says it is one (customData {kind: 'set', id}).

import type { CanvasElement } from '../canvas/core/canvasAdapter'

/** The card's box on the canvas (ui-spec §1.1). */
export const SET_CARD = { w: 360, h: 300 } as const

/** The set a canvas element is the card of, if it is one ({kind: 'set', id}). */
export function setOfElement(e: CanvasElement | undefined): string | null {
  const c = e?.customData as { kind?: unknown; id?: unknown } | undefined
  return !e?.isDeleted && c?.kind === 'set' && typeof c.id === 'string' ? c.id : null
}

