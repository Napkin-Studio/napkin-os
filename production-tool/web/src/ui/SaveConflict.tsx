// A save refused because the project was saved from somewhere else since this browser opened it
// (features/personal-workspaces.clan). Nothing was overwritten; the person chooses, and both
// choices keep both versions.

import { useState, useSyncExternalStore } from 'react'
import { useServices, useShell } from '../app/context'
import type { ServerCopy } from '../projects/serverCopy'
import { saveThrough } from './useSave'

/** " at 10:42" (today) or " on 3 Dec, 10:42"; nothing when the time is unknown. */
export function whenOf(at: string | undefined, now = new Date()): string {
  const t = at ? new Date(at) : null
  if (!t || Number.isNaN(t.getTime())) return ''
  const time = t.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  return t.toDateString() === now.toDateString() ? ` at ${time}` : ` on ${t.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}, ${time}`
}

export function SaveConflictBox() {
  const { serverCopy, clan } = useServices()
  return serverCopy ? <Box copy={serverCopy} owner={clan} /> : null
}

/** `owner`: the project's .clan store, which the bar's save state belongs to (useSave). */
function Box({ copy, owner }: { copy: ServerCopy; owner: unknown }) {
  const shell = useShell()
  const conflict = useSyncExternalStore(copy.subscribe, copy.get)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!conflict) return null
  const choose = (fn: () => Promise<unknown>) => async () => {
    setBusy(true)
    setError(null)
    try {
      // A save, as Save now is: the bar says saving, then saved (or not saved).
      await saveThrough(owner, fn)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="storenote conflict" role="alertdialog" aria-label="This project was saved somewhere else">
      <span>
        <b>{conflict.by
          ? `Not saved: ${conflict.by} saved this project${whenOf(conflict.at)} since you opened it here.`
          : 'Not saved: this project was saved from another browser or tab since you opened it here.'}</b>{' '}
        Nothing has been overwritten. Keep their version as a copy, or save yours as the newest version (theirs stays among the earlier saves).
        {error && <span className="conflict-error"> {error}</span>}
      </span>
      <span className="row" style={{ gap: 6 }}>
        <button className="btn xs" disabled={busy} onClick={choose(() => shell.keepTheirsAsCopy())}>Keep theirs as a copy</button>
        <button className="btn xs primary" disabled={busy} onClick={choose(() => shell.saveAsNewVersion())}>Save this as a new version</button>
      </span>
    </div>
  )
}
