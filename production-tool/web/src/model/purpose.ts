// What a job is for, kept in the document (contract 3: jobs[id].purpose, node
// and inputs), so its result lands in the right place after a reload, in
// another browser, or (later) on the server. It was ProjectUi.jobCtx.
//
//   purpose  the kind and how, in words: "frame next", "clip", "stitch"
//   node     where it runs: the shot (frame, clip), the storyboard (shot_list),
//            the video (stitch), the sketch area (sketch); a canvas Generate
//            names its own canvas node
//   inputs   what it builds on: the frame or take it is a new version of, the
//            notes it fixes

import type { AudioOwner, DocJob, Id, JobInputRow, LinkEndpoint, ProductionDocument } from '../contracts/types'
import { mainScript, mainStoryboard, mainVideo } from './selectors'

export type FrameHow = 'first' | 'next' | 'rest' | 'chain' | 'again' | 'update'

/** What the Image editor works on (features/edit-canvas-pictures.clan): a shot's frame, a picture on the
 *  canvas (its pic or gen node id), or one size of an Art Director set (features/art-director.clan, slice B:
 *  its picture without type, the plate). */
export type EditTarget = { kind: 'shot'; shotId: Id } | { kind: 'picture'; nodeId: string } | { kind: 'size'; sizeId: Id }

export type JobPurpose =
  | { for: 'canvas' }
  /** storyboardId: the storyboard it plans (absent: the main one; features/canvas-nodes.clan, more than one storyboard). */
  | { for: 'shot_list'; storyboardId?: Id }
  /** how: first (frame 1), next (Next frame →), rest (Draw the rest), chain (Draw the rest moving on),
   *  again (Regenerate or a region edit), update (Update what follows). fixReviewIds: a "Fix it in the
   *  shot" edit; when it lands, a clip is made from it for these notes (jobs/fix.ts). */
  | { for: 'frame'; shotId: Id; parentFrameId?: Id; how?: FrameHow; fixReviewIds?: Id[] }
  /** endFrameId: the next shot's frame the clip ends on (features/connected-video.clan, a continue join).
   *  endsOnTake: Remake just this shot, landing on its window's out still (the take it remakes). */
  | { for: 'clip'; shotId: Id; parentTakeId?: Id; reviewIds?: Id[]; endFrameId?: Id; endsOnTake?: Id }
  /** One take of a run of shots (features/connected-video.clan): it lands as one generation of the box. */
  | { for: 'run'; videoId: Id; runId: Id }
  /** Change this… (features/make-and-edit.clan): a new take of `parentId` with one thing changed (the
   *  request's remakeWith). It lands beside its parent, never in the cut. */
  | { for: 'remake'; videoId: Id; parentId: Id }
  /** videoId: the video it renders (absent: the main one). */
  | { for: 'stitch'; videoId?: Id }
  /** A Generate on a sketch area (features/frame-aspect.clan): it lands as a frame made from the sketch. */
  | { for: 'sketch'; sketchId: Id }
  /** Change this frame (features/frame-change-edit.clan): a proposal on the shot's frame `parentFrameId`,
   *  landed unpicked until Apply or Keep both (jobs/frameEdit.ts). */
  | { for: 'frame_edit'; shotId: Id; parentFrameId?: Id; mode?: 'redraw' }
  /** An Image editor action (features/image-editor.clan) on a shot's frame or a canvas picture
   *  (features/edit-canvas-pictures.clan), from its version `parentFrameId` when it has one: Fill area,
   *  Change whole frame or Upscale. Its result lands nowhere: the
   *  editor shows it as a layer, and only Apply as new version makes a frame. The job's node is the shot,
   *  or the canvas node (a group endpoint, as a canvas Generate's). */
  | { for: 'image_edit'; target: EditTarget; parentFrameId?: Id }
  /** Skye drafts or rewrites one item of a script (features/script-editor.clan). */
  | { for: 'write'; scriptId?: Id }
  /** One size of a format set (features/campaign-formats.clan): it lands as the size's picture (a film's
   *  cutdown: its render). */
  | { for: 'size'; setId: Id; sizeId: Id }
  /** The size planner's plan of some sizes of a set (features/art-director.clan, slice C): it lands on each size still
   *  waiting on it (Size.plan), which is then made with it. */
  | { for: 'size_plan'; setId: Id }
  /** The master of a set split into layers (features/delayering.clan, phase 2c): the paid split, then its free read; the
   *  read (or the split, when the read fails) lands as the set's master stack (format_set.master.stack_id). */
  | { for: 'master_layers'; setId: Id; step: 'split' | 'read' }
  /** Dex's plan of a film's lengths and shapes (phases 5 and 6): it lands nowhere; the sheet shows it. */
  | { for: 'film_plan'; videoId: Id }
  /** A film's shot made again for a shape (phase 6: Aleph 2's new edges, or Remake for vertical), kept in
   *  format_sets[setId].reframes[key]; the sizes that use it render again. */
  | { for: 'reframe'; setId: Id; key: string }
  /** Nell reads a document once (features/claude-layer.clan item 5): it lands its excerpt on the document. */
  | { for: 'read'; documentId: Id }
  /** Nell reads a video or audio file once (features/pt-media-inputs.clan): a video's stills and card land on the media
   *  node; an audio file's read only confirms its length. `hear`: it is sent to ElevenLabs to be written down
   *  (features/audio-inputs.clan). */
  | { for: 'media_read'; mediaId: Id; hear?: boolean }
  /** Claude checks a picture the Producer made (features/pt-producer.clan; jobs/check.ts): an op `frame` job that lands
   *  nothing; the run reads its answer. Its node is the storyboard the picture is for. */
  | { for: 'picture_check'; storyboardId: Id }
  /** One sound of a film or a radio ad (features/audio-studio.clan): it lands as a take of the cue, picked. */
  | { for: 'cue'; cueId: Id }
  /** A made line listened to against its script: it lands as the take's check. */
  | { for: 'listen'; takeId: Id }
  /** A film's or a radio ad's sound mixed: this browser keeps its report and files (JobLocal.mix). */
  | { for: 'sound_mix'; owner: AudioOwner }
  /** The voices to pick from: this browser keeps the list (JobLocal.voices). */
  | { for: 'voices' }
  /** A plan or a review of an ad's sound, and other ways to say a line (audio/help.ts): this browser keeps the answer. */
  | { for: 'sound_plan'; owner: AudioOwner }
  | { for: 'sound_review'; owner: AudioOwner }
  | { for: 'readings'; cueId: Id }

export type Purpose = JobPurpose['for']

/** The input row of the frame a clip ends on (a frame, or a take whose window's out still it lands on). */
export const LAST_FRAME = 'last frame'

const HOWS: readonly string[] = ['first', 'next', 'rest', 'chain', 'again', 'update']

/** The words a purpose is kept as. */
export function purposeWords(p: JobPurpose): string {
  if (p.for === 'size') return `size ${p.sizeId}`
  if (p.for === 'cue') return `cue ${p.cueId}`
  if (p.for === 'listen') return `listen ${p.takeId}`
  if (p.for === 'readings') return `readings ${p.cueId}`
  if (p.for === 'reframe') return `reframe ${p.key}`
  if (p.for === 'master_layers') return `master_layers ${p.step}`
  if (p.for === 'run') return `run ${p.runId}`
  if (p.for === 'remake') return `remake ${p.parentId}`
  if (p.for === 'image_edit' && p.target.kind === 'size') return `image_edit ${p.target.sizeId}`  // its node is the set
  if (p.for === 'frame_edit' && p.mode) return `frame_edit ${p.mode}`  // Redraw frame (features/frame-edit-or-redraw.clan)
  return p.for === 'frame' && p.how ? `frame ${p.how}` : p.for
}

/** The node a job runs for. */
export function purposeNode(d: ProductionDocument, p: JobPurpose, jobId: Id): LinkEndpoint {
  switch (p.for) {
    case 'frame':
    case 'clip':
    case 'frame_edit':
      return { kind: 'shot', id: p.shotId }
    case 'image_edit':
      if (p.target.kind === 'size') return { kind: 'format_set', id: d.sizes?.[p.target.sizeId]?.set_id ?? p.target.sizeId }
      return p.target.kind === 'shot' ? { kind: 'shot', id: p.target.shotId } : { kind: 'group', id: p.target.nodeId }
    case 'shot_list':
      return { kind: 'storyboard', id: (p.storyboardId && d.storyboards[p.storyboardId] ? p.storyboardId : mainStoryboard(d)!.id) }
    case 'stitch':
      return { kind: 'video', id: (p.videoId && d.videos[p.videoId] ? p.videoId : mainVideo(d)!.id) }
    case 'sketch':
      return { kind: 'sketch', id: p.sketchId }
    case 'write':
      return { kind: 'script', id: p.scriptId ?? mainScript(d)!.id }
    case 'size':
    case 'size_plan':
    case 'master_layers':
    case 'reframe':
      return { kind: 'format_set', id: p.setId }
    case 'film_plan':
    case 'run':
    case 'remake':
      return { kind: 'video', id: p.videoId }
    case 'picture_check':
      return { kind: 'storyboard', id: p.storyboardId }
    case 'read':
      return { kind: 'document', id: p.documentId }
    case 'media_read':
      return { kind: 'media', id: p.mediaId }
    case 'cue':
    case 'readings':
    case 'listen': {
      const cueId = p.for !== 'listen' ? p.cueId : d.audio_takes?.[p.takeId]?.cue_id
      const owner = cueId ? d.audio_cues?.[cueId]?.owner : undefined
      return owner ? { kind: owner.kind, id: owner.id } : { kind: 'group', id: jobId }
    }
    case 'sound_mix':
    case 'sound_plan':
    case 'sound_review':
      return { kind: p.owner.kind, id: p.owner.id }
    default:
      // A Generate on today's canvas runs for the selection; its result is the canvas node named by the job's id.
      return { kind: 'group', id: jobId }
  }
}

/** The input row of a recording sent to be written down: what its card reads its state from. */
export const HEARD_BY = 'written down by ElevenLabs'
/** The input rows a purpose keeps (what the job is a new version of, the notes it fixes). */
export function purposeInputs(p: JobPurpose): JobInputRow[] {
  const rows: JobInputRow[] = []
  if (p.for === 'media_read' && p.hear) rows.push({ kind: 'media', ref: p.mediaId, used_as: HEARD_BY, included: true })
  if ((p.for === 'frame' || p.for === 'frame_edit' || p.for === 'image_edit') && p.parentFrameId) rows.push({ kind: 'frame', ref: p.parentFrameId, used_as: 'new version of', included: true })
  if (p.for === 'clip' && p.parentTakeId) rows.push({ kind: 'generation', ref: p.parentTakeId, used_as: 'new version of', included: true })
  if (p.for === 'remake') rows.push({ kind: 'generation', ref: p.parentId, used_as: 'new version of', included: true })
  if (p.for === 'clip' && p.endFrameId) rows.push({ kind: 'frame', ref: p.endFrameId, used_as: LAST_FRAME, included: true })
  if (p.for === 'clip' && p.endsOnTake) rows.push({ kind: 'generation', ref: p.endsOnTake, used_as: LAST_FRAME, included: true })
  for (const r of (p.for === 'frame' ? p.fixReviewIds : p.for === 'clip' ? p.reviewIds : undefined) ?? []) {
    rows.push({ kind: 'note', ref: r, used_as: 'note to fix', included: true })
  }
  return rows
}

/** What a job in the document was for; null for a job whose purpose this build does not know. */
export function purposeOf(j: Pick<DocJob, 'purpose' | 'node' | 'inputs'>): JobPurpose | null {
  const [kind, how] = (j.purpose ?? '').split(' ')
  const notes = (j.inputs ?? []).filter((r) => r.kind === 'note' && r.ref).map((r) => r.ref!)
  const parent = (k: JobInputRow['kind']) => (j.inputs ?? []).find((r) => r.kind === k && r.used_as === 'new version of')?.ref
  switch (kind) {
    case 'shot_list':
      return j.node?.kind === 'storyboard' && j.node.id ? { for: 'shot_list', storyboardId: j.node.id } : { for: 'shot_list' }
    case 'stitch':
      return j.node?.kind === 'video' && j.node.id ? { for: 'stitch', videoId: j.node.id } : { for: 'stitch' }
    case 'canvas':
      return { for: kind }
    case 'picture_check':
      return j.node?.kind === 'storyboard' ? { for: 'picture_check', storyboardId: j.node.id } : null
    case 'cue':
      return how ? { for: 'cue', cueId: how } : null
    case 'listen':
      return how ? { for: 'listen', takeId: how } : null
    case 'readings':
      return how ? { for: 'readings', cueId: how } : null
    case 'sound_mix':
    case 'sound_plan':
    case 'sound_review':
      return j.node?.kind === 'video' || j.node?.kind === 'radio' ? { for: kind, owner: { kind: j.node.kind, id: j.node.id } } : null
    case 'voices':
      return { for: 'voices' }
    case 'write':
      return j.node.kind === 'script' ? { for: 'write', scriptId: j.node.id } : { for: 'write' }
    case 'size':
      return j.node?.kind === 'format_set' && how ? { for: 'size', setId: j.node.id, sizeId: how } : null
    case 'reframe':
      return j.node?.kind === 'format_set' && how ? { for: 'reframe', setId: j.node.id, key: how } : null
    case 'size_plan':
      return j.node?.kind === 'format_set' ? { for: 'size_plan', setId: j.node.id } : null
    case 'master_layers':
      return j.node?.kind === 'format_set' && (how === 'split' || how === 'read') ? { for: 'master_layers', setId: j.node.id, step: how } : null
    case 'film_plan':
      return j.node?.kind === 'video' ? { for: 'film_plan', videoId: j.node.id } : null
    case 'read':
      return j.node?.kind === 'document' ? { for: 'read', documentId: j.node.id } : null
    case 'media_read':
      return j.node?.kind === 'media' ? { for: 'media_read', mediaId: j.node.id } : null
    case 'run':
      return j.node?.kind === 'video' && how ? { for: 'run', videoId: j.node.id, runId: how } : null
    case 'remake':
      return j.node?.kind === 'video' && how ? { for: 'remake', videoId: j.node.id, parentId: how } : null
    case 'frame': {
      if (j.node.kind !== 'shot') return null
      const p: JobPurpose = { for: 'frame', shotId: j.node.id }
      const pf = parent('frame')
      if (pf) p.parentFrameId = pf
      if (how && HOWS.includes(how)) p.how = how as FrameHow
      if (notes.length) p.fixReviewIds = notes
      return p
    }
    case 'sketch':
      return j.node.kind === 'sketch' ? { for: 'sketch', sketchId: j.node.id } : null
    case 'frame_edit': {
      if (j.node.kind !== 'shot') return null
      const pf = parent('frame')
      return { for: kind, shotId: j.node.id, ...(pf ? { parentFrameId: pf } : {}), ...(how === 'redraw' ? { mode: 'redraw' as const } : {}) }
    }
    case 'image_edit': {
      const pf = parent('frame')
      const target: EditTarget | null = j.node.kind === 'shot' ? { kind: 'shot', shotId: j.node.id } : j.node.kind === 'group' ? { kind: 'picture', nodeId: j.node.id }
        : j.node.kind === 'format_set' && how?.startsWith('size_') ? { kind: 'size', sizeId: how } : null
      return target ? { for: kind, target, ...(pf ? { parentFrameId: pf } : {}) } : null
    }
    case 'clip': {
      if (j.node.kind !== 'shot') return null
      const p: JobPurpose = { for: 'clip', shotId: j.node.id }
      const pt = parent('generation')
      if (pt) p.parentTakeId = pt
      if (notes.length) p.reviewIds = notes
      const end = (j.inputs ?? []).find((r) => r.kind === 'frame' && r.used_as === LAST_FRAME)?.ref
      if (end) p.endFrameId = end
      const onTake = (j.inputs ?? []).find((r) => r.kind === 'generation' && r.used_as === LAST_FRAME)?.ref
      if (onTake) p.endsOnTake = onTake
      return p
    }
    default:
      return null
  }
}
