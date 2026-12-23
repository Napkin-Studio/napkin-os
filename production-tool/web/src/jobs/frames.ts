// Storyboard frames, drawn one after another (decided 2026-10-07). Every frame
// has up to three anchors: the shot's named refs (identity: the @names in its
// text, as @maya_front, @lamp_on), the picked frame of shot 1 (`anchorFrame`:
// setting, light, style) and the picked frame of the shot before
// (`previousFrame`: continuity). Frame 1 has only the refs.
//
// "Draw the rest" is a flag in the UI state (snapshotted, so it survives a
// reload): each time a frame lands, the runner's completion hook calls
// `continueDrawing`, which starts the next shot that has no frame. Nothing here
// polls; the chain only moves when a frame completes, on a click, or at boot.

import type { Aspect, AssetRef, Frame, JobInput, JobInputRef, JobShot, ModelChoice, ProductionDocument, Shot } from '../contracts/types'
import { updateDoc, type DocumentStore } from '../doc/store'
import type { UiState } from '../doc/ui'
import type { FrameHow, JobPurpose } from '../model/purpose'
import { purposeOf } from '../model/purpose'
import { currentFrame, jobsList, mainStoryboard, openStoryboard, refNamed, scriptOfStoryboard, scriptText as wholeScript, shotsOf } from '../model/selectors'
import { MENTION } from '../lib/names'
import type { UiStore } from '../projects/uiStore'
import type { Relay } from '../relay'
import { answeredNote } from './answered'
import { assetRef } from './assets'
import { isActive, type JobRunner } from './runner'
import { jobShot, refsFor } from './select'
import { inputFields, keptForRemake, REQUIRED_MAX, type CandidateUi } from './candidates'
import { castRefs, castShot, keptFromFirst, noOneShot, skipsPrevious } from './cast'
import { lookShot } from './looks'
import { liveGet } from '../model/live'

export type { FrameHow } from '../model/purpose'

export interface FrameDeps {
  relay: Relay
  doc: DocumentStore
  ui: UiStore
  runner: JobRunner
  /** The Film editor is the two rooms: a new take lands beside the others and never touches the cut. The app
   *  always says so (projects/session.ts); absent, a new take is picked in the cut, as the legacy Film editor
   *  did (owner 2026-11-18 retired it; the jobs tests still land that way, to be moved to the rooms). */
  rooms?: () => boolean
  /** A generation landed (a frame, a clip, a take, a render, a size, a draft): a save moment, so the server's copy
   *  has it (projects/session.ts; UAT 2026-11-21, B7: only the 5-minute tick, a lock and Save posted it). */
  landed?: () => void
}

/** Storyboard frames that follow on (config flags.storyboardContinuity, off by default; absent is off;
 *  features/pt-storyboard-continuity.clan): read from the runner, which the session gives the app's flags. */
export function continuityOn(deps: Pick<FrameDeps, 'runner'>): boolean {
  return deps.runner.flags?.().storyboardContinuity === true
}

/** The most characters of a shot's staging a job carries (relay-api JobShot.staging). */
export const STAGING_MAX = 600

/** The shot (0-based index, on the same storyboard, before `index`) the shot at `index` continues from, by its
 *  continues_from (features/pt-storyboard-continuity.clan); -1 when it names none, or one that is not earlier. */
export function continuesFromIndex(shots: readonly Shot[], index: number): number {
  const from = shots[index]?.continues_from
  if (!from) return -1
  const i = shots.findIndex((s) => s.id === from)
  return i >= 0 && i < index ? i : -1
}

/** The shot a shot waits for before its frame is drawn (features/pt-storyboard-continuity.clan): the earlier shot it
 *  continues from, while that one wants a frame and has none yet. Undefined: it may be drawn now. */
export function waitsFor(d: ProductionDocument, shot: Shot): Shot | undefined {
  const shots = shotsOf(d, shot.storyboard_id)
  const i = continuesFromIndex(shots, shots.findIndex((s) => s.id === shot.id))
  const from = i >= 0 ? shots[i] : undefined
  return from && needsFrame(from) && !currentFrame(d, from) ? from : undefined
}

/** The frame in a shot now (its pick). */
export function selectedFrame(d: ProductionDocument, shotId: string | undefined): Frame | undefined {
  return shotId ? currentFrame(d, shotId) : undefined
}

/** The storyboard a frame call is on: this one when it is in the document, else the main one. */
const boardOf = (d: ProductionDocument, storyboardId?: string) => (storyboardId && d.storyboards[storyboardId]) || mainStoryboard(d)

/** anchorFrame and previousFrame for the shot at `index` (0-based, on `storyboardId`, else the main
 *  storyboard). Shot 1 has neither. `strict`: a later shot without a frame before it cannot be drawn yet. `follows`
 *  (flags.storyboardContinuity): the frame before is the frame of the shot it continues from, when it names one. */
export async function continuity(relay: Relay, d: ProductionDocument, index: number, strict = false, storyboardId?: string, follows = false): Promise<Pick<JobInput, 'anchorFrame' | 'previousFrame'>> {
  if (index <= 0) return {}
  const shots = shotsOf(d, boardOf(d, storyboardId)?.id)
  const first = selectedFrame(d, shots[0]?.id)
  const from = follows ? continuesFromIndex(shots, index) : -1
  const prev = selectedFrame(d, shots[from >= 0 ? from : index - 1]?.id)
  if (strict && (!first || !prev)) throw new Error(`Draw shot ${index} first.`)
  const out: { anchorFrame?: AssetRef; previousFrame?: AssetRef } = {}
  if (first) out.anchorFrame = await assetRef(relay, first.asset)
  if (prev) out.previousFrame = await assetRef(relay, prev.asset)
  return out
}

/** A frame request carries only the script's first FRAME_SCRIPT_MAX characters, enough for the setting, so every frame's
 *  director call stays small. (The shot list reads the whole script: jobs/plan.ts PLAN_SCRIPT_MAX.) */
export const FRAME_SCRIPT_MAX = 600

/** The script the shots came from (the words of the script driving the storyboard; the main script's by
 *  default), cut for a frame's setting. */
export function scriptText(d: ProductionDocument, storyboardId?: string): string | undefined {
  const sb = boardOf(d, storyboardId)
  const script = sb ? scriptOfStoryboard(d, sb.id) : undefined
  const text = script ? wholeScript(d, script.id) : ''
  return text ? text.slice(0, FRAME_SCRIPT_MAX) : undefined
}

/** How much of shot 1 a later frame carries as @anchor's place (FRAME_ANCHOR_MAX characters). */
const FRAME_ANCHOR_MAX = 300

/**
 * What a frame reads besides its own shot (UAT round 3 R3-12: every frame carried the whole 4-beat note, and frame 4
 * kept the rainy street of @anchor for a café). A shot with words of its own is its own beat: the first frame reads
 * nothing more; a later one reads shot 1's beat, labelled, so the Director agent keeps @anchor's setting only when this
 * shot is in that place (director.v17). A shot with no words of its own reads the script's opening, as before.
 */
function frameScript(d: ProductionDocument, storyboardId: string | undefined, index: number): string | undefined {
  const shots = shotsOf(d, boardOf(d, storyboardId)?.id)
  const shot = shots[index]
  if (!shot?.action?.trim()) return scriptText(d, storyboardId)
  if (index <= 0) return undefined
  const first = shots[0]
  const heading = first?.scene_id ? d.scenes?.[first.scene_id]?.heading?.trim() : undefined
  const beat = [heading, first?.action?.trim()].filter(Boolean).join('. ')
  if (!beat) return undefined
  const line = `Shot 1 (@anchor): ${beat}`
  return line.length <= FRAME_ANCHOR_MAX ? line : `${line.slice(0, FRAME_ANCHOR_MAX - 1).replace(/\s+\S*$/, '')}…`
}

/**
 * The layout pictures a shot names (UAT 2026-12-21 R57): its own Set view or layout drawing, by ref id: a layout ref in
 * its refs, an @key_variant in its words that names one, or a picture linked into it as its layout.
 */
export function shotLayouts(d: ProductionDocument, shot: Pick<Shot, 'id' | 'action' | 'direction' | 'refs'> | undefined): Set<string> {
  const out = new Set<string>()
  if (!shot) return out
  for (const id of shot.refs ?? []) if (d.refs?.[id]?.role === 'layout') out.add(id)
  for (const m of `${shot.action ?? ''} ${shot.direction ?? ''}`.matchAll(MENTION)) {
    let name = m[1]
    while (name.includes('_') && !refNamed(d, name) && name.includes('-')) name = name.slice(0, name.lastIndexOf('-'))
    const r = name.includes('_') ? refNamed(d, name) : undefined
    if (r?.role === 'layout') out.add(r.id)
  }
  for (const l of Object.values(d.links ?? {})) {
    if (l.to.kind === 'shot' && l.to.id === shot.id && l.role === 'layout' && l.from.kind === 'ref' && d.refs?.[l.from.id]) out.add(l.from.id)
  }
  return out
}

/**
 * Whether a continuity frame (@anchor, shot 1's; @previous, the shot before's) may go with a shot: always, unless the shot
 * names its own layout and that frame's shot does not name the same one. A frame drawn from another view carries
 * another place: frame 4 ("At the hall exit, laid out as @set_shot-6") came back as the arrival arch of frame 1 (UAT
 * 2026-12-21 R57). The shot's layout sets the composition; the look comes from the pictures, the brief and the palette.
 */
export function sameLayout(d: ProductionDocument, shot: Shot, other: Shot | undefined): boolean {
  const mine = shotLayouts(d, shot)
  if (!mine.size) return true
  return [...shotLayouts(d, other)].some((id) => mine.has(id))
}

/** What a frame request may be told besides its shot: the person's unticked candidates and the switch (`ui`), pictures
 *  the caller adds (`extra`: the Producer's redo sends the frame it makes again), and the picks Claude made for the take
 *  being made again (`kept`, jobs/candidates.ts keptForRemake). */
export interface FrameInputOpts {
  ui?: CandidateUi; extra?: readonly JobInputRef[]; kept?: readonly string[]
  /** flags.storyboardContinuity (features/pt-storyboard-continuity.clan): the storyboard's earlier frames are offered, the
   *  frame before always goes when there is one (Claude decides whether it is used), and the shot carries its staging. */
  continuity?: boolean
}

/** The whole frame request for the shot at `index` of a storyboard (absent: the main one). */
export async function frameInput(relay: Relay, d: ProductionDocument, index: number, text?: string, strict = true, storyboardId?: string, opts: FrameInputOpts = {}): Promise<JobInput> {
  const sb = boardOf(d, storyboardId)
  const shot = shotsOf(d, sb?.id)[index]
  if (!shot) throw new Error('That shot is gone.')
  // What the shot asks for, and what else is in reach for Claude to pick from (jobs/candidates.ts; features/pt-claude-picks.clan).
  const own = await refsFor(relay, d, shot, text, { ui: opts.ui, kept: opts.kept, ...(opts.continuity ? { earlierFrames: true } : {}) })
  // Who is seen: a character only when the shot's words name or imply a person (jobs/cast.ts; UAT round 3 R3-F1).
  const cast = await castRefs(relay, d, sb?.id, index, shot, own.refs, own.offered, !!opts.continuity)
  const refs = [...cast.refs, ...(opts.extra ?? [])].slice(0, REQUIRED_MAX)
  const ratio = sb?.ratio
  // No picture goes twice in one job (R3-F1: frame 5 sent frame 1 as in_1 and as anchor): a ref that is the anchor
  // or the previous frame (a person kept from frame 1 is frame 1's picture) drops that continuity frame.
  const sent = new Set(refs.map((r) => r.asset.sha256))
  const all = shotsOf(d, sb?.id)
  // A shot laid out from its own view needs no frame drawn before it from another view (R57, below).
  const cont = await continuity(relay, d, index, strict && sameLayout(d, shot, all[index - 1]) && sameLayout(d, shot, all[0]), sb?.id, !!opts.continuity)
  if (cont.anchorFrame && sent.has(cont.anchorFrame.sha256)) delete cont.anchorFrame
  if (cont.previousFrame && sent.has(cont.previousFrame.sha256)) delete cont.previousFrame
  // A shot that shows no one never gets the frame before when that shot shows someone: the person came in through it
  // (UAT round 5, R5-F3: the kettle insert drew Maya from frame 3). @anchor still goes, for the light and the place.
  // With flags.storyboardContinuity the frame before always goes, and Claude, who sees it, decides whether the shot uses it.
  const before = index > 0 ? all[index - 1] : undefined
  if (cont.previousFrame && !opts.continuity && skipsPrevious(d, shot, before)) delete cont.previousFrame
  // A shot laid out from its own view never takes a continuity frame drawn from another view (R57): its place would
  // come back. The shot's layout sets where things sit; the pictures, the brief and the palette set the look.
  if (cont.previousFrame && !sameLayout(d, shot, before)) delete cont.previousFrame
  const anchorDropped = !!cont.anchorFrame && !sameLayout(d, shot, all[0])
  if (anchorDropped) delete cont.anchorFrame
  const told = frameScript(d, sb?.id, index)
  const script = anchorDropped && told?.startsWith('Shot 1 (@anchor)') ? undefined : told
  // A candidate that goes anyway (a continuity frame, a picture the caller added) is not offered too.
  const going = new Set([...sent, cont.anchorFrame?.sha256, cont.previousFrame?.sha256])
  const offered = cast.offered.filter((o) => !going.has(o.asset.sha256))
  return {
    // An unnamed person ("a flatmate") is someone else: the offered character's name in a Cast line (R4-F2). A shot that
    // shows no one says so (R5-F3). The look of each person seen, from the script (UAT round 5, S2-A).
    shot: withStaging(noOneShot(d, shot, lookShot(d, sb?.id, shot, castShot(d, shot, jobShot(d, shot), own.offered)), opts.continuity ? shot.staging : undefined), opts.continuity ? shot.staging : undefined),
    ...inputFields({ refs, offered }),
    ...(ratio ? { ratio } : {}),
    ...(script ? { script } : {}),
    ...(text?.trim() ? { text: text.trim() } : {}),
    ...cont,
  }
}

/** The shot as a frame job sends it, with its staging (flags.storyboardContinuity). As it is otherwise. */
function withStaging(js: JobShot, staging: string | undefined): JobShot {
  const s = staging?.trim()
  return s ? { ...js, staging: s.slice(0, STAGING_MAX) } : js
}

/** Draw the frame for the shot at `index` (of `opts.storyboardId`, else the main storyboard): a first
 *  version, or a new one of `parent`. A new version of a frame keeps what Claude added to it last time, unless the shot's
 *  words or camera changed since (features/pt-claude-picks.clan, owner 2026-12-11). */
export async function drawFrame(deps: FrameDeps, index: number, how: FrameHow, opts: { text?: string; parent?: Frame; followRun?: string; modelChoice?: ModelChoice; storyboardId?: string; clipAfter?: { videoId?: string; modelChoice?: ModelChoice }; loose?: boolean; jobId?: string; extraRefs?: JobInputRef[] } = {}): Promise<string> {
  const d = liveGet(deps.doc)
  const sb = boardOf(d, opts.storyboardId)
  const shot = shotsOf(d, sb?.id)[index]
  if (!shot) throw new Error('That shot is gone.')
  // `loose`: drawn beside others (Draw the rest in parallel), with the frame before only when it is there already.
  const kept = opts.parent ? keptForRemake(d, shot.id, opts.parent.job_id) : []
  const input = await frameInput(deps.relay, d, index, opts.text, !opts.parent && !opts.loose, sb?.id, { ui: deps.ui.get(), extra: opts.extraRefs, kept, ...(continuityOn(deps) ? { continuity: true } : {}) })
  const purpose: JobPurpose = { for: 'frame', shotId: shot.id, how, ...(opts.parent ? { parentFrameId: opts.parent.id } : {}) }
  const parents = opts.parent?.job_id ? [opts.parent.job_id] : []
  const local = { ...(opts.followRun ? { followRun: opts.followRun } : {}), ...(opts.clipAfter ? { clipAfter: opts.clipAfter } : {}) }
  // What the person already answered on this board's frames goes along, so no later frame asks it again (#543).
  const answered = answeredNote(d, sb?.id)
  // `jobId`: written down by the caller before it is sent (the Producer's run; features/pt-producer.clan).
  return deps.runner.submit('frame', input, parents, purpose, opts.jobId, opts.modelChoice, { ...(Object.keys(local).length ? { local } : {}), ...(answered ? { context: [answered] } : {}) })
}

/** A picture's own shape (its measured size), for a region edit: the relay asks for the nearest size and
 *  crops back to it, so an edit of a 1344x756 frame comes back 1344x756 (features/frame-aspect.clan). An old
 *  asset without a size sends none, and nothing is cropped, as before. */
export function ownAspect(d: Pick<ProductionDocument, 'assets'>, sha: string): Aspect | undefined {
  const a = d.assets[sha]
  return a?.w && a?.h ? { w: a.w, h: a.h } : undefined
}

/** Any frame (or frame region edit) job still moving. */
function frameJobRunning(d: ProductionDocument): boolean {
  return jobsList(d).some((j) => isActive(j.state) && purposeOf(j)?.for === 'frame')
}

/** The first shot (0-based, on `storyboardId`, else the main storyboard) with no frame yet, or -1. */
export function firstUndrawn(d: ProductionDocument, storyboardId?: string): number {
  return shotsOf(d, boardOf(d, storyboardId)?.id).findIndex((s) => needsFrame(s) && !currentFrame(d, s))
}

/**
 * Whether a shot wants a drawn frame. The end card does not (live test 2026-11-18: frame 6 was a paid photo
 * nearly the same as frame 5): the render typesets it from its words (rooms/timeline.ts endCardFrom), and no
 * clip is made of it. Draw the rest and "N frames not made yet" pass it by; the person can still draw one.
 */
export const needsFrame = (s: Pick<Shot, 'kind'>): boolean => s.kind !== 'end_card'

/** Start "Draw the rest" (from the first shot with no frame). */
export async function drawTheRest(deps: FrameDeps): Promise<void> {
  deps.ui.update((u) => { u.drawingRest = true })
  await continueDrawing(deps, 'rest')
}

/**
 * Move the "Draw the rest" chain one step: when it is on and no frame is being
 * drawn, start the next shot with no frame. Turns itself off when every shot has
 * a frame, or when the next shot's last try failed (a retry that lands moves it on).
 */
export async function continueDrawing(deps: FrameDeps, how: FrameHow = 'chain'): Promise<void> {
  const ui: UiState = deps.ui.get()
  if (!ui.drawingRest) return
  const d = liveGet(deps.doc)
  const stop = () => deps.ui.update((u) => { u.drawingRest = false })
  // The storyboard open in the Storyboard panel (the node opened on the canvas), else the main one.
  const sbId = openStoryboard(d, ui.openNode)?.id
  // Once frame 1 is drawn and its person kept, every later frame carries that person, so the rest are drawn side by
  // side (UAT round 3, UX 10: two frames one after another took 108 s).
  if (keptFromFirst(d, sbId)) return drawSideBySide(deps, d, sbId, how, stop)
  if (frameJobRunning(d)) return
  const i = firstUndrawn(d, sbId)
  if (i < 0) return stop()
  const shotId = shotsOf(d, sbId)[i].id
  const lastTry = [...jobsList(d)].reverse().find((j) => {
    const p = purposeOf(j)
    return p?.for === 'frame' && p.shotId === shotId
  })
  if (lastTry && (lastTry.state === 'failed' || lastTry.state === 'cancelled') && how === 'chain') return stop()
  try {
    await drawFrame(deps, i, i === 0 && how === 'rest' ? 'first' : how, { storyboardId: sbId })
  } catch (e) {
    stop()
    throw e
  }
}

/** At most this many frames at once: the relay's in-flight limit per person (config inFlightPerParticipant, 2 live). */
export const PARALLEL_FRAMES = 2

/** The shots Draw the rest has picked and not yet submitted, per runner (UAT round 5 S2-D: frames 2 and 3 landed 1 s
 *  apart, both completions saw shot 4 open with no job yet, and shot 4 was started, and paid for, twice in the same
 *  ms). A shot is claimed synchronously, before the first await, and let go once its job is in the document. */
const claimed = new WeakMap<object, Set<string>>()
/** The shots claimed for drawing per runner: Draw the rest's and the Producer's (jobs/producer.ts), so neither starts a
 *  shot the other has picked. */
export const claimsOf = (runner: object): Set<string> => {
  let set = claimed.get(runner)
  if (!set) claimed.set(runner, (set = new Set()))
  return set
}

/** Draw the rest side by side: up to PARALLEL_FRAMES frame jobs at once, each a shot with no frame and none on its way;
 *  a shot whose last try failed is left for a retry. Each landing starts the next (the runner's completion hook). */
async function drawSideBySide(deps: FrameDeps, d: ProductionDocument, sbId: string | undefined, how: FrameHow, stop: () => void): Promise<void> {
  const shots = shotsOf(d, sbId)
  const mine = claimsOf(deps.runner)
  const tries = (shotId: string) => jobsList(d).filter((j) => { const p = purposeOf(j); return p?.for === 'frame' && p.shotId === shotId })
  // A claimed shot whose job is already in the document is counted once, as that job.
  const running = jobsList(d).filter((j) => isActive(j.state) && purposeOf(j)?.for === 'frame').length
    + [...mine].filter((id) => !tries(id).some((j) => isActive(j.state))).length
  // A shot that continues from another waits for that one's frame (flags.storyboardContinuity); the others go side by side.
  const follows = continuityOn(deps)
  const open = shots.map((s, i) => ({ s, i })).filter(({ s }) => needsFrame(s) && !currentFrame(d, s) && !mine.has(s.id)
    && !(follows && waitsFor(d, s))
    && !tries(s.id).some((j) => isActive(j.state))
    && !(how === 'chain' && ['failed', 'cancelled'].includes(tries(s.id).at(-1)?.state ?? '')))
  if (!open.length) {
    if (!running) stop()
    return
  }
  const room = Math.max(0, PARALLEL_FRAMES - running)
  const picked = open.slice(0, room)
  for (const { s } of picked) mine.add(s.id) // synchronously: a second completion landing now sees them taken
  try {
    for (const { s, i } of picked) {
      try {
        await drawFrame(deps, i, how === 'rest' ? 'next' : how, { storyboardId: sbId, loose: true })
      } finally {
        mine.delete(s.id)
      }
    }
  } catch (e) {
    for (const { s } of picked) mine.delete(s.id)
    stop()
    throw e
  }
}

/** Pick a version of a shot's frame and mark this shot's clip if that changes it. The next shot's
 *  frame is never marked (features/one-to-one-updates.clan): at most it shows "drawn from an older frame". */
export function selectFrame(store: DocumentStore, shotId: string, frameId: string) {
  return updateDoc(store, (d) => {
    const s = d.shots[shotId]
    if (!s || !d.frames[frameId] || s.pick?.current === frameId) return
    const alternates = s.pick?.alternates?.filter((a) => a !== frameId)
    s.pick = { current: frameId, ...(alternates?.length ? { alternates } : {}) }
  }, 'select frame')
}
