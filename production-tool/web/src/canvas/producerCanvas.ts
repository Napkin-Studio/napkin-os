// The canvas side of the Producer's run (jobs/producerCanvas.ts; features/pt-producer.clan): boards, placeholders in
// their key's row, views beside a front, a picture made again in place. Everything is the controller's own placing.

import type { ProducerCanvas } from '../jobs/producerCanvas'
import type { CanvasController } from './controller'

export function producerCanvasOf(ctrl: CanvasController): ProducerCanvas {
  return {
    board: (purpose, slots, near) => ctrl.boardFor(purpose, slots, near),
    placeReference: (frameId, jobId, name, aspect, size) => ctrl.placeReference(frameId, jobId, name, aspect, size),
    placeViews: (key, views, ids, size) => { ctrl.placeViews(key, views, ids, undefined, size) },
    arrange: (frameId, rows, opts) => ctrl.arrangeCast(frameId, rows, opts),
    settle: (oldNodeId, newNodeId) => ctrl.settlePicture(oldNodeId, newNodeId),
    remove: (nodeId) => ctrl.removeNode(nodeId),
    placeholders: (frameId) => ctrl.placeholdersOn(frameId),
    revealClear: (end, px) => ctrl.revealClear(end, px),
    focus: (end) => ctrl.focusNode(end),
    has: (nodeId) => ctrl.hasNode(nodeId),
    reveal: (ids) => ctrl.reveal(ids),
  }
}
