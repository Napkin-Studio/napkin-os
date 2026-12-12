// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// What a document is called, the same on the home and in the document bar.
// A new document takes its app's name as its title (clan-sdk instantiate), and
// keeps it until the app sets one from its own data: the Research Tool from the
// campaign's name, Brief Maker from the project name. Until then it says what
// it is, not which app made it.

import { TOOL_NAME, asToolKey } from '../frame/tools'

/**
 * What a document of a known tool is called before it has a title of its own,
 * for a tool that is no longer installed. An installed tool says it itself
 * (`app.home.untitled`). Territories was removed (features/territories-removal.clan):
 * its documents are in Trash, and still say what they were there.
 */
const UNTITLED: Readonly<Record<string, string>> = {
  'ie.napkin.campaign-research': 'New question',
  'ie.napkin.brief-maker': 'New brief',
  'ie.napkin.territories': 'New territories',
  'ie.napkin.ideation': 'New board',
}

/**
 * The names the known tools are installed under, for a document whose app is
 * no longer installed: its title is still that name, and still not a title.
 */
const TOOL_NAMES: Readonly<Record<string, string>> = {
  'ie.napkin.campaign-research': 'Research Tool',
  'ie.napkin.brief-maker': 'Brief Maker',
  'ie.napkin.territories': 'Territories',
  'ie.napkin.ideation': 'Ideation',
}

/**
 * A document's title, or what it is while it has none. `appName` is the name
 * its app is installed under, and `untitled` what the app calls a new
 * document, when the shell knows them.
 */
export function docTitle(
  title: string | null | undefined,
  appId?: string | null,
  appName?: string,
  untitled?: string,
): { text: string; untitled: boolean } {
  const t = (title ?? '').trim()
  const generic = !t || t === appName || /^untitled\b/i.test(t) || t === TOOL_NAMES[appId ?? '']
  if (!generic) return { text: t, untitled: false }
  return { text: untitled || UNTITLED[appId ?? ''] || 'Untitled document', untitled: true }
}

/** What a spin-off is, after its source's name: "Ferryman Light · Research". */
const KIND: Readonly<Record<string, string>> = {
  'ie.napkin.campaign-research': 'Research',
  'ie.napkin.brief-maker': 'Brief',
  // A deck or a production made from another document said only its source's name, so one client had a deck and a
  // film both called "Copperell Refill · Territories 3" (os-bar-portals): they say what they are too.
  'ie.napkin.deck-maker': 'Deck',
  'ie.napkin.production': 'Production',
  'ie.napkin.ideation': 'Ideation',
}

/**
 * A spin-off's first title: its source's, with what it is after it ("<source>
 * · Research", "· Brief"), never the source's title alone (which read "X from
 * X" beside the lineage chip). A source with no title of its own, or a tool
 * the shell has no word for, leaves it to the host (null).
 */
export function spinoffTitle(source: string | null | undefined, sourceAppId: string | null | undefined, targetAppId: string): string | null {
  const kind = KIND[targetAppId]
  const t = docTitle(source, sourceAppId)
  if (!kind || t.untitled) return null
  const base = t.text.replace(/ · (Research|Brief|Ideation|Deck|Production)$/, '')
  return `${base} · ${kind}`
}

/** The browser tab's title: "Brief · Copperell Refill launch · Copperell Home"; a tool the frame does not name keeps its own name first. */
export function tabTitle(toolKey: string | null | undefined, brandName: string | null | undefined, title: string, client?: string | null): string {
  const t = asToolKey(toolKey)
  const tool = t ? TOOL_NAME[t] : brandName
  return [tool, title, client].filter(Boolean).join(' · ') || 'Napkin Studio'
}
