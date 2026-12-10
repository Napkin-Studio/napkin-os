// The canvas side of the Producer's run (jobs/producerCanvas.ts; features/pt-producer.clan): boards, placeholders in
// their key's row, views beside a front, a picture made again in place. Everything is the controller's own placing.

import type { ProducerCanvas } from '../jobs/producerCanvas'
import type { CanvasController } from './controller'

export function producerCanvasOf(ctrl: CanvasController): ProducerCanvas {
  return {
    board: (purpose) => ctrl.boardFor(purpose),
    placeReference: (frameId, jobId, name, aspect) => ctrl.placeReference(frameId, jobId, name, aspect),
    placeViews: (key, views, ids) => { ctrl.placeViews(key, views, ids) },
    replace: (oldNodeId, newJobId) => ctrl.replacePicture(oldNodeId, newJobId),
    has: (nodeId) => ctrl.hasNode(nodeId),
    reveal: (ids) => ctrl.reveal(ids),
  }
}
