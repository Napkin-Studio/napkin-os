// What the Producer's run asks of the canvas (features/pt-producer.clan): the only part of the run that needs one. The
// run itself (jobs/producer.ts) works on the document and the job runner by ids (the Film, its storyboard, a board), so
// it can move to the relay later; placing pictures on boards stays here, behind this small interface. The canvas
// (stages/Character.tsx) registers one while it is mounted; tests pass their own.

import type { Aspect, Key, RefRole, Variant, View } from '../contracts/types'

export type CastPurpose = 'character' | 'location'

export interface ProducerCanvas {
  /** The first board of this purpose (Characters, Locations), made beside the others when there is none. */
  board(purpose: CastPurpose): Promise<{ boardId: string; frameId: string; made: boolean }>
  /** A placeholder for a reference picture (its element's id is the job's) in its key's row on that board. */
  placeReference(frameId: string, jobId: string, name: { key: Key; variant: Variant; role: RefRole }, aspect: Aspect): void
  /** The placeholders of a key's views beside its front (on its board, in its row), under these job ids. */
  placeViews(key: Key, views: readonly View[], ids: Partial<Record<View, string>>): void
  /** A picture made again: a placeholder where it is, under the new job id; the old picture goes. */
  replace(oldNodeId: string, newJobId: string): void
  /** Is this picture (its node id) still on the canvas? */
  has(nodeId: string): boolean
  /** Bring these nodes into view. */
  reveal(ids: string[]): void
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
