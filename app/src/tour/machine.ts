// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The tour's state machine (features/guided-tours.clan), pure: no React, no DOM.
// It follows the owner's mock (BriefMaker.dc.html renderVals): next, back, skip,
// help, quickStart, openPro, pick, finish, and Escape's order.

import type { Chapter, SeenKey, SeenState, Step, Tour, TourId } from './types'

export type Mode = 'idle' | 'intro' | 'menu' | 'run' | 'end' | 'picker' | 'toast'

export interface TourState {
  mode: Mode
  /** The tour this is about. Null only when idle. */
  tour: TourId | null
  /** -1: the quick tour; n: Become a pro, chapter n. */
  chapter: number
  /** The step, from 0. */
  i: number
}

export const IDLE: TourState = { mode: 'idle', tour: null, chapter: -1, i: 0 }

export type Action =
  | { t: 'welcome' }
  | { t: 'intro'; tour: TourId }
  | { t: 'menu'; tour: TourId }
  | { t: 'quick'; tour?: TourId }
  | { t: 'pro'; tour?: TourId }
  | { t: 'pick'; n: number }
  | { t: 'next' }
  | { t: 'back' }
  | { t: 'skip' }
  | { t: 'closeEnd' }
  | { t: 'closePicker' }
  | { t: 'esc' }
  | { t: 'toastGone' }

export type Tours = Readonly<Record<TourId, Tour>>
export interface Mark { key: SeenKey; state: SeenState }
export interface Result { state: TourState; mark: Mark | null }

/** The key a tour's basics are remembered under. */
export const quickKey = (tour: TourId): SeenKey => (tour === 'welcome' ? 'welcome' : `quick:${tour}`)
export const proKey = (tour: Exclude<TourId, 'welcome'>, chapter: string): SeenKey => `pro:${tour}:${chapter}`

/** The steps being shown, and the chapter if it is one. */
export function stepsOf(s: TourState, tours: Tours): { steps: readonly Step[]; chapter: Chapter | null } {
  if (!s.tour) return { steps: [], chapter: null }
  const t = tours[s.tour]
  if (s.chapter >= 0) {
    const chapter = t.pro[s.chapter] ?? null
    return { steps: chapter?.steps ?? [], chapter }
  }
  return { steps: t.quick, chapter: null }
}

export const stepOf = (s: TourState, tours: Tours): Step | null =>
  s.mode === 'run' ? stepsOf(s, tours).steps[s.i] ?? null : null

const at = (state: TourState, mark: Mark | null = null): Result => ({ state, mark })

/** Closing a quick tour or the welcome, or turning an intro down, means it was seen. */
function closing(s: TourState): Mark | null {
  if (!s.tour) return null
  if ((s.mode === 'run' || s.mode === 'intro') && s.chapter < 0) return { key: quickKey(s.tour), state: 'skipped' }
  return null
}

export function step(s: TourState, a: Action, tours: Tours): Result {
  switch (a.t) {
    case 'welcome': return at({ mode: 'run', tour: 'welcome', chapter: -1, i: 0 })
    case 'intro': return at({ mode: 'intro', tour: a.tour, chapter: -1, i: 0 })
    // Help on a tool: opens the menu, or closes it again.
    case 'menu': return s.mode === 'menu' ? at(IDLE) : at({ mode: 'menu', tour: a.tour, chapter: -1, i: 0 })
    case 'quick': {
      const tour = a.tour ?? s.tour
      return tour ? at({ mode: 'run', tour, chapter: -1, i: 0 }) : at(s)
    }
    case 'pro': {
      const tour = a.tour ?? s.tour
      return tour ? at({ mode: 'picker', tour, chapter: -1, i: 0 }) : at(s)
    }
    case 'pick': {
      if (s.mode !== 'picker' || !s.tour || !tours[s.tour].pro[a.n]) return at(s)
      return at({ mode: 'run', tour: s.tour, chapter: a.n, i: 0 })
    }
    case 'next': {
      if (s.mode !== 'run' || !s.tour) return at(s)
      const { steps, chapter } = stepsOf(s, tours)
      if (s.i < steps.length - 1) return at({ ...s, i: s.i + 1 })
      // The last step.
      if (chapter && s.tour !== 'welcome') return at({ mode: 'picker', tour: s.tour, chapter: -1, i: 0 }, { key: proKey(s.tour, chapter.id), state: 'done' })
      const mark: Mark = { key: quickKey(s.tour), state: 'done' }
      return s.tour === 'welcome' ? at({ mode: 'toast', tour: s.tour, chapter: -1, i: 0 }, mark) : at({ mode: 'end', tour: s.tour, chapter: -1, i: 0 }, mark)
    }
    case 'back': {
      if (s.mode !== 'run' || !canBack(s, tours)) return at(s)
      return at({ ...s, i: s.i - 1 })
    }
    case 'skip': return s.mode === 'idle' ? at(s) : at(IDLE, closing(s))
    case 'closeEnd': return s.mode === 'end' ? at(IDLE) : at(s)
    case 'closePicker': return s.mode === 'picker' ? at(IDLE) : at(s)
    // The mock's order: the picker, then the end card, then the run, intro or menu.
    // (One thing is open at a time, so the order is what each mode does.)
    case 'esc':
      if (s.mode === 'picker' || s.mode === 'end' || s.mode === 'toast') return at(IDLE)
      return s.mode === 'idle' ? at(s) : at(IDLE, closing(s))
    case 'toastGone': return s.mode === 'toast' ? at(IDLE) : at(s)
  }
}

export const reduce = (s: TourState, a: Action, tours: Tours): TourState => step(s, a, tours).state

/** No Back onto a card step (the welcome card is not a step to return to). */
export function canBack(s: TourState, tours: Tours): boolean {
  if (s.mode !== 'run' || s.i <= 0) return false
  return !stepsOf(s, tours).steps[s.i - 1]?.card
}

export interface StepView {
  step: Step
  /** 'STEP 3 OF 11' or 'PRO · REVIEW NOTES · 1 OF 1'. */
  label: string
  pro: boolean
  hasBack: boolean
  nextLabel: string
  skipLabel: string
  last: boolean
}

export function viewOf(s: TourState, tours: Tours): StepView | null {
  const st = stepOf(s, tours)
  if (!st) return null
  const { steps, chapter } = stepsOf(s, tours)
  const last = s.i === steps.length - 1
  return {
    step: st,
    label: chapter ? `PRO · ${chapter.title.toUpperCase()} · ${s.i + 1} OF ${steps.length}` : `STEP ${s.i + 1} OF ${steps.length}`,
    pro: !!chapter,
    hasBack: canBack(s, tours),
    nextLabel: last ? (chapter ? 'Done · more chapters' : 'Done') : 'Next',
    skipLabel: chapter ? 'Close' : 'Skip tour',
    last,
  }
}

/** Tab stays inside: the index to move focus to from `at` (-1: none), among `n` controls. */
export function wrapFocus(n: number, at: number, shift: boolean): number {
  if (n <= 0) return -1
  if (at < 0) return shift ? n - 1 : 0
  return shift ? (at - 1 + n) % n : (at + 1) % n
}
