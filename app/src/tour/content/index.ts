// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Tour, TourId } from '../types'
import { brief } from './brief'
import { deck } from './deck'
import { ideation } from './ideation'
import { prod } from './prod'
import { research } from './research'
import { STILLS } from './stills'
import { welcome } from './welcome'

export const TOURS: Record<TourId, Tour> = { welcome, brief, research, ideation, deck, prod }
export { STILLS }
