// What the Image editor works on (features/edit-canvas-pictures.clan): a shot's frame, or a picture on
// the canvas. Everything that differs between the two is resolved here, once, so the editor reads one
// shape: the versions and the one open, the picture's size, the words, the job's purpose, and how Apply
// and a version pick are written. The tools, masks, layers and actions do not know which it is.

import type { Frame, ProductionDocument, Shot, Size } from '../../contracts/types'
import type { EditTarget, JobPurpose } from '../../model/purpose'
import { currentFrame, currentPictureFrame, currentSizeFrame, framesOf, mainStoryboard, pictureVersions, refsList, shotsOf, sizeVersions } from '../../model/selectors'
import { formatById, shortName, sizeWords } from '../../campaign/formats'
import { nameOf } from '../../lib/names'
import { ratioAspect } from '../../jobs/select'

/** A canvas picture as the canvas shows it now (before its first edit, the document has no version of it). */
export interface PictureNow { sha: string; w?: number; h?: number }

export interface Subject {
  target: EditTarget
  /** Its versions, v1 first (a picture before its first edit has none). */
  versions: Frame[]
  /** The version open now, if any. */
  current?: Frame
  /** The picture being edited. */
  sha?: string
  /** The version number shown ("v2"); a picture with no versions yet is v1. */
  version: number
  /** Where the edits not applied yet are kept (ProjectUi.imageEdits): the open version, else the picture's node. */
  sessionKey?: string
  /** The picture's shape (width / height) when its size is not known yet. */
  aspect: number
  /** The frame's ratio, locked while cropping (a shot's storyboard); a picture keeps its own shape. */
  ratio?: string
  /** What the bar says beside the title instead of the ratio (a size: "1080 × 1920 px · without type"). */
  meta?: string
  /** The editor's title and what the send tray calls it ("Frame 2 · Close up", "@baby_front"). */
  title: string
  label: string
  /** The back button's words. */
  back: string
  /** Where Apply puts the result, for the line under the edits. */
  applyWhere: string
  /** The jobs this picture was made by (an action's parents). */
  parents: string[]
  purpose: Extract<JobPurpose, { for: 'image_edit' }>
  /** A shot's neighbours, for ← → (a picture has none). */
  prev?: { id: string; title: string }
  next?: { id: string; title: string }
}

const capital = (s: string) => s.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())
export const shotTitle = (s: Shot | undefined, n: number) => `Frame ${n} · ${capital(s?.camera.size ?? 'shot')}`

/** A size's name in the editor ("Story 9:16"): its format's short name. */
export function sizeTitle(s: Size): string {
  const f = formatById(s.format.format_id)
  return f ? shortName(f.format) : s.format.format_id
}

/** The sizes of a set the editor can open, in rank order: made pictures with a plate (their picture without type). */
export function editableSizes(d: ProductionDocument, setId: string): Size[] {
  return Object.values(d.sizes ?? {}).filter((s) => s.set_id === setId && s.media === 'image' && !!s.plate)
    .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0))
}

/** One size of an Art Director set (features/art-director.clan, slice B): its plate, its versions (frames with its
 *  size_id), ‹ › to the set's other sizes, and Back to the Art Director screen. */
function sizeSubject(d: ProductionDocument, target: Extract<EditTarget, { kind: 'size' }>): Subject | undefined {
  const size = d.sizes?.[target.sizeId]
  const sha = size?.plate
  if (!size || size.media !== 'image' || !sha) return undefined
  const versions = sizeVersions(d, size.id)
  const current = currentSizeFrame(d, size)
  const a = d.assets[sha]
  const all = editableSizes(d, size.set_id)
  const index = all.findIndex((s) => s.id === size.id)
  const prev = index > 0 ? all[index - 1] : undefined
  const next = index >= 0 ? all[index + 1] : undefined
  const f = formatById(size.format.format_id)
  const name = sizeTitle(size)
  const made = current?.job_id ?? size.job_id
  return {
    target, versions, current, sha,
    version: current?.version ?? Math.max(0, ...versions.map((v) => v.version)) + 1,
    sessionKey: current?.id ?? `${size.id}:${sha}`,
    aspect: a?.w && a?.h ? a.w / a.h : size.delivery.width / size.delivery.height,
    meta: `${f ? sizeWords(f.format) : `${size.delivery.width}×${size.delivery.height}`} · without type`,
    title: name, label: name, back: 'Art Director',
    applyWhere: 'lays the type again on this size only',
    parents: made && d.jobs[made] ? [made] : [],
    purpose: { for: 'image_edit', target, ...(current ? { parentFrameId: current.id } : {}) },
    ...(prev ? { prev: { id: prev.id, title: sizeTitle(prev) } } : {}),
    ...(next ? { next: { id: next.id, title: sizeTitle(next) } } : {}),
  }
}

/** The subject of a target, or undefined when it is gone (the shot deleted, the picture not on the canvas). */
export function subjectOf(d: ProductionDocument, target: EditTarget, now?: PictureNow): Subject | undefined {
  if (target.kind === 'shot') {
    const sbId = d.shots[target.shotId]?.storyboard_id
    const shots = shotsOf(d, sbId)
    const index = shots.findIndex((s) => s.id === target.shotId)
    const shot = shots[index]
    if (!shot) return undefined
    const versions = framesOf(d, shot.id)
    const current = currentFrame(d, shot) ?? versions.at(-1)
    const ratio = (sbId && d.storyboards[sbId]?.ratio) || mainStoryboard(d)?.ratio || '16:9'
    const prev = shots[index - 1]
    const next = shots[index + 1]
    return {
      target, versions, current, sha: current?.asset, version: current?.version ?? 0, sessionKey: current?.id,
      aspect: ratioAspect(ratio), ratio,
      title: shotTitle(shot, index + 1), label: `Frame ${index + 1}`, back: 'Storyboard',
      applyWhere: `updates shot ${index + 1} on the storyboard`,
      parents: current?.job_id ? [current.job_id] : [],
      purpose: { for: 'image_edit', target, ...(current ? { parentFrameId: current.id } : {}) },
      ...(prev ? { prev: { id: prev.id, title: shotTitle(prev, index) } } : {}),
      ...(next ? { next: { id: next.id, title: shotTitle(next, index + 2) } } : {}),
    }
  }
  if (target.kind === 'size') return sizeSubject(d, target)
  const versions = pictureVersions(d, target.nodeId)
  const current = currentPictureFrame(d, target.nodeId)
  const sha = current?.asset ?? now?.sha
  if (!sha) return undefined
  const a = d.assets[sha]
  const w = a?.w ?? now?.w
  const h = a?.h ?? now?.h
  const ref = refsList(d).find((r) => r.node === target.nodeId)
  const name = ref ? `@${nameOf(ref)}` : 'Picture'
  // A result on the canvas is named by its job's id: that job made it.
  const made = d.jobs[target.nodeId] ? [target.nodeId] : []
  return {
    target, versions, current, sha, version: current?.version ?? 1, sessionKey: current?.id ?? target.nodeId,
    aspect: w && h ? w / h : 1,
    title: name, label: name, back: 'Canvas',
    applyWhere: 'puts it in place on the canvas',
    parents: current?.job_id ? [current.job_id] : made,
    purpose: { for: 'image_edit', target, ...(current ? { parentFrameId: current.id } : {}) },
  }
}
