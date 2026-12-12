// Where the film came from and what was made from it, for Portals (features/os-bar-portals.clan; owner 2026-12-04:
// "What do you mean Production can't tell where it comes from? Can we build that?"). The film is a library
// document, and this page runs on the OS's own origin and session, so it opens that document the way the shell
// opens any (GET /api/t/{tenant}/d/{doc}: a token, no side effect) and asks the host the shell's two questions on
// the token (GET /s/{token}/upstream, GET /s/{token}/related). No new route. Outside the OS (the tool's own dev
// server, the local relay alone) there is no shell API, and this answers null.

import { relatedOf, sourceOf, type RelatedDocLike, type UpstreamEntryLike } from '@napkin/app/frame/lineage'
import type { PortalsLinked, PortalsMade, PortalsSource } from '@napkin/app/frame/portalsModel'

type Fetch = (input: string, init?: RequestInit) => Promise<Response>

export interface FilmLineage {
  source: PortalsSource | null
  linked: PortalsLinked[]
  madeInto: PortalsMade[]
  /** Where each document upstream that Napkin holds opens: its document id (a spun-off node's source.document_id, the
   *  parent's manifest id, which the OS cannot open) to its library path (features/pt-upstream-node-open.clan). */
  paths: Record<string, string>
}

async function json(fetcher: Fetch, url: string, init?: RequestInit): Promise<unknown> {
  const r = await fetcher(url, { ...init, headers: { accept: 'application/json' } })
  if (!r.ok) throw new Error(`${url}: ${r.status}`)
  return r.json()
}

/** The film's lineage, or null where Napkin cannot say (not signed in, not in the library, no shell). */
export async function readLineage(docId: string, opts: { base?: string; fetcher?: Fetch; origin?: string } = {}): Promise<FilmLineage | null> {
  const base = opts.base ?? ''
  const fetcher: Fetch = opts.fetcher ?? ((i, init) => fetch(i, init))
  try {
    const session = (await json(fetcher, `${base}/api/session`, { credentials: 'same-origin' })) as { tenant?: unknown }
    if (typeof session.tenant !== 'string') return null
    const open = (await json(fetcher, `${base}/api/t/${encodeURIComponent(session.tenant)}/d/${encodeURIComponent(docId)}`, { credentials: 'same-origin' })) as { token?: unknown; sandbox_origin?: unknown }
    if (typeof open.token !== 'string' || !open.token) return null
    // The token is the authority on /s/, not the cookie (napkin-web sandbox.rs), as for the shell's frames.
    const at = `${typeof open.sandbox_origin === 'string' && open.sandbox_origin ? open.sandbox_origin : (opts.origin ?? `${location.origin}${base}`)}/s/${open.token}`
    const [up, rel] = await Promise.all([
      json(fetcher, `${at}/upstream`).catch(() => null) as Promise<{ upstream?: UpstreamEntryLike[] } | null>,
      json(fetcher, `${at}/related`).catch(() => null) as Promise<{ upstream?: RelatedDocLike[]; downstream?: RelatedDocLike[] } | null>,
    ])
    const { linked, madeInto } = relatedOf(rel ? { upstream: rel.upstream ?? [], downstream: rel.downstream ?? [] } : null)
    const paths: Record<string, string> = {}
    for (const u of up?.upstream ?? []) if (u.in_store && u.path) paths[u.document_id] = u.path
    return { source: sourceOf(up?.upstream ? { upstream: up.upstream } : null), linked, madeInto, paths }
  } catch {
    return null
  }
}
