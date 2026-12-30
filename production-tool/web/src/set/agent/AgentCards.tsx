// The Set agent's cards in the room's Booth (features/set-agent.clan; ui-spec §6.1-§6.2; mockup 2-review): the rounds
// while they run, with Stop always there; then the proposal, change by change (Added, Changed, Removed, Refused), each
// with its tick, its diff in units, Claude's why and what it needs, "Checks if applied", Apply as one undo step and
// Discard; a stale proposal offers Ask again; a refusal shows the engine's words as they are, with Unpin and ask again
// (a person's action) for a pinned item. No chat: cards only.

import { useState } from 'react'
import { AgentAvatar, AgentFigure } from '../../ui/agents/AgentFigure'
import { DoneCard } from '../../ui/booth/BoothParts'
import { isPinned, itemName, type SetEntity } from '../model'
import { causesOf, changeCount, deltaWords, missingNeed, type ChangeRow, type RowKind } from './diff'
import { roundWords, type RoundLog } from './loop'
import type { SetAgent } from './useSetAgent'
import './agent.css'
import { phaseColour, phasesOf } from '../phases'

function Rounds({ rounds }: { rounds: readonly RoundLog[] }) {
  if (!rounds.length) return null
  return <ol className="sa-rounds">{rounds.map((r, i) => <li key={i} className="pt-mono">{roundWords(r)}</li>)}</ol>
}

const GROUP: Record<RowKind, string> = { added: 'Added', changed: 'Changed', removed: 'Removed' }

/** The phase the rounds check (features/set-phases-more.clan): "Checking in Build" while they run, "Checked in Build"
 *  on the proposal. */
function PhaseScope({ set, inPhase, done }: { set: SetEntity; inPhase?: { id: string; name: string }; done: boolean }) {
  if (!inPhase) return null
  const k = phasesOf(set).findIndex((p) => p.id === inPhase.id)
  return (
    <p className="sa-scope" data-set-agent-phase={inPhase.id} title="Only what stands in this phase was checked, and its shots">
      <i className="sv-phasedot" style={{ background: phaseColour(Math.max(0, k)) }} aria-hidden="true" />{done ? 'Checked' : 'Checking'} in {inPhase.name}
    </p>
  )
}

export function SetAgentCards({ agent, set, onFrame }: { agent: SetAgent; set: SetEntity; onFrame(ids: string[]): void }) {
  const r = agent.run
  if (!r) return null
  if (r.phase === 'running') {
    const laying = !Object.keys(set.items).length
    return (
      <article className="bc sa-card working" role="status" aria-label="The Set agent at work" data-set-agent="running">
        <header className="sa-hd">
          <AgentFigure agent="set" size={26} state="working" decorative />
          <span className="sa-who">{laying ? 'The Set agent is laying out the site' : 'The Set agent is changing the set'}</span>
        </header>
        <PhaseScope set={set} inPhase={r.inPhase} done={false} />
        <Rounds rounds={r.rounds} />
        <div className="sa-act"><button type="button" className="btn sm" onClick={agent.stop}>Stop</button><span className="faint sa-note">At most 3 rounds a step; a long note goes in parts.</span></div>
      </article>
    )
  }
  if (r.phase === 'applied' && r.applied) {
    const a = r.applied
    return (
      <>
        <DoneCard agent="set" text={a.n ? `Applied ${a.n} of ${a.of} · by you` : 'Nothing was applied: the set moved on since this proposal.'} onUndo={a.n ? () => void agent.undoApplied() : undefined} onDismiss={agent.dismiss} />
        {a.refused.map((x) => <p key={`${x.id}:${x.why}`} className="sa-refused-note">⊘ {x.why}</p>)}
      </>
    )
  }
  if (r.phase === 'discarded') return <DoneCard agent="set" text={`Discarded the Producer's proposal (${changeCount(r.result?.proposal ?? {})} changes)`} onDismiss={agent.dismiss} />
  if (r.phase === 'failed') {
    return (
      <article className="bc sa-card" data-set-agent="failed">
        <header className="sa-hd"><AgentAvatar agent="set" size={20} decorative /><span className="sa-who">Set agent · note</span></header>
        <p className="bc-note ink">{r.error}</p>
        <Rounds rounds={r.rounds} />
        <div className="sa-act"><button type="button" className="btn sm" onClick={agent.askAgain}>Ask again</button><button type="button" className="later" onClick={agent.dismiss}>OK</button></div>
      </article>
    )
  }
  return <ProposalCard agent={agent} set={set} onFrame={onFrame} />
}

function ProposalCard({ agent, set, onFrame }: { agent: SetAgent; set: SetEntity; onFrame(ids: string[]): void }) {
  const r = agent.run!
  const rows = r.rows ?? []
  const ticked = r.ticked ?? new Set<string>()
  const result = r.result!
  const n = rows.filter((x) => ticked.has(x.id)).length
  const preview = agent.preview
  const fresh = preview?.ticked === ticked
  const refused = result.refused
  const undone = result.undone ?? []
  const causes = preview && fresh ? causesOf(preview.delta.added, rows.filter((x) => ticked.has(x.id))) : ''
  return (
    <article className="bc sa-card sa-proposal" aria-label={`Set agent proposal: ${rows.length} changes`} data-set-agent="proposal">
      <header className="sa-hd">
        <AgentAvatar agent="set" size={20} decorative />
        <span className="sa-who">Set agent · Proposal · <span className="pt-mono">v{r.baseV} → v{r.baseV + 1}</span></span>
        <span className="sa-t faint">{result.rounds.at(-1)?.by === 'rules' ? 'by the rules' : 'now'}</span>
      </header>
      <PhaseScope set={set} inPhase={r.inPhase} done />
      {result.words && <p className="sa-quote">“{result.words}”</p>}
      {r.error && <p className="sa-heed" role="note">Stopped before it was done: {r.error} What is below was finished.</p>}
      {undone.length > 0 && (
        <div className="sa-heed" role="note" data-set-undone="">
          {r.error ? 'Not done:' : 'The Producer ran out of time on these, so they are not done. Apply the rest, then ask for them:'}
          <ul>{undone.map((x, i) => <li key={i}>{x}</li>)}</ul>
        </div>
      )}
      {result.notes.map((x) => <p key={x} className="sa-heed" role="note">{x}</p>)}
      {agent.stale && (
        <div className="sa-stale" role="alert">
          The set changed since the Producer proposed this (v{r.baseV} → now v{set.v}).
          <button type="button" className="btn sm dark" onClick={agent.askAgain}>Ask again on v{set.v}</button>
        </div>
      )}
      <p className="sa-delta" aria-live="polite"><span className="faint">Checks if applied:</span> {preview ? (fresh ? deltaWords(preview.delta) : '…') : '…'}{causes && <span className="sa-cause"> The added checks are about {causes}.</span>}</p>
      <Rounds rounds={result.rounds} />
      {(['added', 'changed', 'removed'] as const).map((k) => {
        const group = rows.filter((x) => x.kind === k)
        if (!group.length) return null
        return (
          <section key={k} className="sa-group" aria-label={GROUP[k]}>
            <h4 className="pt-label">{GROUP[k]} ({group.length})</h4>
            {group.map((row) => <Row key={row.id} row={row} on={ticked.has(row.id)} agent={agent} onFrame={onFrame} disabled={agent.stale} />)}
          </section>
        )
      })}
      {refused.length > 0 && (
        <section className="sa-group refused" aria-label="Refused">
          <h4 className="pt-label">Refused ({refused.length})</h4>
          {refused.map((x) => {
            const pinned = isPinned(set.items[x.id])
            return (
              <div key={`${x.id}:${x.why}`} className="sa-row refused" data-refused={x.id}>
                <span className="sa-mark" aria-hidden="true">⊘</span>
                <span className="sa-body"><span className="sa-words">{x.why}</span>
                  {pinned && <button type="button" className="btn sm" onClick={() => void agent.unpinAndAsk(x.id)}>Unpin “{itemName(x.id, set.items[x.id])}” and ask again</button>}
                </span>
              </div>
            )
          })}
        </section>
      )}
      <div className="sa-act">
        <button type="button" className="btn sm dark" disabled={agent.stale || !n} onClick={() => void agent.apply()}>Apply {n} {n === 1 ? 'change' : 'changes'}</button>
        <button type="button" className="btn sm" onClick={agent.discard}>Discard</button>
        <span className="faint sa-note">Undo after applying: one step</span>
      </div>
    </article>
  )
}

function Row({ row, on, agent, onFrame, disabled }: { row: ChangeRow; on: boolean; agent: SetAgent; onFrame(ids: string[]): void; disabled: boolean }) {
  const [why, setWhy] = useState(false)
  const ticked = agent.run?.ticked ?? new Set<string>()
  const need = missingNeed(row, ticked)
  return (
    <div className={`sa-row ${on ? '' : 'off'} ${agent.hover === row.id ? 'hover' : ''}`} data-change={row.id}
      onPointerEnter={() => agent.setHover(row.id)} onPointerLeave={() => agent.setHover(null)}>
      <input type="checkbox" checked={on} disabled={disabled} aria-label={`${row.kind === 'added' ? 'Add' : row.kind === 'removed' ? 'Remove' : 'Change'} “${row.name}”`}
        onChange={(e) => agent.tick(row.id, e.target.checked)} />
      <span className="sa-body">
        <button type="button" className="sa-name linklike" title="Show it on the set" onClick={() => onFrame([row.id])}>“{row.name}”</button>
        <span className="sa-kind faint">{row.what}</span>
        {row.words && <span className="sa-words pt-mono">{row.words}</span>}
        {row.look && <span className="faint">(look)</span>}
        {need && <span className="sa-needs">needs {need}</span>}
        {!need && row.needs.length > 0 && <span className="sa-needs faint">needs {row.needs.join(', ')}</span>}
        {row.why && <button type="button" className="sa-why linklike" aria-expanded={why} onClick={() => setWhy(!why)}>why ›</button>}
        {why && row.why && <span className="sa-whytext">{row.why}</span>}
      </span>
    </div>
  )
}
