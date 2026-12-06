// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The seven tools a client's circle carries, and the one table that says which
// installed app each is. Ideation (ie.napkin.ideation, features/ideation-board.clan) took the
// dim "Idea · Soon" slot: the room's ideas on a board, Territories' successor, listed beside
// Territories until a later slice retires it. Prod is the
// Production Tool, which is not an installed app: napkin-web serves it at
// /production (features/os-sign-in.clan), and its tile opens it there, in the
// tool's own UI, when the server says it is served (features/production-tool-land.clan).

import type { InstalledApp } from '../../host'
import type { ToolId } from '../route'

export interface Tool {
  id: ToolId
  /** On the circle. */
  name: string
  /** In words, as the app calls itself. */
  full: string
  /** The installed app that serves it, when there is one at all. */
  appId: string | null
  /** What a document of this tool is called, and many. */
  noun: readonly [string, string]
}

export const TOOLS: readonly Tool[] = [
  { id: 'brief', name: 'Brief', full: 'Brief Maker', appId: 'ie.napkin.brief-maker', noun: ['brief', 'briefs'] },
  { id: 'research', name: 'Research', full: 'Research Tool', appId: 'ie.napkin.campaign-research', noun: ['research', 'research'] },
  // Ideation may start empty (a board on its own) or from a brief or research (Continue in, which reads its maker's
  // `accepts`); it never sends a person to the Brief first, as Territories does.
  { id: 'ideation', name: 'Ideation', full: 'Ideation', appId: 'ie.napkin.ideation', noun: ['board', 'boards'] },
  { id: 'territories', name: 'Territories', full: 'Territories', appId: 'ie.napkin.territories', noun: ['exploration', 'explorations'] },
  { id: 'prod', name: 'Prod', full: 'Production Tool', appId: null, noun: ['production', 'productions'] },
  { id: 'deck', name: 'Deck', full: 'Deck Maker', appId: 'ie.napkin.deck-maker', noun: ['deck', 'decks'] },
  // Advertising Studio is retired (the Production Tool replaces it; features/os-sign-in.clan D15) and no
  // longer built. Its id stays so the ads its old documents made still file under Ads.
  { id: 'ads', name: 'Ads', full: 'Advertising Studio', appId: 'ie.napkin.film', noun: ['ad', 'ads'] },
]

/** The order a client's tools are listed in, everywhere the shell lists them (the dial, the client page). */
export const CLIENT_TOOL_ORDER = ['brief', 'research', 'ideation', 'territories', 'prod', 'deck'] as const

/** Territories starts from a brief (Continue in), never from nothing: a new one is never made empty here. Ideation does not:
 *  a new board may be empty, with a brief or research linked later. */
export const startsFromBrief = (tool: { id: string }): boolean => tool.id === 'territories'

/** Opening Territories with no documents of it for the client sends them to the client's Brief instead. */
export const sendsToBrief = (tool: { id: string }, docs: number): boolean => startsFromBrief(tool) && docs === 0

export const toolById = (id: string): Tool | undefined => TOOLS.find(t => t.id === id)

/** Ideation replaced Territories (ideation-board): where Ideation is live, Territories starts nothing new. Its documents still
 *  list in their own section and open (its app stays installed for them); it shows only where a client has some. */
export const isRetired = (id: string, live: ReadonlySet<string>): boolean => id === 'territories' && live.has('ideation')

/** A tool is live when it has an app and that app is installed; otherwise it is "Soon". */
export function isLive(tool: Tool, installed: readonly Pick<InstalledApp, 'app_id'>[]): boolean {
  return tool.appId !== null && installed.some(a => a.app_id === tool.appId)
}

/** The Production Tool's path on this origin. */
export const PRODUCTION_PATH = '/production/'

/** Where a Production project of the library opens: the tool's page, by the document's id. */
export const productionDocUrl = (docId: string): string => `${PRODUCTION_PATH}d/${encodeURIComponent(docId)}`

/** Production is an installed app, and its projects are library documents like any other's (features/production-in-library.clan),
 *  but the Production Tool edits them: they open at /production/d/<id>, never in the shell. It is not a tile to
 *  launch, and Continue in offers it only where the server serves the tool. */
export const PRODUCTION_APP_ID = 'ie.napkin.production'

/** The tool an app id belongs to. Production has no tile (it is not an app the shell launches), but its projects
 *  are Production documents: they file under Production, never under Other. */
export const toolOfApp = (appId: string | null | undefined): Tool | undefined =>
  appId === PRODUCTION_APP_ID ? toolById('prod') : appId ? TOOLS.find(t => t.appId === appId) : undefined

/** Where a tool opens with a full page load, outside the shell, or null when it opens as the shell's own tool
 *  page. Only Prod with no client leaves (the desk's Production link: the Production Tool starts a film). For a
 *  client, Prod opens its tool page like every other tool: that client's Production projects and a New card
 *  (features/prod-gallery.clan; UAT 2026-12-04, the click landed on a blank canvas, never the client's work). */
export const toolHref = (tool: { id: string }, clientId?: string): string | null =>
  tool.id === 'prod' && !clientId ? PRODUCTION_PATH : null

/** A tool's documents among `items`, by the tool their app belongs to (toolOfApp): Prod has no app id of its own,
 *  so its projects (ie.napkin.production) are found the way the client page groups them. */
export const itemsOfTool = <T extends { app_id: string | null }>(tool: { id: string }, items: readonly T[]): T[] =>
  items.filter(i => toolOfApp(i.app_id)?.id === tool.id)

/** Where a tool's "+" starts a new document outside the shell (Prod: a new film in the Production Tool, for this
 *  client), or null when the shell starts it (an app the shell launches). The Production Tool reads `new=1` once and
 *  drops it, so a reload makes no second film (UAT acceptance A40: the client page's Production "+" did nothing). */
export const newDocHref = (tool: { id: string }, clientId: string): string | null =>
  tool.id === 'prod' ? `${PRODUCTION_PATH}?client=${encodeURIComponent(clientId)}&new=1` : null

/** The tools a person can open now: each whose app is installed, and Prod when this server serves
 *  the Production Tool to this person (/api/session `production`). */
export function liveTools(installed: readonly Pick<InstalledApp, 'app_id'>[], production: boolean): Set<string> {
  const live = new Set(TOOLS.filter(t => isLive(t, installed)).map(t => t.id as string))
  if (production) live.add('prod')
  return live
}
