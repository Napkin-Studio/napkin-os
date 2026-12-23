// The in-browser mock relay: used whenever VITE_RELAY_URL is not set, so the
// whole UI runs with `npm run dev` and no backend. It follows the relay
// contract: idempotent on jobId, fake queue positions, about 2 s per image,
// every output `kind: "mock"`. Images come back as the input stamped "MOCK";
// clips are short canvas recordings.
//
// Test hooks, typed into any text box that goes with a job:
//   #fail      → the job fails with provider_failed (retryable)
//   #moderate  → the job fails with moderated (not retryable)
//   [ask]      → the job stops at needs_input with a nudge question (two options, one recommended);
//                POST /jobs/{id}/answer resumes it, and a second answer is 409 AnswerConflict (in a write,
//                the item's lines say it, as the relay's passthrough reads them)
//
// Contract 3 (features/contract-v3.clan): a request of any other contractVersion is refused, the Job
// names its project, tenant, starter, crew, node, nonce and purpose, a shot list is PlannedShot[], and
// the stitch leaves out clips marked endCard (it adds its own end card).

import { crewFor, newUlidId } from '../../../clan-store/src'
import type {
  Answer, AnswerConflict, AssetRef, CameraMovement, CameraSize, Config, ContractError, CrewId, InputMime, Job, JobAnswer, JobRequest,
  Continuity, DocumentExcerpt, EditPlan, MediaRead, JobShot, JobState, Key, LibraryEntry, LibraryIndex, LibraryPublish, LogEntry, Me, Output, PlannedShot, Question, Write,
} from '../contracts/types'
import { looksIn } from '../jobs/looks'
import type { CheckInput, JobInput, PictureCheck, StoryboardCheck, StoryboardCheckInput } from '../contracts/types'
import { mockWrites } from './mockWrite'
import { mockSetPlan } from './mockSet'
import { AGENCY_SHELF } from '../contracts/types'
import { quotaClassOf, SPEND_POLICY } from '../contracts/load'
import { getBlob, putBlob } from '../lib/blobs'
import { resolveQuality, sizeLabel } from '../capabilities'
import { hexOf } from '../lib/hash'
import { countFits, countRefusal } from '../lib/shots'
import { mockFrameEdit, mockRecasts, recastQuestion } from '../jobs/frameWords'
import type { DelayerResult, LayerKind, LayerRead } from '../layers/types'
import { lineCapMin, smallOnSize, type MasterStack } from '../campaign/relayout'
import probeB from '../../../contracts/examples/delayer-result.probe-b.json'
import delayerJob from '../../../contracts/examples/job.delayer.json'
import type { AnswerResult, Relay, UploadResult } from './types'
import { RelayError } from './types'

export interface RenderedOutput {
  blob: Blob
  mime: string
  w?: number
  h?: number
  durationS?: number
  /** The size Runway would have rendered before the relay's crop (frame-aspect): metadata only, no crop here. */
  croppedFrom?: { w: number; h: number }
}

/** Makes the mock's pictures and clips. The browser one draws on a canvas; tests pass a stub. */
export interface MockRenderer {
  render(req: JobRequest, input: (sha: string) => Promise<Blob | undefined>): Promise<RenderedOutput[]>
  /** A split's layer drawn at its own pixel size (features/delayering.clan): the background opaque, the rest transparent
   *  round a shape. Absent (tests): a placeholder blob, the probe's sizes kept. */
  layer?(px: { w: number; h: number }, kind: LayerKind, name: string, z: number): Promise<Blob>
  /** A picture's pixel size, for a split's boxes. Absent or unreadable: the probe's 1080x1350. */
  size?(blob: Blob): Promise<{ w: number; h: number } | null>
}

export interface MockOptions {
  renderer: MockRenderer
  now?: () => number
  /** Base delay per job in ms (images); video ops take a bit longer. */
  delayMs?: number
  /** Persist the ledger so a reload mid-job resumes (localStorage, wrapped). */
  persistKey?: string | null
  putOutput?: (blob: Blob) => Promise<string>
  getInput?: (sha: string) => Promise<Blob | undefined>
  /** Answer write with 422 capability_missing, as a relay without Skye does. */
  writeOff?: boolean
  /** A picture check's answer (features/pt-producer.clan; relay picture_check.v1). Absent, or undefined for a check: it
   *  passes. Tests script fix and unverifiable with it. */
  check?: (check: CheckInput, req: JobRequest) => PictureCheck | undefined
  /** A storyboard check's answer (features/pt-storyboard-continuity.clan). Absent, or undefined: it passes. */
  storyboardCheck?: (check: StoryboardCheckInput, req: JobRequest) => StoryboardCheck | undefined
  /** A shot list as the director answers it, changed by the test (features/pt-storyboard-continuity.clan: staging,
   *  continues_from, needs_views). Absent: the mock's own plan. */
  shotList?: (shots: PlannedShot[], req: JobRequest) => PlannedShot[]
}

interface LedgerItem {
  req: JobRequest
  createdAt: number
  startPos: number
  cancelledAt?: number
  /** [ask]: the question the job stopped at, and the answer that let it go on. */
  question?: Question
  answer?: Answer
  answeredBy?: string
  answeredAt?: number
  done?: {
    state: JobState; outputs?: Output[]; shots?: PlannedShot[]; writes?: Write[]; error?: ContractError; at: number; handoff?: Job['handoff']; sizePlan?: Job['sizePlan']; resize?: Job['resize']; setPlan?: Job['setPlan']
    /** features/claude-layer.clan: a shot list's continuity sheet, an edit plan, a document's excerpt. */
    continuity?: Continuity; editPlan?: EditPlan; excerpt?: DocumentExcerpt
    /** features/pt-media-inputs.clan: a media file's read (no stills here: the mock has no ffmpeg). */
    media?: MediaRead
    /** features/delayering.clan: a split's layers, and after the read step their names. */
    layers?: DelayerResult
    /** features/pt-producer.clan: a picture check's answer. */
    check?: PictureCheck | StoryboardCheck
  }
}

const MOCK_HOST = 'https://mock.napkin.invalid'

/** The words the mock's question is asked about. */
const ASK = /\[ask\]/i

/** The value a frame_edit's answer chose (its options' ids are their values: camera, local, both). */
function frameAnswer(item: LedgerItem): string | undefined {
  const fromChange = item.req.input.answer?.optionId
  return item.answer?.option_id ?? fromChange
}

/** What the contract-3 relay says to a request of another contract. */
export const OTHER_CONTRACT = 'This build reads contract 3; reload the page.'

function collectHashes(v: unknown, out: Set<string>) {
  if (typeof v === 'string') {
    if (/^sha256:[0-9a-f]{64}$/.test(v)) out.add(v)
  } else if (Array.isArray(v)) {
    for (const x of v) collectHashes(x, out)
  } else if (v && typeof v === 'object') {
    for (const x of Object.values(v)) collectHashes(x, out)
  }
}

const SIZES: CameraSize[] = ['wide', 'medium', 'close', 'medium', 'insert', 'close']
const MOVES: CameraMovement[] = ['track', 'push_in', 'static', 'orbit', 'pan', 'pull_out']

/** A shot already there, as the request sends it (JobShot): its id and words, and what a re-plan keeps. */
export type ExistingShot = Pick<JobShot, 'id' | 'action'> & Partial<Pick<JobShot, 'kind' | 'camera' | 'refs'>>

const HEADING = /^(INT|EXT|INT\/EXT|I\/E)[. ]/i
const CLAUSE = /,\s+|\s+(?:and|then)\s+/g
const norm = (t: string) => t.toLowerCase().split(/\s+/).filter(Boolean).join(' ').replace(/[.!?\s]+$/, '')
const sentencesOf = (line: string) => line.split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter((x) => x.replace(/[.!?\s]/g, ''))

/** A sentence in two at the clause boundary nearest its middle, or undefined. */
function splitClause(text: string): [string, string] | undefined {
  const cuts = [...text.matchAll(CLAUSE)].filter((m) => m.index! > 0 && m.index! + m[0].length < text.length)
  if (!cuts.length) return undefined
  const m = cuts.reduce((a, b) => (Math.abs(b.index! - text.length / 2) < Math.abs(a.index! - text.length / 2) ? b : a))
  const a = text.slice(0, m.index).trim()
  const b = text.slice(m.index! + m[0].length).trim()
  return a && b ? [a, b[0].toUpperCase() + b.slice(1)] : undefined
}

/**
 * What a plan is made of (the same rule as the passthrough director, relay/director/base.py plan_pieces):
 * the shots already there that keep their id, with their words (a script line, or a sentence, that is a
 * shot's action keeps that shot, in its order; a shot with no words takes the next new sentence), and the
 * new shots' words after them, each sentence used once. Fewer sentences than shots make fewer shots (a
 * sentence splits at a clause only to reach the fewest shots the length needs, 10 s each at most); more
 * sentences than shots share them.
 */
export function planPieces(script: string, existing: ExistingShot[], targetS: number): {
  kept: { shot: ExistingShot; action: string }[]
  pieces: { text: string; heading?: string }[]
} {
  const used = new Set<number>()
  const find = (words: string) => existing.findIndex((s, k) => !used.has(k) && !!s.id && !!norm(s.action ?? '') && norm(s.action ?? '') === norm(words))
  let pieces: { text: string; heading?: string }[] = []
  let heading: string | undefined
  for (const line of script.split('\n').map((l) => l.trim()).filter(Boolean)) {
    // A scene heading line (INT. … / EXT. …) is where, not a moment: the shots after it are in that scene.
    if (HEADING.test(line)) {
      heading = line.slice(0, 200)
      continue
    }
    for (const words of find(line) >= 0 ? [line] : sentencesOf(line)) {
      const k = find(words)
      if (k >= 0) used.add(k)
      else pieces.push({ text: words, ...(heading ? { heading } : {}) })
    }
  }
  const kept: { shot: ExistingShot; action: string }[] = []
  existing.forEach((s, k) => {
    if (used.has(k)) kept.push({ shot: s, action: s.action })
    else if (s.id && !(s.action ?? '').trim() && pieces.length) kept.push({ shot: s, action: pieces.shift()!.text }) // a shot with no words takes the next new words
  })
  const fewest = Math.max(2, Math.ceil(targetS / 10))
  const most = Math.max(fewest, Math.ceil(targetS / 5))
  while (pieces.length && kept.length + pieces.length < fewest) {
    const i = pieces.reduce((best, p, j) => (p.text.length > pieces[best].text.length ? j : best), 0)
    const cut = splitClause(pieces[i].text)
    if (!cut) break
    pieces.splice(i, 1, { ...pieces[i], text: cut[0] }, { ...pieces[i], text: cut[1] })
  }
  const slots = pieces.length ? Math.max(1, most - kept.length) : 0
  if (pieces.length > slots) {
    const size = Math.floor(pieces.length / slots)
    const rest = pieces.length % slots
    const grouped: typeof pieces = []
    let at = 0
    for (let g = 0; g < slots; g++) {
      const part = pieces.slice(at, at + size + (g < rest ? 1 : 0))
      at += part.length
      grouped.push({ text: part.map((p) => p.text).join(' '), ...(part[0].heading ? { heading: part[0].heading } : {}) })
    }
    pieces = grouped
  }
  return { kept, pieces }
}

/** The mock director: each sentence of the script once (planPieces), seconds summing to the target; each
 * new shot shows every character it was given, by its bare key when it has a front (the real director
 * picks a variant only when the moment needs one). A re-plan (`existing`, the shots the request sent)
 * keeps the shots whose words are still in the script, by id and camera, so the web merges by id; the
 * new words come after them. */
export function mockShotList(script: string, targetS: number, names: string[] = [], existing: ExistingShot[] = [], count?: number): PlannedShot[] {
  const keys = names.filter((n) => n.endsWith('_front')).map((n) => n.split('_')[0])
  names = [...keys, ...names.filter((n) => !keys.includes(n.split('_')[0]))]
  let { kept, pieces } = planPieces(script, existing, targetS)
  if (!kept.length && !pieces.length) pieces.push({ text: 'Our hero looks at the camera.' })
  if (count) ({ kept, pieces } = toCount(kept, pieces, count))
  const n = Math.min(24, kept.length + pieces.length)
  const base = Math.floor(targetS / n)
  const extra = targetS - base * n
  return Array.from({ length: n }, (_, i): PlannedShot => {
    const duration_s = Math.max(1, base + (i < extra ? 1 : 0))
    const k = kept[i]
    const camera = k?.shot.camera ?? { size: SIZES[i % SIZES.length], movement: MOVES[i % MOVES.length] }
    const beats = [{ kind: 'camera' as const, at_s: 0, text: `${(camera.movement ?? 'static').replace('_', ' ')} on a ${camera.size} shot` }]
    if (k) {
      return {
        id: k.shot.id, kind: k.shot.kind ?? 'shot', duration_s, camera, action: k.action.slice(0, 300),
        // A kept shot names who its words show, as the director does on a re-plan (features/pt-producer.clan: a re-plan
        // that named everyone in every shot gave everyone views).
        refs: (k.shot.refs?.length ? k.shot.refs : names.filter((n) => new RegExp(`\\b${n.split('_')[0]}\\b`, 'i').test(k.action))).slice(0, 9), beats,
      }
    }
    const said = pieces[i - kept.length]
    return {
      kind: 'shot',
      ...(said.heading ? { scene_heading: said.heading } : {}),
      duration_s,
      camera,
      action: said.text.slice(0, 300),
      refs: names.slice(0, 9),
      beats,
    }
  })
}

/** An exact number of shots (features/pt-step-controls.clan), as the relay's passthrough plans it: the shots already
 *  there first, then the new words, neighbours sharing a shot when there are too many, the last moment from another
 *  angle when there are too few. */
function toCount<K, P extends { text: string; heading?: string }>(kept: K[], pieces: P[], count: number): { kept: K[]; pieces: P[] } {
  kept = kept.slice(0, count)
  const room = count - kept.length
  if (room <= 0) return { kept, pieces: [] }
  if (!pieces.length) pieces = [{ text: 'Our hero looks at the camera.' } as P]
  if (pieces.length > room) {
    const size = Math.floor(pieces.length / room), extra = pieces.length % room
    const out: P[] = []
    for (let g = 0, at = 0; g < room; g++) {
      const take = pieces.slice(at, at + size + (g < extra ? 1 : 0))
      at += take.length
      out.push({ ...take[0], text: take.map((x) => x.text).join(' ') })
    }
    return { kept, pieces: out }
  }
  const more = Array.from({ length: room - pieces.length }, (_, i) => ({ ...pieces[i % pieces.length], text: `Another angle: ${pieces[i % pieces.length].text}` }))
  return { kept, pieces: [...pieces, ...more] }
}

/** The mock's question: a nudge with two options, the first recommended. Its id is minted here, like the relay's. */
function mockQuestion(): Question {
  return {
    id: newUlidId('q'),
    kind: 'nudge',
    text: 'Open wide on the street, or start close on the hero?',
    why: 'The words could open either way.',
    options: [
      { id: 'wide', label: 'Open wide', detail: 'Set the place first.' },
      { id: 'close', label: 'Start close', detail: 'Lead with the hero.' },
    ],
    allow_text: true,
    recommended_option_id: 'wide',
  }
}

/** The mock's agency: Napkin's own tenant, UUIDv5 of 'napkin:agency:napkin' (as napkin-web's TenantId::of_agency). */
export const MOCK_TENANT = { id: 'f283da90-07cd-59ec-b370-b23704a2bc91', agency: 'napkin' } as const

export class MockRelay implements Relay {
  readonly kind = 'mock' as const
  private readonly ledger = new Map<string, LedgerItem>()
  private readonly running = new Map<string, Promise<void>>()
  private readonly opts: Required<Omit<MockOptions, 'persistKey' | 'check' | 'storyboardCheck' | 'shotList'>> & { persistKey: string | null } & Pick<MockOptions, 'check' | 'storyboardCheck' | 'shotList'>
  private readonly participantId = 'p_mock000'
  private readonly handle = 'guest'

  constructor(opts: MockOptions) {
    this.opts = {
      renderer: opts.renderer,
      now: opts.now ?? (() => Date.now()),
      delayMs: opts.delayMs ?? 2000,
      persistKey: opts.persistKey === undefined ? 'napkin-pt.mock-ledger' : opts.persistKey,
      putOutput: opts.putOutput ?? putBlob,
      getInput: opts.getInput ?? getBlob,
      writeOff: opts.writeOff ?? false,
      ...(opts.check ? { check: opts.check } : {}),
      ...(opts.storyboardCheck ? { storyboardCheck: opts.storyboardCheck } : {}),
      ...(opts.shotList ? { shotList: opts.shotList } : {}),
    }
    this.load()
  }

  private load() {
    if (!this.opts.persistKey) return
    try {
      const raw = localStorage.getItem(this.opts.persistKey)
      if (!raw) return
      const items = JSON.parse(raw) as Record<string, LedgerItem>
      for (const [k, v] of Object.entries(items)) this.ledger.set(k, v)
    } catch { /* no storage; the mock forgets on reload */ }
  }

  private save() {
    if (!this.opts.persistKey) return
    try {
      localStorage.setItem(this.opts.persistKey, JSON.stringify(Object.fromEntries(this.ledger)))
    } catch { /* storage full or blocked */ }
  }

  /** GET /me: always the same local person, in Napkin's own agency; the mock has no sign-in (features/drop-hackathon-extras.clan). */
  async me(): Promise<Me> {
    return {
      participantId: this.participantId,
      handle: this.handle,
      team: MOCK_TENANT.agency,
      workspace: MOCK_TENANT.id,
      tenant: { ...MOCK_TENANT },
      // As the relay answers with no tenant limits set (contracts/spend-policy.json, features/tenant-limits.clan).
      allow: { claude: SPEND_POLICY.allow.claude, makers: [...SPEND_POLICY.allow.makers] },
      quotas: null,
    }
  }

  async upload(blob: Blob, mime: InputMime): Promise<UploadResult> {
    const sha256 = await this.opts.putOutput(blob)
    return { sha256, url: `${MOCK_HOST}/in/${sha256}`, mime, exists: false, bytes: blob.size }
  }

  private delayFor(op: JobRequest['op']): number {
    const d = this.opts.delayMs
    if (op === 'shot_list') return d * 0.75
    if (op === 'clip' || op === 'clip_edit' || op === 'stitch') return d * 1.25
    return d
  }

  async createJob(req: JobRequest): Promise<Job> {
    if (req.contractVersion !== '3') throw new RelayError({ code: 'invalid_input', message: OTHER_CONTRACT, retryable: false }, 400)
    // Skye switched off, as an older relay or an agency whose text may not go to the model answers.
    if (req.op === 'write' && this.opts.writeOff) throw new RelayError({ code: 'capability_missing', message: "The Script agent isn't available here yet.", retryable: false }, 422)
    // A read needs its file, as the relay's create_job refuses one without (features/claude-layer.clan).
    if (req.op === 'read' && !req.input.document && req.input.media?.length !== 1) throw new RelayError({ code: 'invalid_input', message: 'A read needs the file to read.', retryable: false }, 400)
    if (req.op === 'shot_list' && req.input.shotCount) {
      // A count that cannot fit the length is refused before anything runs, as the relay does (relay/shotfit.py).
      const fit = countFits(req.input.shotCount, req.input.targetS ?? 10)
      if (!fit.ok) throw new RelayError({ code: 'invalid_input', message: countRefusal(fit).replace(/^./, (c) => c.toUpperCase()), retryable: false }, 400)
    }
    // A set_plan names its step, its set and the version it was made on (the relay's setplan.check_input).
    if (req.op === 'set_plan' && !req.input.setPlan) throw new RelayError({ code: 'invalid_input', message: 'A set_plan sends the set to plan (input.setPlan).', retryable: false }, 400)
    if (req.op === 'set_plan' && req.input.setPlan?.step === 'change' && !req.input.setPlan.words && !req.input.setPlan.issues?.length) throw new RelayError({ code: 'invalid_input', message: 'Say what to change, or send the checks to fix.', retryable: false }, 400)
    // A split names its picture, a read a finished split (the relay's _check_delayer; features/delayering.clan).
    if (req.op === 'delayer' && !this.ledger.has(req.jobId)) {
      const dl = req.input.delayer
      if (!dl || (dl.step === 'split' && !dl.image)) throw new RelayError({ code: 'invalid_input', message: 'A split says what to split (input.delayer).', retryable: false }, 400)
      if (dl.step === 'read' && !this.ledger.get(dl.split_job ?? '')?.done?.layers) throw new RelayError({ code: 'invalid_input', message: MOCK_READ_NO_SPLIT, retryable: false }, 400)
    }
    const existing = this.ledger.get(req.jobId)
    if (!existing) {
      this.ledger.set(req.jobId, { req, createdAt: this.opts.now(), startPos: 1 + Math.floor(Math.random() * 3) })
      this.save()
    }
    return this.snapshot(req.jobId)
  }

  async getJob(jobId: string): Promise<Job> {
    if (!this.ledger.has(jobId)) throw new RelayError({ code: 'invalid_input', message: 'No such job.', retryable: false }, 404)
    return this.snapshot(jobId)
  }

  async cancelJob(jobId: string): Promise<Job> {
    const item = this.ledger.get(jobId)
    if (!item) throw new RelayError({ code: 'invalid_input', message: 'No such job.', retryable: false }, 404)
    if (!item.done) {
      item.cancelledAt = this.opts.now()
      item.done = { state: 'cancelled', at: this.opts.now() }
      this.save()
    }
    return this.snapshot(jobId)
  }

  /** POST /jobs/{jobId}/answer. `by`: who answers (tests answer as someone else); the mock's own person by default. */
  async answerJob(jobId: string, answer: JobAnswer, by = `human:${this.participantId}`): Promise<AnswerResult> {
    if (answer.contractVersion !== '3') throw new RelayError({ code: 'invalid_input', message: OTHER_CONTRACT, retryable: false }, 400)
    const item = this.ledger.get(jobId)
    if (!item) throw new RelayError({ code: 'invalid_input', message: 'No such job.', retryable: false }, 404)
    if (item.answer && item.answeredBy) {
      const conflict: AnswerConflict = {
        error: { code: 'conflict', message: 'Someone answered first.', retryable: false },
        answeredBy: item.answeredBy,
        answer: item.answer,
      }
      return { conflict }
    }
    if (!item.question || item.question.id !== answer.questionId) {
      throw new RelayError({ code: 'invalid_input', message: 'This job is not asking that.', retryable: false }, 400)
    }
    item.answer = answer.optionId ? { option_id: answer.optionId } : { text: answer.text! }
    item.answeredBy = by
    item.answeredAt = this.opts.now()
    // The Image editor's whole-frame change answered Redraw frame: this job ends here, free, and the
    // Storyboard redraws the frame (the relay's handoff; features/frame-edit-or-redraw.clan).
    if (item.req.op === 'region_edit' && answer.optionId === 'redraw') {
      item.done = { state: 'cancelled', at: this.opts.now(), outputs: [], handoff: { op: 'frame_edit', mode: 'redraw' } }
    }
    this.save()
    return { job: this.snapshot(jobId) }
  }

  async log(entry: LogEntry): Promise<void> {
    console.info('[mock relay] POST /log', entry)
  }

  async config(): Promise<Config | null> {
    return null
  }

  /** The workspace library, in this browser only (localStorage when the ledger persists). */
  private libraryData(): Record<Key, LibraryEntry[]> {
    if (!this.opts.persistKey) return this.memLibrary
    try {
      return JSON.parse(localStorage.getItem('napkin-pt.mock-library') ?? '{}') as Record<Key, LibraryEntry[]>
    } catch {
      return this.memLibrary
    }
  }

  private memLibrary: Record<Key, LibraryEntry[]> = {}

  private saveLibrary(data: Record<Key, LibraryEntry[]>) {
    this.memLibrary = data
    if (!this.opts.persistKey) return
    try {
      localStorage.setItem('napkin-pt.mock-library', JSON.stringify(data))
    } catch { /* storage blocked: memory only */ }
  }

  async library(shelf = AGENCY_SHELF): Promise<LibraryIndex> {
    const data = this.libraryData()
    return {
      workspace: MOCK_TENANT.id,
      shelf,
      keys: Object.values(data).filter((v) => v.at(-1)!.shelf === shelf).map((versions) => {
        const e = versions[versions.length - 1]
        const refs = e.refs ?? []
        const front = refs.find((r) => r.variant === 'front') ?? refs[0]
        return {
          key: e.key, kind: e.kind, ver: e.ver, ...(e.role ? { role: e.role } : {}), by: e.by, at: e.at,
          variants: refs.map((r) => r.variant), ...(front ? { cover: front.asset } : {}),
        }
      }).sort((a, b) => a.key.localeCompare(b.key)),
    }
  }

  async libraryEntry(key: Key, ver?: number, _shelf = AGENCY_SHELF): Promise<LibraryEntry> {
    const versions = this.libraryData()[key] ?? []
    const e = ver ? versions.find((v) => v.ver === ver) : versions[versions.length - 1]
    if (!e) throw new RelayError({ code: 'invalid_input', message: `There is no ${key} in your workspace's library.`, retryable: false }, 404)
    return e
  }

  async publish(key: Key, req: LibraryPublish, shelf = AGENCY_SHELF): Promise<LibraryEntry> {
    const data = this.libraryData()
    const versions = data[key] ?? []
    const latest = versions.length ? versions[versions.length - 1].ver : 0
    if (req.baseVer !== latest) {
      throw new RelayError({ code: 'conflict', message: `Someone published version ${latest} of this key since yours. Import it first, then publish.`, retryable: false }, 409)
    }
    const entry: LibraryEntry = {
      workspace: MOCK_TENANT.id, shelf, kind: req.kind, key, ver: latest + 1, ...(req.role ? { role: req.role } : {}), by: this.handle,
      at: new Date(this.opts.now()).toISOString(), ...(req.refs ? { refs: req.refs } : {}), ...(req.payload ? { payload: req.payload } : {}),
    }
    this.saveLibrary({ ...data, [key]: [...versions, entry] })
    return entry
  }

  async fetchOutput(output: Output | AssetRef): Promise<Blob> {
    const blob = await this.opts.getInput(output.sha256)
    if (!blob) throw new RelayError({ code: 'internal', message: 'The mock result is gone (storage was cleared).', retryable: true })
    return blob
  }

  /** Kick off the render once the fake queue time has passed. */
  /** Resolves when every job that has started finishing has finished (tests wait on this, not on timers). */
  async settled(): Promise<void> {
    await Promise.all([...this.running.values()])
  }

  private finish(jobId: string, item: LedgerItem) {
    if (this.running.has(jobId)) return
    const p = (async () => {
      const req = item.req.op === 'stitch'
        ? { ...item.req, input: { ...item.req.input, clips: (item.req.input.clips ?? []).filter((c) => !c.endCard) } }
        : item.req
      const text = `${req.input.text ?? ''} ${req.input.script ?? ''} ${req.input.delayer?.words ?? ''}`
      try {
        if (/#moderate/i.test(text)) {
          item.done = { state: 'failed', at: this.opts.now(), error: { code: 'moderated', message: 'This request was blocked by the safety check.', retryable: false, providerCode: 'SAFETY.INPUT.TEXT' } }
        } else if (/#fail/i.test(text)) {
          item.done = { state: 'failed', at: this.opts.now(), error: { code: 'provider_failed', message: 'The provider could not make this one. Try again.', retryable: true } }
        } else if (req.op === 'frame_edit' && mockFrameEdit(req.input, frameAnswer(item)).edit?.runAs === 'none') {
          // Only the camera's move changes: nothing is drawn (features/frame-change-edit.clan).
          item.done = { state: 'completed', at: this.opts.now(), outputs: [] }
        } else if (req.op === 'write' && req.input.write) {
          item.done = { state: 'completed', at: this.opts.now(), writes: mockWrites(req.input.write), outputs: [] }
        } else if (req.op === 'resize' && req.input.resize?.step === 'plan') {
          // The size planner (features/art-director.clan, slice C): the rules, said in words, as the relay's passthrough.
          item.done = { state: 'completed', at: this.opts.now(), outputs: [], sizePlan: mockSizePlan(req.input) }
        } else if (req.op === 'set_plan' && req.input.setPlan) {
          // The Set agent (features/set-plan-relay.clan): the relay's passthrough, from the example festival, free.
          item.done = { state: 'completed', at: this.opts.now(), outputs: [], setPlan: mockSetPlan(req.input.setPlan) }
        } else if (req.op === 'shot_list') {
          const names = (req.input.refs ?? []).flatMap((r) => (r.name ? [r.name] : []))
          const continuity = mockContinuity(`${req.input.script ?? ''}\n${req.input.text ?? ''}`)
          const shots = mockShotList(req.input.script ?? '', req.input.targetS ?? 10, names, req.input.shots ?? [], req.input.shotCount)
          item.done = { state: 'completed', at: this.opts.now(), shots: this.opts.shotList?.(shots, req) ?? shots, outputs: [], ...(continuity ? { continuity } : {}) }
        } else if (req.op === 'read' && req.input.media?.length) {
          // Nell reads a media file (features/pt-media-inputs.clan): a canned card for a video, nothing for an audio file.
          const m = req.input.media[0]
          item.done = { state: 'completed', at: this.opts.now(), outputs: [], media: { kind: m.kind, durationS: m.durationS, stills: [], ...(m.kind === 'video' ? { card: `Mock card of ${m.fileName}: what happens, the camera, the pace and the look, in a few lines.` } : {}) } }
        } else if (req.op === 'read' && req.input.document) {
          // Nell reads the file: a canned excerpt (the relay's docread; a text file is read in the browser, never here).
          item.done = { state: 'completed', at: this.opts.now(), outputs: [], excerpt: { text: `Mock excerpt of ${req.input.document.fileName}: the product, the audience and the mandatories, in a few lines.`, pages: 3 } }
        } else if (req.op === 'delayer' && req.input.delayer?.step === 'read') {
          // The read step (relay layerread.py): the split's layers named, free.
          const split = this.ledger.get(req.input.delayer.split_job ?? '')?.done?.layers
          item.done = split
            ? { state: 'completed', at: this.opts.now(), outputs: [], layers: mockLayerRead(split) }
            : { state: 'failed', at: this.opts.now(), error: { code: 'invalid_input', message: MOCK_READ_NO_SPLIT, retryable: false } }
        } else if (req.op === 'delayer' && req.input.delayer) {
          // A split (relay delayer op): the slice 0 probe's split B, its boxes scaled to the picture, each layer a picture.
          const { layers, outputs } = await this.mockSplit(req.input.delayer.image ?? '')
          item.done = { state: 'completed', at: this.opts.now(), outputs, layers }
        } else if (req.op === 'frame' && req.input.check?.kind === 'storyboard') {
          // Claude's look at a storyboard's frames in order (features/pt-storyboard-continuity.clan): it passes unless a test
          // says otherwise.
          const check = this.opts.storyboardCheck?.(req.input.check, req) ?? { verdict: 'pass' as const, problems: [], by: 'claude' as const }
          item.done = { state: 'completed', at: this.opts.now(), outputs: [], check }
        } else if (req.op === 'frame' && req.input.check) {
          // Claude's look at a picture (relay picture_check.v1): nothing is made; it passes unless a test says otherwise.
          const check = this.opts.check?.(req.input.check as CheckInput, req) ?? { verdict: 'pass' as const, problems: [], by: 'claude' as const }
          item.done = { state: 'completed', at: this.opts.now(), outputs: [], check }
        } else if (req.op === 'region_edit' && req.input.editPlan) {
          // The edit plan, free (relay editplan.py): the passthrough's one step per mask with the person's words, or one pass
          // on the whole picture when the words say #onepass (so the e2e can walk both).
          item.done = { state: 'completed', at: this.opts.now(), outputs: [], editPlan: mockEditPlan(req.input.editPlan, req.modelChoice?.model ?? 'mock') }
        } else {
          const rendered = await this.opts.renderer.render(req, this.opts.getInput)
          const outputs: Output[] = []
          for (const r of rendered) {
            const sha256 = await this.opts.putOutput(r.blob)
            const o: Output = { sha256, url: `${MOCK_HOST}/out/${sha256}`, mime: r.mime, bytes: r.blob.size }
            if (r.w) o.w = r.w
            if (r.h) o.h = r.h
            if (r.durationS) o.durationS = Math.round(r.durationS * 100) / 100
            if (r.croppedFrom) o.croppedFrom = { ...r.croppedFrom }
            outputs.push(o)
          }
          // A size's result names its plate (the picture without type): the mock draws no type, so the two are one.
          const rz = req.op === 'resize' && req.input.resize && outputs[0] ? {
            method: req.input.resize.method ?? 'crop', crop: req.input.resize.crop ?? { x: 0, y: 0, w: req.input.resize.masterSize.w, h: req.input.resize.masterSize.h },
            previewPx: { width: outputs[0].w ?? 1, height: outputs[0].h ?? 1 }, layers: req.input.resize.layers?.length ?? 0, plate: outputs[0],
          } : undefined
          if (!item.done) item.done = { state: 'completed', at: this.opts.now(), outputs, ...(rz ? { resize: rz } : {}) }
        }
      } catch (e) {
        item.done = { state: 'failed', at: this.opts.now(), error: { code: 'internal', message: e instanceof Error ? e.message : 'The mock failed.', retryable: true } }
      }
      this.save()
    })()
    this.running.set(jobId, p)
  }

  /** The probe's split B as this picture's layers: boxes scaled from the probe's 1080x1350 to the picture's size, each
   *  layer drawn by the renderer at the probe's pixel size and kept like any output. */
  private async mockSplit(image: string): Promise<{ layers: DelayerResult; outputs: Output[] }> {
    const probe = probeB as DelayerResult
    const blob = image ? await this.opts.getInput(image) : undefined
    const size = (blob && this.opts.renderer.size ? await this.opts.renderer.size(blob).catch(() => null) : null) ?? { w: probe.w, h: probe.h }
    const kx = size.w / probe.w
    const ky = size.h / probe.h
    const r2 = (x: number) => Math.round(x * 100) / 100
    const outputs: Output[] = []
    const layers = []
    for (const l of probe.layers) {
      const pic = this.opts.renderer.layer
        ? await this.opts.renderer.layer(l.px, l.kind, l.name, l.z)
        : new Blob([`mock layer ${l.z} ${l.name}`], { type: 'image/png' })
      const sha256 = await this.opts.putOutput(pic)
      outputs.push({ sha256, url: `${MOCK_HOST}/out/${sha256}`, mime: 'image/png', bytes: pic.size, w: l.px.w, h: l.px.h })
      layers.push({ ...l, asset: sha256, box: { x: r2(l.box.x * kx), y: r2(l.box.y * ky), w: r2(l.box.w * kx), h: r2(l.box.h * ky) } })
    }
    return { layers: { ...probe, w: size.w, h: size.h, source: image || probe.source, layers }, outputs }
  }

  private snapshot(jobId: string): Job {
    const item = this.ledger.get(jobId)!
    const { req } = item
    const now = this.opts.now()
    // An answered question starts the job's clock again: it goes on from where it stopped.
    const elapsed = now - (item.answeredAt ?? item.createdAt)
    const delay = this.delayFor(req.op)
    // Change this frame: the passthrough's reading of the words (jobs/frameEdit.ts), its ask included.
    const frameEdit = req.op === 'frame_edit' ? mockFrameEdit(req.input, frameAnswer(item))
      // The Image editor's whole-frame change on a shot's frame asks the same recast (relay director.v9.1 region_edit).
      : req.op === 'region_edit' && mockRecasts(req.input, frameAnswer(item)) ? { question: recastQuestion('Change anyway') } : undefined
    const words = `${req.input.text ?? ''} ${req.input.script ?? ''} ${(req.input.write?.lines ?? []).map((l) => l.text).join(' ')}`
    const asks = (ASK.test(words) || !!frameEdit?.question) && !req.input.answer
    let state: JobState
    let queuePosition: number | undefined
    if (item.done) {
      state = item.done.state
    } else if (asks && !item.answer && elapsed >= delay * 0.4) {
      state = 'needs_input'
      if (!item.question) {
        item.question = frameEdit?.question ? { id: newUlidId('q'), ...frameEdit.question } : mockQuestion()
        this.save()
      }
    } else if (elapsed < delay * 0.4) {
      state = 'queued'
      queuePosition = Math.max(1, item.startPos - Math.floor(elapsed / (delay * 0.15)))
    } else if (elapsed < delay * 0.7) {
      state = 'submitted'
      queuePosition = 0
    } else {
      state = 'fetching'
      if (elapsed >= delay) this.finish(jobId, item)
    }
    const hashes = new Set<string>()
    collectHashes(req.input, hashes)
    const job: Job = {
      contractVersion: '3',
      jobId,
      participantId: this.participantId,
      tenantId: MOCK_TENANT.id,
      projectId: req.projectId,
      startedBy: `human:${this.participantId}`,
      crew: crewFor(req.op) as CrewId,
      node: req.node,
      nonce: req.nonce,
      ...(req.purpose ? { purpose: req.purpose } : {}),
      op: req.op,
      quotaClass: quotaClassOf(req.op),
      state,
      nextPollS: 1,
      provider: 'mock',
      model: req.modelChoice?.model ?? 'mock',
      // Auto (features/claude-layer.clan): with no pick, the mock "picks" the routed first model and says it ran on Auto.
      ...(req.autoModel && !req.modelChoice ? { autoModel: true } : {}),
      requestId: `mock-${hexOf(jobId).slice(-8).toLowerCase()}`,
      inputHashes: [...hashes],
      kind: 'mock',
      cost: { estimate: 0, reserved: 0, confirmed: 0, currency: 'USD', unknown: false },
      createdAt: new Date(item.createdAt).toISOString(),
      updatedAt: new Date(item.done?.at ?? now).toISOString(),
    }
    if (queuePosition !== undefined) job.queuePosition = queuePosition
    if (req.op === 'clip' || req.op === 'clip_edit') {
      // What ran, as the relay says it (features/clip-quality.clan): the level and its size on the model's sheet.
      const sized = resolveQuality(req.op, req.modelChoice?.provider ?? 'mock', req.modelChoice?.model, req.quality)
      job.model = sized.model
      if (sized.level && sized.tier && !sized.keepsSize) job.quality = { level: sized.level, size: sizeLabel(sized.tier)! }
    }
    if (item.done?.outputs) job.outputs = item.done.outputs
    // A take's cuts (features/connected-video.clan): the mock cuts at the prompt's times, so each is found
    // there (the relay's take_cuts finds a real one within the model's accuracy).
    if (item.done?.state === 'completed' && req.op === 'clip' && (req.input.mode === 'take' || req.input.mode === 'take_refs')) {
      job.cuts = mockCuts(req.input)
    }
    // A continuous move's record (features/make-together-continuous.clan): each shot's window at its storyboard length, and
    // the frames it reached (the mock's are the drawings it was sent, which the storyboard already has).
    if (item.done?.state === 'completed' && req.op === 'clip' && req.input.mode === 'continuous') {
      job.continuous = mockContinuous(req.input, job.outputs?.[0]?.durationS)
    }
    // A clip made to end on a frame lands on it (the relay's land stage): the mock's last frame, one before its end.
    const landed = job.outputs?.[0]?.durationS
    if (item.done?.state === 'completed' && req.op === 'clip' && (req.input.lastFrame || (req.input.window && 'withLast' in req.input.window && req.input.window.withLast)) && landed) {
      job.landS = Math.round((landed - 1 / 24) * 1000) / 1000
    }
    if (item.done?.shots) job.shots = item.done.shots
    if (item.done?.continuity) job.continuity = item.done.continuity
    if (item.done?.editPlan) job.editPlan = item.done.editPlan
    if (item.done?.excerpt) job.excerpt = item.done.excerpt
    if (item.done?.media) job.media = item.done.media
    if (item.done?.layers) job.layers = item.done.layers
    if (item.done?.writes) job.writes = item.done.writes
    if (item.done?.check) job.check = item.done.check
    if (item.done?.sizePlan) job.sizePlan = item.done.sizePlan
    if (item.done?.setPlan) job.setPlan = item.done.setPlan
    if (item.done?.resize) job.resize = item.done.resize
    if (item.done?.error) job.error = item.done.error
    if (item.done?.handoff) job.handoff = item.done.handoff
    // [same]: the edit came back the same picture (the relay's sameness check), so no Apply is offered.
    if (item.done?.state === 'completed' && (req.op === 'frame_edit' || req.op === 'region_edit') && /\[same\]/i.test(req.input.text ?? '')) job.unchanged = true
    if (item.question) job.question = item.question
    if (frameEdit?.edit && state !== 'needs_input') {
      job.director = {
        model: 'passthrough', promptVersion: 'director.v0', rationale: `mock: read as a ${frameEdit.edit.reading} change`,
        output: { op: 'frame_edit', frameEdit: frameEdit.edit, question: null, rationale: 'mock', confidence: 0.1 },
      }
    }
    if (item.answer && item.answeredBy) {
      job.answer = item.answer
      job.answeredBy = item.answeredBy
    }
    return job
  }
}

const MOCK_READ_NO_SPLIT = "Rhea reads the layers of a finished split of this project's. Split the picture first."

/** The mock's read of a split (the relay's layerread.py): the names, kinds and words of contracts/examples/job.delayer.json
 *  by z where the split is the probe's, else the split's own (by rule, as the relay's passthrough). */
export function mockLayerRead(split: DelayerResult): DelayerResult {
  const named = new Map(((delayerJob.layers as DelayerResult).read ?? []).map((r) => [r.z, r]))
  const probe = split.layers.length === (probeB as DelayerResult).layers.length
  const read: LayerRead[] = split.layers.map((l) => {
    const r = probe ? named.get(l.z) : undefined
    return r ?? { z: l.z, name: l.name, kind: l.kind, confidence: 'low' as const, ...(l.words ? { words: l.words } : {}) }
  })
  return { ...split, read, read_by: probe ? 'claude' : 'rules' }
}

/** The mock's continuity sheet from the script (the relay's comes from the shot list's same call): each person whose look the
 *  words give, and each place a scene heading names with its time of day as its light. Undefined: nothing to say. */
export function mockContinuity(script: string): Continuity | undefined {
  const people = [...looksIn(script)].slice(0, 8).map(([name, look]) => ({ name: name.charAt(0).toUpperCase() + name.slice(1), look }))
  const places: NonNullable<Continuity['places']> = []
  for (const m of script.matchAll(/\b(?:INT|EXT)\.\s+([A-Z][A-Z' ]{1,40}?)\s+-\s+([A-Z]+)/g)) {
    const name = m[1].trim().toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())
    if (places.length < 8 && !places.some((p) => p.name === name)) places.push({ name, light: `${m[2].toLowerCase()} light` })
  }
  return people.length || places.length ? { ...(people.length ? { people } : {}), ...(places.length ? { places } : {}) } : undefined
}

/** The mock's edit plan (the relay's PassthroughEditPlanner): one step per mask with the person's words on the masked model,
 *  by the rules; or, when the words say #onepass, one pass on the same model with every mask's words. */
export function mockEditPlan(plan: NonNullable<JobRequest['input']['editPlan']>, model: string): EditPlan {
  const said = (m: (typeof plan.masks)[number]) => (m.remove ? 'Remove what is in the area; continue the surface around it.' : (m.text ?? '').replace(/#onepass/gi, '').trim() || 'Change the area.')
  const n = plan.masks.length
  if (plan.masks.some((m) => /#onepass/i.test(m.text ?? ''))) {
    return { mode: 'one_pass', by: 'rules', model, prompt: plan.masks.map((m) => `Area ${m.n}: ${said(m)}`).join(' '), words: `One pass on the whole picture: the ${n} changes touch each other.` }
  }
  return {
    mode: 'steps', by: 'rules', words: `${n} changes, one after another, each in its own area.`,
    steps: plan.masks.map((m, i) => ({ n: i + 1, masks: [m.n], model, prompt: said(m), ...(m.remove ? { remove: true as const } : {}) })),
  }
}

const MOCK_METHOD_WORDS: Record<string, string> = {
  crop: 'Cropped from the master round what must stay, inside the safe area.',
  layout: 'The master sits in a panel on the brand colour, with the type beside it.',
  extend: 'The master is kept exactly and new picture is drawn round its edges.',
  regenerate: 'The scene is drawn again at this shape from the master.',
  relayout: "Re-laid from the master's layers: each kept exactly and fitted whole in the size, on the master's background scaled to cover it.",
}

/** The mock's size plan: the rules for each size, in words (the relay's PassthroughPlanner); a person's words are echoed
 *  so Redo with words can be seen working. */
/** The words a person asked to be set on one size ("Add text: 'Throw it like you mean it' in bold"), as the relay's
 *  planner returns them (lineText); none when they asked for no words. */
export function mockLineText(notes: string | undefined): string | undefined {
  if (!notes || !/\b(text|words?|line|headline|tagline|say|says|write)\b/i.test(notes)) return undefined
  const m = notes.match(/['"“‘]([^'"”’]{2,120})['"”’]/)
  return m ? m[1]!.trim() : undefined
}

export function mockSizePlan(input: JobRequest['input']): NonNullable<Job['sizePlan']> {
  const sizes = input.resize?.sizes ?? []
  const hasLine = !!input.resize?.copy?.line?.trim()
  const stack = input.resize?.stack
  return {
    by: 'rules',
    sizes: sizes.map((s) => {
      const can = s.methods.filter((m) => m !== 'relayout' || !!stack)
      const method = can.includes(s.rule) ? s.rule : can[0] ?? 'crop'
      if (method === 'relayout' && stack) {
        // The relay's rules relayout (sizeplan.rules_plan): the stack fitted whole, its background covering, the lettering
        // under the format guide's least cap height flagged and said (relayout.small_text: the same rule as campaign/relayout.ts).
        const ms = { stack: { ...stack, id: stack.stack_id }, layers: stack.layers.map((l) => ({ ...l, visible: l.visible !== false, text: l.words ? { words: l.words, as_type: !!l.as_type } : undefined })) } as unknown as MasterStack
        const small = smallOnSize(ms, undefined, { w: s.delivery.width, h: s.delivery.height }, lineCapMin(s.formatId, s.channel)).map((l) => l.id)
        return { sizeId: s.sizeId, method, relayout: { layers: {}, background: { method: 'cover' as const }, ...(small.length ? { small } : {}) },
          words: `${MOCK_METHOD_WORDS.relayout} ${small.length ? 'The lettering is too small to read on this size; set it as type or hide it.' : ''}`.trim() }
      }
      const notes = input.resize?.notes?.trim()
      // Every redraw on the sheet's own redraw model, Gemini 3 Pro, as the relay's rules plan (owner, 2026-12-06: quality
      // first, never a model picked by its ratios alone).
      const model = method === 'regenerate' ? 'gemini_image3_pro' : method === 'extend' ? 'ideogram_4_5' : undefined
      const lineText = sizes.length === 1 ? mockLineText(notes) : undefined
      const type = lineText ? `“${lineText}” is set as this size's line by our type engine.`
        : hasLine ? 'The line and the logo follow the house layout.'
          : 'The logo follows the house layout. No line is set on this size: the set has no line yet (add one under Words on every size, or ask for the words here).'
      return { sizeId: s.sizeId, method, ...(model ? { model } : {}), ...(lineText ? { lineText } : {}),
        words: `${MOCK_METHOD_WORDS[method] ?? 'Made by the house rules.'} ${type}${notes ? ` Asked: ${notes.slice(0, 200)}` : ''}` }
    }),
  }
}

/** Where the mock take cuts: at each shot's start after the first (the request's cuts, else the shots' lengths). */
/** The mock's continuous record: windows at the shots' lengths (scaled to the clip), one segment per join, filmed frames
 *  that are the drawings sent. */
export function mockContinuous(inp: JobInput, durationS?: number): NonNullable<Job['continuous']> {
  const shots = inp.shots ?? []
  const frames = inp.continuous?.frames ?? []
  const sum = shots.reduce((a, s) => a + s.duration_s, 0) || 1
  const k = (durationS ?? sum) / sum
  let at = 0
  const windows = shots.map((s) => { const w = { shot_id: s.id, in_s: round3(at), out_s: round3(at + s.duration_s * k) }; at += s.duration_s * k; return w })
  const seg = (durationS ?? sum) / Math.max(1, shots.length - 1)
  return {
    windows,
    segments: shots.slice(1).map((_, i) => ({ jobId: `mock-segment-${i + 1}`, fromS: round3(i * seg), toS: round3((i + 1) * seg), trimmedFrames: 0 })),
    filmed: shots.slice(1).map((s, i) => ({ shot_id: s.id, asset: frames[i + 1] })).filter((f) => !!f.asset),
    start: inp.continuous?.start ?? 'pin',
  }
}
const round3 = (x: number) => Math.round(x * 1000) / 1000

export function mockCuts(input: JobRequest['input']): { planned_s: number; found_s: number | null }[] {
  let at = 0
  const starts = input.cuts?.map((c) => c.atS) ?? (input.shots ?? []).map((s) => { const a = at; at += s.duration_s; return a })
  return starts.slice(1).map((s) => ({ planned_s: s, found_s: s }))
}
