// The ad's target length, set from the Script editor (features/script-editor.clan, decision
// "target-length-lives-on-the-chain"; ui-behaviour 3.10's length meter). The target is one value
// along the chain a script drives: the script's own target_s, the storyboard it drives (what Dex
// plans to, jobs/plan.ts) and that storyboard's video (what the ad renders to). Setting it here
// writes all three in one draft, so one updateDoc is one undo step and every reader agrees.

import type { Id, ProductionDocument } from '../contracts/types'
import { videoOfStoryboard } from '../model/selectors'
import { TARGETS } from '../lib/shots'

type Doc = ProductionDocument

/** The contract's bounds on every target_s (document.schema.json: integer, 1–600). */
export const MIN_TARGET_S = 1
export const MAX_TARGET_S = 600

/** A typed length as the contract stores it: whole seconds, 1–600; null when it is not a number. */
export function cleanTarget(v: number | string): number | null {
  const n = typeof v === 'number' ? v : Number(String(v).trim().replace(/\s*s$/i, ''))
  if (!Number.isFinite(n)) return null
  return Math.min(MAX_TARGET_S, Math.max(MIN_TARGET_S, Math.round(n)))
}

/** The lengths offered: the common ad lengths, and the current one when it is not among them. */
export function lengthChoices(current: number): number[] {
  const all = new Set<number>([...TARGETS, current])
  return [...all].sort((a, b) => a - b)
}

/** Set the target on a script, the storyboard it shows (`storyboardId`) and that storyboard's video. */
export function setScriptTarget(d: Doc, scriptId: Id, storyboardId: Id | undefined, seconds: number) {
  const s = cleanTarget(seconds)
  if (s === null) return
  if (d.scripts[scriptId]) d.scripts[scriptId].target_s = s
  const sb = storyboardId ? d.storyboards[storyboardId] : undefined
  if (!sb) return
  sb.target_s = s
  const v = videoOfStoryboard(d, sb.id)
  if (v) d.videos[v.id].target_s = s
}

/** The length an ask names, in whole seconds ("Cut it to 10 seconds", "make it 6s"), or null (F22). */
export function askedSeconds(words: string | undefined): number | null {
  const m = /\b(\d{1,3}(?:\.\d+)?)\s*(?:s|secs?|seconds?)\b/i.exec(words ?? '')
  return m ? cleanTarget(Number(m[1])) : null
}

/** What a film's length is said with: "20-second film", "a 30 second ad", "20s spot", "a :30", "30\"". */
const STATED = /(?:^|[^\w:.])(?::(\d{1,3})(?![\d.])|(\d{1,3})\s*(?:-|‐|‑|–)?\s*(?:s|secs?|seconds?|")(?![\w"]))/gi
/** A film word just after a length ("a 20-second film"), or one after a film word ("the film runs 20 seconds", "length: 30 s").
 *  A walkthrough, a fly-through, a reel or a trailer is the film too (UAT 2026-12-21 R49: "45-second walkthrough" was missed
 *  and the film was planned at 15 s). */
const FILM_WORDS = 'film|ad|advert|spot|video|commercial|cut|edit|tvc|clip|piece|walk-?through|fly-?through|reel|trailer|teaser|sizzle|animation|montage|storyboard'
const FILM_AFTER = new RegExp(`^\\s*(?:long\\s+)?(?:\\w+\\s+){0,2}?(?:${FILM_WORDS})\\b`, 'i')
const FILM_BEFORE = new RegExp(`\\b(?:${FILM_WORDS}|length|duration|runtime)\\b[^.\\n]{0,20}$`, 'i')

/**
 * The film's length a brief or a line states, in whole seconds, or null (final click-through 2026-12-12: "A 20-second
 * film" linked into a Film made a 15 s one). Only a length next to a film word counts ("a 20-second film", "a :30 spot",
 * "the film runs 20 seconds"): "Maeve pauses 3 seconds" is a moment, not the film. `format`: the words are a brief's
 * format, so the one length they give is the film's ("30 seconds, 16:9"). Pure.
 */
export function statedSeconds(words: string | undefined, opts: { format?: boolean } = {}): number | null {
  const text = words ?? ''
  const all = [...text.matchAll(STATED)].map((m) => {
    const lead = m[0].length - m[0].trimStart().length
    return { n: Number(m[1] ?? m[2]), film: !!m[1] || FILM_AFTER.test(text.slice(m.index! + m[0].length)) || FILM_BEFORE.test(text.slice(0, m.index! + lead)) }
  }).filter((x) => x.n > 0)
  const film = all.find((x) => x.film)
  if (film) return cleanTarget(film.n)
  const lengths = [...new Set(all.map((x) => x.n))]
  return opts.format && lengths.length === 1 ? cleanTarget(lengths[0]) : null
}

/** The person set the length on the chain the Film reads (the Script's length picker or an ask: "set the script length to
 *  N s"), for this script, storyboard or Film: their length stands. */
export function personSetLength(chain: readonly { action: string; targets?: string[]; actor?: string; agent?: string }[], d: Doc, ids: { scriptId?: Id; storyboardId?: Id; videoId?: Id }): boolean {
  const mine = [ids.scriptId, ids.storyboardId, ids.videoId].filter((x): x is Id => !!x)
  const current = (ids.scriptId ? d.scripts[ids.scriptId]?.target_s : undefined) ?? (ids.storyboardId ? d.storyboards[ids.storyboardId]?.target_s : undefined) ?? (ids.videoId ? d.videos[ids.videoId]?.target_s : undefined)
  return chain.some((e) => {
    const m = /^set the script length to (\d+) s$/.exec(e.action)
    if (!m) return false
    const targets = e.targets ?? []
    return targets.length ? targets.some((t) => mine.some((id) => t.includes(id))) : Number(m[1]) === current
  })
}
