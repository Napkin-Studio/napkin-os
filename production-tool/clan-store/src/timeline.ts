// The Edit room's timeline arithmetic (features/make-and-edit.clan), pure and shared:
//
//   adTimeToSource   a moment of the ad (ad time) as the clip under it and the moment of its footage
//                    (source time): what 'Change this part…' maps a mark through. Twin: relay
//                    time_rules.ad_time_to_source; both pass contracts/examples/timeline.json.
//   compileTimeline  a video's timeline as the one plan the preview plays and stitch renders
//                    (relay-api TimelinePlan, with each clip's footage as its sha256 for the web to
//                    turn into an assetRef).
//
// A clip lasts (out_s - in_s) / speed + hold_s (integrity.ts itemLength). V1 is the film; V2 plays over
// it; text lies over both.

import { itemLength, type TimelineItemLike } from './integrity'

const r3 = (x: number) => Math.round(x * 1000) / 1000
const EPS = 1e-9

export interface TimelineItem extends TimelineItemLike {
  follows?: { box_id?: string; shot_id?: string }
  fade_in_s?: number
  fade_out_s?: number
  transition_in?: { kind: 'cut' | 'dissolve' | 'dip_black' | 'dip_white'; s?: number }
  opacity?: number
  words?: string
  style?: 'caption' | 'title' | 'super'
}
export interface EndCard { headline?: string; line: string; cta?: string; legal?: string; bg: string; logo_asset?: string; s: number; transition_in?: TimelineItem['transition_in'] }
export interface TimelineVideo { timeline: Record<string, TimelineItem>; end_card?: EndCard }

export interface SourceMoment {
  item_id: string
  track: 'V1' | 'V2'
  generation_id?: string
  asset?: string
  /** The moment of the clip's footage, in its generation's own time. */
  source_s: number
  /** True while the clip holds its last frame (hold_s): source_s is then its out_s. */
  held: boolean
  shot_id?: string
  box_id?: string
}

/**
 * The clip seen at ad time `adS` and the moment of its footage there: V2 over V1 (the one that starts
 * last, when two overlap), and at a cut the incoming clip (a clip's start is inside it, its end is not).
 * source_s = in_s + (adS - start_s) * speed, and out_s while the last frame is held. null over a gap, the
 * end card or past the end.
 */
export function adTimeToSource(timeline: Record<string, TimelineItem>, adS: number): SourceMoment | null {
  const under = (track: 'V1' | 'V2') => Object.entries(timeline)
    .filter(([, i]) => i.track === track && i.source && i.start_s !== undefined)
    .filter(([, i]) => adS >= i.start_s! - EPS && adS < i.start_s! + itemLength(i) - EPS)
    .sort(([ak, a], [bk, b]) => b.start_s! - a.start_s! || (ak < bk ? 1 : -1))[0]
  const hit = under('V2') ?? under('V1')
  if (!hit) return null
  const [id, item] = hit
  const src = item.source!
  const into = Math.max(0, adS - item.start_s!) * (item.speed ?? 1)
  const held = src.in_s + into > src.out_s + EPS
  return {
    item_id: id,
    track: item.track as 'V1' | 'V2',
    ...(src.generation_id ? { generation_id: src.generation_id } : {}),
    ...(src.asset ? { asset: src.asset } : {}),
    source_s: r3(held ? src.out_s : src.in_s + into),
    held,
    ...(item.follows?.shot_id ? { shot_id: item.follows.shot_id } : {}),
    ...(item.follows?.box_id ? { box_id: item.follows.box_id } : {}),
  }
}

/** One clip of a compiled plan: TimelinePlan.clips with its footage as a sha256 (and where it came from). */
export interface PlanClip {
  item_id: string
  generation_id?: string
  sha256: string
  startS: number
  inS: number
  outS: number
  speed?: number
  holdS?: number
  fadeInS?: number
  fadeOutS?: number
  transitionIn?: { kind: 'dissolve' | 'dip_black' | 'dip_white'; s: number }
}
export interface PlanText { item_id: string; words: string; style: 'caption' | 'title' | 'super'; fromS: number; toS: number; fadeInS?: number; fadeOutS?: number }
export interface PlanEndCard { headline?: string; line: string; cta?: string; legal?: string; bg: string; logo_sha256?: string; s: number; transitionIn?: PlanClip['transitionIn'] }
/** An audio file linked into the Film as a track (features/pt-media-inputs.clan, part 3), as the web reads it from the link. */
export interface TrackSource {
  link_id: string
  media_id: string
  sha256: string
  /** The file's length. */
  duration_s: number
  /** Where it starts under the film, in ad time (the link's start_s; absent 0). */
  start_s?: number
  /** Its one level (the link's gain_db; absent 0 dB). */
  gain_db?: number
}
/** A track of a compiled plan: TimelinePlan.tracks with its file as a sha256, cut to the film. */
export interface PlanTrack {
  link_id: string
  media_id: string
  sha256: string
  startS: number
  inS: number
  outS: number
  gainDb: number
}
export interface CompiledTimeline {
  clips: PlanClip[]
  texts: PlanText[]
  endCard?: PlanEndCard
  /** Tracks under the film, each cut to end with it; a track that would start at or after the end is left out. */
  tracks: PlanTrack[]
  /** The film before the studio's roll-up card: the last V1 clip's end plus the end card. */
  lengthS: number
  /** V1 clips left out because their generation has no footage yet (making, failed or gone). */
  missing: string[]
}

/** The default length of a dissolve or dip whose length is not set (stitch TRANSITION_S). */
export const TRANSITION_S = 0.5

function transitionOf(t: TimelineItem['transition_in']): PlanClip['transitionIn'] | undefined {
  if (!t || t.kind === 'cut') return undefined
  const s = t.s ?? TRANSITION_S
  return s > 0 ? { kind: t.kind, s } : undefined
}

/**
 * A video's timeline as one plan: V1's clips in start order with their footage, the texts in time order,
 * the end card after the last clip, and the film's length. The preview plays this plan and stitch renders
 * it (relay-api TimelinePlan: the web turns each sha256 into an assetRef), so they never drift. V2 joins in
 * P3. A clip whose generation has no footage is left out and named in `missing`. `trackSources`: the audio files linked
 * into the Film as tracks, laid under it at their start and level (compileTracks).
 */
export function compileTimeline(
  video: TimelineVideo,
  generations: Record<string, { asset?: string; state?: string }>,
  trackSources: readonly TrackSource[] = [],
): CompiledTimeline {
  const clips: PlanClip[] = []
  const missing: string[] = []
  const v1 = Object.entries(video.timeline ?? {})
    .filter(([, i]) => i.track === 'V1' && i.source && i.start_s !== undefined)
    .sort(([ak, a], [bk, b]) => a.start_s! - b.start_s! || (ak < bk ? -1 : 1))
  let end = 0
  for (const [id, i] of v1) {
    const src = i.source!
    const g = src.generation_id ? generations[src.generation_id] : undefined
    const sha = src.asset ?? (g?.state === 'ready' || (g && g.state === undefined) ? g.asset : undefined)
    if (!sha) {
      missing.push(id)
      continue
    }
    const transition = transitionOf(i.transition_in)
    clips.push({
      item_id: id,
      ...(src.generation_id ? { generation_id: src.generation_id } : {}),
      sha256: sha,
      startS: r3(i.start_s!),
      inS: src.in_s,
      outS: src.out_s,
      ...(i.speed !== undefined && i.speed !== 1 ? { speed: i.speed } : {}),
      ...(i.hold_s ? { holdS: i.hold_s } : {}),
      ...(i.fade_in_s ? { fadeInS: i.fade_in_s } : {}),
      ...(i.fade_out_s ? { fadeOutS: i.fade_out_s } : {}),
      ...(transition && clips.length ? { transitionIn: transition } : {}),
    })
    end = Math.max(end, i.start_s! + itemLength(i))
  }
  const texts: PlanText[] = Object.entries(video.timeline ?? {})
    .filter(([, i]) => i.track === 'text' && i.words && i.style && i.from_s !== undefined && i.to_s !== undefined)
    .sort(([ak, a], [bk, b]) => a.from_s! - b.from_s! || (ak < bk ? -1 : 1))
    .map(([id, i]) => ({
      item_id: id, words: i.words!, style: i.style!, fromS: i.from_s!, toS: i.to_s!,
      ...(i.fade_in_s ? { fadeInS: i.fade_in_s } : {}),
      ...(i.fade_out_s ? { fadeOutS: i.fade_out_s } : {}),
    }))
  const card = video.end_card
  let endCard: PlanEndCard | undefined
  if (card) {
    const transition = transitionOf(card.transition_in)
    endCard = {
      ...(card.headline ? { headline: card.headline } : {}),
      line: card.line,
      ...(card.cta ? { cta: card.cta } : {}),
      ...(card.legal ? { legal: card.legal } : {}),
      bg: card.bg,
      ...(card.logo_asset ? { logo_sha256: card.logo_asset } : {}),
      s: card.s,
      ...(transition && clips.length ? { transitionIn: transition } : {}),
    }
  }
  const lengthS = r3(end + (card?.s ?? 0))
  return { clips, texts, ...(endCard ? { endCard } : {}), lengthS, tracks: compileTracks(trackSources, lengthS), missing }
}

/** The most tracks one film carries (relay-api TimelinePlan.tracks maxItems). */
export const MAX_TRACKS = 8

/**
 * The tracks under a film of `lengthS`: each plays its file from its start until the file or the film ends (inS 0;
 * outS the shorter of its length and the time left), at its level. A track that would start at or after the end, or
 * has no length, is left out. Order as given (the web lists them by link, oldest first: Track 1 is the first linked).
 */
export function compileTracks(sources: readonly TrackSource[], lengthS: number): PlanTrack[] {
  const out: PlanTrack[] = []
  for (const t of sources) {
    const startS = r3(Math.max(0, t.start_s ?? 0))
    const outS = r3(Math.min(t.duration_s, lengthS - startS))
    if (outS <= 0.01 || out.length >= MAX_TRACKS) continue
    out.push({ link_id: t.link_id, media_id: t.media_id, sha256: t.sha256, startS, inS: 0, outS, gainDb: t.gain_db ?? 0 })
  }
  return out
}
