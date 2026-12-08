// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Portals: where this document came from, what was made from it, and what it
// can become (features/os-bar-portals.clan; mock
// https://claude.ai/artifact/KCLe1NyiFASeD2TSzCHmuM). It replaces the bar's
// lineage chips, the linked chip and Continue in ▾, and keeps everything they
// did (docs/os-frame/BUILD-PLAN.md §2.2):
//   - Made from: the source (Open; Update on a draft when it changed), then
//     what was linked in later (Update when it changed, Open, Unlink), then
//     "Link …" into the Link list.
//   - Made into: every document made from this one, and what this one is
//     linked into (Open).
//   - Make from this …: one line per tool that takes it (New, or Another when
//     one was made already), after the warnings (the app's gate line, and that
//     agents are still at work on it).
//   - Full history: the Decisions drawer's Lineage tab.
//
// Pure: plain data in, plain rows out. No host, no shell, no React.

import { TOOL_NAME, TOOL_ORDER, docNoun, hintNoun, shortTool, spinHint, toolOfAppId, type ToolKey } from './tools'

/** The document this one was made from. */
export interface PortalsSource {
  title: string
  path?: string
  appId?: string | null
  /** It moved on since this one was made from it. */
  changed: boolean
  /** How many of its decisions are new since; null when the host cannot say. */
  decisionsSince?: number | null
  /** Its own state, when known: shown as "Locked" or "Draft". */
  locked?: boolean | null
}

/** A document linked with this one (os-layer §5.7). */
export interface PortalsLinked {
  id: string
  title: string
  path?: string
  appId?: string | null
  noun?: string | null
  /** `in`: linked into this one; `out`: this one is linked into it. */
  dir: 'in' | 'out'
  changed?: boolean
  /** How many times this one took it. */
  taken?: number | null
  /** A kit's own version held (a Brand Clan's "v2"). */
  kitVersion?: number | null
}

/** A document made from this one. */
export interface PortalsMade {
  id: string
  title: string
  path?: string
  appId?: string | null
  noun?: string | null
}

/** A tool that takes this document as its source (host spin-off targets). */
export interface PortalsTarget {
  appId: string
  name: string
  map?: string | null
}

export interface PortalsInput {
  /** The open document's tool. */
  tool: ToolKey | null
  /** Locked, with nothing reopened: a locked version keeps what it was made from. */
  locked: boolean
  /** Agents are at work on it now. */
  running?: boolean
  /** The app's own word on what is not ready yet ("Not brief-ready yet: …"). */
  gate?: string | null
  source?: PortalsSource | null
  linked?: PortalsLinked[]
  madeInto?: PortalsMade[]
  targets: PortalsTarget[]
  onOpen?: (path: string) => void
  /** Take the source's newer version. Absent on a locked document or a template. */
  onUpdateSource?: () => void
  onUpdateLinked?: (id: string) => void
  onUnlink?: (id: string) => void
  onMake: (appId: string) => void
  /** Make one and hand it to people (person handoff, "Spin off and assign"); absent where there is no server. */
  onMakeAssign?: (appId: string, tool: string) => void
  /** Open the Link list; absent when there is nothing it could link. */
  onLinkList?: () => void
  /** What the Link list holds ("research", "brief"). */
  linkNoun?: string | null
  /** Why nothing can be linked now; null when it can. */
  linkLocked?: string | null
  /** What Link … does, when it is not the shell's Link list (Production: Assets › From Napkin). */
  linkHint?: string
  /** A new document of this tool for this client (until the plate's card holds it). */
  onStartFresh?: () => void
  onHistory: () => void
}

export interface PortalsAction {
  label: string
  /** The aria-label: the action and the document's title. */
  said: string
  hint?: string
  run: () => void
  tone?: 'update'
}

export interface PortalsRow {
  key: string
  tool: ToolKey | null
  /** The tool's name above the title ("Research"), or the document's own noun when no tool is known. */
  toolName: string
  title: string
  sub: string
  /** `changed`: the source moved on and this draft can take it; `kept`: it moved on and this locked one keeps what it had. */
  tone?: 'changed' | 'kept'
  /** A line under the sub, for the changed source. */
  note?: string
  open?: () => void
  actions: PortalsAction[]
}

export interface PortalsMake {
  tool: ToolKey | null
  name: string
  hint: string
  /** How many were made from this one already. */
  made: number
  button: 'New' | 'Another'
  run: () => void
  /** The row's second action: Spin off and assign. */
  assign?: { label: string; hint: string; run: () => void }
}

export interface PortalsLink {
  label: string
  hint: string
  disabled: boolean
  run: () => void
}

export interface Portals {
  /** The button's words: "Portals", or "Portals · Research changed". */
  label: string
  /** `amber`: a source changed and this draft can take it; `quiet`: it changed and this one is locked. */
  tone: 'rest' | 'amber' | 'quiet'
  madeFrom: PortalsRow[]
  link: PortalsLink | null
  madeInto: PortalsRow[]
  /** "Make from this brief"; null when no tool takes it (a deck). */
  makeTitle: string | null
  warnings: string[]
  make: PortalsMake[]
  fresh: { label: string; hint: string; run: () => void } | null
  /** Nothing made it, nothing was made from it, nothing linked. */
  empty: string | null
  history: { label: string; run: () => void }
}

/** What Portals says first while agents are still at work on the document (red-team 2026-12-03, #28). */
export const RUNNING_WARNING = 'The agents are still working on this. What you make from it reads it as it is at this moment, so it is best to wait until they finish.'

/** What a locked document says where it would link (the host refuses it too). */
export const LINK_LOCKED = 'It is locked: a locked version keeps what it holds. Reopen it to link.'

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

function nameOf(appId: string | null | undefined, noun?: string | null): { tool: ToolKey | null; toolName: string } {
  const tool = toolOfAppId(appId)
  return { tool, toolName: tool ? TOOL_NAME[tool] : capital(noun || 'document') }
}

/** "research" stays "research"; a brief is "briefs". */
export function pluralOf(noun: string): string {
  return /research$/i.test(noun) ? noun : `${noun}s`
}

/** "Link research…", "Link a brief…". */
function linkLabel(noun: string): string {
  return /^(research|document)$/i.test(noun) ? `Link ${noun === 'document' ? 'a document' : noun}…` : `Link a ${noun}…`
}

/** The app's gate line and the running warning, never the same news twice. */
export function portalsWarnings(gate: string | null | undefined, running: boolean | undefined): string[] {
  const own = (gate ?? '').trim()
  const saysRun = /still being drafted|still (working|running|at work)|agents are (writing|working)/i.test(own)
  return [...(running && !saysRun ? [RUNNING_WARNING] : []), ...(own ? [own] : [])]
}

export function portalsOf(p: PortalsInput): Portals {
  const noun = docNoun(p.tool)
  const open = (path?: string) => (path && p.onOpen ? () => p.onOpen!(path) : undefined)
  const openAction = (title: string, path?: string): PortalsAction[] =>
    path && p.onOpen ? [{ label: 'Open', said: `Open ${title}`, run: () => p.onOpen!(path) }] : []

  // ── Made from: the source, then what was linked in later ────────────────
  const madeFrom: PortalsRow[] = []
  const src = p.source
  if (src) {
    const since = src.decisionsSince ? `: ${src.decisionsSince} new decision${src.decisionsSince === 1 ? '' : 's'}` : ''
    const state = src.locked === true ? 'Locked' : src.locked === false ? 'Draft' : null
    const base = { key: `from:${src.path ?? src.title}`, ...nameOf(src.appId), title: src.title, open: open(src.path) }
    if (src.changed && !p.locked) {
      madeFrom.push({
        ...base,
        sub: `Changed since ${noun.this} was made${since}`,
        tone: 'changed',
        note: p.onUpdateSource ? 'Updating takes the newer version; your own work here stays.' : undefined,
        actions: [
          ...openAction(src.title, src.path),
          ...(p.onUpdateSource ? [{ label: `Update ${noun.this}`, said: `Update ${noun.this} from ${src.title}`, run: p.onUpdateSource, tone: 'update' as const }] : []),
        ],
      })
    } else if (src.changed) {
      madeFrom.push({
        ...base,
        sub: `Changed since ${noun.this} was locked${since}`,
        tone: 'kept',
        note: 'A locked version keeps what it was made from.',
        actions: openAction(src.title, src.path),
      })
    } else {
      madeFrom.push({ ...base, sub: [state, 'no change'].filter(Boolean).join(' · '), actions: [] })
    }
  }
  const linked = p.linked ?? []
  for (const l of linked.filter(l => l.dir === 'in')) {
    const held = l.kitVersion ? ` · v${l.kitVersion}` : l.taken ? ` · v${l.taken} taken` : ''
    madeFrom.push({
      key: `in:${l.id}`,
      ...nameOf(l.appId, l.noun || 'linked'),
      title: l.title,
      sub: `Linked in later${held} · ${l.changed ? 'changed since' : 'no change'}`,
      open: open(l.path),
      actions: [
        ...(l.changed && p.onUpdateLinked ? [{ label: 'Update', said: `Update ${l.title}`, hint: 'Take its newer version; your own work here stays', run: () => p.onUpdateLinked!(l.id), tone: 'update' as const }] : []),
        ...openAction(l.title, l.path),
        ...(p.onUnlink ? [{ label: 'Unlink', said: `Unlink ${l.title}`, hint: 'Let go of it here; what this took from it stays', run: () => p.onUnlink!(l.id) }] : []),
      ],
    })
  }

  // ── Link: into the Link list (D1: it works today, so it keeps a home) ────
  const ln = p.linkNoun
  const link: PortalsLink | null = ln && p.onLinkList !== undefined
    ? {
        label: linkLabel(ln),
        hint: p.linkLocked ?? p.linkHint ?? `One that already exists: this client’s ${pluralOf(ln)} first, and a search for any client’s.`,
        disabled: !!p.linkLocked,
        run: () => { if (!p.linkLocked) p.onLinkList?.() },
      }
    : null

  // ── Made into: made from it, and what it is linked into ─────────────────
  const madeIntoDocs = p.madeInto ?? []
  const madeInto: PortalsRow[] = [
    ...madeIntoDocs.map(d => ({
      key: `into:${d.id}`, ...nameOf(d.appId, d.noun), title: d.title,
      sub: `Made from ${noun.this}`, open: open(d.path), actions: openAction(d.title, d.path),
    })),
    ...linked.filter(l => l.dir === 'out').map(l => ({
      key: `out:${l.id}`, ...nameOf(l.appId, l.noun), title: l.title,
      sub: `Holds ${noun.this}`, open: open(l.path), actions: openAction(l.title, l.path),
    })),
  ]

  // ── Make from this …: every tool that takes it, in the frame's order ─────
  const rank = (appId: string) => {
    const t = toolOfAppId(appId)
    return t ? TOOL_ORDER.indexOf(t) : TOOL_ORDER.length
  }
  const make: PortalsMake[] = [...p.targets]
    .sort((a, b) => rank(a.appId) - rank(b.appId))
    .map(t => {
      const tool = toolOfAppId(t.appId)
      const made = madeIntoDocs.filter(d => d.appId === t.appId || (tool && toolOfAppId(d.appId) === tool)).length
      return {
        tool,
        name: tool ? TOOL_NAME[tool] : shortTool(t.name),
        hint: spinHint({ app_id: t.appId, name: t.name, map: t.map }, hintNoun(p.tool)),
        made,
        button: made ? 'Another' as const : 'New' as const,
        run: () => p.onMake(t.appId),
        ...(p.onMakeAssign ? {
          assign: {
            label: 'Spin off and assign',
            hint: `Make the ${tool ? TOOL_NAME[tool] : shortTool(t.name)} and hand it to people`,
            run: () => p.onMakeAssign!(t.appId, tool ? TOOL_NAME[tool] : shortTool(t.name)),
          },
        } : {}),
      }
    })

  // ── The button: a changed source says so ───────────────────────────────
  const changedSrc = src?.changed ? nameOf(src.appId).toolName : null
  const changedLink = linked.find(l => l.dir === 'in' && l.changed)
  const changedName = changedSrc ?? (changedLink ? nameOf(changedLink.appId, changedLink.noun || 'linked').toolName : null)
  const canTake = (!!src?.changed && !!p.onUpdateSource) || (!!changedLink && !!p.onUpdateLinked)

  const nothing = !madeFrom.length && !madeInto.length
  return {
    label: changedName ? `Portals · ${changedName} changed` : 'Portals',
    tone: changedName ? (canTake && !p.locked ? 'amber' : 'quiet') : 'rest',
    madeFrom,
    link,
    madeInto,
    makeTitle: make.length ? `Make from ${noun.this}` : null,
    warnings: make.length ? portalsWarnings(p.gate, p.running) : [],
    make,
    fresh: p.onStartFresh
      ? { label: `New ${noun.one} for this client`, hint: 'From new notes; this one stays as it is', run: p.onStartFresh }
      : null,
    empty: nothing ? `Nothing is linked to ${noun.this} yet.` : null,
    history: { label: 'Full history', run: p.onHistory },
  }
}
