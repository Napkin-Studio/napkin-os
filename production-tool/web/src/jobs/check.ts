// Claude looks at a picture the Producer made (features/pt-producer.clan): the right people and no others, on model,
// the place and the light. A job of op `frame` with `input.check` and nothing else in its input (relay
// picture_check.v1): one vision call, nothing made, no provider's model to pick. Its answer is `job.check`: pass, fix
// (with the words to make it again with) or unverifiable (the check could not tell; its problems may say why, and it is
// never a reason to make the picture again).

import type { CheckInput, Job, JobInput } from '../contracts/types'

export type { CheckInput, PictureCheck } from '../contracts/types'

/** At most this many characters in a check's `expect`. */
export const EXPECT_MAX = 4000
/** At most this many references go with a check, as with a frame. */
export const CHECK_REFS_MAX = 14

/** The check a job input carries, if it is a check. */
export const checkOfInput = (input: Pick<JobInput, 'check'> | undefined): CheckInput | undefined => input?.check

/** Is this job input a picture check (never sent on Auto, never given the node's context, never landed as a frame)? */
export const isCheckInput = (input: Pick<JobInput, 'check'> | undefined): boolean => !!input?.check

/** A check job's input: the check block and nothing else. */
export function checkJobInput(check: CheckInput): JobInput {
  const refs = check.refs?.slice(0, CHECK_REFS_MAX)
  return {
    check: {
      picture: check.picture, kind: check.kind, expect: check.expect.trim().slice(0, EXPECT_MAX),
      ...(refs?.length ? { refs } : {}), ...(check.previous ? { previous: { problems: check.previous.problems.slice(0, 8) } } : {}),
    },
  }
}

/** A finished job's check, if it carries one. A verdict the web does not know reads as unverifiable. */
export function checkOf(job: Pick<Job, 'check'> | undefined): Job['check'] {
  const c = job?.check
  if (!c) return undefined
  const verdict = c.verdict === 'pass' || c.verdict === 'fix' ? c.verdict : 'unverifiable'
  const problems = Array.isArray(c.problems) ? c.problems.filter((p): p is string => typeof p === 'string').slice(0, 8) : []
  const fixWords = typeof c.fixWords === 'string' && c.fixWords.trim() ? c.fixWords.trim().slice(0, 1000) : undefined
  const by = c.by === 'claude' ? 'claude' : 'none'
  const why = by === 'none' && typeof c.why === 'string' && c.why.trim() ? c.why.trim().slice(0, 300) : undefined
  return { verdict, problems, ...(fixWords ? { fixWords } : {}), by, ...(why ? { why } : {}) }
}
