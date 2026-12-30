// The Set agent's state per set, in this page (features/set-agent.clan): the run in flight with its rounds and Stop, the
// proposal waiting for review with its ticks, and what was applied or discarded. Kept outside React so a run goes on
// while the room is closed and its card is there when the room opens again. Only one proposal per set is open at a
// time (ui-spec §6.2). Nothing here is in the document: a reload ends a run and drops a waiting card.

import type { SetIssue } from '../engine'
import type { ChangeRow } from './diff'
import type { LoopResult, RoundLog, Step } from './loop'

export interface AgentAsk {
  words?: string
  /** The selection, or a check's items. */
  scope: string[]
  /** Checks to fix first (Ask Claude on a check). */
  issues?: SetIssue[]
  steps?: Step[]
}

export type AgentPhase = 'running' | 'review' | 'applied' | 'discarded' | 'failed'

export interface AgentRun {
  phase: AgentPhase
  ask: AgentAsk
  /** The set's version when asked: the proposal is made against it (stale when the set moved on). */
  baseV: number
  rounds: RoundLog[]
  /** While running: Stop. */
  controller?: AbortController
  result?: LoopResult
  rows?: ChangeRow[]
  ticked?: ReadonlySet<string>
  applied?: { n: number; of: number; label: string; refused: { id: string; why: string }[] }
  error?: string
  at: number
  /** The phase the person was looking at when they asked (features/set-phases-more.clan): the rounds checked it. */
  inPhase?: { id: string; name: string }
}

const runs = new Map<string, AgentRun>()
const subs = new Map<string, Set<() => void>>()

export const agentRun = (setId: string): AgentRun | undefined => runs.get(setId)

export function subscribeAgent(setId: string, fn: () => void): () => void {
  const s = subs.get(setId) ?? new Set()
  s.add(fn)
  subs.set(setId, s)
  return () => { s.delete(fn) }
}

/** Change a set's run (a new object each time, for useSyncExternalStore). */
export function updateAgent(setId: string, fn: (r: AgentRun | undefined) => AgentRun | undefined): void {
  const next = fn(runs.get(setId))
  if (next) runs.set(setId, next)
  else runs.delete(setId)
  for (const f of subs.get(setId) ?? []) f()
}

/** For tests: forget every run. */
export function resetAgents(): void {
  for (const r of runs.values()) r.controller?.abort()
  runs.clear()
  for (const s of subs.values()) for (const f of s) f()
}

export const ASK_FOCUS_EVENT = 'napkin:set-ask-focus'
/** Put the cursor in the room's Ask box (the band's Ask Claude, the empty site's Describe it). */
export const focusAsk = () => window.dispatchEvent(new Event(ASK_FOCUS_EVENT))
/** Fill the ask box with words and focus it (a shot's Ask for a move; features/set-phases-more.clan). */
export const ASK_FILL_EVENT = 'napkin:set-ask-fill'
export const fillAsk = (words: string) => window.dispatchEvent(new CustomEvent(ASK_FILL_EVENT, { detail: words }))
