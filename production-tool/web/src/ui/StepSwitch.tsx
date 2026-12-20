// "Claude decides" (features/pt-step-controls.clan; mock pt-step-controls-v1 .bsw and the states sheet): one switch per
// step, kept on the node with the work, on unless turned off (owner 2026-12-11). Phase 1 shows it in the Storyboard band,
// where it decides the Shots picker: on, Claude decides how many shots and may add coverage; off, the plan keeps to the
// script's own moments and the number set. The switch is the Reduce motion switch's (.pt-switch); it waits while the
// step's job is under way, so the job in flight is the one its words describe.

import { useDoc, useServices } from '../app/context'
import { updateDoc } from '../doc/store'
import { decidesOn, setDecides, type StepNode } from '../jobs/decides'

export const CLAUDE_DECIDES = 'Producer decides'

export function StepSwitch({ on, onChange, busy = false, id }: { on: boolean; onChange: (on: boolean) => void; busy?: boolean; id: string }) {
  const why = busy
    ? 'Sending: change it for the next press'
    : on
      ? 'On: The Producer decides how many shots and may add the coverage the film needs. Turn off to set the number and keep to the script’s own moments.'
      : 'Off: only what you set and link. Turn on to let the Producer decide how many shots.'
  return (
    <span className="step-switch">
      <button type="button" role="switch" className="pt-switch" aria-checked={on} aria-labelledby={id} disabled={busy} title={why}
        onClick={() => onChange(!on)} />
      <b id={id}>{CLAUDE_DECIDES}</b>
    </span>
  )
}

/**
 * The send tray's switch (it replaces the per-person "Claude may add pictures", features/pt-step-controls.clan): the
 * step's own "Claude decides" for the node the job belongs to (a sketch area's Generate: the sketch area's), so the tray
 * and the card show one value. On, Claude may add a picture it has a reason for (History shows it); off, only what the
 * person named, linked or said goes, and the existing views of a named key.
 */
export function TrayStepSwitch({ kind, id, busy = false }: { kind: StepNode; id: string; busy?: boolean }) {
  const doc = useDoc()
  const { doc: store } = useServices()
  const on = decidesOn(doc, kind, id)
  const why = busy ? 'Sending: change it for the next one' : on ? 'Turn off to send only what you named, linked or said' : 'Turn on to let the Producer add a picture it has a reason for'
  return (
    <div className="tray-switch">
      <span className="tray-switch-words">
        <b id={`tray-decides-${id}`}>{CLAUDE_DECIDES}</b>
        <small>{on ? 'It adds a linked picture only with a reason, shown in History.' : 'Off: only what you named, linked or said goes.'}</small>
      </span>
      <button type="button" role="switch" className="pt-switch" aria-checked={on} aria-labelledby={`tray-decides-${id}`} disabled={busy} title={why}
        onClick={() => void updateDoc(store, (d) => setDecides(d, kind, id, !on), on ? 'turn Producer decides off' : 'turn Producer decides on')} />
    </div>
  )
}
