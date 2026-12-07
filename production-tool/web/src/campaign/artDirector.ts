// The Art Director's pure helpers (features/art-director.clan, round 2): which canvas elements are its
// nodes, a round-1 Campaign board to convert, the strip's filter, the stage's picture box, a size's name
// and status words. Kept apart from the components so fast refresh keeps working.

import type { CanvasElement } from '../canvas/core/canvasAdapter'
import type { FormatSet, Link, ProductionDocument, Size } from '../contracts/types'
import { newId } from '../lib/ulid'
import { refsList } from '../model/selectors'
import { formatById, LANES, shortName } from './formats'
import { channelOfSize, type CampaignDeps } from './make'

export type Filter = 'all' | 'look' | string

export function isLive(runner: CampaignDeps['runner'], doc: Pick<ProductionDocument, 'jobs'>, jobId: string): boolean {
  const state = runner.liveInfo(jobId)?.state ?? doc.jobs[jobId]?.state
  return !!state && !['completed', 'failed', 'cancelled', 'uncertain'].includes(state)
}

export function tileName(s: Size): string {
  const f = formatById(s.format.format_id)
  return `${f ? shortName(f.format) : s.format.format_id} · ${s.delivery.width}×${s.delivery.height}`
}

export const STATUS: Record<NonNullable<Size['status']>, string> = { making: 'Making…', ready: 'Ready', look: 'Needs a look', stale: 'Out of date' }
/** A relaid size laid out again, its preview composed in this browser while the relay makes the file. */
export const UPDATING = 'Updating…'


export const tagOf = (e: CanvasElement) => e.customData as { kind?: string; id?: string } | undefined

/** A format set's element on the canvas, alive and with its set in the document. */
export function setElements(els: readonly CanvasElement[], doc: Pick<ProductionDocument, 'format_sets'>): CanvasElement[] {
  return els.filter((e) => !e.isDeleted && tagOf(e)?.kind === 'format_set' && !!doc.format_sets?.[tagOf(e)!.id!])
}

/** A set's element still inside a round-1 Campaign board: the board's frame and its document board. */
export function oldBoardOf(el: CanvasElement, els: readonly CanvasElement[], doc: Pick<ProductionDocument, 'boards'>): { frame: CanvasElement; boardId?: string } | null {
  if (!el.frameId) return null
  const frame = els.find((e) => e.id === el.frameId && !e.isDeleted)
  if (!frame) return null
  const boardId = tagOf(frame)?.id
  const purpose = (frame as CanvasElement & { purpose?: string }).purpose ?? (boardId ? doc.boards?.[boardId]?.purpose : undefined)
  return purpose === 'formats' ? { frame, boardId } : null
}



/** The sizes the strip shows for a filter, in lane order (the order of the card). */
export function filtered(sizes: readonly Size[], filter: Filter): Size[] {
  const inLanes = LANES.flatMap((l) => sizes.filter((s) => channelOfSize(s) === l.channel))
  return inLanes.filter((s) => filter === 'all' ? true : filter === 'look' ? s.status === 'look' : channelOfSize(s) === filter)
}

/** The stage's picture box: the size's shape, as large as fits. */
export function stageBox(size: Pick<Size, 'delivery'>, room: { w: number; h: number }): { w: number; h: number } {
  const r = size.delivery.width / Math.max(1, size.delivery.height)
  const w = Math.max(40, room.w), h = Math.max(40, room.h)
  return r > w / h ? { w: Math.round(w), h: Math.round(w / r) } : { w: Math.round(h * r), h: Math.round(h) }
}

/** The system `master` link from a set's master to its Art Director node (core/links.ts), so the canvas draws
 *  the arrow. A Film node links as itself, a named picture as its reference; an unnamed picture has no link
 *  end yet, so it has none (its set still knows its master). */
export function masterLink(d: Pick<ProductionDocument, 'refs' | 'keys'>, master: FormatSet['master'], setId: string): Link | null {
  const from = master.kind === 'video' ? { kind: 'video' as const, id: master.id }
    : master.kind === 'picture' ? (() => { const r = refsList(d as ProductionDocument).find((x) => x.node === master.id); return r ? { kind: 'ref' as const, id: r.id } : null })()
      : master.kind === 'ref' || master.kind === 'frame' || master.kind === 'render' ? { kind: master.kind, id: master.id } : null
  return from ? { id: newId('link'), v: 1, field_v: {}, from, to: { kind: 'format_set', id: setId }, role: 'master' } : null
}
