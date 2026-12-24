// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Password links and help (features/welcome-invites.clan), for SignIn.tsx.

/** The token of a password link (`/reset?t=…`), when this page is one. */
export function resetTokenOf(pathname: string, search: string): string | null {
  if (pathname.replace(/\/+$/, '') !== '/reset') return null
  const t = new URLSearchParams(search).get('t')
  return t && t.length > 10 ? t : null
}

/** Where to write to when nothing else works (owner, 2026-12-10). */
export const HELP_EMAIL = 'sai@napkin.ie'
