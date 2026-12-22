// Updates (features/one-to-one-updates.clan): the remake bar floats on the stage while anything
// is out of date ("2 out of date · 2 frames  [Update 2 | ▾]", ▾ "Update 2 and carry forward (6)")
// or not made yet ("3 clips not made yet · Make them"), and starts a steered run (jobs/follow.ts):
// the plan first, then each item in the update box (ui/UpdateBox.tsx). The cards start the same
// runs for one item, or for it and those after (useUpdate, ui/useUpdate.ts).

import { useState } from 'react'
import { useJobsTick, useServices, useUi } from '../app/context'
import { planSize, planWords, type FollowScope } from '../jobs/follow'
import { behindCount, notMadeCount } from './behind'
import { SplitButton } from './SplitButton'
import { useUpdate } from './useUpdate'

/** The one place to start an update of the whole project: a bar while anything is out of date or not made
 *  yet. `dock`: floating at the bottom of the stage, or `inline` in the Film editor's timeline head (it
 *  floated over the top bar there and hid Picture | Sound, 2026-10-15). */
export function RemakeBar({ dock = 'bottom' }: { dock?: 'bottom' | 'inline' } = {}) {
  const update = useUpdate()
  const { ui: uiStore } = useServices()
  const { updated } = useUi()
  useJobsTick()
  const [error, setError] = useState<string | null>(null)
  if (update.running) return null
  const direct = update.plan({ kind: 'direct' })
  const n = planSize(direct)
  const carry = update.size({ kind: 'carry' })
  const missing = update.plan({ kind: 'missing' })
  const m = planSize(missing)
  if (!n && !m && !updated) return null
  const go = async (scope: FollowScope) => {
    setError(null)
    try {
      await update.start(scope)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.')
    }
  }
  return (
    <div className={`remakebar ${dock === 'inline' ? 'inline' : ''}`} role="region" aria-label="Update" onClick={(e) => e.stopPropagation()}>
      {updated && (
        <>
          <span className="remake-done" role="status">{updated}</span>
          <button type="button" className="btn sm ghost" onClick={() => uiStore.update((u) => { u.updated = undefined })}>OK</button>
          {(n > 0 || m > 0) && <span className="remake-sep" aria-hidden="true" />}
        </>
      )}
      {n > 0 && (
        <>
          <span className="dot" aria-hidden="true" />
          <b>{behindCount(n)}</b>
          <span className="remake-what">{planWords(direct)}</span>
          <SplitButton kind="dark" menuLabel="More ways to update" onClick={() => void go({ kind: 'direct' })}
            title={`Make ${planWords(direct)} again, only what is out of date: your words and model for each`}
            items={carry > n ? [{
              label: `Update ${n} and carry forward (${carry})`, icon: '⇥',
              onSelect: () => void go({ kind: 'carry' }),
            }] : []}>
            Update {n}
          </SplitButton>
        </>
      )}
      {n > 0 && m > 0 && <span className="remake-sep" aria-hidden="true" />}
      {m > 0 && (
        <>
          <span className="remake-what notmade">{notMadeCount(missing.frames.length, missing.clips.length)}</span>
          <button className="btn sm" title={`Make ${planWords(missing)}, one at a time: your words and model for each`} onClick={() => void go({ kind: 'missing' })}>
            {m === 1 ? 'Make it' : 'Make them'}
          </button>
        </>
      )}
      {error && <span role="alert" className="remake-error">{error}</span>}
    </div>
  )
}
