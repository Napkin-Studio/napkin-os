// A person's note to the Set agent, in points (features/set-agent.clan; UAT 2026-12-21 R33). One call has to answer
// inside the relay's time, and a five-point note ran past it with nothing kept. So a note of several listed points goes
// in parts, each its own call on the copy the part before left, and a part that still runs out of time is halved. Pure.

/** The most a call's words may be (relay-api JobInput.setPlan words ≤ 2000). */
export const MAX_WORDS = 2000
/** A note with this many listed points goes in parts from the start. */
export const SPLIT_AT = 4
/** The most parts a note starts in (spend: each is a call): a longer note has more points in each. */
export const MAX_PARTS = 4

/** What the person listed: the lines before the first point, and the points. `listed`: they wrote a list (marks, numbers
 *  or a line each), not running sentences. */
export interface Note { intro: string; points: string[]; listed: boolean }
/** Some of a note's points, asked for in one call. */
export interface Part { points: string[] }

const MARK = /^\s*(?:[-*•–—]|\(?\d{1,2}[.)]|\(?[a-h]\))\s+/i

/** A note's points: marked lines, else "1. … 2. …" in one line, else a line each, else its sentences. */
export function pointsOf(words: string): Note {
  const text = words.trim()
  const lines = text.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
  if (lines.filter((l) => MARK.test(l)).length > 1) {
    const intro: string[] = [], points: string[] = []
    for (const l of lines) {
      if (MARK.test(l)) points.push(l.replace(MARK, ''))
      else if (points.length) points[points.length - 1] += ` ${l}`
      else intro.push(l)
    }
    return { intro: intro.join(' '), points, listed: true }
  }
  // "1. widen the aisle 2. move the bar": numbers that count up from 1
  const at: { from: number; to: number }[] = []
  for (const m of text.matchAll(/(?:^|\s)\(?(\d{1,2})[.)]\s+/g)) if (Number(m[1]) === at.length + 1) at.push({ from: m.index, to: m.index + m[0].length })
  if (at.length > 1) return { intro: text.slice(0, at[0]!.from).trim(), points: at.map((a, i) => text.slice(a.to, at[i + 1]?.from).trim()).filter(Boolean), listed: true }
  if (lines.length > 1) return { intro: '', points: lines, listed: true }
  const sentences = text.split(/(?<=[.!?;])\s+(?=[A-Z“"'])/).map((x) => x.trim()).filter(Boolean)
  return { intro: '', points: sentences, listed: false }
}

/** The parts a note starts in: whole, unless it lists SPLIT_AT points or more or is too long for one call. */
export function firstParts(note: Note, tooLong: boolean): Part[] {
  const n = note.points.length
  if (n < 2 || !(tooLong || (note.listed && n >= SPLIT_AT))) return [{ points: note.points }]
  const size = Math.max(2, Math.ceil(n / MAX_PARTS))
  const out: Part[] = []
  for (let i = 0; i < n; i += size) out.push({ points: note.points.slice(i, i + size) })
  return out
}

/** A part that ran out of time, as two: none when it is one point. */
export function halve(p: Part): Part[] {
  if (p.points.length < 2) return []
  const mid = Math.ceil(p.points.length / 2)
  return [{ points: p.points.slice(0, mid) }, { points: p.points.slice(mid) }]
}

/** The first `n` characters of a text, cut at a word. */
export function clip(text: string, n: number): string {
  if (text.length <= n) return text
  const head = text.slice(0, n - 1), at = head.lastIndexOf(' ')
  return `${(at > n * 0.6 ? head.slice(0, at) : head).replace(/[ ,;:.]+$/, '')}…`
}

/** What one part's call says: its points, and the rest of the note as context while it fits in `room` characters. */
export function partWords(note: Note, part: Part, room = MAX_WORDS): string {
  const rest = note.points.filter((p) => !part.points.includes(p))
  const now = `${note.intro ? `${note.intro}\n\n` : ''}Do only this part of a longer note now:\n${part.points.map((p) => `- ${p}`).join('\n')}`
  if (now.length > room) return clip(now, room)
  const head = '\n\nThe rest of the note, for context only (it is done separately, not now):'
  let out = now
  let first = true
  for (const p of rest) {
    const line = `${first ? head : ''}\n- ${clip(p, 200)}`
    if (out.length + line.length > room) break
    out += line
    first = false
  }
  return out
}

/** A part as the card's round line names it: "Widen the terrace to 9 m +1". */
export const partName = (p: Part): string => `“${clip(p.points[0] ?? '', 44)}”${p.points.length > 1 ? ` +${p.points.length - 1}` : ''}`
