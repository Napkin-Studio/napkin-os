// What the job tray lists (ui/JobTray.tsx): the jobs at work now, and the failed ones
// still waiting for the user, read from the same jobs and live states the cards read,
// so the tray's counts and the cards always agree. A job waiting for an answer
// (needs_input) is not at work: it waits for the person. Pure, for the tests.

import type { DocJob, JobState } from '../contracts/types'
import type { JobCtx, StageName } from '../doc/ui'
import { isActive } from '../jobs/runner'

/** What the tray says of a job waiting for an answer (ui-behaviour 5.2). */
export const WAITING = 'Waiting for you'

export interface TrayRow {
  job: DocJob
  state: JobState
  ctx?: JobCtx
  queuePosition?: number
}

export interface TrayGroups {
  working: TrayRow[]
  queued: number
  /** Jobs waiting for the person's answer to a question (needs_input): "Waiting for you". */
  waiting: TrayRow[]
  needsYou: TrayRow[]
}

export function trayGroups(jobs: DocJob[], ctxOf: (id: string) => JobCtx | undefined, liveOf: (id: string) => { state?: JobState; queuePosition?: number } | undefined): TrayGroups {
  const working: TrayRow[] = []
  const waiting: TrayRow[] = []
  const needsYou: TrayRow[] = []
  for (const job of jobs) {
    const live = liveOf(job.id)
    const state = live?.state ?? job.state
    const ctx = ctxOf(job.id)
    const row = { job, state, ctx, queuePosition: live?.queuePosition }
    if (state === 'needs_input') waiting.push(row)
    // Count a job as being made when EITHER the live state or the document state is active, so a clip the
    // document still reports as 'queued' (what the "waiting to start" status line reads) shows here too —
    // the tray and the status line were disagreeing while a clip was starting (owner 2026-11-04).
    else if (isActive(state) || isActive(job.state)) working.push(row)
    // A failure the user has not cleared or sent again (Retry and Try another model set dismissed).
    else if (state === 'failed' && ctx && !ctx.dismissed) needsYou.push(row)
  }
  return { working, queued: working.filter((r) => r.state === 'queued').length, waiting, needsYou }
}

/** The tray chip's words: '2 running · 1 queued · Waiting for you', 'Nothing running'. Failures are counted apart. */
export function trayLabel(g: TrayGroups): string {
  const running = g.working.length - g.queued
  const parts = [running && `${running} running`, g.queued && `${g.queued} queued`, g.waiting.length && WAITING].filter(Boolean)
  return parts.length ? parts.join(' · ') : 'Nothing running'
}

/** Where a job's card is: the stage, and the shot it belongs to. */
export function whereIs(job: Pick<DocJob, 'op'>, ctx: JobCtx | undefined): { stage: StageName; shotId?: string } {
  switch (ctx?.for) {
    case 'frame': return { stage: 'storyboard', shotId: ctx.shotId }
    case 'shot_list': return { stage: 'storyboard' }
    case 'clip': return { stage: 'video', shotId: ctx.shotId }
    case 'stitch': return { stage: 'video' }
    case 'canvas': return { stage: 'character' }
    case 'sketch': return { stage: 'character' }
    case 'cue': case 'listen': case 'sound_mix': case 'voices': case 'sound_plan': case 'readings': case 'sound_review': return { stage: 'video' }
  }
  return { stage: job.op === 'clip' || job.op === 'clip_edit' || job.op === 'stitch' ? 'video' : job.op === 'frame' || job.op === 'shot_list' ? 'storyboard' : 'character' }
}

/** What the job button says, in words (its tooltip, its screen-reader label, the popover's first row):
 *  the lead job's line, then the counts ("Fin is making frame 3 · 3 running · 1 queued"), then failures. */
export function jobLine(g: TrayGroups, leadLine: string | undefined): string {
  const counts = g.working.length + g.waiting.length > 1 || !leadLine ? trayLabel(g) : ''
  const failed = g.needsYou.length ? `${g.needsYou.length} failed` : ''
  const parts = [leadLine, counts === 'Nothing running' && failed ? '' : counts, failed].filter(Boolean)
  return parts.join(' · ')
}

/** The job button's look (owner 2026-10-15: "just the icon rotating"; ui-behaviour 6.5): no words and
 *  no count in the bar. Running: the turning logo, led by the lead job's department (still when it is
 *  queued). A question waiting for you or a failure, with nothing running: the still logo. Either way
 *  a needs-you mark on its corner: brand orange for a question (the figure's "!" colour, 5.2), red for
 *  a failure. Nothing running, waiting or failed: no button at all. */
export function jobLook(g: TrayGroups): { spin: 'run' | 'queued' | 'still'; mark?: 'ask' | 'failed' } | null {
  const first = g.working[0]
  const mark = g.waiting.length ? 'ask' as const : g.needsYou.length ? 'failed' as const : undefined
  if (!first && !mark) return null
  return { spin: !first ? 'still' : first.state === 'queued' ? 'queued' : 'run', mark }
}

/** The bar's agent status dot (Shrey 2026-11-19: Brief Maker's .tb-status .sdot in place of the sphere): a
 *  question waiting is "needs you", a failure "error", a job running or queued "working", else "idle". */
export type DotState = 'idle' | 'working' | 'needs' | 'error'
export function dotState(look: ReturnType<typeof jobLook>): DotState {
  if (!look) return 'idle'
  if (look.mark === 'ask') return 'needs'
  if (look.mark === 'failed') return 'error'
  return 'working'
}

/** The job chip's words (features/production-new-ui.clan, the shell's .tb-status): "Your call · 1" while a
 *  question waits, "Working · frame 3" while one runs (with how many when more do), else "1 failed". */
export function chipText(waiting: number, working: number, failed: number, leadWhat: string | undefined): string {
  if (waiting) return `Your call · ${waiting}`
  if (working) return `Working · ${leadWhat ?? 'a job'}${working > 1 ? ` · ${working} jobs` : ''}`
  return failed ? `${failed} failed` : ''
}
