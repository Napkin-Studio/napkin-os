// What a sound screen asks of the app: the send deps, one run at a time with its failure in words, and a job's state.

import { useCallback, useMemo, useState } from 'react'
import { useDoc, useJobsTick, useServices, useUi } from '../app/context'
import type { DocJob } from '../contracts/types'
import { isMoving } from '../jobs/select'
import { useSending } from '../ui/hooks'
import type { SoundDeps } from './send'

export function useSoundDeps(): SoundDeps {
  const { doc, relay, runner } = useServices()
  return useMemo(() => ({ doc, relay, runner }), [doc, relay, runner])
}

/** Run an edit or a send: a second press while it goes is dropped, and what went wrong is `error`, in plain words. */
export function useRun(): { run: (fn: () => Promise<unknown>) => void; busy: boolean; error: string | null; clear: () => void } {
  const [busy, send] = useSending()
  const [error, setError] = useState<string | null>(null)
  const run = useCallback((fn: () => Promise<unknown>) => {
    setError(null)
    void send(fn).catch((e: unknown) => setError(e instanceof Error ? e.message : 'That did not work. Try again.'))
  }, [send])
  return { run, busy, error, clear: useCallback(() => setError(null), []) }
}

export type JobNow = { state: 'none' } | { state: 'queued' | 'working'; jobId: string } | { state: 'failed'; jobId: string; why: string; again: boolean }

/** A job as a sound screen shows it: waiting its turn, being made, or not made and why. */
export function jobNow(j: DocJob | undefined, moving: boolean): JobNow {
  if (!j) return { state: 'none' }
  if (moving) return { state: j.state === 'queued' ? 'queued' : 'working', jobId: j.id }
  if (j.state === 'failed') return { state: 'failed', jobId: j.id, why: j.error?.message ?? 'It could not be made.', again: j.error?.retryable !== false }
  if (j.state === 'uncertain') return { state: 'failed', jobId: j.id, why: 'We lost touch with this one. Try again.', again: true }
  return { state: 'none' }
}

/** The state of the job `find` names, kept up to date. */
export function useJobNow(find: (d: ReturnType<typeof useDoc>, ui: ReturnType<typeof useUi>) => string | undefined): JobNow {
  const doc = useDoc()
  const ui = useUi()
  useJobsTick()
  const id = find(doc, ui)
  return jobNow(id ? doc.jobs[id] : undefined, isMoving(doc, id))
}
