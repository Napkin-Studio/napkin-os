// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// One person at a time on a field (features/multi-user-sync.clan, edit locks).
//
// The server keeps who is editing which field of a document and says so on the
// agency's event stream (`clan-edit-lock`, napkin-web edit_locks). An app frame
// cannot open a socket of its own (napkin-host frame.rs CSP), so the shell
// passes the events for the frame's own document in, as `clan:edit-lock`; the
// fields snippet (ClanLocks, app/templates/shared/clan-fields.html) acts on
// them. Only the fields a lock event may carry are passed: who and where,
// never a field's words. The pure half, kept free of the host and React so a
// test drives it with a stand-in event source.

import { isFor } from './decisions/needs'

export type EditLockEvent = Record<string, unknown> & { path?: unknown }
export type OnEditLock = (event: 'clan-edit-lock', cb: (p: EditLockEvent | null) => void) => Promise<() => void>

const TEXT = ['field', 'state', 'person', 'name', 'tab', 'at', 'why', 'handler', 'job', 'job_state'] as const
const WHO = ['person', 'name', 'tab'] as const

function pick(src: Record<string, unknown>, keys: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of keys) if (typeof src[k] === 'string') out[k] = src[k] as string
  return out
}

/** A lock event as the frame is given it: only its known fields, each of the shape it should have. Null when it is not one. */
export function lockEventForFrame(p: EditLockEvent | null | undefined): Record<string, unknown> | null {
  if (!p || typeof p !== 'object' || typeof p.state !== 'string') return null
  const out: Record<string, unknown> = pick(p, TEXT)
  for (const k of ['from', 'to'] as const) {
    const v = p[k]
    if (v && typeof v === 'object' && !Array.isArray(v)) out[k] = pick(v as Record<string, unknown>, WHO)
  }
  if (Array.isArray(p.fields)) out.fields = p.fields.filter((f): f is string => typeof f === 'string')
  if (p.after_ask === true) out.after_ask = true
  return out
}

/** Listen on `on` for lock events about `docPath`, and hand each to `tell` as the frame may see it. Returns the way to stop. */
export function relayEditLocks(on: OnEditLock, docPath: string, tell: (event: Record<string, unknown>) => void): () => void {
  let stopped = false
  const off = on('clan-edit-lock', p => {
    if (stopped || !isFor(p, docPath)) return
    const e = lockEventForFrame(p)
    if (e) tell(e)
  })
  return () => {
    stopped = true
    off.then(f => f()).catch(() => {})
  }
}
