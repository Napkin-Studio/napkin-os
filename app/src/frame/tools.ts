// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The tools as the OS frame names them (docs/os-frame/BUILD-PLAN.md).
// The frame is shared by the shell and the Production Tool, so this folder
// imports nothing from the host or the shell: plain data and plain words.

export type ToolKey = 'research' | 'brief' | 'ideation' | 'territories' | 'prod' | 'deck'

/** The order the frame lists the tools in, everywhere (Deck last). */
export const TOOL_ORDER: readonly ToolKey[] = ['research', 'brief', 'ideation', 'territories', 'prod', 'deck']

/** Each tool's name, as the plate and Portals say it. */
export const TOOL_NAME: Record<ToolKey, string> = {
  research: 'Research',
  brief: 'Brief',
  ideation: 'Ideation',
  territories: 'Territories',
  prod: 'Production',
  deck: 'Deck',
}

const APP_TOOL: Record<string, ToolKey> = {
  'ie.napkin.campaign-research': 'research',
  'ie.napkin.brief-maker': 'brief',
  'ie.napkin.ideation': 'ideation',
  'ie.napkin.territories': 'territories',
  'ie.napkin.production': 'prod',
  // The retired Advertising Studio: its films are Production's work.
  'ie.napkin.film': 'prod',
  'ie.napkin.deck-maker': 'deck',
}

/** The tool an app id belongs to; null for an app the frame does not name. */
export function toolOfAppId(appId: string | null | undefined): ToolKey | null {
  return (appId && APP_TOOL[appId]) || null
}

/** A tool key from a looser string ("brief", "prod"); null when it is not one of the frame's. */
export function asToolKey(key: string | null | undefined): ToolKey | null {
  return key && (TOOL_ORDER as readonly string[]).includes(key) ? (key as ToolKey) : null
}

/** What one document of the tool is, and how the frame says "this one". */
export function docNoun(tool: ToolKey | null): { one: string; this: string } {
  switch (tool) {
    case 'brief': return { one: 'brief', this: 'this brief' }
    case 'research': return { one: 'research', this: 'this research' }
    case 'ideation': return { one: 'board', this: 'this board' }
    case 'territories': return { one: 'set of routes', this: 'these routes' }
    case 'prod': return { one: 'production', this: 'this production' }
    case 'deck': return { one: 'deck', this: 'this deck' }
    default: return { one: 'document', this: 'this document' }
  }
}

/** A tool's short name from its app's name: "Deck Maker" is Deck, "Research Tool" is Research. */
export function shortTool(name: string): string {
  const n = name.replace(/\s+(Maker|Tool|Studio)$/i, '').trim()
  return /advertising/i.test(name) ? 'Production' : n || name
}

/**
 * What a target tool makes from the open document, in the mock's words.
 * `noun` is the open document's kind as these hints say it: "brief", "report", "routes", else "one".
 */
export function spinHint(t: { app_id: string; name: string; map?: string | null }, noun: string): string {
  const id = `${t.app_id} ${t.name}`
  // From Territories and Ideation, the tools take the greenlit routes (their pages say so).
  if (noun === 'routes') {
    if (/deck/i.test(id)) return 'A board deck of the greenlit routes'
    if (/advertising|film|production/i.test(id)) return 'Films and stills of the greenlit routes'
  }
  if (/ideation/i.test(id)) return noun === 'report' ? 'Ideas on a board, from these findings' : `Ideas on a board, from this ${noun}`
  if (/territor/i.test(id)) return noun === 'report' ? 'Routes for a campaign, from these findings' : `Routes for a campaign, from this ${noun}`
  if (/deck/i.test(id)) return `A board deck from this ${noun}`
  if (/advertising|film|production/i.test(id)) return noun === 'report' ? 'A film treatment from the findings' : `Films and stills from this ${noun}`
  if (/research/i.test(id)) return noun === 'brief' ? 'A follow-up question from its open questions' : `Research from this ${noun}`
  if (/brief/i.test(id)) return noun === 'report' ? 'A brief with these pinned facts' : `A brief from this ${noun}`
  return t.map ? `Takes this along, into ${t.map}` : 'Takes its data and decisions along'
}

/** The open document's kind as {@link spinHint} says it. */
export function hintNoun(tool: ToolKey | null): string {
  return tool === 'brief' ? 'brief' : tool === 'research' ? 'report' : tool === 'territories' || tool === 'ideation' ? 'routes' : 'one'
}
