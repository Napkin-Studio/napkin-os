// Video and audio sent as themselves (features/pt-media-inputs.clan, part 2). A Video file linked into a shot (or its
// storyboard, or a film that renders it) as motion, or an Audio file as a voice, goes to the clip AS ITSELF where the
// routed model's capability sheet says it takes that kind (model.media: WAN 3 beside a frame; Seedance, Hailuo and Omni
// only on a clip from words), its window cut once by the relay; everywhere else it goes as its card and its words (a motion
// with up to 3 of its stills offered to Claude, jobs/candidates motionStillCandidates)
// (jobs/context.ts). The relay checks the same limits before anything is paid; this side says them first, in the Shot
// Booth's trimmer and on Make.

import type { Config, Id, JobMedia, Link, MediaFile, MediaKind, MediaTake, ModelChoice, ProductionDocument, Sha256 } from '../contracts/types'
import { SHEETS } from '../contracts/load'
import { modelChoicesFor, modelLabel } from '../capabilities'
import type { Relay } from '../relay'
import { assetRef } from './assets'

type Doc = ProductionDocument
type Use = 'motion' | 'voice'

/** One media file a clip of a shot reads as motion or a voice, by the link that brings it. */
export interface ShotMedia {
  link: Link
  media: MediaFile
  use: Use
  /** The part that goes, in seconds of the file. */
  window: { inS: number; outS: number }
  seconds: number
  /** Where the link goes: the shot itself, its storyboard, or a film that renders it. */
  via: 'shot' | 'storyboard' | 'film'
}

const kindOf = (use: Use): MediaKind => (use === 'motion' ? 'video' : 'audio')
const r1 = (n: number) => Math.round(n * 10) / 10
export const secs = (n: number) => `${r1(n).toFixed(1)} s`

/** The window a link sends: its own, else the whole file. */
export function windowOf(l: Pick<Link, 'window'>, m: Pick<MediaFile, 'duration_s'>): { inS: number; outS: number } {
  const w = l.window
  return w && w.out_s > w.in_s ? { inS: w.in_s, outS: Math.min(w.out_s, m.duration_s || w.out_s) } : { inS: 0, outS: m.duration_s }
}

/** The window a new motion or voice link into a shot starts with: from the start, as long as the model takes (a voice: as
 *  long as the shot), never past the file. */
export function defaultWindow(m: Pick<MediaFile, 'duration_s'>, use: string, shotS?: number): { in_s: number; out_s: number } | undefined {
  const cap = use === 'voice' ? (shotS && shotS > 0 ? shotS : 15) : use === 'motion' ? 15 : 0
  if (!cap || !m.duration_s) return undefined
  return { in_s: 0, out_s: r1(Math.min(m.duration_s, cap)) }
}

/** The motion and voice media a clip of `shotId` reads: linked into the shot, its storyboard, or a film that renders it;
 *  the nearest link of each file wins. */
export function shotMedia(d: Doc, shotId: Id): ShotMedia[] {
  const shot = d.shots[shotId]
  if (!shot) return []
  const sb = shot.storyboard_id
  const links = Object.values(d.links ?? {}).filter((l) => l.from.kind === 'media' && (l.role === 'motion' || l.role === 'voice'))
  const films = new Set<Id>([
    ...Object.values(d.links ?? {}).filter((l) => l.role === 'renders' && l.from.id === sb).map((l) => l.to.id),
    ...(sb && d.storyboards[sb]?.video_id ? [d.storyboards[sb].video_id!] : []),
  ])
  const at = (l: Link): ShotMedia['via'] | null => (l.to.kind === 'shot' && l.to.id === shotId ? 'shot' : l.to.kind === 'storyboard' && l.to.id === sb ? 'storyboard' : l.to.kind === 'video' && films.has(l.to.id) ? 'film' : null)
  const order = { shot: 0, storyboard: 1, film: 2 } as const
  const out = new Map<Id, ShotMedia>()
  for (const l of links.sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const via = at(l)
    const m = d.media?.[l.from.id]
    if (!via || !m) continue
    const use = l.role as Use
    if (m.kind !== kindOf(use)) continue
    const window = windowOf(l, m)
    const had = out.get(m.id)
    if (had && order[had.via] <= order[via]) continue
    out.set(m.id, { link: l, media: m, use, window, seconds: r1(window.outS - window.inS), via })
  }
  return [...out.values()]
}

/** What a model takes of each kind, from its capability sheet (absent: none). */
export function takesOf(choice: ModelChoice | undefined): { video?: MediaTake; audio?: MediaTake } {
  if (!choice) return {}
  return SHEETS[choice.provider as keyof typeof SHEETS]?.models?.[choice.model]?.media ?? {}
}

/** Does the model take this kind as itself on this clip (beside a frame, or from words alone)? */
export function takes(choice: ModelChoice | undefined, kind: MediaKind, hasFrame: boolean): MediaTake | undefined {
  const t = takesOf(choice)[kind]
  return t && (hasFrame ? t.withFrame : t.withoutFrame) ? t : undefined
}

/** One media file on one clip: as itself, or as its words (a video's card and up to 3 stills offered, a voice's typed line). */
export interface SendLine { m: ShotMedia; itself: boolean }

export interface SendPlan {
  lines: SendLine[]
  /** What stops the clip on this model, in the person's words (each says what to change). */
  problems: string[]
  /** A model the agency allows that takes every motion and voice here as itself, when the one shown does not. */
  taker?: ModelChoice & { label: string }
  /** Every such model, in menu order (Auto picks among them). */
  takers?: (ModelChoice & { label: string })[]
}

const NAME: Record<Use, string> = { motion: 'motion', voice: 'voice' }

/**
 * What a clip of `shotId` on `choice` sends of its media, and what stops it: per kind at most `max` files and `totalS`
 * seconds; a model that needs words for audio with none; a voice longer than the shot (`shotS`). Only what goes as itself
 * is held to the model's limits: words never stop a job. The relay checks the same (relay media checks).
 */
export function sendPlan(d: Doc, shotId: Id, choice: ModelChoice | undefined, hasFrame: boolean, opts: { shotS?: number; words?: boolean; config?: Config } = {}): SendPlan {
  const items = shotMedia(d, shotId)
  const lines = items.map((m) => ({ m, itself: !!takes(choice, kindOf(m.use), hasFrame) }))
  const problems: string[] = []
  const label = modelLabel(choice?.provider, choice?.model) ?? 'This model'
  for (const use of ['motion', 'voice'] as const) {
    const t = takes(choice, kindOf(use), hasFrame)
    const going = lines.filter((x) => x.itself && x.m.use === use)
    if (!t || !going.length) continue
    const total = r1(going.reduce((s, x) => s + x.m.seconds, 0))
    if (going.length > t.max) problems.push(`${going.length} ${use === 'motion' ? 'videos' : 'voices'}: ${label} takes up to ${t.max}. Unlink one.`)
    if (total > t.totalS + 1e-6) problems.push(`${secs(total)} of ${NAME[use]}: ${label} takes up to ${t.totalS} s. Drag a handle to ${t.totalS} s or less.`)
    if (use === 'voice' && t.needsWords && opts.words === false) problems.push(`${label} takes a voice only with words: write the shot's line first.`)
  }
  const shotS = opts.shotS ?? d.shots[shotId]?.duration_s
  for (const x of lines) {
    if (x.m.use === 'voice' && shotS && x.m.seconds > shotS + 0.05) problems.push(`The voice is ${secs(x.m.seconds)}; the shot is ${r1(shotS)} s. Trim the voice or make the shot longer.`)
  }
  const kinds = [...new Set(items.map((m) => kindOf(m.use)))]
  const all = opts.config && kinds.length && lines.some((x) => !x.itself) ? mediaTakers(opts.config, kinds, hasFrame) : []
  const taker = all[0]
  return { lines, problems, ...(taker && (taker.model !== choice?.model || taker.provider !== choice?.provider) ? { taker, takers: all } : {}) }
}

/** The models the agency allows for a clip that take every kind as itself on this clip, in menu order. */
export function mediaTakers(config: Config, kinds: readonly MediaKind[], hasFrame: boolean): (ModelChoice & { label: string })[] {
  return modelChoicesFor('clip', config).filter((c) => kinds.every((k) => takes(c, k, hasFrame))).map((o) => ({ provider: o.provider, model: o.model, label: o.label }))
}

/** The first of them ("WAN 3"). */
export function mediaTaker(config: Config, kinds: readonly MediaKind[], hasFrame: boolean): (ModelChoice & { label: string }) | undefined {
  return mediaTakers(config, kinds, hasFrame)[0]
}

/** The motion and voice media for a clip's request (relay-api JobInput.media), each with its window, uploaded as it is.
 *  The relay decides what goes as itself on the model it runs; the rest goes as words. */
export async function clipJobMedia(relay: Relay, d: Doc, shotId: Id): Promise<JobMedia[]> {
  const out: JobMedia[] = []
  for (const x of shotMedia(d, shotId).slice(0, 6)) {
    const m = x.media
    const whole = x.window.inS <= 0.001 && x.window.outS >= m.duration_s - 0.001
    out.push({
      id: m.id, kind: m.kind, asset: await assetRef(relay, m.asset as Sha256, d), fileName: m.file_name, title: m.title, durationS: m.duration_s, use: x.use,
      ...(whole ? {} : { window: { inS: x.window.inS, outS: x.window.outS } }),
      ...(m.has_speech !== undefined ? { hasSpeech: m.has_speech } : {}), ...(m.words?.text?.trim() ? { words: m.words.text.trim() } : {}),
    })
  }
  return out
}

/** The tag a line wears in the tray (mock 07, 07b): "goes as itself", "as words + 3 stills", "as your words". */
export function lineTag(x: SendLine, stills = 0): string {
  if (x.itself) return 'goes as itself'
  if (x.m.use === 'motion') return stills ? `as words + ${stills} stills` : 'as words'
  return x.m.media.words?.text?.trim() ? 'as your words' : 'as its name and length'
}

/** Whether a clip offers its motions' stills (features/pt-media-inputs.clan, mock 07b): unless the picked model takes the
 *  video as itself on this clip. On Auto (no pick) they are offered: Claude adds a still only with a reason. */
export const offersMotionStills = (choice: ModelChoice | undefined, hasFrame: boolean): boolean => !takes(choice, 'video', hasFrame)
