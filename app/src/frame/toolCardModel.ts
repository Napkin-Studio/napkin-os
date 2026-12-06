// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The plate's card (features/os-bar-portals.clan; mock
// https://claude.ai/artifact/KCLe1NyiFASeD2TSzCHmuM): everything about the
// tool, not this one document. Its name and one line on what it does; this
// client's five latest documents in it ("This one" on the open one, amber on
// one that needs the person, red on one that failed), a find field when there
// are more; New <noun> for <client> (Territories: New Territories from…, a
// picker of the client's briefs and research; Ideation: both, an empty board or
// New from a brief or research…); All <nouns> for <client>; and
// How <Tool> works. It never lists other tools: that is Portals' job.
//
// Pure: plain rows in, plain rows out.

import { TOOL_NAME, type ToolKey } from './tools'

/** One document of the tool, for this client, as the library lists it. */
export interface CardDoc {
  path: string
  title: string
  updatedAt: string
  locked?: boolean
  needsYou?: boolean
  failed?: boolean
  running?: boolean
}

export interface ToolCardInput {
  tool: ToolKey
  /** The client's name. */
  client: string
  /** The open document's path. */
  current: string | null
  docs: CardDoc[]
  /** "8 days ago", in the host's own words. */
  ago: (iso: string) => string
  onOpen: (path: string) => void
  /** A new document of this tool for this client; absent for Territories, which starts from a source. */
  onNew?: () => void
  onAll?: () => void
  /** Territories and Ideation: the client's briefs and research they can start from, and the way to start. */
  sources?: { briefs: CardDoc[]; research: CardDoc[] }
  onNewFrom?: (path: string) => void
  onHow: () => void
}

export interface CardRow {
  path: string
  title: string
  when: string
  /** "This one", then the state: a need in amber, a failure in red. */
  current: boolean
  state: string
  tone: 'needs' | 'bad' | null
  open: () => void
}

export interface ToolCard {
  name: string
  description: string
  listTitle: string
  rows: CardRow[]
  /** A find field: more than five. */
  find: boolean
  /** How many in all, for "All 7 productions". */
  total: number
  newLabel: string
  onNew: (() => void) | null
  /** Territories' and Ideation's picker; null for the others. */
  picker: { briefs: CardRow[]; research: CardRow[] } | null
  /** The picker's button and its heading: "New Territories from…", "New from a brief or research…". */
  pickLabel: string
  /** The picker's line under its heading. */
  pickLine: string
  allLabel: string
  onAll: (() => void) | null
  howLabel: string
  onHow: () => void
  empty: string
}

/** What each tool does, in one line (shortened from the tools' own pages: ToolPage.tsx, production-tool Home). */
export const TOOL_LINE: Record<ToolKey, string> = {
  research: 'Ask one question. Every fact comes back with its source.',
  brief: 'Client notes, calls and research, turned into a one-page brief.',
  ideation: 'The room’s ideas, grouped into themes and built into campaigns.',
  territories: 'Insights in, campaign routes out. You greenlight the ones worth making.',
  prod: 'Scripts, storyboards and films on one canvas.',
  deck: 'A board deck from a brief and its facts.',
}

/** One document and many, as the card says them. */
export const TOOL_NOUN: Record<ToolKey, [string, string]> = {
  research: ['research', 'research'],
  brief: ['brief', 'briefs'],
  ideation: ['board', 'boards'],
  territories: ['Territories', 'Territories'],
  prod: ['production', 'productions'],
  deck: ['deck', 'decks'],
}

/** The card shows this many before it offers a find field. */
export const CARD_ROWS = 5

const newest = (a: CardDoc, b: CardDoc) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0)

function rowOf(d: CardDoc, p: Pick<ToolCardInput, 'current' | 'ago' | 'onOpen'>, open = p.onOpen): CardRow {
  const state = d.failed ? 'Failed' : d.needsYou ? 'Needs your call' : d.running ? 'Working' : d.locked ? 'Locked' : 'Draft'
  return {
    path: d.path,
    title: d.title,
    when: p.ago(d.updatedAt),
    current: d.path === p.current,
    state,
    tone: d.failed ? 'bad' : d.needsYou ? 'needs' : null,
    open: () => open(d.path),
  }
}

/** The rows the card shows with no find: the five newest, and the open one always (in place of the fifth when it is older). */
export function shownRows(rows: CardRow[], n = CARD_ROWS): CardRow[] {
  const top = rows.slice(0, n)
  const cur = rows.find(r => r.current)
  return !cur || top.includes(cur) ? top : [...top.slice(0, n - 1), cur]
}

/** The rows a find narrows to: titles that hold every word typed, newest first. */
export function findRows(rows: CardRow[], query: string): CardRow[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return words.length ? rows.filter(r => words.every(w => r.title.toLowerCase().includes(w))) : rows
}

export function toolCardOf(p: ToolCardInput): ToolCard {
  const [one, many] = TOOL_NOUN[p.tool]
  const all = [...p.docs].sort(newest)
  const rows = all.map(d => rowOf(d, p))
  const terr = p.tool === 'territories'
  // Ideation starts empty or from a source (ideation-board): New Ideation for <client>, and the picker beside it.
  const idea = p.tool === 'ideation'
  const pick = (docs: CardDoc[]) => [...docs].sort(newest).map(d => rowOf(d, p, path => p.onNewFrom?.(path)))
  return {
    name: TOOL_NAME[p.tool],
    description: TOOL_LINE[p.tool],
    listTitle: `${terr ? 'Territories' : idea ? 'Ideation' : many.charAt(0).toUpperCase() + many.slice(1)} for ${p.client}`,
    rows,
    find: all.length > CARD_ROWS,
    total: all.length,
    newLabel: terr ? 'New Territories from…' : idea ? `New Ideation for ${p.client}` : `New ${one} for ${p.client}`,
    onNew: terr ? null : p.onNew ?? null,
    picker: (terr || idea) && p.sources && p.onNewFrom ? { briefs: pick(p.sources.briefs), research: pick(p.sources.research) } : null,
    pickLabel: idea ? 'New from a brief or research…' : 'New Territories from…',
    pickLine: idea ? 'A board with the brief or research on it, and its insights. Pick one of this client’s.' : 'Territories start from a brief or research. Pick one of this client’s.',
    allLabel: all.length > CARD_ROWS ? `All ${all.length} ${many} for ${p.client}` : `All ${many} for ${p.client}`,
    onAll: p.onAll ?? null,
    howLabel: `How ${TOOL_NAME[p.tool]} works`,
    onHow: p.onHow,
    empty: `No ${many} for ${p.client} yet.`,
  }
}

/**
 * The plate's amber dot (owner, 2026-12-04: "Yes, show the amber dot"): another of this client's documents in the
 * tool needs the person or failed, in words for the plate's name ("2 other briefs need you"). The open document is
 * not counted: its own state is on the line. Null when nothing else waits.
 */
export function plateDot(p: Pick<ToolCardInput, 'tool' | 'current' | 'docs'>): string | null {
  const others = p.docs.filter(d => d.path !== p.current)
  const failed = others.filter(d => d.failed).length
  const needs = others.filter(d => d.needsYou && !d.failed).length
  if (!needs && !failed) return null
  const [one, many] = TOOL_NOUN[p.tool]
  const noun = (n: number) => (n === 1 ? one : many)
  const lead = needs || failed
  const head = `${lead} other ${noun(lead)}`
  if (needs && failed) return `${head} need${needs === 1 ? 's' : ''} you, ${failed} failed`
  return needs ? `${head} need${needs === 1 ? 's' : ''} you` : `${head} failed`
}
