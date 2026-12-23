// What the person already answered on a storyboard's frames (#543). Each frame is its own job, and the agent that writes it
// reads only that job: with one look doubt in every shot, it asked about each frame in turn, in new words each time. The
// answers go with every later frame as a note, so one answer settles the doubt for the rest (director.v21 reads a note of
// this kind as the person's own words). No contract change: JobInput.context carries it.

import type { Ask, Id, JobContext, ProductionDocument } from '../contracts/types'
import { purposeOf } from '../model/purpose'
import { shotNumber } from '../model/selectors'

type Doc = ProductionDocument

export const ANSWERED = 'Already answered'
/** At most this many answers, the newest first: a frame reads 2,400 characters of context in all, the brand's look before it. */
const ANSWERS_MAX = 3
const TEXT_MAX = 140

/** One line, cut at a word, with an @name said plainly: the frame may not be sent that picture. */
const plain = (t: string) => {
  const s = t.replace(/@([a-z][a-z0-9]*)(?:_([a-z0-9-]+))?/gi, (_, k: string, v?: string) => (v ? `${k} (${v})` : k)).replace(/\s+/g, ' ').trim()
  return s.length <= TEXT_MAX ? s : `${s.slice(0, TEXT_MAX - 1).replace(/\s+\S*$/, '')}…`
}

/** What the person chose, in words: the option's label, or what they typed. */
function chosen(a: Ask): string | undefined {
  const last = a.answers.at(-1)
  return last?.text?.trim() || (last?.option_id ? a.question.options.find((o) => o.id === last.option_id)?.label : undefined)
}

/** The answers given on a storyboard's frames, as one note for its next frame; undefined when there is none. */
export function answeredNote(d: Doc, storyboardId: Id | undefined): JobContext | undefined {
  const rows = Object.values(d.asks ?? {}).flatMap((a) => {
    // A recast (redraw or edit this picture) is about that one change, never the board.
    if (a.state !== 'answered' || a.question.kind === 'recast' || !a.job_id) return []
    const job = d.jobs?.[a.job_id]
    const p = job?.op === 'frame' ? purposeOf(job) : undefined
    const said = chosen(a)
    if (p?.for !== 'frame' || !said || !storyboardId || d.shots?.[p.shotId]?.storyboard_id !== storyboardId) return []
    return [{ at: a.answers.at(-1)?.at ?? '', line: `Shot ${shotNumber(d, p.shotId)}: asked "${plain(a.question.text)}", the person answered "${plain(said)}".` }]
  })
  if (!rows.length) return undefined
  const lines = rows.sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, ANSWERS_MAX).map((r) => r.line)
  return {
    kind: 'note', title: ANSWERED,
    text: `Answers the person gave on this storyboard. They hold for every frame of it: where this shot raises the same doubt, in any wording, do what was answered and do not ask again. This shot's own words come first, and an answer about something only another shot shows stays with that shot. ${lines.join(' ')}`,
  }
}
