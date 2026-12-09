// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A Brand Clan published a new kit (`clan-brand-changed`, features/catalog-push): the open page reads its Brand
// chip again at once instead of on its next 20 s poll. The message carries nothing of the kit or its client;
// the page asks /attach-targets itself, as its poll does. Pure: no host, no React.

import type { HostEvents } from '../host/types'

/** What the frame is told: content-free, so it can go to any page without saying anything about another client. */
export const BRAND_CHANGED = { type: 'clan:brand-changed' } as const

/**
 * Whether a page whose document is for `docClient` (its client's id, or null) hears the event: one of its own
 * client's Brand Clans changed, or a Brand Clan with no client (which any document may link).
 */
export function brandChangedFor(event: HostEvents['clan-brand-changed'] | null | undefined, docClient: string | null | undefined): boolean {
  if (!event) return false
  const client = event.client
  if (client == null || client === '') return true
  return !!docClient && client === docClient
}
