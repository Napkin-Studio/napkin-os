// The staged build (features/producer-reads-all.clan): the site first, then the ground and services, the structures, what
// stands inside them, the people and dressing, and the cameras. Each stage is given the lines of the list it must satisfy and
// the part of the drawing that covers them, is built and measured here (check.ts), and gets a few rounds to close its gaps.
// A stage that is done is written to the set at once, as one undo step, so Stop, a failure or a closed page loses nothing,
// and Build carries on: a line that is already met is never asked for again.
//
// Every stage gets its first pass, with one round to put it right, before any gets a second round. A part that was too much
// for one call goes again in smaller ones, and a line that is too much on its own is noted and left. What the whole build may
// take is in limits.ts.
import { SET_STAGES, type SetNeedLine, type SetPlanInput, type SetPlanResult, type SetRequirement, type SetStage } from '../../contracts/types'
import { applyPatch, changeCount, planDiff, planOf, type DocPlan } from '../agent/diff'
import { issuesToSend, leftOutWords, mustFix, type Refusal } from '../agent/loop'
import type { Built } from '../engine'
import type { Proposal, SetEntity } from '../model'
import type { SetAnswer } from '../agent/jobs'
import { checkAll, checkLine, lineFor, planHash, siteFor, siteUnread, type NeedStates } from './check'
import { buildEstimate, limitWords, shownCost } from './estimate'
import { Budget, LimitHit, LIMITS, Size, tooMuch, type Limits, type Spend } from './limits'
import { inOrder, type Needs } from './list'

export const STAGE_NAMES: Record<SetStage, string> = {
  site: 'Site, access and what is there', ground: 'Ground and services', structures: 'Structures', inside: 'Inside', people: 'People, signs and dressing', cameras: 'Cameras',
}
/** Rounds a part of a stage gets to close its gaps after its first answer. */
export const MAX_FIX = 2
/** How much one call is asked to build: a line is 1, and more when it has many places. */
export const LOAD = 15
/** Lines the last check judges in one call. */
const JUDGE_LOAD = 40
/** Rules that go with every stage (a height limit holds for all of them). */
const RULES_MAX = 20

export interface BuildProgress { stage: SetStage; done: SetStage[]; words: string; calls: number }
export interface BuildDeps {
  send(input: SetPlanInput, signal: AbortSignal): Promise<SetAnswer>
  accept(plan: DocPlan, patch: Proposal): Promise<{ accepted: Proposal; refused: Refusal[] }>
  build(plan: DocPlan): Promise<Built>
  /** The set as it is in the document now, every write landed. */
  now(): Promise<SetEntity | undefined>
  /** Write what a stage made: one undo step. */
  write(accepted: Proposal, words: string): Promise<boolean>
  /** Keep what the build learned of the list (which items stand for a line, a judgement, a stage done): no undo step. */
  note(fn: (needs: Needs, built: SetStage[]) => void): Promise<void>
  /** The pictures that matter to these lines: the drawing, the cut of it that covers them, and what else shows them. */
  pictures(lines: readonly SetRequirement[], stage: SetStage): Promise<NonNullable<SetPlanInput['refs']>>
}
/** Why it ended. `limit`: at a hard cap, with everything built kept. `site`: it did not start, since the site drawing could not
 *  be read and nobody has said how big the site is. `left`: the stages that did not get their first pass. */
export interface BuildEnd extends Spend { stop: 'done' | 'stopped' | 'failed' | 'limit' | 'site'; error?: string; refused: Refusal[]; notes: string[]; done: SetStage[]; left: SetStage[] }

type Line = SetRequirement & { id: string }
/** The set as a plan copy would leave it, for the check. */
const asSet = (set: SetEntity, p: DocPlan, needs: Needs): SetEntity => ({ ...set, site: { ...set.site, ...p.site }, items: p.items, cameras: p.cameras, requirements: needs })

/** The lines of a stage that are still to do: missing or partly there. */
export function toDo(set: SetEntity, stage: SetStage, states: NeedStates): Line[] {
  return inOrder(set.requirements).filter((r) => r.type === 'need' && r.stage === stage && ['missing', 'partly'].includes(states.get(r.id)?.status ?? 'missing'))
}

/** How much a line is: 1, and more when it has many places. */
const load = (lines: readonly Line[]) => lines.reduce((n, l) => n + 1 + (l.places?.length ?? 0) / 10, 0)
/** The first of these lines, as many as one answer can build: always one at least. */
function take(lines: readonly Line[], size: number): Line[] {
  let n = 0
  while (n < lines.length && (!n || load(lines.slice(0, n + 1)) <= size)) n++
  return lines.slice(0, n)
}
/** Lines in calls of a size one answer can build. */
export function loads(lines: readonly Line[], size = LOAD): Line[][] {
  const out: Line[][] = []
  for (let left = lines; left.length; left = left.slice(out.at(-1)!.length)) out.push(take(left, size))
  return out
}

/** Lines to build (round 0) or to put right. `met`: those of the same part that were met, so a round that breaks one hears of it. */
interface Task { stage: SetStage; round: number; lines: Line[]; met: Line[]; leftOut: string[] }

/** Build every stage that has something to do. Never throws: what is done is in the set, and the end says why it ended. */
export async function buildAll(deps: BuildDeps, signal: AbortSignal, onProgress: (p: BuildProgress) => void, limits: Limits = LIMITS): Promise<BuildEnd> {
  const refused: Refusal[] = [], notes: string[] = [], done: SetStage[] = []
  const stop = () => { if (signal.aborted) throw new DOMException('Stopped', 'AbortError') }
  const budget = new Budget(async (input) => { stop(); const a = await deps.send(input, signal); stop(); return a }, limits)
  const size = { build: new Size(LOAD), fix: new Size(LOAD), judge: new Size(JUDGE_LOAD) }
  const later: Task[] = []
  const end = (why: BuildEnd['stop'], error?: string): BuildEnd => ({ stop: why, ...(error ? { error } : {}), ...budget.spend, refused, notes, done, left: SET_STAGES.filter((s) => !done.includes(s)) })
  const say = (stage: SetStage, words: string) => onProgress({ stage, done: [...done], words, calls: budget.spend.calls })
  const send = async (input: SetPlanInput) => {
    try { return await budget.send(input) } catch (e) {
      if (tooMuch(e) && budget.spend.lost === limits.lostSoft) for (const s of Object.values(size)) s.halve()
      throw e
    }
  }

  /** One stage: its first pass, or (`again`) what is left to put right in it. */
  const work = async (stage: SetStage, again?: Task[]): Promise<void> => {
    stop()
    const set = await deps.now()
    if (!set) throw new Error('This set is no longer in the project.')
    const start = planOf(set)
    let needs: Needs = set.requirements ?? {}
    const before = await deps.build(start)
    const states = checkAll(set, before)
    const open = toDo(set, stage, states)
    const shots = !again && stage === 'cameras' && !open.length && !Object.keys(set.cameras ?? {}).length && !!Object.keys(set.items).length
    // (the list may have been edited since a part was put off: its lines are taken as they are now)
    const now = (lines: readonly Line[]) => lines.flatMap((l) => (needs[l.id] ? [{ ...needs[l.id]!, id: l.id }] : []))
    const queue: Task[] = again ? again.map((t) => ({ ...t, lines: now(t.lines).filter((l) => open.some((o) => o.id === l.id)), met: now(t.met) })).filter((t) => t.lines.length)
      : open.length || shots ? [{ stage, round: 0, lines: open, met: [], leftOut: [] }] : []
    const rules = inOrder(needs).filter((r) => r.type === 'rule').sort((a, b) => Number(b.stage === stage) - Number(a.stage === stage)).slice(0, RULES_MAX)
    let copy = start, built = before
    const why: Record<string, string> = {}
    const bound: Record<string, string[]> = {}
    const keep = async () => {
      // one undo step for the pass, through the engine's pin check once more, on the set as it is by now
      const patch = planDiff(start, copy, why)
      if (changeCount(patch)) {
        const live = await deps.now()
        if (live) {
          const { accepted, refused: no } = await deps.accept(planOf(live), patch)
          for (const r of no) if (!refused.some((x) => x.id === r.id && x.why === r.why)) refused.push(r)
          if (changeCount(accepted)) await deps.write(accepted, `Build: ${STAGE_NAMES[stage].toLowerCase()}${again ? ', put right' : ''} (the Producer)`)
        }
      }
      if (Object.keys(bound).length) await deps.note((n) => { for (const [id, items] of Object.entries(bound)) if (n[id]) n[id]!.items = items })
    }
    const stateOf = (l: Line) => checkLine({ ...l, ...(needs[l.id]?.items ? { items: needs[l.id]!.items } : {}) }, asSet(set, copy, needs), built)
    const unmet = (l: Line) => ['missing', 'partly'].includes(stateOf(l).status)
    try {
      while (queue.length) {
        const task = queue[0]!, { round } = task
        const kind = round ? size.fix : size.build
        const part = take(task.lines, kind.now), more = task.lines.length - part.length
        const count = `${part.length} ${part.length === 1 ? 'line' : 'lines'} of the list${more ? `, then ${more} more` : ''}`
        say(stage, round ? (part.length ? `Putting right ${count}` : 'Clearing what the build check found') : part.length ? count : 'Three views of the site')
        const refs = round || !part.length ? [] : await deps.pictures(part, stage)
        const lines: SetNeedLine[] = [...part.map((l) => lineFor(l, stateOf(l))), ...rules.map((r) => lineFor(r))].slice(0, 80)
        const issues = round ? issuesToSend(built.issues).slice(0, 20) : []
        const input: SetPlanInput = {
          step: 'change', stage, base_version: copy.version, plan: { name: copy.name, version: copy.version, site: copy.site, items: copy.items, ...(copy.cameras ? { cameras: copy.cameras } : {}), ...(copy.phases ? { phases: copy.phases } : {}) },
          words: words(stage, round, part.length, task.leftOut), ...(lines.length ? { requirements: lines } : {}),
          // (a round after the first closes gaps with numbers it has: the pictures are not paid for twice)
          ...(refs.length ? { refs } : {}), ...(issues.length ? { issues: issues as unknown as NonNullable<SetPlanInput['issues']> } : {}),
        }
        let answer: SetAnswer
        try { answer = await send(input) } catch (e) {
          if (!tooMuch(e)) throw e
          if (part.length > 1) { kind.lost(load(part)); continue }   // the same lines again, fewer at a time
          notes.push(`${STAGE_NAMES[stage]}: ${part[0] ? `“${part[0].what}”` : round ? 'what the build check found' : 'the three views'} was too much for one step, even on its own, so it was left.`)
          task.lines = task.lines.slice(1)
          if (!task.lines.length) queue.shift()
          continue
        }
        if (answer.over) { if (part.length > 1) kind.over(load(part)) } else kind.ok()
        const leftOut = [...(answer.dropped ?? [])]
        if (answer.proposal && changeCount(answer.proposal as Proposal) && answer.proposal.base_version === copy.version) {
          const { accepted, refused: no } = await deps.accept(copy, answer.proposal as Proposal)
          for (const r of no) leftOut.push(r.why)
          Object.assign(why, accepted.why ?? {})
          if (changeCount(accepted)) { copy = applyPatch(copy, accepted); built = await deps.build(copy) }
        }
        for (const [id, items] of Object.entries(answer.meets ?? {})) {
          if (!needs[id]) continue
          const real = items.filter((i) => copy.items[i] || copy.cameras?.[i])
          if (!real.length) continue
          bound[id] = real
          needs = { ...needs, [id]: { ...needs[id]!, items: real } }
        }
        stop()
        const all = [...part, ...task.met], gaps = all.filter(unmet)
        if (more) Object.assign(task, { lines: task.lines.slice(part.length), met: [], leftOut: [] })
        else queue.shift()
        const next: Task = { stage, round: round + 1, lines: gaps, met: all.filter((l) => !gaps.includes(l)), leftOut }
        if (!round) {
          if (!gaps.length && !newTrouble(before, built) && !leftOut.length) continue
          // Past a soft cap what is not built yet goes first, and what only the build check found is left to the checks list.
          if (!budget.tight) queue.unshift(next)
          else if (gaps.length) later.push(next)
        } else if (gaps.length && gaps.length < part.length && round < MAX_FIX) later.push(next)
        // (a round that closed no gap is the last: another would be paid for and change nothing)
      }
    } finally { await keep() }
    if (again) return
    done.push(stage)
    await markBuilt(deps, set, stage)
  }

  try {
    const first = await deps.now()
    if (!first) throw new Error('This set is no longer in the project.')
    if (siteUnread(first)) return end('site')
    // The ground first, and that is a sum: as big as the list says, with room for every place read off the drawing.
    const site = siteFor(first)
    if (site) await deps.write({ site }, `Build: make the site ${site.w} × ${site.d} m (the Producer)`)
    const states = checkAll(first, await deps.build(planOf(first)))
    budget.usdSoft = shownCost(buildEstimate(first, SET_STAGES.reduce((n, s) => n + toDo(first, s, states).length, 0)))
    // Carrying on: the stages that have not had their first pass come before those that have.
    const had = first.reading?.built ?? []
    for (const stage of [...SET_STAGES.filter((s) => !had.includes(s)), ...SET_STAGES.filter((s) => had.includes(s))]) await work(stage)
    while (later.length) {
      const stage = later[0]!.stage
      const tasks = later.filter((t) => t.stage === stage)
      for (const t of tasks) later.splice(later.indexOf(t), 1)
      const some = tasks.filter((t) => t.round < 2 || !budget.tight)
      if (some.length) await work(stage, some)
    }
    // What nothing can measure: the rules, and the lines something stands for that has no number to check.
    await judge(deps, send, () => say('cameras', 'Checking what cannot be measured'), size.judge)
    return end('done')
  } catch (e) {
    if (signal.aborted || (e as { name?: unknown }).name === 'AbortError') return end('stopped')
    if (e instanceof LimitHit) return end('limit', limitWords(e.which, limits))
    return end('failed', e instanceof Error ? e.message : String(e))
  }
}
const markBuilt = (deps: BuildDeps, set: SetEntity, stage: SetStage) => (set.reading?.built?.includes(stage) ? Promise.resolve() : deps.note((_n, b) => { if (!b.includes(stage)) b.push(stage) }))
/** More must-fix findings than the stage began with. */
const newTrouble = (a: Built, b: Built) => mustFix(b.issues) > mustFix(a.issues)

function words(stage: SetStage, round: number, n: number, leftOut: readonly string[]): string {
  const what = STAGE_NAMES[stage].toLowerCase()
  if (!round) return n ? `Build this stage: ${what}. Build every line in requirements, at the sizes, counts and places they give.` : 'Add three cameras: one that shows the whole site from above at an angle, one at eye level at its main entrance, and one at eye level in its main part.'
  const ask = n ? `Round ${round + 1}: the set was built and measured. Close the gap each line gives, without moving anything pinned.` : `Round ${round + 1}: fix what the checks found, without moving anything pinned and without changing what the lines ask for.`
  return `${ask}${leftOut.length ? ` ${leftOutWords(leftOut)}` : ''}`.slice(0, 2000)
}

/** Ask the model about the lines nothing can measure, and keep each answer for this very plan. */
export async function judge(deps: Pick<BuildDeps, 'now' | 'build' | 'note'>, send: (i: SetPlanInput) => Promise<SetPlanResult & { over?: boolean }>, tell: () => void = () => {}, size = new Size(JUDGE_LOAD)): Promise<number> {
  const set = await deps.now()
  if (!set) return 0
  const plan = planOf(set)
  const states = checkAll(set, await deps.build(plan))
  const ask = inOrder(set.requirements).filter((r) => states.get(r.id)?.ask)
  if (!ask.length) return 0
  tell()
  const hash = planHash(set)
  for (let left = ask; left.length;) {
    const some = left.slice(0, Math.max(1, Math.floor(size.now)))
    let a: SetPlanResult & { over?: boolean }
    try {
      a = await send({ step: 'check', base_version: set.v, plan: { name: set.name, site: plan.site, items: plan.items }, requirements: some.map((r) => lineFor(r, states.get(r.id))) })
    } catch (e) {
      if (!tooMuch(e)) throw e
      if (some.length > 1) size.lost(some.length)
      else left = left.slice(1)   // it stays "not checked", which is what the list says of it
      continue
    }
    if (a.over) { if (some.length > 1) size.over(some.length) } else size.ok()
    left = left.slice(some.length)
    await deps.note((n) => {
      for (const j of a.judged ?? []) if (n[j.id]) {
        n[j.id]!.judged = { status: j.status, ...(j.why ? { why: j.why.slice(0, 300) } : {}), plan: hash }
        if (j.items?.length && !n[j.id]!.items?.length) n[j.id]!.items = j.items
      }
    })
  }
  return ask.length
}
