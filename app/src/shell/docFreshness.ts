// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// What the open document shows of other documents goes stale when they change
// elsewhere: the link chip, the update notice, and its own name once its app
// renames it (features/spinoff-and-links). The library listing the shell
// already reads every 5 s says when any document changed and what each is
// called now. With push, an event filter takes over from the stamp (eventTouches). Pure: no host, no React.

import type { LibraryItem, RelatedView, UpstreamView } from '../host'

/** Changes whenever a document other than `docPath` changes: what makes the open one read its links again. */
export function othersStamp(items: readonly LibraryItem[] | null | undefined, docPath: string): string {
  return (items ?? [])
    .filter(i => i.path !== docPath)
    .map(i => `${i.path}@${i.updated_at}`)
    .sort()
    .join('|')
}

/**
 * With push (features/catalog-push) the side reads follow events instead of `othersStamp`: what the open document
 * shows of others can change only when one of these changes. `linked` are the paths of what it was made from and
 * what was made from it (`/related`, `/upstream`); `unnamed` says some of them came without a path, or they were not
 * read yet, so an event cannot be told apart from them; `accepts` are the apps it may link (`attach.accepts`).
 */
export interface SideReadScope {
  docPath: string
  linked: readonly string[]
  unnamed: boolean
  accepts: readonly string[]
  items: readonly LibraryItem[] | null | undefined
}

/** The paths the open document's upstream and downstream views name, and whether any of them is named by id alone. */
export function linkedOf(related: RelatedView | null | undefined, upstream: UpstreamView | null | undefined): { linked: string[]; unnamed: boolean } {
  // Not read yet: nothing is known, so every event counts.
  if (!related || !upstream) return { linked: [], unnamed: true }
  const entries = [...related.upstream, ...related.downstream, ...upstream.upstream]
  const byId = new Map<string, string>()
  let unnamed = false
  for (const e of entries) {
    if (e.path) byId.set(e.document_id, e.path)
    else unnamed = true
  }
  // What it carries is named by id; it is the same document as an upstream entry with a path, or unknown.
  if (upstream.carried && !byId.has(upstream.carried.document_id)) unnamed = true
  return { linked: [...new Set(byId.values())], unnamed }
}

/**
 * Whether an event naming `docs` (`clan-library-changed`) is one the open document's side reads must read again for:
 * it names the open document, a document it was made from or that was made from it, or a document of an app it may
 * link. Where the shell cannot tell, it reads again rather than miss one: no list of documents, a linked document
 * known by id alone or not read yet (upstream and downstream are not all known client-side), or a document the
 * library listing does not have (new, or the listing is behind) so its app is unknown.
 */
export function eventTouches(docs: readonly string[] | null | undefined, scope: SideReadScope): boolean {
  if (!Array.isArray(docs)) return true
  const items = new Map((scope.items ?? []).map(i => [i.path, i]))
  return docs.some(d => {
    if (d === scope.docPath) return true
    if (scope.unnamed || scope.linked.includes(d)) return true
    const item = items.get(d)
    if (!item) return true
    return !!item.app_id && scope.accepts.includes(item.app_id)
  })
}

/** The open document's name as the library has it now (its app may have renamed it since it opened), or null. */
export function listedTitle(items: readonly LibraryItem[] | null | undefined, docPath: string): string | null {
  const t = (items ?? []).find(i => i.path === docPath)?.title
  return t && t.trim() ? t : null
}

/** When the open document last changed, as the library has it now, or null. */
export function listedUpdated(items: readonly LibraryItem[] | null | undefined, docPath: string): string | null {
  const t = (items ?? []).find(i => i.path === docPath)?.updated_at
  return t && t.trim() ? t : null
}

/** The later of the last change this tab saw kept and the document's own updated_at. */
export function lastSaved(local: Date | null, updatedAt?: string | null): Date | null {
  const t = updatedAt ? Date.parse(updatedAt) : NaN
  const stored = Number.isFinite(t) ? new Date(t) : null
  if (!local) return stored
  if (!stored) return local
  return stored.getTime() > local.getTime() ? stored : local
}

/** "saved just now", "saved 37m ago", "saved 3h ago", "saved 2d ago"; "saved" when the time is not known. */
export function savedWords(at: Date | null, now: number): string {
  if (!at) return 'saved'
  const mins = Math.max(0, Math.floor((now - at.getTime()) / 60_000))
  if (mins < 1) return 'saved just now'
  if (mins < 60) return `saved ${mins}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `saved ${hours}h ago`
  return `saved ${Math.floor(hours / 24)}d ago`
}
