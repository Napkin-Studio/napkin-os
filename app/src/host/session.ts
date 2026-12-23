// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// `/api/session`, asked once per page (features/doc-open-speed.clan).
//
// The sign-in gate, the dogfood gate, the web host and the brand flow each
// used to ask for it themselves, three or four requests on every load. They
// now share one. A good answer is kept for the page's life, as the web host
// always kept it; one that is not a session (offline, 401 before sign-in, a
// body that does not parse) is handed to whoever asked with it and then let
// go, so the next caller asks again. Signing in or out reloads the page.

/** What `/api/session` answered: its status, and its body (undefined when it was not JSON). */
export interface SessionReply {
  status: number
  ok: boolean
  body: unknown
}

let once: Promise<SessionReply> | null = null

const usable = (r: SessionReply) => r.ok && typeof r.body === 'object' && r.body !== null

/** The page's one `/api/session` answer. Rejects only when the server cannot be reached. */
export function sessionReply(): Promise<SessionReply> {
  if (once) return once
  const asked = fetch('/api/session', { credentials: 'same-origin' }).then(async r => {
    let body: unknown
    try { body = await r.json() } catch { body = undefined }
    return { status: r.status, ok: r.ok, body }
  })
  once = asked
  const forget = () => { if (once === asked) once = null }
  asked.then(r => { if (!usable(r)) forget() }, forget)
  return asked
}

/** For tests: the page just loaded. */
export function forgetSession(): void {
  once = null
}
