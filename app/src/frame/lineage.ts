// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Where a document came from and what was made from it, from the host's own answers (`GET /upstream`,
// `GET /related`, os-layer §5.7), as Portals takes them (features/os-bar-portals.clan). For a tool that is not a
// shell frame: the Production Tool opens its film's library document for a token and asks these two itself.
// The shell maps the same answers through components/barMenus.ts (linksOf, madeFromOf) into its DocBar.
//
// Pure, and the host's types are stated here by shape, so the frame folder imports nothing outside it.

import type { PortalsLinked, PortalsMade, PortalsSource } from './portalsModel'

type Status = 'current' | 'changed' | 'not_compared' | 'unknown'

/** One entry of `GET /upstream` (host/types.ts UpstreamEntry), the fields read here. */
export interface UpstreamEntryLike {
  document_id: string
  direct: boolean
  in_store: boolean
  title?: string | null
  app_id?: string | null
  path?: string | null
  locked?: boolean | null
  status: Status
  decisions_since?: number | null
}

/** One document of `GET /related` (host/types.ts RelatedDoc), the fields read here. */
export interface RelatedDocLike {
  document_id: string
  title?: string | null
  app_id?: string | null
  path?: string | null
  how: 'made_from' | 'linked' | 'made_into' | 'linked_in'
  noun?: string | null
  taken?: number | null
  kit_version?: number | null
  lock_number?: number | null
  status?: Status | null
}

/** The document it was made from: the direct parent the host holds, or null. */
export function sourceOf(view: { upstream: UpstreamEntryLike[] } | null | undefined): PortalsSource | null {
  const direct = view?.upstream.find(u => u.direct && u.in_store)
  if (!direct) return null
  return {
    title: direct.title || 'what it was made from',
    ...(direct.path ? { path: direct.path } : {}),
    appId: direct.app_id ?? null,
    changed: direct.status === 'changed',
    decisionsSince: direct.decisions_since ?? null,
    locked: direct.locked ?? null,
  }
}

/** What was linked with it (both ways) and every document made from it. */
export function relatedOf(view: { upstream: RelatedDocLike[]; downstream: RelatedDocLike[] } | null | undefined): { linked: PortalsLinked[]; madeInto: PortalsMade[] } {
  if (!view) return { linked: [], madeInto: [] }
  const base = (d: RelatedDocLike, fallback: string) => ({
    id: d.document_id,
    title: d.title || fallback,
    ...(d.path ? { path: d.path } : {}),
    appId: d.app_id ?? null,
    noun: d.noun ?? null,
  })
  return {
    linked: [
      ...view.upstream.filter(u => u.how === 'linked').map(u => ({
        ...base(u, 'a linked document'), dir: 'in' as const, changed: u.status === 'changed', taken: u.taken ?? null, kitVersion: u.kit_version ?? null, lockNumber: u.lock_number ?? null,
      })),
      ...view.downstream.filter(d => d.how === 'linked_in').map(d => ({ ...base(d, 'a document'), dir: 'out' as const })),
    ],
    madeInto: view.downstream.filter(d => d.how === 'made_into').map(d => base(d, 'a document')),
  }
}
