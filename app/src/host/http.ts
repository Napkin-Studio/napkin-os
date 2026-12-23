// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The web host: the same contract, over `napkin-web`'s HTTP API.
//
// Two things the desktop gets for free and this has to arrange:
//
//  * Which document is open. Tauri commands act on the host's one open file;
//    the HTTP API addresses documents explicitly. So this module remembers what
//    the shell last opened, which is the same state, just held on this side.
//  * Reaching the clan:// API. An app inside a .clan asks for
//    `clan://localhost/patch-data`, a scheme no browser has. The server
//    composes the frame's page with that base rewritten to the frame's own
//    token URL (`/s/{token}/document`), so app HTML runs unmodified.

import { ALLOWANCE_EVENT, readAllowance, type Allowance } from '../shell/allowance'
import { claimMyExport, myTitle } from './exportEvents'
import { fetchFile } from './fetchFile'
import { frameQuery } from './frame'
import { brandApi, type BrandApi } from './brandClans'
import { sessionReply } from './session'
import type {
  ClientConfirmReply,
  Adopted,
  LegacyName,
  ClientRecord,
  LibraryFilter,
  LibraryListing,
  ClientReopenReply,
  ClientReviewReply,
  DecisionsView,
  StoryView,
  StoryRowDetail,
  StoryPartDetail,
  DeskAnswer,
  Host,
  HostEvents,
  InstalledApp,
  OpenResult,
  RecentDoc,
  SpinoffTarget,
  TrashItem,
  Unlisten,
  UploadedAsset,
  UpstreamUpdateReply,
  UpstreamView,
  AttachTarget,
  AttachReply,
  UndoReply,
  RelatedView,
  SourceCard,
  BrandOp,
} from './types'

interface SessionInfo {
  tenant: string
  sandbox_origin: string | null
  quota: { used: number; cap: number }
  /** The signed-in person, on a server with accounts (`name@agency`). */
  user?: { username: string; agency: string; name?: string }
  /** The Production Tool is served at /production and this person may open it (features/os-sign-in.clan). */
  production?: boolean
}

/** Where this person's agency stands on its AI allowance; null when the server cannot say (anonymous, no route, any failure). */
export async function fetchAllowance(): Promise<Allowance | null> {
  try {
    const r = await fetch('/api/allowance', { credentials: 'same-origin' })
    return r.ok ? readAllowance(await r.json()) : null
  } catch { return null }
}

/** The signed-in person, when the server has accounts; null when it is anonymous. */
export async function signedInUser(): Promise<SessionInfo['user'] | null> {
  try { return (await session()).user ?? null } catch { return null }
}

/** `?client=<id>&app=<app_id>`, or nothing: only what the filter names. */
export function libraryQuery(filter?: LibraryFilter): string {
  const q = new URLSearchParams()
  if (filter?.client) q.set('client', filter.client)
  if (filter?.app) q.set('app', filter.app)
  const s = q.toString()
  return s ? `?${s}` : ''
}

/** Whether the OS home offers the Production Tool: a server that serves it, and someone signed in. */
export async function productionOn(): Promise<boolean> {
  try { return (await session()).production === true } catch { return false }
}

/** An opened document, plus what the frame needs to talk to the host. */
interface OpenView extends OpenResult {
  token: string
  /** The frame's public name: an app's export event carries it. */
  frame?: string
  sandbox_origin: string | null
}

// Asked once per page and shared with the sign-in and dogfood gates (session.ts). A page that started
// offline tries again once it is back: an answer that is not a session is not kept.
function session(): Promise<SessionInfo> {
  return sessionReply().then(r => {
    if (!r.ok || typeof r.body !== 'object' || r.body === null) throw new Error(`no session: ${r.status}`)
    return r.body as SessionInfo
  })
}

async function base(): Promise<string> {
  return `/api/t/${(await session()).tenant}`
}

// What the shell has open. The API is explicit about documents; the Host
// contract is not, so the current one lives here.
let openDoc: string | null = null
let openToken: string | null = null
let openFrame: string | null = null
let sandboxOrigin: string | null = null

function requireDoc(): string {
  if (!openDoc) throw new Error('no file open')
  return openDoc
}

async function request(path: string, init?: RequestInit): Promise<Response> {
  const resp = await fetch(`${await base()}${path}`, { credentials: 'same-origin', ...init })
  if (!resp.ok) {
    const body = await resp.text()
    let message = body
    try {
      const parsed = JSON.parse(body) as { error?: string; cap?: boolean }
      message = parsed.error ?? body
      // refused at the agency's AI cap: the server's own words are the message; the notice reads the standing again
      if (resp.status === 429 && parsed.cap === true && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') window.dispatchEvent(new Event(ALLOWANCE_EVENT))
    } catch { /* not JSON: the body is the message */ }
    throw new Error(message || `${resp.status} ${resp.statusText}`)
  }
  return resp
}

const asJson = <T,>(r: Response) => r.json() as Promise<T>
const asText = (r: Response) => r.text()

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  return asJson<T>(await request(path, init))
}

async function text(path: string, init?: RequestInit): Promise<string> {
  return asText(await request(path, init))
}

function postJson(body: unknown): RequestInit {
  return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
}

/** The most paths one desk read names (napkin-web desk.rs MAX_PATHS). */
export const DESK_MAX = 200

/** What napkin-web says as `code` when the token itself is refused (sandbox.rs `STALE_TOKEN`). */
export const STALE_TOKEN = 'sandbox_token'

/** Whether `resp` is napkin-web refusing a token it does not hold (a deploy, or its TTL). */
export async function isStaleToken(resp: Response): Promise<boolean> {
  if (resp.status !== 403) return false
  try {
    return ((await resp.clone().json()) as { code?: unknown } | null)?.code === STALE_TOKEN
  } catch {
    return false
  }
}

let renewing: Promise<string | null> | null = null

/**
 * The open document's frame origin after a token was refused as stale: the
 * document is opened again, which mints a token the server holds now. `held`
 * is the origin the caller was refused on; when the open document already has
 * another, that one is the answer and nothing is asked. One open at a time,
 * however many calls were refused together. Null when there is no document
 * open, the open fails, or the shell moved to another document meanwhile.
 */
export function renewToken(held?: string): Promise<string | null> {
  const doc = openDoc
  if (!doc) return Promise.resolve(null)
  if (held && held !== httpHost.clanOrigin()) return Promise.resolve(httpHost.clanOrigin())
  renewing ??= json<OpenView>(`/d/${encodeURIComponent(doc)}`)
    .then(view => {
      if (openDoc !== doc) return null
      openToken = view.token
      openFrame = view.frame ?? null
      sandboxOrigin = view.sandbox_origin
      return httpHost.clanOrigin()
    }, () => null)
    .finally(() => { renewing = null })
  return renewing
}

/**
 * Fetch a `clan://` route on the frame's token URL; when the token is refused
 * as stale, open the document again and send the same request once more.
 * Once: a second refusal is the caller's to see, so this never loops.
 */
async function clanFetch(route: string, init?: RequestInit): Promise<Response> {
  const held = httpHost.clanOrigin()
  const resp = await fetch(`${held}${route}`, init)
  if (!(await isStaleToken(resp))) return resp
  const origin = await renewToken(held)
  return origin && origin !== held ? fetch(`${origin}${route}`, init) : resp
}

/**
 * A `clan://` route, reached as the frame reaches it: on the frame's token
 * URL, so it acts on the document the frame shows. No content type, as the
 * app's own calls send none — a plain request, which the sandbox origin
 * answers across origins. A refusal is thrown as the host's own words.
 */
async function clanCall<T>(route: string, init?: RequestInit): Promise<T> {
  const resp = await clanFetch(route, init)
  const body = await resp.text()
  let parsed: unknown = null
  try { parsed = JSON.parse(body) } catch { /* not JSON: the body is the message */ }
  if (!resp.ok) {
    const err = (parsed as { error?: unknown } | null)?.error
    const message = typeof err === 'string' ? err : (err as { message?: string } | undefined)?.message
    throw new Error(message || body || `${route.slice(1)}: ${resp.status}`)
  }
  return parsed as T
}

const clanPost = <T,>(route: string, body: unknown) =>
  clanCall<T>(route, { method: 'POST', body: JSON.stringify(body) })

/** Opens asked for so far. Only the latest one may become the open document. */
let opens = 0

/**
 * Open something, and remember it as what the shell has open — unless another
 * open was asked for while this one was in flight.
 *
 * Responses do not come back in the order they were asked for. The shell asks
 * for home and for a `?open=` document at the same moment on load, and when
 * home answered last it became "the open document" underneath a frame showing
 * the other one: that frame's token, its /chain and its writes all went to
 * home. The last open *asked for* is the one the shell is showing, so it is the
 * one that wins.
 */
async function adopt(request: Promise<OpenView>): Promise<OpenResult> {
  const mine = ++opens
  const view = await request
  if (mine === opens) {
    openDoc = view.path
    openToken = view.token
    openFrame = view.frame ?? null
    sandboxOrigin = view.sandbox_origin
  }
  return view
}

/** Save bytes the server is offering, without leaving the page. */
function download(url: string) {
  const a = document.createElement('a')
  a.href = url
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
}

/** Save bytes already fetched, under `name`. */
function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  // after the click has handed the bytes to the browser
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

// One stream per page, fanned out to the shell's listeners.
//
// The promise is what is memoised, not the EventSource. The shell registers all
// of its listeners in a single tick, so caching the value instead would let
// every one of them get past the check while the first was still awaiting its
// URL — and seven streams is not merely wasteful: each holds a connection, and
// six is all a browser will give one origin over HTTP/1.1, so the rest of the
// app stops loading.
let streamOnce: Promise<EventSource> | null = null

function events(): Promise<EventSource> {
  streamOnce ??= base().then(b => watchStream(new EventSource(`${b}/events`, { withCredentials: true })))
  return streamOnce
}

// Whether the stream pushes (features/catalog-push). napkin-web opens every stream with `hello` (id'd
// `<boot>.<seq>`), and only a server whose push is on says `{"push": true}` in it: the library events come from
// the catalog, which follows writes only while its flag is on. A server that says hello without `push: true`, or
// no hello at all (before push), never reads as live, so every consumer keeps polling as it always has. A later
// hello (the server re-greeting after its flag moved) says it again. A drop clears it until the next hello; the
// browser's reconnect sends `Last-Event-ID` itself, so the server replays or says `resync`.
const stream = { open: false, pushes: false, live: false }
const streamWatchers = new Set<(live: boolean) => void>()

function streamSays() {
  const live = stream.open && stream.pushes
  if (live === stream.live) return
  stream.live = live
  for (const w of [...streamWatchers]) w(live)
}

function watchStream(es: EventSource): EventSource {
  es.addEventListener('open', () => { stream.open = true; streamSays() })
  es.addEventListener('error', () => { stream.open = false; stream.pushes = false; streamSays() })
  es.addEventListener('hello', e => {
    let said: unknown = null
    try { said = JSON.parse((e as MessageEvent<string>).data) } catch { /* not JSON: says nothing */ }
    // A hello arrived, so the stream is open (an `open` may not have been heard first).
    stream.open = true
    stream.pushes = (said as { push?: unknown } | null)?.push === true
    streamSays()
  })
  return es
}

/**
 * The open document as the server holds it now: its packed `.clan` and the
 * manifest that describes it. What "Present offline" keeps.
 *
 * The same `/download` route "Save as" uses — the single-file handoff, which
 * is exactly what N3 says an offline copy is: a snapshot, never a working
 * copy. The manifest is read first, so a revision is never newer than the
 * bytes stored with it.
 */
export async function fetchOpenDocument(): Promise<{ manifest: OpenResult['manifest']; bytes: ArrayBuffer }> {
  const doc = requireDoc()
  const { manifest } = await json<OpenView>(`/d/${encodeURIComponent(doc)}`)
  const bytes = await (await request(`/d/${doc}/download`, { cache: 'no-store' })).arrayBuffer()
  return { manifest, bytes }
}

/** A Brand Clan operation as napkin-web's route (docs/contracts/brand-clan.md section 5). */
function brandRoute<T>(op: BrandOp, i: Record<string, unknown>, bytes?: Uint8Array): Promise<T> {
  const e = (k: string) => encodeURIComponent(String(i[k] ?? ''))
  const doc = () => `/brand-clans/${e('path')}`
  const client = () => `/clients/${e('client_id')}/brand-clans`
  // Only what a route carries in its path (client_id, path) leaves the body. `name` goes in the query for asset.put
  // alone and `version` for get alone (neither sends a body); create's `name` is its body (A29: it was stripped
  // from every body, so napkin-web's create always answered "a Brand Clan needs a name").
  const { client_id: _c, path: _p, ...body } = i
  const send = (method: string, path: string) =>
    json<T>(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  switch (op) {
    case 'list': return json<T>(client())
    case 'create': return send('POST', client())
    case 'default.set': return send('PUT', `/clients/${e('client_id')}/default-brand-clan`)
    case 'get': return json<T>(`${doc()}${i.version ? `?version=${Number(i.version)}` : ''}`)
    case 'history': return json<T>(`${doc()}/history`)
    case 'draft.save': return send('PUT', `${doc()}/draft`)
    case 'draft.start': return send('POST', `${doc()}/draft/start`)
    case 'draft.discard': return json<T>(`${doc()}/draft`, { method: 'DELETE' })
    case 'publish': return send('POST', `${doc()}/publish`)
    case 'proposal.set': return send('POST', `${doc()}/proposal`)
    case 'proposal.accept': return send('POST', `${doc()}/proposal/accept`)
    case 'proposal.keep': return json<T>(`${doc()}/proposal/keep`, { method: 'POST' })
    case 'work.update': return send('POST', `${doc()}/update-work`)
    case 'asset.put': return json<T>(`${doc()}/assets?name=${e('name')}`, { method: 'POST', body: bytes as unknown as BodyInit })
  }
}

export const httpHost: Host = {
  // Signed in, the person is their account (`human:engineer@napkin`, as
  // napkin-web's Acting records them); anonymous, the tenant is the person.
  whoAmI: async () => {
    const { tenant, user } = await session()
    if (user) return { actor: `human:${user.username}`, id: user.username, name: user.name ?? null }
    return { actor: `human:${tenant}`, id: tenant, name: null }
  },

  openClan: path => adopt(json<OpenView>(`/d/${encodeURIComponent(path)}`)),
  openHome: () => adopt(json<OpenView>('/home')),
  newDocumentFromApp: async (appId, title, clientId) =>
    adopt(json<OpenView>('/documents', postJson({ app_id: appId, title, ...(clientId ? { client_id: clientId } : {}) }))),

  // A shared link — `?open=<document>` — is the web's answer to double-clicking
  // a .clan. Consumed once, then cleared so a reload does not re-open it.
  takeLaunchFile: async () => {
    const params = new URLSearchParams(window.location.search)
    const doc = params.get('open')
    if (!doc) return null
    params.delete('open')
    const query = params.toString()
    window.history.replaceState({}, '', window.location.pathname + (query ? `?${query}` : '') + window.location.hash)
    return doc
  },

  getData: () => text(`/d/${requireDoc()}/entry/data`),
  // A clan:// route, so it is the frame's token that reaches it.
  getDecisions: async () => {
    const resp = await clanFetch('/decisions')
    if (!resp.ok) throw new Error(`decisions: ${resp.status}`)
    return resp.json() as Promise<DecisionsView>
  },
  getStory: async () => {
    const resp = await clanFetch('/story')
    if (!resp.ok) throw new Error(`story: ${resp.status}`)
    return resp.json() as Promise<StoryView>
  },
  getStoryRow: async id => {
    const resp = await clanFetch(`/story/row?id=${encodeURIComponent(id)}`)
    if (!resp.ok) throw new Error(`story row: ${resp.status}`)
    return resp.json() as Promise<StoryRowDetail>
  },
  getStoryPart: async path => {
    const resp = await clanFetch(`/story/part?path=${encodeURIComponent(path)}`)
    if (!resp.ok) throw new Error(`story part: ${resp.status}`)
    return resp.json() as Promise<StoryPartDetail>
  },
  acknowledge: async decision => {
    const resp = await clanFetch('/acknowledge', { method: 'POST', body: JSON.stringify({ decision }) })
    if (!resp.ok) throw new Error(((await resp.json().catch(() => null)) as { error?: string } | null)?.error ?? `acknowledge: ${resp.status}`)
  },

  verify: async (finding, rationale) => { await clanPost<unknown>('/verify', { finding, rationale }) },

  upstream: () => clanCall<UpstreamView>('/upstream'),
  updateFromUpstream: () => clanPost<UpstreamUpdateReply>('/upstream/update', {}),
  attachTargets: () => clanCall<AttachTarget[]>('/attach-targets'),
  attach: documentId => clanPost<AttachReply>('/attach', { document_id: documentId }),
  updateLinked: documentId => clanPost<AttachReply>('/upstream/update', { document_id: documentId }),
  undoUpdate: decision => clanPost<UndoReply>('/upstream/undo', { decision }),
  getSourceStory: (documentId, since) =>
    clanCall<StoryView>(`/upstream/story?document_id=${encodeURIComponent(documentId)}${since ? `&since=${encodeURIComponent(since)}` : ''}`),
  detach: documentId => clanPost<AttachReply>('/attach/detach', { document_id: documentId }),
  related: () => clanCall<RelatedView>('/related'),
  setTitle: async (title: string) => { await clanPost<unknown>('/set-title', { title }) },
  cites: async refs => (await clanPost<{ cites: Record<string, SourceCard> }>('/cite', { refs })).cites,

  clientReview: body => clanPost<ClientReviewReply>('/client-review', body),
  clientReviewConfirm: body => clanPost<ClientConfirmReply>('/client-review/confirm', body),
  clientReviewReopen: answer => clanPost<ClientReopenReply>('/client-review/reopen', { answer }),
  uploadAsset: (name, bytes) =>
    clanCall<UploadedAsset>(`/upload-asset?name=${encodeURIComponent(name)}`, {
      method: 'POST',
      body: bytes as unknown as BodyInit,
    }),

  setEditMode: async active => {
    await request(`/d/${requireDoc()}/edit-mode`, postJson({ active }))
  },
  savePatch: async (id, content) => {
    await request(`/d/${requireDoc()}/patch`, postJson({ id, content }))
  },

  clanOrigin: () => `${sandboxOrigin ?? window.location.origin}/s/${openToken ?? 'no-token'}`,
  renewToken,

  // The frame loads its page from the server, composed there from the view
  // (napkin-host frame.rs): one GET, nothing posted (features/doc-open-direct.clan).
  frameLoad: 'url',
  frameSrc: opts => `${httpHost.clanOrigin()}/document?${frameQuery(opts)}`,
  compose: () => Promise.reject(new Error('the frame loads its page by address in this build')),
  handleFromFrame: () =>
    Promise.reject(new Error('the frame reaches the host directly in this build')),

  listApps: () => json<InstalledApp[]>('/apps'),
  installApp: srcPath =>
    json<InstalledApp>(`/apps/from/${encodeURIComponent(srcPath)}`, { method: 'POST' }),

  // The tenant's own /recent (napkin-web api.rs), not the frame's clan://
  // origin: that one needs an open document's token, and home has none.
  listRecent: () => json<RecentDoc[]>('/recent'),

  listLibrary: (filter?: LibraryFilter) => json<LibraryListing>(`/library${libraryQuery(filter)}`),
  documentData: (path: string) => json<{ data: unknown; title?: string }>(`/d/${encodeURIComponent(path)}/data`),
  settleJob: (path: string, jobId: string) =>
    json<unknown>(`/d/${encodeURIComponent(path)}/jobs/${encodeURIComponent(jobId)}/settle`, { method: 'POST' }),
  // One read per 200 paths (the route's most); a path with a comma cannot be named in the list and is left out.
  desk: async (paths: readonly string[]) => {
    const want = [...new Set(paths)].filter(p => !p.includes(','))
    const docs: Record<string, DeskAnswer> = {}
    for (let at = 0; at < want.length; at += DESK_MAX) {
      const q = want.slice(at, at + DESK_MAX).map(encodeURIComponent).join(',')
      const resp = await fetch(`${await base()}/desk?paths=${q}`, { credentials: 'same-origin' })
      // A server older than the shell: no desk route, and the shell reads each document as before.
      if (resp.status === 404 || resp.status === 405) return null
      if (!resp.ok) throw new Error(`desk: ${resp.status}`)
      Object.assign(docs, ((await resp.json()) as { docs?: Record<string, DeskAnswer> }).docs ?? {})
    }
    return docs
  },
  docOps: async (path: string) => {
    const view = await json<OpenView>(`/d/${encodeURIComponent(path)}`)
    const origin = `${view.sandbox_origin ?? window.location.origin}/s/${view.token}`
    const call = async <T,>(route: string, init?: RequestInit): Promise<T> => {
      const resp = await fetch(`${origin}${route}`, init)
      const body = await resp.text()
      let parsed: unknown = null
      try { parsed = body ? JSON.parse(body) : null } catch { /* not JSON */ }
      if (!resp.ok) throw new Error((parsed as { error?: string } | null)?.error ?? (body || `${route}: ${resp.status}`))
      return parsed as T
    }
    const post = (route: string, body: unknown) => call<unknown>(route, { method: 'POST', body: JSON.stringify(body) })
    return {
      manifest: view.manifest,
      decisions: () => call<DecisionsView>('/decisions'),
      related: () => call<RelatedView>('/related'),
      upstream: () => call<UpstreamView>('/upstream'),
      verify: async (finding: string, rationale: string) => { await post('/verify', { finding, rationale }) },
      acknowledge: async (decision: string) => { await post('/acknowledge', { decision }) },
      data: () => text(`/d/${encodeURIComponent(path)}/entry/data`),
      approve: async (rationale: string) => { await post('/approve', { rationale }) },
    }
  },
  clients: {
    list: (includeArchived = false) => json<ClientRecord[]>(`/clients${includeArchived ? '?archived=1' : ''}`),
    create: (name, material) => json<ClientRecord>('/clients', postJson({ name, ...(material ? { material } : {}) })),
    update: (id, patch) =>
      json<ClientRecord>(`/clients/${encodeURIComponent(id)}`, { ...postJson(patch), method: 'PATCH' }),
    archive: id => json<ClientRecord>(`/clients/${encodeURIComponent(id)}/archive`, { method: 'POST' }),
    restore: id => json<ClientRecord>(`/clients/${encodeURIComponent(id)}/restore`, { method: 'POST' }),
    legacy: () => json<LegacyName[]>('/clients/legacy'),
    adopt: names => json<Adopted>('/clients/adopt', postJson({ names })),
  },

  get brandClans() { return (this as unknown as { _bc?: BrandApi })._bc ??= brandApi(this) },
  brandClan: <T,>(op: BrandOp, i: Record<string, unknown>, bytes?: Uint8Array) => brandRoute<T>(op, i, bytes),
  brandClanAsset: async (path, name) => `${await base()}/brand-clans/${encodeURIComponent(path)}/assets/${encodeURIComponent(name)}`,
  trash: {
    list: client => json<TrashItem[]>(`/trash${client ? `?client=${encodeURIComponent(client)}` : ''}`),
    move: async path => { await json<unknown>(`/d/${encodeURIComponent(path)}`, { method: 'DELETE' }) },
    restore: async path => { await json<unknown>(`/d/${encodeURIComponent(path)}/restore`, { method: 'POST' }) },
  },

  spinoffTargets: () => json<SpinoffTarget[]>(`/d/${requireDoc()}/spinoff-targets`),
  spinoffDocument: (appId, title, map) =>
    adopt(
      json<OpenView>(
        `/d/${requireDoc()}/spinoff`,
        postJson({ app_id: appId, title, map }),
      ),
    ),

  saveClanTo: async () => {
    download(`${await base()}/d/${requireDoc()}/download`)
  },
  // The handle comes back in this reply and nowhere else: the event stream
  // reaches every tab of the tenant (the whole agency, with accounts), and a
  // handle broadcast there went to whichever tab claimed it first.
  exportCurrent: async (kind, provenance, noBrand) => {
    const r = await request(`/d/${requireDoc()}/export`, postJson({ kind, provenance, no_brand: noBrand }))
    const { handle, filename } = (await r.json()) as { handle: string; filename: string }
    const name = `${filename}.${kind}`
    const blob = await fetchFile(`${await base()}/export/${encodeURIComponent(handle)}?kind=${encodeURIComponent(kind)}`)
    saveBlob(blob, name)
    return name
  },
  // An app's own export: claimed with this tab's frame token, the only key
  // that opens it. Fetched rather than linked, so a failure reaches the shell
  // as "Export failed" with the server's reason.
  finishExport: async (kind, tmpHtml, dest) => {
    const token = openToken ? `&token=${encodeURIComponent(openToken)}` : ''
    const blob = await fetchFile(`${await base()}/export/${encodeURIComponent(tmpHtml)}?kind=${encodeURIComponent(kind)}${token}`)
    saveBlob(blob, dest)
    return dest
  },

  // There is no destination to pick in a browser — the file lands wherever
  // downloads go. The name is still worth having, for the toast.
  pickSaveDestination: async (defaultName, ext) => `${defaultName}.${ext}`,

  // "Pick a file" means upload one: the document has to exist server-side
  // before it can be opened, so the picker returns the id it was given.
  pickClanToOpen: () =>
    new Promise(resolve => {
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = '.clan'
      input.onchange = async () => {
        const file = input.files?.[0]
        if (!file) return resolve(null)
        try {
          const view = await json<OpenView>('/documents/upload', {
            method: 'POST',
            body: await file.arrayBuffer(),
          })
          resolve(view.path)
        } catch (e) {
          console.error('upload failed', e)
          resolve(null)
        }
      }
      // A cancelled picker fires nothing in some browsers; `cancel` covers it.
      input.oncancel = () => resolve(null)
      input.click()
    }),

  agentEndpoint: async () => (await json<{ endpoint: string }>('/agent/endpoint')).endpoint,
  agentPrompt: text_ => json<unknown>('/agent/prompt', postJson({ text: text_ })),

  on: async <K extends keyof HostEvents>(
    event: K,
    handler: (payload: HostEvents[K]) => void,
  ): Promise<Unlisten> => {
    const source = await events()
    const listener = (e: MessageEvent<string>) => {
      try {
        const payload = JSON.parse(e.data)
        // an export another tab asked for is not this tab's to claim
        if (event === 'clan-export-request' && !claimMyExport(payload, openFrame)) return
        // a title change names its document: another tab's is not this one's title (UAT G5, M-G5-1)
        if (event === 'clan-title-changed') {
          const title = myTitle(payload, openDoc)
          if (title !== null) handler(title as HostEvents[K])
          return
        }
        handler(payload as HostEvents[K])
      } catch {
        console.warn(`malformed ${event} event`, e.data)
      }
    }
    source.addEventListener(event, listener as EventListener)
    return () => source.removeEventListener(event, listener as EventListener)
  },

  onStream: async cb => {
    streamWatchers.add(cb)
    try {
      await events()
    } catch {
      // no session yet: nothing streams, and the watcher hears when it does
    }
    cb(stream.live)
    return () => { streamWatchers.delete(cb) }
  },
}
