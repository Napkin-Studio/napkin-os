// The phase bar over the Set's view (features/set-phases.clan; issue #559): All, then the set's phases in order. Picking
// one shows the site as it stands in that phase, in Plan and in Orbit, and the checks are then that phase's. Each chip
// is a line of the legend: the phase's colour, its name, its dates and how many items stand in it. Edit opens the list
// itself: rename, dates, order, add and remove, each one undo step.

import { useRef, useState } from 'react'
import type { SetPhaseRow } from '../contracts/types'
import { Float } from '../ui/Float'
import type { SetEntity } from './model'
import { MAX_PHASES, dateWords, freePhaseId, phaseColour, phaseCounts, phasesOf } from './phases'

export function PhaseBar({ set, phase, onPhase, onChange }: {
  set: SetEntity
  /** The phase shown; null is All. */
  phase: string | null
  onPhase(id: string | null): void
  /** Write the list of phases (one step), with the words of the undo step. */
  onChange(list: SetPhaseRow[], words: string): void
}) {
  const edit = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const list = phasesOf(set)
  const counts = new Map(phaseCounts(set).map((c) => [c.id, c]))
  const total = Object.keys(set.items).length
  const named = (id: string) => Object.values(set.items).filter((it) => it.phase_in === id || it.phase_out === id).length
  const change = (k: number, patch: Partial<SetPhaseRow>, words: string) => onChange(list.map((p, i) => (i === k ? { ...p, ...patch } : p)), words)
  const move = (k: number, by: -1 | 1) => {
    const j = k + by
    if (j < 0 || j >= list.length) return
    const next = [...list]
    ;[next[k], next[j]] = [next[j]!, next[k]!]
    onChange(next, `move the phase "${list[k]!.name}" ${by < 0 ? 'earlier' : 'later'}`)
  }
  return (
    <div className="sv-phases" data-set-phases={phase ?? 'all'}>
      <div className="sv-phasebar" role="radiogroup" aria-label="Build phase shown">
        <button type="button" role="radio" aria-checked={phase === null} className={`sv-phase ${phase === null ? 'on' : ''}`} data-phase="all"
          title="Everything, whichever phase it stands in" onClick={() => onPhase(null)}>
          <b>All</b><span className="pt-mono">{total} {total === 1 ? 'item' : 'items'}</span>
        </button>
        {list.map((p, k) => {
          const c = counts.get(p.id), dates = dateWords(p)
          return (
            <button key={p.id} type="button" role="radio" aria-checked={phase === p.id} className={`sv-phase ${phase === p.id ? 'on' : ''}`} data-phase={p.id}
              title={`The site as it stands in ${p.name}: ${c?.stands ?? 0} standing, ${c?.goesIn ?? 0} going in${dates ? ` · ${dates}` : ''}`}
              onClick={() => onPhase(phase === p.id ? null : p.id)}>
              <b><i className="sv-phasedot" style={{ background: phaseColour(k) }} aria-hidden="true" />{p.name}</b>
              <span className="pt-mono">{dates ? `${dates} · ` : ''}{c?.stands ?? 0} standing</span>
            </button>
          )
        })}
        <button ref={edit} type="button" className="sv-phase sv-phaseedit" aria-haspopup="dialog" aria-expanded={open} aria-label="Edit the phases" title="Name the phases, set their dates and order" onClick={() => setOpen(!open)}>Edit</button>
      </div>
      <Float anchor={edit} open={open} onClose={() => setOpen(false)} role="dialog" label="Build phases" align="start" className="pt-menu sv-phaselist">
        <p className="faint">The phases of the build, in order. An item says the phase it goes in and, if it comes out before the end, the phase it comes out.</p>
        {list.map((p, k) => (
          <div key={p.id} className="sv-phaserow" data-phase-row={p.id}>
            <i className="sv-phasedot" style={{ background: phaseColour(k) }} aria-hidden="true" />
            <input className="si-text" type="text" aria-label={`Name of phase ${k + 1}`} defaultValue={p.name} key={`${p.id}:${p.name}`} maxLength={80}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
              onBlur={(e) => { const name = e.target.value.trim(); if (name && name !== p.name) change(k, { name }, `rename the phase "${p.name}" to "${name}"`); else e.target.value = p.name }} />
            <input className="si-text" type="date" aria-label={`${p.name} starts`} title="Starts" value={p.start ?? ''} max={p.end}
              onChange={(e) => change(k, { start: e.target.value || undefined }, `set when "${p.name}" starts`)} />
            <input className="si-text" type="date" aria-label={`${p.name} ends`} title="Ends" value={p.end ?? ''} min={p.start}
              onChange={(e) => change(k, { end: e.target.value || undefined }, `set when "${p.name}" ends`)} />
            <button type="button" className="btn xs" aria-label={`Move ${p.name} earlier`} title="Earlier" disabled={k === 0} onClick={() => move(k, -1)}>↑</button>
            <button type="button" className="btn xs" aria-label={`Move ${p.name} later`} title="Later" disabled={k === list.length - 1} onClick={() => move(k, 1)}>↓</button>
            <button type="button" className="btn xs" aria-label={`Remove ${p.name}`} disabled={list.length < 2}
              title={named(p.id) ? `Remove: ${named(p.id)} ${named(p.id) === 1 ? 'item names' : 'items name'} it and will stop naming it` : 'Remove'}
              onClick={() => { if (phase === p.id) onPhase(null); onChange(list.filter((_, i) => i !== k), `remove the phase "${p.name}"`) }}>✕</button>
          </div>
        ))}
        <div className="sv-phaseacts">
          <button type="button" className="btn sm" disabled={list.length >= MAX_PHASES}
            onClick={() => { const id = freePhaseId(list); onChange([...list, { id, name: `Phase ${list.length + 1}` }], `add the phase "Phase ${list.length + 1}"`) }}>+ Phase</button>
          <span className="faint">{list.length >= MAX_PHASES ? `At most ${MAX_PHASES} phases.` : 'Pick items, then set their phase in the panel on the right.'}</span>
          <span className="pt-grow" />
          <button type="button" className="btn sm" onClick={() => setOpen(false)}>Done</button>
        </div>
      </Float>
    </div>
  )
}
