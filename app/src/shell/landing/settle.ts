// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Jobs that end after their page closed (features/new-ui-shell). A page polls
// its own middleware jobs and the host applies each change it brings back; once
// the person leaves the document nobody polls, and the answer never lands. The
// library listing names each document's unsettled jobs (`LibraryItem.jobs`),
// and on every read the landing's watcher polls them through the host
// (`Host.settleJob`, the page's own `job_status` path). The host applies a
// change once: a second poll, the page's or this one, is `already applied`.
// The document open in the shell is left to its own page: it polls its jobs
// and reloads what they wrote, and a watcher racing it would leave the page's
// poll with `already applied` and nothing to redraw from.

//
// With push (features/catalog-push) the landing keeps its 5 s poll while any job is unsettled (push.ts
// somethingRuns), so this still asks on every read: only Production says when a job settled
// (`napkin-job-settled`, production.rs), and middleware jobs still have to be asked.

import type { Host, HostEvents, LibraryItem } from '../../host'
import { PRODUCTION_APP_ID } from './tools'

export type SettleHost = Pick<Host, 'settleJob'>

/** A job's poll failed this many times in a row: leave it alone until a reload. */
export const GIVE_UP_AFTER = 3

/** A job polled for longer than this is polled at `SLOW_POLL_MS`, not on every read. */
export const SLOW_AFTER_MS = 60_000
/** How often a slow job is polled: one polled for over a minute, or waiting on a person. */
export const SLOW_POLL_MS = 30_000

/** The job's last answer said it waits on a person (`job_status` → `data.job.state`). */
const waitsOnAPerson = (reply: unknown): boolean =>
  (reply as { data?: { job?: { state?: unknown } } } | null)?.data?.job?.state === 'needs_input'

/**
 * A watcher's memory: what is being polled now, how often each job's poll
 * failed, and when each job is next due. `settle(items)` polls every unsettled
 * job that is due and not already in flight, and resolves when all have
 * answered. With a document open in this tab it polls nothing: that page polls
 * its own jobs, and another document's job is its own page's, in another tab
 * maybe (UAT RT3: a tab on one deck polled the tender a second tab was
 * building). On the desk it leaves out documents open in another tab of this
 * browser (`openElsewhere`). A job is due on every read (about 5 s) for its first minute; after
 * that, or once its answer says it waits on a person (`needs_input`), every
 * `SLOW_POLL_MS`. `open` is the document open in the shell, whose jobs its page
 * polls; they are skipped. Without `settleJob` on the host it does nothing.
 * `now` is the clock (tests pass their own).
 */
export function makeSettler(host: SettleHost, now: () => number = Date.now, openElsewhere: () => ReadonlySet<string> = openInOtherTabs) {
  const inFlight = new Set<string>()
  const failed = new Map<string, number>()
  const firstPolled = new Map<string, number>()
  const nextAt = new Map<string, number>()
  const settle = async (items: LibraryItem[], open?: string | null): Promise<void> => {
    const poll = host.settleJob
    if (!poll || open) return
    const todo: Promise<void>[] = []
    const elsewhere = openElsewhere()
    for (const item of items) {
      if (elsewhere.has(item.path)) continue
      for (const job of item.jobs ?? []) {
        const key = `${item.path}\u0000${job}`
        if (inFlight.has(key) || (failed.get(key) ?? 0) >= GIVE_UP_AFTER) continue
        const t = now()
        if (t < (nextAt.get(key) ?? 0)) continue
        if (!firstPolled.has(key)) firstPolled.set(key, t)
        inFlight.add(key)
        todo.push(
          poll.call(host, item.path, job).then(
            reply => {
              failed.delete(key)
              const slow = waitsOnAPerson(reply) || t - (firstPolled.get(key) ?? t) > SLOW_AFTER_MS
              if (slow) nextAt.set(key, t + SLOW_POLL_MS)
              else nextAt.delete(key)
            },
            () => { failed.set(key, (failed.get(key) ?? 0) + 1) },
          ).finally(() => { inFlight.delete(key) }),
        )
      }
    }
    await Promise.all(todo)
  }
  return { settle, inFlight, failed, nextAt }
}

/**
 * Whether a `napkin-job-settled` event is a reason to read the listing again: it names a Production project the
 * listing has, or one it does not know yet. It never stands in for the poll of a middleware job.
 */
export function settledRefreshes(items: readonly LibraryItem[] | null | undefined, event: HostEvents['napkin-job-settled']): boolean {
  const item = (items ?? []).find(i => i.path === event?.doc)
  return !item || item.app_id === PRODUCTION_APP_ID
}

// ── Which documents this browser's other tabs have open (UAT RT3) ──
// Each tab writes `napkin:open-doc:<tab>` = {path, at} while a document is open in it, and refreshes it on every
// landing read; an entry older than `OPEN_FRESH_MS` is a tab that closed without saying so.
const OPEN_KEY = 'napkin:open-doc:'
export const OPEN_FRESH_MS = 120_000
const TAB = Math.random().toString(36).slice(2, 10)
const store = (): Storage | null => { try { return typeof localStorage === 'undefined' ? null : localStorage } catch { return null } }

/** Say which document this tab has open (null: none), so the desk in another tab leaves its jobs to its page. */
export function markOpen(path: string | null, now: number = Date.now(), tab: string = TAB, ls: Storage | null = store()): void {
  if (!ls) return
  try {
    if (path) ls.setItem(OPEN_KEY + tab, JSON.stringify({ path, at: now }))
    else ls.removeItem(OPEN_KEY + tab)
  } catch { /* storage full or refused: the settler polls as before */ }
}

/** The documents open in this browser's other tabs, as they last said. */
export function openInOtherTabs(now: number = Date.now(), tab: string = TAB, ls: Storage | null = store()): ReadonlySet<string> {
  const out = new Set<string>()
  if (!ls) return out
  try {
    for (let i = 0; i < ls.length; i++) {
      const k = ls.key(i)
      if (!k || !k.startsWith(OPEN_KEY) || k === OPEN_KEY + tab) continue
      const v = JSON.parse(ls.getItem(k) ?? 'null') as { path?: unknown; at?: unknown } | null
      if (v && typeof v.path === 'string' && typeof v.at === 'number' && now - v.at < OPEN_FRESH_MS) out.add(v.path)
    }
  } catch { /* unreadable: nothing is known open elsewhere */ }
  return out
}
