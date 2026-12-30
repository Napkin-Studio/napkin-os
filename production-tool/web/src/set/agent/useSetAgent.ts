// The room's door to the Set agent (features/set-agent.clan): ask (words, the selection as scope, checks to fix), Stop,
// tick, preview, Apply, Discard, Ask again, Unpin and ask again. The rounds run through set/agent/loop.ts on a copy; the
// preview of the ticked changes runs the engine's pin-checked path on a copy (debounced 250 ms; the engine slices its
// work so no task runs long); Apply writes the ticked changes through the same path as ONE document write, one undo
// step labelled with the change count (model.writeAccepted, the one path that could touch a pin).

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useServices } from '../../app/context'
import { undo, undoLabels } from '../../doc/undo'
import type { Built, SetEngine, SetIssue } from '../engine'
import { setOf, setPinned, setsOf, writeAccepted, type Proposal, type SetEntity } from '../model'
import { systemUpdate } from '../../doc/store'
import { linesForAsk, picturesForAsk } from '../needs/ask'
import { checkAll } from '../needs/check'
import { applyPatch, changeCount, checkDelta, pick, planIn, planOf, rowsOf, tick as tickRows, type DocPlan } from './diff'
import { assetRef } from '../../jobs/assets'
import { askSetAgent, setPlanRefs } from './jobs'
import { refPicks } from '../refPicks'
import { phasesOf, planAtPhase } from '../phases'
import { runRounds, type LoopDeps } from './loop'
import { agentRun, subscribeAgent, updateAgent, type AgentAsk, type AgentRun } from './store'

/** How long the ticks settle before the preview is built again (ui-spec §6.2). */
export const PREVIEW_MS = 250

export interface Preview {
  /** The set as built with the ticked changes (the ghosts are drawn from it). */
  built: Built
  delta: { fixed: SetIssue[]; added: SetIssue[] }
  /** The ticks and the proposal it was built for (an older one shows until the new one is built). */
  ticked: ReadonlySet<string>
  proposal: Proposal
}

export interface SetAgent {
  run: AgentRun | undefined
  preview: Preview | null
  /** The set moved on since Claude proposed this (ui-spec §6.2 Stale): Apply is off and Ask again is offered. */
  stale: boolean
  hover: string | null
  setHover(id: string | null): void
  ask(a: AgentAsk): void
  stop(): void
  tick(id: string, on: boolean): void
  apply(): Promise<void>
  discard(): void
  dismiss(): void
  askAgain(): void
  unpinAndAsk(id: string): Promise<void>
  undoApplied(): Promise<void>
}

/** The engine's two calls the rounds need, on a plan copy. The checks are of the phase the person is looking at
 *  (features/set-phases-more.clan): what stands in it, and its shots; null (All) is the whole set less the shots that
 *  show a phase (planAtPhase). The pin check is on the whole plan. */
export function loopDeps(engine: SetEngine, send: LoopDeps['send'], phase: string | null = null): LoopDeps {
  return {
    send,
    accept: (plan: DocPlan, patch) => engine.accept(planIn(plan), patch),
    compile: async (plan: DocPlan) => (await engine.compile(planIn(planAtPhase(plan, phase)))).issues,
  }
}

/** The Set agent for a set. `built`: the room's last build of what is shown (the phase's when one is); `phase`: the
 *  phase shown (null: All). */
export function useSetAgent(set: SetEntity, engine: SetEngine | null, built: Built | null, phase: string | null = null): SetAgent {
  const { runner, doc, relay } = useServices()
  const run = useSyncExternalStore(useCallback((fn) => subscribeAgent(set.id, fn), [set.id]), () => agentRun(set.id))
  const [preview, setPreview] = useState<Preview | null>(null)
  const [hover, setHover] = useState<string | null>(null)
  const builtRef = useRef(built)
  useEffect(() => { builtRef.current = built }, [built])

  const ask = useCallback((a: AgentAsk) => {
    if (!engine) return
    const now = setOf(doc.get(), set.id)
    if (!now) return
    agentRun(set.id)?.controller?.abort()
    const controller = new AbortController()
    const shown = phase ? phasesOf(now).find((p) => p.id === phase) : undefined
    const inPhase = shown ? { id: shown.id, name: shown.name } : undefined
    updateAgent(set.id, () => ({ phase: 'running', ask: a, baseV: now.v, rounds: [], controller, at: Date.now(), ...(inPhase ? { inPhase } : {}) }))
    const deps = loopDeps(engine, (input, signal) => askSetAgent(runner, doc, set.id, input, signal), inPhase?.id ?? null)
    const checks = builtRef.current?.issues
    // The person's last edit is in the document at once, but its version lands only when the document's writes drain
    // (model/store.ts, a 250 ms debounce). Asked inside that window, the proposal was based on the old version and
    // came back stale, Apply disabled. Drain first, then plan on the set and the version it has.
    // The pictures linked into the set go too (its Refs tab; UAT 2026-12-21: a texture linked for the look never reached the
    // Producer), uploaded once while the document drains; one this browser cannot upload is left out.
    // The lines of the set's list the ask is about go with it, and the pictures those lines came from go first
    // (features/producer-reads-all.clan): not only the first few linked.
    const lines = now.requirements ? linesForAsk(now, a.words ?? '', a.scope, builtRef.current ? checkAll(now, builtRef.current) : undefined) : []
    const matter = picturesForAsk(doc.get(), now, a.words ?? '', lines)
    const refs = setPlanRefs(doc.get(), set.id, (sha) => assetRef(relay, sha, doc.get()), refPicks(set.id), matter).catch(() => [])
    void doc.flush().catch(() => {}).then(() => refs).then((linked) => {
      const settled = setOf(doc.get(), set.id) ?? now
      if (agentRun(set.id)?.controller !== controller) return null
      updateAgent(set.id, (r) => (r?.controller === controller ? { ...r, baseV: settled.v } : r))
      const plan = planOf(settled)
      return runRounds({ plan, words: a.words, scope: a.scope, issues: a.issues, ...(checks ? { checks } : {}), ...(a.steps ? { steps: a.steps } : {}), ...(linked.length ? { refs: linked } : {}), ...(lines.length ? { requirements: lines } : {}), ...(inPhase ? { phase: inPhase } : {}) }, deps, {
        signal: controller.signal,
        onRound: (rounds) => updateAgent(set.id, (r) => (r?.controller === controller ? { ...r, rounds } : r)),
      }).then((result) => ({ result, plan }))
    }).then((done) => {
      if (!done) return
      const { result, plan } = done
      updateAgent(set.id, (r) => {
        if (r?.controller !== controller) return r
        const n = changeCount(result.proposal)
        if (!n && !result.refused.length) {
          return { ...r, phase: 'failed', controller: undefined, result, error: result.error ?? (result.stop === 'stopped' ? 'Stopped: nothing was proposed.' : [result.words || 'The Producer proposed no change.', result.undone?.length ? `It ran out of time on: ${result.undone.join(' ')}` : ''].filter(Boolean).join(' ')) }
        }
        const rows = rowsOf(result.proposal, plan)
        return { ...r, phase: 'review', controller: undefined, result, rows, ticked: new Set(rows.map((x) => x.id)), ...(result.error ? { error: result.error } : {}) }
      })
    })
  }, [engine, doc, runner, relay, set.id, phase])

  const stop = useCallback(() => agentRun(set.id)?.controller?.abort(), [set.id])

  const tick = useCallback((id: string, on: boolean) => {
    updateAgent(set.id, (r) => (r?.phase === 'review' && r.rows && r.ticked ? { ...r, ticked: tickRows(r.rows, r.ticked, id, on) } : r))
  }, [set.id])

  // The preview of the ticked changes, on a copy of the set as it is now (debounced; the engine yields as it goes).
  const ticked = run?.phase === 'review' ? run.ticked : undefined
  const proposal = run?.phase === 'review' ? run.result?.proposal : undefined
  const inPhaseId = run?.inPhase?.id ?? null
  useEffect(() => {
    if (!engine || !proposal || !ticked) return
    let alive = true
    const t = setTimeout(async () => {
      const now = setOf(doc.get(), set.id)
      if (!now) return
      const plan = planOf(now)
      const { accepted } = await engine.accept(planIn(plan), pick(proposal, ticked))
      if (!alive) return
      // the checks if applied, of the phase the rounds checked (the card's "Checked in Build")
      const after = await engine.compile(planIn(planAtPhase(applyPatch(plan, accepted), inPhaseId)))
      if (!alive) return
      setPreview({ built: after, delta: checkDelta(builtRef.current?.issues ?? [], after.issues), ticked, proposal })
    }, PREVIEW_MS)
    return () => { alive = false; clearTimeout(t) }
  }, [engine, proposal, ticked, doc, set.id, inPhaseId])

  const apply = useCallback(async () => {
    const r = agentRun(set.id)
    const now = setOf(doc.get(), set.id)
    if (!engine || !now || r?.phase !== 'review' || !r.result || !r.ticked || now.v !== r.baseV) return
    // Through the engine's pin check once more, on the set as it is: a pin never moves, by any route.
    const { accepted, refused } = await engine.accept(planIn(planOf(now)), pick(r.result.proposal, r.ticked))
    const made = changeCount(accepted)
    // a scale is one change on the card, whatever number of items it came to: count what the person ticked
    const picked = pick(r.result.proposal, r.ticked)
    const n = picked.scale && made ? Math.min(made, changeCount(picked)) : made
    const label = `Apply the Producer's proposal (${n} ${n === 1 ? 'change' : 'changes'})`
    const ok = made > 0 && await writeAccepted(doc, set.id, accepted, label)
    // Which items now stand for a line of the list: kept with it, so the check measures them (needs/check.ts).
    const meets = Object.entries(r.result.meets ?? {})
    if (ok && meets.length) {
      await systemUpdate(doc, (d) => {
        const s = setsOf(d)[set.id]
        for (const [id, items] of meets) {
          const line = s?.requirements?.[id]
          const real = items.filter((i) => s!.items[i] || s!.cameras?.[i])
          if (line && real.length) line.items = real.slice(0, 60)
        }
      }, 'keep which items stand for the list')
    }
    updateAgent(set.id, (x) => (x === r ? { ...x, phase: 'applied', applied: { n: ok ? n : 0, of: r.rows?.length ?? 0, label, refused } } : x))
  }, [engine, doc, set.id])

  const discard = useCallback(() => updateAgent(set.id, (r) => (r?.phase === 'review' ? { ...r, phase: 'discarded' } : r)), [set.id])
  const dismiss = useCallback(() => updateAgent(set.id, (r) => (r && r.phase !== 'running' ? undefined : r)), [set.id])
  const askAgain = useCallback(() => { const r = agentRun(set.id); if (r) ask(r.ask) }, [ask, set.id])
  const unpinAndAsk = useCallback(async (id: string) => {
    const r = agentRun(set.id)
    if (!r) return
    await setPinned(doc, set.id, [id], false)
    ask(r.ask)
  }, [ask, doc, set.id])
  const undoApplied = useCallback(async () => {
    const r = agentRun(set.id)
    if (r?.phase !== 'applied' || undoLabels(doc).undo !== r.applied?.label) return
    await undo(doc)
    updateAgent(set.id, () => undefined)
  }, [doc, set.id])

  const stale = run?.phase === 'review' && set.v !== run.baseV
  return { run, preview: ticked && preview?.proposal === proposal ? preview : null, stale, hover, setHover, ask, stop, tick, apply, discard, dismiss, askAgain, unpinAndAsk, undoApplied }
}
