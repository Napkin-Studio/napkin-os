// Clips and the ad, as requests. Shared by the Film stage, "Fix it in the shot"
// (jobs/fix.ts) and "Update what follows" (jobs/follow.ts). The clip in a shot
// is its video's cut item for it (its edl pick: the video its storyboard renders,
// selectors videoOfShot); the ad is a render of a video (contract 3).

import { clipJobMedia, offersMotionStills } from './mediaSend'
import type { AssetRef, ClipQuality, Config, Frame, Generation, Id, JobInput, JobInputRef, JobOfferRef, ModelChoice, ProductionDocument, Shot, StitchTransition } from '../contracts/types'
import { clipRefCapacity, DEFAULT_QUALITY, resolveQuality } from '../capabilities'
import { systemUpdate } from '../doc/store'
import type { JobPurpose } from '../model/purpose'
import { currentTake, cutItemFor, mainVideo, shotSegment, shotsOf, storyboardOfVideo, videoOfShot } from '../model/selectors'
import { clipText } from '../lib/guard'
import { assetRef } from './assets'
import type { FrameDeps } from './frames'
import { selectedFrame } from './frames'
import { jobShot, refsFor } from './select'
import { candidateInputs, inputFields, jobCandidates, keptForRemake } from './candidates'
import { shotFromWords } from './clipMode'
import { LAST_FRAME } from '../model/purpose'
import { takeTiming } from './takeTiming'
import { liveGet } from '../model/live'
import { checkFronts } from '../lib/names'
import { isLayoutGuide, MADE_WITH_LAYOUT, madeWithLayout } from './layoutGuides'
import { startPicture } from './startFrame'
import { castShot, withoutOfferedCast } from './cast'
import { lookShot } from './looks'
import { bridgesFor, framesLikeness } from '../lib/frameLikeness'

export { jobShot }

/** The take in the cut for a shot now (its edl item's pick, in `videoId`, else its own video). */
export function selectedTake(d: ProductionDocument, shotId: string, videoId?: string): Generation | undefined {
  return currentTake(d, shotId, videoId ?? videoOfShot(d, shotId)?.id ?? mainVideo(d)?.id)
}

/** The ratio a clip or the ad is made at: the video's, else its storyboard's. */
function ratioOf(d: ProductionDocument, videoId: string | undefined, storyboardId?: string) {
  const v = videoId ? d.videos[videoId] : undefined
  return v?.ratio ?? (storyboardId ? d.storyboards[storyboardId]?.ratio : undefined) ?? storyboardOfVideo(d, v?.id)?.ratio
}

/** The quality a video's clips are made at unless a send picks another (features/clip-quality.clan): the
 *  video's default, set in the Film editor's bar; standard when it has none. */
export function videoQuality(d: ProductionDocument, videoId: string | undefined): ClipQuality {
  return (videoId && d.videos[videoId]?.quality) || DEFAULT_QUALITY
}

/** The quality a shot's clips default to: its video's. */
export function shotQuality(d: ProductionDocument, shotId: string, videoId?: string): ClipQuality {
  return videoQuality(d, videoId ?? videoOfShot(d, shotId)?.id ?? mainVideo(d)?.id)
}

/** Where a shot's clip comes from: its picked frame, or (straight from the script, ui-behaviour 3.5) its words. */
export type ClipSource = 'frame' | 'words' | null

/** What a shot's clip would be made from now: its frame when it has one; its words when the video makes
 *  clips straight from the script and the shot has words; else nothing yet (null). */
export function clipSource(d: ProductionDocument, shotId: string, fromWords: boolean): ClipSource {
  const shot = d.shots[shotId]
  if (!shot) return null
  if (selectedFrame(d, shot.id)) return 'frame'
  return fromWords && (shot.action ?? '').trim() ? 'words' : null
}

/**
 * A clip for a shot from its picked storyboard frame, on `modelChoice` when the participant picked one.
 * A shot with no frame yet in a video made straight from the script (ui-behaviour 3.5) is made from its
 * words alone (the model's text-to-video; the relay sends it to the sheet's textEndpoint). `fromWords`
 * overrides what the video says (absent: the video's clip mode, jobs/clipMode.ts). `endShotId`: the clip
 * ends on that shot's picked frame (lastFrame; features/connected-video.clan, only on a continue join).
 */
export async function makeClip(
  deps: FrameDeps,
  shotId: string,
  extra: { text?: string; reviewIds?: string[]; parentTake?: Generation; followRun?: string; modelChoice?: ModelChoice; videoId?: string; fromWords?: boolean; quality?: ClipQuality; endShotId?: Id; config?: Config } = {},
): Promise<string> {
  const d = liveGet(deps.doc)
  const shot = d.shots[shotId]
  if (!shot) throw new Error('That shot is gone.')
  // A bare @key in the words it sends needs a live front (lib/names.ts), checked before anything is sent.
  checkFronts(d, deps.doc.get(), `${shot.action ?? ''}\n${shot.direction ?? ''}\n${extra.text ?? ''}`)
  const frame = selectedFrame(d, shot.id)
  // No storyboard frame: a Bin picture linked in as its start frame (the Make room's well) starts it.
  const start = frame ? undefined : startPicture(d, shot.id)
  const fromWords = extra.fromWords ?? shotFromWords(d, shot.id, extra.videoId)
  const source = start ? 'frame' : clipSource(d, shot.id, fromWords)
  if (!source) throw new Error(fromWords ? 'This shot has no frame and no words yet.' : 'This shot has no frame yet.')
  const image = frame ? await assetRef(deps.relay, frame.asset) : start ? await assetRef(deps.relay, start.sha) : undefined
  const text = extra.text?.trim()
  // What the shot asks for, and what else is in reach for Claude to pick from (jobs/candidates.ts); a remake of the same
  // clip keeps what Claude added to it last time, unless the shot's words or camera changed (features/pt-claude-picks.clan).
  const kept = extra.parentTake?.job_id ? keptForRemake(d, shot.id, extra.parentTake.job_id) : []
  // A motion the clip's model cannot take as itself goes as words and 3 stills, offered (features/pt-media-inputs.clan). On
  // Auto (no pick) they are offered too: the relay may pick a model that takes the file, and Claude adds a still only with a reason.
  const motionStills = offersMotionStills(extra.modelChoice, !!(frame || start))
  const own = await refsFor(deps.relay, d, shot, text, { ui: deps.ui.get(), kept, motionStills })
  const refs = own.refs
  // A shot of an unnamed person ("a flatmate") is offered no character picture, and says the person is someone else (R4-F2).
  const offered = withoutOfferedCast(d, shot, own.offered).offered.filter((o) => o.asset.sha256 !== image?.sha256)
  // Belt and braces (the owner's @on ad came out a generic person, 2026-11): a clip made from words alone
  // (no frame) that names a required character cannot carry it on a model without refsWithoutFrame, so refuse
  // here with a clear message rather than submit a character-less job. The Make room makes a frame first; this
  // fires on the bulk "straight from the script" paths, which pass `config`. Offered refs do not count, and a
  // words clip with no cast is left alone.
  if (source === 'words' && (extra.modelChoice || extra.config)
      && refs.some((r) => r.role === 'character')
      && !clipRefCapacity(extra.modelChoice, false, extra.config).carries) {
    throw new Error("Can't use references without a start frame")
  }
  const ratio = ratioOf(d, videoOfShot(d, shot.id, extra.videoId)?.id, shot.storyboard_id)
  // The frame it lands on: only from a frame of its own (a clip from words takes none).
  const end = extra.endShotId && image ? selectedFrame(d, extra.endShotId) : undefined
  const lastFrame = end ? await assetRef(deps.relay, end.asset) : undefined
  // Motion and voice media (features/pt-media-inputs.clan, part 2): the relay sends each as itself where the model takes it.
  const media = await clipJobMedia(deps.relay, d, shot.id)
  const input: JobInput = {
    ...(media.length ? { media } : {}),
    // Every beat, spoken lines too: the relay says them in a clip made with sound and keeps them from Dex and from
    // a silent clip (relay/sound.py, director _without_dialogue; features/pt-film-r1.clan).
    // The shot's Look and Light lines from the continuity sheet (features/claude-layer.clan item 12), as a frame carries them.
    shot: lookShot(d, shot.storyboard_id, shot, castShot(d, shot, jobShot(d, shot, false), own.offered)), ...(image ? { image } : {}), ...inputFields({ refs, offered }), ...(ratio ? { ratio } : {}), ...(text ? { text: clipText(text, 1000) } : {}),
    ...(lastFrame ? { mode: 'frames' as const, lastFrame } : {}),
  }
  const purpose: JobPurpose = {
    for: 'clip',
    shotId: shot.id,
    ...(extra.parentTake ? { parentTakeId: extra.parentTake.id } : {}),
    ...(extra.reviewIds?.length ? { reviewIds: extra.reviewIds } : {}),
    ...(end ? { endFrameId: end.id } : {}),
  }
  const parents = [frame?.job_id, extra.parentTake?.job_id, end?.job_id].filter(Boolean) as string[]
  const quality = extra.quality ?? shotQuality(d, shot.id, extra.videoId)
  return deps.runner.submit('clip', input, parents, purpose, undefined, extra.modelChoice, { quality, ...(extra.followRun ? { local: { followRun: extra.followRun } } : {}) })
}

/**
 * One take of a run of shots (features/connected-video.clan, mode take or take_refs): one clip job over the
 * run's shots, timed by `cuts` (each shot's start and its line). The planner makes every take take_refs
 * (features/join-or-cut-shots.clan): no frame is pinned; the characters' pictures go first, then every shot's
 * frame as a composition reference in shot order ("Shot k frame": Dex's line for shot k follows it), then the
 * other pictures the shots name, up to `refsMax`. An older run stored as take is pinned on its first shot's
 * frame. It lands as a window per shot (handlers.ts applyRunTake). take.withLast is false on every sheet.
 */
export async function makeTake(
  deps: FrameDeps,
  videoId: Id,
  runId: Id,
  opts: { modelChoice?: ModelChoice; quality?: ClipQuality; refsMax?: number; texts?: Record<Id, string>; fit?: (seconds: number) => number } = {},
): Promise<string> {
  const d = liveGet(deps.doc)
  const run = d.videos[videoId]?.runs?.[runId]
  if (!run) throw new Error('That run is gone.')
  const shots = run.shot_ids.map((id) => d.shots[id]).filter((s): s is Shot => !!s)
  if (shots.length < 2) throw new Error('A take needs two shots or more.')
  const frames = shots.map((s) => selectedFrame(d, s.id))
  const mode = run.mode === 'take_refs' || !frames[0] ? 'take_refs' : 'take'
  const image = mode === 'take' ? await assetRef(deps.relay, frames[0]!.asset) : undefined
  const refs: JobInputRef[] = []
  if (mode === 'take_refs') {
    for (const [i, f] of frames.entries()) {
      if (f) refs.push({ id: f.id, role: 'composition', kind: 'generated', label: `Shot ${i + 1} frame`, asset: await assetRef(deps.relay, f.asset) })
    }
  }
  // The pictures the shots name go in both modes. A take pinned on a frame sends none to the model (the relay's
  // connected.shape empties them and says the names in words), but the relay resolves each @name in the cuts
  // against the pictures given first: with none, "@bolt is not one of the images this step was given" refused
  // every take of a character (full test, 2026-11-04). makeClip sends them beside a frame the same way.
  // Offered refs too, as makeClip sends them (live test 2026-11-16): a character that reaches the shots only
  // through the Script's input link is 'offered' (select.ts shotRefSet), and without it a frameless take of
  // @mira went with no pictures and the relay refused "@mira is not one of the images this step was given".
  // What the person unticked on a shot (ui declinedAdds) stays out, as for a clip.
  // A picture one shot only offers and another shot asks for is asked for (UAT round 3, F5: Dex left @maya_full out of
  // every WAN 3 take because shot 1 offered it first).
  const offered: JobOfferRef[] = []
  for (const s of shots) {
    const own = await refsFor(deps.relay, d, s, opts.texts?.[s.id], { ui: deps.ui.get() })
    // A Set's view guided the frame; it is never sent beside it (#547), nor counted against the model's pictures.
    for (const r of own.refs) if (!isLayoutGuide(d, r.id) && !refs.some((x) => x.id === r.id)) refs.push(r)
    for (const o of own.offered) if (!offered.some((x) => x.id === o.id)) offered.push(o)
  }
  const { starts } = takeTiming(shots.map((s) => s.duration_s), opts.fit)
  // Each shot's line: its action, then any words given for it only (Make clip's box).
  const line = (s: Shot, i: number) => [s.action?.trim() || s.direction?.trim() || `Shot ${i + 1}`, opts.texts?.[s.id]?.trim()].filter(Boolean).join(' ')
  const cuts = shots.map((s, i) => ({ atS: starts[i], text: clipText(line(s, i), 600) }))
  const ratio = ratioOf(d, videoId, shots[0].storyboard_id)
  const max = opts.refsMax ?? 10
  // Character refs go first, so when the model carries fewer pictures than the run offers, the storyboard
  // frames are dropped before the characters (a take must keep its character: the owner's @on ad, 2026-11);
  // then each shot's frame in shot order, then the other named pictures. A character's clean views go before
  // one with a swatch strip, whose text leaked into a take (paid test P1, finding 9).
  const sheet = (r: JobInputRef) => (d.refs[r.id]?.swatches?.length ? 1 : 0)
  const chars = refs.filter((r) => r.role === 'character').sort((a, b) => sheet(a) - sheet(b))
  const ordered = [...chars, ...refs.filter((r) => r.role !== 'character')]
  const input: JobInput = {
    // Each shot carries its Look and Light lines (features/claude-layer.clan item 12).
    shot: lookShot(d, shots[0].storyboard_id, shots[0], jobShot(d, shots[0], false)), shots: shots.map((s) => lookShot(d, s.storyboard_id, s, jobShot(d, s, false))), mode, cuts,
    ...(image ? { image } : {}), ...inputFields({ refs: ordered.slice(0, max), offered: offerOnce(offered, ordered.slice(0, max), image) }), ...(ratio ? { ratio } : {}),
  }
  const parents = frames.map((f) => f?.job_id).filter(Boolean) as string[]
  const quality = opts.quality ?? videoQuality(d, videoId)
  const jobId = await deps.runner.submit('clip', input, parents, { for: 'run', videoId, runId }, undefined, opts.modelChoice, { quality })
  await systemUpdate(deps.doc, (x) => {
    const r = x.videos[videoId]?.runs?.[runId]
    if (r) Object.assign(r, { job_id: jobId, state: 'running' })
  }, 'sync')
  return jobId
}

/** The drawing a shot's frame is: a frame the film reached ("From the film") stands for the drawing it was made from,
 *  so a move made again starts from the storyboard, never from what an earlier move filmed. */
export function drawnFrame(d: ProductionDocument, shotId: Id): Frame | undefined {
  let f = selectedFrame(d, shotId)
  while (f?.from_film && f.parent_id && d.frames[f.parent_id]) f = d.frames[f.parent_id]
  return f?.from_film ? undefined : f
}

/**
 * One continuous move over a run of shots (features/make-together-continuous.clan, run mode continuous): one clip job
 * the relay makes in segments, from each shot's frame to the next, each later segment starting on where the one before
 * really ended. Every shot's drawn frame goes in order; the characters and named pictures go beside them, as for a
 * clip with a frame, up to `refsMax`. `remake`: the earlier move and the segment it is made again from (its segments
 * before that are kept). It lands as a window per shot, and the frames it reached as "From the film" (handlers.ts
 * applyRunTake).
 */
export async function makeContinuous(
  deps: FrameDeps,
  videoId: Id,
  runId: Id,
  opts: { modelChoice?: ModelChoice; quality?: ClipQuality; refsMax?: number; texts?: Record<Id, string>; remake?: { jobId: string; from: number } } = {},
): Promise<string> {
  const d = liveGet(deps.doc)
  const run = d.videos[videoId]?.runs?.[runId]
  if (!run) throw new Error('That run is gone.')
  const shots = run.shot_ids.map((id) => d.shots[id]).filter((s): s is Shot => !!s)
  if (shots.length < 2) throw new Error('A continuous move needs two shots or more.')
  const frames = shots.map((s) => drawnFrame(d, s.id))
  const missing = frames.findIndex((f) => !f)
  if (missing >= 0) throw new Error(`Shot ${missing + 1} has no frame yet: a continuous move runs from frame to frame.`)
  const refs: JobInputRef[] = []
  const offered: JobOfferRef[] = []
  for (const s of shots) {
    const own = await refsFor(deps.relay, d, s, opts.texts?.[s.id], { ui: deps.ui.get() })
    for (const r of own.refs) if (!isLayoutGuide(d, r.id) && !refs.some((x) => x.id === r.id)) refs.push(r)
    for (const o of own.offered) if (!offered.some((x) => x.id === o.id)) offered.push(o)
  }
  const sheet = (r: JobInputRef) => (d.refs[r.id]?.swatches?.length ? 1 : 0)
  const chars = refs.filter((r) => r.role === 'character').sort((a, b) => sheet(a) - sheet(b))
  const ordered = [...chars, ...refs.filter((r) => r.role !== 'character')].slice(0, opts.refsMax ?? 10)
  const sent = await Promise.all(frames.map((f) => assetRef(deps.relay, f!.asset)))
  // A join whose frames look far apart is made through frames partway (owner 2026-12-24), measured here as Make's
  // warning measures it (lib/frameLikeness).
  const bridges = await Promise.all(frames.slice(1).map(async (f, i) => bridgesFor(await framesLikeness(frames[i]!.asset, f!.asset))))
  const ratio = ratioOf(d, videoId, shots[0].storyboard_id)
  const words = shots.map((s) => opts.texts?.[s.id]?.trim()).filter(Boolean).join(' ')
  const input: JobInput = {
    shot: lookShot(d, shots[0].storyboard_id, shots[0], jobShot(d, shots[0], false)),
    shots: shots.map((s) => lookShot(d, s.storyboard_id, s, jobShot(d, s, false))),
    mode: 'continuous',
    continuous: { frames: sent, start: 'pin', ...(bridges.some((b) => b > 0) ? { bridges } : {}), ...(opts.remake ? { remake: opts.remake } : {}) },
    ...inputFields({ refs: ordered, offered: offerOnce(offered, ordered, sent[0]) }),
    ...(ratio ? { ratio } : {}), ...(words ? { text: clipText(words, 1000) } : {}),
  }
  const parents = [...frames.map((f) => f!.job_id), opts.remake?.jobId].filter(Boolean) as string[]
  const quality = opts.quality ?? videoQuality(d, videoId)
  const jobId = await deps.runner.submit('clip', input, parents, { for: 'run', videoId, runId }, undefined, opts.modelChoice, { quality })
  await systemUpdate(deps.doc, (x) => {
    const r = x.videos[videoId]?.runs?.[runId]
    if (r) Object.assign(r, { job_id: jobId, state: 'running' })
  }, 'sync')
  return jobId
}

/**
 * Remake just this shot (features/connected-video.clan): its window of a take made again as a first(+last)
 * clip (mode redo_window). The relay cuts the stills at the window's in and out points; it lands on the out
 * still only when the join into the next shot is a continue (`withLast`). The neighbours keep their windows:
 * this lands as a new take of this shot alone.
 */
export async function redoInTake(
  deps: FrameDeps,
  shotId: Id,
  opts: { videoId?: Id; withLast: boolean; modelChoice?: ModelChoice; quality?: ClipQuality },
): Promise<string> {
  const d = liveGet(deps.doc)
  const shot = d.shots[shotId]
  const take = shot ? selectedTake(d, shotId, opts.videoId) : undefined
  const seg = shotSegment(take, shotId)
  if (!shot || !take?.asset || !take.job_id || !seg) throw new Error('This shot is not part of one take.')
  const source = await assetRef(deps.relay, take.asset, d)
  const ratio = ratioOf(d, videoOfShot(d, shotId, opts.videoId)?.id, shot.storyboard_id)
  const input: JobInput = {
    shot: jobShot(d, shot), mode: 'redo_window', window: { source, inS: seg.in_s, outS: seg.out_s, withLast: opts.withLast }, ...(ratio ? { ratio } : {}),
  }
  const purpose: JobPurpose = { for: 'clip', shotId, parentTakeId: take.id, ...(opts.withLast ? { endsOnTake: take.id } : {}) }
  return deps.runner.submit('clip', input, [take.job_id], purpose, undefined, opts.modelChoice, { quality: opts.quality ?? take.inputs?.quality ?? shotQuality(d, shotId, opts.videoId) })
}

/** A take ends on a given frame (the next storyboard frame, or its window's out still): stitch retimes it
 *  whole (fit speed) and never cuts it from its head. */
export function endFramed(d: Pick<ProductionDocument, 'jobs'>, t: Generation): boolean {
  if (t.end?.kind === 'next_storyboard') return true
  return !!t.job_id && !!d.jobs[t.job_id]?.inputs?.some((r) => r.used_as === LAST_FRAME && r.kind === 'generation')
}

/**
 * Change the feel of a whole clip (clip_edit), on `modelChoice` when the participant picked one. The pictures
 * its words name go too (features/runway-video-models.clan): a model that edits with pictures (Kling O3,
 * Omni Flash 1.1, Seedance 2.5) puts them into the clip; Aleph 2 takes none and reads their names as words.
 */
export async function changeFeel(
  deps: Pick<FrameDeps, 'relay' | 'doc' | 'runner'>,
  shotId: string,
  take: Generation,
  text: string,
  feel: JobInput['feel'],
  modelChoice?: ModelChoice,
  quality?: ClipQuality,
): Promise<string> {
  const d = liveGet(deps.doc)
  if (!take.asset || !take.job_id) throw new Error('This take is not ready yet.')
  const video = await assetRef(deps.relay, take.asset, d)
  // What the words name (a bare @key is its front), and that key's other views offered (features/pt-claude-picks.clan).
  const pics = inputFields(await candidateInputs(deps.relay, d, jobCandidates(d, { kind: 'edit', nodes: [] }, 'clip_edit', text)))
  // The clip's shape, so an edit that takes a size (Omni Flash 1.1) keeps it (features/clip-quality.clan).
  const ratio = ratioOf(d, videoOfShot(d, shotId)?.id, d.shots[shotId]?.storyboard_id)
  // The shot goes too (features/claude-layer.clan item 6), so Dex keeps what it is for: its action and camera.
  const s = d.shots[shotId]
  const shot = s ? lookShot(d, s.storyboard_id, s, jobShot(d, s, false)) : undefined
  const input: JobInput = { video, text, ...(feel ? { feel } : {}), ...pics, ...(ratio ? { ratio } : {}), ...(shot ? { shot } : {}) }
  return deps.runner.submit('clip_edit', input, [take.job_id], { for: 'clip', shotId, parentTakeId: take.id }, undefined, modelChoice,
    { quality: quality ?? shotQuality(d, shotId) })
}

/** An edit's level on the model shown (`shown`, the menu's pick or its first): the asked one, except on a
 *  model that keeps the clip's own size, where it is the clip's, so the relay prices it at the source's size. */
export function editQuality(take: Pick<Generation, 'inputs'>, shown: ModelChoice | undefined, asked: ClipQuality): ClipQuality {
  if (!shown) return asked
  const sized = resolveQuality('clip_edit', shown.provider, shown.model, asked)
  return sized.keepsSize || !sized.level ? (take.inputs?.quality ?? DEFAULT_QUALITY) : asked
}

/** Remake as Final (features/clip-quality.clan): the draft take made again at Final with its own words,
 *  pictures and length, on the same model (its family's Final member). The relay reuses the draft's
 *  request; a Seedance 2.5 draft is made final by Runway itself. It lands as a new take of the draft. */
export async function remakeAsFinal(deps: Pick<FrameDeps, 'doc' | 'ui' | 'runner'>, take: Generation): Promise<string> {
  const d = liveGet(deps.doc)
  if (!take.job_id || !take.shot_ids[0]) throw new Error('This take cannot be made again.')
  const op = d.jobs[take.job_id]?.op === 'clip_edit' ? 'clip_edit' : 'clip'
  if (op === 'clip' && madeWithLayout(d, take)) throw new Error(MADE_WITH_LAYOUT)
  const held = deps.ui.get().jobs[take.job_id]?.request
  return deps.runner.submit(op, held?.input ?? {}, [take.job_id], { for: 'clip', shotId: take.shot_ids[0], parentTakeId: take.id }, undefined,
    held?.modelChoice, { quality: 'final', promoteFrom: take.job_id })
}

/** The stitch request: every shot's clip in the cut, in shot order, cut to the shot's length, from its edl
 *  item's in point (in_s; absent or 0: the clip's start, sent as nothing) up to its out point (out_s). An end
 *  card shot's clip plays like any other (it is the person's own closing screen; no studio card follows,
 *  owner 2026-11-23); one with no clip is left out.
 *  (features/connected-video.clan: the walk stays in shot order for now, because edl ranks follow the order
 *  clips landed in, not the storyboard's; see the record's open question.)
 *  Connected video: a take's window (segments[0]) is its in and out point; an end-framed clip is retimed whole
 *  (fit speed), never cut from its head; the join into a clip is its edl item's seam (a dissolve or dip, or a
 *  continue after an end-framed clip, which shows the shared frame once). A document with none of these
 *  gives exactly the request it always did. */
export async function stitchInput(deps: Pick<FrameDeps, 'relay' | 'doc'>, videoId?: string): Promise<{ input: JobInput; parents: string[] }> {
  const d = liveGet(deps.doc)
  const video = (videoId && d.videos[videoId]) || mainVideo(d)
  const clips: NonNullable<JobInput['clips']> = []
  const parents: string[] = []
  const sb = storyboardOfVideo(d, video?.id)
  for (const [i, s] of (sb ? shotsOf(d, sb.id) : []).entries()) {
    const t = selectedTake(d, s.id, video?.id)
    if ((!t || !t.asset) && s.kind === 'end_card') continue
    if (!t?.asset || !t.job_id) throw new Error(`Shot ${i + 1} has no clip yet.`)
    // Its clip in the cut says its window (features/make-and-edit.clan); a clip of a box made together starts
    // at its cut.
    const item = video ? cutItemFor(d, s.id, video.id) : undefined
    const seg = shotSegment(t, s.id)
    const inS = item?.source?.in_s ?? seg?.in_s
    // A landed take ends on its landing frame, the frame at end.at_s included (the relay's landS), unless its
    // window or the cut's out point says otherwise.
    const landed = t.end?.at_s !== undefined ? Math.round((t.end.at_s + FRAME_S) * 1000) / 1000 : undefined
    const outS = item?.source?.out_s ?? seg?.out_s ?? landed
    const transition = joinInto(item?.transition_in)
    // Clips come back at the model's lengths (4, 6 or 8 s on veo3.1_fast), so each is
    // trimmed to its shot: the ad is the sum of the shots (the end card is one of them; no studio card follows).
    clips.push({
      asset: await assetRef(deps.relay, t.asset, d),
      trimS: s.duration_s,
      ...(inS ? { inS } : {}),
      ...(outS !== undefined && outS > (inS ?? 0) ? { outS } : {}),
      ...(transition ? { transition } : {}),
      ...(endFramed(d, t) ? { fit: 'speed' as const } : {}),
    })
    parents.push(t.job_id)
  }
  const ratio = ratioOf(d, video?.id)
  return { input: { clips, ...(ratio ? { ratio } : {}) }, parents }
}

/** The stitch's join into a clip from its clip's transition: a dissolve or a dip as asked; nothing for a cut. */
function joinInto(t: { kind: string; s?: number } | undefined): StitchTransition | undefined {
  if (!t || t.kind === 'cut') return undefined
  const kind = t.kind === 'dissolve' ? 'dissolve' : 'dip'
  return { kind, ...(t.s ? { s: t.s } : {}) }
}

/** Render the ad of a video (absent: the main one) from the clips in its cut. */
export async function renderAd(deps: FrameDeps, opts: { followRun?: string; videoId?: string } = {}): Promise<string> {
  const { input, parents } = await stitchInput(deps, opts.videoId)
  const d = liveGet(deps.doc)
  const other = opts.videoId && d.videos[opts.videoId] && opts.videoId !== mainVideo(d)?.id
  return deps.runner.submit('stitch', input, parents, other ? { for: 'stitch', videoId: opts.videoId } : { for: 'stitch' }, undefined, undefined, opts.followRun ? { local: { followRun: opts.followRun } } : {})
}

/** One frame of the stitch's 24 fps: a landed take is used up to and including its landing frame (end.at_s). */
const FRAME_S = 1 / 24

/** A take's candidates less what it sends anyway (its refs, its pinned frame), each once. */
function offerOnce(offered: readonly JobOfferRef[], refs: readonly JobInputRef[], image?: AssetRef): JobOfferRef[] {
  const going = new Set([...refs.map((r) => r.asset.sha256), image?.sha256])
  return offered.filter((o) => !going.has(o.asset.sha256))
}
