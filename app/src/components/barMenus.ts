// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// What the OS bar's menus hold (components/Toolbar.tsx), apart so the
// inventory test (tests/barInventory.test.tsx) can read every item with no DOM.

import type { ReactNode } from 'react'
import type { AttachTarget, RelatedView, SpinoffTarget, UpstreamView } from '../host/types'
import { actionsOf, exportsOf, gateOf, modeOf, overflowButtons, portalRowsOf, type BarItem, type BarStatus } from '../shell/appBar'
import { ago, clientName } from '../shell/nui/deskData'
import { LINK_LOCKED, type PortalsInput, type RowUpdate } from '../frame/portalsModel'
import { asToolKey, shortTool } from '../frame/tools'
import type { ToolCardInput } from '../frame/toolCardModel'

/** A tool as the bar names it: its own name, colour and face (its app.home). */
export interface ToolBrand {
  name: string
  colour?: string | null
  font?: string | null
}

/** The document's state as the slot's pill says it. */
export type DocState = Omit<BarStatus, 'kind'>

/** What the bar shows of an open document; absent on the desk. */
export interface DocBar {
  /** The open document's tool: its name in the tool's colour and face. */
  tool?: ToolBrand | null
  title?: string
  /** The state pill: the app's own (`clan:bar` status), else the shell's from the lock. */
  state?: DocState | null
  /** What the app asked the bar to show: its buttons and chips (shell/appBar.ts). */
  bar?: BarItem[]
  /** A button of the app's was pressed: tell the app which. */
  onBarAction?: (id: string) => void
  isTemplate?: boolean
  trusted?: boolean
  validation?: string
  onOpenFile: () => void
  onToggleSidebar: () => void
  sidebarOpen: boolean
  onSave: () => void
  /** Keep a copy on this device for presenting offline. Absent where it makes no sense. */
  onKeepOffline?: () => void
  onExport: (kind: 'html' | 'pdf') => void
  /** Portals › Make from this …: the apps that take this document as a spin-off source (host.spinoffTargets()). */
  targets: SpinoffTarget[]
  onSpinoff: (appId: string) => void
  /** A new document of the same app for the same client (Portals' last row until the plate's card holds it). */
  onStartFresh?: () => void
  /** What it was made from (`GET /upstream`); absent when it was made from nothing the host holds. */
  madeFrom?: MadeFrom | null
  /** Take the newer version of what it was made from (`POST /upstream/update`). Absent on a locked document. */
  onUpdateFromUpstream?: () => void
  /** Edit mode, for every app: its fields become editable, each change a person's pinned decision. */
  editMode?: boolean
  onToggleEdit?: () => void
  /** Client review (OS-layer contract §7.5): only while the document is locked with no part reopened. */
  onClientReview?: () => void
  /** The client has answered this locked version already: the button is quiet ("New client answer"). */
  clientAnswered?: boolean
  /** Client review is on: the bar is tinted and says so; Cancel leaves it. */
  clientMode?: { onCancel: () => void; busy?: boolean }
  loading?: boolean
  /** "Saved", where each change is kept as it is made (SaveStatus); absent on the device. */
  saved?: ReactNode
  /** Share ▾ "Copy link": a link people in the agency open it from (`?open=`); absent where there is no server to open it from. */
  onCopyLink?: () => void
  /** Locked (and nothing reopened): the version a client would see. */
  locked?: boolean
  /** Open another document of the store: the lineage chips' way there. */
  onOpenDocument?: (path: string) => void
  /** Every document made from it (`GET /related`, features/spinoff-and-links.clan); absent until the host answers it. */
  madeInto?: MadeInto[] | null
  /** Documents linked with it (os-layer §5.7, `GET /related`): linked into it, and those it is linked into. */
  linked?: LinkedDoc[]
  /** Portals › Link …: what it could link (`GET /attach-targets`). */
  linkTargets?: AttachTarget[]
  /** The open document's own client (its manifest's), for the Link list's "this client"; null when it has none. */
  client?: { id: string; name: string } | null
  /** Portals is opening: read what it lists again, so a document made since is there. */
  onContinueOpen?: () => void
  /** Link that document into this one (`POST /attach`). */
  onLink?: (documentId: string) => void
  /** Take a linked document's newer version (`POST /upstream/update {document_id}`). */
  onUpdateLinked?: (documentId: string) => void
  /** Let go of a linked document (`POST /attach/detach`). */
  onUnlink?: (documentId: string) => void
  /** Each Update's state, said in its Portals row (features/portals-update-feedback.clan): the source's, and each link's by id. */
  sourceUpdate?: RowUpdate | null
  linkUpdates?: Record<string, RowUpdate>
  /** Undo the Update just taken (`POST /upstream/undo`); absent where the host keeps no copies. */
  onUndoSource?: () => void
  onUndoLinked?: (documentId: string) => void
  /** What changed in a source since the decision taken last, worded (the Decisions story's words). */
  readChanges?: PortalsInput['readChanges']
  /** Open a document with its Decisions panel at a decision. */
  onOpenAt?: (path: string, decision: string) => void
  /** The last link asked for was refused: the host's words, under Link … in Portals. */
  linkRefused?: string | null
  /** Who is in the document: the people, and an agent while one works. */
  crew?: Crew
  /** The tool's key for its icon and face in the bar (brief, research, deck, prod). */
  toolKey?: string | null
  /** Rename it (the name's double-click, and Rename in its menu): `/set-title`. Absent where it cannot be renamed. */
  onRename?: (title: string) => void
  /** "Where it came from": the Decisions drawer, open on its Lineage tab. */
  onLineage: () => void
  /** Its tool's own page for its client (the old trail's last crumb): its other documents, and New. */
  onToolPage?: { label: string; run: () => void } | null
  /** Move it to the Trash (restorable for 30 days), after the bar's confirm. */
  onTrash?: () => void
  /** The plate's card: this client's documents in the tool, New, All, How it works (os-bar-portals). Once it is there,
   *  ⋯ no longer repeats "All <nouns> for <client>" and Portals no longer offers Start fresh. */
  card?: Omit<ToolCardInput, 'tool' | 'onHow'> | null
}

/** The account menu on the person's avatar, at the bar's right (owner, 2026-11-11). */
export interface Account {
  /** The person's name, and their initials on the avatar. */
  name: string
  initials: string
  /** "Strategy lead · TBWA\Dublin": role (when known) and the agency's name. */
  line: string
  onOffline?: () => void
  /** How many offline copies are on this device, when known. */
  offlineCount?: number | null
  /** Open the People page: who can sign in (features/people-admin.clan). Present for an admin only. */
  onPeople?: () => void
}

/** Where the bar is when no document is open but a tool's home is: its icon and its plural ("Briefs"). */
export interface BarPlace { tool: string; label: string }

/** The client chip in the bar: back to the client, or a switcher between clients. */
export interface ClientChip {
  name: string
  mono: string
  look: { cl: string; ink: string }
  onOpen?: () => void
  switcher?: { id: string; name: string; sub?: string }[]
  onSwitch?: (id: string) => void
  /** This client's page is the one on screen. */
  current?: boolean
}

/** The crew in the open document, beside Decisions. */
export interface Crew {
  people: { name: string; initials: string; you?: boolean }[]
  /** What the agent working on it is doing, in words; null when none works. The status dot shows only then. */
  working?: string | null
  /** The agent at work (a role key from the one lookup, agents/engine.ts), drawn as its sphere while `working`. */
  agent?: string | null
  /** The step being worked and all, 1-based (landing/model jobOf), when the run says. */
  progress?: readonly [number, number] | null
  /** The run stopped to ask the person something (a question in the document). It needs them, though nothing blocks the lock. */
  waiting?: boolean
}

/** A document linked with the open one, as Portals lists it. */
export interface LinkedDoc {
  documentId: string
  title: string
  path?: string
  /** Its app, for its tool's name and small plate in Portals. */
  appId?: string | null
  /** `in`: linked into this one (it carries a frozen copy); `out`: this one is linked into it. */
  dir: 'in' | 'out'
  /** It changed since this one took it (`in` only). */
  changed?: boolean
  /** Which version of it this one holds: 1 on link, one more on each update. */
  taken?: number | null
  /** A linked kit's (Brand Clan, Style Pack) own version held: what its page says ("built with v2"), so the chip says it too. */
  kitVersion?: number | null
  /** Its own lock number (the brief's "v2"), null when it is not locked. */
  lockNumber?: number | null
  noun?: string | null
  /** How many of its decisions are newer than the one this took (`in` only). */
  decisionsSince?: number | null
}

/** A document made from the open one (`GET /related`, made_into). */
export interface MadeInto {
  documentId: string
  title: string
  path?: string
  appId?: string | null
  noun?: string | null
}

/** What `GET /related` says, as Portals shows it: links both ways, and every document made from it. */
export function linksOf(view: RelatedView | null): { linked: LinkedDoc[]; madeInto: MadeInto[] } {
  if (!view) return { linked: [], madeInto: [] }
  const linked: LinkedDoc[] = [
    ...view.upstream.filter(u => u.how === 'linked').map(u => ({
      documentId: u.document_id,
      title: u.title || 'a linked document',
      ...(u.path ? { path: u.path } : {}),
      ...(u.app_id ? { appId: u.app_id } : {}),
      dir: 'in' as const,
      changed: u.status === 'changed',
      taken: u.taken ?? null,
      kitVersion: u.kit_version ?? null,
      lockNumber: u.lock_number ?? null,
      noun: u.noun ?? null,
      decisionsSince: u.decisions_since ?? null,
    })),
    ...view.downstream.filter(d => d.how === 'linked_in').map(d => ({
      documentId: d.document_id,
      title: d.title || 'a document',
      ...(d.path ? { path: d.path } : {}),
      ...(d.app_id ? { appId: d.app_id } : {}),
      dir: 'out' as const,
      noun: d.noun ?? null,
    })),
  ]
  const madeInto: MadeInto[] = view.downstream.filter(d => d.how === 'made_into').map(d => ({
    documentId: d.document_id,
    title: d.title || 'a document',
    ...(d.path ? { path: d.path } : {}),
    ...(d.app_id ? { appId: d.app_id } : {}),
    noun: d.noun ?? null,
  }))
  return { linked, madeInto }
}

/** The document this one was made from, as Portals says it. */
export interface MadeFrom {
  /** Its document id, for What changed. */
  documentId?: string
  title: string
  /** Where the shell opens it; absent when the store cannot say. */
  path?: string
  /** Its app, for its tool's name and small plate. */
  appId?: string
  /** Its own lock, when the host says. */
  locked?: boolean
  /** The parent moved on since this was made from it (`GET /upstream` status). */
  changed: boolean
  /** How many of its decisions are new here; null when the host cannot say. */
  decisionsSince?: number | null
}

/** The direct parent of `view`, if the host holds it. */
export function madeFromOf(view: UpstreamView | null): MadeFrom | null {
  const direct = view?.upstream.find(u => u.direct && u.in_store)
  if (!direct) return null
  return {
    documentId: direct.document_id,
    title: direct.title || 'what it was made from',
    ...(direct.path ? { path: direct.path } : {}),
    ...(direct.app_id ? { appId: direct.app_id } : {}),
    ...(direct.locked != null ? { locked: direct.locked } : {}),
    changed: direct.status === 'changed',
    decisionsSince: direct.decisions_since ?? null,
  }
}

/** One thing a bar menu can do. */
export interface MenuItem {
  label: string
  hint?: string
  run: () => void
  /** A rule above this item. */
  apart?: boolean
  /** Pressing it changes it in place (a bar button's confirm step): the menu stays open. */
  stays?: boolean
  /** Shown, but it cannot run yet; the hint says why. */
  disabled?: boolean
  /** The key that does the same anywhere (Feedback: F). */
  key?: string
  /** A group's heading above this item ("Redo", "Other formats"). */
  head?: string
}

/** What the links hook holds: one document's link targets and what is linked now. */
export interface LinksRead { docPath: string; targets: AttachTarget[]; related: RelatedView | null }

/**
 * The next read of a document's links. A read that failed (null: a blip, a
 * token being renewed) keeps what that document listed before rather than
 * saying there is nothing to link; another document starts from nothing.
 */
export function linksRead(prev: LinksRead | null, docPath: string, targets: AttachTarget[] | null, related: RelatedView | null): LinksRead {
  const same = prev?.docPath === docPath ? prev : null
  return { docPath, targets: targets ?? same?.targets ?? [], related: related ?? same?.related ?? null }
}

/**
 * Portals was pressed. Opening it reads what it lists again (another tab or
 * person may have made or finished a document since this one opened);
 * closing it asks nothing.
 */
export function pressPortals(doc: Pick<DocBar, 'onContinueOpen'>, open: boolean, toggle: () => void) {
  if (!open) doc.onContinueOpen?.()
  toggle()
}

/**
 * The open document as Portals reads it (frame/portals.ts): the shell's
 * DocBar in, the frame's plain input out. `openLinkList` opens the Link list
 * where Portals was; Toolbar passes it.
 */
export function portalsInput(doc: DocBar, openLinkList?: () => void): PortalsInput {
  const targets = doc.linkTargets ?? []
  const bar = doc.bar ?? []
  return {
    tool: asToolKey(doc.toolKey),
    locked: !!doc.locked,
    running: !!doc.crew?.working || modeOf(bar)?.mode === 'working',
    gate: gateOf(bar)?.label ?? null,
    source: doc.madeFrom ? { ...doc.madeFrom, appId: doc.madeFrom.appId ?? null } : null,
    linked: (doc.linked ?? []).map(l => ({ id: l.documentId, title: l.title, path: l.path, appId: l.appId ?? null, noun: l.noun ?? null, dir: l.dir, changed: l.changed, taken: l.taken, kitVersion: l.kitVersion, lockNumber: l.lockNumber ?? null, decisionsSince: l.decisionsSince ?? null })),
    madeInto: (doc.madeInto ?? []).map(m => ({ id: m.documentId, title: m.title, path: m.path, appId: m.appId ?? null, noun: m.noun ?? null })),
    targets: doc.targets.map(t => ({ appId: t.app_id, name: t.name, map: t.map ?? null })),
    onOpen: doc.onOpenDocument,
    onUpdateSource: doc.onUpdateFromUpstream,
    onUpdateLinked: doc.onUpdateLinked,
    onUnlink: doc.onUnlink,
    updates: { source: doc.sourceUpdate ?? null, linked: doc.linkUpdates ?? {} },
    onUndoSource: doc.onUndoSource,
    onUndoLinked: doc.onUndoLinked,
    readChanges: doc.readChanges,
    onOpenAt: doc.onOpenAt,
    appRows: portalRowsOf(bar),
    onAppRow: doc.onBarAction,
    linkRefused: doc.linkRefused ?? null,
    onMake: doc.onSpinoff,
    ...(targets.length ? { onLinkList: openLinkList, linkNoun: linkNoun(targets), linkLocked: targets.some(t => t.locked) || !doc.onLink || !openLinkList ? LINK_LOCKED : null } : {}),
    onStartFresh: doc.card ? undefined : doc.onStartFresh,
    onHistory: doc.onLineage,
  }
}

/** "More ▾" in the slot: the rarer actions of an open document, in plain words. */
export function moreItems(doc: DocBar, user?: string | null, onSignOut?: () => void): MenuItem[] {
  return [
    // The app's own buttons past the two the bar has room for, at the top, in the app's order.
    ...overflowButtons(doc.bar ?? []).map(b => ({ label: b.label, hint: b.title || undefined, run: () => doc.onBarAction?.(b.id), ...(b.stays ? { stays: true } : {}) })),
    ...(doc.onToggleEdit && !doc.editMode
      ? [{ label: 'Edit', hint: 'Change it yourself. Every change is kept as yours.', run: doc.onToggleEdit }]
      : []),
    { label: 'Open…', hint: 'Open another .clan file', run: doc.onOpenFile },
    { label: 'Save as…', hint: 'Keep a copy of this file', run: doc.onSave },
    ...(doc.onKeepOffline
      ? [{ label: 'Present offline', hint: 'Keep it on this device, to show with no internet', run: doc.onKeepOffline }]
      : []),
    { label: 'Export', hint: 'Make a PDF of it', run: () => doc.onExport('pdf') },
    { label: 'Where it came from', hint: 'Its app, what it was made from, what it fed', run: doc.onLineage },
    {
      label: doc.sidebarOpen ? 'Hide the file’s details' : 'Show the file’s details',
      run: doc.onToggleSidebar,
      apart: true,
    },
    ...signOutItem(user, onSignOut),
  ]
}

/**
 * ⋯, the document's one menu (features/os-bar-portals.clan; docs/os-frame/BUILD-PLAN.md §2.3): the tool's own actions
 * first, in their groups (Brief's Draft it again and Unlock, Research's Redo), then what the shell does to any
 * document. What moved out of it: Save as… and Export are Share ▾'s (Download a copy, Download PDF), Where it came
 * from is Portals' Full history.
 */
export function docMenuItems(doc: DocBar, startRename?: () => void): MenuItem[] {
  const app: MenuItem[] = actionsOf(doc.bar ?? []).flatMap(g => g.items.map((a, i) => ({
    label: a.label,
    hint: a.title || undefined,
    run: () => doc.onBarAction?.(a.id),
    ...(a.stays ? { stays: true } : {}),
    ...(a.disabled ? { disabled: true } : {}),
    ...(i === 0 && g.group ? { head: g.group } : {}),
  })))
  return [
    ...app,
    ...(doc.onRename && startRename ? [{ label: 'Rename', hint: 'Or double-click the name', run: startRename, apart: app.length > 0 }] : []),
    ...(doc.onToolPage && !doc.card ? [{ label: doc.onToolPage.label, hint: 'Its other documents for this client, and New', run: doc.onToolPage.run }] : []),
    { label: 'Open a file…', hint: 'A .clan, PDF or HTML file', run: doc.onOpenFile },
    {
      label: doc.sidebarOpen ? 'Hide the file details' : 'File details',
      hint: 'Manifest, signature, what uses it',
      run: doc.onToggleSidebar,
    },
    ...(doc.onToggleEdit && !doc.editMode
      ? [{ label: 'Edit', hint: 'What you can change here', run: doc.onToggleEdit }]
      : []),
    ...(doc.onKeepOffline
      ? [{ label: 'Present offline', hint: 'Keeps a copy that works without a connection', run: doc.onKeepOffline }]
      : []),
    ...(doc.onTrash && !doc.isTemplate ? [{ label: 'Move to Trash', hint: 'Restorable for 30 days', run: doc.onTrash, apart: true }] : []),
  ]
}

/**
 * The account menu on the avatar (owner, 2026-11-11): Offline copies, then
 * Feedback (F) and About this beta (a recording build only; owner,
 * 2026-11-13, mock feedback-point-v1), then Sign out, last. The agency pill
 * only goes to the desk.
 */
export function accountItems(account: Account | undefined, user?: string | null, onSignOut?: () => void, onBetaNotice?: () => void, onFeedback?: () => void): MenuItem[] {
  const n = account?.offlineCount
  return [
    ...(account?.onPeople ? [{ label: 'People', hint: 'Who can sign in, by agency', run: account.onPeople }] : []),
    ...(account?.onOffline ? [{ label: 'Offline copies', hint: `${n != null ? `${n} on this device · ` : ''}present without a connection`, run: account.onOffline }] : []),
    ...(onFeedback ? [{ label: 'Feedback', hint: 'Point at what it is about, and tell us', key: 'F', run: onFeedback }] : []),
    ...(onBetaNotice ? [{ label: 'About this beta', hint: 'What this beta records, and why', run: onBetaNotice }] : []),
    ...(user && onSignOut ? [{ label: 'Sign out', hint: `Signed in as ${user}`, run: onSignOut, apart: !!(account?.onOffline || account?.onPeople || onBetaNotice || onFeedback) }] : []),
  ]
}

/**
 * Share ▾ (features/os-bar-portals.clan; owner: "Save · PDF and Share is SAME"): every way the document leaves
 * Napkin, Download PDF first. Download PDF is the tool's own primary export (Brief's Save · PDF), else the shell's
 * Export, which asks the app first (`clan:export-request`) and prints the page if it does not claim it. Then the
 * client copy, the client's answer (Client review, which was the bar's button), a link for the agency, a .clan copy
 * (the old Save as… and Research's "Napkin file (.clan)": both the shell's saveCurrent), the crew (not built yet,
 * and says so), and the tool's other formats.
 *
 * Send the client copy runs the app's own client copy export on a locked document. The client copy hides
 * nothing: Confidential keeps a part from Napkin's systems, never from the client (owner, 2026-11-13).
 */
export function shareItems(doc: Pick<DocBar, 'onCopyLink' | 'onSave' | 'locked' | 'bar' | 'onBarAction' | 'onExport' | 'onClientReview' | 'clientAnswered'>): MenuItem[] {
  const ex = exportsOf(doc.bar ?? [])
  // An app that still sends buttons may offer it on its own button or as a choice in its Export menu.
  const legacyClient = (doc.bar ?? []).find(b => b.kind === 'button' && (b.id === 'client' || b.menu?.some(m => m.id === 'client')))
  const clientId = ex.client?.id ?? (legacyClient ? 'client' : null)
  const pdf: MenuItem = ex.primary && doc.onBarAction
    ? { label: 'Download PDF', hint: ex.primary.title || 'The page as it prints', run: () => doc.onBarAction?.(ex.primary!.id), ...(ex.primary.disabled ? { disabled: true } : {}) }
    : { label: 'Download PDF', hint: 'Make a PDF of it', run: () => doc.onExport('pdf') }
  const send = !doc.locked
    ? { label: 'Send the client copy', hint: 'Lock it first: the client sees the version you lock', run: () => {}, disabled: true }
    : clientId && doc.onBarAction
      ? { label: 'Send the client copy', hint: 'The locked version as a PDF, without the parts marked Internal only', run: () => doc.onBarAction?.(clientId) }
      : { label: 'Send the client copy', hint: 'This tool has no client copy yet', run: () => {}, disabled: true }
  return [
    pdf,
    send,
    ...(doc.onClientReview
      ? [{ label: doc.clientAnswered ? 'Record another client answer' : 'Record the client’s answer', hint: 'What the client said about the locked version', run: doc.onClientReview }]
      : []),
    ...(doc.onCopyLink
      ? [{ label: 'Copy link', hint: 'People in your agency open it in Napkin Studio', run: doc.onCopyLink, apart: true }]
      : []),
    { label: 'Download a copy', hint: 'A .clan to send. It opens in Napkin with everything in it.', run: doc.onSave, ...(doc.onCopyLink ? {} : { apart: true }) },
    { label: 'Invite to the crew', hint: 'Not built yet: the crew needs accounts that can be invited', run: () => {}, disabled: true },
    ...ex.other.map((e, i) => ({ label: e.label, hint: e.title || undefined, run: () => doc.onBarAction?.(e.id), ...(i === 0 ? { head: 'Other formats', apart: true } : {}) })),
  ]
}

/** "More ▾" on the desk: open a file from this computer, and the account. */
export function deskItems(user?: string | null, onSignOut?: () => void, onOpenFile?: () => void): MenuItem[] {
  return [
    ...(onOpenFile ? [{ label: 'Open…', hint: 'Open a .clan file from this computer', run: onOpenFile }] : []),
    ...signOutItem(user, onSignOut),
  ]
}

function signOutItem(user?: string | null, onSignOut?: () => void): MenuItem[] {
  return user && onSignOut ? [{ label: 'Sign out', hint: `Signed in as ${user}`, run: onSignOut, apart: true }] : []
}


/** What the targets are, as the Link list says it: "research", "brief"; "document" when they are of several apps. */
export function linkNoun(targets: Pick<AttachTarget, 'app_name'>[]): string {
  const names = new Set(targets.map(t => shortTool(t.app_name).toLowerCase()))
  return names.size === 1 ? [...names][0] : 'document'
}

/** "research" stays "research"; a brief is "briefs". */
export function plural(noun: string): string {
  return /research$/i.test(noun) ? noun : `${noun}s`
}

/** One document in the Link list. */
export interface LinkRow {
  target: AttachTarget
  /** Its line under the title: "v2 · 3 days ago", or its client's name in a search of other clients. */
  sub: string
  /** `linked`: linked here already (LINKED, no button); `locked`: the open document is locked (Link disabled). */
  state: 'link' | 'linked' | 'locked'
  run: () => void
}

/** A client's documents in the Link list's all-clients view. */
export interface LinkGroup { name: string; here: boolean; rows: LinkRow[] }

/** The Link list, as {@link linkList} lays it out. */
export interface LinkList {
  /** "research", "brief": what the targets are. */
  noun: string
  /** This client's name ("No client" when the open document has none). */
  here: string
  /** Why nothing can be linked now (the open document is locked); null when it can. */
  locked: string | null
  /** This client's documents, newest first. */
  mine: LinkRow[]
  /** Other clients' documents that match the search (empty with no search). */
  others: LinkRow[]
  /** All clients: every document grouped by client, this client first; the search narrows each. */
  groups: LinkGroup[]
}

/** A target's client as the list names it. */
const clientOf = (t: AttachTarget) => (t.client ? clientName(t.client) : 'Unknown client')

/**
 * The Link list (Portals › Link …;
 * features/linked-research-bar.clan): this client's documents newest first; a
 * search that finds any client's by title or client name, each naming its
 * client; and all clients, grouped, this client first. Linked ones say so
 * rather than offer Link again.
 */
export function linkList(
  doc: Pick<DocBar, 'linkTargets' | 'onLink' | 'client'>,
  query = '',
  now = new Date(),
): LinkList {
  const targets = [...(doc.linkTargets ?? [])].sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0))
  const hereId = doc.client?.id ?? null
  const isHere = (t: AttachTarget) => (t.client?.id ?? null) === hereId
  const locked = targets.some(t => t.locked) || !doc.onLink ? LINK_LOCKED : null
  const when = (t: AttachTarget) => [t.version ? `v${t.version}` : '', ago(t.updated_at, now)].filter(Boolean).join(' · ')
  const row = (t: AttachTarget, sub: string): LinkRow => ({
    target: t,
    sub,
    state: t.attached ? 'linked' : locked ? 'locked' : 'link',
    run: () => { if (!t.attached && !locked) doc.onLink?.(t.document_id) },
  })
  const q = query.trim().toLowerCase()
  const hit = (t: AttachTarget) => !q || t.title.toLowerCase().includes(q) || clientOf(t).toLowerCase().includes(q)
  const here = doc.client ? clientName(doc.client) : 'No client'

  const byClient = new Map<string, LinkGroup>()
  for (const t of targets.filter(hit)) {
    const mine = isHere(t)
    const key = mine ? '' : t.client?.id ?? '~'
    const g = byClient.get(key) ?? { name: mine ? here : clientOf(t), here: mine, rows: [] }
    g.rows.push(row(t, when(t)))
    byClient.set(key, g)
  }
  const groups = [...byClient.entries()]
    .sort(([a, ga], [b, gb]) => (a === '' ? -1 : b === '' ? 1 : a === '~' ? 1 : b === '~' ? -1 : ga.name.localeCompare(gb.name)))
    .map(([, g]) => g)

  return {
    noun: linkNoun(targets),
    here,
    locked,
    mine: targets.filter(isHere).map(t => row(t, when(t))),
    others: q ? targets.filter(t => !isHere(t) && hit(t)).map(t => row(t, clientOf(t))) : [],
    groups,
  }
}
