// Apply as new version (ui-behaviour 3.12; features/image-editor.clan): the composed picture saved
// as v(n+1), kind edited, with the edits that made it; v(n) is left as it was; v(n+1) becomes the
// shot's frame on the storyboard and the shot's clip is marked out of date. The caller runs this in
// one updateDoc, so it is one undo step. A canvas picture's Apply is below.

import { newUlidId } from '../../../../clan-store/src'
import type { Frame, Mime, PersonRef, ProductionDocument } from '../../contracts/types'
import { currentPictureFrame, currentSizeFrame, framesOf, pictureVersions, refsList, sizeVersions } from '../../model/selectors'
import { markStale } from '../../doc/remove'
import { nameOf } from '../../lib/names'
import { systemUpdate, updateDoc } from '../../doc/store'
import type { DocumentStore } from '../../doc/types'
import { stackFrom } from '../../layers/model'
import type { LayerMaps, StackLayer } from '../../layers/types'

export interface Edited {
  sha: string; bytes: number; w: number; h: number; edits: Frame['edits']
  /** The picture's working layers (features/delayering.clan): kept as the new version's own stack, hidden ones too. */
  stack?: KeptStack
}

export interface KeptStack {
  maps: LayerMaps
  stackId: string
  /** The layers as the editor's rows left them, bottom first. */
  layers: StackLayer[]
  /** composed_from (layers/compose.ts composedFrom) when the picture saved is the layers alone, with nothing drawn over. */
  composedFrom?: string
}

/** The new version's own stack: a copy of the working layers, its composite the picture saved (one write with the frame,
 *  so one undo step). */
function keepStack(d: ProductionDocument, frame: Frame, out: Edited) {
  if (!out.stack) return
  const kept = stackFrom(out.stack.maps, out.stack.stackId, { kind: 'frame', id: frame.id }, out.stack.layers)
  const stack = Object.values(kept.layer_stacks)[0]
  stack.composite = out.sha
  if (out.stack.composedFrom) stack.composed_from = out.stack.composedFrom
  d.layer_stacks = { ...(d.layer_stacks ?? {}), [stack.id]: stack }
  d.stack_layers = { ...(d.stack_layers ?? {}), ...kept.stack_layers }
  frame.stack_id = stack.id
}

/** An edited picture takes its source picture's stated rights (UAT 2026-12-11 #65): with none, the Deck read every image-editor
 *  version as "Rights to supply" and placed none of them. Only a right the source states is copied; one already on the asset stays. */
export function inheritRights(d: ProductionDocument, sha: string, fromSha: string | undefined) {
  const a = d.assets[sha]
  const rights = fromSha ? d.assets[fromSha]?.rights : undefined
  if (a && a.origin === 'edited' && !a.rights && rights) d.assets[sha] = { ...a, rights }
}

function applyEdited(d: ProductionDocument, shotId: string, parentId: string, out: Edited): Frame | undefined {
  const shot = d.shots[shotId]
  const parent = d.frames[parentId]
  if (!shot || !parent) return undefined
  if (!d.assets[out.sha]) {
    d.assets[out.sha] = { sha256: out.sha, kind: 'image', mime: 'image/png' as Mime, bytes: out.bytes, w: out.w, h: out.h,
      origin: 'edited' }
  }
  inheritRights(d, out.sha, parent.asset)
  const frame: Frame = {
    id: newUlidId('frame'),
    v: 1,
    field_v: {},
    shot_id: shotId,
    version: Math.max(0, ...framesOf(d, shotId).map((f) => f.version)) + 1,
    parent_id: parentId,
    kind: 'edited',
    asset: out.sha,
    crew: 'rhea',
    ...(out.edits?.length ? { edits: out.edits } : {}),
  }
  d.frames[frame.id] = frame
  keepStack(d, frame, out)
  const alternates = shot.pick?.alternates?.filter((a) => a !== frame.id) ?? [] // as selectFrame keeps them
  shot.pick = { current: frame.id, ...(alternates.length ? { alternates } : {}) }
  return frame
}

/** Apply as one undo step: "apply edits as v4". */
export async function applyEditedStep(store: DocumentStore, shotId: string, parentId: string, out: Edited): Promise<Frame | undefined> {
  let made: Frame | undefined
  const next = Math.max(0, ...framesOf(store.get(), shotId).map((f) => f.version)) + 1
  await updateDoc(store, (d) => { made = applyEdited(d, shotId, parentId, out) }, `apply edits as v${next}`)
  return made
}

// ── A canvas picture's versions (features/edit-canvas-pictures.clan) ──
// The picture's versions are frames owned by its canvas node (Frame.node). v1, kind original, is the
// picture as it was before its first edit, written with the first Apply. The picture shows the version
// with the latest picked_at; the canvas element mirrors it (CanvasController.syncPictureVersions). A
// ref on the node follows the version shown, and what was made from the picture it showed is marked to
// check, as when a name moves. Each is one updateDoc, so one undo step takes all of it back.

/** The picture on the canvas as it is now: its node, its picture and size. */
export interface CanvasPicture { nodeId: string; sha: string; w?: number; h?: number }

/** An ISO time after `after` (the picture's latest pick), so a new pick is always the latest. */
function pickTime(now: string, after: string | undefined): string {
  if (!after || now > after) return now
  return new Date(Date.parse(after) + 1).toISOString()
}

/** The ref on the node follows the picture it now shows; what was made from the old one is marked. */
function followPicture(d: ProductionDocument, nodeId: string, from: string, to: Frame, now: string) {
  if (from === to.asset) return
  const ref = refsList(d).find((r) => r.node === nodeId)
  if (ref) {
    ref.asset = to.asset
    markStale(d, from, { kind: 'ref', id: ref.id }, `@${nameOf(ref)} now shows v${to.version} of its picture.`, now)
  } else {
    markStale(d, from, { kind: 'frame', id: to.id }, `The picture it was made from now shows v${to.version}.`, now)
  }
}

/** v1: the picture as it was on the canvas before its first edit, kept so it can be picked again. */
function keepOriginal(d: ProductionDocument, pic: CanvasPicture, now: string): Frame {
  const shown = currentPictureFrame(d, pic.nodeId)
  if (shown) return shown
  const f: Frame = { id: newUlidId('frame'), v: 1, field_v: {}, node: pic.nodeId, picked_at: now, version: 1, kind: 'original', asset: pic.sha }
  d.frames[f.id] = f
  return f
}

function applyPictureEdited(d: ProductionDocument, pic: CanvasPicture, out: Edited, now = new Date().toISOString()): Frame | undefined {
  if (!d.assets[out.sha]) {
    d.assets[out.sha] = { sha256: out.sha, kind: 'image', mime: 'image/png' as Mime, bytes: out.bytes, w: out.w, h: out.h,
      origin: 'edited' }
  }
  const parent = keepOriginal(d, pic, now)
  inheritRights(d, out.sha, parent.asset)
  const versions = pictureVersions(d, pic.nodeId)
  const frame: Frame = {
    id: newUlidId('frame'),
    v: 1,
    field_v: {},
    node: pic.nodeId,
    picked_at: pickTime(now, versions.map((f) => f.picked_at ?? '').sort().at(-1)),
    version: Math.max(0, ...versions.map((f) => f.version)) + 1,
    parent_id: parent.id,
    kind: 'edited',
    asset: out.sha,
    crew: 'rhea',
    ...(out.edits?.length ? { edits: out.edits } : {}),
  }
  d.frames[frame.id] = frame
  keepStack(d, frame, out)
  followPicture(d, pic.nodeId, parent.asset, frame, now)
  return frame
}

/** Apply on a canvas picture as one undo step: "apply edits to the picture as v2". Its v1 is kept first, as
 *  the app's own write (not a step): the undo takes v2 back to v1, which the canvas then shows again, after
 *  a reload too (the canvas keeps only the picture it shows). */
export async function applyPictureEditedStep(store: DocumentStore, pic: CanvasPicture, out: Edited): Promise<Frame | undefined> {
  if (!currentPictureFrame(store.get(), pic.nodeId)) await systemUpdate(store, (d) => { keepOriginal(d, pic, new Date().toISOString()) }, 'keep the picture as it was')
  let made: Frame | undefined
  const next = Math.max(1, ...pictureVersions(store.get(), pic.nodeId).map((f) => f.version)) + 1
  await updateDoc(store, (d) => { made = applyPictureEdited(d, pic, out) }, `apply edits to the picture as v${next}`)
  return made
}

/** Show an earlier (or later) version of a canvas picture again: it becomes the latest picked. */
function pickPictureVersion(d: ProductionDocument, frameId: string, now = new Date().toISOString()): boolean {
  const f = d.frames[frameId]
  if (!f?.node) return false
  const shown = currentPictureFrame(d, f.node)
  if (!shown || shown.id === f.id) return false
  f.picked_at = pickTime(now, shown.picked_at)
  followPicture(d, f.node, shown.asset, f, now)
  return true
}

export function pickPictureVersionStep(store: DocumentStore, frameId: string) {
  const f = store.get().frames[frameId]
  return updateDoc(store, (d) => { pickPictureVersion(d, frameId) }, `show v${f?.version ?? ''} of the picture`)
}

// ── A size's versions (features/art-director.clan, slice B) ──
// The editor works on a size's plate (its picture without type). Its versions are frames with the size's size_id: the
// plate as it was made is kept first (Wren's, kind generated or mock), then each Apply is an edited version. The size's
// plate becomes the edited picture and the size is marked edited (Update sizes and the other remakes leave it alone
// unless asked); the caller then lays the type again on it (campaign/make.ts sendSize with retype). Other sizes are
// never touched.

/** The size's plate as it was made, kept as a version before its first edit (or the version it already is). */
function keepSizePlate(d: ProductionDocument, sizeId: string): Frame | undefined {
  const size = d.sizes[sizeId]
  if (!size?.plate) return undefined
  const shown = currentSizeFrame(d, size)
  if (shown) return shown
  const f: Frame = {
    id: newUlidId('frame'), v: 1, field_v: {}, size_id: sizeId,
    version: Math.max(0, ...sizeVersions(d, sizeId).map((x) => x.version)) + 1,
    kind: d.assets[size.plate]?.origin === 'mock' ? 'mock' : 'generated', asset: size.plate, crew: 'wren',
    ...(size.job_id && d.jobs[size.job_id] ? { job_id: size.job_id } : {}),
  }
  d.frames[f.id] = f
  return f
}

export function applySizeEdited(d: ProductionDocument, sizeId: string, out: Edited, by?: PersonRef, now = new Date().toISOString()): Frame | undefined {
  const size = d.sizes[sizeId]
  if (!size?.plate) return undefined
  if (!d.assets[out.sha]) {
    d.assets[out.sha] = { sha256: out.sha, kind: 'image', mime: 'image/png' as Mime, bytes: out.bytes, w: out.w, h: out.h, origin: 'edited' }
  }
  const parent = keepSizePlate(d, sizeId)
  inheritRights(d, out.sha, parent?.asset ?? size.plate)
  const frame: Frame = {
    id: newUlidId('frame'), v: 1, field_v: {}, size_id: sizeId,
    version: Math.max(0, ...sizeVersions(d, sizeId).map((x) => x.version)) + 1,
    ...(parent ? { parent_id: parent.id } : {}),
    kind: 'edited', asset: out.sha, crew: 'rhea',
    ...(out.edits?.length ? { edits: out.edits } : {}),
  }
  d.frames[frame.id] = frame
  keepStack(d, frame, out)
  size.plate = out.sha
  size.edited = { frame: frame.id, ...(by ? { by } : {}), at: now }
  return frame
}

/** Apply on a size as one undo step: "apply edits to the size as v2". Its plate as made is kept first, as the app's own
 *  write (not a step), so the undo takes the size back to it. */
export async function applySizeEditedStep(store: DocumentStore, sizeId: string, out: Edited, by?: PersonRef): Promise<Frame | undefined> {
  if (!currentSizeFrame(store.get(), store.get().sizes[sizeId])) await systemUpdate(store, (d) => { keepSizePlate(d, sizeId) }, 'keep the size as it was made')
  let made: Frame | undefined
  const next = Math.max(1, ...sizeVersions(store.get(), sizeId).map((f) => f.version)) + 1
  await updateDoc(store, (d) => { made = applySizeEdited(d, sizeId, out, by) }, `apply edits to sizes[${sizeId}] as v${next}`)
  return made
}

/** Show another version of a size: its plate becomes that picture (edited when the version is an edit). The caller lays
 *  the type again. */
export function pickSizeVersion(d: ProductionDocument, frameId: string, by?: PersonRef, now = new Date().toISOString()): boolean {
  const f = d.frames[frameId]
  const size = f?.size_id ? d.sizes[f.size_id] : undefined
  if (!f || !size || currentSizeFrame(d, size)?.id === f.id) return false
  size.plate = f.asset
  if (f.kind === 'edited') size.edited = { frame: f.id, ...(by ? { by } : {}), at: now }
  else delete size.edited
  return true
}

export function pickSizeVersionStep(store: DocumentStore, frameId: string, by?: PersonRef) {
  const f = store.get().frames[frameId]
  return updateDoc(store, (d) => { pickSizeVersion(d, frameId, by) }, `show v${f?.version ?? ''} of sizes[${f?.size_id ?? ''}]`)
}
