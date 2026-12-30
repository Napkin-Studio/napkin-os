// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Where a person's agency stands on its monthly AI allowance (features/spend-caps.clan):
// GET /api/allowance says "none" | "ok" | "near" | "reached", never money. The shell
// shows a notice for "near" and "reached" only. Anonymous mode, a server without the
// route, or any failure: no notice.

export type Standing = 'none' | 'ok' | 'near' | 'reached'

import { readWallet, type Wallet } from './credits'

/** `credits`: the person's own wallet, when their seat has one (features/nap-credits.clan). */
export interface Allowance { allowance: Standing; ask?: string; credits?: Wallet }

/** How often the studio asks again (ms). */
export const ALLOWANCE_EVERY_MS = 5 * 60 * 1000

/** Asked for when a start was refused at the cap (host/http.ts), so the notice turns clear at once. */
export const ALLOWANCE_EVENT = 'napkin:allowance-refresh'

/** What a reply is worth: a known standing with who to ask, or null. */
export function readAllowance(body: unknown): Allowance | null {
  const b = body as { allowance?: unknown; ask?: unknown; credits?: unknown } | null
  if (!b || (b.allowance !== 'none' && b.allowance !== 'ok' && b.allowance !== 'near' && b.allowance !== 'reached')) return null
  const credits = readWallet(b.credits)
  return { allowance: b.allowance, ...(typeof b.ask === 'string' && b.ask ? { ask: b.ask } : {}), ...(credits ? { credits } : {}) }
}

/** The notice's words, or null when there is nothing to say. */
export function allowanceNotice(a: Allowance | null): { tone: 'near' | 'reached'; text: string } | null {
  if (!a) return null
  // A seat with credits is held to them alone: the agency's cap says nothing to it. Low credits show
  // on the credits button; only running out gets the notice.
  if (a.credits) {
    if (a.credits.out && !a.credits.exempt) {
      return { tone: 'reached', text: 'You’re out of credits. Nothing new can start; work already running will finish. Recharge from the credits button at the top.' }
    }
    return null
  }
  if (a.allowance === 'near') return { tone: 'near', text: 'Your agency has used most of this month’s AI allowance.' }
  if (a.allowance === 'reached') {
    return {
      tone: 'reached',
      text: `Your agency has used this month’s AI allowance. Nothing new can start; work already running will finish. To get more, ask ${a.ask || 'your Napkin admin'}.`,
    }
  }
  return null
}

const DISMISSED = 'napkin.allowance.near.dismissed'

/** Whether the person closed the "nearly used up" notice in this session. */
export function nearDismissed(): boolean {
  try { return sessionStorage.getItem(DISMISSED) === '1' } catch { return false }
}

export function dismissNear(): void {
  try { sessionStorage.setItem(DISMISSED, '1') } catch { /* no storage: it comes back next read */ }
}
