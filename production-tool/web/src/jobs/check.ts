// Claude looks at a picture the Producer made (features/pt-producer.clan): the right people and no others, on model,
// the place and the light. A job of op `frame` with `input.check` and nothing else in its input (relay
// picture_check.v1): one vision call, nothing made, no provider's model to pick. Its answer is `job.check`: pass, fix
// (with the words to make it again with) or unverifiable (the check could not tell; its problems may say why, and it is
// never a reason to make the picture again).

import type { CheckInput, Job, JobInput, PictureCheck, StoryboardCheck, StoryboardCheckInput } from '../contracts/types'

export type { CheckInput, PictureCheck, StoryboardCheck, StoryboardCheckInput } from '../contracts/types'

/** At most this many characters in a check's `expect`. */
export const EXPECT_MAX = 4000
/** At most this many references go with a check, as with a frame. */
export const CHECK_REFS_MAX = 14

/** At most this many frames go in one storyboard check (relay-api JobInput.check frames maxItems). */
export const STORYBOARD_FRAMES_MAX = 12
/** At most this many characters of one frame's `expect` in a storyboard check. */
export const STORYBOARD_EXPECT_MAX = 1500
/** The highest shot number a storyboard check takes (relay-api JobInput.check frames[].n maximum). */
export const STORYBOARD_N_MAX = 24
/** At most this many characters of the script a storyboard check reads. */
export const STORYBOARD_SCRIPT_MAX = 4000

const isStoryboard = (c: CheckInput | StoryboardCheckInput | undefined): c is StoryboardCheckInput => c?.kind === 'storyboard'

/** The picture check a job input carries, if it is one (a storyboard check is not: storyboardCheckOfInput). */
export const checkOfInput = (input: Pick<JobInput, 'check'> | undefined): CheckInput | undefined => (isStoryboard(input?.check) ? undefined : input?.check)

/** The storyboard check a job input carries, if it is one (features/pt-storyboard-continuity.clan). */
export const storyboardCheckOfInput = (input: Pick<JobInput, 'check'> | undefined): StoryboardCheckInput | undefined => (isStoryboard(input?.check) ? input!.check as StoryboardCheckInput : undefined)

/** Is this job input a picture check (never sent on Auto, never given the node's context, never landed as a frame)? */
export const isCheckInput = (input: Pick<JobInput, 'check'> | undefined): boolean => !!input?.check

/** A check job's input: the check block and nothing else. */
export function checkJobInput(check: CheckInput): JobInput {
  const refs = check.refs?.slice(0, CHECK_REFS_MAX)
  return {
    check: {
      picture: check.picture, kind: check.kind, expect: check.expect.trim().slice(0, EXPECT_MAX),
      ...(refs?.length ? { refs } : {}), ...(check.previous ? { previous: { problems: check.previous.problems.slice(0, 8) } } : {}),
      ...(check.before ? { before: check.before } : {}), ...(check.staging?.trim() ? { staging: check.staging.trim().slice(0, 600) } : {}),
    },
  }
}

/** A storyboard check's job input (features/pt-storyboard-continuity.clan): the frames in order, at most
 *  STORYBOARD_FRAMES_MAX, and the script. */
export function storyboardCheckJobInput(check: StoryboardCheckInput): JobInput {
  const frames = check.frames.filter((f) => Number.isInteger(f.n) && f.n >= 1 && f.n <= STORYBOARD_N_MAX).slice(0, STORYBOARD_FRAMES_MAX).map((f) => ({ n: f.n, picture: f.picture, expect: f.expect.trim().slice(0, STORYBOARD_EXPECT_MAX) }))
  const script = check.script?.trim().slice(0, STORYBOARD_SCRIPT_MAX)
  return { check: { kind: 'storyboard', frames, ...(script ? { script } : {}) } }
}

/** A finished storyboard check's answer: each problem with its frame's shot number and the words to redraw it with; a
 *  problem without a number or words is left out. A verdict the web does not know reads as unverifiable. */
export function storyboardCheckOf(job: Pick<Job, 'check'> | undefined): StoryboardCheck | undefined {
  const c = job?.check as Partial<StoryboardCheck> | undefined
  if (!c) return undefined
  const verdict = c.verdict === 'pass' || c.verdict === 'fix' ? c.verdict : 'unverifiable'
  const problems = (Array.isArray(c.problems) ? c.problems : []).flatMap((p) => {
    const x = p as Partial<StoryboardCheck['problems'][number]> | undefined
    if (!x || typeof x.n !== 'number' || typeof x.fixWords !== 'string' || !x.fixWords.trim()) return []
    return [{ n: x.n, problem: typeof x.problem === 'string' ? x.problem.trim().slice(0, 500) : '', fixWords: x.fixWords.trim().slice(0, 1000) }]
  }).slice(0, STORYBOARD_FRAMES_MAX)
  const by = c.by === 'claude' ? 'claude' : 'none'
  const why = by === 'none' && typeof c.why === 'string' && c.why.trim() ? c.why.trim().slice(0, 300) : undefined
  return { verdict, problems, by, ...(why ? { why } : {}) }
}

/** A finished job's check, if it carries one. A verdict the web does not know reads as unverifiable. */
export function checkOf(job: Pick<Job, 'check'> | undefined): PictureCheck | undefined {
  const c = job?.check as PictureCheck | undefined
  if (!c) return undefined
  const verdict = c.verdict === 'pass' || c.verdict === 'fix' ? c.verdict : 'unverifiable'
  const problems = Array.isArray(c.problems) ? c.problems.filter((p): p is string => typeof p === 'string').slice(0, 8) : []
  const fixWords = typeof c.fixWords === 'string' && c.fixWords.trim() ? c.fixWords.trim().slice(0, 1000) : undefined
  const by = c.by === 'claude' ? 'claude' : 'none'
  const why = by === 'none' && typeof c.why === 'string' && c.why.trim() ? c.why.trim().slice(0, 300) : undefined
  return { verdict, problems, ...(fixWords ? { fixWords } : {}), by, ...(why ? { why } : {}) }
}
