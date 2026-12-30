// One round's call to the Set agent (features/set-agent.clan): a set_plan job through the runner, like every other job
// (it is in the document's jobs, the tray shows it, the relay books it), and its answer handed back to the round that
// asked. The runner lands a set_plan job through jobs/wire.ts and jobs/handlers.ts landSetPlan, which calls
// deliverSetPlan here. A run lives in this page: a reload ends it (the jobs stay in the document as made).

import type { AssetRef, Job, ProductionDocument, SetPlanInput, SetPlanResult } from '../../contracts/types'
import type { DocumentStore } from '../../doc/types'
import type { JobRunner } from '../../jobs/runner'
import { newId } from '../../lib/ulid'
import { refsToSend, type RefPicks } from '../refs'
import { ensureBriefPicture, type BriefPictureDeps, type MaterialsMemo } from '../briefPictures'

/** A round's answer, with what the call cost (the relay's cost.agentUsd) and whether it went past a soft cap (relay
 *  setplan.CAPS), so the next part is made smaller (needs/limits.ts). */
export type SetAnswer = SetPlanResult & { usd?: number; over?: boolean }
type Waiter = { resolve: (r: SetAnswer) => void; reject: (e: Error) => void }
const waiting = new Map<string, Waiter>()

/** A set_plan job landed: its answer goes to the round waiting on it. False when none waits (another page sent it). */
export function deliverSetPlan(job: Pick<Job, 'jobId' | 'setPlan'> & Partial<Pick<Job, 'cost' | 'director'>>): boolean {
  const w = waiting.get(job.jobId)
  if (!w) return false
  waiting.delete(job.jobId)
  // (a job with no cost of the agent's was free: a kept reading, or the rules)
  if (job.setPlan) w.resolve({ ...job.setPlan, ...(job.cost ? { usd: job.cost.agentUsd ?? 0 } : {}), ...((job.director?.output as { over?: unknown } | undefined)?.over === true ? { over: true } : {}) })
  else w.reject(new Error('The Set agent sent nothing back.'))
  return true
}

/** Why a round's call failed: the job's message, and its error code (`timeout`: the relay ran out of time or the answer was
 *  cut off, so less may be asked at once; loop.ts, needs/limits.ts). `usd`: what it cost all the same; `estimated` when that
 *  is the most it can have cost (relay setplan.spent). */
export class SetAskError extends Error {
  code?: string
  usd?: number
  estimated?: boolean
  constructor(message: string, code?: string, cost?: Job['cost']) {
    super(message)
    this.name = 'SetAskError'
    if (code) this.code = code
    if (cost?.agentUsd) { this.usd = cost.agentUsd; this.estimated = (cost.estimate ?? 0) > 0 }
  }
}

/** How many rounds wait on an answer now (tests). */
export const waitingCount = () => waiting.size

export type RunnerLike = Pick<JobRunner, 'submit' | 'subscribe' | 'cancel' | 'liveInfo'>

/** Send one round and wait for its answer. Rejects when the job failed or was refused (with its message), or with an
 *  AbortError when the person pressed Stop (the job is cancelled at the relay). */
export function askSetAgent(runner: RunnerLike, doc: DocumentStore, setId: string, input: SetPlanInput, signal?: AbortSignal): Promise<SetAnswer> {
  const jobId = newId('job')
  return new Promise<SetAnswer>((resolve, reject) => {
    let done = false
    const finish = (fn: () => void) => { if (done) return; done = true; waiting.delete(jobId); off(); signal?.removeEventListener('abort', onAbort); fn() }
    const onAbort = () => finish(() => { void runner.cancel(jobId).catch(() => {}); reject(new DOMException('Stopped', 'AbortError')) })
    const off = runner.subscribe(() => {
      const st = runner.liveInfo(jobId)?.state
      if (st !== 'failed' && st !== 'cancelled') return
      // The runner writes the job's error to the document just after it says so.
      setTimeout(() => finish(() => {
        const job = doc.get().jobs[jobId], why = job?.error
        reject(new SetAskError(why?.message ?? (st === 'cancelled' ? 'The round was stopped.' : 'The Set agent could not answer.'), why?.code, job?.cost))
      }), 0)
    })
    waiting.set(jobId, { resolve: (r) => finish(() => resolve(r)), reject: (e) => finish(() => reject(e)) })
    if (signal?.aborted) { onAbort(); return }
    signal?.addEventListener('abort', onAbort)
    runner.submit('set_plan', { setPlan: input }, [], { for: 'set_plan', setId }, jobId).catch((e) => finish(() => reject(e instanceof Error ? e : new Error(String(e)))))
  })
}

/** The pictures linked into the set (its Refs tab: pictures linked on the canvas, and its Brand Clan's logo) as the Set
 *  agent's refs (relay-api setPlan.refs): uploaded once each (jobs/assets.ts assetRef), with its role and its name, so the
 *  Producer can take the look from them and say which it used. One that cannot be uploaded (its bytes are not in this
 *  browser) is left out; the rest go. `picks`: the person's ticks in the send list (refPicks.ts). */
export async function setPlanRefs(d: ProductionDocument, setId: string, upload: (sha: string) => Promise<AssetRef>, picks?: RefPicks, matter?: readonly string[], brief?: BriefPictureDeps): Promise<NonNullable<SetPlanInput['refs']>> {
  const { send } = refsToSend(d, setId, picks, matter)
  const memo: MaterialsMemo = new Map()
  const out = await Promise.all(send.map(async (r) => {
    try {
      // A picture of the linked brief (features/producer-whole-brief.clan): its bytes read from Napkin first when they are
      // not in this browser, checked by its hash; one that cannot be had is left out, with why (briefPictures.ts).
      if (r.brief) await ensureBriefPicture(r.brief.node, r.brief.picture, brief ?? {}, memo)
      return { role: r.role, name: r.name, asset: await upload(r.sha), ...(r.sitePlan ? { sitePlan: r.sitePlan } : {}), ...(r.from ? { from: r.from } : {}) }
    } catch { return undefined }
  }))
  return out.filter((r): r is NonNullable<typeof r> => !!r)
}
