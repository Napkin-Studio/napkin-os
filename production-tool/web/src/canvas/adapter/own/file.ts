// The own engine's scene inside an export (features/engine-adapter.clan): a
// JSON projection, canvas.napkin.json. engine-store keeps the scene in the live
// store and the .clan checkpoint (human/assets/canvas.ybin.zst), which wins on
// opening; the projection is read back (projects/openFile.ts) only for a project
// whose .clan carries no scene.
// A scene the removed Excalidraw engine saved is converted first, as it would be
// on opening (canvas-engine/src/import/excalidraw.ts; features/pt-cleanup.clan).

import { convertExcalidraw, elementFromRecord } from '../../../../../canvas-engine/src'
import type { CanvasElement, CanvasExportFile, CanvasSnapshot } from '../../core/canvasAdapter'

/** The snapshot's elements as the own engine has them (an Excalidraw scene converted). */
function ownElements(snapshot: CanvasSnapshot | undefined): CanvasElement[] {
  const live = (snapshot?.elements ?? []).filter((e) => !e.isDeleted)
  if (!live.length || snapshot?.engine === 'own') return live
  const { records, points } = convertExcalidraw({ elements: live })
  return records.map((r) => elementFromRecord(r, points[r.id]) as unknown as CanvasElement)
}

export function ownExportFile(snapshot: CanvasSnapshot | undefined): CanvasExportFile {
  const body = { type: 'napkin-canvas', format: 'napkin/1', elements: ownElements(snapshot) }
  return { name: 'canvas.napkin.json', bytes: new TextEncoder().encode(JSON.stringify(body)) }
}
