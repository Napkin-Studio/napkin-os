// The person's projects in the library of Napkin OS (features/production-in-library.clan): each project is a
// library document of the app ie.napkin.production, and its id here is the library's document id. Napkin OS's
// own routes (docs/contracts/production-clan-app.md), under the origin's /api, with the session cookie:
//   GET    /session                        the tenant, and media_base (where pictures are, lib/media.ts)
//   GET    /t/{t}/library                  the documents; this keeps the Production ones
//   POST   /t/{t}/documents                a new project: {app_id, title} answers the open view (`path` is its id)
//   GET    /t/{t}/d/{doc}/download         the newest .clan bytes, with their ETag (the version) and X-Saved-At
//   PUT    /t/{t}/d/{doc}/save             a save; If-Match is the version this copy is based on, 409 + `latest` when not
//   DELETE /t/{t}/d/{doc}                  to the Trash, restorable for 30 days
// A version is "sha256:<hex>" on the wire; here (ServerMark.etag) it is the bare hex, the sha256 of the bytes.
// And the relay, which only keeps the pictures, through napkin-web's own route for the document:
//   POST /t/{t}/d/{doc}/production/uploads   "do you have this picture?" (in/<sha256>), and the place to put it
// Only with the real relay and host: the in-browser mock keeps nothing on a server.

import type { DocAsset, InputMime, SavedProject, UploadResponse } from '../contracts/types'
import { RelayError } from '../relay'
import { accessOf, type Access } from '../relay/access'
import { mediaUrls, setMediaBase, setWorkspace } from '../lib/media'

/** Someone saved the project (from another browser or tab) since this one last saved or opened it. */
/** `shared/handoff.yaml` as the host gives it (person handoff, the floor). */
export interface HandoffEntry {
  state: 'assigned' | 'recalled' | 'completed'
  by: string
  at: string
  note?: string
  assignees: { who: string; state: 'pending' | 'opened' | 'copy_made' | 'done'; opened_at: string | null; copies: { doc: string; at: string }[] }[]
  decision?: string
}

export class SaveConflict extends Error {
  /** The version now on the host (bare hex), when it said. */
  readonly latest?: string
  /** Who saved that version, by display name, and when (RFC 3339), when the host said. */
  readonly by?: string
  readonly at?: string
  constructor(message: string, latest?: string, by?: string, at?: string) {
    super(message)
    this.latest = latest
    this.by = by
    this.at = at
  }
}

/** What POST /uploads takes; a picture of another type can only travel in an Export. */
export const SENDABLE: readonly InputMime[] = ['image/png', 'image/jpeg', 'image/webp', 'video/mp4']

/** The largest file POST /uploads takes (contracts/relay-api.schema.json, UploadRequest.bytes maximum: 32 MiB). A larger
 *  one is never asked about: the relay refuses the question itself (UAT 2026-11-30: "Invalid UploadRequest: bytes:
 *  42815609 is greater than the maximum of 33554432", a 48-sheet's file at full size, and no save landed again). */
export const UPLOAD_MAX_BYTES = 33_554_432

export const APP_ID = 'ie.napkin.production'
const bare = (v: string) => v.replace(/^W\//, '').replace(/"/g, '').replace(/^sha256:/, '')
const wire = (hex: string) => `"sha256:${hex}"`

export interface Opened {
  bytes: Uint8Array
  etag: string
  savedAt: string
}

export interface ServerSession { tenant: string; media_base: string | null }

export class ProjectServer {
  private readonly host: string
  private readonly signedIn_: () => boolean
  private readonly fetchFn: typeof fetch
  private session_: Promise<ServerSession> | null = null
  /** Told when an answer says this person cannot use the tool (relay/access.ts), as HttpRelay does. */
  onUnauthorised?: (why: Access) => void

  /** `host`: where Napkin OS's /api is (default the page's origin). No token: who is asking is the session cookie. */
  constructor(opts: { host?: string; signedIn: () => boolean; fetchFn?: typeof fetch; onUnauthorised?: (why: Access) => void }) {
    this.onUnauthorised = opts.onUnauthorised
    this.host = (opts.host ?? '/api').replace(/\/+$/, '')
    this.signedIn_ = opts.signedIn
    this.fetchFn = opts.fetchFn ?? ((...a) => fetch(...a))
  }

  get signedIn(): boolean {
    return this.signedIn_()
  }

  private async req(base: string, method: string, path: string, init: { body?: BodyInit; headers?: Record<string, string> } = {}): Promise<Response> {
    if (!this.signedIn) throw new RelayError({ code: 'unauthorised', message: 'Sign in through Napkin Studio.', retryable: false }, 401)
    let res: Response
    try {
      res = await this.fetchFn(base + path, { method, body: init.body, headers: init.headers })
    } catch {
      throw new RelayError({ code: 'provider_unavailable', message: 'Could not reach the server. Check your connection.', retryable: true })
    }
    return res
  }

  /** Every refusal here is the host's (the relay's by-hash route answers null instead): its 401 is the session that ended. */
  private async fail(res: Response): Promise<never> {
    let body: unknown = null
    try {
      body = await res.json()
    } catch { /* not JSON */ }
    const access = res.status === 401 ? 'signed_out' as const : accessOf(res.status, body)
    if (access) this.onUnauthorised?.(access)
    const raw = (body as { error?: RelayError['error'] | string } | null)?.error
    let err = raw && typeof raw === 'object' ? raw : typeof raw === 'string' ? { code: 'internal' as const, message: raw, retryable: res.status >= 500 } : null
    if (!err && access === 'signed_out') err = { code: 'unauthorised', message: 'Sign in to Napkin Studio to use Production.', retryable: false }
    throw new RelayError(err ?? { code: 'internal', message: `The server answered ${res.status}.`, retryable: res.status >= 500 }, res.status)
  }

  /** The tenant and the media base, asked once (the media base is told to lib/media.ts). */
  session(): Promise<ServerSession> {
    this.session_ ??= (async () => {
      const res = await this.req(this.host, 'GET', '/session')
      if (!res.ok) return this.fail(res)
      const s = (await res.json()) as { tenant: string; media_base?: string | null }
      setMediaBase(s.media_base)
      setWorkspace(s.tenant)
      return { tenant: s.tenant, media_base: s.media_base ?? null }
    })()
    this.session_.catch(() => { this.session_ = null })
    return this.session_
  }

  private async doc(id: string, rest = ''): Promise<string> {
    return `/t/${encodeURIComponent((await this.session()).tenant)}/d/${encodeURIComponent(id)}${rest}`
  }

  // ── Person handoff (napkin-web handoff.rs): the same routes the shell calls ──

  /** The project's handoff entry (`shared/handoff.yaml`), null when it was never assigned. */
  async handoff(id: string): Promise<HandoffEntry | null> {
    const res = await this.req(this.host, 'GET', await this.doc(id, '/handoff'))
    if (!res.ok) return this.fail(res)
    return ((await res.json()) as { handoff: HandoffEntry | null }).handoff
  }

  /** One handoff step: assign {to, note}, reassign {to, note}, recall, done, opened (after the project opened). */
  async handoffStep(id: string, step: 'assign' | 'reassign' | 'recall' | 'done' | 'opened', body: Record<string, unknown> = {}): Promise<HandoffEntry | null> {
    const res = await this.req(this.host, 'POST', await this.doc(id, `/handoff/${step}`), {
      body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
    })
    if (!res.ok) return this.fail(res)
    return ((await res.json()) as { handoff: HandoffEntry | null }).handoff
  }

  /** Who can be picked: the agency's active people, with their role label (display only), and who this is. */
  async people(): Promise<{ me: string; people: { id: string; name: string | null; role: string | null }[] }> {
    const t = encodeURIComponent((await this.session()).tenant)
    const res = await this.req(this.host, 'GET', `/t/${t}/people`)
    if (!res.ok) return this.fail(res)
    return (await res.json()) as { me: string; people: { id: string; name: string | null; role: string | null }[] }
  }

  /** The person's Production projects, newest first. `etag` is not in the listing (the version is asked for with `version`). */
  async list(): Promise<SavedProject[]> {
    const t = encodeURIComponent((await this.session()).tenant)
    const res = await this.req(this.host, 'GET', `/t/${t}/library`)
    if (!res.ok) return this.fail(res)
    const body = (await res.json()) as { items?: LibraryRow[] } | LibraryRow[]
    const rows = Array.isArray(body) ? body : body.items ?? []
    return rows
      .filter((r) => r.app_id === APP_ID)
      .map((r) => ({ id: r.path, name: r.title, savedAt: r.updated_at, bytes: 0, etag: '', client: r.client ?? null }))
      .sort((a, b) => b.savedAt.localeCompare(a.savedAt))
  }

  /** A new project in the library; its id. */
  async create(title: string, clientId?: string): Promise<string> {
    const t = encodeURIComponent((await this.session()).tenant)
    const res = await this.req(this.host, 'POST', `/t/${t}/documents`, {
      body: JSON.stringify({ app_id: APP_ID, title, ...(clientId ? { client_id: clientId } : {}) }), headers: { 'Content-Type': 'application/json' },
    })
    if (!res.ok) return this.fail(res)
    return ((await res.json()) as { path: string }).path
  }

  /** A .clan's bytes as a new project (a copy, or a file opened): its id. The host stores them as they are. */
  async upload(bytes: Uint8Array): Promise<string> {
    const t = encodeURIComponent((await this.session()).tenant)
    const res = await this.req(this.host, 'POST', `/t/${t}/documents/upload`, { body: bytes as unknown as BodyInit, headers: { 'Content-Type': 'application/vnd.clan+zip' } })
    if (!res.ok) return this.fail(res)
    return ((await res.json()) as { path: string }).path
  }

  /** The newest save of a project, and its version. */
  async open(id: string): Promise<Opened> {
    const res = await this.req(this.host, 'GET', await this.doc(id, '/download'))
    if (!res.ok) return this.fail(res)
    return { bytes: new Uint8Array(await res.arrayBuffer()), etag: bare(res.headers.get('ETag') ?? ''), savedAt: res.headers.get('X-Saved-At') ?? new Date().toISOString() }
  }

  /** The newest version on the host without its bytes; null when the project is not there. */
  async version(id: string): Promise<{ etag: string; savedAt: string } | null> {
    const res = await this.req(this.host, 'HEAD', await this.doc(id, '/download'))
    if (res.status === 404) return null
    if (!res.ok) return this.fail(res)
    return { etag: bare(res.headers.get('ETag') ?? ''), savedAt: res.headers.get('X-Saved-At') ?? new Date().toISOString() }
  }

  /** Save the project. `ifMatch`: the version this copy started from (required by the host); SaveConflict when someone saved since. */
  async save(id: string, bytes: Uint8Array, opts: { reason: 'interval' | 'accept' | 'manual' | 'handoff' | 'export' | 'landing' | 'conflict'; ifMatch?: string }): Promise<{ etag: string; savedAt: string }> {
    if (!opts.ifMatch) throw new TypeError('a save needs the version it is based on')
    const headers: Record<string, string> = { 'Content-Type': 'application/vnd.clan+zip', 'X-Clan-Reason': opts.reason, 'If-Match': wire(opts.ifMatch) }
    const res = await this.req(this.host, 'PUT', await this.doc(id, '/save'), { body: bytes as unknown as BodyInit, headers })
    if (res.status === 409) {
      let message = 'This project was saved from somewhere else since you opened it.'
      let latest: string | undefined
      let by: string | undefined
      let at: string | undefined
      try {
        const body = (await res.json()) as { error?: { message?: string }; latest?: string; by?: { name?: string } | null; saved_at?: string | null }
        message = body.error?.message ?? message
        latest = body.latest ? bare(body.latest) : undefined
        by = body.by?.name || undefined
        at = body.saved_at || undefined
      } catch { /* keep ours */ }
      throw new SaveConflict(message, latest, by, at)
    }
    if (!res.ok) return this.fail(res)
    const body = (await res.json()) as { version: string; saved_at: string }
    return { etag: bare(body.version), savedAt: body.saved_at }
  }

  /** A new name for a project that may not be open here: the library title and the document's own (the host's
   *  `/title`, the same operation as an open document's `/set-title`). UAT round 4: a rename only in this browser's
   *  list left the library and the Trash on the old name. */
  async rename(id: string, title: string): Promise<void> {
    const res = await this.req(this.host, 'POST', await this.doc(id, '/title'), {
      body: JSON.stringify({ title }), headers: { 'Content-Type': 'application/json' },
    })
    if (!res.ok) return this.fail(res)
  }

  /** To the Trash (restorable for 30 days). */
  async remove(id: string): Promise<{ restorableUntil: string }> {
    const res = await this.req(this.host, 'DELETE', await this.doc(id))
    if (!res.ok) return this.fail(res)
    return { restorableUntil: ((await res.json()) as { restorable_until: string }).restorable_until }
  }

  /** The bytes at one of our public URLs (in/, out/); null when they cannot be had. */
  async download(url: string): Promise<Uint8Array | null> {
    try {
      const res = await this.fetchFn(url)
      return res.ok ? new Uint8Array(await res.arrayBuffer()) : null
    } catch {
      return null
    }
  }

  /** Whether the media base already serves these bytes by their hash (in/ or out/, lib/media.ts): asked for a file too big
   *  for POST /uploads, which the relay made itself (a size's file at full size is kept at out/<sha256>). False without
   *  a media base. */
  async has(a: Pick<DocAsset, 'sha256' | 'origin'>): Promise<boolean> {
    for (const url of mediaUrls(a)) {
      try {
        if ((await this.fetchFn(url, { method: 'HEAD' })).ok) return true
      } catch { /* try the next */ }
    }
    return false
  }

  /** Where the relay keeps a picture or clip of project `docId` it has as an upload (in/<sha256>); null when it has none. */
  async where(docId: string, sha256: string, mime: string, bytes: number): Promise<string | null> {
    if (!SENDABLE.includes(mime as InputMime)) return null
    const res = await this.req(this.host, 'POST', await this.doc(docId, '/production/uploads'), {
      body: JSON.stringify({ sha256, mime, bytes: Math.max(1, bytes) }), headers: { 'Content-Type': 'application/json' },
    })
    if (!res.ok) return null
    const out = (await res.json()) as UploadResponse
    return out.exists ? out.url : null
  }
}

interface LibraryRow { path: string; title: string; app_id: string | null; updated_at: string; client?: { id: string; name: string } | null }
