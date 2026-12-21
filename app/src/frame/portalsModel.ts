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

/**
 * Where an Update on one Made from row is (features/portals-update-feedback.clan; mock
 * https://claude.ai/artifact/EXLkixVKNVkLjb5skdqA4Y). Its progress and its result are said in that row
 * only: no banner, no toast.
 *   - `updating`: the request is out; the button reads "Updating…" and takes no second press.
 *   - `updated`: taken; the row turns green with what changed, What changed and Undo.
 *   - `already`: it had not moved; a calm row says so.
 *   - `refused`: the host's own words, plainly, in the row.
 */
export type RowUpdate =
  | { state: 'updating' }
  | {
      state: 'updated'
      /** When it was taken (ms since the epoch). */
      at: number
      /** A kit's own versions, or (`takes`) this document's takes of the source: 1 when made or linked, one more per Update. */
      from?: number | null
      to?: number | null
      /** `from` and `to` count takes, not the source's own version: the row never says them as "v2" (UAT 2026-12-21 R23). */
      takes?: boolean
      /** The source's decisions since the one taken last, newest first. */
      since: string[]
      decisionsSince: number
      /** The decision taken last before this Update: What changed reads the source's story after it. */
      last?: string | null
      /** The Update's own decision, for Undo. */
      decision?: string | null
      /** The host kept a copy, so Undo can put it back. */
      undo: boolean
      undoing?: boolean
      /** Put back; kept as "Undoing…" until the next read answers (updateSteps.settleUndone). */
      undone?: boolean
      /** Undo refused, in the host's words ("You've worked on it since; Undo is gone"). */
      undoRefused?: string | null
    }
  | { state: 'already'; version?: number | null; takes?: boolean }
  | { state: 'refused'; message: string }

/** One line of What changed: the source's decision in the Decisions story's words. */
export interface ChangeLine { id: string; at: string; text: string }

/** What changed, worded by the shell from the source's story (`/upstream/story?since=`). */
export interface WhatChanged {
  /** Newest first; empty when the story could not be read (the count stands alone then). */
  lines: ChangeLine[]
  /** Link and version records, folded: "N more: version and link records". */
  more: number
  /** None of them added facts or findings. */
  noFacts: boolean
  /** The story could not be read (flag off, or no such route): the count only. */
  countOnly?: boolean
}

/** The What changed fold of an updated row: how to read it, and how to open the source at those decisions. */
export interface PortalsChanges {
  count: number
  read?: () => Promise<WhatChanged>
  /** "Open the research at these": the source, its Decisions panel at this decision. */
  openAt?: (decision: string) => void
  /** "Open the research at these". */
  openLabel: string
}

/** A row an app adds to Made from through its bar (`clan:bar` kind `portal`): Deck Maker's agency look. */
export interface PortalsAppRow {
  id: string
  /** Its short name: "Agency look". */
  label: string
  /** The line under it, in the app's words. */
  title: string
  /** The button's words ("Update"); none when it has nothing to offer. */
  action?: string
  /** What the app says once pressed ("Asked: the next build takes it."). */
  done?: string
}

/** The document this one was made from. */
export interface PortalsSource {
  /** Its document id, for What changed. */
  documentId?: string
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
  /** Its own lock number ("locked v2"), from the host; null when it is not locked or the host cannot say. */
  lockNumber?: number | null
  /** How many of its decisions are new since; null when the host cannot say. */
  decisionsSince?: number | null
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
  /** Each Update-able row's state, by row: `from` for the source, the linked document's id for a link
   *  (features/portals-update-feedback.clan). A row with none is idle. */
  updates?: { source?: RowUpdate | null; linked?: Record<string, RowUpdate> }
  onUndoSource?: () => void
  onUndoLinked?: (id: string) => void
  /** What changed in a source since `last`, worded; absent where the story is not read. */
  readChanges?: (documentId: string, last: string | null | undefined, count: number, noun: string) => Promise<WhatChanged>
  /** Open a source with its Decisions panel at `decision`. */
  onOpenAt?: (path: string, decision: string) => void
  /** Rows the app adds through its bar (`portal` items), and what pressing one does. */
  appRows?: PortalsAppRow[]
  onAppRow?: (id: string) => void
  /** A link the Link list asked for was refused: the host's words, under Link …. */
  linkRefused?: string | null
  /** Now, for "just now" (tests pass a clock). */
  now?: number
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
  /** Shown, but it cannot be pressed now ("Updating…"). */
  disabled?: boolean
  /** Pressing it keeps Portals open: its result is said in the row (Update, Undo, What changed). */
  stays?: boolean
}

export interface PortalsRow {
  key: string
  tool: ToolKey | null
  /** The tool's name above the title ("Research"), or the document's own noun when no tool is known. */
  toolName: string
  title: string
  sub: string
  /** `changed`: the source moved on and this draft can take it; `kept`: it moved on and this locked one keeps what it had;
   *  `updated`: an Update just took it (green). */
  tone?: 'changed' | 'kept' | 'updated'
  /** A line under the sub, for the changed source. */
  note?: string
  /** A refusal, in the host's words, in the row (never a banner). */
  refused?: string
  /** An updated row's What changed fold. */
  changes?: PortalsChanges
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
}

export interface PortalsLink {
  label: string
  hint: string
  disabled: boolean
  run: () => void
  /** The last link asked for was refused: the host's words. */
  refused?: string | null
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

/** "just now", "4 min ago", "13:01". */
export function agoOf(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  const d = new Date(at)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** A refusal in plain words: a locked document says how to take it. */
export function refusedWords(message: string, next?: number | null): string {
  if (/\blocked\b/i.test(message)) return `Locked. Unlock it from ⋯ to take ${next ? `v${next}` : 'the newer version'}.`
  return message.replace(/^Error:\s*/, '').trim() || 'It could not be updated.'
}

const decisionsWord = (n: number) => `${n} decision${n === 1 ? '' : 's'}`

/** The row an Update's state makes of `base` (features/portals-update-feedback.clan), or null when idle. */
function updateRow(
  base: Omit<PortalsRow, 'sub' | 'actions'>,
  u: RowUpdate | null | undefined,
  ctx: {
    held: number | null | undefined
    openActs: PortalsAction[]
    update?: PortalsAction
    undo?: () => void
    changes?: PortalsChanges
    now: number
  },
): PortalsRow | null {
  if (!u) return null
  if (u.state === 'updating') {
    return {
      ...base, tone: 'changed', sub: 'Updating…',
      actions: [...ctx.openActs, ...(ctx.update ? [{ ...ctx.update, label: 'Updating…', disabled: true }] : [])],
    }
  }
  if (u.state === 'already') {
    const v = u.takes ? null : u.version ?? ctx.held
    return { ...base, sub: `Already up to date${v ? ` · v${v}` : ''}`, actions: ctx.openActs }
  }
  if (u.state === 'refused') {
    const next = ctx.held ? ctx.held + 1 : null
    return { ...base, tone: 'changed', sub: 'Changed since', refused: refusedWords(u.message, next), actions: [...ctx.openActs, ...(ctx.update ? [ctx.update] : [])] }
  }
  // Takes are not versions (R23): the source's own version (a brief's lock number, "v1") is what every other place says.
  const to = u.takes ? null : u.to ?? null
  const from = u.takes ? null : u.from ?? null
  return {
    ...base,
    tone: 'updated',
    sub: `Updated${to ? ` to v${to}` : ''} · ${agoOf(u.at, ctx.now)}`,
    note: u.takes
      ? `${decisionsWord(u.decisionsSince)} taken in since ${u.from && u.from > 1 ? 'the last update' : `this was made from it`}. The agents use it from their next run.`
      : `${decisionsWord(u.decisionsSince)} since${from ? ` v${from}` : ' the last one'}. The agents use it from their next run.`,
    refused: u.undoRefused ?? undefined,
    changes: ctx.changes,
    actions: [
      ...ctx.openActs,
      ...(u.undo && u.decision && ctx.undo && !u.undoRefused
        ? [{ label: u.undoing ? 'Undoing…' : 'Undo', said: `Undo the update of ${base.title}`, hint: 'Put back what it held before; refused once it was worked on since', run: ctx.undo, disabled: !!u.undoing, stays: true }]
        : []),
    ],
  }
}

export function portalsOf(p: PortalsInput): Portals {
  const noun = docNoun(p.tool)
  const open = (path?: string) => (path && p.onOpen ? () => p.onOpen!(path) : undefined)
  const openAction = (title: string, path?: string): PortalsAction[] =>
    path && p.onOpen ? [{ label: 'Open', said: `Open ${title}`, run: () => p.onOpen!(path) }] : []

  // ── Made from: the source, then what was linked in later ────────────────
  const madeFrom: PortalsRow[] = []
  const src = p.source
  const now = p.now ?? Date.now()
  const changesOf = (documentId: string | undefined, path: string | undefined, u: RowUpdate | null | undefined, noun: string): PortalsChanges | undefined => {
    if (!u || u.state !== 'updated') return undefined
    const read = documentId && p.readChanges ? () => p.readChanges!(documentId, u.last, u.decisionsSince, noun) : undefined
    return {
      count: u.decisionsSince,
      read,
      openAt: path && p.onOpenAt ? (decision: string) => p.onOpenAt!(path, decision) : undefined,
      openLabel: `Open the ${noun} at these`,
    }
  }
  if (src) {
    const since = src.decisionsSince ? `: ${src.decisionsSince} new decision${src.decisionsSince === 1 ? '' : 's'}` : ''
    const state = src.locked === true ? 'Locked' : src.locked === false ? 'Draft' : null
    const base = { key: `from:${src.path ?? src.title}`, ...nameOf(src.appId), title: src.title, open: open(src.path) }
    const u = p.updates?.source
    const srcNoun = docNoun(toolOfAppId(src.appId)).one
    const busy = updateRow(base, u, {
      held: null,
      openActs: openAction(src.title, src.path),
      update: p.onUpdateSource ? { label: `Update ${noun.this}`, said: `Update ${noun.this} from ${src.title}`, run: p.onUpdateSource, tone: 'update', stays: true } : undefined,
      undo: p.onUndoSource,
      changes: changesOf(src.documentId, src.path, u, srcNoun),
      now,
    })
    if (busy) {
      madeFrom.push(busy)
    } else if (src.changed && !p.locked) {
      madeFrom.push({
        ...base,
        sub: `Changed since ${noun.this} was made${since}`,
        tone: 'changed',
        note: p.onUpdateSource ? 'Updating takes the newer version; your own work here stays.' : undefined,
        actions: [
          ...openAction(src.title, src.path),
          ...(p.onUpdateSource ? [{ label: `Update ${noun.this}`, said: `Update ${noun.this} from ${src.title}`, run: p.onUpdateSource, tone: 'update' as const, stays: true }] : []),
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
    // A brief linked once and locked at v2 read "v1 taken" (UAT 2026-12-11, #39): its own lock number comes first. Takes are
    // never said as a version (UAT 2026-12-21 R23): "updated once", not "v2 taken".
    const ups = (l.taken ?? 1) - 1
    const held = l.kitVersion ? ` · v${l.kitVersion}` : l.lockNumber ? ` · locked v${l.lockNumber}` : ups > 0 ? ` · updated ${ups === 1 ? 'once' : `${ups} times`}` : ''
    const base = { key: `in:${l.id}`, ...nameOf(l.appId, l.noun || 'linked'), title: l.title, open: open(l.path) }
    const update: PortalsAction | undefined = p.onUpdateLinked
      ? { label: 'Update', said: `Update ${l.title}`, hint: 'Take its newer version; your own work here stays', run: () => p.onUpdateLinked!(l.id), tone: 'update', stays: true }
      : undefined
    const u = p.updates?.linked?.[l.id]
    const lNoun = l.noun || docNoun(toolOfAppId(l.appId)).one
    const busy = updateRow(base, u, {
      // The version a refusal offers: a kit's own; a take count is no version (R23).
      held: l.kitVersion ?? null,
      openActs: openAction(l.title, l.path),
      update,
      undo: p.onUndoLinked ? () => p.onUndoLinked!(l.id) : undefined,
      changes: changesOf(l.id, l.path, u, lNoun),
      now,
    })
    if (busy) { madeFrom.push(busy); continue }
    const since = l.changed && l.decisionsSince ? `: ${decisionsWord(l.decisionsSince)} since` : ''
    madeFrom.push({
      ...base,
      sub: `Linked in later${held} · ${l.changed ? `changed since${since}` : 'no change'}`,
      ...(l.changed && !p.locked ? { tone: 'changed' as const } : {}),
      actions: [
        ...(l.changed && update ? [update] : []),
        ...openAction(l.title, l.path),
        ...(p.onUnlink ? [{ label: 'Unlink', said: `Unlink ${l.title}`, hint: 'Let go of it here; what this took from it stays', run: () => p.onUnlink!(l.id) }] : []),
      ],
    })
  }
  // An app's own rows (Deck Maker's agency look), through its bar.
  for (const a of p.appRows ?? []) {
    madeFrom.push({
      key: `app:${a.id}`, tool: null, toolName: a.label, title: `${a.label} changed`,
      sub: a.done || a.title,
      ...(a.done ? {} : { tone: 'changed' as const }),
      actions: a.action && !a.done && p.onAppRow && !p.locked
        ? [{ label: a.action, said: `${a.action}: ${a.label}`, hint: a.title, run: () => p.onAppRow!(a.id), tone: 'update' as const, stays: true }]
        : [],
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
        refused: p.linkRefused ? refusedWords(p.linkRefused) : null,
      }
    : null

  // ── Made into: made from it, and what it is linked into ─────────────────
  const madeIntoDocs = p.madeInto ?? []
  // After an Update here, what was made from this one before it is behind: its own Portals offers it.
  const justUpdated = p.updates?.source?.state === 'updated' || Object.values(p.updates?.linked ?? {}).some(u => u.state === 'updated')
  const madeInto: PortalsRow[] = [
    ...madeIntoDocs.map(d => ({
      key: `into:${d.id}`, ...nameOf(d.appId, d.noun), title: d.title,
      ...(justUpdated
        ? { sub: 'Draft · made before this update. Its own Portals now offers it.', tone: 'changed' as const }
        : { sub: `Made from ${noun.this}` }),
      open: open(d.path), actions: openAction(d.title, d.path),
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
      }
    })

  // ── The button: a changed source says so ───────────────────────────────
  // A row just updated, or saying it is current, is no longer news: the button goes back to plain Portals.
  const settled = (u: RowUpdate | null | undefined) => u?.state === 'updated' || u?.state === 'already'
  const changedSrc = src?.changed && !settled(p.updates?.source) ? nameOf(src.appId).toolName : null
  const changedLink = linked.find(l => l.dir === 'in' && l.changed && !settled(p.updates?.linked?.[l.id]))
  const appRow = (p.appRows ?? []).find(a => !a.done)
  const changedName = changedSrc ?? (changedLink ? nameOf(changedLink.appId, changedLink.noun || 'linked').toolName : appRow ? appRow.label : null)
  const canTake = (!!changedSrc && !!p.onUpdateSource) || (!!changedLink && !!p.onUpdateLinked) || (!!appRow && !!appRow.action && !!p.onAppRow)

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
