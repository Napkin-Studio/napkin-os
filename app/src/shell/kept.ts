// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Small things an app page wants back after a reload: an edit the person had
// not sent yet, a hint they have already seen. The app frame is sandboxed
// without allow-same-origin, so the page's own storage throws; the shell keeps
// them instead, per person and per tool, as it keeps the Booth (booth.ts).
// The page says `clan:keep {key, value}` (value null to drop the key); the
// shell posts `clan:kept {kept}`, every key it holds, on every load of the frame.
// A convenience on this device only: nothing here is the document's record.

/** The page to the shell: keep this string under this key, or drop the key. */
export interface KeepMessage { type: 'clan:keep'; key: string; value: string | null }
/** The shell to the page, on load: everything kept for this person and tool. */
export interface KeptMessage { type: 'clan:kept'; kept: Record<string, string> }

const PREFIX = 'napkin.kept.v1:'
/** A key or a value past these is refused, and the oldest keys go first past MAX_KEYS. */
export const MAX_KEY = 200
export const MAX_VALUE = 20000
export const MAX_KEYS = 40

/** Where one person's kept things for one tool live. */
export const keptKey = (person: string | null | undefined, tool: string | null | undefined): string =>
  `${PREFIX}${(person ?? '').trim().toLowerCase() || '-'}:${(tool ?? '').trim() || '-'}`

/** A `clan:keep` the page posted, or null for anything else or anything too long. */
export function keepFrom(m: unknown): { key: string; value: string | null } | null {
  const v = m as { type?: unknown; key?: unknown; value?: unknown } | null
  if (!v || v.type !== 'clan:keep' || typeof v.key !== 'string' || !v.key || v.key.length > MAX_KEY) return null
  if (v.value === null) return { key: v.key, value: null }
  return typeof v.value === 'string' && v.value.length <= MAX_VALUE ? { key: v.key, value: v.value } : null
}

/** What the page hears on load. */
export const keptMessage = (kept: Record<string, string>): KeptMessage => ({ type: 'clan:kept', kept })

type Store = Pick<Storage, 'getItem' | 'setItem'>

function store(): Store | null {
  try { return typeof window === 'undefined' ? null : window.localStorage } catch { return null }
}

/** Everything kept under this person and tool; nothing when storage refuses or holds something else. */
export function readKept(at: string, s: Store | null = store()): Record<string, string> {
  try {
    const v: unknown = JSON.parse(s?.getItem(at) || '{}')
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    const out: Record<string, string> = {}
    for (const [k, x] of Object.entries(v)) if (typeof x === 'string') out[k] = x
    return out
  } catch { return {} }
}

/** Keep one value, or drop its key on null. The newest MAX_KEYS stay; storage that refuses keeps nothing. */
export function writeKept(at: string, key: string, value: string | null, s: Store | null = store()): void {
  try {
    const kept = readKept(at, s)
    delete kept[key]
    if (value !== null) kept[key] = value
    const keys = Object.keys(kept)
    for (const old of keys.slice(0, Math.max(0, keys.length - MAX_KEYS))) delete kept[old]
    s?.setItem(at, JSON.stringify(kept))
  } catch { /* kept for this visit only, in the page */ }
}
