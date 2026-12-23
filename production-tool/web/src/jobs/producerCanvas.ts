// What the Producer's run asks of the canvas (features/pt-producer.clan): the only part of the run that needs one. The
// run itself (jobs/producer.ts) works on the document and the job runner by ids (the Film, its storyboard, a board), so
// it can move to the relay later; placing pictures on boards stays here, behind this small interface. The canvas
// (stages/Character.tsx) registers one while it is mounted; tests pass their own.

import type { Aspect, Key, RefRole, Variant, View } from '../contracts/types'

export type CastPurpose = 'character' | 'location'

/** The size the run's own pictures land at on its boards (canvas v2, owner 2026-12-11): a reference size, not the
 *  300-wide node size, so its boards no longer dwarf the Film, Storyboard and Script nodes and the whole output reads at
 *  one "fit" zoom. Any picture can still be enlarged. */
export const REF_SIZE: Record<CastPurpose, { w: number; h: number }> = { character: { w: 104, h: 130 }, location: { w: 168, h: 95 } }

export interface ProducerCanvas {
  /** The first board of this purpose (Characters, Locations), made beside the others when there is none. */
  board(purpose: CastPurpose, slots?: { cols: number; rows: number }, near?: { kind: 'storyboard'; id: string }): Promise<{ boardId: string; frameId: string; made: boolean }>
  /** A placeholder for a reference picture (its element's id is the job's) in its key's row on that board. */
  placeReference(frameId: string, jobId: string, name: { key: Key; variant: Variant; role: RefRole }, aspect: Aspect, size?: { w: number; h: number }): void
  /** The placeholders of a key's views beside its front (on its board, in its row), under these job ids. */
  placeViews(key: Key, views: readonly View[], ids: Partial<Record<View, string>>, size?: { w: number; h: number }): void
  /** Lay out a cast board as rows of these pictures (node ids), each in the order given: a person's front then their views,
   *  or the wides of the places. `own`: the run made the board, which then fits its rows, with room for `slots`. */
  arrange(frameId: string, rows: readonly (readonly string[])[], opts: { own: boolean; slots?: { cols: number; rows: number } }): void
  /** A picture made again has landed: it takes the place of the one it was made from, which goes. */
  settle(oldNodeId: string, newNodeId: string): void
  /** Take a node off the canvas (a placeholder never sent, a picture made again that failed). */
  remove(nodeId: string): void
  /** The placeholders on a board still waiting for a picture, by job id. */
  placeholders(frameId: string): string[]
  /** Is this picture (its node id) still on the canvas? */
  has(nodeId: string): boolean
  /** Bring these nodes into view. */
  reveal(ids: string[]): void
  /** Select a node and bring it into view (Show me on a flagged frame: its storyboard). */
  focus(end: { kind: 'storyboard'; id: string }): void
  /** Bring a node into view with this many screen pixels clear on its right (the box docks there). */
  revealClear(end: { kind: 'video' | 'storyboard'; id: string }, rightPx: number): void
}

let current: ProducerCanvas | null = null
const listeners = new Set<() => void>()

export const producerCanvas = {
  /** The canvas mounted now, or null. */
  get: (): ProducerCanvas | null => current,
  /** The canvas registers while it is mounted. Returns the unregister. */
  register(c: ProducerCanvas): () => void {
    current = c
    for (const cb of listeners) cb()
    return () => {
      if (current !== c) return
      current = null
      for (const cb of listeners) cb()
    }
  },
  /** Hear when one is registered (a run waiting for the canvas goes on). */
  subscribe(cb: () => void): () => void {
    listeners.add(cb)
    return () => void listeners.delete(cb)
  },
}
