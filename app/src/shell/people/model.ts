// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The People page's rules, pure (features/people-admin.clan): who may open it,
// how an agency is recognised from what is typed, the sign-in name made from a
// name and an agency, a new agency's look, and the page's own look (Napkin's,
// whatever agency is signed in). The server (crates/napkin-web/src/people.rs)
// decides; these say the same thing on the page as someone types.

import {
  NAPKIN_COLOURS, agencyCss, canonicalAgencyId, coloursOf, paletteOf, pillOf, surfaceCss,
  type AgencyColours,
} from '../agency/palette'
import type { AgencyAdminRow } from './agencies/model'

/** Who may open the People page: napkin-web's PEOPLE_ADMINS (tests/peopleAdmin.test.ts keeps them the same). */
export const PEOPLE_ADMINS: readonly string[] = ['engineer@napkin']

/** Whether the signed-in person may manage people. The server refuses everyone else with 403 regardless. */
export function isPeopleAdmin(user: string | null | undefined): boolean {
  return !!user && PEOPLE_ADMINS.includes(user.trim().toLowerCase())
}

/** The account menu's People entry: for an admin only; undefined hides it. */
export function peopleEntryFor(user: string | null | undefined, open: () => void): (() => void) | undefined {
  return isPeopleAdmin(user) ? open : undefined
}

/** A person as the server lists them. */
export interface PersonRow {
  id: string
  name?: string
  agency: string
  admin: boolean
  added_by: string
  added_at: string
  removed_at?: string
  /** A blank-password sign-in is still open for them (password servers). */
  claimable?: boolean
  claimed_at?: string
  /** The admin who closed the claim by hand. */
  claim_closed_by?: string
  /** Where the welcome and password links go (features/welcome-invites.clan). */
  email?: string
  /** When an admin turned their sign-in off. */
  disabled_at?: string
  /** When the last welcome email went out. */
  welcome_sent_at?: string
  /** Why the last email to them failed. */
  mail_error?: string
  /** The server's word for where they stand. */
  status?: PersonStatus
}

/** The status column's values, as napkin-web's PersonRec::status gives them. */
export type PersonStatus = 'active' | 'waiting for first sign-in' | 'disabled' | 'no email' | 'email failed' | 'removed'

/** How the status column reads, and its colour. */
export function statusLabel(s: PersonStatus | undefined): { text: string; tone: 'ok' | 'wait' | 'off' | 'warn' } | null {
  switch (s) {
    case 'active': return { text: 'Active', tone: 'ok' }
    case 'waiting for first sign-in': return { text: 'Waiting for first sign-in', tone: 'wait' }
    case 'disabled': return { text: 'Disabled', tone: 'off' }
    case 'no email': return { text: 'No email', tone: 'warn' }
    case 'email failed': return { text: 'Email failed', tone: 'warn' }
    default: return null
  }
}

/** One line of a person's activity (napkin-web's change log). */
export interface ActivityLine {
  at: string
  by: string
  what: string
  kind?: string
  error?: string
  from?: string | null
  to?: string | null
}

/** "2026-12-10 14:02 · email sent (welcome) · by engineer@napkin". */
export function activityText(a: ActivityLine): string {
  const when = a.at.replace('T', ' ').slice(0, 16)
  const what = a.what === 'email sent' || a.what === 'email failed'
    ? `${a.what}${a.kind ? ` (${a.kind})` : ''}${a.error ? `: ${a.error}` : ''}`
    : a.what === 'email changed' ? `email changed to ${a.to ?? '(none)'}` : a.what
  return `${when} · ${what} · by ${a.by}`
}

/** An agency as the server lists it (agencies/model.ts AgencyAdminRow): in code or basic, with how many people are in it. */
export type AgencyRow = AgencyAdminRow

/** The agency id `text` means: an id, a name or an alias (any case), of the listed agencies or the look registry. */
export function recogniseAgency(text: string, agencies: readonly AgencyRow[]): string | null {
  const t = text.trim().toLowerCase()
  if (!t) return null
  const hit = agencies.find(a => a.id === t || a.name.toLowerCase() === t || a.aliases.some(x => x.toLowerCase() === t))
  return hit?.id ?? canonicalAgencyId(t)
}

/** An agency id made from a name, as the server makes it: lower case, `+` and `&` read as "and", only letters and digits. */
export function agencySlug(name: string): string {
  return name.trim().toLowerCase().replace(/[+&]/g, 'and').replace(/[^a-z0-9]/g, '').slice(0, 40)
}

/** The user part made from a person's name: their first name, lower case. */
export function firstNameUser(name: string): string {
  return (name.trim().split(/\s+/)[0] ?? '').toLowerCase().replace(/[^a-z0-9._-]/g, '')
}

/** The sign-in name made from a name and an agency id: `firstname@agency`. */
export function signInNameOf(name: string, agencyId: string | null): string {
  return `${firstNameUser(name) || 'name'}@${agencyId || 'agency'}`
}

/** What typing `name@agency` in the sign-in name sets the Agency field to: the agency's name when known, else what was typed. */
export function agencyFieldFromSignInName(typed: string, agencies: readonly AgencyRow[]): string | null {
  const at = typed.indexOf('@')
  if (at < 0) return null
  const part = typed.slice(at + 1).trim()
  if (!part) return null
  const id = recogniseAgency(part, agencies)
  if (!id) return part
  return agencies.find(a => a.id === id)?.name ?? coloursOf(id)?.name ?? part
}

/** The colours an agency id wears on the page: the listed ones, else the look registry's. */
export function agencyColours(id: string, agencies: readonly AgencyRow[]): AgencyColours | null {
  return coloursOf(id) ?? (() => {
    const a = agencies.find(x => x.id === id)
    return a?.kind === 'basic' ? { name: a.name, base: a.base, accent: a.accent } : null
  })()
}

/** A new agency's look from its name and two colours; every other token is derived as for any agency (paletteOf). */
export function newAgencyLook(name: string, base: string, accent: string): AgencyColours {
  return { name: name.trim() || 'New agency', base: base.toUpperCase(), accent: accent.toUpperCase() }
}

/** The pill an agency's look draws (its ground, ink and rim), for the recognised-agency card. */
export function pillStyle(c: AgencyColours): { background: string; color: string; boxShadow?: string } {
  const p = pillOf(c)
  return { background: p.bg, color: p.ink, ...(p.line ? { boxShadow: `inset 0 0 0 1.5px ${p.line}` } : {}) }
}

/** The page's selector: its look applies inside it alone. */
export const PAGE_CLASS = 'pa-page'

/**
 * The page's own look: Napkin's palette (base #515BFF, accent #C8CBFF) through
 * the same code as any agency (surfaceCss, paletteOf), scoped to the page, so
 * it is never the signed-in agency's look (owner, 2026-11-12).
 */
export function napkinPageCss(selector = `.${PAGE_CLASS}`): string {
  const scope = (css: string) => css
    .replaceAll(":root, :root[data-theme='light']", selector)
    .replaceAll(":root[data-theme='dark']", `:root[data-theme='dark'] ${selector}`)
  return `${scope(surfaceCss(NAPKIN_COLOURS))}\n${scope(agencyCss(paletteOf(NAPKIN_COLOURS)))}`
}

/** The claim as the People page says it: "Claim open", "Claimed 2026-12-06", or nothing. */
export function claimLine(p: PersonRow): string | null {
  if (p.claimable) return 'Claim open'
  if (p.claimed_at) return `Claimed ${p.claimed_at.slice(0, 10)}`
  return null
}

/** "2026-10-05 · roster", "just now · by engineer@napkin". */
export function addedLine(p: PersonRow, justNow = false): string {
  if (justNow) return `just now · by ${p.added_by}`
  const day = p.added_at.slice(0, 10)
  return `${day} · ${p.added_by === 'roster' ? 'roster' : `by ${p.added_by}`}`
}

/** The people a search finds: by name, sign-in name or agency (its id or name). */
export function findPeople(people: readonly PersonRow[], q: string, agencies: readonly AgencyRow[]): PersonRow[] {
  const t = q.trim().toLowerCase()
  const live = people.filter(p => !p.removed_at)
  if (!t) return live
  return live.filter(p => {
    const ag = agencies.find(a => a.id === p.agency)?.name.toLowerCase() ?? ''
    return (p.name ?? '').toLowerCase().includes(t) || p.id.includes(t) || p.agency.includes(t) || ag.includes(t)
  })
}

// ── AI spend (features/spend-caps.clan; napkin-web usage.rs) ──────────────────

/** One agency's month, as GET /api/admin/usage gives it. */
export interface SpendAgency {
  agency: string
  spent_usd: number
  cap_usd?: number | null
  topup_usd: number
  /** The agency has a cap of its own (not the default). */
  own_cap: boolean
  /** What it may spend this month: its cap plus this month's top-ups; none when uncapped. */
  limit_usd?: number | null
  allowance: 'none' | 'ok' | 'near' | 'reached'
  /** Napkin: never capped. */
  exempt: boolean
  people: [string, number][]
  tasks: [string, number][]
  jobs: number
}

/** One change to a cap or a top-up (`agency` "*" is the default cap). */
export interface SpendChange {
  at: string
  by: string
  agency: string
  what: { cap_usd?: number | null; default_cap_usd?: number | null; topup_usd?: number; month?: string }
}

/** The whole answer. */
export interface Spend {
  month: string
  current: string
  /** Newest first. */
  months: string[]
  default_cap_usd: number | null
  near: number
  agencies: SpendAgency[]
  changes: SpendChange[]
}

/** Dollars with two decimals: "$12.50". */
export function dollars(n: number): string {
  return `$${n.toFixed(2)}`
}

/** An amount typed in a box ("25", "$25", "12.5") as dollars, or null when it is not a number of at least `min`. */
export function parseDollars(text: string, min = 0): number | null {
  const t = text.trim().replace(/^\$/, '').replace(/,/g, '')
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null
  const n = Number(t)
  return Number.isFinite(n) && n >= min ? n : null
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** "2026-12" as "December 2026". */
export function monthLabel(m: string): string {
  const [y, mo] = m.split('-')
  const name = MONTHS[Number(mo) - 1]
  return name ? `${name} ${y}` : m
}

/** The tool a task belongs to, in words a person knows. */
export function toolName(task: string): string {
  switch (task) {
    case 'build_deck': return 'Deck'
    case 'run_ideation': return 'Ideation'
    case 'draft_brief': case 'regenerate_field': case 'fix_parts': return 'Brief'
    case 'start_campaign': case 'compose_report': case 'answer_question': return 'Research'
    default: return task
  }
}

/** Spend per tool: tasks that share a tool added together, biggest first. */
export function spendByTool(tasks: readonly [string, number][]): [string, number][] {
  const by = new Map<string, number>()
  for (const [t, usd] of tasks) by.set(toolName(t), (by.get(toolName(t)) ?? 0) + usd)
  return [...by].sort((a, b) => b[1] - a[1])
}

/** The status word for an agency's row, and its tone. */
export function spendStatus(a: SpendAgency): { text: string; tone: 'ok' | 'wait' | 'off' | 'warn' } {
  if (a.exempt) return { text: 'Napkin: never capped', tone: 'off' }
  switch (a.allowance) {
    case 'ok': return { text: 'OK', tone: 'ok' }
    case 'near': return { text: 'Nearly used up', tone: 'wait' }
    case 'reached': return { text: 'Used up', tone: 'warn' }
    default: return { text: 'No cap', tone: 'off' }
  }
}

/** How much of the limit is spent, as a whole percent (not capped at 100); null with no limit. */
export function spendPercent(a: SpendAgency): number | null {
  if (a.exempt || a.limit_usd == null) return null
  if (a.limit_usd <= 0) return a.spent_usd > 0 || a.allowance === 'reached' ? 100 : 0
  return Math.round((a.spent_usd / a.limit_usd) * 100)
}

/** The limit column: "$50.00", "$50.00 + $10.00 top-up", "No limit", "Never capped". */
export function limitText(a: SpendAgency): string {
  if (a.exempt) return 'Never capped'
  if (a.limit_usd == null) return 'No limit'
  return a.topup_usd > 0 && a.cap_usd != null ? `${dollars(a.cap_usd)} + ${dollars(a.topup_usd)} top-up` : dollars(a.limit_usd)
}

/** A change as a plain sentence: "Set Acme's own cap to $50.00". `nameOf` gives an agency's shown name. */
export function changeText(c: SpendChange, nameOf: (agency: string) => string): string {
  const w = c.what
  if (c.agency === '*' || w.default_cap_usd !== undefined) {
    return w.default_cap_usd == null ? 'Removed the cap every agency has' : `Set the cap every agency has to ${dollars(w.default_cap_usd)} a month`
  }
  const who = nameOf(c.agency)
  if (w.topup_usd !== undefined) return `Topped up ${who} by ${dollars(w.topup_usd)}${w.month ? ` for ${monthLabel(w.month)}` : ''}`
  return w.cap_usd == null ? `${who} goes back to the default cap` : `Set ${who}'s own cap to ${dollars(w.cap_usd)} a month`
}

/** "2026-12-10 14:02". */
export function changeWhen(at: string): string {
  return at.replace('T', ' ').slice(0, 16)
}
