// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The People page's calls to napkin-web (docs/contracts/os-layer.md §13;
// the agency routes are features/agency-looks-admin.clan design.contracts).
// Every one is refused with 403 for anyone but an admin.

import type { AgencyAdminRow, CodeExport, NewBasicAgency, DraftPatch, Removed, WordmarkTaken } from './agencies/model'
import type { ActivityLine, PersonRow, Spend } from './model'

export interface PeopleList {
  people: PersonRow[]
  agencies: AgencyAdminRow[]
  /** True when the server uses passwords: then a new person needs a temporary password, and claims show. */
  passwords?: boolean
  /** Welcome emails here (features/welcome-invites.clan): "email" goes out, "outbox" is kept on the server, "off" none. */
  mail?: 'email' | 'outbox' | 'off'
  /** Whether a welcome guide PDF has been uploaded. */
  guide?: boolean
}

/** What an email did: sent, or why not. */
export interface MailOutcome { sent: boolean; error?: string }

/** What the page asks the server; a test hands it a fake. */
export interface PeopleApi {
  list(): Promise<PeopleList>
  /** With `send`, the welcome goes out at once when there is an email; the answer then carries `mail`. */
  add(body: { name: string; agency: string; username?: string; email?: string; send?: boolean }): Promise<PersonRow & { mail?: MailOutcome }>
  /** Set or clear (empty) a person's email (PATCH /api/admin/people/{id}). */
  setEmail(id: string, email: string): Promise<PersonRow>
  /** Send the welcome (again): their next blank-password sign-in chooses a password. */
  welcome(id: string): Promise<{ person: PersonRow; mail: MailOutcome }>
  /** Email a link to choose a new password. */
  sendReset(id: string): Promise<{ person: PersonRow; mail: MailOutcome }>
  disable(id: string): Promise<PersonRow>
  enable(id: string): Promise<PersonRow>
  /** End their sessions on every device. */
  signOut(id: string): Promise<PersonRow>
  activity(id: string): Promise<{ activity: ActivityLine[] }>
  /** Replace the welcome guide PDF (PUT /api/admin/welcome-guide). */
  putGuide(pdf: Blob): Promise<{ bytes: number }>
  rename(id: string, name: string): Promise<PersonRow>
  remove(id: string): Promise<PersonRow>
  /** Close a person's open blank-password claim (POST /api/admin/people/{id}/close-claim); answers the person. */
  closeClaim(id: string): Promise<PersonRow>
  /** Every agency, in code and basic, with its draft (GET /api/admin/agencies). */
  agencies(): Promise<AgencyAdminRow[]>
  /** A basic agency, made as a draft; its id is made from the name and fixed (POST /api/admin/agencies). */
  createAgency(body: NewBasicAgency): Promise<AgencyAdminRow>
  /** Change the draft: a basic agency's name, spellings or colours; an agency in code's name only (PATCH .../draft). */
  patchDraft(id: string, body: DraftPatch): Promise<AgencyAdminRow>
  /** The draft's one SVG wordmark, sanitised by the server (PUT .../draft/wordmark, image/svg+xml). */
  putWordmark(id: string, svg: string): Promise<WordmarkTaken>
  /** Take the wordmark out of the draft (DELETE .../draft/wordmark). */
  deleteWordmark(id: string): Promise<AgencyAdminRow>
  /** The draft goes live (POST .../publish {rev}). */
  publish(id: string, rev: number): Promise<AgencyAdminRow>
  /** Drop the draft (DELETE .../draft); a never-published agency is deleted. */
  discardDraft(id: string): Promise<AgencyAdminRow | Removed>
  /** A published basic agency as code, for a PR (GET .../export). */
  exportCode(id: string): Promise<CodeExport>
  /** What each agency spent on AI in a month (GET /api/admin/usage?month=); 404 when this server keeps no record. */
  usage(month?: string): Promise<Spend>
  /** The monthly cap every agency has unless it has its own; null removes it. */
  setDefaultCap(cap: number | null): Promise<unknown>
  /** An agency's own monthly cap; null goes back to the default. */
  setAgencyCap(agency: string, cap: number | null): Promise<unknown>
  /** Extra for this month only. */
  topUp(agency: string, usd: number): Promise<unknown>
}

/** One thing in a refused file that could run or reach out, and its line (422 from the wordmark upload). */
export interface FoundLine { what: string; line: number }

/** A refusal ({ok: false, error, found?}), with the server's words and its status (403: not an admin; 409 stale or taken; 413, 415, 422 a refused upload). */
export class PeopleError extends Error {
  status: number
  /** What a refused upload carries, and where (422). */
  found: FoundLine[]
  constructor(status: number, message: string, found: FoundLine[] = []) {
    super(message)
    this.status = status
    this.found = found
  }
}

async function call<T>(method: string, path: string, body?: unknown, raw?: { type: string; text: string | Blob }): Promise<T> {
  const r = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    ...(raw ? { headers: { 'Content-Type': raw.type }, body: raw.text }
      : body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  const data = await r.json().catch(() => ({}))
  // an email that failed answers 502 with what happened: the page shows it, not a bare error
  if (r.status === 502 && data && typeof data === 'object' && 'mail' in data) return data as T
  if (!r.ok) {
    const found = Array.isArray(data?.found) ? (data.found as FoundLine[]).filter(f => f && typeof f.what === 'string' && Number.isInteger(f.line)) : []
    throw new PeopleError(r.status, (data && typeof data.error === 'string' && data.error) || `The server answered ${r.status}.`, found)
  }
  return data as T
}

const ag = (id: string, rest = '') => `/admin/agencies/${encodeURIComponent(id)}${rest}`

export const httpPeopleApi: PeopleApi = {
  list: () => call('GET', '/admin/people'),
  add: body => call('POST', '/admin/people', body),
  rename: (id, name) => call('PATCH', `/admin/people/${encodeURIComponent(id)}`, { name }),
  remove: id => call('DELETE', `/admin/people/${encodeURIComponent(id)}`),
  closeClaim: id => call('POST', `/admin/people/${encodeURIComponent(id)}/close-claim`),
  setEmail: (id, email) => call('PATCH', `/admin/people/${encodeURIComponent(id)}`, { email }),
  welcome: id => call('POST', `/admin/people/${encodeURIComponent(id)}/welcome`),
  sendReset: id => call('POST', `/admin/people/${encodeURIComponent(id)}/reset`),
  disable: id => call('POST', `/admin/people/${encodeURIComponent(id)}/disable`),
  enable: id => call('POST', `/admin/people/${encodeURIComponent(id)}/enable`),
  signOut: id => call('POST', `/admin/people/${encodeURIComponent(id)}/sign-out`),
  activity: id => call('GET', `/admin/people/${encodeURIComponent(id)}/activity`),
  putGuide: pdf => call('PUT', '/admin/welcome-guide', undefined, { type: 'application/pdf', text: pdf }),
  agencies: async () => {
    const d = await call<AgencyAdminRow[] | { agencies: AgencyAdminRow[] }>('GET', '/admin/agencies')
    return Array.isArray(d) ? d : d.agencies
  },
  createAgency: body => call('POST', '/admin/agencies', body),
  patchDraft: (id, body) => call('PATCH', ag(id, '/draft'), body),
  putWordmark: (id, svg) => call('PUT', ag(id, '/draft/wordmark'), undefined, { type: 'image/svg+xml', text: svg }),
  deleteWordmark: id => call('DELETE', ag(id, '/draft/wordmark')),
  publish: (id, rev) => call('POST', ag(id, '/publish'), { rev }),
  discardDraft: id => call('DELETE', ag(id, '/draft')),
  exportCode: id => call('GET', ag(id, '/export')),
  usage: month => call('GET', `/admin/usage${month ? `?month=${encodeURIComponent(month)}` : ''}`),
  setDefaultCap: cap => call('PUT', '/admin/usage/default-cap', { cap_usd: cap }),
  setAgencyCap: (agency, cap) => call('PUT', `/admin/usage/${encodeURIComponent(agency)}/cap`, { cap_usd: cap }),
  topUp: (agency, usd) => call('POST', `/admin/usage/${encodeURIComponent(agency)}/top-up`, { usd }),
}
