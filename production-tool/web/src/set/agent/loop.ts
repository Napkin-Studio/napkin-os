// The Set agent's rounds, in the browser (features/set-agent.clan; ui-spec §6.1; integration-plan §5): propose, apply
// to a copy, compile, check, and send the next round with what the checks found. A new site is laid out in steps
// (site and paths, then units, then people and dressing), each its own call so each fits the relay's time; an ask or a
// fix is one `change` step. Each step stops at a copy with nothing to fix (no errors and no placement failures:
// mustFix) and nothing left out by the relay, when a round changes nothing and the relay left nothing out, or after
// MAX_ROUNDS rounds (a fourth is never sent). Stop is always there: it ends the run between calls and cancels the call
// in flight. Nothing here writes the document: the rounds work on a copy, and the result is one proposal against the
// set as it was (planDiff), which the person reviews in the Booth and applies as one undo step.
//
// A note of several points goes in parts (note.ts; UAT 2026-12-21 R33: a five-point note ran out of time and nothing was
// kept): each part is its own call on the copy the part before left, the fix rounds follow once for all of them, and a
// call that runs out of time costs its own part only (halved and asked again, else named as not done).

import type { SetPlanInput, SetPlanResult } from '../../contracts/types'
import type { SetIssue } from '../engine'
import { itemName, type Proposal } from '../model'
import { applyPatch, changeCount, checkDelta, deltaWords, planDiff, type DocPlan } from './diff'
import { heedNotes } from './heed'
import { clip, firstParts, halve, MAX_WORDS, partName, partWords, pointsOf, type Part } from './note'

export { MAX_WORDS }

/** The steps that change a set (read, merge and check only read: set/needs/read.ts). */
export type Step = Exclude<SetPlanInput['step'], 'read' | 'merge' | 'check'>

/** The most rounds one step runs (spend: at most this many calls per step; PLAN §4). */
export const MAX_ROUNDS = 3
/** The most checks one round sends (relay-api JobInput.setPlan issues ≤ 40). */
export const MAX_ISSUES = 40
/** The most linked pictures one round sends (relay-api JobInput.setPlan refs ≤ 8). */
export const MAX_REFS = 8
/** The most calls of one ask that may run out of time: then what is left of the note is named as not done. */
export const MAX_TIMEOUTS = 3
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
  /** The part of a longer note this round did (note.ts partName). */
  part?: string
  /** The phase the round's checks were of, by name (features/set-phases-more.clan): "Round 1 · in Build · …". */
  inPhase?: string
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
  /** The lines of the set's list that matter to the ask (set/needs/ask.ts): they go with every round. */
  requirements?: SetPlanInput['requirements']
  /** The phase the person is looking at (features/set-phases-more.clan): it goes with each round, and the checks
   *  (LoopDeps.compile) are of what stands in it. */
  phase?: { id: string; name: string }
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
  /** The last round's words (of a note done in parts, each part's), for the card's quote. */
  words: string
  /** What the person should see before applying, worked out from the changes themselves (heed.ts). */
  notes: string[]
  /** The points of the note that were not done: the calls ran out of time or the run failed first. */
  undone?: string[]
  stop: StopReason
  error?: string
  /** The items the answers said stand for each line of the list, of those the ask carried. */
  meets?: Record<string, string[]>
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
/** A sentence that says the ground stays clear ("so everything stays clear", "keeps the crossings clear"): untrue when
 *  the changes add a check of the ground (GROUND). */
const CLEAR_CLAIM = [
  /\b(?:everything|all|nothing|both|every|paths?|roads?|trackways?|lanes?|routes?|exits?|gates?|crossings?)\b[^.!?]*\b(?:stays?|remains?|is|are)\b[^.!?]*\b(?:clear|unblocked|blocked|open)\b/i,
  /\bkeep(?:s|ing)?\b[^.!?]*\b(?:clear|unblocked|open)\b/i,
]
const GROUND = new Set(['blocked_path', 'path_narrowed', 'entrance_blocked', 'fire_lane', 'overlap', 'low_clearance', 'out_of_site'])

const sentencesOf = (text: string) => text.split(/(?<=[.!?])\s+/)
/** "As you asked, …", "… as requested." said on its own, with nothing after it that it governs. */
const AS_ASKED = /[\s,(–—-]*\b(?:(?:exactly |just )?(?:as|like) (?:you(?:['’]ve| have| had)? (?:asked|requested|instructed|wanted|specified|said)(?: (?:for|me to))?|(?:asked|requested|instructed))|(?:as )?(?:per|at) your (?:request|instructions?|ask))\b(?=\s*(?:[,.;:!?)–—]|$|and\b|but\b|I\b))\)?,?/gi
const YOU_ASKED = /^(?:(?:because|since) )?you (?:also )?(?:asked|told|wanted|instructed)\b(.*)$/i
const wordsIn = (s: string) => new Set((s.toLowerCase().match(/\d+|\p{L}{4,}/gu) ?? []).map((w) => (/^\d/.test(w) ? w : w.slice(0, 4))))

/** The Producer's words without instructions the person never gave (UAT 2026-12-21: "As you asked, I left the two
 *  picnic-table warnings alone", asked by nobody). "As you asked" is taken out of its sentence, which then says only
 *  what was done; a sentence that opens with what "you asked" and shares no word with the ask goes whole. */
export function ownWords(words: string, ask: string | undefined): string {
  const asked = wordsIn(ask ?? '')
  const out: string[] = []
  for (const x of sentencesOf(words.trim())) {
    const plain = x.replace(AS_ASKED, '').replace(/^[\s,;:]+/, '').replace(/\s{2,}/g, ' ').trim()
    const said = YOU_ASKED.exec(plain)
    if (said) {
      const about = [...wordsIn(said[1]!)]
      if (about.length && !about.some((w) => asked.has(w))) continue
    }
    if (/[\p{L}\d]/u.test(plain)) out.push(plain === x ? x : plain.charAt(0).toUpperCase() + plain.slice(1))
  }
  return out.join(' ')
}

/** The Producer's words, made to agree with the checks the engine computed (UAT 2026-12-21 R28: the words said "It also
 *  clears both warnings" while the card's own check line said applying adds 7). The Producer never sees the checks of
 *  what it proposes, so when the proposal applied whole adds checks, a sentence that claims checks are cleared, or that
 *  the ground stays clear when a check of the ground is added, is taken out and the engine's own count is said instead.
 *  `before`: the set's checks when asked; `after`: the last round's. */
export function checkedWords(words: string, before: readonly SetIssue[], after: readonly SetIssue[]): string {
  const text = words.trim()
  if (!text) return text
  const delta = checkDelta(before, after)
  if (!delta.added.length) return text
  const claims = delta.added.some((i) => GROUND.has(i.check)) ? [...CLAIM, ...CLEAR_CLAIM] : CLAIM
  const sentences = sentencesOf(text)
  const kept = sentences.filter((x) => !claims.some((re) => re.test(x)))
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

/** An ask to fix or clear something (a check's Fix or Ask, or the person's own words): the kind of ask whose answer
 *  must not trade one check of the ground for another (issue #583). */
const FIX_ASK = /\b(?:fix|clear|resolve|sort out|get rid of)\b/i
export const isFixAsk = (ask: Pick<LoopAsk, 'words' | 'issues'>): boolean => !!ask.issues?.length || FIX_ASK.test(ask.words ?? '')

/** The checks of the ground a fix added that the set did not have when asked (a fence moved off a road into a bay). */
export function madeWorse(before: readonly SetIssue[], after: readonly SetIssue[]): SetIssue[] {
  return checkDelta(before, after).added.filter((i) => GROUND.has(i.check))
}

/** The most new checks a repair round names, and the room each takes. */
const MAX_WORSE = 6
/** What a repair round says of the new checks the last answer's fix made (issue #583: asked to clear a fence that
 *  narrowed a road, the Producer moved the fence into a truck bay and only said the bay would overlap): move both
 *  together, or take the change back and say why. */
export function worseWords(worse: readonly SetIssue[]): string {
  const lines = worse.slice(0, MAX_WORSE).map((i) => `- ${clip(i.msg, 220)}`)
  const more = worse.length - lines.length
  return `Your fix made ${worse.length === 1 ? 'a new check' : `${worse.length} new checks`} the set did not have:\n${lines.join('\n')}${more > 0 ? `\n- and ${more} more` : ''}\nA fix must not trade one check for another. Move what is now in the way together with what you moved, by the same amount, so what was enclosed stays enclosed and neither overlaps; or put what you moved back where it was (propose nothing else for it) and say in the words why the check cannot be cleared without the person's choice.`
}

class StoppedError extends Error { constructor() { super('Stopped') } }

/** A call that ran out of time at the relay (its job's error code, jobs.ts SetAskError), not one that was refused. */
const ranOut = (e: unknown): boolean => (e as { code?: unknown } | null)?.code === 'timeout'

/** Run an ask's rounds. `onRound` hears each finished round (the card's steps). Never throws: a failed call ends the
 *  run with what the rounds before it kept. */
export async function runRounds(ask: LoopAsk, deps: LoopDeps, opts: { signal?: AbortSignal; onRound?: (rounds: RoundLog[]) => void; maxRounds?: number } = {}): Promise<LoopResult> {
  const signal = opts.signal ?? new AbortController().signal
  const max = Math.max(1, Math.min(MAX_ROUNDS, opts.maxRounds ?? MAX_ROUNDS))
  const inPhase = ask.phase ? { inPhase: ask.phase.name } : {}
  const start = ask.plan
  const steps = ask.steps ?? stepsFor(start)
  const scope = (ask.scope ?? []).filter((id) => start.items[id])
  // The focus goes by id (what the set is keyed by) and by the name the person sees.
  const about = scope.map((id) => { const name = itemName(id, start.items[id]); return name === id.replace(/_/g, ' ') ? `"${id}"` : `"${id}" (${clip(name, 60)})` })
  const scoped = scope.length ? clip(`\n\nAbout: ${about.join(', ')}.`, MAX_WORDS / 4) : ''
  const asked = ask.words?.trim() ?? ''
  const room = MAX_WORDS - scoped.length
  let copy = structuredClone(start)
  let issues: SetIssue[] = ask.checks ? [...ask.checks] : []
  let checked = !!ask.checks
  const rounds: RoundLog[] = []
  const refused: Refusal[] = []
  const undone: string[] = []
  const why: Record<string, string> = {}
  const meets: Record<string, string[]> = {}
  let words = ''
  let stop: StopReason = 'rounds'
  let error: string | undefined
  // The part in hand and those still to go: what a failure leaves undone.
  let doing: Part | undefined
  let queue: Part[] = []
  let inParts = false
  const check = () => { if (signal.aborted) throw new StoppedError() }
  let before: SetIssue[] | undefined
  // A scale the first answer made of the set as asked about (features/set-phases.clan): it stays one change on the card,
  // and every other change is said against the set as the scale leaves it.
  let scaled: { op: NonNullable<Proposal['scale']>; base: DocPlan } | undefined
  let changed = false
  const fixing = isFixAsk(ask)
  const result = (): LoopResult => {
    const proposal = scaled ? { ...planDiff(scaled.base, copy, why), scale: scaled.op, base_version: start.version } : planDiff(start, copy, why)
    const worse = fixing && before ? madeWorse(before, issues) : []
    return {
      proposal, plan: copy, issues, refused, rounds, words: checkedWords(ownWords(words, asked), before ?? issues, issues), stop,
      notes: [
        ...(worse.length ? [`This fix makes ${worse.length === 1 ? 'a new check' : `${worse.length} new checks`}: ${clip(worse[0]!.msg, 200)}${worse.length > 1 ? ` (and ${worse.length - 1} more)` : ''} Untick the change that causes it, or ask the Producer to move both together.`] : []),
        ...heedNotes(proposal, start, copy, { words: asked, scope, layout: !Object.keys(start.items).length }),
      ],
      ...(Object.keys(meets).length ? { meets } : {}), ...(undone.length ? { undone } : {}), ...(error ? { error } : {}),
    }
  }

  try {
    for (const step of steps) {
      let stepStop: StopReason = 'rounds'
      // The changes the relay left out: a fix round asks for them again (repairWords).
      let leftOut: string[] = []
      const note = pointsOf(asked)
      queue = step === 'change' && asked ? firstParts(note, asked.length > room) : [{ points: asked ? [asked] : [] }]
      inParts = queue.length > 1
      const said: string[] = []
      let answered = 0, repairs = 0, timeouts = 0
      // The new ground checks a fix made, told to the Producer once (worseWords): then the card says what is left.
      let worseTold = false
      for (;;) {
        check()
        if (!checked) { issues = await deps.compile(copy); checked = true; check() }
        before ??= [...issues]
        const errors = errorsOf(issues), unplaced = unplacedOf(issues)
        doing = queue.shift()
        const first = doing !== undefined
        const worse = !first && fixing && step === 'change' && !worseTold && changed ? madeWorse(before, issues) : []
        if (!first) {
          // A fix round goes only while errors, placement failures or left-out changes are left, or a fix made a new
          // check of the ground (once), and at most max - 1 of them follow the ask's own round (or its parts).
          if (!errors && !unplaced && !leftOut.length && !worse.length) { stepStop = 'clean'; break }
          if (repairs >= max - 1) break
          repairs++
          if (worse.length) worseTold = true
        }
        const round = answered + 1
        const sending = issuesToSend(issues, first ? ask.issues : worse)
        const input: SetPlanInput = {
          step: first ? step : 'change',
          base_version: copy.version,
          plan: { name: copy.name, version: copy.version, site: copy.site, items: copy.items, ...(copy.cameras ? { cameras: copy.cameras } : {}), ...(copy.camera_paths ? { camera_paths: copy.camera_paths } : {}), ...(copy.phases ? { phases: copy.phases } : {}) },
          ...(ask.phase ? { phase: ask.phase.id } : {}),
          ...(sending.length ? { issues: sending as unknown as NonNullable<SetPlanInput['issues']> } : {}),
          // A note done in parts is not asked for again whole by its fix rounds: that is the call that ran out of time.
          words: first ? (inParts ? partWords(note, doing!, room) : clip(asked, room)) + scoped
            : worse.length ? clip(`${repairWords(undefined, round, errors, unplaced, leftOut)} ${worseWords(worse)}`, MAX_WORDS)
              : repairWords(inParts ? undefined : ask.words, round, errors, unplaced, leftOut),
          ...(ask.requirements?.length ? { requirements: ask.requirements } : {}),
          ...(first && ask.refs?.length ? { refs: ask.refs.slice(0, MAX_REFS) } : {}),
        }
        if (!input.words) delete input.words
        let answer: SetPlanResult
        try {
          answer = await deps.send(input, signal)
        } catch (e) {
          if (signal.aborted || step !== 'change' || !first || !ranOut(e)) throw e
          timeouts++
          const halves = halve(doing!)
          if (timeouts >= MAX_TIMEOUTS) {
            undone.push(...[doing!, ...queue].flatMap((p) => p.points))
            queue = []
          } else if (halves.length) {
            inParts = true
            queue.unshift(...halves)
            continue
          } else undone.push(...doing!.points)
          doing = undefined
          if (!queue.length && !answered) { undone.length = 0; throw e }
          continue
        }
        check()
        answered++
        for (const [id, items] of Object.entries(answer.meets ?? {})) meets[id] = [...new Set([...(meets[id] ?? []), ...items])]
        const part = first && inParts ? { part: partName(doing!) } : {}
        doing = undefined
        const dropped = (answer.dropped ?? []).filter((d) => typeof d === 'string' && d.trim())
        leftOut = first ? [...leftOut, ...dropped] : dropped
        const lost = dropped.length ? { leftOut: dropped.length } : {}
        // The contract's proposal, read as the room's patch shape (model.Proposal: an added item names its kind).
        const proposal = answer.proposal as (Proposal & { base_version: number }) | undefined
        const nothing = !proposal || !changeCount(proposal)
        // In parts, each part's words are kept; a part whose every change was left out has only the relay's note of it,
        // which is not true of the whole.
        if (inParts) { if (answer.words && !(nothing && dropped.length)) said.push(answer.words); words = said.join(' ') || answer.words || words } else words = answer.words || words
        if (nothing) {
          rounds.push({ ...inPhase, step, round, words: answer.words, by: answer.by, changes: 0, refused: [], errors, warnings: warningsOf(issues), errorsBefore: errors, ...lost, unplaced, unplacedBefore: unplaced, ...part })
          opts.onRound?.([...rounds])
          // Everything this answer proposed was left out: the next round tells the agent why, so it can try again.
          if (queue.length || (leftOut.length && repairs < max - 1)) continue
          stepStop = 'nothing'
          break
        }
        // A proposal made against another version is refused whole (stale_proposal): the relay echoes the version sent.
        if (proposal.base_version !== copy.version) {
          const r = { id: 'proposal', why: `The proposal was made against version ${proposal.base_version}; the set is version ${copy.version}. Nothing was applied: ask again` }
          refused.push(r)
          rounds.push({ ...inPhase, step, round, words: answer.words, by: answer.by, changes: 0, refused: [r], errors, warnings: warningsOf(issues), errorsBefore: errors, unplaced, unplacedBefore: unplaced, ...part })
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
          // the scale alone, on the set as asked about: what the card's other rows are said against
          if (proposal.scale && !changed && !scaled) {
            const only = await deps.accept(copy, { scale: proposal.scale })
            check()
            if (changeCount(only.accepted)) scaled = { op: proposal.scale, base: { ...applyPatch(copy, only.accepted), version: copy.version } }
          }
          changed = true
          copy = applyPatch(copy, accepted)
          issues = await deps.compile(copy)
          check()
        }
        rounds.push({ ...inPhase, step, round, words: answer.words, by: answer.by, changes: kept, refused: no, errors: errorsOf(issues), warnings: warningsOf(issues), errorsBefore: errors, ...lost, unplaced: unplacedOf(issues), unplacedBefore: unplaced, ...part })
        opts.onRound?.([...rounds])
        if (!kept && !queue.length) { stepStop = 'nothing'; break }
      }
      stop = stepStop
    }
    if (!mustFix(issues)) stop = 'clean'
  } catch (e) {
    if (e instanceof StoppedError || signal.aborted) stop = 'stopped'
    else {
      stop = 'failed'
      error = e instanceof Error ? e.message : String(e)
      if (inParts && rounds.length) undone.push(...[...(doing ? [doing] : []), ...queue].flatMap((p) => p.points))
    }
  }
  return result()
}

const STEP_WORDS: Record<RoundLog['step'], string> = { site: 'paths and fences', units: 'structures and rows', people: 'people and dressing', change: '' }

/** "Round 1 · paths and fences · 6 changes · 2 errors", "Round 1 · in Build · 1 change · no errors", "Round 2 · changes · 1 change · fixed 6 · no errors",
 *  "Round 1 · people and dressing · 12 changes · no errors · 3 not placed", "Round 1 · no change · no errors · 8 left out". */
export function roundWords(r: RoundLog): string {
  const parts = [`Round ${r.round}`, ...(r.inPhase ? [`in ${r.inPhase}`] : []), ...(r.part ? [r.part] : []), ...(r.step === 'change' ? [] : [STEP_WORDS[r.step]])]
  parts.push(r.changes ? `${r.changes} ${r.changes === 1 ? 'change' : 'changes'}` : 'no change')
  const was = r.errorsBefore + (r.unplacedBefore ?? 0), now = r.errors + (r.unplaced ?? 0)
  if (r.round > 1 && was > now) parts.push(`fixed ${was - now}`)
  parts.push(r.errors ? `${r.errors} ${r.errors === 1 ? 'error' : 'errors'}` : 'no errors')
  if (r.unplaced) parts.push(`${r.unplaced} not placed`)
  if (r.leftOut) parts.push(`${r.leftOut} left out`)
  return parts.join(' · ')
}
