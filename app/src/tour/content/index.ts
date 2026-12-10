// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Still, Tour, TourId } from '../types'
const empty = (id: TourId, name: string): Tour => ({ id, name, quick: [{ id: 'hello', title: 'Tours are coming', text: '…', card: true }], pro: [] })
export const TOURS: Record<TourId, Tour> = { welcome: empty('welcome', 'Napkin Studio'), brief: empty('brief', 'Brief Maker'),
  research: empty('research', 'Research'), ideation: empty('ideation', 'Ideation'), deck: empty('deck', 'Deck Maker'), prod: empty('prod', 'Production') }
export const STILLS: Record<string, Still> = {}
