// The Set agent's rounds, in the browser (features/set-agent.clan; ui-spec §6.1; integration-plan §5): propose, apply
// to a copy, compile, check, and send the next round with what the checks found. A new site is laid out in steps
// (site and paths, then units, then people and dressing), each its own call so each fits the relay's time; an ask or a
// fix is one `change` step. Each step stops at a copy with no errors, when a round changes nothing, or after
// MAX_ROUNDS rounds (a fourth is never sent). Stop is always there: it ends the run between calls and cancels the call
// in flight. Nothing here writes the document: the rounds work on a copy, and the result is one proposal against the
// set as it was (planDiff), which the person reviews in the Booth and applies as one undo step.

import type { SetPlanInput, SetPlanResult } from '../../contracts/types'
import type { SetIssue } from '../engine'
import type { Proposal } from '../model'
import { applyPatch, changeCount, planDiff, type DocPlan } from './diff'

export type Step = SetPlanInput['step']

/** The most rounds one step runs (spend: at most this many calls per step; PLAN §4). */
export const MAX_ROUNDS = 3
/** The most checks one round sends (relay-api JobInput.setPlan issues ≤ 40). */
export const MAX_ISSUES = 40
/** The most linked pictures one round sends (relay-api JobInput.setPlan refs ≤ 4). */
export const MAX_REFS = 4

/** A change the engine refused, with its message verbatim (pinned_moved, proposal_refused, unknown_ref, dup_id). */
export interface Refusal { id: string; why: string }

/** One round, as the card lists it: "Round 1 · 14 items · 9 checks". */
export interface RoundLog {
  step: Step
  round: number
  /** The agent's words for it (Job.setPlan.words). */
  words: string
  by: 'claude' | 'rules'
  /** The changes the engine kept. */
  changes: number
  refused: Refusal[]
  errors: number
  warnings: number
  /** Errors before this round, for "fixed 6". */
  errorsBefore: number
}

export interface LoopDeps {
  /** One call to the relay's set_plan (jobs.ts askSetAgent); rejects when the job failed or was stopped. */
  send(input: SetPlanInput, signal: AbortSignal): Promise<SetPlanResult>
  /** The engine's pin check (SetEngine.accept): the changes a pin lets through, and each refusal's message. */
  accept(plan: DocPlan, patch: Proposal): Promise<{ accepted: Proposal; refused: Refusal[] }>
  /** Compile and check a plan (SetEngine.compile): its issues. */
  compile(plan: DocPlan): Promise<SetIssue[]>
}

export interface LoopAsk {
  /** The set as it is now (planOf(set)): its version is what every proposal is made against. */
  plan: DocPlan
  /** The person's words ("Two rows of stalls facing the food path"). */
  words?: string
  /** The items the ask is about (the selection, or a check's items): named first to the agent. */
  scope?: string[]
  /** Checks to fix first (Ask Claude on a check). */
  issues?: SetIssue[]
  /** The set's checks now (the room's last build), so round 1 needs no compile of its own. */
  checks?: SetIssue[]
  /** The steps to run; by default a set with no items is laid out (site, units, people), any other is changed. */
  steps?: Step[]
  /** The pictures linked into the set (jobs.ts setPlanRefs), uploaded: they go with each step's first round (a fix round
   *  only fixes the checks, so it goes without them). */
  refs?: SetPlanInput['refs']
}

export type StopReason = 'clean' | 'rounds' | 'nothing' | 'stopped' | 'failed'

export interface LoopResult {
  /** Every round's kept changes, as one proposal against the set as it was asked about. */
  proposal: Proposal & { base_version: number }
  /** The copy after the last round, and its checks: what the card's "if applied" starts from. */
  plan: DocPlan
  issues: SetIssue[]
  refused: Refusal[]
  rounds: RoundLog[]
  /** The last round's words, for the card's quote. */
  words: string
  stop: StopReason
  error?: string
}

export const LAYOUT_STEPS: readonly Step[] = ['site', 'units', 'people']

/** The steps an ask runs: an empty set is laid out in three steps; any other set is changed. */
export function stepsFor(plan: Pick<DocPlan, 'items'>): Step[] {
  return Object.keys(plan.items).length ? ['change'] : [...LAYOUT_STEPS]
}

const errorsOf = (l: readonly SetIssue[]) => l.filter((i) => i.level === 'error').length
const warningsOf = (l: readonly SetIssue[]) => l.filter((i) => i.level === 'warn').length

/** The checks a round sends: the asked-about first, then errors, then warnings; never info; at most MAX_ISSUES. */
export function issuesToSend(all: readonly SetIssue[], first: readonly SetIssue[] = []): SetIssue[] {
  const rank = { error: 0, warn: 1, info: 2 } as const
  const seen = new Set<string>()
  const out: SetIssue[] = []
  for (const i of [...first, ...[...all].filter((x) => x.level !== 'info').sort((a, b) => rank[a.level] - rank[b.level])]) {
    const k = `${i.check}|${i.id}`
    if (seen.has(k)) continue
    seen.add(k)
    // The fix patch and the button's words are the room's; the relay reads the check (set-plan.schema issue).
    const { fix_words: _w, ...rest } = i
    out.push(rest as SetIssue)
    if (out.length >= MAX_ISSUES) break
  }
  return out
}

/** The words of a fix round: what was asked, and that the checks left are to be fixed without moving a pin. */
export function fixWords(words: string | undefined, round: number, errors: number): string {
  const ask = `Round ${round}: fix the ${errors} ${errors === 1 ? 'error' : 'errors'} the checks found, without moving anything pinned.`
  return words?.trim() ? `${words.trim()}\n\n${ask}` : ask
}

class StoppedError extends Error { constructor() { super('Stopped') } }

/** Run an ask's rounds. `onRound` hears each finished round (the card's steps). Never throws: a failed call ends the
 *  run with what the rounds before it kept. */
export async function runRounds(ask: LoopAsk, deps: LoopDeps, opts: { signal?: AbortSignal; onRound?: (rounds: RoundLog[]) => void; maxRounds?: number } = {}): Promise<LoopResult> {
  const signal = opts.signal ?? new AbortController().signal
  const max = Math.max(1, Math.min(MAX_ROUNDS, opts.maxRounds ?? MAX_ROUNDS))
  const start = ask.plan
  const steps = ask.steps ?? stepsFor(start)
  const scope = (ask.scope ?? []).filter((id) => start.items[id])
  let copy = structuredClone(start)
  let issues: SetIssue[] = ask.checks ? [...ask.checks] : []
  let checked = !!ask.checks
  const rounds: RoundLog[] = []
  const refused: Refusal[] = []
  const why: Record<string, string> = {}
  let words = ''
  let stop: StopReason = 'rounds'
  let error: string | undefined
  const check = () => { if (signal.aborted) throw new StoppedError() }
  const result = (): LoopResult => ({ proposal: planDiff(start, copy, why), plan: copy, issues, refused, rounds, words, stop, ...(error ? { error } : {}) })

  try {
    for (const step of steps) {
      let stepStop: StopReason = 'rounds'
      for (let round = 1; round <= max; round++) {
        check()
        if (!checked) { issues = await deps.compile(copy); checked = true; check() }
        const errors = errorsOf(issues)
        // A fix round goes only while errors are left (and a layout step's first round always goes).
        if (round > 1 && !errors) { stepStop = 'clean'; break }
        const sending = issuesToSend(issues, round === 1 ? ask.issues : [])
        const scoped = scope.length ? `\n\nAbout: ${scope.map((id) => `"${id}"`).join(', ')}.` : ''
        const input: SetPlanInput = {
          step: round === 1 ? step : 'change',
          base_version: copy.version,
          plan: { name: copy.name, version: copy.version, site: copy.site, items: copy.items, ...(copy.cameras ? { cameras: copy.cameras } : {}) },
          ...(sending.length ? { issues: sending as unknown as NonNullable<SetPlanInput['issues']> } : {}),
          words: (round === 1 ? (ask.words?.trim() ?? '') : fixWords(ask.words, round, errors)) + (round === 1 ? scoped : ''),
          ...(round === 1 && ask.refs?.length ? { refs: ask.refs.slice(0, MAX_REFS) } : {}),
        }
        if (!input.words) delete input.words
        const answer = await deps.send(input, signal)
        check()
        words = answer.words || words
        // The contract's proposal, read as the room's patch shape (model.Proposal: an added item names its kind).
        const proposal = answer.proposal as (Proposal & { base_version: number }) | undefined
        if (!proposal || !changeCount(proposal)) {
          rounds.push({ step, round, words: answer.words, by: answer.by, changes: 0, refused: [], errors, warnings: warningsOf(issues), errorsBefore: errors })
          opts.onRound?.([...rounds])
          stepStop = 'nothing'
          break
        }
        // A proposal made against another version is refused whole (stale_proposal): the relay echoes the version sent.
        if (proposal.base_version !== copy.version) {
          const r = { id: 'proposal', why: `The proposal was made against version ${proposal.base_version}; the set is version ${copy.version}. Nothing was applied: ask again` }
          refused.push(r)
          rounds.push({ step, round, words: answer.words, by: answer.by, changes: 0, refused: [r], errors, warnings: warningsOf(issues), errorsBefore: errors })
          opts.onRound?.([...rounds])
          stepStop = 'nothing'
          break
        }
        const { accepted, refused: no } = await deps.accept(copy, proposal)
        check()
        for (const r of no) if (!refused.some((x) => x.id === r.id && x.why === r.why)) refused.push(r)
        Object.assign(why, accepted.why ?? {})
        const kept = changeCount(accepted)
        if (kept) {
          copy = applyPatch(copy, accepted)
          issues = await deps.compile(copy)
          check()
        }
        rounds.push({ step, round, words: answer.words, by: answer.by, changes: kept, refused: no, errors: errorsOf(issues), warnings: warningsOf(issues), errorsBefore: errors })
        opts.onRound?.([...rounds])
        if (!kept) { stepStop = 'nothing'; break }
        // A step's own round goes once; its fix rounds follow only while errors are left.
        if (!errorsOf(issues)) { stepStop = 'clean'; break }
      }
      stop = stepStop
    }
    if (!errorsOf(issues)) stop = 'clean'
  } catch (e) {
    if (e instanceof StoppedError || signal.aborted) stop = 'stopped'
    else { stop = 'failed'; error = e instanceof Error ? e.message : String(e) }
  }
  return result()
}

const STEP_WORDS: Record<RoundLog['step'], string> = { site: 'paths and fences', units: 'structures and rows', people: 'people and dressing', change: '' }

/** "Round 1 · paths and fences · 6 changes · 2 errors", "Round 2 · changes · 1 change · fixed 6 · no errors". */
export function roundWords(r: RoundLog): string {
  const parts = [`Round ${r.round}`, ...(r.step === 'change' ? [] : [STEP_WORDS[r.step]])]
  parts.push(r.changes ? `${r.changes} ${r.changes === 1 ? 'change' : 'changes'}` : 'no change')
  if (r.round > 1 && r.errorsBefore > r.errors) parts.push(`fixed ${r.errorsBefore - r.errors}`)
  parts.push(r.errors ? `${r.errors} ${r.errors === 1 ? 'error' : 'errors'}` : 'no errors')
  return parts.join(' · ')
}
