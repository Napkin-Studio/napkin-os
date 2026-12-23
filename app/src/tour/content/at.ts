// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Small builders for tour content: rectangles on a still, and where a step's element lives.
import type { Rect, Target } from '../types'
export const R = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h })
export const B = (x: number, y: number) => ({ x, y })
export const page = (...sel: string[]): Target => ({ in: 'page', sel })
export const frame = (...sel: string[]): Target => ({ in: 'frame', sel })
export const all = (t: Target): Target => ({ ...t, union: true })
export const hook = (id: string) => `[data-tour="${id}"]`
export const tid = (id: string) => `[data-testid="${id}"]`
export const newDoc = (tool: string) => `[data-testid="tool-page"][data-tool="${tool}"] [data-testid="new-doc"]`
export const SHARE = page(tid('share-menu'), tid('share'), tid('doc-more'))
export const LOCK = frame(hook('lock'), '[data-clf-lock]')
