// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Where a person's agency stands on its monthly AI allowance (features/spend-caps.clan):
// GET /api/allowance says "none" | "ok" | "near" | "reached", never money. The shell
// shows a notice for "near" and "reached" only. Anonymous mode, a server without the
// route, or any failure: no notice.

export type Standing = 'none' | 'ok' | 'near' | 'reached'

export interface Allowance { allowance: Standing; ask?: string }

/** How often the studio asks again (ms). */
export const ALLOWANCE_EVERY_MS = 5 * 60 * 1000

/** Asked for when a start was refused at the cap (host/http.ts), so the notice turns clear at once. */
export const ALLOWANCE_EVENT = 'napkin:allowance-refresh'

/** What a reply is worth: a known standing with who to ask, or null. */
export function readAllowance(body: unknown): Allowance | null {
  const b = body as { allowance?: unknown; ask?: unknown } | null
  if (!b || (b.allowance !== 'none' && b.allowance !== 'ok' && b.allowance !== 'near' && b.allowance !== 'reached')) return null
  return { allowance: b.allowance, ...(typeof b.ask === 'string' && b.ask ? { ask: b.ask } : {}) }
}

/** The notice's words, or null when there is nothing to say. */
export function allowanceNotice(a: Allowance | null): { tone: 'near' | 'reached'; text: string } | null {
  if (!a) return null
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
