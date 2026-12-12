// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Helpers for tourFixtures.ts.

import type { Step, Target } from '../src/tour/types.ts'

export const page = (...sel: string[]): Target => ({ in: 'page', sel })
export const frame = (...sel: string[]): Target => ({ in: 'frame', sel })
export const step = (id: string, title: string, text: string, more: Partial<Step> = {}): Step => ({ id, title, text, ...more })
