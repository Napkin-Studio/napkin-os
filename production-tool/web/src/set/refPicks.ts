// Which linked pictures go to the Producer, as the person picked them in "What the Set agent will send" (UAT 2026-12-21
// R27: at most 4 go, the one left out was the most relevant, and it could not be swapped in). Kept per set in this
// browser (localStorage), not in the document: it is how this person asks, not part of the set.
//
// A pick is a tick or an untick. Ticked pictures go first, then the rest in reading order (refs.ts), never an unticked
// one, at most SET_REFS_MAX. So ticking a picture that is left out swaps it in for the last one that goes by default,
// and a picture linked later goes when there is room, as before any pick.

import { useSyncExternalStore } from 'react'
import { SET_REFS_MAX, type RefPicks, type SetRefChoice } from './refs'

export type { RefPicks }

const KEY = (setId: string) => `napkin:set-ref-picks:${setId}`
const subs = new Set<() => void>()
const cache = new Map<string, RefPicks | undefined>()
const ids = (x: unknown): string[] => (Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : [])

function read(setId: string): RefPicks | undefined {
  if (cache.has(setId)) return cache.get(setId)
  let v: RefPicks | undefined
  try {
    const raw = globalThis.localStorage?.getItem(KEY(setId))
    const parsed = raw ? JSON.parse(raw) as { on?: unknown; off?: unknown } : undefined
    v = parsed && typeof parsed === 'object' ? { on: ids(parsed.on), off: ids(parsed.off) } : undefined
  } catch { v = undefined }
  cache.set(setId, v)
  return v
}

/** The person's picks for a set, or undefined (none: the first 4 in reading order go). */
export const refPicks = (setId: string): RefPicks | undefined => read(setId)

/** Tick or untick one linked picture. `choices` is the list as shown (refsToSend). Ticking one that is left out when
 *  SET_REFS_MAX ticked pictures already go is refused (the row says to untick one first): false. */
export function pickRef(setId: string, choices: readonly SetRefChoice[], id: string, on: boolean): boolean {
  const was = read(setId) ?? { on: [], off: [] }
  if (on && !choices.find((c) => c.id === id)?.on) {
    const tickedGoing = choices.filter((c) => c.on && was.on.includes(c.id)).length
    if (tickedGoing >= SET_REFS_MAX) return false
  }
  const next: RefPicks = on
    ? { on: [...was.on.filter((x) => x !== id), id], off: was.off.filter((x) => x !== id) }
    : { on: was.on.filter((x) => x !== id), off: [...was.off.filter((x) => x !== id), id] }
  cache.set(setId, next)
  try { globalThis.localStorage?.setItem(KEY(setId), JSON.stringify(next)) } catch { /* private mode: this page only */ }
  for (const f of subs) f()
  return true
}

/** For tests: forget every pick. */
export function resetRefPicks(): void {
  cache.clear()
  try {
    const ls = globalThis.localStorage
    if (ls) for (let i = ls.length - 1; i >= 0; i--) { const k = ls.key(i); if (k?.startsWith('napkin:set-ref-picks:')) ls.removeItem(k) }
  } catch { /* none */ }
  for (const f of subs) f()
}

const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f) } }
/** The picks for a set, re-read when the person changes them. */
export const useRefPicks = (setId: string): RefPicks | undefined => useSyncExternalStore(subscribe, () => read(setId), () => undefined)
