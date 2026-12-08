// Person handoff in Production, pure (Handoff.tsx is its band): the banner's words, whether an open writes
// `opened`, and the ⋯ menu's way to ask for the Assign sheet.

import type { HandoffEntry } from '../../projects/server'

/** Where the film's ⋯ menu asks the band to open its Assign sheet. */
export const asked = new EventTarget()

/** The film's ⋯ menu's Assign…: the band opens its sheet. */
export function askAssign(): void {
  asked.dispatchEvent(new Event('assign'))
}

export const idOf = (actor: string) => actor.replace(/^human:/, '')
const nameOf = (actor: string, people?: { id: string; name: string | null }[]) => {
  const id = idOf(actor)
  const listed = people?.find((p) => p.id === id)?.name
  if (listed) return listed.split(/\s+/)[0]
  const u = id.split('@')[0] ?? id
  return u.charAt(0).toUpperCase() + u.slice(1)
}

function ago(iso: string, now: Date): string {
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return ''
  const m = Math.round(Math.max(0, now.getTime() - t) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`
  const d = Math.round(h / 24)
  return `${d} day${d === 1 ? '' : 's'} ago`
}

/** The banner's words, or null when there is no live handoff (never assigned, recalled, completed). */
export function handoffLine(h: HandoffEntry | null, opts: { me?: string | null; people?: { id: string; name: string | null }[]; now?: Date } = {}):
  { text: string; sub: string; mine: boolean } | null {
  if (!h || h.state !== 'assigned') return null
  const names = h.assignees.map((a) => nameOf(a.who, opts.people))
  const text = `Assigned to ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] ?? 'nobody'}`
  const me = opts.me ? `human:${idOf(opts.me)}` : null
  const mine = !!me && h.assignees.some((a) => a.who === me && a.state !== 'copy_made' && a.state !== 'done')
  return { text, sub: `by ${nameOf(h.by, opts.people)} · ${ago(h.at, opts.now ?? new Date())}`, mine }
}

/** Whether this person's open writes `opened`: an assignee of a live handoff who has not opened it in this one. */
export function opensFirst(h: HandoffEntry | null, me: string | null): boolean {
  if (!h || !me || h.state !== 'assigned') return false
  const a = h.assignees.find((x) => x.who === `human:${idOf(me)}`)
  return !!a && !a.opened_at
}

/** How often the band reads the entry again (the host's stream is the shell's; Production polls). */
export const HANDOFF_POLL_MS = 20_000
