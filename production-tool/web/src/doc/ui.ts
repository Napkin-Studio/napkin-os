// UI state that is not part of the document but must survive a reload: the
// panel that is open, what only this browser keeps about each job, frame
// regions, undo steps, update runs. Snapshotted next to the document.
//
// Two parts (features/project-home.clan): the app's (AppUi: who is signed in,
// the dev switch, which view and project are open) is kept once, under 'ui';
// the rest (ProjectUi) is kept per project, under 'ui:<projectId>'. The panels
// see both as one UiState (projects/uiStore.ts).
//
// Contract 3 moved what a job is for, the ratio, the target length and the
// script's words into the document (features/contract-v3.clan).

import type { SerializedUndo } from '../../../clan-store/src'
import type { ClipQuality, DelayerResult, DirectorCard, EditPlan, JobRequest, Me, ModelChoice, Region, TimelineItem } from '../contracts/types'
import type { ConfigChoice, ProviderChoice } from '../capabilities'
import type { JobPurpose } from '../model/purpose'
import type { EditSession } from '../stages/imageEditor/edits'

export type { JobPurpose } from '../model/purpose'

/** Today's three panels. Which one is open is the person's, not the project's. */
export type StageName = 'character' | 'storyboard' | 'video'

/** What only this browser keeps about a job. What the job is for (its purpose, node and inputs) is in
 *  the document (model/purpose.ts); this is the rest: the request to send again or retry, and notices. */
export interface JobLocal {
  /** Absent for a job another browser started. */
  request?: JobRequest
  /** Set when the person cleared a failed job, or it was retried as another job. */
  dismissed?: boolean
  retriedAs?: string
  /** The relay made it elsewhere: Job.fallbackFrom and fallbackReason (features/runway-fallback.clan). */
  fallbackFrom?: ModelChoice
  fallbackReason?: string
  /** The "Napkin's got you" notice for this fallback was shown: once per job. */
  fallbackShown?: boolean
  /** The relay found the edit came back the same as the picture sent (Job.unchanged, relay sameness.py):
   *  nothing to apply. Kept here, not in the document, as the frame-edit flow keeps it on its frame. */
  unchanged?: boolean
  /** The character cards the director was given: they go into the landing's rationale. */
  cards?: DirectorCard[]
  /** Started by that run of "Update what follows" (jobs/follow.ts). */
  followRun?: string
  /** A frame drawn first for a box's Make: its clip is made from it when it lands, on this model, in this film
   *  (UAT 2026-11-21, F7: the frame landed and the box stopped until a second Make). */
  clipAfter?: { videoId?: string; modelChoice?: ModelChoice }
  /** A "Fix it in the shot" edit: the clip model the person picked for the clip made after it lands. */
  fixModelChoice?: ModelChoice
  /** …and the quality picked for it (features/clip-quality.clan). */
  fixQuality?: ClipQuality
  /** The relay ran it on Auto (Job.autoModel; features/claude-layer.clan): its model is the one Dex picked. */
  autoModel?: boolean
  /** An Image editor plan job's answer (Job.editPlan; features/claude-layer.clan item 11): the editor runs its steps. */
  editPlan?: EditPlan
  /** A delayer job's layers (Job.layers; features/delayering.clan): a split's, then its read's names. The editor
   *  ingests them as the picture's working layers. */
  layers?: DelayerResult
}

/** A job's purpose (from the document) with what this browser keeps about it: what handlers get. */
export type JobCtx = JobPurpose & JobLocal

/** Kept once for the app, whichever project is open. */
export interface AppUi {
  configChoice: ConfigChoice
  providerChoice: ProviderChoice
  /** Who is signed in (GET /me), asked again on every load; absent when signed out. */
  me?: Me
  /** A project open (`project`), or none (features/project-home.clan); with none, Root starts a blank one. */
  view: 'home' | 'project'
  project?: string
  /** Reduce motion, from the account menu (ui-behaviour 6.6): 'still' stops every loader and animation. */
  motion?: 'still'
  /** The Booth hidden or shown, per person in this tool (ui/booth/state.ts boothKey; features/script-freeform.clan). */
  booth?: Record<string, 'hidden' | 'shown'>
  /** The Set room's auto-pin turned off, per person in this tool (features/set-node.clan, owner O7: on by default). */
  setAutoPin?: Record<string, 'off'>
}

/** The UiState fields that are the app's, not the project's. */
const APP_UI_KEYS = ['configChoice', 'providerChoice', 'me', 'view', 'project', 'motion', 'booth', 'setAutoPin'] as const satisfies readonly (keyof AppUi)[]

/** Kept per project. */
export interface ProjectUi {
  /** What only this browser keeps about each job (JobLocal). */
  jobs: Record<string, JobLocal>
  /** The panel that is open. */
  stage: StageName
  /** Which storyboard and which video the Storyboard and Video panels show, when the project has more
   *  than one (the node opened on the canvas; features/canvas-nodes.clan). Absent: the main ones. */
  openNode?: { storyboard?: string; video?: string }
  /** Region drawn on each frame (by frame id) before Regenerate. */
  frameRegions: Record<string, Region | undefined>
  /** The Image editor's edits not applied yet, by frame id (stages/imageEditor/edits.ts): kept for later
   *  when the person moves to another frame and chooses Keep (features/image-editor.clan). */
  imageEdits?: Record<string, EditSession>
  /** "Draw the rest" is under way: each finished frame starts the next shot (jobs/frames.ts). */
  drawingRest?: boolean
  /** Per shot, the references the person unticked from "Added by Dex" (features/canvas-nodes.clan): they are
   *  not offered to Dex on that shot's frames and clips, so Dex cannot add them again (jobs/select.ts). */
  declinedAdds?: Record<string, string[]>
  /** Per film, the model picked for each box in the Make room, by shot (rooms/joinCut.ts savedPicks). */
  boxModels?: Record<string, Record<string, ModelChoice>>
  /** "Update what follows" is under way (jobs/follow.ts). */
  following?: FollowRun
  /** What the last update made, said in the update bar until the person says OK or starts another (#544). */
  updated?: string
  /** "Make it for me" on a Film (Pro mode; jobs/producer.ts): the Producer's run, from Go to its report. */
  producer?: ProducerRun
  /** The last run, closed (Done, Close, Continue to clips): its report and flags stay until a new run starts, and the Film
   *  card reopens it ("See the last run"). */
  producerLast?: ProducerRun
  /** What the Producer made that the person has not touched yet (node and board ids): tagged "Made for you". */
  madeForYou?: string[]
  /** The person's undo and redo steps (clan-store LocalUndo), kept here so they survive a reload. */
  undo?: SerializedUndo
  /** The Script editor's choices, per script: its view, and which storyboard's shots it shows. */
  script?: Record<string, ScriptUi>
  /** "Choose Kapi's front" is open on the canvas for this key (stages/FrontsNeeded.tsx). */
  chooseFront?: string
  /** Where Choose a front was opened from (the Script editor's route), to go back to when it is done (UAT
   *  2026-11-21, F17: after choosing, the person was left on the canvas). */
  chooseFrontFrom?: import('../app/route').Route
  /** A joined take Edie put into the cut (rooms/editOps placeJoinedTake), said in the rooms with Undo until
   *  dismissed: the V1 items before and after, so Undo puts back exactly what was there. */
  joinedInCut?: JoinedInCut
}

/** A joined take placed in the cut (UAT 2026-11-21, B2). */
export interface JoinedInCut {
  videoId: string
  genId: string
  text: string
  /** The video's V1 items before the take went in, by id. */
  before: Record<string, TimelineItem>
  /** The V1 items right after, as JSON: Undo restores `before` only while the cut is still this. */
  after: string
}

/** One person's choices in one script (features/script-editor.clan). */
export interface ScriptUi {
  view: 'screenplay' | 'av'
  /** 'Shots from:' when the script drives more than one storyboard. */
  storyboard?: string
  /** The Skye suggestion whose bubble is open, kept across back and forward. */
  openSuggestion?: string
}

/** What the panels see: the open project's UI with the app's. */
export type UiState = ProjectUi & AppUi

/** One run of an update (jobs/follow.ts): the plan's frames in order, then its clips, then the ad. Snapshotted,
 *  so it resumes after a reload. */
export interface FollowRun {
  id: string
  startedAt: string
  /** Render the ad at the end (there was one, and it will be out of date). */
  ad: boolean
  /** Shots whose frame this run draws (the plan's frames). */
  frameShots?: string[]
  /** Shots whose clip this run makes (the plan's clips). */
  clipShots: string[]
  framesDone: string[]
  clipsDone: string[]
  adDone: boolean
  /** Stop after the job running now. */
  cancel?: boolean
  /** Steered (the Update button): each item waits in the update box for the person's words, model and
   *  "Make it". Off: the run goes on by itself ("Do the rest as they are"). */
  steer?: boolean
  /** The update box shows the plan (items in order) and nothing is sent until "Start". */
  reviewing?: boolean
  /** The item the update box shows now. */
  awaiting?: FollowItem
  /** The model to send per step (absent: the routed default): the last that worked, then the box's pick. */
  models?: { frame?: ModelChoice; clip?: ModelChoice }
  /** The quality the box picked for the clips (absent: each video's default; features/clip-quality.clan). */
  clipQuality?: ClipQuality
  /** Old versions already taken out because their replacement landed. */
  replaced?: string[]
  /** How many items the run started with, for "2 of 5". */
  total?: number
  /** A shot with no frame is filmed from its words (Make clips with the Film's Claude decides off;
   *  features/pt-step-controls.clan, owner 2026-12-12). */
  fromWords?: true
}

export interface FollowItem { kind: 'frame' | 'clip'; shotId: string }

/** Where a Producer run is (jobs/producer.ts): its stages in order, then done. */
export type ProducerStage = 'script' | 'plan' | 'cast' | 'replan' | 'views' | 'frames' | 'clips' | 'done'
/** Which step a run makes (features/pt-step-controls.clan): the Film's Make it for me (the steps chained), the storyboard
 *  step (Make the storyboard) or the video step (Make clips). */
export type ProducerStep = 'film' | 'storyboard' | 'video'

/**
 * One picture the Producer makes and checks (jobs/producer.ts): a reference (a person's front or view, a place's wide)
 * or a shot's frame. Each try's job id is written here before it is sent, so a reload never makes it twice.
 */
export interface ProducerItem {
  /** 'ref:<key>:<variant>' or 'frame:<shotId>'. */
  id: string
  kind: 'reference' | 'frame'
  /** A reference: its name and role, the board it goes on (the frame's element id), the view when it is one. */
  key?: string
  variant?: string
  role?: 'character' | 'location'
  frameId?: string
  view?: 'three-quarter' | 'side' | 'back'
  /** The person or place on the continuity sheet it is of ("Maeve"). */
  of?: string
  /** A frame: its shot. */
  shotId?: string
  /** What the picture should show: the check's `expect`, and the words it was made with. */
  expect: string
  words?: string
  /** Each try: the job that made it, then its check. A try that failed does not count as made again. */
  tries: ProducerTry[]
  /** Passed it by: the person drew this frame themselves, or the picture was taken off the canvas. */
  skipped?: 'yours' | 'gone'
  /** A place that shows a landmark an earlier place has (the lighthouse): that place's key. Its wide goes with this
   *  one's job as a reference, so the landmark matches (live round 4: a white tower, then a grey stone one). */
  withPlace?: string
  /** A frame the storyboard check named (features/pt-storyboard-continuity.clan): what is wrong, and the words it is made
   *  again with, once. */
  storyboardFix?: { problem: string; fixWords: string }
}

/** One try at a picture and Claude's check of it (jobs/check.ts). */
export interface ProducerTry {
  job: string
  /** The words it was made with beyond the item's own (the check's words, on the try made again). */
  fixWords?: string
  /** The job failed or was stopped: why. Carry on makes it again. */
  failed?: string
  /** The reference is named (@key_variant) on the document. */
  named?: boolean
  check?: string
  verdict?: 'pass' | 'fix' | 'unverifiable'
  problems?: string[]
  /** The check's words to make it again with. */
  checkWords?: string
  /** Made again for the storyboard check (features/pt-storyboard-continuity.clan): never made again after it. */
  storyboard?: true
}

export interface ProducerRun {
  id: string
  /** The Film it makes. */
  videoId: string
  startedAt: string
  stage: ProducerStage
  /** The step it makes (absent: the Film's Make it for me, as before features/pt-step-controls.clan). A storyboard step on a
   *  storyboard with no Film has videoId ''. */
  step?: ProducerStep
  /** Where Make it for me stops (features/pt-step-controls.clan): 'film' makes the clips and the ad after the frames (the
   *  default at Go, owner 2026-12-11), 'frames' stops after them. Absent: the frames, as before. */
  stopAt?: 'frames' | 'film'
  /** The clips stage waits in the update box for each clip (Ask me at each clip); absent: Claude picks each clip's model. */
  askEachClip?: boolean
  /** The update (jobs/follow.ts) the clips stage started, by id: the stage ends when it does. */
  followId?: string
  /** The panel shows the steps; nothing is made until Go. */
  reviewing?: boolean
  /** Stop pressed: it ends after the jobs running now. */
  cancel?: boolean
  /** Why it is stopping by itself, said once the jobs running now are done (Claude unavailable: live round 5). */
  cancelWhy?: string
  /** Stopped (Stop, or a job the relay refused): what was made stays; Carry on goes on from here. */
  stopped?: { reason?: string }
  storyboardId?: string
  scriptId?: string
  /** The Script agent's draft, the plan and the plan again: each job id, written before it is sent where it can be. */
  scriptJob?: string
  planJob?: string
  replanJob?: string
  /** Stage jobs that failed and were said (the run stopped for them once; Carry on starts them again). */
  noted?: string[]
  /** What the run made (not the pictures: those are `items`): a script, a storyboard, boards by purpose. */
  made: { script?: boolean; storyboard?: boolean; boards: Partial<Record<'character' | 'location', { boardId: string; frameId: string; made: boolean }>> }
  /** The people and places of the continuity sheet a linked picture already covered: by name, the @name used. */
  reused: { of: string; name: string }[]
  /** The views were listed (after the plan again), from the people's shots in it. */
  viewsListed?: boolean
  /** How many people and places the sheet has that the run makes pictures of. */
  cast?: { people: number; places: number }
  /** How many lines the script had when the run kept it: the one count the box says (planning moves a scene's words into
   *  the shots, so the script's own lines shrink after; live test 2026-12-11 said 9 lines, then 5). */
  lines?: number
  /** The film's length the linked line or brief states, when the person set none (final click-through 2026-12-12: "A
   *  20-second film" made a 15 s one): read when the run opens (jobs/producer.ts readLength), what the box says, and
   *  written on the script, its storyboard and the Film before the script is drafted (`applied`). `read`: looked for. */
  length?: { read: boolean; s?: number; from?: 'line' | 'brief'; applied?: boolean }
  /** What was linked into the Film when Go was pressed (jobs/producer.ts filmInputs): what the report's "Used yours" says,
   *  never the links as they are later (final click-through 2026-12-12). */
  used?: { brief?: { id: string; title: string }; scriptId?: string; line?: string; pictures: string[]; brandClan?: string; more: number }
  items: ProducerItem[]
  /** The storyboard check after the last frame (flags.storyboardContinuity; features/pt-storyboard-continuity.clan): its job,
   *  its answer once it lands, and `applied` once the frames it named are marked to be made again (one round only). */
  boardCheck?: { job: string; verdict?: 'pass' | 'fix' | 'unverifiable'; problems?: { n: number; problem: string; fixWords: string }[]; applied?: boolean }
}

export function initialAppUi(): AppUi {
  return { configChoice: 'live', providerChoice: 'mock', view: 'home' }
}

export function initialProjectUi(): ProjectUi {
  return { jobs: {}, stage: 'character', frameRegions: {} }
}

export function initialUi(): UiState {
  return { ...initialProjectUi(), ...initialAppUi() }
}

/** A UiState split into the app's part and the project's. */
export function splitUi(v: Partial<UiState>): { app: Partial<AppUi>; project: Partial<ProjectUi> } {
  const app: Record<string, unknown> = {}
  const project: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(v)) {
    if ((APP_UI_KEYS as readonly string[]).includes(k)) app[k] = x
    else project[k] = x
  }
  return { app: app as Partial<AppUi>, project: project as Partial<ProjectUi> }
}
