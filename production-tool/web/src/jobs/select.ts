// Finding the job that belongs at a spot in the UI (pending or failed), and
// what a job sends about a shot and its names (contract 3).

import type { AssetRef, Id, JobInputRef, JobOfferRef, JobShot, NamedRef, ProductionDocument, Ratio, RefRole, Shot } from '../contracts/types'
import type { JobCtx, UiState } from '../doc/ui'
import { KEY_EXTRAS, MENTION, needsFront, NoFrontError } from '../lib/names'
import { type FilmFrame, type ScopeItem } from '../model/scope'
import { beatsOf, jobsList, refName, refNamed, refsList, shotSubjects } from '../model/selectors'
import type { Relay } from '../relay'
import { assetRef } from './assets'
import { isActive, jobCtx } from './runner'
import { candidateInputs, jobCandidates, type Candidate, type CandidateOpts } from './candidates'
import { storyRole } from '../set/pictureRole'
import { viewAbout } from '../set/views/about'

/** The newest job matching `match` that is still running, or failed and not cleared. */
export function jobAt(doc: ProductionDocument, ui: Pick<UiState, 'jobs'>, match: (ctx: JobCtx) => boolean): string | undefined {
  const jobs = jobsList(doc)
  for (let i = jobs.length - 1; i >= 0; i--) {
    const j = jobs[i]
    const ctx = jobCtx(doc, ui, j.id)
    if (!ctx || ctx.dismissed || !match(ctx)) continue
    if (isActive(j.state) || j.state === 'failed' || j.state === 'cancelled') return j.id
  }
  return undefined
}

export function isRunning(doc: ProductionDocument, jobId: string | undefined): boolean {
  if (!jobId) return false
  const j = doc.jobs[jobId]
  return !!j && isActive(j.state)
}

/** Still being made by the relay: running, and not "uncertain". An uncertain job waits on the
 *  participant (Stop waiting / Try again on its card), so it holds no lock on Make clips or
 *  Render ad (it held them for ever, 2026-10-09). */
export function isMoving(doc: ProductionDocument, jobId: string | undefined): boolean {
  if (!isRunning(doc, jobId)) return false
  return doc.jobs[jobId!].state !== 'uncertain'
}

/** The views a whole character sends after its front, in this order; then its other variants as named. */
const VIEW_ORDER = ['three-quarter', 'side', 'back']

/** The pictures a bare @key sends: its front, then three-quarter, side, back, then the rest as named
 *  (up to KEY_EXTRAS more). Throws NoFrontError when the key has no front. */
function keyPictures(doc: ProductionDocument, key: string): NamedRef[] {
  const mine = refsList(doc).filter((r) => r.key === key && r.asset)
  // A key that needs no front (a logo: UAT round 4 F32) leads with its first picture.
  const front = mine.find((r) => r.variant === 'front') ?? (needsFront(doc, key) ? undefined : mine[0])
  if (!front) throw new NoFrontError(key)
  const rank = (r: NamedRef) => (VIEW_ORDER.includes(r.variant) ? VIEW_ORDER.indexOf(r.variant) : VIEW_ORDER.length + mine.indexOf(r))
  return [front, ...mine.filter((r) => r !== front).sort((a, b) => rank(a) - rank(b)).slice(0, KEY_EXTRAS)]
}

/** The pictures a subject (bare key or key_variant) sends; [] for a name no picture has. */
export function subjectPictures(doc: ProductionDocument, subject: string): NamedRef[] {
  if (!subject.includes('_')) return refsList(doc).some((r) => r.key === subject && r.asset) ? keyPictures(doc, subject) : []
  const r = refNamed(doc, subject)
  return r?.asset ? [r] : []
}

/** The named pictures someone's words mention (@maya_front, or a bare @maya), in order, once each. */
export function mentionedPictures(doc: ProductionDocument, text: string): NamedRef[] {
  const found: NamedRef[] = []
  for (const m of text.matchAll(MENTION)) {
    let name = m[1]
    // "@maya_front-on" may be @maya_front followed by "-on": take the longest known name.
    while (name.includes('_') && !refNamed(doc, name) && name.includes('-')) name = name.slice(0, name.lastIndexOf('-'))
    for (const r of subjectPictures(doc, name)) if (!found.includes(r)) found.push(r)
  }
  return found
}

/** A named ref as a job input. Its role is its own (a set's picture's as the Set path reads it, set/pictureRole.ts); a
 *  Set view goes with its words (set/views/about.ts); the relay makes the wire tag. */
export async function namedInput(relay: Relay, doc: ProductionDocument, r: NamedRef): Promise<JobInputRef> {
  if (!r.asset) throw new Error(`@${refName(r)} has no picture.`)
  const origin = doc.assets[r.asset]?.origin
  const kind = origin === 'drawn' ? 'drawing' : origin === 'generated' || origin === 'mock' ? 'generated' : 'picture'
  const about = viewAbout(doc, r.id)
  return { id: r.id, name: refName(r), role: storyRole(doc, r.id, r.role), ...(r.label ? { label: r.label } : {}), ...(about ? { about } : {}), kind, asset: await assetRef(relay, r.asset) }
}

/** A picture on the canvas with no name (a drawing, a generated image, a dropped picture) as a job input
 *  (features/pt-dex-context.clan): role `other`, so the relay sends it as an object (Runway subject "object"),
 *  never a person, unless the words say it is one (Dex decides, director.v15). It went as `character` before,
 *  and a drawn product reached Runway as subject "human" (UAT Dex audit, 2026-11-21). `role` character: the
 *  person marked it as a person in the Generate tray (features/pt-canvas-r1.clan). */
export function unnamedInput(id: Id, kind: 'pic' | 'drawn' | 'gen', asset: AssetRef, role: 'other' | 'character' = 'other'): JobInputRef {
  return { id, role, kind: kind === 'drawn' ? 'drawing' : kind === 'gen' ? 'generated' : 'picture', asset }
}

/** An asset-bearing scope item (a linked frame, a rendered ad, a format set's master) as a job input:
 *  a picture a generation can build on, under `role`, so storyboard references reach the job too, not
 *  only character refs — they showed as linked in the inputs strip but were dropped (owner 2026-11-04). */
export async function assetInput(relay: Relay, doc: ProductionDocument, it: ScopeItem, role: RefRole): Promise<JobInputRef> {
  if (!it.asset) throw new Error('This input has no picture.')
  const origin = doc.assets[it.asset]?.origin
  const kind = origin === 'drawn' ? 'drawing' : origin === 'generated' || origin === 'mock' ? 'generated' : 'picture'
  return { id: it.id, role, ...(it.label ? { label: it.label.slice(0, 120) } : {}), kind, asset: await assetRef(relay, it.asset) }
}

/** The pictures one request carries at most (relay-api JobInput.refs maxItems). */
export const REQUEST_REFS_MAX = 14

/** A Film frame offered to a job: the frame, and the linked Film (or ad render) it came in through. */
export interface FrameOffer { frame: FilmFrame; item: ScopeItem }

/**
 * The Film frames a scope offers (features/pt-link-anything.clan, owner 2026-12-10: Claude decides how many of a Film's
 * frames to use): every chosen shot frame of each linked Film, or of the film an ad render is of, each picture once, in
 * the order they come in and each Film's shot order, so the frames nearest a Film's start are offered first.
 */
export function offeredFrames(doc: ProductionDocument, items: readonly ScopeItem[]): FrameOffer[] {
  const out: FrameOffer[] = []
  const seen = new Set<string>()
  for (const item of items) {
    // A Film, an ad render, or a video file linked as an input (its read's stills; features/pt-media-inputs.clan).
    if ((item.kind !== 'video' && item.kind !== 'render' && item.kind !== 'media') || item.via === 'mention') continue
    for (const frame of item.frames ?? []) {
      // Only pictures: never a render's mp4 or anything that is not an image.
      if (seen.has(frame.asset) || (doc.assets?.[frame.asset] && doc.assets[frame.asset].kind !== 'image')) continue
      seen.add(frame.asset)
      out.push({ frame, item })
    }
  }
  return out
}

/** "Film · First Light · shot 2": what Claude and History call an offered frame. */
export function frameLabel(doc: ProductionDocument, o: FrameOffer): string {
  if (o.item.kind === 'media') return `${doc.media?.[o.item.id]?.file_name ?? 'Video file'} · ${o.frame.atS !== undefined ? `${o.frame.atS.toFixed(1)} s` : `still ${o.frame.n}`}`.slice(0, 60)
  const film = o.item.kind === 'render' ? doc.videos?.[doc.renders?.[o.item.id]?.video_id ?? '']?.title : doc.videos?.[o.item.id]?.title
  const name = film?.trim() && film.trim().toLowerCase() !== 'film' && film.trim().toLowerCase() !== 'video' ? `Film · ${film.trim()}` : 'Film'
  return `${name} · shot ${o.frame.n}`.slice(0, 60)
}

/** Where a shot's picture comes from (owner 2026-10-15, features/canvas-nodes.clan; features/pt-claude-picks.clan): its
 *  words name it (the shot's text, or the person's words for this send), it is linked into the shot, Claude added it to
 *  the take being made again, or it is in reach and offered: Claude may add it only with a reason. */
export type ShotRefFrom = 'words' | 'linked' | 'kept' | 'offered'

export interface ShotRef { ref: NamedRef; from: ShotRefFrom }

/**
 * A shot's named pictures as jobs/candidates.ts jobCandidates decides them (the one rule): first the required (a bare
 * @key is its front alone), then the offered named ones (a key's other views, the storyboard's references), less what the
 * person unticked (`declined`). Film frames are offered too but are not named pictures, so they are not here. A name with
 * no picture throws, as before.
 */
export function shotRefSet(doc: ProductionDocument, shot: Shot, text = '', declined: readonly Id[] = []): ShotRef[] {
  const c = jobCandidates(doc, { kind: 'shot', shot }, 'frame', text, { ui: { declinedAdds: { [shot.id]: [...declined] } } })
  const from = (x: Candidate): ShotRefFrom => (x.kept ? 'kept' : x.from === 'from its words' ? 'words' : 'linked')
  return [
    ...c.required.flatMap((x) => (doc.refs[x.id] ? [{ ref: doc.refs[x.id], from: from(x) }] : [])),
    ...c.offered.flatMap((x) => (doc.refs[x.id] ? [{ ref: doc.refs[x.id], from: 'offered' as const }] : [])),
  ]
}

/** A shot's job pictures (JobInput.refs and JobInput.offered), from jobCandidates: what is asked for, and, while the switch
 *  is on (the step's Claude decides, jobs/decides.ts), everything else in reach for Claude to pick from. `kept`: the pictures Claude
 *  added to the take being made again (jobs/candidates.ts keptForRemake). */
export async function refsFor(relay: Relay, doc: ProductionDocument, shot: Shot, text?: string, opts: CandidateOpts = {}): Promise<{ refs: JobInputRef[]; offered: JobOfferRef[] }> {
  return candidateInputs(relay, doc, jobCandidates(doc, { kind: 'shot', shot }, 'frame', text ?? '', opts))
}

/** Every named picture, for the shot list: the director picks the names each shot shows (jobCandidates' plan). */
export async function allNamed(relay: Relay, doc: ProductionDocument, keep: (r: NamedRef) => boolean = () => true): Promise<JobInputRef[]> {
  return (await candidateInputs(relay, doc, jobCandidates(doc, { kind: 'plan', keep }, 'shot_list'))).refs
}

export function ratioAspect(r: Ratio): number {
  const [a, b] = r.split(':').map(Number)
  return a / b
}

/** Beats that are words spoken: never sent to a frame or a clip. */
const SPOKEN = new Set(['line', 'vo'])

/**
 * The shot as a job sends it (relay-api JobShot): its flat text, its names as @subjects, its beats.
 * `forPicture` (a frame or a clip): the spoken beats stay out, because a model that is told the words
 * draws them (decided 2026-10-07, the FACET ad: a "Dialogue – …" caption box in shot 4's frame and every
 * clip from it). The shot list gets every beat.
 */
export function jobShot(doc: ProductionDocument, shot: Shot, forPicture = true): JobShot {
  const beats = beatsOf(doc, shot.id)
    .filter((b) => !forPicture || !SPOKEN.has(b.kind))
    .slice(0, 24)
    .map((b) => ({
      kind: b.kind, at_s: b.at_s, text: (b.text ?? '').slice(0, 500),
      ...(b.speaker ? { speaker: b.speaker } : {}), ...(b.parenthetical ? { parenthetical: b.parenthetical } : {}),
    }))
  return {
    id: shot.id,
    kind: shot.kind,
    duration_s: shot.duration_s,
    camera: shot.camera,
    action: (shot.action ?? '').slice(0, 600),
    ...(shot.direction ? { direction: shot.direction.slice(0, 4000) } : {}),
    ...(shot.direction_condensed ? { direction_condensed: shot.direction_condensed.text.slice(0, 1000) } : {}),
    refs: shotSubjects(doc, shot).slice(0, 14),
    ...(beats.length ? { beats } : {}),
  }
}
