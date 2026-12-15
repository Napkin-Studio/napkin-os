// A job in place: where its output will land, it shows the queue position and
// elapsed time; when it fails, the error and one floating bar: Retry, Try another model (a menu),
// Report, Clear. Never a toast. A job waiting for an answer (needs_input) shows its ask card
// instead: no figure at work, no busy pointer (ui-behaviour 5.2). While it runs, the crew member
// doing the work shows working (leans in, motion lines) with their sign-off; the turning Napkin
// logo belongs only to the top bar and the busy pointer (owner, 2026-10-15; ui-behaviour 6.5).

import { useCallback, useEffect, useRef, useState } from 'react'
import { useConfig, useDoc, useJobsTick, useServices, useUi } from '../app/context'
import { autoOffered, choiceToSend, modelChoicesFor, modelLabel } from '../capabilities'
import type { DocJob } from '../contracts/types'
import { askOf, isActive, jobCtx } from '../jobs/runner'
import { shotNumber } from '../model/selectors'
import { AskCard } from './AskCard'
import { cancelText, mayStillCharge } from './cancel'
import { AgentFigure } from './agents/AgentFigure'
import { whoIsWorking } from './agents/cast'
import { Float } from './Float'
import { otherModels } from './modelChoice'
import { AutoItem, ModelItems } from './ModelPick'
import { InlineConfirm } from './Undo'
import { fmtElapsed, useElapsed } from './hooks'
import { Thumbs } from '../dogfood/Dogfood'
import { errorShown, feedback } from '../dogfood/recorder'
import { failedActions, stepWords } from './jobActions'
import { plainJobError } from '../jobs/errorWords'

const STATE_LABEL: Record<string, string> = {
  queued: 'In the queue',
  submitting: 'Sending…',
  submitted: 'Making it…',
  fetching: 'Almost there…',
  validating: 'Checking…',
  uncertain: 'Checking with the provider…',
}

/** `row`: one line in a list (the Image editor's Edits row): status, elapsed time and Cancel with its confirm,
 *  never a loader over the work. Its other states are the compact ones. */
/** `askElsewhere`: the job's question is shown in a card of its own beside this node (the canvas: a placeholder
 *  is too small to hold it, UAT round 1 IMG-1), so the node only says it waits for an answer. */
export function JobNode({ jobId, compact: small = false, row = false, onRetried, askElsewhere = false }: { jobId: string; compact?: boolean; row?: boolean; onRetried?: (newId: string) => void; askElsewhere?: boolean }) {
  const compact = small || row
  const { runner } = useServices()
  const doc = useDoc()
  useJobsTick()
  const job = doc.jobs[jobId] as DocJob | undefined
  const live = runner.liveInfo(jobId)
  const ui = useUi()
  const state = live?.state ?? job?.state ?? 'queued'
  const waiting = state === 'needs_input'
  const running = isActive(state) && !waiting
  const elapsed = useElapsed(job?.created_at, running)
  const [reported, setReported] = useState<'no' | 'sending' | 'yes' | 'failed'>('no')
  const [confirming, setConfirming] = useState(false)
  const { config } = useConfig()
  const failed = state === 'failed' ? job?.error : undefined
  useEffect(() => {
    if (failed) errorShown('job', failed.message, { jobId, code: failed.code, providerCode: failed.providerCode, op: job?.op, provider: job?.provider })
  }, [failed, jobId, job?.op, job?.provider])

  if (!job) return null
  const ctx = jobCtx(doc, ui, jobId)
  const shotId = ctx && 'shotId' in ctx ? ctx.shotId : undefined
  const order = shotId ? shotNumber(doc, shotId) || undefined : undefined
  const who = whoIsWorking(job, state, ctx, order)
  const ask = askOf(doc, jobId)

  if (waiting) {
    // The agent asked instead of guessing: the question, not a loader.
    return ask && !askElsewhere
      ? <AskCard ask={ask} />
      : (
        <div className={`pending waiting ${compact ? 'compact' : ''}`} role="status">
          <AgentFigure agent={who.agent} state={who.state} size={compact ? 72 : 96} decorative />
          {/* The question is in its card beside the node: a short line here, never clipped words. */}
          <div className="state">{ask && compact ? 'Waiting for your answer' : who.line}</div>
        </div>
      )
  }

  if (state === 'failed' || state === 'cancelled') {
    // The relay's internal words ("The director failed (DirectorError).") said plainly (jobs/errorWords.ts).
    const stored = job.error
    const err = stored ? plainJobError(stored, job.op) : undefined
    const plain = err !== stored
    const cancelled = state === 'cancelled'
    const retryable = cancelled || (err?.retryable ?? true)
    const target = { kind: 'error' as const, id: err?.code ?? state, jobId, op: job.op, provider: job.provider, model: job.model }
    const offer = failedActions(err)
    const report = async () => {
      feedback(target, 'down') // Report says this should not have failed
      setReported('sending')
      const ok = await runner.report(jobId, `${job.op} ${err?.code ?? ''}: ${err?.message ?? ''}`)
      setReported(ok ? 'yes' : 'failed')
    }
    const reportLabel = reported === 'yes' ? 'Reported' : reported === 'failed' ? 'Report again' : 'Report'
    return (
      <div className={`errnode ${compact ? 'compact' : ''}`} role="alert">
        {!compact && <AgentFigure agent={who.agent} state={who.state} size={46} decorative />}
        <div className="msg" title={compact ? err?.message : undefined}>{cancelled ? 'Cancelled.' : err?.message ?? 'Something went wrong.'}</div>
        {!compact && !cancelled && offer.note && <div className="faint" style={{ fontSize: 12, maxWidth: 260 }}>{offer.note}</div>}
        {!compact && err?.code && !plain && <div className="code">{err.code}{err.providerCode ? ` · ${err.providerCode}` : ''}</div>}
        {/* One floating bar of what to do next: Retry, another model, Report, Clear. */}
        <div className="optbar" role="group" aria-label="What to do with this job">
          {retryable && (
            <button className={`btn ${compact ? 'xs' : 'sm'} ghost`} title="Send it again as it was" onClick={async () => {
              const id = await runner.retry(jobId)
              if (id) onRetried?.(id)
            }}>↻ Retry</button>
          )}
          {!cancelled && offer.otherModel && <OtherModel job={job} compact={compact} onRetried={onRetried} />}
          {!cancelled && offer.report && (
            <button className={`btn ${compact ? 'xs icon' : 'sm'} ghost`} disabled={reported === 'sending' || reported === 'yes'}
              aria-label={reportLabel} title={compact ? reportLabel : 'Report that this failed'} onClick={report}>
              {compact ? '⚑' : reportLabel}
            </button>
          )}
          {!cancelled && <Thumbs target={target} compact labels={{ up: 'This message is clear', down: 'This should not have failed' }} />}
          <button className={`btn ${compact ? 'xs' : 'sm'} icon ghost`} aria-label="Clear" title="Clear" onClick={() => runner.dismiss(jobId)}>✕</button>
        </div>
      </div>
    )
  }

  if (!running) return null

  if (state === 'uncertain') {
    // No answer in time: the provider may have it, so it is never sent again by itself. The person
    // decides: stop waiting, or send it again knowing it may be charged twice (2026-10-09).
    return (
      <div className={`errnode ${compact ? 'compact' : ''}`} role="alert">
        <div className="msg">No answer from {job.provider ?? 'the provider'} in time. It may still make this, or it may not.</div>
        {!compact && <div className="code">uncertain{job.error?.providerCode ? ` · ${job.error.providerCode}` : ''}</div>}
        <div className="row">
          <button className="btn xs" onClick={() => void runner.cancel(jobId)} title="Stop waiting for it. If the provider did take it, it may still be charged.">Stop waiting</button>
          <button className="btn xs primary" title="Send it again. If the provider did take the first one, both may be charged." onClick={async () => {
            await runner.cancel(jobId)
            const id = await runner.retry(jobId)
            if (id) onRetried?.(id)
          }}>Try again</button>
        </div>
      </div>
    )
  }

  const q = live?.queuePosition
  const step = stepWords(live?.progress)
  // A job Dex picked the model for says so: "Auto · Gemini 3 Pro" (features/claude-layer.clan item 13).
  const label = job.model ? modelLabel(job.provider, job.model) : undefined
  const model = label && ctx?.autoModel ? `Auto · ${label}` : label
  const cancel = state !== 'fetching' && (confirming
    ? <InlineConfirm text={cancelText(job, config)} yes="Stop it" onYes={() => { setConfirming(false); void runner.cancel(jobId) }} onNo={() => setConfirming(false)} />
    : <button className="btn xs ghost" onClick={() => (mayStillCharge(job, config) ? setConfirming(true) : void runner.cancel(jobId))}>Cancel</button>)
  if (row) {
    return (
      <span className="jobrow" aria-live="polite" title={who.line}>
        <span className="meta">{STATE_LABEL[state] ?? 'Working…'}{step}{q ? ` · #${q} in queue` : ''} · {fmtElapsed(elapsed)}</span>
        {cancel}
      </span>
    )
  }
  return (
    <>
    <div className={`pending ${compact ? 'compact' : ''}`} aria-live="polite">
      {/* Who is doing the work, at work, and their sign-off (ui-behaviour 5.1, 6.5). */}
      {/* Big agent, small words (owner, 2026-11-19): the line already names who; no separate name label. */}
      <AgentFigure agent={who.agent} state={who.state} size={compact ? 72 : 96} decorative />
      {!compact && <div className="state" title={ctx?.fallbackReason}>{who.line}</div>}
      <div className="meta" title={compact ? who.line : undefined}>
        {STATE_LABEL[state] ?? 'Working…'}{step}{model && !compact ? ` · ${model}` : ''}{q ? ` · #${q} in queue` : ''} · {fmtElapsed(elapsed)}
      </div>
      {!compact && live?.note && <div className="meta" role="status">{live.note}</div>}
      {/* Downloading the result: it lands as it is, so there is nothing to cancel. */}
      {!compact && cancel}
    </div>
    {/* Answered and back at work: who chose what, with Change. */}
    {!compact && ask && <AskCard ask={ask} />}
    </>
  )
}

/** A failed job, sent again on another model: whatever made it fail (an account out of credit, a model
 *  that cannot take the step) may not hold on the next one. A button that opens the model menu, models
 *  from another provider first; picking one sends the job again on it. */
function OtherModel({ job, compact, onRetried }: { job: DocJob; compact: boolean; onRetried?: (newId: string) => void }) {
  const { runner } = useServices()
  const { config } = useConfig()
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const options = otherModels(modelChoicesFor(job.op, config), job)
  if (!options.length) return null
  return (
    <>
      <button ref={ref} className={`btn ${compact ? 'xs' : 'sm'} ${open ? 'on' : 'ghost'}`} aria-haspopup="menu" aria-expanded={open}
        title="Send it again on another model" onClick={(e) => { e.stopPropagation(); setOpen(!open) }}>
        ⇄ {compact ? 'Model' : 'Try another model'} <span className="caret" aria-hidden="true">▾</span>
      </button>
      <Float anchor={ref} open={open} onClose={close} align="center" label="Another model to try" className="modelmenu">
        <div className="fhead">Make it again with</div>
        {/* Auto first where it is offered: no pick, so Dex picks the model again (features/claude-layer.clan item 13). */}
        {autoOffered(job.op, config) && <AutoItem on={false} onPick={async () => {
          close()
          const id = await runner.retry(job.id, null)
          if (id) onRetried?.(id)
        }} />}
        <ModelItems options={options} tagOther={job.provider} onPick={async (o) => {
          close()
          const id = await runner.retry(job.id, choiceToSend(job.op, config, o) ?? null)
          if (id) onRetried?.(id)
        }} />
        <div className="fnote">Same request, same references: only the model changes.</div>
      </Float>
    </>
  )
}
