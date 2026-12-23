// Pro mode: the Producer makes the film up to clips (features/pt-producer.clan; owner 2026-12-10). "Make it for me" on a
// Film node opens the run (the steps, no counts and no prices) and nothing is made until Go. Then, in order:
//
//   script   the Film has no script with words: the Script agent drafts one from the linked line or brief, and the
//            run keeps it (script/skye.ts keep). A script linked or driving is used as it is.
//   plan     the shots are planned on the Film's storyboard (made when it has none) with the continuity sheet
//            (jobs/plan.ts planOrJoin). Shots already there are used as they are.
//   cast     each person and place on the sheet that no linked picture covers gets a reference picture from the
//            sheet's look, wardrobe and light, the brief and the Brand Clan read as any generate reads them: a person a
//            front, and the three-quarter, side and back views when they are in two shots or more; a place one wide.
//            Each is named (@key_front, @key_wide…), in its key's row on a Characters or Locations board (made when
//            missing), and the boards are linked into the storyboard.
//   replan   the shots are planned again so they @-name the new pictures: only while no shot has a frame (a
//            re-plan merges by shot id; a person's words stay).
//   frames   every shot's frame, shot 1 first, then two at a time (jobs/frames.ts drawFrame, claimed as Draw the rest
//            claims a shot, so a shot the person draws is passed by).
//
// Every picture is checked by Claude once it lands (jobs/check.ts): pass is done; fix makes it again once with the
// check's words, and a second fix keeps it and flags it for the person; unverifiable is never made again. The run stops
// before clips with its report; "Continue to clips" hands over to Update what follows (jobs/follow.ts).
//
// The run is data in the UI state (ProjectUi.producer: its stage, each picture's tries and checks, the jobs), like
// Follow's: every job id is written down before it is sent, and a step reads the document's jobs before it starts
// anything, so a reload carries on and never makes the same picture twice. Nothing waits on a job: each step looks at
// the jobs and starts what is next; landings and the document's changes move it on. Stop ends it after the jobs
// running now; a job that fails (a relay refusal, the spend stop) stops it with its reason, and what was made stays.
// Everything it makes is ordinary canvas content. The one canvas-bound part (placing pictures on boards) is behind
// jobs/producerCanvas.ts, so the run can move to the relay later.

import type { Aspect, CheckInput, Config, Id, Job, JobInput, JobInputRef, ProductionDocument, Ratio, Shot, View } from '../contracts/types'
import type { ProducerItem, ProducerRun, ProducerStep, ProducerTry, UiState } from '../doc/ui'
import { briefOf } from '../brief/model'
import { canvasActions } from '../canvas/chrome/actions'
import { linkInput } from '../canvas/nodes/nodes'
import { systemStore, systemUpdate } from '../doc/store'
import { newId } from '../lib/ulid'
import { liveGet } from '../model/live'
import { linkedWords, scopeOf } from '../model/scope'
import { currentFrame, jobsList, keyNamed, mainStoryboard, refNamed, refsList, scriptOfStoryboard, scriptText, shotNumber, shotsOf, storyboardOfVideo, takesOf, videoOfStoryboard } from '../model/selectors'
import { ModelStore } from '../model/store'
import { keep } from '../script/skye'
import { personSetLength, setScriptTarget, statedSeconds } from '../script/length'
export { personSetLength }
import { assetRef } from './assets'
import { checkJobInput, checkOf, STORYBOARD_FRAMES_MAX, STORYBOARD_N_MAX, storyboardCheckJobInput, storyboardCheckOf } from './check'
import { cancelFollow, followJobs, startFollow } from './follow'
import { claimsOf, continuesFromIndex, continuityOn, drawFrame, needsFrame, shotLayouts, waitsFor, type FrameDeps } from './frames'
import { ageOf, atNamed, firstName, inShot, names } from './looks'
import { planOrJoin, runningPlan } from './plan'
import { producerCanvas, REF_SIZE, type CastPurpose, type ProducerCanvas } from './producerCanvas'
import { nameAsset, ownShotList, scriptFromBrief, scriptFromLine } from './prompt'
import { isActive } from './runner'
import { briefInto, ownScript } from './scriptFirst'
import { scriptOfVideo } from './scriptVideo'
import { namedInput } from './select'
import { backgroundPeople } from './cast'
import { viewInput, viewInputs } from './views'

type Doc = ProductionDocument

/** What a run needs: the job deps, and the canvas that places its pictures (absent: the one mounted now). */
export interface ProducerDeps extends FrameDeps {
  canvas?: () => ProducerCanvas | null
}

/** At most this many of the run's pictures are being made at once: the relay's in-flight limit per person. */
export const PRODUCER_PARALLEL = 2
/** The views a person in two shots or more gets besides the front. */
export const PRODUCER_VIEWS: readonly ('three-quarter' | 'side' | 'back')[] = ['three-quarter', 'side', 'back']
/** How long a finished draft has to land on the script before the run says nothing came. */
const DRAFT_LANDS_S = 30
/** People in this many shots or more get the other views. */
export const VIEWS_FROM_SHOTS = 2

/** The flag (config flags.producer, off by default; absent is off). */
export function producerOn(config: Pick<Config, 'flags'>): boolean {
  return config.flags.producer === true
}

/** A run's box title by its step (features/pt-step-controls.clan; mock sb-go, film-on, make-go). */
export function stepTitle(run: Pick<ProducerRun, 'step'>): string {
  return run.step === 'storyboard' ? 'Make the storyboard' : run.step === 'video' ? 'Make the clips' : 'Make it for me'
}

/** The step controls' flag (config flags.stepControls, off by default; features/pt-step-controls.clan). */
export function stepControlsOn(config: Pick<Config, 'flags'>): boolean {
  return config.flags.stepControls === true
}

// ── the steps (features/pt-step-controls.clan): one run engine, each step a list of its stages ──

type Stage = ProducerRun['stage']
/** The storyboard step: plan (Claude decides how many), the cast and sets, the plan again, the views, the frames. */
export const STORYBOARD_STEP: readonly Stage[] = ['plan', 'cast', 'replan', 'views', 'frames']
/** The video step: what each clip needs (references no linked picture covers, the views, frames where there are none), then
 *  the clips through Update what follows and the ad. */
export const VIDEO_STEP: readonly Stage[] = ['cast', 'views', 'frames', 'clips']

/** Make it for me: the steps chained (the script, then the storyboard step, then the video step), each stage once; to the
 *  film, or to the frames when the person ticks Stop at the frames. Not a second pipeline: the same lists. */
export function filmStages(stopAt: ProducerRun['stopAt']): Stage[] {
  const all = ['script', ...STORYBOARD_STEP, ...VIDEO_STEP].filter((s, i, xs) => xs.indexOf(s) === i) as Stage[]
  return stopAt === 'film' ? all : all.filter((s) => s !== 'clips')
}

/** A run's stages in order, by its step. */
export function stagesOf(run: Pick<ProducerRun, 'step' | 'stopAt'>): readonly Stage[] {
  return run.step === 'storyboard' ? STORYBOARD_STEP : run.step === 'video' ? VIDEO_STEP : filmStages(run.stopAt)
}

/** The stage after `stage` in a run's list ('done' after the last). */
export function stageAfter(run: Pick<ProducerRun, 'step' | 'stopAt'>, stage: Stage): Stage {
  const list = stagesOf(run)
  const i = list.indexOf(stage)
  return i < 0 ? 'done' : list[i + 1] ?? 'done'
}

// ── what the Film has ───────────────────────────────────────────────────────

/** What is linked into a Film that the Producer reads: its brief, a script with words, a line, pictures, the Brand Clan. */
export interface FilmInputs {
  brief?: { id: Id; title: string }
  scriptId?: Id
  line?: string
  /** Linked pictures, as @names. */
  pictures: string[]
  brandClan?: string
  /** Notes and documents linked in. */
  more: number
}

/** The script a Film's storyboard (or the Film itself) is driven by, when it has words. */
function scriptWithWords(d: Doc, videoId: Id): Id | undefined {
  const sb = storyboardOfVideo(d, videoId)
  const ids = [sb ? scriptOfStoryboard(d, sb.id)?.id : undefined, scriptOfVideo(d, videoId)]
  return ids.find((id) => !!id && !!scriptText(d, id).trim())
}

export function filmInputs(d: Doc, videoId: Id, storyboardId?: Id): FilmInputs {
  // A storyboard step on a storyboard with no Film has videoId '' (UAT 2026-12-21 R53: its report said "Nothing linked
  // besides the film" while every frame went with the person's pictures and the Set's views): it reads its storyboard.
  const sb = (storyboardId ? d.storyboards[storyboardId] : undefined) ?? (videoId ? storyboardOfVideo(d, videoId) : undefined)
  const film = videoId && d.videos[videoId] ? scopeOf(d, videoId) : []
  const items = [...film, ...(sb ? scopeOf(d, sb.id) : [])]
  const brief = (videoId ? briefOf(d, videoId) : undefined) ?? (sb ? briefOf(d, sb.id) : undefined)
  const line = linkedWords(film).map((t) => t.words).join('\n').trim()
  const pictures: string[] = []
  // A Set's views are one input, "the Summer Sound Set's 6 views", not six @names.
  const views = new Map<Id, number>()
  for (const it of items) {
    if (it.via === 'mention') continue
    if (it.kind === 'ref' && it.through && d.sets?.[it.through]) { views.set(it.through, (views.get(it.through) ?? 0) + 1); continue }
    const name = it.kind === 'ref' || it.kind === 'key' ? it.name : undefined
    if (name && !pictures.includes(`@${name}`)) pictures.push(`@${name}`)
  }
  // The pictures a set brings (its own Refs: textures, a site map) went with the storyboard's jobs too.
  for (const setId of new Set([...views.keys(), ...items.filter((it) => it.kind === 'set' && it.via !== 'mention').map((it) => it.id)])) {
    for (const l of Object.values(d.links ?? {})) {
      if ((l.to.kind as string) !== 'set' || l.to.id !== setId || l.from.kind !== 'ref') continue
      const r = d.refs?.[l.from.id]
      const name = r ? `@${r.key}_${r.variant}` : undefined
      if (name && r!.asset && !pictures.includes(name)) pictures.push(name)
    }
  }
  for (const [setId, n] of views) {
    const words = `the ${d.sets?.[setId]?.name?.trim() || 'Set'} Set's ${n === 1 ? 'view' : `${n} views`}`
    if (!pictures.includes(words)) pictures.push(words)
  }
  const clan = items.find((it) => it.kind === 'brand_clan' && it.via !== 'mention')
  const more = items.filter((it) => it.via !== 'mention' && (it.kind === 'note' || it.kind === 'document' || (it.kind === 'text' && !line))).length
  const scriptId = scriptWithWords(d, videoId)
  return {
    ...(brief ? { brief: { id: brief.brief.id, title: brief.brief.title?.trim() || 'Brief' } } : {}),
    ...(scriptId ? { scriptId } : {}),
    ...(line ? { line } : {}),
    pictures,
    ...(clan ? { brandClan: d.brand_clans?.[clan.id]?.title?.trim() || 'Brand Clan' } : {}),
    more,
  }
}

// ── the film's length (final click-through 2026-12-12) ──

/** The film's length the linked line or brief states (script/length.ts statedSeconds): the line first, then the brief's
 *  format, then the rest of its words. Undefined: none stated. */
export function statedLength(d: Doc, videoId: Id): { s: number; from: 'line' | 'brief' } | undefined {
  const sb = storyboardOfVideo(d, videoId)
  const words = [...linkedWords(scopeOf(d, videoId)), ...(sb ? linkedWords(scopeOf(d, sb.id)) : [])].map((t) => t.words).join('\n')
  const fromLine = statedSeconds(words)
  if (fromLine) return { s: fromLine, from: 'line' }
  const spine = (briefOf(d, videoId) ?? (sb ? briefOf(d, sb.id) : undefined))?.brief.spine
  if (!spine) return undefined
  const fromBrief = statedSeconds(spine.format, { format: true })
    ?? statedSeconds([spine.proposition, spine.feel, spine.tone, ...(spine.mandatories ?? [])].filter(Boolean).join('\n'))
  return fromBrief ? { s: fromBrief, from: 'brief' } : undefined
}

/** The ids of the chain a Film's length is on: its script (with words, or the one it drives through), storyboard and itself. */
function lengthChain(d: Doc, run: Pick<ProducerRun, 'videoId' | 'scriptId' | 'storyboardId'>): { scriptId?: Id; storyboardId?: Id; videoId: Id } {
  const sb = run.storyboardId ? d.storyboards[run.storyboardId] : storyboardOfVideo(d, run.videoId)
  const scriptId = run.scriptId ?? scriptWithWords(d, run.videoId) ?? (sb ? scriptOfStoryboard(d, sb.id)?.id : undefined)
  return { ...(scriptId ? { scriptId } : {}), ...(sb ? { storyboardId: sb.id } : {}), videoId: run.videoId }
}

/** Look for the length the line or brief states, once per run, and keep it on the run unless the person set one. */
export async function readLength(deps: Pick<FrameDeps, 'doc' | 'ui'>, runId: string): Promise<void> {
  const run = deps.ui.get().producer
  if (!run || run.id !== runId || run.length?.read || (run.step && run.step !== 'film')) return
  const d = deps.doc.get()
  const said = statedLength(d, run.videoId)
  const chain = said && deps.doc instanceof ModelStore ? await deps.doc.chain().catch(() => []) : []
  const set = !!said && personSetLength(chain, deps.doc.get(), lengthChain(deps.doc.get(), run))
  deps.ui.update((u) => {
    if (u.producer?.id !== runId || u.producer.length?.read) return
    u.producer.length = { read: true, ...(said && !set ? { s: said.s, from: said.from } : {}) }
  })
}

/** The stated length on the script, its storyboard and the Film (one value along the chain, script/length.ts), before the
 *  script is drafted and the plan made. Again after the run made its script, which took the old length. */
async function applyLength(deps: FrameDeps, run: ProducerRun): Promise<void> {
  if (!run.length?.read) await readLength(deps, run.id)
  const now = deps.ui.get().producer
  const s = now?.length?.s
  if (!now || !s) return
  const d = deps.doc.get()
  const at = lengthChain(d, now)
  const off = (at.scriptId && d.scripts[at.scriptId]?.target_s !== s) || (at.storyboardId && d.storyboards[at.storyboardId]?.target_s !== s) || d.videos[at.videoId]?.target_s !== s
  if (!off) return
  await systemUpdate(deps.doc, (x) => {
    if (at.scriptId) setScriptTarget(x, at.scriptId, at.storyboardId, s)
    else if (at.storyboardId) setScriptTarget(x, '', at.storyboardId, s)
    if (x.videos[at.videoId]) x.videos[at.videoId].target_s = s
  }, `set the film length to ${s} s, as the ${now.length!.from} says`)
  note(deps, (r) => { if (r.length) r.length.applied = true })
}

/** The film's length a run says (the box before Go): the stated one it will use, else the chain's. */
export function runSeconds(d: Doc, run: Pick<ProducerRun, 'videoId' | 'storyboardId' | 'length'>): number {
  const sb = run.storyboardId ? d.storyboards[run.storyboardId] : storyboardOfVideo(d, run.videoId)
  return run.length?.s ?? sb?.target_s ?? d.videos[run.videoId]?.target_s ?? 15
}

/** The lines a script says on the canvas: what the Producer kept when its run wrote it (planning moves the scene's words into
 *  the shots, and scriptText reads every storyboard's shots in the scene), else its lines now. The Script card and a
 *  storyboard it drives say the same (final click-through 2026-12-12: Storyboard 3 said 12 lines, the Script 8). */
export function scriptLineCount(d: Doc, run: ProducerRun | undefined, scriptId: Id): number {
  if (run?.made.script && run.scriptId === scriptId && run.lines) return run.lines
  return scriptLines(d, scriptId)
}

/** Is a run under way (from Go until it stops or is done)? */
export function producerBusy(run: ProducerRun | undefined): boolean {
  return !!run && !run.reviewing && !run.stopped && run.stage !== 'done'
}

/** Why "Make it for me" is off on this Film, or null. Nothing is checked for price: the relay's spend stop is the limit. */
export function producerBlocked(d: Doc, ui: Pick<UiState, 'producer' | 'following'>, videoId: Id): string | null {
  if (!d.videos[videoId]) return 'This film is gone.'
  const f = filmInputs(d, videoId)
  const sb = storyboardOfVideo(d, videoId)
  const shots = sb ? shotsOf(d, sb.id).length : 0
  if (!f.brief && !f.scriptId && !f.line && !f.pictures.length && !shots) return 'Link a brief, a script or pictures into the Film first.'
  if (!f.brief && !f.scriptId && !f.line && !shots) return 'Link a brief, a script or a line too: the Producer writes the film from it.'
  const run = ui.producer
  if (run && run.videoId !== videoId && (producerBusy(run) || run.reviewing)) return 'The Producer is making another film. Let it finish or stop it first.'
  // A step run (features/pt-step-controls.clan) holds the film too: one run at a time.
  if (run && run.step && run.step !== 'film' && (producerBusy(run) || run.reviewing)) return run.step === 'storyboard' ? 'The Producer is making a storyboard. Let it finish or stop it first.' : 'The Producer is making the clips. Let it finish or stop it first.'
  if (ui.following) return 'An update is running. Let it finish or stop it first.'
  return null
}

// ── the run's state, for the box and the Film card ──────────────────────────

const note = (deps: FrameDeps, fn: (r: ProducerRun) => void) => deps.ui.update((u) => { if (u.producer) fn(u.producer) })
const noteItem = (deps: FrameDeps, itemId: string, fn: (it: ProducerItem) => void) => note(deps, (r) => {
  const it = r.items.find((x) => x.id === itemId)
  if (it) fn(it)
})
const noteTry = (deps: FrameDeps, itemId: string, job: string, fn: (t: ProducerTry) => void) => noteItem(deps, itemId, (it) => {
  const t = it.tries.find((x) => x.job === job)
  if (t) fn(t)
})

/** Every job the run started (its stage jobs, each picture's tries and checks). */
export function runJobIds(run: ProducerRun): string[] {
  const out = [run.scriptJob, run.planJob, run.replanJob, run.boardCheck?.job].filter((x): x is string => !!x)
  for (const it of run.items) for (const t of it.tries) out.push(t.job, ...(t.check ? [t.check] : []))
  return out
}

/** How many times a picture was found wrong. */
const fixes = (it: ProducerItem) => it.tries.filter((t) => t.verdict === 'fix').length

/** Is this try the picture made again after a check said fix? */
export const isRedo = (it: ProducerItem, t: ProducerTry) => !!t.storyboard || (it.tries.indexOf(t) > 0 && it.tries.slice(0, it.tries.indexOf(t)).some((x) => x.verdict === 'fix'))

/** The storyboard check named this frame and it is not made again for it yet (features/pt-storyboard-continuity.clan). */
const owesStoryboardRedo = (it: ProducerItem) => !!it.storyboardFix && !it.tries.some((t) => t.storyboard)

/** The try a picture stands on now: the last one that was made (a redo that failed leaves the one before). */
export const standing = (d: Doc, it: ProducerItem): ProducerTry | undefined =>
  [...it.tries].reverse().find((t) => !t.failed && d.jobs[t.job]?.state === 'completed')

/** Where one picture is. */
export type ItemState = 'todo' | 'making' | 'checking' | 'redo' | 'passed' | 'unchecked' | 'flagged' | 'failed' | 'skipped'

export function itemState(d: Doc, it: ProducerItem): ItemState {
  if (it.skipped) return 'skipped'
  const last = it.tries.at(-1)
  if (!last) return 'todo'
  // Named by the storyboard check: made again once with its words, whatever its own check said.
  if (owesStoryboardRedo(it)) return 'redo'
  // A picture made again that failed: the first one stays as it was, flagged for the person (never a third try).
  if (isRedo(it, last) && (last.failed || ['failed', 'cancelled'].includes(d.jobs[last.job]?.state ?? ''))) return 'flagged'
  if (last.failed) return 'failed'
  const j = d.jobs[last.job]
  if (!j || isActive(j.state)) return 'making'
  if (j.state !== 'completed') return 'failed'
  if (!last.verdict) return 'checking'
  if (last.verdict === 'pass') return 'passed'
  if (last.verdict === 'unverifiable') return 'unchecked'
  // Made again for the storyboard check and still wrong: flagged for the person (one round only).
  return fixes(it) >= 2 || last.storyboard ? 'flagged' : 'redo'
}

const DONE_STATES: readonly ItemState[] = ['passed', 'unchecked', 'flagged', 'skipped']
const doneItem = (d: Doc, it: ProducerItem) => DONE_STATES.includes(itemState(d, it))

/** The shots whose frame a run flagged, on this storyboard. */
export function flaggedFrames(d: Doc, run: ProducerRun | undefined, storyboardId: Id | undefined): Set<string> {
  if (!run || !storyboardId || run.storyboardId !== storyboardId) return new Set()
  return new Set(run.items.filter((i) => i.kind === 'frame' && i.shotId && itemState(d, i) === 'flagged').map((i) => i.shotId!))
}

/**
 * The run's mark on its own pictures on the canvas, by node id (canvas v2, owner 2026-12-11): a flagged picture is marked
 * (amber outline, CHECK); a picture that passed, or was not flagged, shows nothing: no rights chip, no dot.
 */
export function pictureMarks(d: Doc, run: ProducerRun | undefined): Map<string, 'pass' | 'flag'> {
  const out = new Map<string, 'pass' | 'flag'>()
  if (!run) return out
  for (const it of run.items) {
    if (it.kind !== 'reference') continue
    const flagged = itemState(d, it) === 'flagged'
    for (const t of it.tries) if (d.jobs[t.job]?.state === 'completed') out.set(t.job, flagged && t === standing(d, it) ? 'flag' : 'pass')
  }
  return out
}

/** "@biscuit_front", "frame 4". */
export function itemName(d: Doc, it: ProducerItem): string {
  if (it.kind === 'frame') return `frame ${shotNumber(d, it.shotId)}`
  return `@${it.key}_${it.variant}`
}

/** A place as a sentence says it: "Lighthouse, West Coast of Ireland (interior)" is "the lighthouse interior"; "Maeve's
 *  kitchen" stays as it is. */
export function placeSaid(name: string): string {
  const main = name.split(/[,(:;–—]|\s-\s/)[0].trim() || name.trim()
  const qual = name.match(/\(([^)]+)\)/)?.[1]?.trim()
  const said = `${main}${qual ? ` ${qual}` : ''}`.replace(/\s+/g, ' ')
  if (/^[A-Z][\w-]*['’]s\b/.test(said)) return said
  const low = said.toLowerCase()
  return low.startsWith('the ') ? low : `the ${low}`
}

const VIEW_SAID: Record<string, string> = { 'three-quarter': 'three-quarter view', side: 'side view', back: 'back view' }

/** What a picture is, in words for the box (live test 2026-12-11: the box said "making @lighthousewestcoast2_wide"):
 *  "Maeve", "Maeve's side view", "the lighthouse interior", "frame 4". */
export function itemWords(d: Doc, it: ProducerItem): string {
  if (it.kind === 'frame') return `frame ${shotNumber(d, it.shotId)}`
  const of = it.of?.trim() || `${it.key!.charAt(0).toUpperCase()}${it.key!.slice(1)}`
  if (it.role === 'location') return placeSaid(of)
  return it.view ? `${of}'s ${VIEW_SAID[it.view] ?? `${it.view} view`}` : of
}

export const capFirst = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)}`

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** The words for what the run is doing now, after "The Producer is …" (the Film card's line). */
/**
 * The run's job that waits on the person, if one does (UAT 2026-12-21 R54: the Camera agent asked about frame 4 inside the
 * frame's tile, its answers cut off, and the run waited six minutes saying "drawing frame 4 of 6"): the job, and what it is
 * about in words ("frame 4", "the CMO's reference picture", "the shot plan").
 */
export function producerWaiting(d: Doc, run: ProducerRun): { jobId: string; about: string; agent: 'Director' | 'Camera' } | undefined {
  if (run.reviewing || run.stopped || run.stage === 'done') return undefined
  const frames = run.items.filter((i) => i.kind === 'frame')
  for (const i of run.items) {
    const t = i.tries.at(-1)
    if (!t || d.jobs[t.job]?.state !== 'needs_input') continue
    return { jobId: t.job, about: i.kind === 'frame' ? `frame ${frames.indexOf(i) + 1}` : itemWords(d, i), agent: 'Camera' }
  }
  for (const id of [run.planJob, run.replanJob]) if (id && d.jobs[id]?.state === 'needs_input') return { jobId: id, about: 'the shot plan', agent: 'Director' }
  return undefined
}

/** "waiting for you: the Camera agent asks about frame 4". */
export const waitingWords = (w: { about: string; agent: string }) => `waiting for you: the ${w.agent} agent asks about ${w.about}`

export function producerDoing(d: Doc, run: ProducerRun): string {
  const waiting = producerWaiting(d, run)
  if (waiting) return waitingWords(waiting)
  const frames = run.items.filter((i) => i.kind === 'frame')
  // "Now" names only a picture whose job was sent and is moving; one checked now says checking.
  const sent = (i: ProducerItem) => { const t = i.tries.at(-1); const j = t && d.jobs[t.job]; return !!j && isActive(j.state) }
  const making = run.items.find(sent)
  const checking = run.items.find((i) => itemState(d, i) === 'checking')
  switch (run.stage) {
    case 'script': return 'writing the script'
    case 'plan': return 'planning the shots'
    case 'replan': return 'naming the cast in each shot'
    case 'views':
    case 'cast': return making ? `making ${itemWords(d, making)}` : checking ? `checking ${itemWords(d, checking)}` : 'making the cast and sets'
    case 'frames': {
      const now = frames.find(sent)
      return now ? `drawing frame ${frames.indexOf(now) + 1} of ${frames.length}` : checking ? `checking ${itemWords(d, checking)}` : 'drawing the frames'
    }
    case 'clips': return 'filming the clips'
    default: return 'done'
  }
}

/** One row of the box's step list. */
export interface ProducerRow { key: string; state: 'done' | 'now' | 'wait' | 'flag'; title: string; sub?: string }

const STAGES = ['script', 'plan', 'cast', 'replan', 'views', 'frames', 'clips', 'done'] as const
const past = (run: ProducerRun, s: (typeof STAGES)[number]) => STAGES.indexOf(run.stage) > STAGES.indexOf(s)

/** A script's lines with words. */
const scriptLines = (d: Doc, scriptId: Id) => scriptText(d, scriptId).split('\n').filter((l) => l.trim()).length

/** What the box and the card show: the steps with counts as the run learns them, and the report's numbers. */
/** The storyboard's name as the box says it ("on the Stay a while storyboard"): its own title, else the film's (`name`,
 *  as the Film card titles it); a default title says just "the storyboard". */
/** A storyboard name short enough for a step's line (live test 2026-12-11: the whole project title wrapped). */
const NAME_MAX = 32
const boardWords = (title: string | undefined) => {
  const t = title?.trim()
  return t && t.length <= NAME_MAX && !/^(storyboard( \d+)?|untitled.*|video|film)$/i.test(t) ? `the ${t} storyboard` : 'the storyboard'
}

/** `name`: the Film's name as its card shows it (the box passes it; absent, the storyboard's own title). */
export function producerView(d: Doc, run: ProducerRun, name?: string) {
  const sb = run.storyboardId ? d.storyboards[run.storyboardId] : storyboardOfVideo(d, run.videoId)
  const shots = sb ? shotsOf(d, sb.id) : []
  const refs = run.items.filter((i) => i.kind === 'reference')
  const frames = run.items.filter((i) => i.kind === 'frame')
  const states = run.items.map((i) => ({ it: i, s: itemState(d, i) }))
  const checked = states.filter(({ it }) => it.tries.some((t) => t.verdict === 'pass' || t.verdict === 'fix'))
  const madeAgain = (it: ProducerItem) => it.tries.some((t) => t.verdict === 'fix' || t.storyboard)
  const firstTime = states.filter(({ it, s }) => s === 'passed' && !madeAgain(it)).length
  const again = states.filter(({ it, s }) => s === 'passed' && madeAgain(it)).length
  const flagged = states.filter(({ s }) => s === 'flagged').map(({ it }) => it)
  const unchecked = states.filter(({ s }) => s === 'unchecked').length
  // Made: a picture whose job finished (or was named or landed), whatever the page heard first after a reload.
  const landed = (it: ProducerItem) => it.tries.some((t) => !t.failed && (t.named || d.jobs[t.job]?.state === 'completed' || (d.jobs[t.job]?.outputs?.length ?? 0) > 0
    || (it.kind === 'frame' && Object.values(d.frames).some((f) => f.job_id === t.job))))
  const drawn = frames.filter(landed).length
  const madeRefs = refs.filter(landed).length
  const lines = run.lines ?? (run.scriptId ? scriptLines(d, run.scriptId) : 0)
  const stopped = !!run.stopped
  const rowState = (s: (typeof STAGES)[number]): ProducerRow['state'] => (past(run, s) ? 'done' : run.stage === s && !stopped && !run.reviewing ? 'now' : 'wait')
  // Characters, not people: a dog is one too (live test 2026-12-11).
  const castWords = run.cast ? `${plural(run.cast.people, 'character')}, ${plural(run.cast.places, 'place')}` : ''
  const nowFrame = frames.find((f) => itemState(d, f) === 'making')
  // The picture being made now, named in words on the cast step (canvas v2: "Now: Maeve's side view.").
  const nowRef = ['cast', 'views'].includes(run.stage) ? refs.find((r) => { const t = r.tries.at(-1); const j = t && !t.named && d.jobs[t.job]; return !!j && isActive(j.state) }) : undefined
  const has = new Set(stagesOf(run))
  const stepRun = run.step === 'storyboard' || run.step === 'video'
  const clipShots = shots.filter((s) => s.kind !== 'end_card')
  const filmed = clipShots.filter((s) => takesOf(d, s.id).length > 0).length
  const all: ProducerRow[] = [
    { key: 'script', state: rowState('script'), title: past(run, 'script') ? 'Script written' : 'Writing the script',
      sub: past(run, 'script') ? (run.made.script ? `${plural(lines, 'line')}, kept on the Script node.` : 'Your script, as it is.') : undefined },
    { key: 'plan', state: rowState('plan'), title: past(run, 'plan') ? 'Shots planned' : 'Planning the shots',
      sub: past(run, 'plan') ? `${plural(shots.length, 'shot')} on ${boardWords(name ?? sb?.title)}.` : undefined },
    // The cast and sets: the fronts and wides, the plan again so the shots name them, then the views (people in 2+ shots).
    { key: 'cast', state: past(run, 'views') ? 'done' : ['cast', 'replan', 'views'].includes(run.stage) && !stopped && !run.reviewing ? 'now' : 'wait',
      title: past(run, 'views') ? (stepRun ? 'References made' : 'Cast and sets made') : (stepRun ? 'Making the references' : 'Making the cast and sets'),
      sub: run.stage === 'replan' && !stopped ? `${madeRefs} of ${plural(refs.length, 'picture')} made. Now: naming them in each shot.`
        : run.stage === 'cast' || past(run, 'cast')
          ? refs.length ? `${castWords}: ${plural(refs.length, 'picture')}${past(run, 'views') ? ', named and on the boards' : `, ${madeRefs} made`}.${nowRef && !stopped ? ` Now: ${itemWords(d, nowRef)}.` : ''}` : 'Nothing to make: your pictures cover everyone.'
          : undefined },
    { key: 'frames', state: rowState('frames'), title: past(run, 'frames') ? 'Frames drawn' : 'Drawing the frames',
      sub: frames.length ? `${drawn} of ${frames.length} drawn.${nowFrame ? ` Now: frame ${frames.indexOf(nowFrame) + 1}.` : ''}` : undefined },
    { key: 'check', state: flagged.length && run.stage === 'done' ? 'flag' : run.stage === 'done' ? 'done' : checked.length || ['cast', 'views', 'frames'].includes(run.stage) ? (stopped ? 'wait' : 'now') : 'wait',
      title: 'Checking each picture',
      sub: checked.length || unchecked ? [`${checked.length} checked: ${firstTime} passed`, again ? `${again} made again and passed` : '', flagged.length ? `${flagged.length} flagged` : '', unchecked ? `${unchecked} not checked` : ''].filter(Boolean).join(', ') + '.' : undefined },
    // The clips (the video step, and Make it for me to the film): through Update what follows, then the ad.
    { key: 'clips', state: rowState('clips'), title: past(run, 'clips') ? 'Clips filmed' : 'Filming the clips',
      sub: clipShots.length && (run.stage === 'clips' || past(run, 'clips')) ? `${filmed} of ${clipShots.length} filmed${run.askEachClip ? ', asking you at each clip' : ', the Producer picks each clip\'s model'}.` : undefined },
  ]
  // Each step shows its own stages (features/pt-step-controls.clan); the check runs wherever pictures are made.
  const rows = all.filter((r) => r.key === 'check' ? has.has('cast') || has.has('frames') : r.key === 'cast' ? has.has('cast') : has.has(r.key as Stage))
  return {
    rows, shots, sb, refs, frames, drawn, firstTime, again, flagged, unchecked, checked: checked.length, lines, filmed, clips: clipShots.length,
    total: run.items.filter((i) => !i.skipped).length,
    frameNow: nowFrame ? frames.indexOf(nowFrame) + 1 : undefined,
  }
}

/**
 * How far a run is, for the Film card's bar (canvas v2): the share of its steps done (script, plan, then each picture), and
 * one line on the stage now ("Cast and sets: 6 of 8 pictures made. Frames next.").
 */
export function producerProgress(d: Doc, run: ProducerRun): { share: number; words?: string } {
  const v = producerView(d, run)
  const doneOf = (xs: ProducerItem[]) => xs.filter((i) => DONE_STATES.includes(itemState(d, i))).length
  const refs = v.refs.length
  const madeRefs = doneOf(v.refs)
  // Each stage its part of the bar, so it never goes back as the run learns how much there is: the script and the plan a
  // tenth each, the cast and sets four tenths, the frames the rest.
  const part = (n: number, of: number) => (of ? n / of : 0)
  const clipsShare = run.stage === 'clips' && v.clips ? v.filmed / v.clips : 0
  const share = run.stage === 'done' ? 1
    : run.stage === 'clips' ? 0.85 + 0.15 * clipsShare
    : run.stage === 'script' ? 0
      : run.stage === 'plan' ? 0.1
        : run.stage === 'frames' ? 0.6 + 0.4 * part(doneOf(v.frames), v.frames.length)
          : run.stage === 'cast' ? 0.2 + 0.25 * part(doneOf(v.refs.filter((i) => !i.view)), v.refs.filter((i) => !i.view).length)
            : run.stage === 'replan' ? 0.45
              : 0.5 + 0.1 * part(doneOf(v.refs.filter((i) => !!i.view)), v.refs.filter((i) => !!i.view).length)
  const waiting = producerWaiting(d, run)
  const words = waiting ? `${capFirst(waitingWords(waiting))}. Answer in the Producer's box.`
    : ['cast', 'replan', 'views'].includes(run.stage) && refs ? `Cast and sets: ${madeRefs} of ${plural(refs, 'picture')} made. Frames next.`
    : run.stage === 'clips' ? `Clips: ${v.filmed} of ${v.clips} filmed. Then the ad is cut.`
    : run.stage === 'frames' && v.frames.length ? `Frames: ${v.drawn} of ${v.frames.length} drawn. ${stagesOf(run).includes('clips') ? 'Then the clips.' : 'Then it stops before clips.'}`
      : run.stage === 'plan' ? 'Planning the shots from the script.' : run.stage === 'script' ? 'Writing the script from what is linked.' : undefined
  return { share, words }
}

// ── starting, stopping ──────────────────────────────────────────────────────

/** "Make it for me": the run opens with its steps shown; nothing is made until Go. */
export function openProducer(deps: FrameDeps, videoId: Id, opts: { steps?: boolean } = {}): ProducerRun {
  // One run per film: pressed again, the run there is (the box shows it).
  const there = deps.ui.get().producer
  if (there?.videoId === videoId && (there.step ?? 'film') === 'film' && !there.stopped && there.stage !== 'done') return there
  const d = deps.doc.get()
  const why = producerBlocked(d, deps.ui.get(), videoId)
  if (why) throw new Error(why)
  // With the step controls (features/pt-step-controls.clan), Make it for me is the steps chained, to the film by default.
  const run: ProducerRun = {
    id: newId('producer'), videoId, startedAt: new Date().toISOString(), stage: 'script', reviewing: true, made: { boards: {} }, reused: [], items: [],
    ...(opts.steps ? { step: 'film' as const, stopAt: 'film' as const } : {}),
  }
  // A new run: the last one's report goes.
  deps.ui.update((u) => { u.producer = run; u.producerLast = undefined })
  // The length the line or brief states, for the box to say before Go.
  void readLength(deps, run.id)
  return run
}

/** Why a step run cannot start on its node, or null (features/pt-step-controls.clan). Nothing is checked for price. */
export function stepBlocked(d: Doc, ui: Pick<UiState, 'producer' | 'following'>, step: ProducerStep, nodeId: Id): string | null {
  if (step === 'film') return producerBlocked(d, ui, nodeId)
  const sbId = step === 'storyboard' ? nodeId : storyboardOfVideo(d, nodeId)?.id
  if (step === 'storyboard' && !d.storyboards[nodeId]) return 'This storyboard is gone.'
  if (step === 'video' && !d.videos[nodeId]) return 'This film is gone.'
  const shots = sbId ? shotsOf(d, sbId) : []
  if (step === 'video' && !shots.length) return 'No shots yet: make the storyboard first.'
  if (step === 'storyboard' && !shots.length) {
    const script = sbId ? scriptOfStoryboard(d, sbId) : undefined
    if (!script || !scriptText(d, script.id).trim()) return 'Write the script first: the storyboard is planned from it.'
  }
  const run = ui.producer
  if (run && (producerBusy(run) || run.reviewing) && !(run.step === step && (step === 'storyboard' ? run.storyboardId === nodeId : run.videoId === nodeId))) {
    return run.step === 'storyboard' ? 'The Producer is making a storyboard. Let it finish or stop it first.' : run.step === 'video' ? 'The Producer is making the clips. Let it finish or stop it first.' : 'Make it for me is making this film. Let it finish or stop it first.'
  }
  if (ui.following) return 'An update is running on this film. Let it finish or stop it first.'
  return null
}

/**
 * A step's own run (features/pt-step-controls.clan): Make the storyboard (the storyboard step) or Make clips (the video
 * step) with the step's Claude decides on. The box shows what it will make, with counts and no prices; nothing is made
 * until Go. The same run, box, checks, names and boards as Make it for me: one run at a time.
 */
export function openStep(deps: FrameDeps, step: 'storyboard' | 'video', nodeId: Id): ProducerRun {
  const there = deps.ui.get().producer
  if (there && there.step === step && (step === 'storyboard' ? there.storyboardId === nodeId : there.videoId === nodeId) && !there.stopped && there.stage !== 'done') return there
  const d = deps.doc.get()
  const why = stepBlocked(d, deps.ui.get(), step, nodeId)
  if (why) throw new Error(why)
  const sbId = step === 'storyboard' ? nodeId : storyboardOfVideo(d, nodeId)?.id
  const videoId = step === 'video' ? nodeId : (sbId ? videoOfStoryboard(d, sbId)?.id : undefined) ?? ''
  const run: ProducerRun = {
    id: newId('producer'), videoId, step, startedAt: new Date().toISOString(), stage: stagesOf({ step })[0], reviewing: true,
    ...(sbId ? { storyboardId: sbId } : {}), made: { boards: {} }, reused: [], items: [],
  }
  deps.ui.update((u) => { u.producer = run; u.producerLast = undefined })
  return run
}

/** Where Make it for me stops, chosen at Go (owner 2026-12-11: the film, unless Stop at the frames is ticked); and the
 *  clips stage asking at each clip. */
export function setStopAt(deps: Pick<FrameDeps, 'ui'>, stopAt: 'frames' | 'film', askEachClip?: boolean) {
  note(deps as FrameDeps, (r) => {
    if (!r.reviewing) return
    r.stopAt = stopAt
    if (askEachClip !== undefined) r.askEachClip = askEachClip || undefined
  })
}

/** What a step will make, counted before Go where it is known (features/pt-step-controls.clan; no prices). A count learned
 *  only after the plan is undefined: the box says when it fills in. */
export interface StepCounts { shots?: number; references?: number; views?: number; frames?: number; checks?: number; clips?: number; fromWords?: number }

export function stepCounts(d: Doc, run: ProducerRun): StepCounts {
  const sbId = run.storyboardId ?? storyboardOfVideo(d, run.videoId)?.id
  const shots = sbId ? shotsOf(d, sbId) : []
  const drawn = shots.filter((s) => s.kind !== 'end_card')
  const undrawn = drawn.filter((s) => needsFrame(s) && !currentFrame(d, s)).length
  const planned = run.step === 'video' || (shots.length > 0)
  // The cast and sets the run would make now: from the continuity sheet, for what no linked picture covers.
  const cast = sbId && planned && d.storyboards[sbId]?.continuity ? castItems(d, { ...run, items: [], reused: [] }, sbId).items : []
  const fronts = cast.filter((i) => !i.view)
  const own = sbId && planned ? viewItems(d, { items: cast }, sbId) : []
  const camera = sbId && planned && stagesOf(run).includes('clips') ? cameraViews(d, { items: [...cast, ...own] }, sbId) : []
  const views = own.length + camera.length
  const references = planned ? fronts.length + views : undefined
  const frames = planned ? undrawn : undefined
  const clips = run.step === 'video' || (run.step === 'film' && run.stopAt === 'film') ? (planned ? drawn.length : undefined) : undefined
  return {
    ...(planned ? { shots: drawn.length } : {}),
    references, ...(planned ? { views } : {}), frames,
    checks: references !== undefined && frames !== undefined ? references + frames : undefined,
    ...(clips !== undefined ? { clips } : {}),
  }
}

/** "See the last run" on the Film card: the last closed run's box (its report, its flags and Show me) opens again. */
export function reopenLast(deps: Pick<FrameDeps, 'ui'>, videoId: Id): boolean {
  const ui = deps.ui.get()
  const last = ui.producerLast
  if (!last || last.videoId !== videoId || ui.producer) return false
  deps.ui.update((u) => { u.producer = u.producerLast; u.producerLast = undefined })
  return true
}

/** Go: the run starts. Refused while Update what follows runs. */
export async function goProducer(deps: ProducerDeps): Promise<void> {
  const run = deps.ui.get().producer
  if (!run?.reviewing) return
  if (deps.ui.get().following) throw new Error('An update is running. Let it finish or stop it first.')
  // What it runs from, as it is now: the report says these, whatever is linked later.
  const used = filmInputs(deps.doc.get(), run.videoId, run.storyboardId)
  note(deps, (r) => { r.reviewing = false; r.startedAt = new Date().toISOString(); r.used = used })
  // The run goes on by itself: the press is done once it has started (live test 2026-12-11: Stop stayed off a minute).
  void continueProducer(deps)
}

/** Cancel before Go (nothing was made, the run goes), or Stop: it ends after the jobs running now. */
export async function stopProducer(deps: ProducerDeps): Promise<void> {
  const run = deps.ui.get().producer
  if (!run) return
  if (run.reviewing) return void deps.ui.update((u) => { u.producer = undefined })
  if (run.stopped || run.stage === 'done') return
  note(deps, (r) => { r.cancel = true })
  // The clips stage: its update stops after the clip being made now (features/pt-step-controls.clan).
  if (run.stage === 'clips' && run.followId && deps.ui.get().following?.id === run.followId) {
    note(deps, (r) => { r.followId = undefined })
    await cancelFollow(deps)
  }
  void continueProducer(deps)
}

/** Carry on after a stop: from the next picture; a picture whose try failed is made again. */
export async function carryOn(deps: ProducerDeps): Promise<void> {
  const run = deps.ui.get().producer
  if (!run?.stopped) return
  if (deps.ui.get().following) throw new Error('An update is running. Let it finish or stop it first.')
  note(deps, (r) => { r.stopped = undefined; r.cancel = undefined })
  void continueProducer(deps)
}

/** Close the box (a stopped run, or Done on the report). What was made stays, tagged until touched; the run is kept as the
 *  last one (its report, flags and Show me) until a new run starts. */
export function closeProducer(deps: Pick<FrameDeps, 'ui'>) {
  deps.ui.update((u) => { if (u.producer) u.producerLast = u.producer; u.producer = undefined })
}

/** The storyboard Update what follows works on (jobs/follow.ts reads the project's main storyboard). */
export function clipsBlocked(d: Doc, run: ProducerRun): string | null {
  const sb = run.storyboardId ?? storyboardOfVideo(d, run.videoId)?.id
  if (!sb || !shotsOf(d, sb).length) return 'There are no shots to film yet.'
  if (mainStoryboard(d)?.id !== sb) return 'Make clips from the Film for this storyboard: the update reads the project\'s main storyboard.'
  return null
}

/** "Continue to clips": the report closes and Update what follows makes each shot's clip from its frame, then the ad,
 *  asking for models in the update box as it does today. */
export async function continueToClips(deps: FrameDeps, config?: Config): Promise<void> {
  const run = deps.ui.get().producer
  if (!run || run.stage !== 'done') return
  const d = deps.doc.get()
  const why = clipsBlocked(d, run)
  if (why) throw new Error(why)
  const first = shotsOf(d, run.storyboardId ?? storyboardOfVideo(d, run.videoId)!.id).find(needsFrame)
  if (!first) throw new Error('There are no shots to film yet.')
  closeProducer(deps)
  await startFollow(deps, config, { steer: true, scope: { kind: 'after', item: { kind: 'clip', shotId: first.id } } })
}

/** The person touched something the run made: it is theirs now (the "Made for you" tag goes). */
export function touched(deps: Pick<FrameDeps, 'ui'>, id: string) {
  if (!deps.ui.get().madeForYou?.includes(id)) return
  deps.ui.update((u) => { u.madeForYou = (u.madeForYou ?? []).filter((x) => x !== id) })
}

/** The tags a selection takes off: what the person newly selected (not selected `before`), of what the run made
 *  (`made`), and nothing while the run works (it selects what it makes: live round 5, the Script lost its tag at once). */
export function touchedBySelection(before: readonly string[], selected: readonly { el: string; node?: string }[], made: readonly string[], busy: boolean): string[] {
  if (busy || !made.length) return []
  return selected.filter((s) => !before.includes(s.el) && !!s.node && made.includes(s.node)).map((s) => s.node!)
}

const madeForYou = (deps: FrameDeps, ...ids: string[]) => deps.ui.update((u) => {
  const now = u.madeForYou ?? []
  u.madeForYou = [...now, ...ids.filter((id) => !now.includes(id))]
})

// ── a check lands ───────────────────────────────────────────────────────────

/** A check job finished: its verdict goes on the try it checked. */
export function landCheck(deps: FrameDeps, job: Job): boolean {
  const run = deps.ui.get().producer
  // The storyboard check (features/pt-storyboard-continuity.clan): its answer goes on the run.
  if (run?.boardCheck?.job === job.jobId) {
    const b = storyboardCheckOf(job)
    if (!b) return false
    note(deps, (r) => { if (r.boardCheck?.job === job.jobId) Object.assign(r.boardCheck, { verdict: b.verdict, problems: b.problems }) })
    return true
  }
  const c = checkOf(job)
  if (!run || !c) return false
  const it = run.items.find((i) => i.tries.some((t) => t.check === job.jobId))
  if (!it) return false
  noteTry(deps, it.id, it.tries.find((t) => t.check === job.jobId)!.job, (t) => {
    t.verdict = c.verdict
    t.problems = c.problems
    if (c.fixWords) t.checkWords = c.fixWords
  })
  // No check ran because Claude could not be reached: the run stops after what is in flight and says so (live round 5:
  // four frames went unchecked on a usage limit and the card said "Every picture is made and checked").
  if (c.verdict === 'unverifiable' && c.by === 'none' && c.why) stopForClaude(deps, c.why, job.jobId)
  return true
}

// ── moving it on ────────────────────────────────────────────────────────────

const busy = new WeakSet<object>()
const again = new WeakSet<object>()
/** What the runner says once its project is closed (jobs/runner.ts submit). */
const CLOSED = 'the project was closed'
/** Jobs being sent now (their input is being put together): not in the document yet, never sent twice. */
const sending = new WeakMap<object, Set<string>>()
const sendingOf = (deps: FrameDeps) => {
  let s = sending.get(deps.ui)
  if (!s) sending.set(deps.ui, (s = new Set()))
  return s
}

/** What the run says when Claude is unavailable: "Claude isn't available right now (it resets at 13:10). What's made
 *  stays; Carry on when it's back." The reset time from the error's words ("resets 1:10pm"), on a 24-hour clock. */
export function claudeUnavailable(why: string): string {
  const m = why.match(/resets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i)
  let when = ''
  if (m) {
    let h = Number(m[1])
    const pm = m[3]?.toLowerCase() === 'pm'
    if (pm && h < 12) h += 12
    if (m[3]?.toLowerCase() === 'am' && h === 12) h = 0
    when = `it resets at ${String(h).padStart(2, '0')}:${m[2] ?? '00'}`
  }
  const said = when || why.replace(/\s+/g, ' ').trim().slice(0, 80)
  return `The Producer isn't available right now (${said}). What's made stays; Carry on when it's back.`
}

/** Claude was unavailable for one of the run's jobs (`job`): stop after the jobs in flight, once per job. */
function stopForClaude(deps: FrameDeps, why: string, job: string) {
  const run = deps.ui.get().producer
  if (!run || run.stopped || (run.noted ?? []).includes(job)) return
  note(deps, (r) => { r.noted = [...(r.noted ?? []), job]; r.cancel = true; r.cancelWhy = claudeUnavailable(why) })
}

/** Move the run one step: start what is next, or finish. Called on Go, on landings, on the document's changes and at
 *  boot; safe to call any number of times. */
export async function continueProducer(deps: ProducerDeps): Promise<void> {
  if (busy.has(deps.ui)) {
    again.add(deps.ui)
    return
  }
  busy.add(deps.ui)
  try {
    // The run's writes are its own, never steps of the person's Undo (final live test 2026-12-12).
    await step({ ...deps, doc: systemStore(deps.doc) })
  } catch (e) {
    // A step that could not even be sent (an upload failed, a name was refused): stop, saying why.
    const msg = e instanceof Error ? e.message : 'The Producer could not go on.'
    // The project was closed under it: the run carries on when it is opened again (runner.stop, projects/session.ts).
    if (msg !== CLOSED) {
      if (deps.ui.get().producer && !deps.ui.get().producer!.stopped) note(deps, (r) => { r.stopped = { reason: msg }; r.cancel = undefined })
      console.warn('the Producer stopped', e)
    }
  } finally {
    busy.delete(deps.ui)
  }
  if (again.delete(deps.ui)) await continueProducer(deps)
}

/** The run's jobs moving now. */
function activeJobs(d: Doc, run: ProducerRun): string[] {
  return runJobIds(run).filter((id) => d.jobs[id] && isActive(d.jobs[id].state))
}

/** Why a job did not finish, in its own words. */
function failedWhy(d: Doc, id: string): string {
  const j = d.jobs[id]
  return j?.error?.message?.trim() || (j?.state === 'cancelled' ? 'It was stopped.' : 'It did not finish.')
}

const stopWith = (deps: FrameDeps, reason: string) => note(deps, (r) => { r.stopped = { reason }; r.cancel = undefined })

async function step(deps: ProducerDeps): Promise<void> {
  const run = deps.ui.get().producer
  if (!run || run.reviewing || run.stopped || run.stage === 'done') return
  const d = liveGet(deps.doc)
  if (run.step === 'storyboard' ? !run.storyboardId || !d.storyboards[run.storyboardId] : !d.videos[run.videoId]) {
    return stopWith(deps, run.step === 'storyboard' ? 'The storyboard is gone.' : 'The film is gone.')
  }

  // A picture whose job failed (a refusal, the spend stop) stops the run, once, with its reason.
  for (const it of run.items) {
    const last = it.tries.at(-1)
    const j = last && d.jobs[last.job]
    if (last && !last.failed && j && (j.state === 'failed' || j.state === 'cancelled')) {
      const why = failedWhy(d, last.job)
      noteTry(deps, it.id, last.job, (t) => { t.failed = why })
      // A picture made again that failed: its placeholder goes, the first one stays, flagged; the run goes on.
      if (isRedo(it, last)) {
        const canvas = it.kind === 'reference' ? (deps.canvas ?? producerCanvas.get)() : null
        if (canvas) {
          canvas.remove(last.job)
          arrangeCast(deps, canvas)
        }
        again.add(deps.ui)
        continue
      }
      if (!run.cancel) return stopWith(deps, `${capFirst(itemWords(d, it))}: ${why}`)
    }
  }
  // A picture made while Claude was unavailable (the relay went on the passthrough): stop, once (live round 5).
  for (const it of run.items) for (const t of it.tries) {
    const fb = d.jobs[t.job]?.state === 'completed' ? d.jobs[t.job]?.director?.fallback : undefined
    if (fb?.unavailable && !(run.noted ?? []).includes(t.job)) {
      stopForClaude(deps, fb.reason, t.job)
      return void again.add(deps.ui)
    }
  }
  if (run.cancel) {
    if (!activeJobs(d, run).length) note(deps, (r) => { r.stopped = r.cancelWhy ? { reason: r.cancelWhy } : {}; r.cancel = undefined; r.cancelWhy = undefined })
    return
  }
  // The answers of checks that finished while nothing heard them (a reload): asked of the relay once.
  await readMissedChecks(deps, run, d)

  switch (run.stage) {
    case 'script': return scriptStage(deps, run, d)
    case 'plan': return planStage(deps, run, d)
    case 'cast': return castStage(deps, run, d)
    case 'replan': return replanStage(deps, run, d)
    case 'views': return viewStage(deps, run, d)
    case 'frames': return frameStage(deps, run, d)
    case 'clips': return clipsStage(deps, run, d)
  }
}

/** The run goes on to the stage after `from` in its own list (features/pt-step-controls.clan: each step its stages). */
const advance = (deps: ProducerDeps, from: ProducerRun['stage']) => {
  note(deps, (r) => { r.stage = stageAfter(r, from) })
  again.add(deps.ui)
}

/** A stage's own job (the draft, the plan): failed or stopped stops the run once; after Carry on it is made again. */
function stageJobFailed(deps: FrameDeps, d: Doc, id: string | undefined, field: 'scriptJob' | 'planJob' | 'replanJob', what: string): boolean {
  const j = id ? d.jobs[id] : undefined
  if (!j || (j.state !== 'failed' && j.state !== 'cancelled')) return false
  const why = failedWhy(d, id!)
  // Stopped for it before, and carried on since: forget it, so this stage starts it again.
  const noted = deps.ui.get().producer?.noted ?? []
  if (noted.includes(id!)) {
    note(deps, (r) => { delete r[field] })
    again.add(deps.ui)
    return true
  }
  note(deps, (r) => { r.noted = [...noted, id!]; r.stopped = { reason: `${what}: ${why}` } })
  return true
}

// ── 1. the script ──

/** The Film's storyboard, made when it has none (its own shot list, shown as a Storyboard node on the canvas). */
async function storyboardForFilm(deps: FrameDeps, videoId: Id): Promise<{ id: Id; made: boolean }> {
  const d = deps.doc.get()
  const there = storyboardOfVideo(d, videoId)
  if (there && !there.implicit) return { id: there.id, made: false }
  const own = there?.id ?? await ownShotList(deps.doc, videoId)
  const node = canvasActions.storyboardFromShots(videoId)
  if (node) return { id: (await node).storyboardId, made: true }
  return { id: own, made: !there }
}

async function scriptStage(deps: ProducerDeps, run: ProducerRun, d: Doc) {
  // The length the line or brief states, on the chain before the script is drafted or the plan made.
  if (!run.length?.applied) {
    await applyLength(deps, run)
    d = liveGet(deps.doc)
    run = deps.ui.get().producer ?? run
  }
  const has = scriptWithWords(d, run.videoId)
  if (has && !run.scriptJob) {
    note(deps, (r) => { r.scriptId = has })
    return advance(deps, 'script')
  }
  if (stageJobFailed(deps, d, run.scriptJob, 'scriptJob', 'The script')) return
  if (run.scriptJob) {
    const j = d.jobs[run.scriptJob]
    if (j && isActive(j.state)) return
    if (!j) return // still being sent
    // The draft lands as a suggestion on the script (script/skye.ts landWrites): the run keeps it (the person can still
    // change any of it). Until it has landed, the run waits; a draft that never lands (nothing written) stops it.
    const mine = Object.values(d.suggestions ?? {}).filter((s) => s.job_id === run.scriptJob)
    const sug = mine.find((s) => s.state === 'open')
    if (sug && deps.doc instanceof ModelStore) {
      await keep(deps.doc, sug.id)
      again.add(deps.ui)
      return
    }
    const words = run.scriptId && scriptText(liveGet(deps.doc), run.scriptId).trim()
    if (words) {
      // The count the box says from now on: the script as it was kept, before planning moves its words into the shots.
      note(deps, (r) => { r.lines = scriptLines(liveGet(deps.doc), run.scriptId!) })
      return advance(deps, 'script')
    }
    const age = Date.now() - Date.parse(j.updated_at ?? j.created_at)
    if (!mine.length && !(age > DRAFT_LANDS_S * 1000)) return
    return stopWith(deps, 'The Script agent wrote nothing to keep. Write a line or link a brief, then Carry on.')
  }
  if (!(deps.doc instanceof ModelStore)) return stopWith(deps, 'Write the script first: drafting one needs the project\'s history, which did not load.')
  const f = filmInputs(d, run.videoId)
  if (!f.line && !f.brief) return stopWith(deps, 'Link a brief, a script or a line into the Film: the Producer writes the film from it.')
  const sb = run.storyboardId ? { id: run.storyboardId, made: false } : await storyboardForFilm(deps, run.videoId)
  if (sb.made) madeForYou(deps, sb.id)
  note(deps, (r) => { r.storyboardId = sb.id; if (sb.made) r.made.storyboard = true })
  const before = new Set(Object.keys(deps.doc.get().scripts))
  const scriptId = await ownScript(deps.doc, sb.id)
  // The run writes it, a script it made or an empty one it found (live round 4: the project's empty script had no tag).
  if (!before.has(scriptId) || !scriptText(deps.doc.get(), scriptId).trim()) madeForYou(deps, scriptId)
  note(deps, (r) => { r.scriptId = scriptId; r.made.script = true })
  // The script it made took the length it was made with: the stated one goes on it before the draft reads it.
  const now = deps.ui.get().producer
  if (now?.length?.s && deps.doc.get().scripts[scriptId]?.target_s !== now.length.s) await applyLength(deps, now)
  // A line linked into the Film is what happens; else the brief decides (scriptFromBrief reads it through a link).
  const store = deps.doc
  if (f.line) {
    const started = await scriptFromLine(deps, store, scriptId, f.line)
    if ('jobId' in started) note(deps, (r) => { r.scriptJob = started.jobId })
    else again.add(deps.ui)
    return
  }
  await briefInto(store, f.brief!.id, scriptId)
  const started = await scriptFromBrief(deps, store, scriptId, f.brief!.title)
  if ('jobId' in started) note(deps, (r) => { r.scriptJob = started.jobId })
}

// ── 2. the plan ──

/** A short name for the film the run makes (live test 2026-12-11: the steps said the whole project title): the script's
 *  own title, else the brief's, else a quoted title in the linked line ("Kilbeg Tea, 'Stay a while'."). Undefined: none. */
export function shortName(d: Doc, run: Pick<ProducerRun, 'videoId' | 'scriptId'>): string | undefined {
  const fit = (t: string | undefined) => {
    const x = t?.trim().replace(/\s+/g, ' ')
    return x && x.length <= NAME_MAX && !/^(script|storyboard|film|video|brief|untitled.*)( \d+)?$/i.test(x) ? x : undefined
  }
  const f = filmInputs(d, run.videoId)
  const quoted = f.line?.match(/['‘"“]([^'’"”\n]{2,40})['’"”]/)?.[1]
  return fit(run.scriptId ? d.scripts[run.scriptId]?.title : undefined) ?? fit(f.brief?.title) ?? fit(quoted)
}

/** The storyboard (and script) the run made take the film's short name, while they still have a default one. */
async function nameWhatItMade(deps: FrameDeps, run: ProducerRun) {
  if (!run.made.storyboard && !run.made.script) return
  const d = deps.doc.get()
  const name = shortName(d, run)
  if (!name) return
  const dull = (t: string | undefined) => !t?.trim() || t.trim().length > NAME_MAX || /^(script|storyboard|video|film|untitled.*)( \d+)?$/i.test(t.trim())
  const sb = run.made.storyboard && run.storyboardId ? d.storyboards[run.storyboardId] : undefined
  const sc = run.made.script && run.scriptId ? d.scripts[run.scriptId] : undefined
  if ((!sb || !dull(sb.title)) && (!sc || !dull(sc.title))) return
  await systemUpdate(deps.doc, (x) => {
    if (sb && dull(sb.title) && x.storyboards[sb.id]) x.storyboards[sb.id].title = name
    if (sc && dull(sc.title) && x.scripts[sc.id]) x.scripts[sc.id].title = name
  }, 'name the film the Producer made')
}

/** The words the run adds to its plan (input.text, the person's words a plan reads; features/pt-producer.clan): each set its
 *  own place, so one reference never has to show two (live test 2026-12-11: an exterior and a kitchen came back as one
 *  collage). Only the Producer's plans say it. */
export const PLAN_WORDS = 'On the continuity sheet, give each distinct set its own place: an interior and an exterior are two places, and so are two rooms. A place\'s look describes the place only, never a person or animal in it. Each shot\'s action names only who is in that shot: never someone off screen (no "to him" for a person the shot does not show).'

async function planStage(deps: ProducerDeps, run: ProducerRun, d: Doc) {
  let sbId = run.storyboardId
  if (!sbId) {
    const sb = await storyboardForFilm(deps, run.videoId)
    if (sb.made) madeForYou(deps, sb.id)
    note(deps, (r) => { r.storyboardId = sb.id; if (sb.made) r.made.storyboard = true })
    sbId = sb.id
    d = liveGet(deps.doc)
  }
  await nameWhatItMade(deps, deps.ui.get().producer ?? run)
  if (stageJobFailed(deps, d, run.planJob, 'planJob', 'The plan')) return
  const shots = shotsOf(d, sbId)
  if (!run.planJob) {
    // Shots already there are the person's plan: used as they are.
    if (shots.length) return advance(deps, 'plan')
    const there = runningPlan(d, sbId)
    if (there) return void note(deps, (r) => { r.planJob = there })
    const r = await planOrJoin(deps, { storyboardId: sbId, text: PLAN_WORDS })
    note(deps, (x) => { x.planJob = r.jobId })
    return
  }
  const j = d.jobs[run.planJob]
  if (!j || isActive(j.state)) return
  if (!shots.length) return // landing
  advance(deps, 'plan')
}

// ── 3. the cast and sets ──

const STOP = new Set(['the', 'a', 'an', 'of', 'old', 'mr', 'mrs', 'ms', 'dr'])

/** The longest a key the run makes may be (contracts common.schema key: 2 to 24 letters and digits, no underscore: the
 *  underscore separates the key from its variant). */
const KEY_MAX = 24

/** A key for a person or place on the sheet: its telling words in lower case, letters and digits, whole words only up to
 *  KEY_MAX ("Old Tom" → tom, "The harbour" → harbour, "Lighthouse kitchen" → lighthousekitchen). */
export function keyOfName(name: string): string {
  const words = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean)
  const telling = (words.filter((w) => !STOP.has(w)).length ? words.filter((w) => !STOP.has(w)) : words).map((w, i) => (i ? w : w.replace(/^[^a-z]+/, ''))).filter(Boolean)
  let key = ''
  for (const w of telling) {
    if (key && key.length + w.length > KEY_MAX) break
    key += w
  }
  key = key.slice(0, KEY_MAX)
  if (key.length < 2) key = `${key || 'x'}x`
  return key
}

/** How long a key the run makes is, at most, when it can choose (live test 2026-12-11: @lighthousewestcoast2_wide). */
const SHORT_KEY = 12
/** A place's words after these are where it is, not what it is ("The cliffs above the harbour" is the cliffs). */
const WHERE = /\s(?:above|over|on|in|at|by|near|beside|under|below|behind|of|with|from|across|along|outside|inside|off)\s/i
const keyWords = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w))
/** What a key must be: a letter, then letters and digits, 2 to 24 of them. */
const keyShape = (k: string) => { const x = k.replace(/^[^a-z]+/, '').slice(0, KEY_MAX); return x.length < 2 ? `${x || 'x'}x` : x }

/** A sheet name's short key: a person by their first name ("Old Tom" → tom); a place by what it is, before any comma,
 *  bracket or "above the…", never whose it is ("Maeve's kitchen" → kitchen, "West coast cliffs" → cliffs, "Lighthouse,
 *  West Coast of Ireland (interior)" → lighthouse). */
export function shortKey(name: string, role: 'character' | 'location'): string {
  const main = name.split(/[,(:;–—]|\s-\s/)[0].trim() || name
  if (role === 'character') return keyShape(keyWords(firstName(main)).join('') || keyOfName(name))
  const what = main.split(WHERE)[0].replace(/\S+['’]s\b/g, ' ')
  const words = keyWords(what).length ? keyWords(what) : keyWords(main)
  const all = words.join('')
  return keyShape(all.length <= SHORT_KEY ? all : words.at(-1) || keyOfName(name))
}

/** Short keys for the sheet's people or places, distinct among them: two that would share one take the word that tells
 *  them apart ("…(interior)" and "…(exterior)": interior, exterior), with their own key when that stays short. */
export function castKeys(names: readonly string[], role: 'character' | 'location'): string[] {
  const base = names.map((n) => shortKey(n, role))
  return base.map((b, i) => {
    const clash = names.filter((_, j) => j !== i && base[j] === b)
    if (!clash.length) return b
    const others = new Set(clash.flatMap(keyWords))
    const tell = keyWords(names[i]).find((w) => !others.has(w) && !b.includes(w) && !WHERE.test(` ${w} `))
    if (!tell) return b
    return keyShape(b.length + tell.length <= SHORT_KEY + 4 ? `${tell}${b}` : tell)
  })
}

/** A key no one uses yet: the name's own, else numbered (biscuit2). A person's front stays `front`, so its views follow. */
function freeKey(d: Doc, base: string, taken: Set<string>): string {
  const used = (k: string) => taken.has(k) || !!keyNamed(d, k) || refsList(d).some((r) => r.key === k)
  if (!used(base)) return base
  for (let n = 2; ; n++) {
    const k = `${base.slice(0, 22)}${n}`
    if (!used(k)) return k
  }
}

/** The linked pictures that cover a sheet person or place: by key ("@maeve" for Maeve), or a picture whose label names them. */
function coveredBy(d: Doc, videoId: Id, sbId: Id, name: string): string | undefined {
  const items = [...scopeOf(d, videoId), ...scopeOf(d, sbId)].filter((it) => it.via !== 'mention')
  const want = [keyOfName(name), keyOfName(name.trim().split(/\s+/)[0] ?? name), shortKey(name, 'character'), shortKey(name, 'location')]
  const low = name.trim().toLowerCase()
  for (const it of items) {
    if (it.kind === 'key' && it.name && want.includes(it.name)) return `@${it.name}`
    if (it.kind === 'ref') {
      const r = d.refs[it.id]
      if (!r) continue
      if (want.includes(r.key) || (r.label && r.label.toLowerCase().includes(low))) return `@${r.key}_${r.variant}`
    }
  }
  return undefined
}

const clip = (s: string | undefined) => (s ?? '').trim().replace(/\s+/g, ' ').replace(/[.;,\s]+$/, '')

/** What a person's or place's reference is made from (the generate's words) and what it should show (the check's). */
/** What a reference shows: one picture (live test 2026-12-11: a place with an exterior and a kitchen came back as a
 *  collage, the kitchen in an inset). */
export const ONE_VIEW = 'One single continuous view: no insets, split panels or collage.'
/** What every reference says (live test 2026-12-11: the line, a caption and a shop sign were painted into them). */
export const NO_TEXT = 'No text, captions, labels, signs or logos anywhere in the picture.'

/**
 * A person's (or an animal's) reference: their look and what they wear, never their props (the sheet's props are what
 * they handle in the shots: "carries his boat" put a boat over Tom's head, live test 2026-12-11). Words that fit a dog as
 * well as a person: "one subject alone".
 */
export function personWords(p: NonNullable<NonNullable<Doc['storyboards'][string]['continuity']>['people']>[number], key: string, ctx?: PersonContext) {
  const look = [clip(p.look), p.wardrobe?.trim() ? `wearing ${clip(p.wardrobe)}` : ''].filter(Boolean).join('; ')
  // The age in years, and that it must show (live round 4: "sixties" came back 35 to 45); the check holds it to that.
  const age = ageOf(p.look, p.name)
  const ageWords = age ? ` Age: ${age.words}; the age shows clearly in the face, skin and hair.` : ''
  const ageCheck = age ? ` Apparent age ${age.from} to ${age.to}: a subject who clearly looks younger or older is wrong.` : ''
  // A sheet person with no look and no wardrobe is described from the film around them (UAT 2026-12-21 R56: "A character
  // reference picture of CMO." came back a green toy robot): who the shots show, who the brief is for and its tone.
  const who = !look && ctx ? personContext(ctx) : ''
  const words = `A character reference picture of ${p.name.trim()}${look ? `: ${look}` : ''}.${who ? ` ${who}` : ''}${ageWords} One subject alone, the whole figure from head to feet in frame, facing the camera, plain light background, even light. ${ONE_VIEW} ${NO_TEXT}`
  const expect = `@${key}_front, ${p.name.trim()}${look ? `: ${look}` : ''}.${who ? ` ${REAL_PERSON}` : ''}${ageCheck} One subject alone, the whole figure in frame, facing the camera; no one else. ${ONE_VIEW} ${NO_TEXT}`
  return { words: words.slice(0, 1000), expect }
}

/** What a sheet person with no look of their own is made from: the shots' words that show them, the brief's audience and
 *  tone, and the route's name and thought (R56). */
export interface PersonContext { shots?: readonly string[]; audience?: string; tone?: string; route?: string }

/** A person made from the film's words is a real person, never a placeholder: a Set view's figures are capsules and pegs
 *  standing in for people, and a bare role ("CMO") came back a toy (R56). */
export const REAL_PERSON = 'A real person, photographed: never a toy, doll, robot, mascot or a simple placeholder figure.'

/** The first sentence of a brief's part, at most `n` characters (a brief's audience runs to a paragraph). */
const firstSentence = (t: string | undefined, n: number) => {
  const one = (t ?? '').replace(/\s+/g, ' ').trim().split(/(?<=[.;!?])\s/)[0] ?? ''
  return one.length <= n ? one.replace(/[.;\s]+$/, '') : `${one.slice(0, n - 1).replace(/\s+\S*$/, '')}…`
}
/** A shot's words without its @names: a layout's ("laid out as @set_shot-2") goes, any other is its key. */
const noAt = (t: string) => t.replace(/,?\s*laid out as @[a-z][a-z0-9]{1,23}(?:_[a-z0-9-]+)?/gi, '')
  .replace(/(?<![\w@])@([a-z][a-z0-9]{1,23})(?:_[a-z0-9-]+)?/g, (_a, k: string) => k).replace(/\s+([,.;:])/g, '$1').replace(/\s+/g, ' ').trim()

/** The words that place a person with no look in their film: "As the film shows them: …. The film is for: …. Its tone:
 *  …. Dress them for that world …. A real person …". Empty when there is nothing to say. */
export function personContext(ctx: PersonContext): string {
  const shots = [...new Set((ctx.shots ?? []).map((x) => noAt(x)).filter(Boolean))].slice(0, 2).map((x) => firstSentence(x, 160))
  const audience = firstSentence(ctx.audience, 200)
  const tone = firstSentence(ctx.tone, 120)
  const route = firstSentence(ctx.route, 120)
  const parts = [
    shots.length ? `As the film shows them: ${shots.join('; ')}.` : '',
    audience ? `The film is for: ${audience}.` : '',
    tone ? `Its tone: ${tone}.` : '',
    route ? `The idea: ${route}.` : '',
    shots.length || audience ? 'Dress them as someone of that role and world would dress for it, in clothes that fit the tone.' : '',
  ].filter(Boolean)
  return parts.length ? `${parts.join(' ')} ${REAL_PERSON}` : REAL_PERSON
}

/** The context for the sheet's people with no look: the shots that show each one (by their name or @name) and the brief
 *  the film reads (the Film's, else the storyboard's), its audience, tone and route. */
function contextFor(d: Doc, run: Pick<ProducerRun, 'videoId'>, sbId: Id, name: string): PersonContext {
  const brief = (run.videoId ? briefOf(d, run.videoId) : undefined) ?? briefOf(d, sbId)
  const spine = brief?.brief.spine
  const route = brief?.brief.route
  const shots = shotsOf(d, sbId).filter((s) => s.kind !== 'end_card' && (names(s, name) || inShot(d, s, name))).map((s) => s.action ?? '').filter((a) => a.trim())
  return {
    shots,
    ...(spine?.audience ? { audience: spine.audience } : {}),
    ...(spine?.tone ? { tone: spine.tone } : {}),
    ...(route?.name ? { route: [route.name, route.thought].filter(Boolean).join(': ') } : {}),
  }
}

/** What every place reference says (live round 4: "a door where Biscuit waits" put a golden dog in the kitchen). */
export const NO_ONE = 'No people or animals anywhere in the picture, not even small or partly in frame.'

/** A place's look with the characters taken out: a clause about one of them goes from where it brings them in ("a door
 *  where Biscuit waits" → "a door"), and whose a thing is goes ("Old Tom's boat" → "a boat"). `cast`: the sheet's names. */
export function placeLook(look: string | undefined, cast: readonly string[]): string {
  const names = [...new Set(cast.flatMap((n) => [n.trim(), firstName(n)]).filter((n) => n.length > 1))]
  if (!names.length || !look) return clip(look)
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const any = new RegExp(`\\b(?:${names.map(esc).join('|')})\\b`, 'i')
  const parts = look.split(/\s*[,;]\s*/).map((part) => {
    let p = part.replace(new RegExp(`\\b(?:${names.map(esc).join('|')})['’]s\\b`, 'gi'), 'a').replace(/\ba a\b/g, 'a')
    if (!any.test(p)) return p
    const cut = p.search(new RegExp(`\\s(?:where|while|with|as|and|who|that)\\s(?=[^,]*\\b(?:${names.map(esc).join('|')})\\b)`, 'i'))
    p = cut > 0 ? p.slice(0, cut) : ''
    return any.test(p) ? '' : p
  }).filter((x) => x.trim())
  return clip(parts.join(', '))
}

export function placeWords(p: NonNullable<NonNullable<Doc['storyboards'][string]['continuity']>['places']>[number], key: string, cast: readonly string[] = [], landmark?: { key: string; what: string }) {
  const look = placeLook(p.look, cast)
  const light = clip(p.light)
  const same = landmark ? ` The ${landmark.what} is the one in @${landmark.key}_wide: the same building, shape and colour.` : ''
  const words = `A location reference picture of ${p.name.trim()}${look ? `: ${look}` : ''}.${light ? ` Light: ${light}.` : ''}${same} A wide establishing view. ${NO_ONE} ${ONE_VIEW} ${NO_TEXT}`
  const expect = `@${key}_wide, ${p.name.trim()}${look ? `: ${look}` : ''}.${light ? ` Light: ${light}.` : ''}${same} A wide view of the place. ${NO_ONE} ${ONE_VIEW} ${NO_TEXT}`
  return { words: words.slice(0, 1000), expect }
}

/** Words of a place that are not what it is (the place's region, its side). */
const PLACE_PLAIN = new Set(['west', 'east', 'north', 'south', 'coast', 'ireland', 'interior', 'exterior', 'inside', 'outside', 'below', 'above', 'water', 'sea'])
const INDOORS = /\b(interior|inside|indoors|kitchen|room|hall|bedroom|bathroom|office|shop)\b/i

/**
 * The earlier place whose landmark a later place shows ("The water below the lighthouse" shows "Lighthouse … (exterior)"'s
 * lighthouse), and the landmark's word: the earlier place's own words that the later one names, not for an indoor place.
 * The earlier place's wide then goes with the later one's job as a reference: one picture the image model can match,
 * at no extra cost (live round 4: a white tower in one wide, a grey stone tower in the next).
 */
export function landmarkOf(places: readonly { name: string; look?: string }[], i: number): { from: number; what: string } | undefined {
  const later = places[i]
  if (INDOORS.test(`${later.name} ${later.look ?? ''}`)) return undefined
  const said = new Set(keyWords(`${later.name} ${later.look ?? ''}`))
  for (let j = 0; j < i; j++) {
    const p = places[j]
    if (INDOORS.test(`${p.name} ${p.look ?? ''}`)) continue
    const main = p.name.split(/[,(:;–—]|\s-\s/)[0]
    const what = keyWords(main).find((w) => !PLACE_PLAIN.has(w) && said.has(w))
    if (what) return { from: j, what }
  }
  return undefined
}

/**
 * Words for a redo with every @name the job does not send taken off (live test 2026-12-11: the check's words named
 * @maeve and the relay refused a job that sent no picture of her). `names`: the key_variant names sent; a bare @key
 * stays when its front is sent. Anything else loses its @ ("@old_tom" → "old tom").
 */
export function onlySentNames(text: string, names: ReadonlySet<string>): string {
  return text.replace(/(?<![\w@])@([a-z][a-z0-9]{1,23}(?:_[a-z0-9][a-z0-9-]{0,31})?)/g, (all, n: string) =>
    names.has(n) || (!n.includes('_') && names.has(`${n}_front`)) ? all : n.replace(/_/g, ' '))
}

const VIEW_WORDS: Record<string, string> = { 'three-quarter': 'three-quarter view', side: 'side view, in profile', back: 'from behind' }
/** A view's words for its check: the same subject as the front. */
const viewExpect = (key: string, view: string, of: string) => `@${key}_${view}: the same subject as @${key}_front (${of}), ${VIEW_WORDS[view]}, the whole figure; no one else. ${ONE_VIEW} ${NO_TEXT}`

/** The cast and sets the run makes first: a front for every sheet person and a wide for every place no linked picture
 *  covers. Written once, on entering. The views come after the plan again (viewItems). */
function castItems(d: Doc, run: ProducerRun, sbId: Id): Pick<ProducerRun, 'items' | 'reused' | 'cast'> {
  const sheet = d.storyboards[sbId]?.continuity ?? {}
  const taken = new Set<string>()
  const items: ProducerItem[] = []
  const reused: ProducerRun['reused'] = []
  let people = 0
  let places = 0
  const sheetPeople = (sheet.people ?? []).slice(0, 8)
  const sheetPlaces = (sheet.places ?? []).slice(0, 8)
  const personKeys = castKeys(sheetPeople.map((p) => p.name), 'character')
  const placeKeys = castKeys(sheetPlaces.map((p) => p.name), 'location')
  for (const [n, p] of sheetPeople.entries()) {
    const have = coveredBy(d, run.videoId, sbId, p.name)
    if (have) { reused.push({ of: p.name.trim(), name: have }); continue }
    const key = freeKey(d, personKeys[n], taken)
    taken.add(key)
    people++
    const w = personWords(p, key, contextFor(d, run, sbId, p.name))
    items.push({ id: `ref:${key}:front`, kind: 'reference', key, variant: 'front', role: 'character', of: p.name.trim(), expect: w.expect, words: w.words, tries: [] })
  }
  const castNames = (sheet.people ?? []).map((p) => p.name)
  const placeKeyAt = new Map<number, string>()
  for (const [n, p] of sheetPlaces.entries()) {
    const have = coveredBy(d, run.videoId, sbId, p.name)
    if (have) { reused.push({ of: p.name.trim(), name: have }); continue }
    const key = freeKey(d, placeKeys[n], taken)
    taken.add(key)
    places++
    placeKeyAt.set(n, key)
    // A landmark an earlier place of the run's shows: that place's wide goes along (made first), so they match.
    const lm = landmarkOf(sheetPlaces, n)
    const withPlace = lm ? placeKeyAt.get(lm.from) : undefined
    const w = placeWords(p, key, castNames, withPlace ? { key: withPlace, what: lm!.what } : undefined)
    items.push({ id: `ref:${key}:wide`, kind: 'reference', key, variant: 'wide', role: 'location', of: p.name.trim(), expect: w.expect, words: w.words, tries: [], ...(withPlace ? { withPlace } : {}) })
  }
  return { items, reused, cast: { people, places } }
}

/** The views of each person the run made a front of who is in VIEWS_FROM_SHOTS shots or more of the plan as it is now
 *  (after the plan again: live test 2026-12-11, Tom got views from the first plan's count and was in one shot). */
export function viewItems(d: Doc, run: Pick<ProducerRun, 'items'>, sbId: Id): ProducerItem[] {
  const shots = shotsOf(d, sbId)
  const out: ProducerItem[] = []
  for (const f of run.items.filter((i) => i.kind === 'reference' && i.variant === 'front' && i.role === 'character')) {
    // Counted by the shots' @names (live test 2026-12-11: Tom got views for "an old kettle" in a shot of Maeve alone).
    const inShots = shots.filter((s) => shows(d, s, run, f.key!)).length
    if (inShots < VIEWS_FROM_SHOTS) continue
    for (const view of PRODUCER_VIEWS) {
      if (run.items.some((i) => i.id === `ref:${f.key}:${view}`)) continue
      out.push({ id: `ref:${f.key}:${view}`, kind: 'reference', key: f.key, variant: view, view, role: 'character', of: f.of, tries: [], expect: viewExpect(f.key!, view, f.of ?? f.key!) })
    }
  }
  return out
}

/**
 * The views the plan says the shots need (features/pt-storyboard-continuity.clan): its shots' needs_views ("visitor_back"),
 * from the plan again when there was one, else the plan, read from the relay once. A view of a person the run made a front
 * of, or of a character reference there already is, with a front and none of that view; never one the run lists already.
 * None when the run made no plan, or the relay cannot say.
 */
export async function neededViews(deps: Pick<FrameDeps, 'relay'>, d: Doc, run: Pick<ProducerRun, 'items' | 'planJob' | 'replanJob'>): Promise<ProducerItem[]> {
  const id = run.replanJob ?? run.planJob
  if (!id) return []
  const job = await deps.relay.getJob(id).catch(() => undefined)
  return viewsNamed(d, run, (job?.shots ?? []).flatMap((s) => s.needs_views ?? []))
}

/** The view items `names` ("visitor_back") ask for (neededViews). Pure. */
export function viewsNamed(d: Doc, run: Pick<ProducerRun, 'items'>, names: readonly string[]): ProducerItem[] {
  const out: ProducerItem[] = []
  const listed = new Set(run.items.map((i) => i.id))
  for (const name of names) {
    const cut = name.lastIndexOf('_')
    const key = name.slice(0, cut).toLowerCase()
    const view = name.slice(cut + 1).toLowerCase() as (typeof PRODUCER_VIEWS)[number]
    if (cut <= 0 || !PRODUCER_VIEWS.includes(view)) continue
    const id = `ref:${key}:${view}`
    if (listed.has(id) || refNamed(d, `${key}_${view}`)?.asset) continue
    const mine = run.items.find((i) => i.kind === 'reference' && i.key === key && i.variant === 'front' && i.role === 'character' && !i.skipped)
    const front = refNamed(d, `${key}_front`)
    if (!mine && !(front?.asset && front.role === 'character')) continue
    const of = mine?.of ?? (front?.label?.trim() || key)
    listed.add(id)
    out.push({ id, kind: 'reference', key, variant: view, view, role: 'character', of, tries: [], expect: viewExpect(key, view, of) })
  }
  return out
}

/** The view a shot's words ask the camera for, of the people it shows: from behind, in profile (crossing, walking past),
 *  or three-quarter. None for a shot that says nothing of the angle (its front serves). */
export function viewShotNeeds(shot: Pick<Shot, 'action' | 'direction'>): Exclude<View, 'front'> | undefined {
  const w = `${shot.action ?? ''} ${shot.direction ?? ''}`.toLowerCase()
  if (/\b(from behind|seen from the back|back to (the )?camera|(his|her|their) back to|walks? away|walking away|rear view)\b/.test(w)) return 'back'
  if (/\b(profile|side view|side-on|from the side|cross(es|ing)? (the )?(frame|room|street|road|screen)|walk(s|ing)? past|run(s|ning)? across|trots? (across|past))\b/.test(w)) return 'side'
  if (/\bthree[- ]quarter\b/.test(w)) return 'three-quarter'
  return undefined
}

/**
 * The video step (and Make it for me to the film; features/pt-step-controls.clan, owner 2026-12-12): a view a shot's camera
 * needs of an EXISTING character reference that has none yet (Biscuit's side view for a shot of him crossing the room).
 * Made from its front, in that character's row, checked like the run's own; never one the run lists already.
 */
export function cameraViews(d: Doc, run: Pick<ProducerRun, 'items'>, sbId: Id): ProducerItem[] {
  const out: ProducerItem[] = []
  const listed = new Set(run.items.map((i) => i.id))
  for (const shot of shotsOf(d, sbId).filter((s) => s.kind !== 'end_card')) {
    const view = viewShotNeeds(shot)
    if (!view) continue
    for (const key of atNamed(d, shot)) {
      const front = refNamed(d, `${key}_front`)
      if (!front?.asset || front.role !== 'character' || refNamed(d, `${key}_${view}`)?.asset) continue
      const id = `ref:${key}:${view}`
      if (listed.has(id)) continue
      listed.add(id)
      const of = front.label?.trim() || key
      out.push({ id, kind: 'reference', key, variant: view, view, role: 'character', of, tries: [], expect: viewExpect(key, view, of) })
    }
  }
  return out
}

const ASPECT: Record<CastPurpose, { ratio: Ratio; aspect: Aspect }> = {
  character: { ratio: '4:5', aspect: { w: 4, h: 5 } },
  location: { ratio: '16:9', aspect: { w: 16, h: 9 } },
}

/** The room a cast board keeps: a row a person, four pictures wide (their front and three views); the places' wides in one
 *  row. Sized so from the start, it never has to grow onto what is beside it (live test 2026-12-11: the Characters board
 *  sat right over the Storyboard node and grew up, and its rows broke). */
function castSlots(run: Pick<ProducerRun, 'items'>, purpose: CastPurpose): { cols: number; rows: number } {
  const n = run.items.filter((i) => i.kind === 'reference' && !i.view && !i.skipped && (i.role === 'location') === (purpose === 'location')).length
  return purpose === 'character' ? { cols: 1 + PRODUCER_VIEWS.length, rows: Math.max(1, n) } : { cols: Math.max(1, n), rows: 1 }
}

/**
 * The run's cast boards laid out again (the canvas's arrange): on Characters a row a person, their front first and then
 * their three-quarter, side and back views; on Locations the wides side by side. After anything the run puts on, takes off
 * or swaps on a board, so a redo's place closes once it has settled (live test 2026-12-11: an empty slot stayed).
 */
function arrangeCast(deps: ProducerDeps, canvas: ProducerCanvas) {
  const run = deps.ui.get().producer
  if (!run) return
  const refs = run.items.filter((i) => i.kind === 'reference' && !i.skipped)
  const on = (i: ProducerItem) => i.tries.filter((t) => !t.failed && canvas.has(t.job)).map((t) => t.job)
  for (const purpose of ['character', 'location'] as const) {
    const b = run.made.boards[purpose]
    if (!b) continue
    const leads = refs.filter((i) => !i.view && i.frameId === b.frameId)
    const rows = purpose === 'character'
      ? leads.map((f) => [...on(f), ...PRODUCER_VIEWS.flatMap((v) => refs.filter((x) => x.key === f.key && x.view === v).flatMap(on))])
      : [leads.flatMap(on)]
    canvas.arrange(b.frameId, rows, { own: b.made, slots: castSlots(run, purpose) })
  }
}

/** The board for a purpose, made when missing, and linked into the storyboard once (its arrow draws itself). */
async function boardFor(deps: ProducerDeps, run: ProducerRun, purpose: CastPurpose, canvas: ProducerCanvas): Promise<{ boardId: string; frameId: string }> {
  const had = run.made.boards[purpose]
  const live = had && canvas.has(had.frameId) ? had : undefined
  // Under the storyboard it feeds (canvas v2), so the whole output sits together.
  const b = live ?? await canvas.board(purpose, castSlots(run, purpose), run.storyboardId ? { kind: 'storyboard', id: run.storyboardId } : undefined)
  if (!live) {
    if (b.made) madeForYou(deps, b.boardId)
    note(deps, (r) => { r.made.boards[purpose] = { boardId: b.boardId, frameId: b.frameId, made: !!had?.made || b.made } })
  }
  const d = deps.doc.get()
  const sbId = run.storyboardId!
  const linked = Object.values(d.links ?? {}).some((l) => l.from.kind === 'board' && l.from.id === b.boardId && l.to.id === sbId)
  if (!linked && d.boards?.[b.boardId]) {
    const r = await linkInput(deps.doc, d, { kind: 'board', id: b.boardId }, { kind: 'storyboard', id: sbId })
    if (!r.ok) console.warn('the Producer could not link its board', r.reason)
  }
  return b
}

/** A reference's first try, or one made again: its try written down (and kept, before anything is on the canvas, so a
 *  reload never finds a placeholder the run does not know), its placeholder on the board, then sent. A picture made again
 *  goes beside the one it is made from, which stays as it is until the new one lands (settle). */
async function makeReference(deps: ProducerDeps, run: ProducerRun, it: ProducerItem, canvas: ProducerCanvas, fixWords?: string) {
  const purpose = it.role === 'location' ? 'location' : 'character'
  const board = it.view ? undefined : await boardFor(deps, run, purpose, canvas)
  const jobId = newId('job')
  sendingOf(deps).add(jobId)
  try {
    noteItem(deps, it.id, (x) => { if (board) x.frameId = board.frameId; x.tries.push({ job: jobId, ...(fixWords ? { fixWords } : {}) }) })
    await deps.ui.flush()
    if (it.view) canvas.placeViews(it.key!, [it.view], { [it.view]: jobId }, REF_SIZE.character)
    else canvas.placeReference(board!.frameId, jobId, { key: it.key!, variant: it.variant!, role: purpose }, ASPECT[purpose].aspect, REF_SIZE[purpose])
    arrangeCast(deps, canvas)
    await sendReference(deps, run, it, jobId, fixWords)
  } finally {
    sendingOf(deps).delete(jobId)
  }
}

/** The try a new one is made from: the last before it that made a picture. */
function madeFrom(d: Doc, it: ProducerItem, jobId: string): ProducerTry | undefined {
  const i = it.tries.findIndex((t) => t.job === jobId)
  return (i < 0 ? it.tries : it.tries.slice(0, i)).slice().reverse().find((t) => !t.failed && t.job !== jobId && !!d.jobs[t.job]?.outputs?.[0])
}

/** The picture a redo edits, as a reference named for the item (@maeve_front), so the check's words can name it. */
async function previousRef(deps: FrameDeps, d: Doc, it: ProducerItem, prev: ProducerTry): Promise<JobInputRef> {
  const name = `${it.key}_${it.variant}`
  const sha = d.jobs[prev.job]!.outputs![0]
  const ref = refNamed(d, name)
  if (ref?.asset === sha) return namedInput(deps.relay, d, ref)
  return { id: ref?.id ?? `ref_${prev.job}`, name, role: it.role === 'location' ? 'location' : 'character', kind: 'generated', asset: await assetRef(deps.relay, sha, d) }
}

/** A redo's words: an edit of the picture it is made from, with only what the check asked changed. */
const editWords = (name: string, fixWords: string) => `Edit @${name}: keep it exactly as it is except: ${fixWords.trim()} ${NO_TEXT}`

/**
 * Send a reference's job (again, under its own id, after a reload that lost it before it was written: the relay takes a
 * job id once). A first try is made from the sheet's words, with the look of the Brand Clan linked to the Film and nothing
 * else of the Film's (no line, no brief: lookOnly). A redo is an edit of the picture it is made from, sent as its named
 * reference with the check's words; any @name the job does not send loses its @.
 */
async function sendReference(deps: ProducerDeps, run: ProducerRun, it: ProducerItem, jobId: string, fixWords?: string) {
  // The Film's scope for its Brand Clan's look; a storyboard step with no Film reads the storyboard's.
  const film = run.videoId ? { kind: 'video' as const, id: run.videoId } : { kind: 'storyboard' as const, id: run.storyboardId! }
  const d = liveGet(deps.doc)
  const item = deps.ui.get().producer?.items.find((x) => x.id === it.id) ?? it
  const prev = fixWords ? madeFrom(d, item, jobId) : undefined
  const name = `${it.key}_${it.variant}`
  if (it.view) {
    const v = await viewInputs(deps.relay, d, it.key!)
    const refs = prev ? [await previousRef(deps, d, it, prev), ...v.refs.filter((r) => r.name !== name)].slice(0, 4) : v.refs
    const names = new Set(refs.flatMap((r) => (r.name ? [r.name] : [])))
    const text = fixWords ? onlySentNames(prev ? editWords(name, fixWords) : fixWords, names) : undefined
    await deps.runner.submit('view', viewInput({ ...v, refs }, it.view, text), v.parents, { for: 'canvas' }, jobId)
    return
  }
  const purpose = it.role === 'location' ? 'location' : 'character'
  // The earlier place whose landmark this one shows, as a reference (its wide, named): one picture the model can match.
  const lmRef = it.withPlace ? refNamed(d, `${it.withPlace}_wide`) : undefined
  const landmark = lmRef?.asset ? [await namedInput(deps.relay, d, lmRef)] : []
  let input: JobInput = { text: onlySentNames(it.words ?? '', new Set(landmark.flatMap((r) => (r.name ? [r.name] : [])))), ratio: ASPECT[purpose].ratio, ...(landmark.length ? { refs: landmark } : {}) }
  if (fixWords && prev) {
    const ref = await previousRef(deps, d, it, prev)
    input = { text: onlySentNames(editWords(name, fixWords), new Set([name])).slice(0, 1000), ratio: ASPECT[purpose].ratio, refs: [ref] }
  } else if (fixWords) {
    input = { text: onlySentNames(`${it.words ?? ''} ${fixWords}`, new Set()).slice(0, 1000), ratio: ASPECT[purpose].ratio }
  }
  // The Film's scope only for its Brand Clan's look (lookOnly): its line, its brief and their end line stay out of a reference.
  await deps.runner.submit('generate', input, [], { for: 'canvas' }, jobId, undefined, { scopeFrom: [film], lookOnly: true })
}

/** The views of a person, beside their front, once the front is done: their placeholders, then their jobs. */
async function makeViews(deps: ProducerDeps, views: ProducerItem[], canvas: ProducerCanvas) {
  const key = views[0].key!
  const ids: Partial<Record<View, string>> = {}
  for (const v of views) ids[v.view!] = newId('job')
  const all = Object.values(ids) as string[]
  for (const id of all) sendingOf(deps).add(id)
  try {
    for (const v of views) noteItem(deps, v.id, (x) => { x.tries.push({ job: ids[v.view!]! }) })
    await deps.ui.flush()
    canvas.placeViews(key, views.map((v) => v.view!), ids, REF_SIZE.character)
    arrangeCast(deps, canvas)
    const input = await viewInputs(deps.relay, liveGet(deps.doc), key)
    await Promise.all(views.map((v) => deps.runner.submit('view', viewInput(input, v.view!), input.parents, { for: 'canvas' }, ids[v.view!]!)))
  } finally {
    for (const id of all) sendingOf(deps).delete(id)
  }
}

/** Name a reference that landed (@key_variant on its picture): the run's own name moves to a try made again, which then
 *  takes the place of the picture it was made from on the board. */
async function nameReference(deps: ProducerDeps, it: ProducerItem, t: ProducerTry): Promise<void> {
  const d = deps.doc.get()
  const asset = d.jobs[t.job]?.outputs?.[0]
  if (!asset) return
  const full = `${it.key}_${it.variant}`
  const there = refNamed(d, full)
  const prev = isRedo(it, t) ? madeFrom(d, it, t.job) : undefined
  if (!(there?.node === t.job && there.asset === asset)) {
    const ours = it.tries.some((x) => x.job === there?.node)
    if (there && (ours || there.node === t.job)) {
      await systemUpdate(deps.doc, (x) => { Object.assign(x.refs[there.id], { asset, node: t.job, named_at: new Date().toISOString() }) }, 'name')
    } else {
      await nameAsset(deps.doc, asset, { key: it.key!, variant: it.variant!, role: it.role === 'location' ? 'location' : 'character', ...(it.of ? { label: it.of } : {}) }, t.job)
    }
  }
  const canvas = (deps.canvas ?? producerCanvas.get)()
  if (prev) canvas?.settle(prev.job, t.job)
  noteTry(deps, it.id, t.job, (x) => { x.named = true })
  if (canvas) arrangeCast(deps, canvas)
}

const reconciled = new WeakMap<object, Set<string>>()

/** Placeholders on the run's own boards that no try knows (the page closed between placing one and writing it down, before
 *  the try was kept first): taken off once per page, so none waits on the board as "never started". */
function dropOrphans(deps: ProducerDeps, run: ProducerRun, d: Doc, canvas: ProducerCanvas) {
  const done = reconciled.get(deps.ui) ?? new Set<string>()
  reconciled.set(deps.ui, done)
  const known = new Set(run.items.flatMap((i) => i.tries.map((t) => t.job)))
  for (const b of Object.values(run.made.boards)) {
    if (!b?.made || done.has(b.frameId)) continue
    done.add(b.frameId)
    for (const id of canvas.placeholders(b.frameId)) if (!known.has(id) && !d.jobs[id] && !sendingOf(deps).has(id)) canvas.remove(id)
  }
}

async function castStage(deps: ProducerDeps, run: ProducerRun, d: Doc) {
  const sbId = run.storyboardId ?? storyboardOfVideo(d, run.videoId)?.id
  if (!sbId) return stopWith(deps, 'The film has no storyboard.')
  if (!run.cast) {
    const c = castItems(d, run, sbId)
    note(deps, (r) => { r.storyboardId = sbId; r.items = [...r.items.filter((i) => i.kind !== 'reference'), ...c.items]; r.reused = c.reused; r.cast = c.cast })
    again.add(deps.ui)
    return
  }
  const refs = run.items.filter((i) => i.kind === 'reference')
  if (refs.length) {
    const canvas = (deps.canvas ?? producerCanvas.get)()
    if (!canvas) return // the canvas places the pictures: the run waits for it (the app keeps it mounted)
    dropOrphans(deps, run, d, canvas)
    // It did something: look again at once (a name or a check sent changes no job's state the watch would hear).
    if (await tendPictures(deps, run, d, refs, canvas)) return void again.add(deps.ui)
  }
  if (!refs.every((i) => doneItem(liveGet(deps.doc), i))) return
  advance(deps, 'cast')
}

/**
 * The part every picture shares: name what landed, check it, make it again once with the check's words, and start
 * what is next while fewer than PRODUCER_PARALLEL are being made. True when it did something this step.
 */
async function tendPictures(deps: ProducerDeps, run: ProducerRun, d: Doc, items: ProducerItem[], canvas: ProducerCanvas | null): Promise<boolean> {
  const mine = sendingOf(deps)
  const making = items.filter((i) => i.tries.some((t) => mine.has(t.job) || (d.jobs[t.job] && isActive(d.jobs[t.job].state)))).length
  for (const it of items) {
    if (it.skipped) continue
    const last = it.tries.at(-1)
    if (!last) continue
    const j = d.jobs[last.job]
    // Written down and never sent (a reload in between): sent now under the same id.
    if (!j && !mine.has(last.job) && !last.failed) {
      mine.add(last.job)
      try {
        if (it.kind === 'frame') await sendFrame(deps, run, it, last.job, last.fixWords)
        else {
          // Its placeholder too, when the page closed before it was placed.
          if (canvas && !canvas.has(last.job)) {
            const p = it.role === 'location' ? 'location' : 'character'
            if (it.view) canvas.placeViews(it.key!, [it.view], { [it.view]: last.job }, REF_SIZE.character)
            else if (it.frameId) canvas.placeReference(it.frameId, last.job, { key: it.key!, variant: it.variant!, role: p }, ASPECT[p].aspect, REF_SIZE[p])
            arrangeCast(deps, canvas)
          }
          await sendReference(deps, run, it, last.job, last.fixWords)
        }
      } finally {
        mine.delete(last.job)
      }
      return true
    }
    if (!j || j.state !== 'completed') continue
    // A reference is named once it lands.
    if (it.kind === 'reference' && !last.named) {
      await nameReference(deps, it, last)
      return true
    }
    // Checked once it lands (a frame once it is on its shot).
    if (!last.check) {
      const input = await checkInputFor(deps, run, it, last)
      if (!input) continue
      const checkId = newId('job')
      noteTry(deps, it.id, last.job, (t) => { t.check = checkId })
      mine.add(checkId)
      try {
        await deps.runner.submit('frame', checkJobInput(input), [last.job], { for: 'picture_check', storyboardId: run.storyboardId! }, checkId)
      } finally {
        mine.delete(checkId)
      }
      return true
    }
    const c = d.jobs[last.check]
    if (!c && !mine.has(last.check)) {
      // The check was written down and never sent: sent now.
      const input = await checkInputFor(deps, run, it, last)
      if (input) await deps.runner.submit('frame', checkJobInput(input), [last.job], { for: 'picture_check', storyboardId: run.storyboardId! }, last.check)
      return true
    }
    // A check that could not run reads as unverifiable: never a reason to make the picture again.
    if (c && (c.state === 'failed' || c.state === 'cancelled') && !last.verdict) {
      noteTry(deps, it.id, last.job, (t) => { t.verdict = 'unverifiable'; t.problems = [] })
      return true
    }
  }
  // Made again once with the check's words: first, before anything new.
  const fresh = liveGet(deps.doc)
  for (const it of items) {
    if (making >= PRODUCER_PARALLEL) break
    if (itemState(fresh, it) !== 'redo') continue
    const last = it.tries.at(-1)!
    // The storyboard check's round (features/pt-storyboard-continuity.clan): its words for this frame.
    const board = it.kind === 'frame' && owesStoryboardRedo(it)
    const words = board ? it.storyboardFix!.fixWords : last.checkWords || last.problems?.join(' ') || 'Make it again, closer to what was asked.'
    if (it.kind === 'frame') {
      if (!(await makeFrame(deps, run, it, words, board))) continue
    } else {
      if (!canvas) return false
      await makeReference(deps, run, it, canvas, words)
    }
    return true
  }
  // A try that failed, after Carry on: made again (it does not count as made again after a check).
  for (const it of items) {
    if (making >= PRODUCER_PARALLEL) break
    if (itemState(fresh, it) !== 'failed') continue
    const last = it.tries.at(-1)!
    if (it.kind === 'frame') {
      if (!(await makeFrame(deps, run, it, last.fixWords))) continue
    } else {
      if (!canvas) return false
      // Its failed placeholder goes; a new one is made where the row has room.
      canvas.remove(last.job)
      await makeReference(deps, run, it, canvas, last.fixWords)
    }
    return true
  }
  // What is next, in order, while there is room.
  if (making >= PRODUCER_PARALLEL) return false
  const todo = items.filter((i) => itemState(fresh, i) === 'todo')
  for (const it of todo) {
    if (it.kind === 'frame') {
      if (await makeFrame(deps, run, it)) return true
      continue
    }
    if (!canvas) return false
    // A place showing an earlier place's landmark waits for that place's wide, named (it goes along as a reference).
    if (it.withPlace) {
      const first = items.find((x) => x.key === it.withPlace && x.variant === 'wide')
      if (first && !first.skipped && (!doneItem(fresh, first) || !refNamed(fresh, `${it.withPlace}_wide`)?.asset)) continue
    }
    if (it.view) {
      // A person's views wait for their front to be done (passed, flagged or not checked), named.
      const front = items.find((x) => x.key === it.key && x.variant === 'front')
      if (front && !doneItem(fresh, front)) continue
      if (front?.skipped || !refNamed(fresh, `${it.key}_front`)?.asset) continue
      const views = todo.filter((x) => x.key === it.key && x.view)
      await makeViews(deps, views, canvas)
      return true
    }
    await makeReference(deps, run, it, canvas)
    return true
  }
  return false
}

/** What Claude is asked to check a picture against. */
async function checkInputFor(deps: FrameDeps, run: ProducerRun, it: ProducerItem, t: ProducerTry): Promise<CheckInput | undefined> {
  const d = liveGet(deps.doc)
  const sha = it.kind === 'frame' ? Object.values(d.frames).find((f) => f.job_id === t.job)?.asset : d.jobs[t.job]?.outputs?.[0]
  if (!sha) return undefined
  const picture = await assetRef(deps.relay, sha, d)
  const earlier = it.tries.filter((x) => x.verdict === 'fix' && x.job !== t.job).at(-1)
  // A frame made again for the storyboard check is checked knowing what that check found (features/pt-storyboard-continuity.clan).
  const previous = t.storyboard && it.storyboardFix ? { problems: [it.storyboardFix.problem || it.storyboardFix.fixWords] } : earlier ? { problems: earlier.problems ?? [] } : undefined
  let refs: JobInputRef[] = []
  let expect = it.expect
  const follow: Pick<CheckInput, 'before' | 'staging'> = {}
  if (it.kind === 'frame') {
    // The frame is checked against what it was sent: its shot's words with the Look and Light lines, and its references.
    const shot = it.shotId ? d.shots[it.shotId] : undefined
    const on = continuityOn(deps)
    if (shot) expect = frameExpect(d, run.storyboardId, shot, on)
    refs = (deps.ui.get().jobs[t.job]?.request?.input.refs ?? []).slice(0, 14)
    // With flags.storyboardContinuity: against its staging and the frame it follows on from.
    if (shot && on) {
      const shots = shotsOf(d, shot.storyboard_id)
      const i = shots.findIndex((x) => x.id === shot.id)
      const from = continuesFromIndex(shots, i)
      const prior = i > 0 ? currentFrame(d, shots[from >= 0 ? from : i - 1]) : undefined
      if (prior?.asset && prior.asset !== sha) follow.before = await assetRef(deps.relay, prior.asset, d)
      if (shot.staging?.trim()) follow.staging = shot.staging.trim()
    }
  } else if (it.view) {
    const front = refNamed(d, `${it.key}_front`)
    if (front?.asset) refs = [await namedInput(deps.relay, d, front)]
  }
  return { picture, kind: it.kind, expect, ...(refs.length ? { refs } : {}), ...(previous ? { previous } : {}), ...follow }
}

/**
 * What a shot's frame should show: its number, its own words (who, where, what happens), each person's look and what they
 * wear from the sheet, and its place's light. Never the sheet's props (live test 2026-12-11: a close-up of the dog at
 * Maeve's feet failed because "her look says she carries a mug of tea").
 */
/** Who may be in a frame, and nobody else (live round 4: "lifts her mug to him" drew a man's arm, and the check passed it). */
export function castOnly(who: readonly string[], staging?: string): string {
  // A staging that puts unnamed people in the place (a match-day crowd; features/pt-storyboard-continuity.clan): they may be
  // there, in the background; the named people still once each, never doubled.
  if (staging && backgroundPeople(staging, who)) {
    if (!who.length) return 'No named character is in the picture. The people the staging puts there are unnamed background people, none of them in focus.'
    const named = who.length === 1 ? who[0] : `${who.slice(0, -1).join(', ')} and ${who.at(-1)}`
    return `${named} ${who.length === 1 ? 'is' : 'are'} in the picture, each once: no double or lookalike. Everyone else is an unnamed background person the staging puts there, none of them in focus.`
  }
  if (!who.length) return 'No people or animals in the picture, not even partly.'
  const list = who.length === 1 ? who[0] : `${who.slice(0, -1).join(', ')} and ${who.at(-1)}`
  return `Only ${list} ${who.length === 1 ? 'is' : 'are'} in the picture. Nobody else, not even partly: no other hand, arm, back or figure, even at the edge.`
}

/** `follows` (flags.storyboardContinuity): the shot's staging is part of what it should show, and its crowd is allowed. */
export function frameExpect(d: Doc, sbId: Id | undefined, shot: Shot, follows = false): string {
  const sheet = sbId ? d.storyboards[sbId]?.continuity : undefined
  const seen = (sheet?.people ?? []).filter((p) => inShot(d, shot, p.name))
  const looks = seen.map((p) => {
    const age = ageOf(p.look, p.name)
    const parts = [p.look?.trim() ? `${p.look.trim()}${age ? ` (${age.from} to ${age.to} years old)` : ''}` : age ? age.words : '', p.wardrobe?.trim() ? `wears ${p.wardrobe.trim()}` : ''].filter(Boolean)
    return parts.length ? `Look: ${p.name.trim()}, ${parts.join('; ').replace(/[.\s]+$/, '')}.` : ''
  })
  const heading = (shot.scene_id ? d.scenes?.[shot.scene_id]?.heading : undefined)?.toLowerCase() ?? ''
  const place = (sheet?.places ?? []).find((p) => p.light?.trim() && (heading.includes(p.name.trim().toLowerCase()) || names(shot, p.name)))
  const staging = follows ? shot.staging?.trim() : undefined
  return [`Shot ${shotNumber(d, shot.id)}.`, shot.action, shot.direction, ...looks, place ? `Light: ${place.light!.trim().replace(/[.\s]+$/, '')}.` : '',
    staging ? `Staging: ${staging}` : '', castOnly(seen.map((p) => p.name.trim()), staging)]
    .filter((x) => x?.trim()).join('\n').slice(0, 4000)
}

/**
 * Whether a shot shows one of the run's pictures' people or places (its key): what the shot @-names (its refs, its
 * @names), once it names any of the run's pictures; a shot that names none of them (a person wrote it, or there was no
 * plan again) is read from its words, a name's title left out ("Old Tom" is Tom, never "an old kettle").
 */
export function shows(d: Doc, shot: Shot, run: Pick<ProducerRun, 'items'>, key: string): boolean {
  const keys = new Set(run.items.filter((i) => i.kind === 'reference' && i.key).map((i) => i.key!))
  const at = atNamed(d, shot)
  if ([...keys].some((k) => at.has(k))) return at.has(key)
  const of = run.items.find((i) => i.key === key)?.of ?? key
  return names(shot, of) || names(shot, key)
}

// ── 4. plan again, so the shots name the new pictures ──

async function replanStage(deps: ProducerDeps, run: ProducerRun, d: Doc) {
  const sbId = run.storyboardId!
  const shots = shotsOf(d, sbId)
  const made = run.items.filter((i) => i.kind === 'reference' && i.variant !== undefined && i.tries.some((t) => t.named))
  // Never once a frame is drawn (a re-plan marks frames), and only when there is something new to name.
  const drawn = shots.some((s) => !!currentFrame(d, s))
  if (stageJobFailed(deps, d, run.replanJob, 'replanJob', 'Planning again')) return
  if (!run.replanJob) {
    if (drawn || !made.length || !shots.length) return advance(deps, 'replan')
    // A person by their key (their front leads the views); a place by its picture (a location key needs no front).
    const said = [...new Set(made.map((i) => (i.role === 'location' ? `@${i.key}_${i.variant}` : refNamed(d, `${i.key}_front`)?.asset ? `@${i.key}` : `@${i.key}_${i.variant}`)))]
    const text = `Name the references in each shot that shows them: ${said.join(', ')}. Keep every shot, its words and its camera as they are otherwise. ${PLAN_WORDS}`
    if (runningPlan(d, sbId)) return
    const r = await planOrJoin(deps, { storyboardId: sbId, text: text.slice(0, 1000) })
    note(deps, (x) => { x.replanJob = r.jobId })
    return
  }
  const j = d.jobs[run.replanJob]
  if (!j || isActive(j.state)) return
  advance(deps, 'replan')
}

// ── 5. the views, for the people in two shots or more of the plan as it is now ──

async function viewStage(deps: ProducerDeps, run: ProducerRun, d: Doc) {
  const sbId = run.storyboardId!
  if (!run.viewsListed) {
    // People in two shots or more get their views, with or without flags.storyboardContinuity (owner 2026-12-16: "make the
    // views anyways, that was one of our first features"). With the flag, a view the plan says a shot needs is made too.
    const follows = continuityOn(deps)
    const base = viewItems(d, run, sbId)
    const own = follows ? [...base, ...(await neededViews(deps, d, { ...run, items: [...run.items, ...base] }))] : base
    // To the film, the views shots' cameras need of existing references too (owner 2026-12-12). With the flag, the plan
    // says which views are needed; the shots' words are read for them only when the run made no plan (shots as they are).
    const fromWords = stagesOf(run).includes('clips') && (!follows || !(run.replanJob ?? run.planJob))
    const views = [...own, ...(fromWords ? cameraViews(d, { items: [...run.items, ...own] }, sbId) : [])]
    note(deps, (r) => { r.items = [...r.items, ...views]; r.viewsListed = true })
    again.add(deps.ui)
    return
  }
  const refs = run.items.filter((i) => i.kind === 'reference')
  if (refs.some((i) => i.view)) {
    const canvas = (deps.canvas ?? producerCanvas.get)()
    if (!canvas) return
    if (await tendPictures(deps, run, d, refs, canvas)) return void again.add(deps.ui)
  }
  if (!refs.every((i) => doneItem(liveGet(deps.doc), i))) return
  advance(deps, 'views')
}

// ── 5. the frames ──

/** Draw (or draw again) a shot's frame into the storyboard. False when it cannot start now (shot 1 first; a shot the
 *  person or Draw the rest has; the frame before the first one drawn). */
async function makeFrame(deps: ProducerDeps, run: ProducerRun, it: ProducerItem, fixWords?: string, storyboard = false): Promise<boolean> {
  const d = liveGet(deps.doc)
  const sbId = run.storyboardId!
  const shots = shotsOf(d, sbId)
  const i = shots.findIndex((s) => s.id === it.shotId)
  if (i < 0) {
    noteItem(deps, it.id, (x) => { x.skipped = 'gone' })
    return false
  }
  const shot = shots[i]
  const claims = claimsOf(deps.runner)
  const first = it.tries.length === 0
  if (first) {
    // Drawn by the person, or being drawn by someone else: passed by.
    const other = jobsList(d).some((j) => isActive(j.state) && j.node?.kind === 'shot' && j.node.id === shot.id && j.op === 'frame' && !run.items.some((x) => x.tries.some((t) => t.job === j.id)))
    if (currentFrame(d, shot) || other) {
      noteItem(deps, it.id, (x) => { x.skipped = 'yours' })
      again.add(deps.ui)
      return false
    }
    if (claims.has(shot.id)) return false
    // Shot 1 first: the others are drawn from its frame (and the one before, when it is there).
    const firstShot = shots.find(needsFrame)
    if (firstShot && firstShot.id !== shot.id && !currentFrame(d, firstShot)) return false
    // A shot that continues from another is drawn after that one's frame lands (flags.storyboardContinuity); the others
    // still go two at a time.
    if (continuityOn(deps) && waitsFor(d, shot)) return false
  }
  const jobId = newId('job')
  claims.add(shot.id)
  sendingOf(deps).add(jobId)
  try {
    noteItem(deps, it.id, (x) => { x.tries.push({ job: jobId, ...(fixWords ? { fixWords } : {}), ...(storyboard ? { storyboard: true as const } : {}) }) })
    await sendFrame(deps, run, it, jobId, fixWords)
  } finally {
    claims.delete(shot.id)
    sendingOf(deps).delete(jobId)
  }
  return true
}

async function sendFrame(deps: ProducerDeps, run: ProducerRun, it: ProducerItem, jobId: string, fixWords?: string) {
  const d = liveGet(deps.doc)
  const shots = shotsOf(d, run.storyboardId!)
  const i = shots.findIndex((s) => s.id === it.shotId)
  if (i < 0) return
  const parent = currentFrame(d, shots[i])
  const ours = parent && it.tries.some((t) => t.job === parent.job_id)
  // A frame made again is an edit of the one it replaces: that frame goes as a composition reference, and the check's words
  // keep only the @names the project has a picture for (the frame sends those it names). Not on a shot laid out from its
  // own Set view or layout: that layout is its composition reference, and an edit would keep whatever place the earlier
  // version took from elsewhere (UAT 2026-12-21 R57: frame 4, "At the hall exit, laid out as @set_shot-6", kept the
  // arrival arch). It is drawn again from its layout with the check's words.
  const laidOut = shotLayouts(d, shots[i]).size > 0
  const redo = !!fixWords && !!ours && !laidOut
  const known = new Set(refsList(d).filter((r) => r.asset).map((r) => `${r.key}_${r.variant}`))
  // A first try says who is in it, and nobody else (live round 4: an unnamed man's arm in "lifts her mug to him").
  const who = (d.storyboards[run.storyboardId!]?.continuity?.people ?? []).filter((p) => inShot(d, shots[i], p.name)).map((p) => p.name.trim())
  // With flags.storyboardContinuity the staging's unnamed background people may be there (a match-day crowd).
  const staging = continuityOn(deps) ? shots[i].staging?.trim() : undefined
  const text = fixWords
    ? onlySentNames(redo ? `Edit the earlier version of this frame (the composition reference): keep it exactly as it is except: ${fixWords}` : laidOut ? `${castOnly(who, staging)} ${fixWords}` : fixWords, known).slice(0, 1000)
    : castOnly(who, staging)
  const extraRefs: JobInputRef[] = redo ? [{ id: parent.id, role: 'composition', kind: 'generated', asset: await assetRef(deps.relay, parent.asset, d) }] : []
  await drawFrame(deps, i, ours ? 'again' : i === 0 ? 'first' : 'next', {
    storyboardId: run.storyboardId, jobId, loose: i > 0, ...(ours ? { parent } : {}), ...(text ? { text } : {}), ...(extraRefs.length ? { extraRefs } : {}),
    // Which of the run's pictures go is jobCandidates' and Claude's (features/pt-claude-picks.clan): the shot asks for the
    // fronts it names, and the views and the boards' other pictures are offered for Claude to pick from.
  })
}

async function frameStage(deps: ProducerDeps, run: ProducerRun, d: Doc) {
  const sbId = run.storyboardId!
  if (!run.items.some((i) => i.kind === 'frame')) {
    const shots = shotsOf(d, sbId).filter((s) => needsFrame(s) && !currentFrame(d, s))
    if (!shots.length) return advance(deps, 'frames')
    const items: ProducerItem[] = shots.map((s) => ({ id: `frame:${s.id}`, kind: 'frame', shotId: s.id, expect: '', tries: [] }))
    note(deps, (r) => { r.items = [...r.items, ...items] })
    again.add(deps.ui)
    return
  }
  const frames = run.items.filter((i) => i.kind === 'frame')
  if (await tendPictures(deps, run, d, frames, (deps.canvas ?? producerCanvas.get)())) return void again.add(deps.ui)
  if (!frames.every((i) => doneItem(liveGet(deps.doc), i))) return
  // One storyboard check after the last frame, and one round of redraws (flags.storyboardContinuity).
  if (continuityOn(deps) && !run.boardCheck?.applied) return boardCheckStep(deps, run, liveGet(deps.doc))
  advance(deps, 'frames')
}

// ── the storyboard check (features/pt-storyboard-continuity.clan) ──

/** The storyboard check's input: every frame of the run's storyboard in shot order (at most STORYBOARD_FRAMES_MAX), each
 *  with its shot number and what it should show (its staging among it), and the script. Undefined with fewer than two. */
export async function boardCheckInput(deps: Pick<FrameDeps, 'relay'>, d: Doc, sbId: Id): Promise<JobInput | undefined> {
  const shots = shotsOf(d, sbId)
  const drawn = shots.map((s, i) => ({ s, n: i + 1, f: needsFrame(s) ? currentFrame(d, s) : undefined })).filter((x) => !!x.f?.asset && x.n <= STORYBOARD_N_MAX).slice(0, STORYBOARD_FRAMES_MAX)
  if (drawn.length < 2) return undefined
  const frames = await Promise.all(drawn.map(async ({ s, n, f }) => ({ n, picture: await assetRef(deps.relay, f!.asset, d), expect: frameExpect(d, sbId, s, true) })))
  const script = scriptOfStoryboard(d, sbId)
  const words = script ? scriptText(d, script.id).trim() : ''
  return storyboardCheckJobInput({ kind: 'storyboard', frames, ...(words ? { script: words } : {}) })
}

/** Send the storyboard check (again, under its own id, after a reload that lost it before it was sent). */
async function sendBoardCheck(deps: ProducerDeps, run: ProducerRun, d: Doc, jobId: string): Promise<boolean> {
  const input = await boardCheckInput(deps, d, run.storyboardId!)
  if (!input) return false
  const parents = run.items.flatMap((i) => { const t = i.kind === 'frame' ? standing(d, i) : undefined; return t ? [t.job] : [] })
  await deps.runner.submit('frame', input, parents, { for: 'picture_check', storyboardId: run.storyboardId! }, jobId)
  return true
}

/**
 * After the last frame: one check of all the frames in order against the script and their staging. Each frame it names
 * (one the run drew) is made again once with its words (itemState 'redo'); what is still wrong after is flagged for the
 * person. A check that could not run, or with nothing to look at, lets the run go on.
 */
async function boardCheckStep(deps: ProducerDeps, run: ProducerRun, d: Doc) {
  const mine = sendingOf(deps)
  const settle = (fn?: (b: NonNullable<ProducerRun['boardCheck']>) => void) => {
    note(deps, (r) => { if (r.boardCheck) { fn?.(r.boardCheck); r.boardCheck.applied = true } })
    again.add(deps.ui)
  }
  const bc = run.boardCheck
  if (!bc) {
    const jobId = newId('job')
    note(deps, (r) => { r.boardCheck = { job: jobId } })
    mine.add(jobId)
    try {
      if (!(await sendBoardCheck(deps, run, d, jobId))) settle()
    } finally {
      mine.delete(jobId)
    }
    return
  }
  const j = d.jobs[bc.job]
  if (!j) {
    // Written down and never sent (a reload in between): sent now under the same id.
    if (mine.has(bc.job)) return
    mine.add(bc.job)
    try {
      if (!(await sendBoardCheck(deps, run, d, bc.job))) settle()
    } finally {
      mine.delete(bc.job)
    }
    return
  }
  if (isActive(j.state)) return
  if (j.state !== 'completed') return settle((b) => { b.verdict = 'unverifiable'; b.problems = [] })
  if (!bc.verdict) return // its answer lands (landCheck), or is asked for once after a reload (readMissedChecks)
  const shots = shotsOf(d, run.storyboardId!)
  const named = new Map<string, { problem: string; fixWords: string }>()
  for (const p of bc.verdict === 'fix' ? bc.problems ?? [] : []) {
    const shot = shots[p.n - 1]
    if (shot && !named.has(shot.id)) named.set(shot.id, { problem: p.problem, fixWords: p.fixWords })
  }
  settle()
  note(deps, (r) => {
    for (const it of r.items) {
      const fix = it.kind === 'frame' && it.shotId && !it.skipped && !it.storyboardFix ? named.get(it.shotId) : undefined
      if (fix) it.storyboardFix = fix
    }
  })
}

// ── 6. the clips (the video step; features/pt-step-controls.clan) ──

/**
 * The clips and the ad through Update what follows (jobs/follow.ts, scope unmade): not steered, so Claude picks each
 * clip's model (Auto: no pick is sent), unless the person ticked Ask me at each clip. The stage ends when the update does.
 * A clip the relay refuses (the spend stop) stops the run with its reason; what was made stays, and Carry on goes on from
 * the next clip.
 */
async function clipsStage(deps: ProducerDeps, run: ProducerRun, d: Doc) {
  const following = deps.ui.get().following
  if (!run.followId) {
    if (following) return stopWith(deps, 'An update is running on this film. Let it finish or stop it, then Carry on.')
    const why = clipsBlocked(d, run)
    if (why) return stopWith(deps, why)
    await startFollow(deps, undefined, { steer: !!run.askEachClip, scope: { kind: 'unmade' }, byProducer: true })
    const started = deps.ui.get().following
    if (!started) return advance(deps, 'clips') // nothing to film: every clip is there
    note(deps, (r) => { r.followId = started.id })
    return
  }
  if (following?.id === run.followId) {
    // Not steered, a failed clip is the run's stop: the update ends after it, and the reason is said once.
    const failed = !following.steer && followJobs(deps, run.followId).find((j) => j.state === 'failed' || j.state === 'cancelled')
    if (failed && !(run.noted ?? []).includes(failed.id)) {
      note(deps, (r) => { r.noted = [...(r.noted ?? []), failed.id]; r.followId = undefined; r.stopped = { reason: `A clip: ${failedWhy(d, failed.id)}` } })
      await cancelFollow(deps)
    }
    return
  }
  advance(deps, 'clips')
}

// ── checks that landed unheard ──

const asked = new WeakMap<object, Set<string>>()

/** A check that finished while no one heard it (the page was closed): its answer, asked of the relay once. */
async function readMissedChecks(deps: FrameDeps, run: ProducerRun, d: Doc) {
  const seen = asked.get(deps.ui) ?? new Set<string>()
  asked.set(deps.ui, seen)
  // The storyboard check (features/pt-storyboard-continuity.clan): no answer read is no fix.
  const bc = run.boardCheck
  if (bc && !bc.verdict && !seen.has(bc.job) && d.jobs[bc.job]?.state === 'completed') {
    seen.add(bc.job)
    const job = await deps.relay.getJob(bc.job).catch(() => undefined)
    if (!job || !landCheck(deps, job)) note(deps, (r) => { if (r.boardCheck?.job === bc.job) Object.assign(r.boardCheck, { verdict: 'unverifiable', problems: [] }) })
  }
  for (const it of run.items) {
    for (const t of it.tries) {
      if (!t.check || t.verdict || seen.has(t.check) || d.jobs[t.check]?.state !== 'completed') continue
      seen.add(t.check)
      try {
        const job = await deps.relay.getJob(t.check)
        if (!landCheck(deps, job)) noteTry(deps, it.id, t.job, (x) => { x.verdict = 'unverifiable'; x.problems = [] })
      } catch {
        noteTry(deps, it.id, t.job, (x) => { x.verdict = 'unverifiable'; x.problems = [] })
      }
    }
  }
}

// ── listening ──

/** The run moves on when one of its jobs changes state, whatever moved it (a landing, a failure, a reload). */
export function watchProducer(deps: ProducerDeps): () => void {
  let sig = ''
  const off = deps.doc.onChange?.((d) => {
    const run = deps.ui.get().producer
    if (!producerBusy(run) && !run?.cancel) return
    const next = runJobIds(run!).map((id) => `${id}:${d.jobs?.[id]?.state ?? '-'}`).join('|') + `#${Object.keys(d.frames ?? {}).length}:${Object.keys(d.shots ?? {}).length}:${Object.keys(d.refs ?? {}).length}:${Object.keys(d.suggestions ?? {}).length}`
    if (next === sig) return
    sig = next
    void continueProducer(deps)
  })
  // The clips stage ends when its update does (features/pt-step-controls.clan): the UI state says so, not the document.
  let follow = deps.ui.get().following?.id
  // (A UI store that cannot be listened to, as some tests pass, has no clips stage to end.)
  const offUi = typeof deps.ui.subscribe !== 'function' ? () => {} : deps.ui.subscribe(() => {
    const now = deps.ui.get().following?.id
    if (now === follow) return
    follow = now
    if (deps.ui.get().producer?.stage === 'clips') void continueProducer(deps)
  })
  return () => { off?.(); offUi() }
}

/** The steps before Go (the mock's words): what it will do, no counts and no prices. */
export const PRODUCER_STEPS: readonly { title: string; sub: string }[] = [
  { title: 'Write the script', sub: 'The Script agent drafts one from the brief and keeps it.' },
  { title: 'Plan the shots', sub: 'On a new storyboard linked to this Film.' },
  { title: 'Make the cast and sets', sub: 'A picture for each character and place the shots need. Once the shots name them, characters in 2 or more shots also get ¾, side and back.' },
  { title: 'Draw every frame', sub: 'Each with only the characters and places named in that shot.' },
  { title: 'Check every picture', sub: 'The Producer looks at each one. A wrong one is made again once, then flagged for you.' },
]

/** "From your Brief, @maeve and the Kilbeg Brand Clan." */
export function usedWords(f: FilmInputs): string {
  const parts = [f.brief ? 'Brief' : '', f.scriptId ? 'script' : '', f.line && !f.scriptId ? 'line' : ''].filter(Boolean).map((p, i) => (i === 0 ? `your ${p}` : `the ${p}`))
  const all = [...parts, ...f.pictures.slice(0, 3), ...(f.pictures.length > 3 ? [`${f.pictures.length - 3} more pictures`] : []), ...(f.brandClan ? [`the ${f.brandClan} Brand Clan`] : [])]
  if (!all.length) return ''
  const list = all.length === 1 ? all[0] : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`
  return `From ${list}.`
}

/** The report's "Used yours": the brief, the pictures and the Brand Clan the run read when Go was pressed, and those it used
 *  for the cast. A run from before it kept them reads the links now. */
export function usedYours(d: Doc, run: ProducerRun): string {
  const f: FilmInputs = run.used ?? filmInputs(d, run.videoId, run.storyboardId)
  // Never the run's own pictures: its boards are linked into the storyboard, so the Film's scope holds them too.
  const made = new Set(run.items.flatMap((i) => (i.key ? [i.key] : [])))
  const yours = f.pictures.filter((p) => !p.startsWith('@') || !made.has(p.slice(1).split('_')[0]))
  const parts = [f.brief ? 'The Brief' : '', f.scriptId && !run.made.script ? 'your script' : '', f.line && run.made.script ? 'your line' : '',
    ...new Set([...yours, ...run.reused.map((r) => r.name)]), f.brandClan ? `the ${f.brandClan} Brand Clan` : ''].filter(Boolean)
  return parts.length ? parts.join(', ') : 'Nothing linked besides the film'
}

/** The report's "Made": "A script, 8 shots, 8 reference pictures (2 people, 3 places), 7 frames". */
export function madeWords(d: Doc, run: ProducerRun): string {
  const v = producerView(d, run)
  const refs = v.refs.filter((r) => r.tries.some((t) => d.jobs[t.job]?.state === 'completed')).length
  const parts = [
    run.made.script ? 'a script' : '',
    run.planJob ? plural(v.shots.length, 'shot') : '',
    refs ? `${plural(refs, 'reference picture')}${run.cast ? ` (${plural(run.cast.people, 'character')}, ${plural(run.cast.places, 'place')})` : ''}` : '',
    v.drawn ? plural(v.drawn, 'frame') : '',
    // The clips a run to the film made (features/pt-step-controls.clan), with the ad when it was cut.
    stagesOf(run).includes('clips') && v.filmed ? `${plural(v.filmed, 'clip')}${past(run, 'clips') && v.filmed >= v.clips ? ' and the ad' : ''}` : '',
  ].filter(Boolean)
  const s = parts.length ? parts.join(', ') : 'nothing new: your film had everything'
  return s[0].toUpperCase() + s.slice(1)
}

/** The report's "Checked": "15 pictures: 13 right first time, 1 right when made again, 1 flagged". */
export function checkedWords(d: Doc, run: ProducerRun): string {
  const v = producerView(d, run)
  const n = v.checked + v.unchecked
  if (!n) return 'Nothing yet'
  return [`${plural(n, 'picture')}: ${v.firstTime} right first time`, v.again ? `${v.again} right when made again` : '', v.flagged.length ? `${v.flagged.length} flagged` : '', v.unchecked ? `${v.unchecked} not checked` : ''].filter(Boolean).join(', ')
}

/** What is filmed of the run's shots, for the report's last line (live round 4: reopened after a clip, it still said
 *  "Nothing is filmed yet"). */
export function filmedWords(doc: Doc, shots: readonly { id: string; kind?: string }[]): string {
  const clips = shots.filter((s) => s.kind !== 'end_card')
  const filmed = clips.filter((s) => takesOf(doc, s.id).length > 0).length
  if (!filmed) return 'Nothing is filmed yet. Continue to clips shows each shot with its frame and the model for it before anything is made.'
  if (filmed >= clips.length) return `Every clip is filmed (${clips.length} of ${clips.length}).`
  return `${filmed} of ${clips.length} clips filmed. Continue to clips shows the rest with their frames and models before anything is made.`
}


/**
 * A shot's words for people to read, with no @handles (live rounds 4-5: the Update box said "Maeve @maeve, sixties…", then
 * "Inside the lighthouse interior…"): the shot's own words, a person's handle as their name (gone when the name is right
 * before it), a place's handle left out, the punctuation round it tidied ("@exterior_wide: soft gold light" → "Soft gold
 * light"; "Inside @interior_wide, the kettle" → "Inside, the kettle").
 */
export function plainWords(d: Doc, text: string): string {
  const place = (key: string) => (keyNamed(d, key)?.role ?? refsList(d).find((x) => x.key === key)?.role) === 'location'
  const out = text.replace(/(\S+\s+)?@([a-z][a-z0-9]{1,23})(?:_[a-z0-9-]+)?/g, (_all, prev: string | undefined, key: string) => {
    if (place(key)) return prev ?? ''
    const name = `${key.charAt(0).toUpperCase()}${key.slice(1)}`
    const before = (prev ?? '').replace(/[^a-z0-9]/gi, '').toLowerCase()
    if (prev && before === key) return prev.trimEnd()
    return `${prev ?? ''}${name}`
  })
  const tidy = out.replace(/\s+([,.;:!?])/g, '$1').replace(/([,;:])(?=[,.;:!?])/g, '').replace(/\s{2,}/g, ' ').replace(/^[\s,.;:!?-]+/, '').replace(/[\s,;:]+$/, '').trim()
  return tidy ? `${tidy.charAt(0).toUpperCase()}${tidy.slice(1)}` : tidy
}
