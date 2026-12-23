// The pictures a shot's frames and clips send (features/pt-claude-picks.clan, owner 2026-12-11), in the shot's Booth:
// what the shot asks for (its words, its links, what Claude added to the take being made again), then every picture
// Claude may add, with where it came from and, when Claude added it last time, why. Untick one to keep it out of this
// shot's jobs (ui declinedAdds); "Always send" links a named one into the shot, so it is asked for from then on. Free:
// Claude picks inside the call the job makes anyway, and History says what it added. The rows read the same rule the
// jobs are sent by (jobs/candidates.ts jobCandidates via stages/trayScope.ts shotRefRows).

import { useState } from 'react'
import { useDoc, useServices, useUi } from '../app/context'
import { alwaysSend } from '../jobs/candidates'
import { decidesOn } from '../jobs/decides'
import { shotRefRows, type ShotRefRow } from './trayScope'

export function ShotPictures({ shotId }: { shotId: string }) {
  const doc = useDoc()
  const ui = useUi()
  const { doc: docStore, ui: uiStore } = useServices()
  const [error, setError] = useState<string | null>(null)
  const declined = ui.declinedAdds?.[shotId] ?? []
  // The storyboard step's Claude decides (features/pt-step-controls.clan): off, only the named keys' own views are offered.
  const on = decidesOn(doc, 'storyboard', doc.shots[shotId]?.storyboard_id)
  const rows = shotRefRows(doc, shotId, declined, on)
  if (!rows.length) return null
  const asked = rows.filter((r) => r.kind === 'asked')
  const offered = rows.filter((r) => r.kind !== 'asked')
  const tick = (r: ShotRefRow) => uiStore.update((u) => {
    const now = new Set(u.declinedAdds?.[shotId] ?? [])
    for (const id of r.refIds) { if (r.on) now.add(id); else now.delete(id) }
    u.declinedAdds = { ...(u.declinedAdds ?? {}), [shotId]: [...now] }
  }, 'declined adds')
  const always = (r: ShotRefRow) => {
    setError(null)
    void alwaysSend(docStore, shotId, r.refIds[0])
      .then(() => uiStore.update((u) => {
        const left = (u.declinedAdds?.[shotId] ?? []).filter((id) => !r.refIds.includes(id))
        u.declinedAdds = { ...(u.declinedAdds ?? {}), [shotId]: left }
      }, 'declined adds'))
      .catch((e) => setError(e instanceof Error ? e.message : 'That did not work.'))
  }
  const may = offered.filter((r) => r.on).length
  return (
    <details className="disc-line sb-pics" data-shot-pictures={shotId}>
      <summary>Pictures it sends · {asked.length} asked{on ? `, ${may} the Producer may add` : ''}</summary>
      <ul>
        {asked.map((r) => (
          <li key={r.key}><b>{r.label}</b><small> · {r.detail}</small></li>
        ))}
      </ul>
      {!on && <p className="sb-pics-off">Producer decides is off on this storyboard: only these go, and the named characters' own views.</p>}
      {offered.length > 0 && (
        <>
          <div className="sb-pics-head">The Producer may add, if the shot needs it</div>
          <ul className="sb-pics-offer">
            {offered.map((r) => (
              <li key={r.key} className={r.on ? undefined : 'off'}>
                <label className="sb-pics-row">
                  <input type="checkbox" checked={r.on} onChange={() => tick(r)} aria-label={`${r.on ? 'Keep out' : 'Offer'} ${r.label}`} />
                  <span><b>{r.label}</b><small> · {r.detail}</small>
                    {r.added && <small className="sb-pics-why"> · The Producer added it last time: {r.added}</small>}</span>
                </label>
                {r.canAlways && r.on && (
                  <button type="button" className="btn xs ghost" title="Link it into the shot, so every frame and clip of it sends this picture" onClick={() => always(r)}>Always send</button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {error && <p role="alert" className="sb-error">{error}</p>}
    </details>
  )
}
