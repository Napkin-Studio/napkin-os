// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// What a person has seen, kept on the server per person (GET and POST /api/me/tours;
// docs/contracts/os-layer.md §14) so it follows them across browsers.

import type { Seen, SeenKey, SeenState, SeenStore } from './types'

const OFF: Seen = { on: false, existing: true, seen: {} }
const STATES: readonly string[] = ['offered', 'skipped', 'done']
const RANK: Record<SeenState, number> = { offered: 0, skipped: 1, done: 2 }

/** The server's answer as a Seen; anything else means tours are off here. */
export function parseSeen(body: unknown): Seen {
  const b = body as { on?: unknown; existing?: unknown; seen?: unknown } | null
  if (!b || b.on !== true) return OFF
  const seen: Record<string, SeenState> = {}
  if (b.seen && typeof b.seen === 'object') {
    for (const [k, v] of Object.entries(b.seen as Record<string, unknown>)) if (typeof v === 'string' && STATES.includes(v)) seen[k] = v as SeenState
  }
  return { on: true, existing: b.existing !== false, seen }
}

/** A state never goes down: done, then skipped, then offered. */
export const higher = (a: SeenState | undefined, b: SeenState): SeenState => (a && RANK[a] > RANK[b] ? a : b)

type Fetch = (url: string, init?: RequestInit) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

/** The store at the server. A 404 (flag off), any other failure or a network error is on:false; mark never throws. */
export function serverSeenStore(url = '/api/me/tours', fetcher: Fetch = (u, i) => fetch(u, i)): SeenStore {
  return {
    async read() {
      try {
        const r = await fetcher(url, { credentials: 'same-origin' })
        if (!r.ok) return OFF
        return parseSeen(await r.json())
      } catch { return OFF }
    },
    async mark(key: SeenKey, state: SeenState) {
      try {
        await fetcher(url, {
          method: 'POST', credentials: 'same-origin',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key, state }),
        })
      } catch { /* never throws: a tour not remembered is offered once more */ }
    },
  }
}

/** For tests and for a screen with no server. */
export function memorySeenStore(start: Partial<Seen> = {}): SeenStore & { marks: { key: SeenKey; state: SeenState }[]; current(): Seen } {
  let cur: Seen = { on: start.on ?? true, existing: start.existing ?? false, seen: { ...(start.seen ?? {}) } }
  const marks: { key: SeenKey; state: SeenState }[] = []
  return {
    marks,
    current: () => cur,
    read: async () => cur,
    mark: async (key, state) => {
      marks.push({ key, state })
      cur = { ...cur, seen: { ...cur.seen, [key]: higher(cur.seen[key], state) } }
    },
  }
}
