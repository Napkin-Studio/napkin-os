// Jobs: submit to the relay, write the document entry at submit (state
// queued), poll no faster than nextPollS, fetch outputs into the blob store,
// then hand the result to whoever asked for it. Pending jobs resume after a
// reload: what each job is for is in the document (contract 3: jobs[id].purpose,
// node and inputs, model/purpose.ts), and what only this browser keeps (the
// request to send again, notices) is in ProjectUi.jobs.
//
// A job may stop and ask (needs_input, ui-behaviour 3.17): its question is
// written to the document as an ask, the runner keeps asking the relay every
// 5 s (someone else may answer), and answer() / change() send a person's answer.
// Neither is ever an undo step.

import { crewFor } from '../../../clan-store/src'
import type {
  AgentBlock, AnswerConflict, Ask, Flags, AskAnswer, ClipQuality, ContractError, CrewId, DocAsset, DocJob, Job, JobAnswer, JobContext, JobInput, JobInputRow, JobRequest, JobState,
  LinkEndpoint, LogEntry, Mime, ModelChoice, Op, ProductionDocument, Region, RemakeWith,
} from '../contracts/types'
import { CONTRACT_VERSION, TERMINAL_STATES } from '../contracts/types'
import { systemUpdate, type DocumentStore } from '../doc/store'
import type { JobCtx, JobLocal, JobPurpose, ProjectUi } from '../doc/ui'
import { jobState, record } from '../dogfood/recorder'
import { putBlobAs } from '../lib/blobs'
import { ensureVideoPosters } from '../lib/videoPoster'
import { newId, ulid } from '../lib/ulid'
import { purposeInputs, purposeNode, purposeOf, purposeWords } from '../model/purpose'
import { flagsOf, recordBriefFlags, withBrief } from '../brief/model'
import { withoutLayoutGuides } from './layoutGuides'
import { onePictureOnce } from './onePicture'
import { withContext, type BrandChoice } from './context'
import { autoEligible } from '../capabilities'
import { checkFronts } from '../lib/names'
import { deadRefs, lifeOf, liveGet, liveInput } from '../model/live'
import { plainJobError } from './errorWords'
import { jobsList } from '../model/selectors'
import type { UiStore } from '../projects/uiStore'
import { asContractError, RelayError, type Relay } from '../relay'

export interface LiveInfo {
  state: JobState
  queuePosition?: number
  /** A job made in several provider calls (a stepped extend): which one it is on (pt-canvas-r4, "step 2 of 3"). */
  progress?: { step: number; steps: number }
  /** A line for the card while it is still trying something (a result that would not download). */
  note?: string
}

/** Times a job whose POST /jobs answer was lost is sent again when the relay says it never got it. */
export const LOST_RESENDS = 4
/** Waits (s) between tries to download a finished job's outputs; after the last, every FETCH_AGAIN_S. */
export const FETCH_BACKOFF_S = [2, 5, 15, 30]
export const FETCH_AGAIN_S = 60
/** How often a job waiting on a question is asked about: someone else may answer it. */
export const ASK_POLL_S = 5

/** Who starts a job when no one is signed in (the local mock), and their agency. */
export const LOCAL_PERSON = 'human:p_local'
const LOCAL_TENANT = '00000000-0000-0000-0000-000000000000'

/** POST /jobs never answered, or answered with no verdict (a network error, a gateway 502/504, the
 *  relay's own 500): the relay may have taken the job. A refusal (quota, spend stop, invalid input)
 *  names its code and is final. */
function answerLost(e: unknown): boolean {
  if (!(e instanceof RelayError)) return false
  if (e.status === 0) return e.error.code === 'provider_unavailable'
  return e.status >= 500 && e.error.code === 'internal'
}

const sleep = (s: number) => new Promise<void>((r) => setTimeout(r, s * 1000))

export type CompletionHandler = (job: Job, ctx: JobCtx) => void
export type Purpose = JobPurpose['for']

/** What else a submit carries: what only this browser keeps about the job, and the node when it is
 *  not the purpose's (a Change runs on its question's node). */
export interface SubmitExtras {
  local?: Omit<Partial<JobLocal>, 'request'>
  node?: LinkEndpoint
  /** clip, clip_edit (features/clip-quality.clan): the size to make, and Remake as Final's draft job. */
  quality?: ClipQuality
  promoteFrom?: string
  /** Change this… (features/make-and-edit.clan): a new take of a parent with one thing changed. */
  remakeWith?: RemakeWith
  /** The node whose scope the brief is read from, when not the job's own: Make all sizes plans on the Film
   *  node for the sizes, which read the brief linked to their Format set (brief/model.ts sizesBriefOf). */
  briefFrom?: LinkEndpoint
  /** The person's ticks on the brand in the Generate tray (jobs/context.ts BrandChoice; UAT round 3 R3-2). */
  brand?: BrandChoice
  /** The selection a canvas Generate is made from (features/claude-layer.clan item 1): its job's node is one nothing links
   *  into, so the linked notes, the brief, the Brand Clan and the documents are read from these nodes' scopes. */
  scopeFrom?: LinkEndpoint[]
  /** Context items the caller adds, first (item 6: an edit's review flag and its size plan's words, as `note` items). */
  context?: JobContext[]
  /** A reference picture (the Producer's cast and sets; features/pt-producer.clan): no linked words and no brief, and of the
   *  context only the look (the Brand Clan's imagery and palette), so no line, end line or caption is painted into it. */
  lookOnly?: boolean
}

/** The look only (lookOnly): the imagery and palette items, and their rows. */
const LOOK_KINDS: readonly JobContext['kind'][] = ['imagery', 'palette']
function lookOf(r: { input: JobInput; rows: JobInputRow[] }, only: boolean): { input: JobInput; rows: JobInputRow[] } {
  if (!only || !r.input.context) return r
  const keep = r.input.context.map((c) => LOOK_KINDS.includes(c.kind))
  const context = r.input.context.filter((_, i) => keep[i])
  const { context: _all, ...rest } = r.input
  // The rows are the items' rows in order, then any rows of no item (a clash): kept where their item is.
  const itemRows = r.rows.slice(0, keep.length).filter((_, i) => keep[i])
  return { input: context.length ? { ...rest, context } : rest, rows: [...itemRows, ...r.rows.slice(keep.length)] }
}

/** A person's answer to a job's question. */
export type AnswerChoice = { optionId: string } | { text: string }

function collectHashes(v: unknown, out: Set<string>) {
  if (typeof v === 'string') {
    if (/^sha256:[0-9a-f]{64}$/.test(v)) out.add(v)
  } else if (Array.isArray(v)) v.forEach((x) => collectHashes(x, out))
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => collectHashes(x, out))
}

/** A job the relay runs free and outside the in-flight limit (relay service.free_resize; features/campaign-formats.clan). */
export function isFreeRequest(r: Pick<JobRequest, 'op' | 'input'>): boolean {
  // A film's plan and its renders are free the same way; only an outpaint is paid (features/campaign-formats.clan).
  if (r.op === 'cutdown') return (r.input.cutdown?.step ?? 'render') !== 'outpaint'
  return r.op === 'resize' && (r.input.resize?.method === 'crop' || r.input.resize?.method === 'layout')
}

/** Being made now: active, and not waiting on a person's answer or on its own outcome. */
export function isMaking(state: JobState): boolean {
  return isActive(state) && state !== 'needs_input' && state !== 'uncertain'
}

export function isActive(state: JobState): boolean {
  return !TERMINAL_STATES.includes(state)
}

/**
 * What handlers and panels get for a job: its purpose, read from the document, with what this browser
 * keeps about it. A job another browser started has no JobLocal here: it still lands from its purpose,
 * and its `request` is undefined. Undefined for a job this build does not know the purpose of.
 */
export function jobCtx(d: ProductionDocument, ui: Pick<ProjectUi, 'jobs'>, jobId: string): JobCtx | undefined {
  const j = d.jobs[jobId]
  const purpose = j && purposeOf(j)
  if (!purpose) return undefined
  return { ...(ui.jobs[jobId] ?? { request: undefined }), ...purpose } as JobCtx
}

/** jobCtx for one document and UI, as the chains read it. */
export function ctxReader(d: ProductionDocument, ui: Pick<ProjectUi, 'jobs'>): (jobId: string) => JobCtx | undefined {
  return (id) => jobCtx(d, ui, id)
}

/** The ask a job is waiting on (or last asked), if any. */
export function askOf(d: ProductionDocument, jobId: string): Ask | undefined {
  const j = d.jobs[jobId]
  return (j?.ask_id ? d.asks[j.ask_id] : undefined) ?? Object.values(d.asks).find((a) => a.job_id === jobId)
}

/** The rows the document keeps of what a job used, beyond its purpose's: the named refs it sends. */
function inputRows(input: JobInput): JobInputRow[] {
  return (input.refs ?? []).filter((r) => r.name).map((r) => ({ kind: 'ref', ref: r.id, used_as: r.role, included: true }))
}

const answerRow = (a: AnswerChoice | { option_id?: string; text?: string }) =>
  ('optionId' in a ? { option_id: a.optionId } : 'option_id' in a && a.option_id ? { option_id: a.option_id } : { text: (a as { text: string }).text })

export class JobRunner {
  private readonly live = new Map<string, LiveInfo>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly handlers = new Map<Purpose, CompletionHandler>()
  private readonly waiting = new Map<Purpose, { job: Job; ctx: JobCtx }[]>()
  private readonly listeners = new Set<() => void>()
  private version = 0
  private readonly relay: Relay
  private readonly doc: DocumentStore
  private readonly ui: UiStore
  /** Set by stop(): the project was closed. Its jobs carry on at the relay and land when it is opened again. */
  private stopped = false
  /** Jobs sent again after a lost answer, by how many times (LOST_RESENDS). */
  private readonly resent = new Map<string, number>()
  /** Jobs whose outputs are being downloaded: nothing else may land them (a cancel landed one twice). */
  private readonly completing = new Set<string>()

  constructor(relay: Relay, doc: DocumentStore, ui: UiStore) {
    this.relay = relay
    this.doc = doc
    this.ui = ui
  }

  // ── observation (for the job chip and pending nodes) ──

  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
  getVersion = () => this.version
  private emit() {
    this.version++
    for (const fn of this.listeners) fn()
  }
  liveInfo(jobId: string): LiveInfo | undefined {
    return this.live.get(jobId)
  }

  /** A job's purpose with what this browser keeps about it (jobCtx). */
  ctx(jobId: string): JobCtx | undefined {
    return jobCtx(this.doc.get(), this.ui.get(), jobId)
  }

  /** Register what happens when a job for `purpose` completes. Flushes results that arrived first. */
  onComplete(purpose: Purpose, handler: CompletionHandler): () => void {
    this.handlers.set(purpose, handler)
    const queued = this.waiting.get(purpose)
    if (queued) {
      this.waiting.delete(purpose)
      for (const { job, ctx } of queued) handler(job, ctx)
    }
    return () => {
      if (this.handlers.get(purpose) === handler) this.handlers.delete(purpose)
    }
  }

  /** The project is closing (features/project-home.clan): stop asking about its jobs and start no more.
   *  Whatever is still being made stays in its document as queued, running or fetching, so resume()
   *  picks it up the next time the project is opened, in that project and no other. */
  stop() {
    this.stopped = true
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
    this.listeners.clear()
  }

  /** The person this browser acts for: human:<participantId>, or the local person when no one is signed in. */
  private person(): string {
    const me = this.ui.get().me
    return me ? `human:${me.participantId}` : LOCAL_PERSON
  }

  // ── submit / retry / cancel ──

  /** `modelChoice`: the model picked in the regenerate menu (features/model-choice.clan). */
  async submit(
    op: Op, input: JobInput, parentIds: string[], purpose: JobPurpose, jobId = newId('job'), modelChoice?: ModelChoice, extras: SubmitExtras = {},
  ): Promise<string> {
    if (this.stopped) throw new Error('the project was closed')
    // The last guard before a request leaves (model/live.ts): a reference whose picture was deleted on the
    // canvas is never sent, and a plan whose words name a bare @key with no front is never sent at all.
    const stored = this.doc.get()
    const d = liveGet(this.doc)
    if (op === 'shot_list') checkFronts(d, stored, `${input.script ?? ''}\n${input.text ?? ''}`)
    input = liveInput(input, deadRefs(stored, lifeOf(this.doc).get()))
    // One picture is sent once, whatever assembled the input (jobs/onePicture.ts; UAT round 4, R4-F5).
    input = onePictureOnce(input)
    // A Set's view, or any layout, guides a storyboard frame and is never a picture in a video (jobs/layoutGuides.ts; #547).
    input = withoutLayoutGuides(stored, op, input)
    if (this.unstarted.delete(jobId)) this.emit()
    const node = extras.node ?? purposeNode(d, purpose, jobId)
    // The selection a canvas Generate is made from: its links are read as the node's (features/claude-layer.clan item 1).
    const from = extras.scopeFrom ?? []
    // A picture check sends its check and nothing else (features/pt-producer.clan): the relay reads the cards itself.
    // Nor does a step that only reads, groups or checks for a Set (features/producer-reads-all.clan): it is one source at a time.
    const plain = !!input.check || (!!input.setPlan && ['read', 'merge', 'check'].includes(input.setPlan.step))
    // A stage of a Set's build has its lines of the list, which the brief, Research and notes were read into: it takes the
    // brand's look and nothing else twice.
    const lookOnly = !!extras.lookOnly || !!input.setPlan?.stage
    const bare = plain || lookOnly
    // The brief in the node's scope, its spine only (features/brief-node.clan).
    const briefed = bare ? { input, rows: [] } : withBrief(d, op, extras.briefFrom ?? node, input, from)
    input = briefed.input
    // The project's brand rules, the notes and documents linked in (features/pt-dex-context.clan): a linked note goes here
    // as direction, never onto input.text (features/pt-context-budgets.clan). A look-only job (the Producer's reference
    // pictures, features/pt-producer.clan) keeps only the look; a picture check sends nothing.
    const contexted = plain ? { input, rows: [] } : lookOf(withContext(d, op, node, input, extras.brand, extras.context, from), lookOnly)
    input = contexted.input
    const words = purposeWords(purpose)
    // A fresh nonce for every job: another take is never deduped with the one running (ui-behaviour 4.3).
    const nonce = ulid()
    // Auto (features/claude-layer.clan item 13): with no pick, on an Auto op the agency runs Claude for, Dex picks the
    // model. The person's pick always wins (it goes as modelChoice, never with autoModel); the relay has the last say.
    const auto = !modelChoice && autoEligible(op, input) && this.ui.get().me?.allow?.claude !== false
    const request: JobRequest = {
      contractVersion: CONTRACT_VERSION, jobId, op, projectId: d.project.id, nonce, purpose: words, node, parentIds, input,
      ...(modelChoice ? { modelChoice } : {}),
      ...(auto ? { autoModel: true } : {}),
      ...(extras.quality && (op === 'clip' || op === 'clip_edit') ? { quality: extras.quality } : {}),
      ...(extras.promoteFrom && (op === 'clip' || op === 'clip_edit') ? { promoteFrom: extras.promoteFrom } : {}),
      ...(extras.remakeWith && (op === 'clip' || op === 'clip_patch' || op === 'clip_edit') ? { remakeWith: extras.remakeWith } : {}),
    }
    const hashes = new Set<string>()
    collectHashes(input, hashes)
    const me = this.ui.get().me
    const entry: DocJob = {
      id: jobId,
      v: 1,
      field_v: {},
      op,
      state: 'queued',
      node,
      purpose: words,
      started_by: this.person(),
      tenant_id: me?.tenant.id ?? LOCAL_TENANT,
      nonce,
      crew: crewFor(op) as CrewId,
      parent_ids: parentIds,
      input_hashes: [...hashes],
      created_at: new Date().toISOString(),
    }
    const rows = [...purposeInputs(purpose), ...inputRows(input), ...briefed.rows, ...contexted.rows].slice(0, 32)
    if (rows.length) entry.inputs = rows
    if (input.text) entry.text = input.text
    if (input.chips?.length) entry.chips = input.chips
    if (input.region) entry.region = input.region as Region
    this.ui.update((u) => {
      u.jobs[jobId] = { ...extras.local, request }
    })
    void systemUpdate(this.doc, (x) => {
      x.jobs[jobId] = entry
    }, `submit ${op}`)
    this.live.set(jobId, { state: 'queued' })
    this.emit()
    // The beta's record: what was asked, once; then only the job's state changes (never a poll).
    record('job-submit', op, {
      jobId, for: purpose.for, pick: modelChoice ? `${modelChoice.provider}:${modelChoice.model}` : undefined,
      parents: parentIds.length, inputs: [...hashes], text: input.text, chips: input.chips, region: input.region,
    })
    jobState(jobId, 'queued', { op })
    // Durable before it is paid for (re-test N1, 2026-11-18): the stores write on a 250 ms debounce, and a
    // reload 0.7 s after a Fill lost job_01M7PW4R0B9WS5SRBNSASF7RMA: paid at the relay, never in the document.
    // Everything written so far (this job, and the row or placeholder the caller put in first) lands now.
    await this.durable()
    // A job sent is a save moment (UAT 2026-12-12, #53: the Storyboard node Plan shots made was lost with the tab closed while
    // the Director agent planned): the session posts the server copy soon, the node and this job in it.
    try { this.onSubmitted?.(jobId) } catch (e) { console.warn('could not ask for a save', e) }
    await this.send(request)
    return jobId
  }

  /** Called once a job is written down, before it is sent (projects/session.ts: a save moment). */
  onSubmitted?: (jobId: string) => void

  /** Write the document and the UI state now. A store that refuses never stops the send: the person asked. */
  private async durable() {
    const keep = async (store: { flush(): Promise<void> }) => {
      try {
        await store.flush()
      } catch (e) {
        console.warn('could not keep the job before sending it', e)
      }
    }
    await Promise.all([keep(this.ui), keep(this.doc)])
  }

  /** How many of this person's jobs the relay runs at once (config inFlightPerParticipant; the session sets it). */
  inFlightLimit: () => number = () => Infinity
  /** The config's flags as the app reads them now (the session sets it; absent: every flag off). The jobs read a flag
   *  through it where no config is passed (features/pt-storyboard-continuity.clan, flags.storyboardContinuity). */
  flags: () => Partial<Flags> = () => ({})
  /** Jobs the relay holds a place for now (queued or running there), by id. */
  private readonly atRelay = new Set<string>()
  /** Requests waiting in this browser for a place, oldest first: never sent past the limit (it was a 429). */
  private held: JobRequest[] = []
  /** Free jobs (a Make all sizes crop): they take no place at the relay (relay free_resize). */
  private readonly free = new Set<string>()

  /** Keep the count of places the relay holds for this person, and send what waits when one frees. */
  private track(jobId: string, relayState: JobState | null) {
    const holds = relayState !== null && !this.free.has(jobId) && ['queued', 'submitting', 'submitted', 'fetching', 'validating'].includes(relayState)
    if (holds) this.atRelay.add(jobId)
    else this.atRelay.delete(jobId)
    while (this.held.length && this.atRelay.size < this.inFlightLimit() && !this.stopped) {
      const next = this.held.shift()!
      void this.send(next)
    }
  }

  private async send(request: JobRequest) {
    // A free crop (Make all sizes) holds no place at the relay: it is never held back here.
    const free = isFreeRequest(request)
    if (free) this.free.add(request.jobId)
    if (!free && !this.atRelay.has(request.jobId) && this.atRelay.size >= this.inFlightLimit()) {
      // Wait here, "In the queue", until one of this person's jobs at the relay finishes.
      if (!this.held.some((r) => r.jobId === request.jobId)) this.held.push(request)
      this.live.set(request.jobId, { state: 'queued' })
      this.emit()
      return
    }
    if (!free) this.atRelay.add(request.jobId)
    try {
      const job = await this.relay.createJob(request)
      if (this.stopped) return
      this.apply(job)
    } catch (e) {
      const err = asContractError(e)
      this.atRelay.delete(request.jobId)
      // Too many of this person's jobs are running (relay inFlightPerParticipant). The relay did not
      // record this one, so wait for a free slot and send the same request again (idempotent jobId).
      if (err.code === 'queue_full' && err.retryable) {
        if (this.live.get(request.jobId)?.state === 'cancelled') return
        this.live.set(request.jobId, { state: 'queued' })
        this.emit()
        const t = setTimeout(() => { this.timers.delete(request.jobId); void this.send(request) }, Math.max(1, err.retryAfterS ?? 4) * 1000)
        this.timers.set(request.jobId, t)
        return
      }
      // The answer was lost, not refused (features/video-stage-findings.clan): the relay may be making
      // it already, so failing it here let Retry pay twice. Stay queued and ask; a 404 sends the same
      // request again (poll), and the same jobId never pays twice.
      if (answerLost(e) && this.live.get(request.jobId)?.state !== 'cancelled') {
        this.live.set(request.jobId, { state: 'queued' })
        this.emit()
        this.schedule(request.jobId, 3)
        return
      }
      this.fail(request.jobId, err)
    }
  }

  /** Re-run a failed job as a new job (same input, new id and nonce: the old id would return the same failure).
   *  `modelChoice`: run it on another model this time (null: the routed default); left out, the same pick.
   *  null when this browser does not hold the job's request (another browser started it). */
  async retry(jobId: string, modelChoice?: ModelChoice | null): Promise<string | null> {
    const j = this.doc.get().jobs[jobId]
    const purpose = j && purposeOf(j)
    const local = this.ui.get().jobs[jobId] as JobLocal | undefined
    if (!j || !purpose || !local?.request) return null
    const { request } = local
    const newJobId = newId('job')
    this.ui.update((u) => {
      const c = u.jobs[jobId]
      if (c) {
        c.dismissed = true
        c.retriedAs = newJobId
      }
    })
    const pick = modelChoice === undefined ? request.modelChoice : modelChoice ?? undefined
    record('job-action', modelChoice === undefined ? 'retry' : 'other-model', {
      jobId, newJobId, pick: pick ? `${pick.provider}:${pick.model}` : undefined,
    })
    const keep: SubmitExtras['local'] = {
      ...(local.followRun ? { followRun: local.followRun } : {}),
      ...(local.clipAfter ? { clipAfter: local.clipAfter } : {}),
      ...(local.fixModelChoice ? { fixModelChoice: local.fixModelChoice } : {}),
      ...(local.fixQuality ? { fixQuality: local.fixQuality } : {}),
    }
    await this.submit(request.op, request.input, request.parentIds, purpose, newJobId, pick, {
      local: keep, node: j.node, ...(request.quality ? { quality: request.quality } : {}), ...(request.promoteFrom ? { promoteFrom: request.promoteFrom } : {}),
    })
    return newJobId
  }

  async cancel(jobId: string) {
    record('job-action', 'cancel', { jobId })
    // Its result is already downloading: it lands as it is (a cancel then landed it twice, 2026-10-09).
    if (this.completing.has(jobId)) return
    this.stopPolling(jobId)
    const waiting = this.held.findIndex((r) => r.jobId === jobId)
    if (waiting >= 0) {
      // Never sent: nothing to stop at the relay.
      this.held.splice(waiting, 1)
      this.patchDocJob(jobId, { state: 'cancelled' })
      this.live.set(jobId, { state: 'cancelled' })
      this.emit()
      return
    }
    try {
      const job = await this.relay.cancelJob(jobId)
      this.apply(job)
    } catch (e) {
      this.patchDocJob(jobId, { state: 'cancelled', error: asContractError(e) })
      this.live.set(jobId, { state: 'cancelled' })
      this.emit()
    }
  }

  dismiss(jobId: string) {
    record('job-action', 'dismiss', { jobId })
    this.ui.update((u) => {
      // A job another browser started has no entry here yet: the dismissal is this browser's alone.
      u.jobs[jobId] = { ...(u.jobs[jobId] ?? {}), dismissed: true } as JobLocal
    })
  }

  async report(jobId: string | undefined, message: string, extra: Partial<LogEntry> = {}) {
    const entry: LogEntry = {
      level: 'report',
      message: message.slice(0, 2000),
      browser: navigator.userAgent.slice(0, 300),
      ...extra,
    }
    if (jobId) {
      entry.jobId = jobId
      const node = this.doc.get().jobs[jobId]?.node
      if (node && !entry.node) entry.node = node
    }
    record('job-action', 'report', { jobId, message: entry.message })
    try {
      await this.relay.log(entry)
      return true
    } catch {
      return false
    }
  }

  /** Placeholders whose job the relay never got and this document never recorded (adopt). */
  private readonly unstarted = new Set<string>()

  /** A placeholder that never started: nothing is making it, so its card offers to make it or remove it. */
  isUnstarted(jobId: string): boolean {
    return this.unstarted.has(jobId)
  }

  /**
   * A job the canvas placed but this document never recorded: the page closed between placing it and
   * writing it down (2026-10-15, Make the other views: the side and back stayed blank for good). The
   * relay is asked. A job it has is written into the document and followed like any other, so it lands
   * (it may already be paid for); one it never got is unstarted. `parentIds`: what the placeholder was made from.
   */
  async adopt(jobId: string, parentIds: string[]): Promise<'known' | 'adopted' | 'unstarted' | 'unknown'> {
    if (this.doc.get().jobs[jobId] || this.live.has(jobId)) return 'known'
    let job: Job
    try {
      job = await this.relay.getJob(jobId)
    } catch (e) {
      if (!(e instanceof RelayError && e.status === 404)) return 'unknown' // offline or signed out: asked again next time
      this.unstarted.add(jobId)
      this.emit()
      return 'unstarted'
    }
    if (this.stopped || this.doc.get().jobs[jobId]) return 'unknown'
    if (!(await this.writeBack(job, parentIds, false))) return 'unknown'
    this.apply(job)
    return 'adopted'
  }

  /**
   * Write a job of this project the document has no record of back into it, from what the relay keeps of its
   * request (project, purpose, node), so it lands like any other. False for another project's job, or (with
   * `placeable`) one this build cannot place (no purpose it knows): nothing is written.
   */
  private async writeBack(job: Job, parentIds: string[], placeable: boolean): Promise<boolean> {
    const jobId = job.jobId
    if (job.projectId !== this.doc.get().project.id) return false
    normalisePromptVersion(job)
    const me = this.ui.get().me
    const entry: DocJob = {
      id: jobId, v: 1, field_v: {}, op: job.op, state: 'queued', node: job.node, ...(job.purpose ? { purpose: job.purpose } : {}),
      started_by: job.startedBy ?? this.person(), tenant_id: job.tenantId ?? me?.tenant.id ?? LOCAL_TENANT,
      nonce: job.nonce ?? ulid(), crew: job.crew ?? (crewFor(job.op) as CrewId),
      parent_ids: parentIds, input_hashes: job.inputHashes ?? [], created_at: job.createdAt || new Date().toISOString(),
    }
    if (placeable && !purposeOf(entry)) return false
    await systemUpdate(this.doc, (d) => {
      if (!d.jobs[jobId]) d.jobs[jobId] = entry
    }, `adopt ${job.op}`)
    return !!this.doc.get().jobs[jobId]
  }

  /** Pick up every job that was still moving when the page was last open. */
  resume() {
    for (const j of jobsList(this.doc.get())) {
      if (isActive(j.state)) {
        this.live.set(j.id, { state: j.state })
        if (j.state !== 'needs_input' && j.state !== 'uncertain') this.atRelay.add(j.id)
        if (j.state !== 'uncertain') this.schedule(j.id, 0.2) // the relay never moves an uncertain job
      }
    }
    this.emit()
  }

  // ── a job that asks ──

  /**
   * Answer the question a job stopped at (ui-behaviour 3.17): POST /jobs/{id}/answer, and the job goes on
   * under the same id. The answer is the person's decision ("answer …"), never an undo step. When someone
   * answered first, their answer is written instead and returned as `conflict`.
   */
  async answer(jobId: string, choice: AnswerChoice): Promise<{ ok: true } | { conflict: AnswerConflict }> {
    const ask = askOf(this.doc.get(), jobId)
    if (!ask) throw new Error('This job is not asking anything.')
    const body: JobAnswer = { contractVersion: CONTRACT_VERSION, questionId: ask.question.id, ...('optionId' in choice ? { optionId: choice.optionId } : { text: choice.text }) }
    record('job-action', 'answer', { jobId })
    const r = await this.relay.answerJob(jobId, body)
    if ('conflict' in r) {
      const won = r.conflict
      await this.doc.change((d) => {
        const a = d.asks[ask.id]
        if (!a || a.answers.some((x) => x.by === won.answeredBy)) return
        a.answers = [...a.answers, { ...answerRow(won.answer), by: won.answeredBy, at: new Date().toISOString() } as AskAnswer]
        a.state = 'answered'
      }, { action: 'sync', quiet: true, undo: false })
      this.schedule(jobId, 0.2)
      return { conflict: won }
    }
    await this.doc.change((d) => {
      const a = d.asks[ask.id]
      if (!a) return
      a.answers = [...a.answers, { ...answerRow(choice), by: this.person(), at: new Date().toISOString() } as AskAnswer]
      a.state = 'answered'
    }, { action: `answer ${ask.question.text}`.slice(0, 300), undo: false, ...this.citing(jobId) })
    this.apply(r.job)
    return { ok: true }
  }

  /**
   * Change an answer (ui-behaviour 3.17): a NEW job of the same op, for the same node and purpose, carrying
   * the new answer (input.answer) with the asking job as its parent. The answer joins the ask's answers as
   * the person's decision ("change_answer …"), never an undo step. Resolves the new job's id.
   */
  async change(jobId: string, choice: AnswerChoice): Promise<string> {
    const d = this.doc.get()
    const j = d.jobs[jobId]
    const ask = askOf(d, jobId)
    if (!j || !ask) throw new Error('This job is not asking anything.')
    const purpose = purposeOf(j) ?? { for: 'canvas' as const }
    const local = this.ui.get().jobs[jobId] as JobLocal | undefined
    const answer: JobAnswer = { contractVersion: CONTRACT_VERSION, questionId: ask.question.id, ...('optionId' in choice ? { optionId: choice.optionId } : { text: choice.text }) }
    const input: JobInput = { ...(local?.request?.input ?? {}), answer }
    if (!input.text && j.text) input.text = j.text
    record('job-action', 'change-answer', { jobId })
    const newJobId = await this.submit(j.op, input, [jobId], purpose, undefined, local?.request?.modelChoice, {
      node: j.node, local: local?.followRun ? { followRun: local.followRun } : undefined,
      ...(local?.request?.quality ? { quality: local.request.quality } : {}),
    })
    await this.doc.change((x) => {
      const a = x.asks[ask.id]
      if (!a) return
      a.answers = [...a.answers, { ...answerRow(choice), by: this.person(), at: new Date().toISOString() } as AskAnswer].slice(-16)
    }, { action: `change_answer ${ask.question.text}`.slice(0, 300), undo: false, ...this.citing(jobId) })
    return newJobId
  }

  private citing(jobId: string): { cites?: string[] } {
    const docId = this.doc.documentId?.()
    return docId ? { cites: [`${docId}#jobs[${jobId}]`] } : {}
  }

  /** The question a polled job asks, as the document's ask (once); and an answer someone gave elsewhere. */
  private noteAsk(job: Job) {
    const q = job.question
    if (!q) return
    void systemUpdate(this.doc, (d) => {
      const j = d.jobs[job.jobId]
      if (!j) return
      let ask = d.asks[q.id]
      if (!ask) {
        ask = { id: q.id, v: 1, field_v: {}, question: q, node: job.node ?? j.node, job_id: job.jobId, crew: (job.crew ?? j.crew) as CrewId, state: 'open', answers: [] }
        d.asks[q.id] = ask
      }
      if (j.ask_id !== q.id) j.ask_id = q.id
      if (job.answer && job.answeredBy && ask.state === 'open') {
        ask.answers = [...ask.answers, { ...answerRow(job.answer), by: job.answeredBy, at: job.updatedAt || new Date().toISOString() } as AskAnswer]
        ask.state = 'answered'
      }
    }, 'sync')
  }

  // ── polling ──

  private schedule(jobId: string, seconds: number) {
    this.stopPolling(jobId)
    if (this.stopped) return
    this.timers.set(jobId, setTimeout(() => void this.poll(jobId), Math.max(0.2, seconds) * 1000))
  }

  private stopPolling(jobId: string) {
    const t = this.timers.get(jobId)
    if (t) clearTimeout(t)
    this.timers.delete(jobId)
  }

  /** Ask about every job still moving now, without waiting for its timer (tests drive the mock relay with this). */
  async pollNow() {
    // Only jobs waiting on a poll timer: a job being fetched into the blob store has none and must not complete twice.
    await Promise.all([...this.timers.keys()].map((id) => {
      this.stopPolling(id)
      return this.poll(id)
    }))
  }

  private async poll(jobId: string) {
    this.timers.delete(jobId)
    if (this.stopped) return
    try {
      const job = await this.relay.getJob(jobId)
      if (this.stopped) return
      this.apply(job)
    } catch (e) {
      const err = asContractError(e)
      // The relay never recorded this job: it was refused as queue_full and waits to be sent
      // again, and a reload (resume) polled it first (2026-10-08, Make views on a 2-job limit).
      // Send the request we hold again; the same jobId never pays twice.
      const request = (this.ui.get().jobs[jobId] as JobLocal | undefined)?.request
      if (e instanceof RelayError && e.status === 404 && request && this.live.get(jobId)?.state === 'queued') {
        // A lost answer whose request never got there either: bounded, for a relay that always errors.
        const n = (this.resent.get(jobId) ?? 0) + 1
        this.resent.set(jobId, n)
        if (n <= LOST_RESENDS) return void this.send(request)
        return this.fail(jobId, { code: 'provider_unavailable', message: 'The server did not take this job. Try again.', retryable: true })
      }
      if (e instanceof RelayError && e.status === 404) {
        // The relay had it and no longer does (a local relay restarted): "No such job." with no Retry
        // left it stuck (2026-10-09). Making it again is a new job.
        return this.fail(jobId, { code: 'internal', message: 'The server lost track of this job. Retry makes it again.', retryable: true })
      }
      if (err.code === 'invalid_input') this.fail(jobId, err)
      else if (err.code === 'unauthorised') this.schedule(jobId, 10) // signed out: resume once signed in again
      else this.schedule(jobId, 5) // network blip: keep trying, the ledger has the job
    }
  }

  private fail(jobId: string, errorIn: ContractError) {
    const error = plainJobError(errorIn, this.doc.get().jobs[jobId]?.op)
    jobState(jobId, 'failed', { code: error.code, message: error.message, ms: this.ageMs(jobId) })
    this.stopPolling(jobId)
    this.patchDocJob(jobId, { state: 'failed', error })
    this.live.set(jobId, { state: 'failed' })
    this.emit()
    this.track(jobId, null)
  }

  /** How long since the job was asked for, for the record. */
  private ageMs(jobId: string): number | undefined {
    const at = this.doc.get().jobs[jobId]?.created_at
    return at ? Date.now() - Date.parse(at) : undefined
  }

  private patchDocJob(jobId: string, patch: Partial<DocJob>) {
    void systemUpdate(this.doc, (d) => {
      const j = d.jobs[jobId]
      // Only a real change moves updated_at: a poll that learns nothing writes nothing.
      const changed = j && Object.entries(patch).some(([k, v]) => JSON.stringify((j as unknown as Record<string, unknown>)[k]) !== JSON.stringify(v))
      if (j && changed) Object.assign(j, patch, { updated_at: new Date().toISOString() })
    })
  }

  /** Keep where the relay meant to run the job, when it made it elsewhere (Runway, the floor, after its
   *  pick could not), beside the job's request: the card says "Made on Runway: Mock could not". */
  private noteFallback(job: Job) {
    const local = this.ui.get().jobs[job.jobId] as JobLocal | undefined
    if (!local || !job.fallbackFrom) return
    if (local.fallbackFrom?.provider === job.fallbackFrom.provider && local.fallbackReason === job.fallbackReason) return
    this.ui.update((u) => {
      const c = u.jobs[job.jobId]
      if (!c) return
      c.fallbackFrom = { provider: job.fallbackFrom!.provider, model: job.fallbackFrom!.model }
      if (job.fallbackReason) c.fallbackReason = job.fallbackReason
    })
  }

  private apply(job: Job) {
    if (this.completing.has(job.jobId)) return // its outputs are downloading: that lands it
    normalisePromptVersion(job)
    const done = job.state === 'completed'
    const prev = this.doc.get().jobs[job.jobId]
    if (prev && !isActive(prev.state) && prev.state === job.state) return
    this.live.set(job.jobId, { state: done ? 'fetching' : job.state, queuePosition: job.queuePosition, ...(job.progress && !done ? { progress: job.progress } : {}) })
    jobState(job.jobId, done ? 'fetching' : job.state, {
      op: job.op, provider: job.provider, model: job.model, fallbackFrom: job.fallbackFrom?.provider,
      code: job.error?.code, message: job.error?.message, ms: this.ageMs(job.jobId),
    })
    const patch: Partial<DocJob> = { state: done ? 'fetching' : job.state, cost: job.cost }
    if (job.provider) patch.provider = job.provider
    if (job.model) patch.model = job.model
    // The relay ran it on Auto: the job's model line says "Auto · <model>" (kept in this browser; not a document field).
    if (job.autoModel && !(this.ui.get().jobs[job.jobId] as JobLocal | undefined)?.autoModel) {
      this.ui.update((u) => { const c = u.jobs[job.jobId]; if (c) c.autoModel = true })
    }
    if (job.requestId) patch.remote_id = job.requestId
    if (job.director) {
      patch.director = agentForDocument(job.director)
      const cards = job.director.cards
      const local = this.ui.get().jobs[job.jobId] as JobLocal | undefined
      if (cards?.length && local && !local.cards) {
        this.ui.update((u) => { const c = u.jobs[job.jobId]; if (c) c.cards = cards })
      }
    }
    if (job.error) patch.error = plainJobError(job.error, job.op)
    this.patchDocJob(job.jobId, patch)
    if (job.state === 'failed' || job.state === 'cancelled') this.ack(job.jobId)
    // The Review flags against a linked brief: Jude's checks, never a block (features/brief-node.clan).
    if (done && flagsOf(job).length) void recordBriefFlags(this.doc, job).catch((e) => console.warn('could not record the brief flags', e))
    this.noteAsk(job)
    this.noteFallback(job)
    this.emit()
    this.track(job.jobId, job.state)
    if (done) void this.complete(job)
    // Waiting on a question: keep asking, someone else may answer it (ui-behaviour 5.2).
    else if (job.state === 'needs_input') this.schedule(job.jobId, ASK_POLL_S)
    // Uncertain is final at the relay (it never sends it again): asking every 2 s for ever changed
    // nothing (2026-10-09). The card waits for the participant: Stop waiting, or Try again.
    else if (isActive(job.state) && job.state !== 'uncertain') this.schedule(job.jobId, job.nextPollS ?? 2)
  }

  /** Download a finished job's outputs into the blob store. A blip does not fail the job (Retry then paid
   *  for a new clip, 2026-10-09): it is tried again after FETCH_BACKOFF_S, then the job stays "fetching" and
   *  is asked about every FETCH_AGAIN_S, which downloads it again; a reload does the same (resume). */
  private async download(job: Job): Promise<DocAsset[] | null> {
    for (let attempt = 0; ; attempt++) {
      try {
        const assets: DocAsset[] = []
        for (const o of job.outputs ?? []) {
          const blob = await this.relay.fetchOutput(o)
          await putBlobAs(o.sha256, blob)
          const a: DocAsset = {
            sha256: o.sha256,
            kind: o.mime.startsWith('video/') ? 'video' : 'image',
            mime: o.mime as Mime,
            origin: job.kind === 'mock' ? 'mock' : 'generated',
            job_id: job.jobId,
          }
          if (job.kind !== 'mock') a.rights = 'generated' // made for the agency (features/prod-assets-route.clan)
          if (o.bytes) a.bytes = o.bytes
          if (o.w) a.w = o.w
          if (o.h) a.h = o.h
          if (o.durationS) a.duration_s = o.durationS
          assets.push(a)
        }
        return assets
      } catch {
        if (this.stopped) return null
        if (attempt >= FETCH_BACKOFF_S.length) {
          this.live.set(job.jobId, { state: 'fetching', note: 'Could not download it yet; trying again.' })
          this.emit()
          return null
        }
        await sleep(FETCH_BACKOFF_S[attempt])
        if (this.stopped) return null
      }
    }
  }

  /** Tell the host this job is landed, so its inbox never offers it again. Best effort: a missed ack only means the
   *  next open offers it once more, and landing is idempotent by job id. */
  private ack(jobId: string) {
    void this.relay.ackJob?.(jobId).catch(() => {})
  }

  /**
   * Land what finished while this project was closed (features/production-jobs-via-host.clan): each outcome the host
   * kept in the project's inbox goes through the same landing as a job this tab polled (`apply`), then is acknowledged
   * when it is in the document. Run on open and when the host says one is waiting. Idempotent: a job already landed,
   * or one this document never had, is only acknowledged.
   */
  async landInbox(): Promise<number> {
    if (this.stopped || !this.relay.inbox) return 0
    let entries: Awaited<ReturnType<NonNullable<Relay['inbox']>>>
    try {
      entries = await this.relay.inbox()
    } catch {
      return 0 // the next open (or the next event) tries again
    }
    let landed = 0
    for (const e of entries) {
      if (this.stopped) break
      let mine = this.doc.get().jobs[e.job]
      // A job of this project the copy opened here never recorded (the tab closed before the library's copy was
      // next saved: UAT 2026-11-26, a paid take lost): written back from its outcome, which keeps the request's
      // project, purpose and node, and landed. Another project's, or one this build cannot place, is left alone.
      const ours = e.outcome?.jobId === e.job && e.outcome.projectId === this.doc.get().project.id
      if (!mine && ours && (await this.writeBack(e.outcome, [], true))) mine = this.doc.get().jobs[e.job]
      if (this.stopped) break
      if (!mine && ours) {
        // This project's, but nothing here can place it: kept in the inbox (never acknowledged away, it is paid for).
        console.warn(`a finished job of this project could not be placed: ${e.job}`)
        continue
      }
      if (!mine || !isActive(mine.state)) {
        this.ack(e.job) // not this document's, or landed before
        continue
      }
      this.stopPolling(e.job)
      this.apply(e.outcome)
      landed++
    }
    return landed
  }

  private async complete(job: Job) {
    if (this.completing.has(job.jobId)) return
    this.completing.add(job.jobId)
    let assets: DocAsset[] | null
    try {
      assets = await this.download(job)
    } finally {
      this.completing.delete(job.jobId)
    }
    if (!assets) {
      if (!this.stopped) this.schedule(job.jobId, FETCH_AGAIN_S) // still "fetching": the next poll downloads it again
      return
    }
    try {
      // Closed while its outputs came in: the bytes are kept (shared blobs), the job stays "fetching"
      // in its own document and lands when that project is opened again.
      if (this.stopped) return
      await systemUpdate(this.doc, (d) => {
        for (const a of assets) if (!d.assets[a.sha256]) d.assets[a.sha256] = a
        const j = d.jobs[job.jobId]
        if (j) {
          j.state = 'completed'
          j.outputs = (job.outputs ?? []).map((o) => o.sha256)
          j.updated_at = new Date().toISOString()
        }
      }, `complete ${job.op}`)
      void ensureVideoPosters(this.doc)
      this.ack(job.jobId)
      if (job.unchanged) this.ui.update((u) => { u.jobs[job.jobId] = { ...u.jobs[job.jobId], unchanged: true } })
      this.live.set(job.jobId, { state: 'completed' })
      jobState(job.jobId, 'completed', { op: job.op, provider: job.provider, model: job.model, outputs: assets.map((a) => a.sha256), ms: this.ageMs(job.jobId) })
      this.emit()
      const ctx = this.ctx(job.jobId)
      if (!ctx) return
      const handler = this.handlers.get(ctx.for)
      if (handler) handler(job, ctx)
      else this.waiting.set(ctx.for, [...(this.waiting.get(ctx.for) ?? []), { job, ctx }])
    } catch (e) {
      this.fail(job.jobId, asContractError(e))
    }
  }
}

/** Prompt files renamed without changing their content. A .clan made before the promptVersion
 *  pattern was loosened refuses dotted names, and a job directed under the old name would be
 *  refused on every save (2026-10-07: "director.v2.1" looped as "1 queued"). Same prompt, new name. */
const PROMPT_RENAMES: Record<string, string> = { 'director.v2.1': 'director.v3' }

/** The director block as the document keeps it (jobs[].director): without `cards`. The cards go to
 *  the landing's rationale instead (JobLocal.cards, clan-store jobRationale). */
export function agentForDocument(block: AgentBlock): AgentBlock {
  if (!('cards' in block)) return block
  const { cards: _cards, ...rest } = block
  return rest
}

export function normalisePromptVersion(job: Job): void {
  const v = job.director?.promptVersion
  if (job.director && v && PROMPT_RENAMES[v]) job.director = { ...job.director, promptVersion: PROMPT_RENAMES[v] }
}
