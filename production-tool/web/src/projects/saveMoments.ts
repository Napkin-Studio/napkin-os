// Save moments besides the minute tick (session.ts). A Final is what a deck made from this project reads: marking one
// and leaving at once (to the deck, in the OS) left the library copy without it, so the deck never offered
// "Update from Production" (UAT 5-tool run, track A, 2026-11-26).
import type { ProductionDocument } from '../contracts/types'

/** A marked, unmarked or changed Final is posted this long after it changes. */
export const FINAL_SAVE_MS = 1_500

/** The project's Finals as one string, the same whatever order their keys came in. */
export function finalsKey(d: Pick<ProductionDocument, 'finals'>): string {
  const sorted = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sorted)
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.keys(v as Record<string, unknown>).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])]))
    }
    return v
  }
  const f = d.finals ?? {}
  return JSON.stringify(Object.keys(f).length ? sorted(f) : {})
}

/** One pending save, run at the earliest moment any caller asked for: a later, longer ask never pushes it back. */
export function soonTimer(save: () => void): ((ms: number) => void) & { cancel: () => boolean } {
  let timer: ReturnType<typeof setTimeout> | null = null
  let due = 0
  const soon = (ms: number) => {
    const at = Date.now() + ms
    if (timer && due <= at) return
    if (timer) clearTimeout(timer)
    due = at
    timer = setTimeout(() => { timer = null; save() }, ms)
  }
  return Object.assign(soon, {
    cancel: () => {
      if (!timer) return false
      clearTimeout(timer)
      timer = null
      return true
    },
  })
}

/** A hidden page posts at most this often (switching tabs back and forth never makes a post each time). UAT #38, #53. */
export const HIDDEN_SAVE_GAP_MS = 10_000

/** The save a hidden or closing page makes (UAT 2026-12-12, #38 and #53: a node added seconds before the tab closed, and the
 *  Storyboard node Plan shots made, were never on the server): `save` runs only when the tab's edit count moved since the
 *  last one (or since it was made), and not again within `gapMs`. */
export function hiddenSave(o: { edits: () => number; save: () => Promise<void>; gapMs?: number; now?: () => number }): () => Promise<void> {
  const now = o.now ?? Date.now
  let at = -Infinity
  let seen = o.edits() // nothing changed yet: nothing to post
  return async () => {
    const edits = o.edits()
    if (edits === seen || now() - at < (o.gapMs ?? HIDDEN_SAVE_GAP_MS)) return
    at = now()
    seen = edits
    await o.save()
  }
}
