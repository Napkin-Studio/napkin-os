// The size planner's choice (features/art-director.clan, owner 2026-12-06, decision A): "Planner: Opus 5.5 · EU |
// Fable 5.2 · global", in the Art Director sheet before Make N sizes and in the Booth's set view. Fable takes effect only
// after its warning is answered (Keep Opus / Use Fable): never silently. The choice is kept on the set
// (format_set.planner); this browser remembers each person's last choice for their next set.

import { useState } from 'react'
import type { SizePlanner } from '../contracts/types'
import { FABLE_ON, FABLE_WARNING, PLANNER_LABEL } from './planner'

export function PlannerChoice({ value, onChange, disabled }: { value: SizePlanner; onChange(p: SizePlanner): void; disabled?: boolean }) {
  const [asking, setAsking] = useState(false)
  const pick = (p: SizePlanner) => {
    if (p === value) { setAsking(false); return }
    if (p === 'fable') { setAsking(true); return }
    setAsking(false)
    onChange(p)
  }
  return (
    <div className="cf-planner">
      <div className="cf-plannerrow">
        <span className="cf-plannerlabel">Planner</span>
        <div className="cf-chips" role="radiogroup" aria-label="Planner">
          {(['opus', 'fable'] as const).map((p) => (
            <button key={p} type="button" role="radio" aria-checked={value === p} disabled={disabled}
              className={`cf-chip ${value === p ? 'on' : ''}`} onClick={() => pick(p)}>{PLANNER_LABEL[p]}</button>
          ))}
        </div>
      </div>
      {asking && (
        <div className="cf-planwarn" role="alertdialog" aria-label="Use Fable 5.2?">
          <p>{FABLE_WARNING}</p>
          <div className="cf-planwarnacts">
            <button type="button" className="btn sm" onClick={() => setAsking(false)}>Keep Opus</button>
            <button type="button" className="btn sm primary" onClick={() => { setAsking(false); onChange('fable') }}>Use Fable</button>
          </div>
        </div>
      )}
      {!asking && value === 'fable' && <p className="cf-note cf-planon">{FABLE_ON}</p>}
    </div>
  )
}
