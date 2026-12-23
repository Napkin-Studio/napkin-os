// Dex's plan: the shot_list request, and its landing (contracts/collab.md §5).
//
// The request sends the main script's words (its scenes' unplanned text, then
// the planned shots' action: what Dex re-plans from), the target length, every
// named picture, and the shots already there (a re-plan keeps their ids).
//
// The landing moves the script's words out of the scenes into the shots and
// their beats: ONE undo step and ONE decision by dex citing the job
// (clan-store landPlan), on the CLAN store. A re-plan is a merge keyed by shot
// id: a planned shot with an existing id updates that shot's camera and length,
// and its words only when a person did not write them last; new shots are
// added after the others; a shot whose words or camera the plan changes gets a
// 'Script changed' mark on its frame (framing, words) or its clip (move, length);
// a shot the plan leaves out goes, unless a person wrote it last or something
// was made from it (frames, clips): then Dex asks first (an ask on the
// storyboard, Keep / Remove, answered in the Storyboard panel). Kept shots keep
// their status, frames and picks. On the snapshot store (no live text) the same entities are
// written with their words as flat text.

import { EMPTY_PROSE, landPlan, newUlidId, ranksBetween, type Patch, type PlanLanding, type Prose } from '../../../clan-store/src'
import type { Ask, BeatKind, Camera, DirectorCard, Id, Job, JobInput, PlannedShot, ProductionDocument, Shot, StaleMark } from '../contracts/types'
import { landUpdate, systemUpdate } from '../doc/store'
import type { DocumentStore } from '../doc/types'
import type { JobCtx } from '../doc/ui'
import { proseFromText } from '../model/diff'
import { ModelStore } from '../model/store'
import { answeredElsewhere, videoOfStoryboard, beatsOf, currentFrame, framesOf, keyNamed, mainStoryboard, openAsks, refNamed, scenesOf, scriptOfStoryboard, scriptText, shotNumber, shotsOf, staleList, takesOf } from '../model/selectors'
import type { Relay } from '../relay'
import type { FrameDeps } from './frames'
import { landingWhy } from './landing'
import { allNamed, jobShot } from './select'
import { castFor } from './briefBrand'
import { checkFronts } from '../lib/names'
import { countFits, countRefusal } from '../lib/shots'
export { checkFronts }
import { isActive } from './runner'
import { liveGet } from '../model/live'
import { trackTarget } from '../rooms/tracks'
import { personSetLength, setScriptTarget, statedSeconds } from '../script/length'

// ── the request ─────────────────────────────────────────────────────────────

/** The film's length a plan is for: the length set on the script that drives the storyboard (one value along the chain,
 *  script/length.ts), else the storyboard's own (UAT round 4 gate: the script said 6 s and the plan made 15 s, because the
 *  length was set before the script drove a storyboard and the storyboard kept its default). */
export function filmTarget(d: ProductionDocument, storyboardId: string): number {
  // A track linked into the script, the storyboard or its film times it (features/pt-media-inputs.clan): its length.
  return trackTarget(d, { storyboardId }) ?? scriptOfStoryboard(d, storyboardId)?.target_s ?? d.storyboards[storyboardId]?.target_s ?? 15
}

/** How much of the words' opening a stated length is read from (followStatedLength). */
const STATED_HEAD = 240

/**
 * The film's length the script's words state, put on the chain before a plan (UAT 2026-12-21 R49: the line said "45-second
 * walkthrough", the target was the default 15 s, and the Director cut the film to 15 s). The words win over a length
 * nobody chose; a length the person set (the Script's length picker, an ask) or a linked track's stands, and the plan is
 * told the words differ. Returns the words the plan carries about it, if any.
 */
export async function followStatedLength(deps: Pick<FrameDeps, 'doc'>, storyboardId: string, words: string): Promise<string | undefined> {
  const d = liveGet(deps.doc)
  // Only the words' opening, where a line or a script says what the film is ("45-second walkthrough of…", "A 20-second
  // film."): a length deep in a script is a moment in it ("she watches a 10-second video on her phone").
  const said = statedSeconds(words.trim().slice(0, STATED_HEAD))
  if (!said || !d.storyboards[storyboardId]) return undefined
  const now = Math.round(filmTarget(d, storyboardId))
  if (said === now) return undefined
  const script = scriptOfStoryboard(d, storyboardId)
  const track = trackTarget(d, { storyboardId }) !== undefined
  const chain = !track && deps.doc instanceof ModelStore ? await deps.doc.chain().catch(() => []) : []
  if (track || personSetLength(chain, d, { scriptId: script?.id, storyboardId, videoId: videoOfStoryboard(d, storyboardId)?.id })) {
    return `The words say ${said} s; the film's length is set to ${now} s${track ? ' by its music track' : ' by the person'}: plan ${now} s.`
  }
  await systemUpdate(deps.doc, (x) => setScriptTarget(x, script?.id ?? '', storyboardId, said), `set the film length to ${said} s, as the script says`)
  return undefined
}

/** The script's words a storyboard is planned from (empty when it has none). */
const scriptOf = (d: ProductionDocument, storyboardId: string) => { const sc = scriptOfStoryboard(d, storyboardId); return sc ? scriptText(d, sc.id) : '' }

/** The shot list reads the whole script up to this many characters (about 3k tokens: a 3-minute script with dialogue;
 *  features/claude-layer.clan item 3). The contract allows 20,000. Before, it read only the first 1,500. */
export const PLAN_SCRIPT_MAX = 12000

/** The script as the shot list reads it: whole up to PLAN_SCRIPT_MAX, else cut at the last line end before the limit. */
export function planScript(whole: string): string {
  if (whole.length <= PLAN_SCRIPT_MAX) return whole
  const head = whole.slice(0, PLAN_SCRIPT_MAX)
  const end = head.lastIndexOf('\n')
  return (end > 0 ? head.slice(0, end) : head).trimEnd()
}

/** The storyboard a plan is for: this one when it is in the document, else the main one. */
const boardToPlan = (d: ProductionDocument, storyboardId?: string) => (storyboardId && d.storyboards[storyboardId]) || mainStoryboard(d)

/** The shot_list request: the script's words, the target, the named pictures, the shots already there.
 *  `storyboardId`: the storyboard to plan (absent: the main one), from the script that drives it. */
export async function planInput(relay: Relay, d: ProductionDocument, text?: string, storyboardId?: string, stored: ProductionDocument = d): Promise<JobInput> {
  const sb = boardToPlan(d, storyboardId)
  if (!sb) throw new Error('This project has no storyboard.')
  const script = scriptOfStoryboard(d, sb.id)
  const whole = script ? scriptText(d, script.id) : ''
  const words = planScript(whole)
  // A plan from part of a long script says so, in the words Dex reads (features/claude-layer.clan item 3).
  const cutNote = words.length < whole.length ? `Planned from the first ${words.length} of ${whole.length} characters of the script.` : ''
  // The person's words keep their place first; the note fits within the 1,000 characters input.text allows.
  if (cutNote) text = [text?.trim().slice(0, 1000 - cutNote.length - 1), cutNote].filter(Boolean).join('\n')
  // A bare @key with no front stops here, before anything is uploaded or sent.
  checkFronts(d, stored, `${words}\n${text ?? ''}`)
  // A brief's storyboard casts only what is linked into it or named (UAT round 4 S2-6: @ruby and @mia from other tests).
  const shots = shotsOf(d, sb.id)
  const targetS = Math.min(600, Math.max(1, Math.round(filmTarget(d, sb.id))))
  const count = planCount(d, sb.id, targetS, shots)
  const refs = await allNamed(relay, d, castFor(d, sb.id, `${words}\n${text ?? ''}`))
  return {
    script: words,
    targetS,
    // The storyboard step's choice (features/pt-step-controls.clan): with Claude decides off, the script's own moments
    // only, and the exact count when one is set; on, as before (Claude decides how many and may add coverage).
    ...(count.off ? { addShots: false } : {}),
    ...(count.shotCount ? { shotCount: count.shotCount } : {}),
    ...(refs.length ? { refs } : {}),
    ...(shots.length ? { shots: shots.map((s) => jobShot(d, s, false)) } : {}),
    ...(text?.trim() ? { text: text.trim().slice(0, 1000) } : {}),
  }
}

/** What a plan of this storyboard sends for the number of shots (features/pt-step-controls.clan): off when Claude decides
 *  is off, and the exact count then when one is set. A count that cannot fit the length, or that the shots a person wrote
 *  (which a plan never removes) already pass, is refused here, before anything is uploaded or sent. */
export function planCount(d: ProductionDocument, sbId: string, targetS: number, shots: Shot[] = shotsOf(d, sbId)): { off: boolean; shotCount?: number } {
  const sb = d.storyboards[sbId]
  if (!sb || sb.claude_decides !== false) return { off: false }
  const n = sb.shot_count
  if (!n) return { off: true }
  const fit = countFits(n, targetS)
  if (!fit.ok) throw new Error(countRefusal(fit))
  const written = shots.filter((s) => s.kind !== 'end_card' && isPerson(s.last_writer)).length
  if (written > n) throw new Error(`${written} shots were written by a person, and a plan keeps them: set Shots to ${written} or more, or to Auto.`)
  return { off: true, shotCount: n }
}

/** Why a plan of this storyboard cannot go for its number of shots (planCount's refusal), or undefined. */
export function countBlocked(d: ProductionDocument, sbId: string): string | undefined {
  try {
    planCount(d, sbId, Math.min(600, Math.max(1, Math.round(filmTarget(d, sbId)))))
    return undefined
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}

/** Ask Dex for a plan (or a re-plan) of a storyboard (absent: the main one). */
export async function planShots(deps: FrameDeps, opts: { text?: string; storyboardId?: string } = {}): Promise<string> {
  const board = boardToPlan(liveGet(deps.doc), opts.storyboardId)
  const told = board ? await followStatedLength(deps, board.id, `${scriptOf(liveGet(deps.doc), board.id)}\n${opts.text ?? ''}`) : undefined
  const text = [opts.text?.trim(), told].filter(Boolean).join('\n') || undefined
  const d = liveGet(deps.doc)
  const input = await planInput(deps.relay, d, text, opts.storyboardId, deps.doc.get())
  const sb = boardToPlan(d, opts.storyboardId)
  return deps.runner.submit('shot_list', input, [], sb && sb.id !== mainStoryboard(d)?.id ? { for: 'shot_list', storyboardId: sb.id } : { for: 'shot_list' })
}

/** The plan job running on a storyboard (absent: the main one) now, if any. */
export function runningPlan(d: ProductionDocument, storyboardId?: string): string | undefined {
  const sb = boardToPlan(d, storyboardId)
  if (!sb) return undefined
  return Object.values(d.jobs).find((j) => j.op === 'shot_list' && j.node?.kind === 'storyboard' && j.node.id === sb.id && isActive(j.state))?.id
}

/**
 * Plan shots from either entry point (the Storyboard stage, the Script editor): the same job, on the
 * same node {kind: 'storyboard', id}. One already running is joined, never started twice.
 */
export async function planOrJoin(deps: FrameDeps, opts: { text?: string; storyboardId?: string } = {}): Promise<{ jobId: string; joined: boolean }> {
  const running = runningPlan(liveGet(deps.doc), opts.storyboardId)
  if (running) return { jobId: running, joined: true }
  return { jobId: await planShots(deps, opts), joined: false }
}

// ── the landing ─────────────────────────────────────────────────────────────

const isPerson = (writer: string | undefined) => !!writer?.startsWith('human:')

interface ShotRow {
  id: string
  /** The shot already there that this plan updates. */
  existing?: Shot
  /** A new shot's fields (no text); a re-planned one's camera and length. */
  fields: Record<string, unknown>
  action: string
  direction?: string
  /** Its words are Dex's to write (a new shot, or one no person wrote last). */
  writeText: boolean
  /** A plan made with flags.storyboardContinuity: its staging and the shot it continues from (absent: none), written on the
   *  shot. Undefined for any other plan, which leaves both as they are (features/pt-storyboard-continuity.clan). */
  follow?: FollowOn
}

/** A shot's staging and the earlier shot it continues from (features/pt-storyboard-continuity.clan). */
export interface FollowOn { staging?: string; continues_from?: Id }

/** The most characters of staging a shot keeps (document.schema shot.staging). */
export const SHOT_STAGING_MAX = 600

/**
 * A planned shot's staging and continues_from as the document keeps them: continues_from, the 1-based number of an earlier
 * shot of the same plan, becomes that shot's id; a number that is not of an earlier shot is left out. Only a plan that says
 * staging (one made with flags.storyboardContinuity) has these: undefined otherwise. Pure.
 */
export function followOn(p: Pick<PlannedShot, 'staging' | 'continues_from'>, at: number, ids: readonly Id[]): FollowOn | undefined {
  if (typeof p.staging !== 'string') return undefined
  const staging = p.staging.trim().slice(0, SHOT_STAGING_MAX)
  const n = p.continues_from
  const from = typeof n === 'number' && Number.isInteger(n) && n >= 1 && n - 1 < at ? ids[n - 1] : undefined
  return { ...(staging ? { staging } : {}), ...(from ? { continues_from: from } : {}) }
}

interface BeatRow { id: string; fields: { shot_id: string; rank: string; at_s: number; kind: BeatKind; speaker?: string; parenthetical?: string }; text: string }

/** What a shot_list job's result does to the document. */
export interface ShotListPlan {
  shots: ShotRow[]
  beats: BeatRow[]
  /** Shots the plan leaves out that no person wrote last and nothing was made from, and the beats that go
   *  with them or are replaced. */
  dropShots: string[]
  dropBeats: string[]
  /** 'Script changed' marks on the frames and clips of the shots the plan changes. */
  stale: StaleMark[]
  /** Dex's questions about the shots the plan leaves out that have frames or clips: keep or remove? */
  asks: Ask[]
}

/** The reason on the marks a re-plan leaves. */
export const SCRIPT_CHANGED = 'Script changed'
/** The routes of the Keep / Remove options of a left-out shot's ask (answered by keepOrRemove, stages/storyboardEdits.ts). */
const KEEP_SHOT = 'keep_shot'
const REMOVE_SHOT = 'remove_shot'

/** The shot a left-out shot's ask is about, if it is one. */
export function askedShot(a: Ask): string | undefined {
  for (const o of a.question.options) {
    const v = o.value as { route?: string; node?: { kind: string; id: string } } | undefined
    if ((v?.route === KEEP_SHOT || v?.route === REMOVE_SHOT) && v.node?.kind === 'shot') return v.node.id
  }
  return undefined
}

/** Dex's question about a shot the new plan leaves out that something was made from. */
export function leftOutAsk(d: ProductionDocument, storyboardId: string, shot: Shot, why = 'The new plan leaves it out, but it has frames or clips.'): Ask {
  const id = newUlidId('q')
  const n = shotNumber(d, shot.id)
  const node = { kind: 'shot' as const, id: shot.id }
  return {
    id, v: 1, field_v: {}, node: { kind: 'storyboard', id: storyboardId }, crew: 'dex', state: 'open', answers: [],
    question: {
      id, kind: 'block', text: `Shot ${n} no longer has a scene. Keep it or remove it?`,
      why,
      options: [
        { id: 'keep', label: 'Keep', value: { route: KEEP_SHOT, node } },
        { id: 'remove', label: 'Remove', value: { route: REMOVE_SHOT, node } },
      ],
      allow_text: false,
    },
  }
}

/** What in a shot's frame a re-plan changes: framing or words → its frame (a move or a length changes only its next
 *  take: takes are never marked, features/make-and-edit.clan). */
function replanMarks(d: ProductionDocument, was: Shot, p: PlannedShot, wordsChange: boolean, now: string): StaleMark[] {
  const cam = (c: Camera, k: keyof Camera) => JSON.stringify(c[k] ?? null)
  const framing = (['size', 'angle', 'lens_mm', 'macro'] as const).some((k) => cam(was.camera, k) !== cam(p.camera, k))
  const out: StaleMark[] = []
  const marked = (kind: 'frame', id: string) => staleList(d).some((m) => m.target.kind === kind && m.target.id === id && m.caused_by.kind === 'shot' && m.caused_by.id === was.id)
  const frame = currentFrame(d, was)
  if (frame && (framing || wordsChange) && !marked('frame', frame.id)) {
    out.push({ id: newUlidId('stale'), v: 1, field_v: {}, target: { kind: 'frame', id: frame.id }, caused_by: { kind: 'shot', id: was.id }, reason: SCRIPT_CHANGED, marked_at: now })
  }
  return out
}

const sameWords = (a: string | undefined, b: string | undefined) => (a ?? '').trim().replace(/\s+/g, ' ') === (b ?? '').trim().replace(/\s+/g, ' ')

/** The names a planned shot shows that its words do not mention yet: said in its direction, so they are
 *  mentions in its text (a shot's refs are the names its text mentions). Only names the document has. */
function directionOf(d: ProductionDocument, p: PlannedShot): string | undefined {
  const words = `${p.action} ${p.direction ?? ''}`
  const missing = p.refs.filter((n) => !new RegExp(`@${n}(?![a-z0-9_-])`).test(words) && (refNamed(d, n) || keyNamed(d, n)))
  const said = [p.direction?.trim(), missing.length ? `Shows ${missing.map((n) => `@${n}`).join(', ')}.` : ''].filter(Boolean).join(' ')
  return said ? said.slice(0, 4000) : undefined
}

function beatRows(shotId: string, p: PlannedShot): BeatRow[] {
  const beats = p.beats ?? []
  const ranks = beats.length ? ranksBetween(null, null, beats.length) : []
  return beats.map((b, i) => ({
    id: newUlidId('beat'),
    fields: {
      shot_id: shotId, rank: ranks[i], at_s: Math.min(b.at_s, p.duration_s), kind: b.kind,
      ...(b.speaker ? { speaker: b.speaker } : {}), ...(b.parenthetical ? { parenthetical: b.parenthetical } : {}),
    },
    text: b.text,
  }))
}

/** The plan a shot_list job's result makes of the document as it is now (see the top of this file). */
function planOf(d: ProductionDocument, job: Pick<Job, 'shots'>, storyboardId?: string): ShotListPlan {
  const sb = boardToPlan(d, storyboardId)
  const out: ShotListPlan = { shots: [], beats: [], dropShots: [], dropBeats: [], stale: [], asks: [] }
  if (!sb) return out
  const now = new Date().toISOString()
  const planned = job.shots ?? []
  const existing = shotsOf(d, sb.id)
  const byId = new Map(existing.map((s) => [s.id, s]))
  const scenes = scenesOf(d, scriptOfStoryboard(d, sb.id)?.id)
  const fresh = planned.filter((p) => !(p.id && byId.has(p.id)))
  const ranks = fresh.length ? ranksBetween(existing.at(-1)?.rank ?? null, null, fresh.length) : []
  // Each planned shot's id up front, so a later shot's continues_from (a number in the plan) names its shot.
  const ids = planned.map((p) => (p.id && byId.has(p.id) ? p.id : newUlidId('shot')))
  let k = 0
  for (const [at, p] of planned.entries()) {
    const was = p.id ? byId.get(p.id) : undefined
    const direction = directionOf(d, p)
    const follow = followOn(p, at, ids)
    if (was) {
      const writeText = !isPerson(was.last_writer)
      out.stale.push(...replanMarks(d, was, p, writeText && !(sameWords(was.action, p.action) && sameWords(was.direction, direction)), now))
      out.shots.push({ id: was.id, existing: was, fields: { camera: p.camera, duration_s: p.duration_s }, action: p.action, ...(direction ? { direction } : {}), writeText, ...(follow ? { follow } : {}) })
      if (writeText) {
        out.dropBeats.push(...beatsOf(d, was.id).filter((b) => !isPerson(b.last_writer)).map((b) => b.id))
        out.beats.push(...beatRows(was.id, p))
      }
      continue
    }
    const scene = scenes.find((s) => p.scene_heading && s.heading === p.scene_heading) ?? scenes[0]
    const id = ids[at]
    out.shots.push({
      id,
      fields: {
        storyboard_id: sb.id, rank: ranks[k++], kind: p.kind, duration_s: p.duration_s, camera: p.camera, status: 'planned',
        ...(scene ? { scene_id: scene.id } : {}), ...(follow ?? {}),
      },
      action: p.action,
      ...(direction ? { direction } : {}),
      writeText: true,
    })
    out.beats.push(...beatRows(id, p))
  }
  const named = new Set(planned.map((p) => p.id).filter(Boolean))
  const asked = new Set(openAsks(d).map(askedShot).filter(Boolean))
  for (const s of existing) {
    if (named.has(s.id) || isPerson(s.last_writer)) continue
    // Never silently: a shot something was made from, or whose scene is gone, stays until a person says Remove.
    const sceneGone = !!s.scene_id && !d.scenes[s.scene_id]
    if (sceneGone || framesOf(d, s.id).length || takesOf(d, s.id).length) {
      if (!asked.has(s.id)) out.asks.push(leftOutAsk(d, sb.id, s, sceneGone ? 'Its scene was taken out of the script.' : undefined))
      continue
    }
    out.dropShots.push(s.id)
    out.dropBeats.push(...beatsOf(d, s.id).map((b) => b.id))
  }
  return out
}

/** A shot's words as its fragment's prose: action blocks, then one direction block. */
function shotProse(d: ProductionDocument, row: ShotRow): Prose {
  const lines = [{ type: 'action', text: row.action }]
  if (row.direction) lines.push({ type: 'direction', text: row.direction.replace(/\n/g, ' ') })
  return proseFromText(d, lines)
}

/** The ref and key ids words mention (the flat `refs` a shot's text gives it). */
function mentionedIds(d: ProductionDocument, words: string): string[] {
  const ids: string[] = []
  for (const m of words.matchAll(/@([a-z][a-z0-9]{1,23}(?:_[a-z0-9][a-z0-9-]{0,31})?)/g)) {
    const t = refNamed(d, m[1]) ?? (m[1].includes('_') ? undefined : keyNamed(d, m[1]))
    if (t && !ids.includes(t.id)) ids.push(t.id)
  }
  return ids
}

/** Questions from earlier plans of this storyboard that are still open: a plan that lands answers them (UAT round 4 L4:
 *  "The script is empty. What should happen…" stayed "Waiting for you" after 5 shots were planned). */
export function earlierPlanAsks(d: ProductionDocument, sbId: string | undefined, jobId: string | undefined): string[] {
  if (!sbId) return []
  return Object.values(d.asks ?? {}).filter((a) => {
    if (a.state !== 'open' || !a.job_id || a.job_id === jobId || d.jobs[a.job_id]?.op !== 'shot_list') return false
    const asked = d.jobs[a.job_id]?.node?.id ?? a.node?.id
    return asked === sbId || answeredElsewhere(d, asked, [sbId])
  }).map((a) => a.id)
}

/** The plan written into a draft with its words as flat text (the snapshot store, and tests). */
export function applyShotList(d: ProductionDocument, job: Pick<Job, 'shots'> & Partial<Pick<Job, 'continuity'>>, ctx?: { storyboardId?: string; jobId?: string }): ShotListPlan {
  const sbId = boardToPlan(d, ctx?.storyboardId)?.id
  const plan = planOf(d, job, sbId)
  for (const id of plan.dropBeats) delete d.beats[id]
  for (const id of plan.dropShots) delete d.shots[id]
  for (const row of plan.shots) {
    const text = row.writeText
      ? { action: row.action, ...(row.direction ? { direction: row.direction } : {}), refs: mentionedIds(d, `${row.action} ${row.direction ?? ''}`), last_writer: 'dex' }
      : {}
    if (row.existing) {
      const s = d.shots[row.id]
      Object.assign(s, row.fields, text)
      if (row.writeText && !row.direction) delete s.direction
      if (row.follow) {
        if (row.follow.staging) s.staging = row.follow.staging
        else delete s.staging
        if (row.follow.continues_from) s.continues_from = row.follow.continues_from
        else delete s.continues_from
      }
      continue
    }
    d.shots[row.id] = { id: row.id, v: 1, field_v: {}, ...(row.fields as Omit<Shot, 'id' | 'v' | 'field_v'>), ...text }
  }
  for (const b of plan.beats) d.beats[b.id] = { id: b.id, v: 1, field_v: {}, ...b.fields, text: b.text, last_writer: 'dex' }
  for (const m of plan.stale) d.stale[m.id] = m
  for (const id of earlierPlanAsks(d, sbId, ctx?.jobId)) d.asks[id].state = 'withdrawn'
  if (sbId) syncTarget(d, sbId)
  // The continuity sheet the plan came with (features/claude-layer.clan item 12): frames and clips read it as Look lines.
  if (sbId && job.continuity && d.storyboards[sbId]) {
    d.storyboards[sbId].continuity = job.continuity
    if (ctx?.jobId) d.storyboards[sbId].continuity_job = ctx.jobId
  }
  for (const a of plan.asks) d.asks[a.id] = a
  // The words moved into the shots: nothing stays in the scenes (one owner per span).
  for (const sc of scenesOf(d, scriptOfStoryboard(d, sbId)?.id)) if (sc.text) sc.text = ''
  return plan
}

/** The leaf patches that turn a shot's camera into another (one per part). */
function cameraPatches(s: Shot, camera: Camera): Patch[] {
  const a = s.camera as unknown as Record<string, unknown>
  const b = camera as unknown as Record<string, unknown>
  const out: Patch[] = []
  for (const p of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (JSON.stringify(a[p]) === JSON.stringify(b[p])) continue
    out.push({ op: 'set', entity: 'shots', id: s.id, path: `camera/${p}`, value: (b[p] ?? null) as Patch['value'], base_version: s.v })
  }
  return out
}

/**
 * Dex's plan lands: on the CLAN store, through clan-store landPlan (the entities and the text move in one
 * undo step, one decision by dex citing the job); on the snapshot store, as flat text. Resolves the plan.
 */
export async function landShotList(store: DocumentStore, job: Job, ctx?: Extract<JobCtx, { for: 'shot_list' }>): Promise<ShotListPlan> {
  const cards: DirectorCard[] | undefined = job.director?.cards ?? ctx?.cards
  if (!(store instanceof ModelStore)) {
    const n = job.shots?.length ?? 0
    let plan: ShotListPlan = { shots: [], beats: [], dropShots: [], dropBeats: [], stale: [], asks: [] }
    await landUpdate(store, (x) => { plan = applyShotList(x, job, { ...ctx, jobId: job.jobId }) }, landingWhy(store, job.jobId, `${n} ${n === 1 ? 'shot' : 'shots'} for the storyboard`, cards))
    return plan
  }
  await store.flush()
  const d = store.get()
  const sbId = boardToPlan(d, ctx?.storyboardId)?.id
  const plan = planOf(d, job, sbId)
  const why = landingWhy(store, job.jobId, `${plannedWords(plan.shots.map((r) => ({ kind: r.fields.kind ?? r.existing?.kind })))} for the storyboard`, cards)
  const patches: Patch[] = []
  for (const row of plan.shots.filter((r) => r.existing)) {
    const s = row.existing!
    patches.push(...cameraPatches(s, row.fields.camera as Camera))
    if (s.duration_s !== row.fields.duration_s) patches.push({ op: 'set', entity: 'shots', id: s.id, path: 'duration_s', value: row.fields.duration_s as number, base_version: s.v })
    // A plan made with flags.storyboardContinuity: the shot's staging and the shot it continues from (absent: none).
    for (const f of row.follow ? (['staging', 'continues_from'] as const) : []) {
      if (s[f] !== row.follow![f]) patches.push({ op: 'set', entity: 'shots', id: s.id, path: f, value: row.follow![f] ?? null, base_version: s.v })
    }
  }
  for (const id of plan.dropBeats) patches.push({ op: 'delete', entity: 'beats', id, base_version: d.beats[id].v })
  for (const id of plan.dropShots) patches.push({ op: 'delete', entity: 'shots', id, base_version: d.shots[id].v })
  // The marks and the questions are part of the same step: undo takes the plan back with them.
  for (const m of plan.stale) patches.push({ op: 'create', entity: 'stale', id: m.id, value: m, base_version: 0 })
  for (const a of plan.asks) patches.push({ op: 'create', entity: 'asks', id: a.id, value: a, base_version: 0 })
  for (const id of earlierPlanAsks(d, sbId, job.jobId)) patches.push({ op: 'set', entity: 'asks', id, path: 'state', value: 'withdrawn', base_version: d.asks[id].v })
  // The storyboard and its film take the script's length with the plan (one source of truth for the film's length).
  if (sbId) {
    const want = filmTarget(d, sbId)
    if (d.storyboards[sbId] && d.storyboards[sbId].target_s !== want) patches.push({ op: 'set', entity: 'storyboards', id: sbId, path: 'target_s', value: want, base_version: d.storyboards[sbId].v })
    const v = videoOfStoryboard(d, sbId)
    if (v && v.target_s !== want) patches.push({ op: 'set', entity: 'videos', id: v.id, path: 'target_s', value: want, base_version: v.v })
    // The continuity sheet the plan came with, in the same undo step (features/claude-layer.clan item 12).
    if (job.continuity && d.storyboards[sbId]) {
      const sb = d.storyboards[sbId]
      patches.push({ op: 'set', entity: 'storyboards', id: sbId, path: 'continuity', value: job.continuity as unknown as Patch['value'], base_version: sb.v })
      patches.push({ op: 'set', entity: 'storyboards', id: sbId, path: 'continuity_job', value: job.jobId, base_version: sb.v })
    }
  }
  const landing: PlanLanding = {
    scenes: scenesOf(d, scriptOfStoryboard(d, sbId)?.id).map((s) => ({ id: s.id, remainder: EMPTY_PROSE })),
    shots: plan.shots.filter((r) => !r.existing).map((r) => ({ id: r.id, value: r.fields, prose: shotProse(d, r) })),
    beats: plan.beats.map((b) => ({ id: b.id, value: b.fields, prose: proseFromText(d, [{ type: b.fields.kind === 'line' ? 'dialogue' : 'action', text: b.text.replace(/\n/g, ' ') }]) })),
    patches,
  }
  const agent = why.agent ?? 'dex'
  if (!landing.shots.length && !landing.beats?.length && !patches.length && !plan.shots.some((x) => x.writeText)) return plan
  const r = await landPlan(store.bus, store.text, landing, {
    action: why.action, agent, ...(why.rationale ? { rationale: why.rationale } : {}), ...(why.cites ? { cites: why.cites } : {}),
  })
  if (!r.applied) throw new Error(`The plan could not land: ${[...r.refused.map((x) => x.message), ...r.conflicts.map((c) => `${c.entity} ${c.id} changed since`)].join('; ')}`)
  // A re-planned shot's words, when they are Dex's: part of the same undo step.
  for (const row of plan.shots.filter((x) => x.existing && x.writeText)) {
    await store.text.replace('shot', row.id, shotProse(store.bus.doc() as unknown as ProductionDocument, row), agent, { label: why.action, joinStep: true })
  }
  await store.flush() // the store shows what the buses hold now
  return plan
}

/** A plan's shots in words, the end card apart: the Shots count is of drawn shots (final click-through 2026-12-12: "Planned 4
 *  shots" for Shots 3), so "3 shots and an end card". Pure. */
export function plannedWords(shots: readonly { kind?: unknown }[]): string {
  const n = shots.filter((s) => s.kind !== 'end_card').length
  const cards = shots.length - n
  return `${n} ${n === 1 ? 'shot' : 'shots'}${cards ? ' and an end card' : ''}`
}

/** The storyboard and its film at the length of the script that drives them (a draft write). */
function syncTarget(d: ProductionDocument, sbId: string) {
  const want = filmTarget(d, sbId)
  if (d.storyboards[sbId]) d.storyboards[sbId].target_s = want
  const v = videoOfStoryboard(d, sbId)
  if (v) d.videos[v.id].target_s = want
}
