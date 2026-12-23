// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// What starts by itself, and when. Pure.

import type { SeenState, TourId } from './types'

/**
 * `here`: the tour this screen is about. `seen`: what the server says (null: it could not be read, or tours are off).
 * Someone who used the studio before tours were switched on gets nothing automatic. Nothing starts while the host says no.
 */
export function autoStart(here: TourId, seen: Readonly<Record<string, SeenState>> | null, existing: boolean, mayStart: boolean): 'welcome' | 'intro' | null {
  if (!seen || existing || !mayStart) return null
  if (here === 'welcome') return seen.welcome ? null : 'welcome'
  return seen[`quick:${here}`] ? null : 'intro'
}
