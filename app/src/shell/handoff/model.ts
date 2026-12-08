// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Person handoff, the floor (docs/analysis/multi-user-sync/04-handoff-design.md): what
// the shell says about `shared/handoff.yaml`, pure. The banner ("Assigned to Keith ·
// by Sam · 2 days ago"), the sender's status ("Keith: opened · Aoife: copy made →"),
// whether this person's open writes `opened`, the Assign picker's rows (the role
// label is display only: nothing here decides anything by it), and the desk's
// "Assigned to me". No permission checks anywhere: anyone may take any step.

import type { HandoffSummary, LibraryItem } from '../../host/types'

export type HandoffState = 'assigned' | 'recalled' | 'completed'
export type AssigneeState = 'pending' | 'opened' | 'copy_made' | 'done'

export interface Copy { doc: string; at: string; who?: string }

export interface Assignee {
  who: string
  state: AssigneeState
  opened_at: string | null
  done_at?: string
  copies: Copy[]
}

/** `shared/handoff.yaml`, as `GET /d/{doc}/handoff` gives it. */
export interface Handoff {
  v: number
  enforce: string
  state: HandoffState
  by: string
  at: string
  note?: string
  assignees: Assignee[]
  also_copied?: Copy[]
  decision?: string
}

/** One person the Assign picker offers (`GET /people`): the agency's active people. */
export interface RosterPerson { id: string; name: string | null; role: string | null }

export interface Roster {
  /** The server keeps a list of people (false: anonymous, only the person themself). */
  roster: boolean
  me: string
  people: RosterPerson[]
}

/** How long a completed handoff still shows "Handed off · done" (display only). */
export const DONE_SHOWN_MS = 2 * 24 * 60 * 60 * 1000

/** `human:keith@wk` → `keith@wk`. */
export const idOf = (actor: string): string => actor.replace(/^human:/, '')

/** `keith@wk` → `human:keith@wk`. */
export const actorOf = (id: string): string => (id.startsWith('human:') ? id : `human:${id}`)

/** A person's name as people read it: the roster's, else the sign-in name's first part, capitalised. */
export function nameOf(actor: string, roster?: Roster | null): string {
  const id = idOf(actor)
  const listed = roster?.people.find(p => p.id === id)?.name
  if (listed) return listed.split(/\s+/)[0]
  const user = id.split('@')[0] ?? id
  return user ? user.charAt(0).toUpperCase() + user.slice(1) : 'Someone'
}

/** "Keith", "Keith and Aoife", "Keith, Aoife and Sam". */
export function namesOf(actors: readonly string[], roster?: Roster | null): string {
  const n = actors.map(a => nameOf(a, roster))
  if (n.length <= 1) return n[0] ?? 'nobody'
  return `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`
}

/** "just now", "4m ago", "2 hours ago", "2 days ago". */
export function agoOf(iso: string, now = new Date()): string {
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return ''
  const s = Math.max(0, (now.getTime() - t) / 1000)
  if (s < 60) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`
  const d = Math.round(h / 24)
  return `${d} day${d === 1 ? '' : 's'} ago`
}

export interface Banner {
  /** `live`: assigned; `done`: completed lately (display only). */
  kind: 'live' | 'done'
  /** "Assigned to Keith", "Handed off · done". */
  text: string
  /** "by Sam · 2 days ago". */
  sub: string
  /** The note, when one was left. */
  note: string | null
  /** "Keith is no longer on the roster", one line per such person. */
  gone: string[]
  /** This person is one of the assignees and has not finished: Done is offered. */
  mine: boolean
}

/** What the document's banner says, or null when there is nothing to say (never assigned, recalled, done long ago). */
export function bannerOf(h: Handoff | null | undefined, opts: { roster?: Roster | null; me?: string | null; now?: Date } = {}): Banner | null {
  if (!h || h.state === 'recalled') return null
  const now = opts.now ?? new Date()
  const sub = `by ${nameOf(h.by, opts.roster)} · ${agoOf(h.at, now)}`
  if (h.state === 'completed') {
    const at = new Date(h.at).getTime()
    if (Number.isNaN(at) || now.getTime() - at > DONE_SHOWN_MS) return null
    return { kind: 'done', text: 'Handed off · done', sub, note: null, gone: [], mine: false }
  }
  const me = opts.me ? actorOf(opts.me) : null
  const listed = opts.roster?.roster ? new Set(opts.roster.people.map(p => actorOf(p.id))) : null
  const gone = listed ? h.assignees.filter(a => !listed.has(a.who)).map(a => `${nameOf(a.who, opts.roster)} is no longer on the roster`) : []
  const mine = !!me && h.assignees.some(a => a.who === me && a.state !== 'copy_made' && a.state !== 'done')
  return {
    kind: 'live',
    text: `Assigned to ${namesOf(h.assignees.map(a => a.who), opts.roster)}`,
    sub,
    note: h.note?.trim() || null,
    gone,
    mine,
  }
}

const STATE_WORDS: Record<AssigneeState, string> = {
  pending: 'not opened yet',
  opened: 'opened',
  copy_made: 'copy made',
  done: 'done',
}

export interface StatusCopy { doc: string; title: string }

export interface StatusRow {
  key: string
  /** "Keith". */
  name: string
  /** "opened", "copy made", "also copied", "made before recall". */
  words: string
  /** Each copy, to open. */
  copies: StatusCopy[]
}

/** The sender's status: each assignee and where they are, then copies made by anyone else. */
export function statusRows(h: Handoff, titles: Record<string, string> = {}, roster?: Roster | null): StatusRow[] {
  const copy = (c: Copy): StatusCopy => ({ doc: c.doc, title: titles[c.doc] ?? 'the copy' })
  const recalled = h.state === 'recalled'
  const rows: StatusRow[] = h.assignees.map(a => ({
    key: `a:${a.who}`,
    name: nameOf(a.who, roster),
    words: recalled && a.copies.length ? 'copy made before recall' : STATE_WORDS[a.state],
    copies: a.copies.map(copy),
  }))
  for (const c of h.also_copied ?? []) {
    rows.push({
      key: `c:${c.doc}`,
      name: nameOf(c.who ?? '', roster),
      words: recalled ? 'copy made before recall' : 'also copied',
      copies: [copy(c)],
    })
  }
  return rows
}

/** "Keith: opened · Aoife: copy made →": the status in one line. */
export function statusLine(rows: readonly StatusRow[]): string {
  return rows.map(r => `${r.name}: ${r.words}${r.copies.length ? ' →' : ''}`).join(' · ')
}

/**
 * Whether this person's open of the document should be posted as `opened`: they are an assignee of a live
 * handoff who has not opened it in this handoff. The host decides again (once per person per handoff, serialised);
 * this only saves a request for everyone else.
 */
export function shouldMarkOpened(h: Handoff | null | undefined, me: string | null | undefined): boolean {
  if (!h || !me || h.state !== 'assigned') return false
  const a = h.assignees.find(x => x.who === actorOf(me))
  return !!a && !a.opened_at
}

export interface PickerRow {
  id: string
  name: string
  /** The role label, shown grey beside the name: display only. */
  role: string | null
  chosen: boolean
  /** "you". */
  you: boolean
}

/** The Assign picker's rows: the roster's active people (the host lists only those), by name, with their role label. */
export function pickerRows(roster: Roster | null | undefined, chosen: readonly string[]): PickerRow[] {
  const picked = new Set(chosen.map(idOf))
  return (roster?.people ?? [])
    .map(p => ({ id: p.id, name: p.name || nameOf(p.id), role: p.role || null, chosen: picked.has(p.id), you: p.id === roster?.me }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

// ── The desk: Assigned to me ─────────────────────────────────────────────────

export interface AssignedRow {
  path: string
  title: string
  /** "Client · from Sam · 2 days ago". */
  sub: string
  /** "New" (not opened yet) or "Opened". */
  state: string
  fresh: boolean
}

/** What is assigned to this person (`name@agency`) and not finished by them yet, newest first. */
export function assignedToMe(items: readonly LibraryItem[], me: string | null | undefined, now = new Date(), max = 5): AssignedRow[] {
  if (!me) return []
  const actor = actorOf(me)
  const out: { at: string; row: AssignedRow }[] = []
  for (const i of items) {
    const h: HandoffSummary | undefined = i.handoff
    if (!h || h.state !== 'assigned') continue
    const mine = h.assignees?.find(a => a.who === actor) ?? (h.to.includes(actor) ? { who: actor, state: 'pending' as const } : null)
    if (!mine || mine.state === 'copy_made' || mine.state === 'done') continue
    const client = i.client?.name ?? 'No client'
    const by = h.by === actor ? 'from you' : `from ${nameOf(h.by)}`
    out.push({
      at: h.at,
      row: {
        path: i.path,
        title: i.title || 'Untitled',
        sub: `${client} · ${by} · ${agoOf(h.at, now)}`,
        state: mine.state === 'pending' ? 'New' : 'Opened',
        fresh: mine.state === 'pending',
      },
    })
  }
  return out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, max).map(x => x.row)
}
