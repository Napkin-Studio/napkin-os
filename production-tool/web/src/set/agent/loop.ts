// The Set agent's rounds, in the browser (features/set-agent.clan; ui-spec §6.1; integration-plan §5): propose, apply
// to a copy, compile, check, and send the next round with what the checks found. A new site is laid out in steps
// (site and paths, then units, then people and dressing), each its own call so each fits the relay's time; an ask or a
// fix is one `change` step. Each step stops at a copy with nothing to fix (no errors and no placement failures:
// mustFix) and nothing left out by the relay, when a round changes nothing and the relay left nothing out, or after
// MAX_ROUNDS rounds (a fourth is never sent). Stop is always there: it ends the run between calls and cancels the call
// in flight. Nothing here writes the document: the rounds work on a copy, and the result is one proposal against the
// set as it was (planDiff), which the person reviews in the Booth and applies as one undo step.

import type { SetPlanInput, SetPlanResult } from '../../contracts/types'
import type { SetIssue } from '../engine'
import type { Proposal } from '../model'
import { applyPatch, changeCount, checkDelta, deltaWords, planDiff, type DocPlan } from './diff'

export type Step = SetPlanInput['step']

/** The most rounds one step runs (spend: at most this many calls per step; PLAN §4). */
export const MAX_ROUNDS = 3
/** The most checks one round sends (relay-api JobInput.setPlan issues ≤ 40). */
export const MAX_ISSUES = 40
/** The most linked pictures one round sends (relay-api JobInput.setPlan refs ≤ 4). */
export const MAX_REFS = 4
/** The most a round's words may be (relay-api JobInput.setPlan words ≤ 2000). */
export const MAX_WORDS = 2000
/** The most left-out changes a repair round names, and the room they take in its words. */
export const MAX_LEFT_OUT = 12
const LEFT_OUT_CHARS = 900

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
  /** The answer's changes the relay left out (relay setplan.settle: Job.setPlan.dropped). */
  leftOut?: number
  /** Placement failures after this round and before it (placementFailed: "placed 0 of 3"): fixed like errors. */
  unplaced?: number
  unplacedBefore?: number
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
const unplacedOf = (l: readonly SetIssue[]) => l.filter(placementFailed).length

/** A warning that is as much a must-fix as an error (UAT 2026-12-21 R29; relay setplan.placement_failed): a crowd,
 *  table, queue or walk rule that placed under half of what it asked for ("placed 0 of 3 tables", "has no area to
 *  stand in (0 m²): left out 20 people", "placed 0 of 10 people … no free ground at the counters"), or an item meant to
 *  be inside or on another that sticks out of it. Each round reported "no errors" while the set showed nobody there. */
export function placementFailed(i: SetIssue): boolean {
  if (i.level === 'info' || i.level === 'error') return false
  const x = i as SetIssue & { placed?: unknown; wanted?: unknown; want?: unknown }
  if (i.check === 'crowd_density' || i.check === 'rule_unsatisfiable') {
    const wanted = x.wanted ?? x.want
    return typeof wanted === 'number' && typeof x.placed === 'number' && wanted > 0 && x.placed * 2 < wanted
  }
  return i.check === 'overlap' && /is meant to be (?:inside|on) .* but sticks out/.test(i.msg)
}

/** What a round must still fix: the errors and the placement failures. */
export const mustFix = (l: readonly SetIssue[]): number => errorsOf(l) + unplacedOf(l)

/** The checks a round sends: the asked-about first, then errors, then placement failures, then warnings; never info;
 *  at most MAX_ISSUES. */
export function issuesToSend(all: readonly SetIssue[], first: readonly SetIssue[] = []): SetIssue[] {
  const rank = (i: SetIssue) => (i.level === 'error' ? 0 : placementFailed(i) ? 1 : i.level === 'warn' ? 2 : 3)
  const seen = new Set<string>()
  const out: SetIssue[] = []
  for (const i of [...first, ...[...all].filter((x) => x.level !== 'info').sort((a, b) => rank(a) - rank(b))]) {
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
export function fixWords(words: string | undefined, round: number, errors: number, unplaced = 0): string {
  const parts = [errors ? `the ${errors} ${errors === 1 ? 'error' : 'errors'}` : '', unplaced ? `the ${unplaced} ${unplaced === 1 ? 'crowd, table or item' : 'crowds, tables or items'} that could not be placed (must_fix)` : '']
  const what = parts.filter(Boolean).join(' and ') || 'what the checks found'
  const ask = unplaced
    ? `Round ${round}: fix ${what}, without moving anything pinned. Put people and tables on free ground: beside structures, not over them (a tent's inside is free).`
    : `Round ${round}: fix ${what} the checks found, without moving anything pinned.`
  return words?.trim() ? `${words.trim()}\n\n${ask}` : ask
}

/** A sentence of the Producer's words that says checks are cleared or none are left ("It also clears both warnings",
 *  "no warnings remain"). */
const CLAIM = [
  /\b(?:clear(?:s|ed|ing)?|fix(?:es|ed|ing)?|resolv(?:e|es|ed|ing)|remov(?:e|es|ed|ing)|get(?:s)? rid of|gets? past|pass(?:es|ed)?)\b[^.!?]*\b(?:warnings?|errors?|checks?|issues?)\b/i,
  /\b(?:no|zero|without any)\s+(?:more\s+|remaining\s+|new\s+)?(?:warnings?|errors?|issues?|problems?)\b/i,
  /\b(?:all|every|both)\b[^.!?]*\bchecks?\b[^.!?]*\bpass/i,
]

/** The Producer's words, made to agree with the checks the engine computed (UAT 2026-12-21 R28: the words said "It also
 *  clears both warnings" while the card's own check line said applying adds 7). The Producer never sees the checks of
 *  what it proposes, so when the proposal applied whole adds checks, a sentence that claims checks are cleared is taken
 *  out and the engine's own count is said instead. `before`: the set's checks when asked; `after`: the last round's. */
export function checkedWords(words: string, before: readonly SetIssue[], after: readonly SetIssue[]): string {
  const text = words.trim()
  if (!text) return text
  const delta = checkDelta(before, after)
  if (!delta.added.length) return text
  const sentences = text.split(/(?<=[.!?])\s+/)
  const kept = sentences.filter((x) => !CLAIM.some((re) => re.test(x)))
  if (kept.length === sentences.length) return text
  const fact = `Checked by the engine: applied whole, it ${deltaWords(delta).replace(/ {2}· {2}/g, '; ')}.`
  return [...kept.map((x) => x.trim()), fact].join(' ').trim()
}

/** What a repair round says of the last answer's changes the relay left out (UAT 2026-12-21: every move of eight signs
 *  was left out, the round changed nothing, and the Producer never heard why). Each is named with its reason, so the
 *  next answer can make it in a form the set takes (replace an item it can't change) or say it can't be made. */
export function leftOutWords(dropped: readonly string[]): string {
  const lines: string[] = []
  let room = LEFT_OUT_CHARS
  for (const d of dropped.slice(0, MAX_LEFT_OUT)) {
    const line = `- ${d}`
    if (line.length > room) break
    lines.push(line)
    room -= line.length + 1
  }
  const more = dropped.length - lines.length
  return `These changes of your last answer were left out, so they were not made:\n${lines.join('\n')}${more > 0 ? `\n- and ${more} more` : ''}\nPropose them again in a form the set takes (when an item can't be changed as asked, add a new one where it should be and remove the old one), or say in the words that they can't be made.`
}

/** The words of a round after the first: what was asked, the checks left to fix (fixWords), and the changes the relay
 *  left out (leftOutWords), at most MAX_WORDS (the ask is cut first). */
export function repairWords(words: string | undefined, round: number, errors: number, unplaced: number, leftOut: readonly string[]): string {
  if (!leftOut.length) return fixWords(words, round, errors, unplaced)
  const fix = errors || unplaced ? fixWords(undefined, round, errors, unplaced) : `Round ${round}:`
  const rest = `${fix} ${leftOutWords(leftOut)}`
  const ask = words?.trim() ?? ''
  const room = MAX_WORDS - rest.length - 2
  return ask && room > 0 ? `${ask.slice(0, room)}\n\n${rest}` : rest.slice(0, MAX_WORDS)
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
  let before: SetIssue[] | undefined
  const result = (): LoopResult => ({ proposal: planDiff(start, copy, why), plan: copy, issues, refused, rounds, words: checkedWords(words, before ?? issues, issues), stop, ...(error ? { error } : {}) })

  try {
    for (const step of steps) {
      let stepStop: StopReason = 'rounds'
      // The last round's changes the relay left out: the next round asks for them again (repairWords).
      let leftOut: string[] = []
      for (let round = 1; round <= max; round++) {
        check()
        if (!checked) { issues = await deps.compile(copy); checked = true; check() }
        before ??= [...issues]
        const errors = errorsOf(issues), unplaced = unplacedOf(issues)
        // A fix round goes only while errors, placement failures or left-out changes are left (and a layout step's first
        // round always goes).
        if (round > 1 && !errors && !unplaced && !leftOut.length) { stepStop = 'clean'; break }
        const sending = issuesToSend(issues, round === 1 ? ask.issues : [])
        const scoped = scope.length ? `\n\nAbout: ${scope.map((id) => `"${id}"`).join(', ')}.` : ''
        const input: SetPlanInput = {
          step: round === 1 ? step : 'change',
          base_version: copy.version,
          plan: { name: copy.name, version: copy.version, site: copy.site, items: copy.items, ...(copy.cameras ? { cameras: copy.cameras } : {}) },
          ...(sending.length ? { issues: sending as unknown as NonNullable<SetPlanInput['issues']> } : {}),
          words: round === 1 ? (ask.words?.trim() ?? '') + scoped : repairWords(ask.words, round, errors, unplaced, leftOut),
          ...(round === 1 && ask.refs?.length ? { refs: ask.refs.slice(0, MAX_REFS) } : {}),
        }
        if (!input.words) delete input.words
        const answer = await deps.send(input, signal)
        check()
        words = answer.words || words
        leftOut = (answer.dropped ?? []).filter((d) => typeof d === 'string' && d.trim())
        const lost = leftOut.length ? { leftOut: leftOut.length } : {}
        // The contract's proposal, read as the room's patch shape (model.Proposal: an added item names its kind).
        const proposal = answer.proposal as (Proposal & { base_version: number }) | undefined
        if (!proposal || !changeCount(proposal)) {
          rounds.push({ step, round, words: answer.words, by: answer.by, changes: 0, refused: [], errors, warnings: warningsOf(issues), errorsBefore: errors, ...lost, unplaced, unplacedBefore: unplaced })
          opts.onRound?.([...rounds])
          // Everything this answer proposed was left out: the next round tells the agent why, so it can try again.
          if (leftOut.length && round < max) continue
          stepStop = 'nothing'
          break
        }
        // A proposal made against another version is refused whole (stale_proposal): the relay echoes the version sent.
        if (proposal.base_version !== copy.version) {
          const r = { id: 'proposal', why: `The proposal was made against version ${proposal.base_version}; the set is version ${copy.version}. Nothing was applied: ask again` }
          refused.push(r)
          rounds.push({ step, round, words: answer.words, by: answer.by, changes: 0, refused: [r], errors, warnings: warningsOf(issues), errorsBefore: errors, unplaced, unplacedBefore: unplaced })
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
        rounds.push({ step, round, words: answer.words, by: answer.by, changes: kept, refused: no, errors: errorsOf(issues), warnings: warningsOf(issues), errorsBefore: errors, ...lost, unplaced: unplacedOf(issues), unplacedBefore: unplaced })
        opts.onRound?.([...rounds])
        if (!kept) { stepStop = 'nothing'; break }
        // A step's own round goes once; its fix rounds follow only while errors, placement failures or left-out changes
        // are left.
        if (!mustFix(issues) && !leftOut.length) { stepStop = 'clean'; break }
      }
      stop = stepStop
    }
    if (!mustFix(issues)) stop = 'clean'
  } catch (e) {
    if (e instanceof StoppedError || signal.aborted) stop = 'stopped'
    else { stop = 'failed'; error = e instanceof Error ? e.message : String(e) }
  }
  return result()
}

const STEP_WORDS: Record<RoundLog['step'], string> = { site: 'paths and fences', units: 'structures and rows', people: 'people and dressing', change: '' }

/** "Round 1 · paths and fences · 6 changes · 2 errors", "Round 2 · changes · 1 change · fixed 6 · no errors",
 *  "Round 1 · people and dressing · 12 changes · no errors · 3 not placed", "Round 1 · no change · no errors · 8 left out". */
export function roundWords(r: RoundLog): string {
  const parts = [`Round ${r.round}`, ...(r.step === 'change' ? [] : [STEP_WORDS[r.step]])]
  parts.push(r.changes ? `${r.changes} ${r.changes === 1 ? 'change' : 'changes'}` : 'no change')
  const was = r.errorsBefore + (r.unplacedBefore ?? 0), now = r.errors + (r.unplaced ?? 0)
  if (r.round > 1 && was > now) parts.push(`fixed ${was - now}`)
  parts.push(r.errors ? `${r.errors} ${r.errors === 1 ? 'error' : 'errors'}` : 'no errors')
  if (r.unplaced) parts.push(`${r.unplaced} not placed`)
  if (r.leftOut) parts.push(`${r.leftOut} left out`)
  return parts.join(' · ')
}
