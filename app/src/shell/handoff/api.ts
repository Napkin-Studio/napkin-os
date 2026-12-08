// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Person handoff's calls to napkin-web (crates/napkin-web/src/handoff.rs). Web only: a
// handoff is a server op, so offline (or on the device) it fails cleanly and says so.
// The person acting is the session's; nothing here names who did a step.

import { sessionReply } from '../../host/session'
import type { Handoff, Roster } from './model'

export interface StepReply {
  ok: boolean
  /** It wrote: false for a later open, or a step that changed nothing. */
  changed: boolean
  handoff: Handoff | null
  version: string | null
}

export interface ReadReply {
  handoff: Handoff | null
  /** The copies' titles, by their document path. */
  copies: Record<string, string>
}

export interface SpinoffAssignReply {
  path: string
  handoff: Handoff | null
  /** The copy was made but not assigned: why. */
  error?: string
}

/** What the shell asks the server about handoffs; a test hands it a fake. */
export interface HandoffApi {
  read(path: string): Promise<ReadReply>
  assign(path: string, to: string[], note?: string): Promise<StepReply>
  reassign(path: string, to: string[], note?: string): Promise<StepReply>
  recall(path: string): Promise<StepReply>
  done(path: string, who?: string): Promise<StepReply>
  /** After the document is open, never as part of opening it. */
  opened(path: string): Promise<StepReply>
  spinoffAssign(path: string, appId: string, to: string[], note?: string, title?: string): Promise<SpinoffAssignReply>
  people(): Promise<Roster>
}

/** A refused or failed step, in words a person can use. `status` 0: the server could not be reached. */
export class HandoffError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export const OFFLINE = 'You are offline. Assigning needs the server: try again once you are back online.'
export const MOVED = 'This changed just now. It has been read again: look, then try again.'

async function base(): Promise<string> {
  const r = await sessionReply()
  const tenant = (r.body as { tenant?: string } | undefined)?.tenant
  if (!r.ok || !tenant) throw new HandoffError(r.status, 'Sign in to assign work.')
  return `/api/t/${tenant}`
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let resp: Response
  try {
    resp = await fetch(`${await base()}${path}`, {
      method,
      credentials: 'same-origin',
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    })
  } catch (e) {
    if (e instanceof HandoffError) throw e
    throw new HandoffError(0, OFFLINE)
  }
  const data = await resp.json().catch(() => null) as { error?: unknown } | null
  if (!resp.ok) {
    if (resp.status === 409) throw new HandoffError(409, typeof data?.error === 'string' ? data.error : MOVED)
    const err = data?.error
    const message = typeof err === 'string' ? err : (err as { message?: string } | undefined)?.message
    throw new HandoffError(resp.status, message || `The server answered ${resp.status}.`)
  }
  return data as T
}

const doc = (path: string, rest = '') => `/d/${encodeURIComponent(path)}${rest}`

export const httpHandoffApi: HandoffApi = {
  read: path => call('GET', doc(path, '/handoff')),
  assign: (path, to, note) => call('POST', doc(path, '/handoff/assign'), { to, ...(note?.trim() ? { note: note.trim() } : {}) }),
  reassign: (path, to, note) => call('POST', doc(path, '/handoff/reassign'), { to, ...(note?.trim() ? { note: note.trim() } : {}) }),
  recall: path => call('POST', doc(path, '/handoff/recall'), {}),
  done: (path, who) => call('POST', doc(path, '/handoff/done'), who ? { who } : {}),
  opened: path => call('POST', doc(path, '/handoff/opened'), {}),
  spinoffAssign: (path, appId, to, note, title) =>
    call('POST', doc(path, '/spinoff-assign'), { app_id: appId, to, ...(note?.trim() ? { note: note.trim() } : {}), ...(title ? { title } : {}) }),
  people: () => call('GET', '/people'),
}
