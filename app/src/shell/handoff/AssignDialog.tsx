// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The Assign dialog: pick one or several people from the agency's roster (each with their
// role label in grey, display only), leave a short note, Assign. The same dialog for
// Reassign and for Portals' "Spin off and assign". Assigning yourself is fine.

import { useState, type FormEvent } from 'react'
import { pickerRows, type Roster } from './model'
import './handoff.css'

export type AssignMode = { kind: 'assign' } | { kind: 'reassign' } | { kind: 'spinoff'; appId: string; tool: string }

const TITLES: Record<AssignMode['kind'], string> = {
  assign: 'Assign this document',
  reassign: 'Reassign this document',
  spinoff: 'Spin off and assign',
}

export interface AssignDialogProps {
  mode: AssignMode
  roster: Roster | null
  /** Who is chosen when it opens (a reassign starts from the current list). */
  initial?: string[]
  busy?: boolean
  error?: string | null
  onSubmit: (to: string[], note: string) => void
  onClose: () => void
}

/** The longest note kept with the handoff; the long note belongs in the document. */
export const NOTE_MAX = 500

export function AssignDialog({ mode, roster, initial = [], busy, error, onSubmit, onClose }: AssignDialogProps) {
  const [chosen, setChosen] = useState<string[]>(initial)
  const [note, setNote] = useState('')
  const rows = pickerRows(roster, chosen)
  const toggle = (id: string) => setChosen(c => (c.includes(id) ? c.filter(x => x !== id) : [...c, id]))
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!chosen.length || busy) return
    onSubmit(chosen, note)
  }
  const verb = mode.kind === 'spinoff' ? `Make the ${mode.tool} and assign` : mode.kind === 'reassign' ? 'Reassign' : 'Assign'
  return (
    <div className="ho-scrim" data-testid="assign-dialog">
      <form className="ho-dialog" role="dialog" aria-modal="true" aria-labelledby="ho-title" onSubmit={submit}
        onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); onClose() } }}>
        <h2 id="ho-title">{TITLES[mode.kind]}</h2>
        {mode.kind === 'spinoff' && <p className="ho-lede">A new {mode.tool} is made from this one, then handed to the people you pick. Several people each make their own copy.</p>}
        <fieldset className="ho-people">
          <legend>Who</legend>
          {rows.length === 0 && <p className="ho-lede">Reading who is in the agency…</p>}
          {rows.map(r => (
            <label key={r.id} className="ho-person" data-testid="assign-person">
              <input type="checkbox" checked={r.chosen} onChange={() => toggle(r.id)} />
              <span className="ho-name">{r.name}{r.you && <small> (you)</small>}</span>
              {r.role && <span className="ho-role" data-testid="assign-role">{r.role}</span>}
              <small className="ho-id">{r.id}</small>
            </label>
          ))}
        </fieldset>
        <label className="ho-note-field">Note <small>(optional, short; it stays in this document)</small>
          <textarea value={note} maxLength={NOTE_MAX} rows={3} placeholder="Brief is ready; deck for Friday."
            onChange={e => setNote(e.target.value)} />
        </label>
        {error && <p className="ho-err" role="alert">{error}</p>}
        <div className="ho-acts">
          <button type="button" className="btn-rect" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-rect primary" disabled={!chosen.length || busy} data-testid="assign-submit">
            {busy ? 'Assigning…' : verb}
          </button>
        </div>
      </form>
    </div>
  )
}
