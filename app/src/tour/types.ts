// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Guided tours (features/guided-tours.clan): the shapes every package codes against.
export const TOOL_TOURS = ['brief', 'research', 'ideation', 'deck', 'prod'] as const
export type ToolTourId = (typeof TOOL_TOURS)[number]
export type TourId = 'welcome' | ToolTourId

export interface Rect { x: number; y: number; w: number; h: number }

/** Where a step's element is: in the top page (the shell, or Production's own page) or inside the tool's frame. */
export interface Target {
  in: 'page' | 'frame'
  /** Tried in order; the first that matches a visible element wins (or, with union, all of them, boxed together). */
  sel: readonly string[]
  union?: boolean
}

/** One step. Field names follow the owner's mock (img → still, r, b, bw, round, help). */
export interface Step {
  id: string                      // kebab-case, unique within its tour or chapter
  title: string
  text: string                    // '\n' = a line break (white-space: pre-line)
  card?: boolean                  // a centred welcome card, no target (welcome step 1)
  target?: Target                 // highlighted live when on screen
  still?: string                  // key of STILLS: the picture shown when the target is not on screen
  r?: Rect                        // the highlight on the still, in its 1280x800 pixels
  b?: { x: number; y: number }    // the bubble's top-left on the still
  bw?: number                     // bubble width on the still (default 340)
  round?: boolean                 // round highlight (the dial)
  help?: boolean                  // this step points at the Help pill: it shows during this step
}

export interface Chapter { id: string; title: string; desc: string; steps: readonly Step[] }
export interface Tour { id: TourId; name: string; quick: readonly Step[]; pro: readonly Chapter[] }
export interface Still { src: string; alt: string }

export type SeenState = 'offered' | 'skipped' | 'done'
export type SeenKey = 'welcome' | `quick:${ToolTourId}` | `pro:${ToolTourId}:${string}`
export interface Seen { on: boolean; existing: boolean; seen: Readonly<Record<string, SeenState>> }
export interface SeenStore {
  read(): Promise<Seen>                                   // on:false when the route is 404 or fails
  mark(key: SeenKey, state: SeenState): Promise<void>     // never throws
}

// Frame messages (docs/contracts/clan-fields.md §7). Rects are in the frame's viewport pixels.
export interface TourFind { type: 'clan:tour-find'; seq: number; sel: readonly string[]; union: boolean; scroll: boolean }
export interface TourStop { type: 'clan:tour-stop' }
export interface TourRect { type: 'clan:tour-rect'; seq: number; rect: Rect | null }

/** What the shell (App.tsx) and Production (Root.tsx) give TourHost. */
export interface TourHostProps {
  /** The tour this screen's ? replays and may offer by itself: 'welcome' on the desk, client and other pages; a tool's id on its page or in its document. */
  here: TourId
  /** False while anything else holds the screen (loading, a dialog, the dogfood notice, the crew waiting on an answer, not the desk for the welcome). */
  mayStart: boolean
  /** The tours that exist for this person ('prod' only where Production is on). */
  tours: readonly TourId[]
  /** Default: the server store at /api/me/tours. */
  store?: SeenStore
  /** The dogfood recorder, where the build records ('tour brief step 3 next'). */
  onEvent?: (what: string) => void
}
