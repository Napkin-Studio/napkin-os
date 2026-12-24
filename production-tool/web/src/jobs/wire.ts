// What happens when a Storyboard or Video job lands, and the chains a landing
// moves on: Draw the rest (frames.ts), Fix it in the shot (fix.ts) and Update
// what follows (follow.ts). Shared by the app's boot and the tests. Every
// landing is the crew's (handlers.ts, plan.ts).

import { continueFix, resumeFixes } from './fix'
import { continueFollow } from './follow'
import { continueProducer, landCheck, watchProducer } from './producer'
import { landFrameEditIn } from './frameEdit'
import { continueDrawing, type FrameDeps } from './frames'
import { landFrame, landRead, landRemake, landRender, landRunTake, landTake } from './handlers'
import { readFailed } from '../doc/documents'
import { landMediaRead, mediaReadFailed } from '../doc/media'
import { landingWhy } from './landing'
import { landEditPlan } from '../stages/imageEditor/editPlan'
import { landLayers } from '../stages/imageEditor/layerJobs'
import { landShotList } from './plan'
import { makeClip } from './clips'
import type { JobLocal } from '../doc/ui'
import { purposeOf } from '../model/purpose'
import { videoOfShot } from '../model/selectors'
import type { DocumentStore } from '../doc/types'
import type { Job } from '../contracts/types'
import { landWrites } from '../script/skye'
import { landSize, landSizePlan } from '../campaign/make'
import { landFilmPlan, landReframe } from '../campaign/filmJobs'
import { advanceMasterSplit, planAfterFailedSplits } from '../campaign/masterLayers'
import { keepSoundFacts, landCueTake, landListen } from '../audio/land'
import { placeJoinedTake } from '../rooms/editOps'

const warn = (what: string) => (e: unknown) => console.warn(`${what} stopped`, e)

export function wireJobs(deps: FrameDeps) {
  const { doc } = deps
  // Every landing is a save moment (deps.landed, debounced in projects/session.ts: the landing is written by then).
  const runner = { onComplete: (...[purpose, handler]: Parameters<FrameDeps['runner']['onComplete']>) =>
    deps.runner.onComplete(purpose, (job, ctx) => { handler(job, ctx); deps.landed?.() }) }
  runner.onComplete('shot_list', (job, ctx) => void landShotList(doc, job, ctx.for === 'shot_list' ? ctx : undefined).catch(warn('the plan')))
  runner.onComplete('frame', (job, ctx) => {
    if (ctx.for !== 'frame') return
    void landFrame(doc, job, ctx).then(async () => {
      await clipAfterFrame(deps, job.jobId, ctx.shotId).catch(warn('the clip from the new frame'))
      await continueFix(deps, job.jobId, ctx).catch(warn('fix it in the shot'))
      await continueDrawing(deps).catch(warn('draw the rest'))
      await continueFollow(deps).catch(warn('update what follows'))
    })
  })
  // Change this frame: the new version lands unpicked, for Apply, Keep both or Discard (jobs/frameEdit.ts).
  runner.onComplete('frame_edit', (job, ctx) => {
    if (ctx.for !== 'frame_edit') return
    void landFrameEditIn(doc, job, ctx).catch(warn('change this frame'))
  })
  // A new take: in the Film editor it is picked in the cut; in the rooms it lands beside the others only.
  const inCut = () => ({ inCut: !deps.rooms?.() })
  // In the rooms, a box's first take that lands while a cut exists goes into the cut at its place, said with Undo
  // (rooms/editOps placeJoinedTake; UAT round 3, R3-F4: it went only to the Bin, with no card).
  runner.onComplete('clip', (job, ctx) => {
    if (ctx.for !== 'clip') return
    const video = () => videoOfShot(doc.get(), ctx.shotId)?.id
    void landTake(doc, job, ctx, inCut())
      .then(() => { const v = video(); return deps.rooms?.() && v ? placeJoinedTake(doc, deps.ui, v, job.jobId) : false })
      .then(() => continueFollow(deps)).catch(warn('update what follows'))
  })
  // One take of a run: one generation of the box, a window of it per shot (features/connected-video.clan).
  // In the rooms, a take of shots the person joined goes into the cut in place of their separate clips, one undo
  // step, said with Undo (rooms/editOps placeJoinedTake; UAT 2026-11-21, B2).
  runner.onComplete('run', (job, ctx) => {
    if (ctx.for !== 'run') return
    void landRunTake(doc, job, ctx, inCut())
      .then(() => (deps.rooms?.() ? placeJoinedTake(doc, deps.ui, ctx.videoId, job.jobId) : false))
      .then(() => continueFollow(deps)).catch(warn('the take'))
  })
  // Change this…: a new take beside its parent, never in the cut (features/make-and-edit.clan).
  runner.onComplete('remake', (job, ctx) => {
    if (ctx.for !== 'remake') return
    void landRemake(doc, job, ctx).catch(warn('the new take'))
  })
  // The Image editor's actions land nowhere: the editor shows each result as a layer until Apply.
  // An edit plan (features/claude-layer.clan item 11) keeps its plan for the editor to run, and says it once in History.
  // A split (or its read) keeps its layers for the editor, which ingests them as the picture's layers (features/delayering.clan).
  runner.onComplete('image_edit', (job) => {
    if (job.editPlan) void landEditPlan(deps, job).catch(warn('the edit plan'))
    if (job.layers) landLayers(deps.ui, job)
  })
  runner.onComplete('write', (job) => void landWrites(doc, job).catch(warn("The Script agent's draft")))
  // Make all sizes: a crop lands as its size's picture (features/campaign-formats.clan).
  runner.onComplete('size', (job, ctx) => {
    if (ctx.for === 'size') void landSize(doc, job, ctx, deps.relay, deps).catch(warn('the size'))
  })
  // The master of a set split into layers (features/delayering.clan, phase 2c): the split sends its read, the read lands
  // the layers as the set's master stack.
  runner.onComplete('master_layers', (job, ctx) => {
    if (ctx.for !== 'master_layers') return
    landLayers(deps.ui, job)
    void advanceMasterSplit(deps, ctx.setId).catch(warn("the master's layers"))
  })
  // The size planner's plan lands on the sizes waiting on it, which are then made with it (features/art-director.clan).
  runner.onComplete('size_plan', (job, ctx) => {
    if (ctx.for === 'size_plan') void landSizePlan(deps, job, ctx).catch(warn('the size plan'))
  })
  // A film's plan lands nowhere (the sheet shows it); a shot made again for a shape renders its sizes again.
  runner.onComplete('film_plan', (job) => landFilmPlan(job))
  runner.onComplete('reframe', (job, ctx) => {
    if (ctx.for === 'reframe') void landReframe(deps, job, ctx).catch(warn('the reframe'))
  })
  // Sound (features/audio-studio.clan): a made sound lands as a picked take of its cue, a listen as the take's check; a
  // mix's report and a list of voices stay in this browser.
  runner.onComplete('cue', (job, ctx) => { if (ctx.for === 'cue') void landCueTake(doc, job, ctx.cueId).catch(warn('the sound')) })
  runner.onComplete('listen', (job, ctx) => { if (ctx.for === 'listen') void landListen(doc, job, ctx.takeId).catch(warn('the listen')) })
  runner.onComplete('sound_mix', (job) => keepSoundFacts(deps.ui, job))
  for (const p of ['voices', 'sound_plan', 'readings', 'sound_review'] as const) runner.onComplete(p, (job) => keepSoundFacts(deps.ui, job))
  runner.onComplete('stitch', (job, ctx) => { keepSoundFacts(deps.ui, job); void landRender(doc, job, ctx.for === 'stitch' ? ctx : undefined)
    .then(() => continueFollow(deps)).catch(warn('update what follows')) })
  // Nell's read of a document lands its excerpt; one that failed or was stopped says so on the document
  // (features/claude-layer.clan item 5).
  runner.onComplete('read', (job, ctx) => {
    if (ctx.for === 'read') void landRead(doc, job, ctx).catch(warn('the read'))
  })
  // Nell's read of a video or audio file lands its stills and card (features/pt-media-inputs.clan).
  runner.onComplete('media_read', (job, ctx) => {
    if (ctx.for !== 'media_read') return
    const m = doc.get().media?.[ctx.mediaId]
    const n = job.media?.stills?.length ?? 0
    const what = m ? (m.kind === 'video' ? `${m.file_name}, ${n} ${n === 1 ? 'still' : 'stills'}${job.media?.card ? ' and a card' : ''}` : `${m.file_name}, ${job.media?.durationS?.toFixed(1) ?? m.duration_s.toFixed(1)} s${job.media?.heard ? ', written down' : ''}`) : 'a media file'
    void landMediaRead(doc, deps.relay, job, ctx.mediaId, landingWhy(doc, job.jobId, what, job.director?.cards), deps.ui.get().jobs[job.jobId]?.request?.input.media?.[0]?.hear?.names).catch(warn('the read'))
  })
  // The Producer's checks (features/pt-producer.clan): each answer goes on the picture it checked, and the run moves on.
  // The run also moves when any of its jobs changes state, a failure included (watchProducer).
  runner.onComplete('picture_check', (job) => {
    landCheck(deps, job)
    void continueProducer(deps).catch(warn('the Producer'))
  })
  watchProducer(deps)
  const failing = new Set<string>()
  // Make's split first (UAT 2026-12-07, finding 3): a split that failed or was stopped plans its waiting sizes without it.
  doc.onChange?.((d) => { void planAfterFailedSplits(deps, d).catch(warn("the sizes after the master's split")) })
  doc.onChange?.((d) => {
    for (const j of Object.values(d.jobs ?? {})) {
      if (j.op !== 'read' || (j.state !== 'failed' && j.state !== 'cancelled') || failing.has(j.id)) continue
      if (j.node?.kind === 'media') {
        if (d.media?.[j.node.id]?.read.state !== 'reading') continue
        failing.add(j.id)
        void mediaReadFailed(doc, j.node.id).catch(warn('the read'))
        continue
      }
      if (j.node?.kind !== 'document' || d.documents?.[j.node.id]?.read.state !== 'reading') continue
      failing.add(j.id)
      void readFailed(doc, j.node.id).catch(warn('the read'))
    }
  })
}

/** A box's Make drew the frame first (a character reaches a clip only through a frame): the clip is made from it
 *  now, on the model the box showed, so one Make gives the clip (UAT 2026-11-21, F7). Once per frame job. */
export async function clipAfterFrame(deps: FrameDeps, jobId: string, shotId: string): Promise<boolean> {
  const after = (deps.ui.get().jobs[jobId] as JobLocal | undefined)?.clipAfter
  if (!after) return false
  deps.ui.update((u) => { const c = u.jobs[jobId] as JobLocal | undefined; if (c) delete c.clipAfter })
  if (!deps.doc.get().shots[shotId]) return false
  await makeClip(deps, shotId, { ...(after.videoId ? { videoId: after.videoId } : {}), ...(after.modelChoice ? { modelChoice: after.modelChoice } : {}) })
  return true
}

/**
 * Finished clips that never became a take: the job is completed with its file, but its landing was
 * refused (a rationale over the .clan's limit, 2026-10-15: three paid clips missing) or the page went
 * first. Each lands now, as it would have. A clip whose landing was ever recorded (the take was
 * deleted since) is left alone. How many landed.
 */
export async function landMissedClips(doc: DocumentStore, opts: { inCut: boolean } = { inCut: true }): Promise<number> {
  const d = doc.get()
  const missed = Object.values(d.jobs).filter((j) => j.op === 'clip' && j.state === 'completed' && j.outputs?.length
    && !Object.values(d.generations).some((g) => g.job_id === j.id))
  const chainOf = (doc as { chain?: () => Promise<{ action: string; cites?: string[] }[]> }).chain
  if (!missed.length || !chainOf) return 0
  const chain = await chainOf.call(doc)
  let n = 0
  for (const j of missed) {
    if (chain.some((e) => e.action.startsWith('render take') && e.cites?.some((c) => c.endsWith(`#jobs[${j.id}]`)))) continue
    const ctx = purposeOf(j)
    if (ctx?.for !== 'clip') continue
    const job = {
      jobId: j.id, op: 'clip', crew: j.crew, provider: j.provider, model: j.model, kind: j.provider === 'mock' ? 'mock' : 'generated',
      outputs: (j.outputs ?? []).map((sha256) => ({ sha256 })),
    } as unknown as Job
    await landTake(doc, job, ctx, opts)
    if (Object.values(doc.get().generations).some((g) => g.job_id === j.id)) n++
  }
  return n
}

/** At boot, after runner.resume(): pick up every chain that was under way. */
export async function resumeChains(deps: FrameDeps) {
  await landMissedClips(deps.doc, { inCut: !deps.rooms?.() }).catch(warn('land the finished clips'))
  await continueDrawing(deps).catch(warn('draw the rest'))
  await resumeFixes(deps).catch(warn('fix it in the shot'))
  await continueFollow(deps).catch(warn('update what follows'))
  await continueProducer(deps).catch(warn('the Producer'))
}
