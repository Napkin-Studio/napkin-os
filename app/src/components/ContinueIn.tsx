// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { useCallback, useEffect, useRef, useState } from 'react'

import { host } from '../host'
import type { SpinoffTarget, UpstreamView } from '../host'
import type { RowUpdate } from '../frame/portalsModel'
import { messageOf, settleUndone, updateSteps } from './updateSteps'
import { linksRead, madeFromOf, type LinksRead } from './barMenus'
import { readLinks, readSpinoffTargets, readUpstream } from './sideReads'

/**
 * A count that goes up when the page comes back into view or the window is
 * focused: links and what a document was made from change in other documents
 * (another tab, another person), so they are read again then.
 */
export function useWakeTick(): number {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const wake = () => { if (!document.hidden) setTick(t => t + 1) }
    window.addEventListener('focus', wake)
    document.addEventListener('visibilitychange', wake)
    return () => {
      window.removeEventListener('focus', wake)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [])
  return tick
}

/**
 * "Continue in…": the apps that have declared they will take the open document
 * as a spin-off source, carrying its data and its decisions across. The bar
 * lists them in its More menu.
 *
 * Targets depend on the document's app, so they are held against the path they
 * were asked for: a different document shows none until its own answer comes.
 * An empty list is a normal state (nothing downstream is installed), not a
 * failure worth a disabled item in the chrome.
 */
export function useSpinoffTargets(docPath: string, enabled = true): SpinoffTarget[] {
  const [got, setGot] = useState<{ docPath: string; targets: SpinoffTarget[] } | null>(null)

  useEffect(() => readSpinoffTargets(host, enabled, targets => setGot({ docPath, targets })), [docPath, enabled])

  return got?.docPath === docPath ? got.targets : []
}

/** Row states for one document: dropped when another document opens. `get` reads the latest one
 *  (a second press before React has drawn the first is still seen). */
function useRowStates(docPath: string) {
  const [rows, setRows] = useState<{ docPath: string; by: Record<string, RowUpdate> }>({ docPath, by: {} })
  const latest = useRef(rows)
  const set = useCallback((key: string, u: RowUpdate | null) => {
    const was = latest.current.docPath === docPath ? latest.current.by : {}
    const by = { ...was }
    if (u) by[key] = u
    else delete by[key]
    latest.current = { docPath, by }
    setRows(latest.current)
  }, [docPath])
  const get = useCallback((key: string) => (latest.current.docPath === docPath ? latest.current.by[key] : undefined), [docPath])
  /** A read answered: rows whose Undo is done read what is there now (updateSteps.settleUndone). An older
   *  read in flight was dropped when the Undo asked again, so this one started after it. */
  const settle = useCallback(() => {
    if (latest.current.docPath !== docPath) return
    const by = settleUndone(latest.current.by)
    if (!by) return
    latest.current = { docPath, by }
    setRows(latest.current)
  }, [docPath])
  return { by: rows.docPath === docPath ? rows.by : {}, set, get, settle }
}

/**
 * What the open document was made from (`GET /upstream`), and the way to take
 * its newer version (`POST /upstream/update`, Contract 4 §5.5 as reversed for
 * spin-offs on 2026-11-09). `onTaken` runs after the update is written, so the
 * app's fields and the decisions read it again. Its progress and result are
 * `state`, for the Portals row (features/portals-update-feedback.clan): no banner.
 */
export function useMadeFrom(docPath: string, onTaken: () => void, stamp = '', enabled = true) {
  const [got, setGot] = useState<{ docPath: string; view: UpstreamView | null; tick: number } | null>(null)
  const [tick, setTick] = useState(0)
  const rows = useRowStates(docPath)

  // `stamp` changes when another document changed (the library's versions):
  // the source may have a newer version to offer.
  const settle = rows.settle
  useEffect(() => readUpstream(host, enabled, view => { setGot({ docPath, view, tick }); settle() }), [docPath, tick, stamp, enabled, settle])

  const madeFrom = got?.docPath === docPath ? madeFromOf(got.view) : null
  const after = useCallback(() => { setTick(t => t + 1); onTaken() }, [onTaken])
  const steps = updateSteps(rows.set, rows.get, after)

  return {
    madeFrom,
    update: () => steps.update('source', () => host.updateFromUpstream()),
    undo: host.undoUpdate ? () => steps.undo('source', d => host.undoUpdate!(d)) : undefined,
    state: rows.by.source ?? null,
    upstream: got?.docPath === docPath ? got.view : null,
  }
}

/**
 * Links (os-layer §5.7): the documents the open one could link
 * (`GET /attach-targets`), what is linked and related now (`GET /related`),
 * and linking, updating and unlinking. `onChanged` runs after each write, so
 * the app's fields and the decisions read it again. A refusal comes back to its
 * row (`updates`, by document id) or, for a link, to `linkRefused`: never a banner.
 */
export function useLinks(docPath: string, onChanged: () => void, stamp = '', enabled = true, targetsStamp = stamp) {
  const [got, setGot] = useState<LinksRead | null>(null)
  const [tick, setTick] = useState(0)
  const rows = useRowStates(docPath)
  const settle = rows.settle
  const [linkRefused, setLinkRefused] = useState<{ docPath: string; message: string } | null>(null)

  // `stamp`: a linked document changed, was unlinked or renamed elsewhere.
  // `tick`: a link was written here, or Continue in ▾ is opening (`refresh`).
  // `targetsStamp`: what it may link changed (features/catalog-push); a change of `stamp` alone reads only what is related.
  // The targets are kept as of the last read that answered: one dropped (a newer read went out) counts for nothing.
  const targetsAt = useRef('')
  useEffect(() => {
    const at = `${docPath}\u0000${tick}\u0000${targetsStamp}`
    const targetsToo = targetsAt.current !== at
    return readLinks(host, enabled, (targets, related) => {
      if (targetsToo) targetsAt.current = at
      setGot(prev => linksRead(prev, docPath, targets, related))
      settle()
    }, targetsToo)
  }, [docPath, tick, stamp, enabled, targetsStamp, settle])

  const after = useCallback(() => { setTick(t => t + 1); onChanged() }, [onChanged])
  const steps = updateSteps(rows.set, rows.get, after)

  const mine = got?.docPath === docPath ? got : null
  return {
    targets: mine?.targets ?? [],
    related: mine?.related ?? null,
    /** Each linked row's Update state, by document id. */
    updates: rows.by,
    /** The last link asked for was refused, in the host's words. */
    linkRefused: linkRefused?.docPath === docPath ? linkRefused.message : null,
    /** Read them again: Continue in ▾ calls it as it opens. */
    refresh: () => setTick(t => t + 1),
    link: (id: string, then?: () => void) => {
      setLinkRefused(null)
      host.attach(id).then(() => { after(); then?.() }, e => setLinkRefused({ docPath, message: messageOf(e) }))
    },
    update: (id: string) => steps.update(id, () => host.updateLinked(id)),
    undo: host.undoUpdate ? (id: string) => steps.undo(id, d => host.undoUpdate!(d)) : undefined,
    unlink: (id: string) => {
      host.detach(id).then(() => { rows.set(id, null); after() }, e => rows.set(id, { state: 'refused', message: messageOf(e) }))
    },
  }
}
