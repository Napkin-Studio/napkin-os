// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Which export events are this tab's.
//
// napkin-web's event stream reaches every tab of the tenant, and with accounts
// that is the whole agency. An app's export event names the frame that asked
// (`frame`); a tab acts only on its own, or a bystander tab would claim the
// export and the person who clicked would get nothing (features/pdf-export.clan).
// An event with no `frame` comes from a host that serves one tab (the desktop).

export function isMyExport(payload: { frame?: string } | null | undefined, myFrame: string | null): boolean {
  if (!payload) return false
  return payload.frame === undefined || payload.frame === myFrame
}

/**
 * The title a `clan-title-changed` event gives this tab's document, or null when it is not this tab's to take.
 * napkin-web names the document (`{title, path}`), and a tab takes only its own: a bare title, heard by every tab
 * of the agency, renamed a deck spun off a Fizzwell board after a tender deck another person was building at the
 * same moment (UAT G5, M-G5-1). A bare string comes from a host that serves one document (the desktop).
 */
export function myTitle(payload: unknown, myDoc: string | null): string | null {
  if (typeof payload === 'string') return payload
  if (!payload || typeof payload !== 'object') return null
  const p = payload as { title?: unknown; path?: unknown }
  if (typeof p.title !== 'string' || !myDoc || p.path !== myDoc) return null
  return p.title
}
