// The engine loader (features/engine-adapter.clan): the one door into
// src/canvas/adapter/ from the rest of the app. The own engine is the only one
// (Excalidraw, the old fallback, was removed: features/pt-cleanup.clan); it loads
// by dynamic import, so it is its own chunk. A scene Excalidraw saved opens
// converted (canvas-engine/src/import/excalidraw.ts, through the OwnAdapter).
// eslint.config.js refuses any import of src/canvas/adapter/<engine>/ from outside
// this folder.

import type { CanvasEngine, CanvasExportFile, CanvasSnapshot } from '../core/canvasAdapter'

export async function loadEngine(): Promise<CanvasEngine> {
  return (await import('./own/engine')).ownEngine
}

/** A scene saved by the Excalidraw engine (engine 'excalidraw', or no marker: saved before the own engine existed). */
export const savedByExcalidraw = (snapshot: CanvasSnapshot | null | undefined): boolean =>
  !!snapshot && snapshot.engine !== 'own'

/** Is this mount turning an Excalidraw scene into an own-engine one? (CanvasMount keeps the original beside it first.) */
export const converting = (initial: CanvasSnapshot | null | undefined): boolean =>
  !!initial?.elements?.length && savedByExcalidraw(initial)

/** The scene as a file for the export zip, from the saved snapshot, without mounting an engine: the own engine's
 *  projection, an Excalidraw scene converted first. */
export async function canvasExportFile(snapshot: CanvasSnapshot | undefined): Promise<CanvasExportFile> {
  return (await import('./own/file')).ownExportFile(snapshot)
}
