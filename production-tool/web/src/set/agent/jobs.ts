// One round's call to the Set agent (features/set-agent.clan): a set_plan job through the runner, like every other job
// (it is in the document's jobs, the tray shows it, the relay books it), and its answer handed back to the round that
// asked. The runner lands a set_plan job through jobs/wire.ts and jobs/handlers.ts landSetPlan, which calls
// deliverSetPlan here. A run lives in this page: a reload ends it (the jobs stay in the document as made).

import type { Job, SetPlanInput, SetPlanResult } from '../../contracts/types'
import type { DocumentStore } from '../../doc/types'
import type { JobRunner } from '../../jobs/runner'
import { newId } from '../../lib/ulid'

type Waiter = { resolve: (r: SetPlanResult) => void; reject: (e: Error) => void }
const waiting = new Map<string, Waiter>()

/** A set_plan job landed: its answer goes to the round waiting on it. False when none waits (another page sent it). */
export function deliverSetPlan(job: Pick<Job, 'jobId' | 'setPlan'>): boolean {
  const w = waiting.get(job.jobId)
  if (!w) return false
  waiting.delete(job.jobId)
  if (job.setPlan) w.resolve(job.setPlan)
  else w.reject(new Error('The Set agent sent nothing back.'))
  return true
}

/** How many rounds wait on an answer now (tests). */
export const waitingCount = () => waiting.size

export type RunnerLike = Pick<JobRunner, 'submit' | 'subscribe' | 'cancel' | 'liveInfo'>

/** Send one round and wait for its answer. Rejects when the job failed or was refused (with its message), or with an
 *  AbortError when the person pressed Stop (the job is cancelled at the relay). */
export function askSetAgent(runner: RunnerLike, doc: DocumentStore, setId: string, input: SetPlanInput, signal?: AbortSignal): Promise<SetPlanResult> {
  const jobId = newId('job')
  return new Promise<SetPlanResult>((resolve, reject) => {
    let done = false
    const finish = (fn: () => void) => { if (done) return; done = true; waiting.delete(jobId); off(); signal?.removeEventListener('abort', onAbort); fn() }
    const onAbort = () => finish(() => { void runner.cancel(jobId).catch(() => {}); reject(new DOMException('Stopped', 'AbortError')) })
    const off = runner.subscribe(() => {
      const st = runner.liveInfo(jobId)?.state
      if (st !== 'failed' && st !== 'cancelled') return
      // The runner writes the job's error to the document just after it says so.
      setTimeout(() => finish(() => reject(new Error(doc.get().jobs[jobId]?.error?.message ?? (st === 'cancelled' ? 'The round was stopped.' : 'The Set agent could not answer.')))), 0)
    })
    waiting.set(jobId, { resolve: (r) => finish(() => resolve(r)), reject: (e) => finish(() => reject(e)) })
    if (signal?.aborted) { onAbort(); return }
    signal?.addEventListener('abort', onAbort)
    runner.submit('set_plan', { setPlan: input }, [], { for: 'set_plan', setId }, jobId).catch((e) => finish(() => reject(e instanceof Error ? e : new Error(String(e)))))
  })
}
