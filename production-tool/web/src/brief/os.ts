// Reading Brief Maker briefs from Napkin OS (features/brief-node.clan). The Production Tool runs at
// /production on the OS's own origin and session, so it reads the shell API directly:
// - GET /api/session: the tenant;
// - GET /api/t/{tenant}/library?app=<app id>: the agency's briefs, research or Ideation boards (the link picker,
//   features/pt-from-napkin-any.clan); `&client=<id>` for one client's;
// - GET /api/t/{tenant}/d/{doc}/data: one brief's data, title and the sha256 of its shared/data.yaml
//   (napkin-web api.rs document_data), the same hash an OS link keeps.
// Nothing here writes to the OS: Production never writes a brief back (non-goal).
//
// Outside the OS (the tool's own dev server, the local relay) there is no shell API: `available()`
// says false and Start from a brief is not offered.

import { BRIEF_APP_ID } from './spine'
import { RESEARCH_APP_ID } from './research'
import { IDEATION_APP_ID } from './routes'

/** What Assets › From Napkin lists (features/pt-from-napkin-any.clan): a brief, a research or an Ideation board. */
export type NapkinKind = 'brief' | 'research' | 'board'
export const KIND_APP: Readonly<Record<NapkinKind, string>> = { brief: BRIEF_APP_ID, research: RESEARCH_APP_ID, board: IDEATION_APP_ID }

/** One brief the person could link. */
export interface OsBriefItem {
  /** The OS document id (library path, doc-…). */
  documentId: string
  title: string
  updatedAt: string
  client?: { id?: string; name: string }
}

/** One brief as it stands now in the OS. */
export interface OsBriefRead {
  documentId: string
  title: string
  appId: string | null
  /** sha256 of its shared/data.yaml: a different hash later means the brief changed. */
  dataSha256: string
  /** The brief's version as Brief Maker says it ("v2"): its approvals count, at least 1. */
  version: number
  data: unknown
}

/** Where briefs come from; tests and the dev server give their own. */
export interface BriefSource {
  available(): Promise<boolean>
  /** The library's documents of one kind (briefs when not said): one client's when `clientId` is given, else every
   *  client's the agency has. */
  list(kind?: NapkinKind, clientId?: string): Promise<OsBriefItem[]>
  read(documentId: string): Promise<OsBriefRead>
  /** Every file attached to a brief or a research, with its words (features/producer-reads-all.clan). */
  materials?(documentId: string): Promise<OsMaterials>
  /** One of them as itself: a PDF or a picture. */
  materialFile?(documentId: string, id: string): Promise<Blob>
  /** Where the shell opens it (Open in Brief Maker). */
  openUrl(documentId: string): string
}

/** A file attached to a brief (napkin-host ops::materials). text: its words, with its page or its sheet and row. */
export interface OsMaterial { id: string; name: string; caption?: string; role?: string; /** sha256:<hex> of its bytes, as the brief stored it (features/producer-whole-brief.clan). */ sha256?: string; media_type: string; text?: string; truncated?: boolean; pages?: number; viewed: boolean }
export interface OsMaterials { asked: string[]; materials: OsMaterial[] }

type Fetch = (input: string, init?: RequestInit) => Promise<Response>

export class BriefReadError extends Error {}

/** The shell API of the OS this page is served from (`base`: '' on the same origin). */
export function osBriefSource(base = '', fetcher: Fetch = (i, init) => fetch(i, init)): BriefSource {
  let tenant: Promise<string | null> | null = null
  const getJson = async (path: string): Promise<unknown> => {
    const r = await fetcher(`${base}${path}`, { credentials: 'same-origin', headers: { accept: 'application/json' } })
    if (!r.ok) throw new BriefReadError(r.status === 404 ? 'That brief is no longer in Napkin.' : `Napkin answered ${r.status}.`)
    return r.json()
  }
  const who = () => {
    tenant ??= getJson('/api/session')
      .then((s) => (s && typeof s === 'object' && typeof (s as { tenant?: unknown }).tenant === 'string' ? (s as { tenant: string }).tenant : null))
      .catch(() => null)
    return tenant
  }
  const need = async () => {
    const t = await who()
    if (!t) throw new BriefReadError('Briefs are read from Napkin, and this page is not signed in to it.')
    return encodeURIComponent(t)
  }
  return {
    async available() {
      return (await who()) !== null
    },
    async list(kind = 'brief', clientId) {
      const t = await need()
      const app = KIND_APP[kind]
      const v = (await getJson(`/api/t/${t}/library?app=${encodeURIComponent(app)}${clientId ? `&client=${encodeURIComponent(clientId)}` : ''}`)) as { items?: { path: string; app_id?: string | null; title: string; updated_at: string; client?: { id?: string; name: string } | null }[] }
      return (v.items ?? [])
        .filter((i) => !i.app_id || i.app_id === app)
        .map((i) => ({ documentId: i.path, title: i.title, updatedAt: i.updated_at, ...(i.client ? { client: i.client } : {}) }))
    },
    async read(documentId) {
      const t = await need()
      const v = (await getJson(`/api/t/${t}/d/${encodeURIComponent(documentId)}/data`)) as { path?: string; title?: string; app_id?: string | null; data_sha256?: string; version?: number; data?: unknown }
      if (!v.data_sha256 || !/^sha256:[0-9a-f]{64}$/.test(v.data_sha256)) throw new BriefReadError('Napkin sent the brief without its version.')
      // A Research node is read the same way (Check for a newer version, features/pt-upstream-node-open.clan), and an Ideation
      // board for its greenlit campaigns (features/pt-from-napkin-any.clan).
      if (v.app_id && !Object.values(KIND_APP).includes(v.app_id)) throw new BriefReadError('That document is not a brief, a research or an Ideation board.')
      return { documentId: v.path ?? documentId, title: (v.title ?? '').trim() || (v.app_id === RESEARCH_APP_ID ? 'Research' : v.app_id === IDEATION_APP_ID ? 'Ideation board' : 'Brief'), appId: v.app_id ?? null, dataSha256: v.data_sha256, version: typeof v.version === 'number' && v.version >= 1 ? Math.floor(v.version) : 1, data: v.data }
    },
    async materials(documentId) {
      const v = (await getJson(`/api/t/${await need()}/d/${encodeURIComponent(documentId)}/materials`)) as Partial<OsMaterials>
      return { asked: v.asked ?? [], materials: v.materials ?? [] }
    },
    async materialFile(documentId, id) {
      const r = await fetcher(`${base}/api/t/${await need()}/d/${encodeURIComponent(documentId)}/materials/${encodeURIComponent(id)}/file`, { credentials: 'same-origin' })
      if (!r.ok) throw new BriefReadError(`Napkin answered ${r.status}.`)
      return r.blob()
    },
    openUrl(documentId) {
      return `${base}/?open=${encodeURIComponent(documentId)}`
    },
  }
}

/** The briefs this page reads: Napkin's (the OS), or in dev a stand-in (window.__briefSource) for the paired
 *  screenshots on a local stack. Assets › From Napkin and the brief a page arrives with read the same one. */
let OS: BriefSource | null = null
export function pageBriefSource(): BriefSource {
  const dev = import.meta.env.DEV ? (globalThis as unknown as { __briefSource?: BriefSource }).__briefSource : undefined
  // One source for the page: callers put it in effects' dependencies.
  return dev ?? (OS ??= osBriefSource())
}
