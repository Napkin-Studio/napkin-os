// Person handoff in Production's own top bar (docs/analysis/multi-user-sync/04-handoff-design.md §3): the banner
// "Assigned to Keith · by Sam · 2 days ago" with Recall, Done for an assignee, the first-open `opened` (one POST
// after the project is open, never on the open), and the Assign sheet the film's ⋯ menu opens. Assign saves the
// project first with reason `handoff` (always snapshotted), then hands it over through the host's route. Nothing
// here stops anyone editing: it is a convention. No library (the tool on its own): nothing shows.

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { useServices, useShell } from '../../app/context'
import type { HandoffEntry } from '../../projects/server'
import { asked, HANDOFF_POLL_MS, handoffLine, idOf, opensFirst } from './handoffModel'

export function HandoffBand() {
  const shell = useShell()
  const state = useSyncExternalStore(shell.subscribe, shell.get)
  const server = shell.deps.server
  const id = state.session?.id ?? null
  const { clan } = useServices()
  const [entry, setEntry] = useState<HandoffEntry | null>(null)
  const [who, setWho] = useState<{ me: string; people: { id: string; name: string | null; role: string | null }[] } | null>(null)
  const [sheet, setSheet] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [posted, setPosted] = useState<string | null>(null)
  const on = !!server?.signedIn && !!id

  const load = useCallback(async () => {
    if (!on) return
    try { setEntry(await server!.handoff(id!)) } catch { /* offline or gone: nothing shows */ }
  }, [on, server, id])

  useEffect(() => {
    if (!on) return
    const first = window.setTimeout(() => void load(), 0)
    const every = window.setInterval(() => { if (!document.hidden) void load() }, HANDOFF_POLL_MS)
    void server!.people().then(setWho, () => {})
    const open = () => { setError(null); setSheet(true) }
    asked.addEventListener('assign', open)
    return () => { window.clearTimeout(first); window.clearInterval(every); asked.removeEventListener('assign', open) }
  }, [on, server, load])

  // The assignee's first open in this handoff: one POST, after the project is open.
  useEffect(() => {
    if (!on || !who || !opensFirst(entry, who.me)) return
    const key = `${id}:${entry?.decision ?? entry?.at}`
    if (posted === key) return
    const t = window.setTimeout(() => {
      setPosted(key)
      void server!.handoffStep(id!, 'opened').then(setEntry, () => {})
    }, 0)
    return () => window.clearTimeout(t)
  }, [on, who, entry, id, server, posted])

  if (!on) return null
  const step = async (run: () => Promise<HandoffEntry | null>) => {
    setBusy(true)
    setError(null)
    try {
      setEntry(await run())
      setSheet(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      void load()
    } finally {
      setBusy(false)
    }
  }
  const assign = (to: string[], note: string) => step(async () => {
    // The version handed over is saved first, with the reason that always keeps a snapshot.
    if (clan) {
      await clan.flush()
      await clan.clan.mirrorNow('handoff')
    }
    const live = entry?.state === 'assigned'
    return server!.handoffStep(id!, live ? 'reassign' : 'assign', { to, ...(note.trim() ? { note: note.trim() } : {}) })
  })
  const line = handoffLine(entry, { me: who?.me, people: who?.people })
  return (
    <>
      {line && (
        <div className="storenote pt-handoff" role="status" data-testid="pt-handoff">
          <span><b>{line.text}</b> {line.sub}{entry?.note ? ` · “${entry.note}”` : ''}</span>
          <span className="row" style={{ gap: 6 }}>
            {line.mine && <button className="btn xs" disabled={busy} onClick={() => void step(() => server!.handoffStep(id!, 'done'))}>Done</button>}
            <button className="btn xs" disabled={busy} onClick={() => { setError(null); setSheet(true) }}>Reassign</button>
            <button className="btn xs" disabled={busy} onClick={() => void step(() => server!.handoffStep(id!, 'recall'))}>Recall</button>
          </span>
        </div>
      )}
      {error && !sheet && <div className="storenote conflict" role="alert">{error}</div>}
      {sheet && (
        <AssignSheet people={who?.people ?? []} me={who?.me ?? null}
          initial={entry?.state === 'assigned' ? entry.assignees.map((a) => idOf(a.who)) : []}
          busy={busy} error={error} onAssign={(to, note) => void assign(to, note)} onClose={() => setSheet(false)} />
      )}
    </>
  )
}

export function AssignSheet({ people, me, initial, busy, error, onAssign, onClose }: {
  people: { id: string; name: string | null; role: string | null }[]
  me: string | null
  initial: string[]
  busy: boolean
  error: string | null
  onAssign: (to: string[], note: string) => void
  onClose: () => void
}) {
  const [chosen, setChosen] = useState<string[]>(initial)
  const [note, setNote] = useState('')
  const rows = [...people].sort((a, b) => (a.name ?? a.id).localeCompare(b.name ?? b.id))
  return (
    <div className="storenote pt-assign" role="dialog" aria-label="Assign this project" data-testid="pt-assign">
      <b>Assign this project</b>
      <span className="pt-assign-people">
        {rows.map((p) => (
          <label key={p.id} className="pt-menurow">
            <input type="checkbox" checked={chosen.includes(p.id)}
              onChange={() => setChosen((c) => (c.includes(p.id) ? c.filter((x) => x !== p.id) : [...c, p.id]))} />
            <span>{p.name ?? p.id}{p.id === me ? ' (you)' : ''}</span>
            {p.role && <span className="pt-mono" style={{ opacity: 0.6 }}>{p.role}</span>}
          </label>
        ))}
      </span>
      <textarea aria-label="Note" maxLength={500} rows={2} placeholder="A short note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
      {error && <span className="conflict-error">{error}</span>}
      <span className="row" style={{ gap: 6 }}>
        <button className="btn xs" onClick={onClose}>Cancel</button>
        <button className="btn xs primary" disabled={busy || !chosen.length} onClick={() => onAssign(chosen, note)}>{busy ? 'Assigning…' : 'Assign'}</button>
      </span>
    </div>
  )
}
