// The Set node on the canvas (features/set-node.clan; like brandClan/canvas.ts): a new set and its card, placed in the
// view clear of what is there, as the person's one undo step. Engine-neutral, through CanvasAdapter v2.

import type { CanvasElement, Pt } from '../canvas/core/canvasAdapter'
import type { NodeEnv } from '../canvas/nodes/nodes'
import { clearOffset } from '../canvas/boards/fitting'
import { SET_CARD, setOfElement } from './card'
import { addSetEntity, newSet, setsOf } from './model'

export function setElement(env: NodeEnv, id: string): CanvasElement | undefined {
  return env.canvas.elements().find((e) => setOfElement(e) === id)
}

/** A name not yet taken: "Set", then "Set 2", "Set 3"… */
export function freeSetName(names: readonly string[], base = 'Set'): string {
  if (!names.includes(base)) return base
  for (let n = 2; ; n++) if (!names.includes(`${base} ${n}`)) return `${base} ${n}`
}

/** Place a set's card at `at` (its centre) or the view's centre, clear of everything. The set must be in the document. */
export function placeSet(env: NodeEnv, id: string, at?: Pt, select = true): CanvasElement {
  const { canvas } = env
  const there = setElement(env, id)
  if (there) return there
  const v = canvas.visibleBounds()
  const c = at ?? { x: (v.minX + v.maxX) / 2, y: (v.minY + v.maxY) / 2 }
  let box = { x: Math.round(c.x - SET_CARD.w / 2), y: Math.round(c.y - SET_CARD.h / 2), w: SET_CARD.w, h: SET_CARD.h }
  const { dx, dy } = clearOffset(canvas.elements(), [box])
  box = { ...box, x: Math.round(box.x + dx), y: Math.round(box.y + dy) }
  const el = canvas.node({ x: box.x, y: box.y, width: box.w, height: box.h, customData: { kind: 'set', id } })
  canvas.transact((all) => [...all, el], { undoable: true })
  const placed = canvas.elements().find((e) => e.id === el.id) ?? el
  if (select) canvas.select([placed.id])
  return placed
}

/** + Node › Set: a new, empty set and its card (flags.set). Returns the set's id. */
export async function addSet(env: NodeEnv, at?: Pt): Promise<string> {
  const names = Object.values(setsOf(env.doc.get())).map((s) => s.name)
  const set = await addSetEntity(env.doc, newSet(freeSetName(names)))
  placeSet(env, set.id, at)
  return set.id
}
