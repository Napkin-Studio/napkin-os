// "Claude decides" (features/pt-step-controls.clan; mock pt-step-controls-v1 .bsw and the states sheet): one switch per
// step, kept on the node with the work, on unless turned off (owner 2026-12-11). Phase 1 shows it in the Storyboard band,
// where it decides the Shots picker: on, Claude decides how many shots and may add coverage; off, the plan keeps to the
// script's own moments and the number set. The switch is the Reduce motion switch's (.pt-switch); it waits while the
// step's job is under way, so the job in flight is the one its words describe.

export const CLAUDE_DECIDES = 'Claude decides'

export function StepSwitch({ on, onChange, busy = false, id }: { on: boolean; onChange: (on: boolean) => void; busy?: boolean; id: string }) {
  const why = busy
    ? 'Sending: change it for the next press'
    : on
      ? 'On: Claude decides how many shots and may add the coverage the film needs. Turn off to set the number and keep to the script’s own moments.'
      : 'Off: only what you set and link. Turn on to let Claude decide how many shots.'
  return (
    <span className="step-switch">
      <button type="button" role="switch" className="pt-switch" aria-checked={on} aria-labelledby={id} disabled={busy} title={why}
        onClick={() => onChange(!on)} />
      <b id={id}>{CLAUDE_DECIDES}</b>
    </span>
  )
}
