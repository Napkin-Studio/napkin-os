// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Person handoff on an open document, for the shell's AppHost: the entry read from the
// server (and again on `handoff-changed`), the one `opened` POST an assignee's open makes
// AFTER the document is open (the open itself never writes), and the actions the bar and
// Portals offer (Assign, Reassign, Recall, Done, Spin off and assign). What it gives
// back: `bar`, the DocBar's two handlers, and `chrome`, the banner and the dialog to
// render under the toolbar. Web only (a handoff is a server op): on the device it gives
// nothing.

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { hasServer, host } from '../../host'
import { HandoffError, httpHandoffApi, type HandoffApi } from './api'
import { AssignDialog, type AssignMode } from './AssignDialog'
import { HandoffBanner } from './HandoffBanner'
import { idOf, shouldMarkOpened, type Handoff, type Roster } from './model'

export interface DocHandoff {
  bar: { onAssign?: () => void; onSpinoffAssign?: (appId: string, tool?: string) => void }
  chrome: ReactNode
}

const words = (e: unknown) => (e instanceof Error ? e.message : String(e))

export function useDocHandoff({ path, enabled, onOpenDocument, api = httpHandoffApi }: {
  path: string
  /** A document of the server's library (not a template, not on the device). */
  enabled: boolean
  onOpenDocument?: (path: string) => void
  api?: HandoffApi
}): DocHandoff {
  const on = enabled && hasServer
  const [entry, setEntry] = useState<{ path: string; handoff: Handoff | null; copies: Record<string, string> } | null>(null)
  const [roster, setRoster] = useState<Roster | null>(null)
  const [me, setMe] = useState<string | null>(null)
  const [mode, setMode] = useState<AssignMode | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const posted = useRef(new Set<string>())

  const load = useCallback(async () => {
    if (!on) return
    try {
      const r = await api.read(path)
      setEntry({ path, handoff: r.handoff, copies: r.copies ?? {} })
    } catch {
      // not readable now (offline, gone): the banner shows nothing, the document still opens
    }
  }, [on, api, path])

  // Read when the document opens (a read from the server: the entry is set when it answers); who this is and the roster once.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    if (!on) return
    let fresh = true
    void host.whoAmI?.().then(p => { if (fresh) setMe(p.id) }, () => {})
    void api.people().then(r => { if (fresh) setRoster(r) }, () => {})
    return () => { fresh = false }
  }, [on, api])

  // Another tab or person changed it: read it again (the event carries ids only).
  useEffect(() => {
    if (!on || typeof EventSource === 'undefined') return
    let off: (() => void) | null = null
    let gone = false
    host.on('handoff-changed', p => { if (p?.doc === path) void load() })
      .then(u => { if (gone) u(); else off = u }, () => {})
    return () => { gone = true; off?.() }
  }, [on, path, load])

  // An assignee's first open in this handoff: one POST, after the open. The host writes it once.
  const handoff = entry?.path === path ? entry.handoff : null
  useEffect(() => {
    if (!on || !shouldMarkOpened(handoff, me)) return
    const key = `${path}:${handoff?.decision ?? handoff?.at}`
    if (posted.current.has(key)) return
    posted.current.add(key)
    void api.opened(path).then(r => { if (r.handoff) setEntry(e => (e?.path === path ? { ...e, handoff: r.handoff } : e)) }, () => {})
  }, [on, api, path, handoff, me])

  const step = useCallback(async (run: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await run()
      setMode(null)
      await load()
    } catch (e) {
      setError(words(e))
      // someone changed it just now: show what is there
      if (e instanceof HandoffError && e.status === 409) await load()
    } finally {
      setBusy(false)
    }
  }, [load])

  const submit = (to: string[], note: string) => {
    if (!mode) return
    if (mode.kind === 'spinoff') {
      void step(async () => {
        const r = await api.spinoffAssign(path, mode.appId, to, note)
        onOpenDocument?.(r.path)
        if (r.error) throw new Error(r.error)
      })
    } else if (mode.kind === 'reassign') {
      void step(() => api.reassign(path, to, note))
    } else {
      void step(() => api.assign(path, to, note))
    }
  }

  const live = handoff?.state === 'assigned'
  const onAssign = useCallback(() => {
    setError(null)
    setMode(live ? { kind: 'reassign' } : { kind: 'assign' })
  }, [live])

  if (!on) return { bar: {}, chrome: null }
  const chrome = (
    <>
      <HandoffBanner
        handoff={handoff}
        copies={entry?.path === path ? entry.copies : {}}
        roster={roster}
        me={me}
        busy={busy}
        error={mode ? null : error}
        onReassign={() => { setError(null); setMode({ kind: 'reassign' }) }}
        onRecall={() => void step(() => api.recall(path))}
        onDone={() => void step(() => api.done(path))}
        onOpenDocument={onOpenDocument}
        onDismissError={() => setError(null)}
      />
      {mode && (
        <AssignDialog
          key={mode.kind}
          mode={mode}
          roster={roster}
          initial={mode.kind === 'reassign' ? (handoff?.assignees ?? []).map(a => idOf(a.who)) : []}
          busy={busy}
          error={error}
          onSubmit={submit}
          onClose={() => { setMode(null); setError(null) }}
        />
      )}
    </>
  )
  return {
    bar: {
      onAssign,
      onSpinoffAssign: (appId: string, tool = 'document') => { setError(null); setMode({ kind: 'spinoff', appId, tool }) },
    },
    chrome,
  }
}
