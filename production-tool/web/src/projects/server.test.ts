// Personal workspaces (features/personal-workspaces.clan): Home lists the relay's projects with this
// browser's; opening one from another browser brings its .clan, canvas and every picture; a save
// someone else got in before is never an overwrite, and the person chooses.
// On the real .clan engine (napkin-wasm), against a fake relay that keeps the relay's rules.

import { readFileSync } from 'node:fs'
import { unzipSync, zipSync } from 'fflate'
import { describe, expect, it, vi } from 'vitest'

import { ClanDocumentStore } from '../../../clan-store/src'
import type { DocAsset, ProductionDocument, SavedProject, Size } from '../contracts/types'
import { SnapshotStore, updateDoc } from '../doc/store'
import type { DocumentStore } from '../doc/types'
import { initialAppUi, type AppUi } from '../doc/ui'
import { deleteBlob, getBlob, putBlob } from '../lib/blobs'
import { hexOf, sha256Hex } from '../lib/hash'
import { forgetMedia, setMediaBase } from '../lib/media'
import { mainScript, mainStoryboard } from '../model/selectors'
import { ModelStore } from '../model/store'
import { MockRelay, type MockRenderer } from '../relay/mock'
import { RelayError, type Relay } from '../relay'
import { ProjectIndex } from './projectIndex'
import { ProjectServer, SaveConflict, UPLOAD_MAX_BYTES } from './server'
import { describeAsset, forgetSent, MissingPictures } from './serverAssets'
import type { MakeClan } from './session'
import { Shell } from './shell'
import { clanDbFor, memoryStorage } from './storage'
import { id, MAYA, seedStages, wasm } from '../test/model'

const makeClan: MakeClan = (persistence, opts = {}) =>
  new ModelStore(new ClanDocumentStore({ wasm: wasm(), persistence, saveDebounceMs: 0, person: opts.person }), { debounceMs: 1, undo: opts.undo })
const nameKey = (store: DocumentStore, key: string) => updateDoc(store, (d) => {
  const k = id('key')
  d.keys[k] = { id: k, v: 1, field_v: {}, key, role: 'prop' }
}, `name ${key}`)

const CDN = 'https://cdn.test'

/** Napkin OS's library routes, kept the host's way (docs/contracts/production-clan-app.md section 2): one library per
 *  tenant, a document's version is the sha256 of its bytes, a save needs If-Match and is refused with `latest` when
 *  the document moved. The pictures sit on the relay's in/ (the media base); `uploads` is what it holds. */
class FakeRelay {
  t = Date.parse('2026-10-10T10:00:00Z')
  projects = new Map<string, { row: SavedProject; bytes: Uint8Array; trashed?: string; client?: string }>()
  refusedSaves = 0
  uploads = new Map<string, Uint8Array>()
  /** What the relay made itself, at out/<sha256> (a provider's picture, a size's file at full size). */
  made = new Map<string, Uint8Array>()
  /** Every POST /uploads asked: the sha256 and the bytes it named. */
  asks: { sha256: string; bytes: number }[] = []
  saves: { id: string; ifMatch: string | null; reason: string | null }[] = []
  failUploads = false
  /** The client each new document was made for (the body's client_id). */
  createdFor: (string | undefined)[] = []
  /** Every `/title` the host was asked for. */
  renamed: { id: string; title: string }[] = []
  /** A save lands, and its answer never reaches the browser (the page was closed as it went: UAT U7). */
  loseAnswers = false
  /** Nothing reaches the host. */
  offline = false
  /** The session cookie is good; off, every route is 401. */
  identity = true
  n = 0
  /** Every address asked for (the pictures), to see that none comes from a document. */
  asked: string[] = []

  private stamp() { this.t += 60_000; return new Date(this.t).toISOString().replace(/\.\d+Z$/, '.000Z') }

  async make(bytes: Uint8Array, id: string, name?: string) {
    // The library lists the manifest's title, as the host reads it.
    try { name = /^title: (.+)$/m.exec(new TextDecoder().decode(unzipSync(bytes)['manifest.yaml']))?.[1]?.replace(/^['"]|['"]$/g, '') ?? name } catch { /* not a .clan */ }
    const row: SavedProject = { id, savedAt: this.stamp(), bytes: bytes.length, etag: await sha256Hex(bytes), ...(name ? { name } : {}) }
    this.projects.set(id, { row, bytes })
    return row
  }

  fetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = String(input)
    const method = init.method ?? 'GET'
    const h = new Headers(init.headers)
    if (url.startsWith(`${CDN}/`)) {
      this.asked.push(url)
      const got = url.startsWith(`${CDN}/in/`) ? this.uploads.get(url.slice(`${CDN}/in/`.length))
        : url.startsWith(`${CDN}/out/`) ? this.made.get(url.slice(`${CDN}/out/`.length)) : undefined
      return got ? new Response(method === 'HEAD' ? null : got.slice()) : new Response(null, { status: 404 })
    }
    if (this.offline) throw new TypeError('Failed to fetch')
    if (!this.identity) return this.json(401, { error: 'Sign in again.' })
    if (/^\/api\/t\/t1\/d\/[^/]+\/production\/uploads$/.test(url)) {
      const req = JSON.parse(String(init.body)) as { sha256: string }
      return this.json(200, this.uploads.has(req.sha256) ? { exists: true, url: `${CDN}/in/${req.sha256}` } : { exists: false, putUrl: 'x', url: `${CDN}/in/${req.sha256}` })
    }
    const path = url.replace(/^\/api/, '')
    if (path === '/session') return this.json(200, { tenant: 't1', media_base: CDN })
    if (method === 'GET' && path === '/t/t1/library') {
      const items = [...this.projects.values()].filter((p) => !p.trashed).map((p) => ({ path: p.row.id, title: p.row.name ?? p.row.id, app_id: 'ie.napkin.production', updated_at: p.row.savedAt, client: p.client ? { id: p.client, name: p.client } : null }))
      return this.json(200, { items, clients_unassigned: 0 })
    }
    if (method === 'POST' && path === '/t/t1/documents') {
      const id = `doc-${++this.n}`
      const { title, client_id: clientId } = JSON.parse(String(init.body)) as { title: string; client_id?: string }
      this.createdFor.push(clientId)
      await this.make(await blankProject(title), id, title)
      if (clientId) this.projects.get(id)!.client = clientId // the host files it under the client (its manifest)
      return this.json(200, { path: id })
    }
    if (method === 'POST' && path === '/t/t1/documents/upload') {
      const id = `upload-${++this.n}`
      await this.make(new Uint8Array(init.body as Uint8Array), id)
      return this.json(200, { path: id })
    }
    const back = /^\/t\/t1\/d\/([^/]+)\/restore$/.exec(path)
    if (back && method === 'POST') {
      const q = this.projects.get(back[1])
      if (!q?.trashed) return this.json(404, { error: 'not in the Trash' })
      delete q.trashed
      return this.json(200, { restored: true, path: back[1] })
    }
    const titled = /^\/t\/t1\/d\/([^/]+)\/title$/.exec(path)
    if (titled && method === 'POST') {
      const q = this.projects.get(titled[1])
      if (!q || q.trashed) return this.json(404, { error: 'not found' })
      const { title } = JSON.parse(String(init.body)) as { title: string }
      if (!title.trim()) return this.json(400, { error: 'missing title' })
      this.renamed.push({ id: titled[1], title })
      q.row = { ...q.row, name: title.trim() } // the host writes the manifest's title (its version moves too)
      return this.json(200, { ok: true, title: title.trim() })
    }
    const m = /^\/t\/t1\/d\/([^/]+)(\/download|\/save)?$/.exec(path)
    const p = m && this.projects.get(m[1])
    if (!m || !p || p.trashed) return this.json(404, { error: 'not found' })
    if (!m[2] && method === 'DELETE') {
      p.trashed = this.stamp()
      return this.json(200, { trashed: true, restorable_until: new Date(this.t + 30 * 864e5).toISOString() })
    }
    if (m[2] === '/download') {
      const meta = { ETag: `"sha256:${p.row.etag}"`, 'X-Saved-At': p.row.savedAt }
      return new Response(method === 'HEAD' ? null : p.bytes.slice(), { status: 200, headers: meta })
    }
    if (m[2] === '/save' && method === 'PUT') {
      const bytes = new Uint8Array(init.body as Uint8Array)
      // As napkin-web's check_instance (save.rs): only a Production instance is saved this way.
      const appId = (() => { try { return /^\s+app_id:\s*['"]?([^\s'"]+)/m.exec(new TextDecoder().decode(unzipSync(bytes)['manifest.yaml']))?.[1] } catch { return undefined } })()
      if (appId !== undefined && appId !== 'ie.napkin.production') { this.refusedSaves++; return this.json(422, { error: 'Only a Production project can be saved this way.' }) }
      const ifMatch = h.get('If-Match')?.replace(/"/g, '').replace(/^sha256:/, '') ?? null
      this.saves.push({ id: m[1], ifMatch, reason: h.get('X-Clan-Reason') })
      if (!ifMatch) return this.json(428, { error: 'If-Match is required' })
      if (p.row.etag !== ifMatch) {
        return this.json(409, { error: { code: 'conflict', message: 'This project was saved from somewhere else since you opened it.' }, latest: `sha256:${p.row.etag}` })
      }
      const row = await this.make(bytes, m[1], p.row.name)
      if (this.loseAnswers) throw new TypeError('Failed to fetch')
      return this.json(200, { version: `sha256:${row.etag}`, saved_at: row.savedAt, snapshot: false })
    }
    return this.json(404, { error: 'not found' })
  }

  /** What the browser's relay.upload does: POST /uploads, then PUT the bytes. The relay checks the request against
   *  relay-api.schema.json first (UploadRequest.bytes at most 32 MiB), before it looks for the bytes (service.py). */
  upload = async (blob: Blob) => {
    if (this.failUploads) throw new Error('upload failed')
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const sha = `sha256:${await sha256Hex(bytes)}`
    this.asks.push({ sha256: sha, bytes: blob.size })
    if (blob.size > 33_554_432) {
      throw new RelayError({ code: 'invalid_input', message: `Invalid UploadRequest: bytes: ${blob.size} is greater than the maximum of 33554432`, retryable: false }, 400)
    }
    if (!this.made.has(sha)) this.uploads.set(sha, bytes)
    return {}
  }

  private json(status: number, body: unknown) {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  }
}

/** The bytes a host makes for POST /documents: a project in the library (the real one hands over the app's blank
 *  instance, which the tool starts: clan-store/test/blank-instance.test.ts). */
async function blankProject(title: string): Promise<Uint8Array> {
  const store = new ClanDocumentStore({ wasm: wasm(), persistence: memoryStorage().clan('blank'), saveDebounceMs: 0, person: MAYA })
  await store.create({ person: MAYA, title, blank: true })
  const bytes = await store.exportClan()
  store.dispose()
  return bytes
}

/** One browser: its own storage and index, signed in as Maya, with the relay behind it. */
function browser(fake: FakeRelay, clientId?: string) {
  const storage = memoryStorage()
  let t = Date.parse('2026-10-10T09:00:00Z')
  const index = new ProjectIndex(storage, () => new Date((t += 1000)))
  const app = new SnapshotStore<AppUi>({ ...initialAppUi(), me: { participantId: MAYA.id, handle: 'maya', team: 'napkin', workspace: MAYA.tenant_id, tenant: { id: MAYA.tenant_id, agency: 'napkin' }, allow: { claude: true, makers: ['runway', 'google'] }, quotas: null } }, null)
  const renderer: MockRenderer = { async render() { return [] } }
  const mock = new MockRelay({ renderer, now: () => 0, delayMs: 10, persistKey: null })
  // The real relay over HTTP, as far as saving is concerned.
  const relay = Object.assign(Object.create(mock) as Relay, { kind: 'http' as const, upload: fake.upload })
  const server = new ProjectServer({ host: '/api', signedIn: () => !!app.get().me, fetchFn: fake.fetch as typeof fetch })
  const shell = new Shell({ relay, app, index, storage, remoteConfig: null, makeClan, summaryDelayMs: 1, server, clientId })
  return { storage, index, shell, app }
}

const services = (shell: Shell) => shell.get().session!.services

async function picture(text: string): Promise<DocAsset> {
  const sha = await putBlob(new Blob([text], { type: 'image/png' }))
  return { sha256: sha, kind: 'image', mime: 'image/png', origin: 'uploaded', bytes: text.length, locations: [] }
}

/** Maya's project in the first browser: a named picture, a frame on the server already, a canvas. Saved. */
async function made(fake: FakeRelay) {
  const laptop = browser(fake)
  const p = await laptop.shell.newProject()
  const s = services(laptop.shell)
  await seedStages(s.doc) // a new project is blank (owner 2026-11-03); this fixture works on the stages
  const front = await picture(`maya front ${Math.random()}`)
  const frame = await picture(`frame ${Math.random()}`)
  const frameBytes = new Uint8Array(await (await getBlob(frame.sha256))!.arrayBuffer())
  fake.uploads.set(frame.sha256, frameBytes)
  const shotId = id('shot')
  const frameId = id('frame')
  const refId = id('ref')
  await updateDoc(s.doc, (d) => {
    d.assets[front.sha256] = front
    d.assets[frame.sha256] = { ...frame, origin: 'generated' }
    d.refs[refId] = { id: refId, v: 1, field_v: {}, key: 'maya', variant: 'front', role: 'character', asset: front.sha256 }
    d.shots[shotId] = { id: shotId, v: 1, field_v: {}, storyboard_id: mainStoryboard(d)!.id, rank: 'a0', kind: 'shot', duration_s: 3, camera: { size: 'wide' }, status: 'planned', action: 'Maya waves.', pick: { current: frameId } }
    d.frames[frameId] = { id: frameId, v: 1, field_v: {}, shot_id: shotId, version: 1, kind: 'generated', asset: frame.sha256, crew: 'wren' }
  }, 'add pictures')
  await laptop.shell.rename(p.id, 'Maya waves')
  await s.clan!.flush()
  await s.clan!.clan.mirrorNow('manual')
  return { laptop, p, front, frame }
}

describe('a project started from a client\'s dial belongs to that client (Tidewell UAT: the dial said "Nothing yet")', () => {
  it('the library document is made for the client the page was opened for', async () => {
    forgetSent()
    const fake = new FakeRelay()
    await browser(fake, 'client-tidewell').shell.newProject()
    await browser(fake).shell.newProject()
    expect(fake.createdFor).toEqual(['client-tidewell', undefined])
  })
})

describe('All projects finds the client a film is filed under (features/prod-gallery.clan)', () => {
  it('the library says the client, though the film\'s own record has none; a film for no client has none', async () => {
    forgetSent()
    const fake = new FakeRelay()
    const dial = browser(fake, 'cli_0a1b2c3d')
    const film = await dial.shell.newProject()
    expect(services(dial.shell).doc.get().project.client_id).toBeUndefined() // why the record is not enough
    expect(await dial.shell.clientOfOpen()).toBe('cli_0a1b2c3d')
    // Opened by its link in another browser, with no ?client=: still the client's.
    const other = browser(fake)
    await other.shell.openFromServer({ id: film.id, name: 'Untitled project' })
    expect(await other.shell.clientOfOpen()).toBe('cli_0a1b2c3d')
    const loose = browser(fake)
    await loose.shell.newProject()
    expect(await loose.shell.clientOfOpen()).toBeUndefined()
    await loose.shell.goHome()
    expect(await loose.shell.clientOfOpen()).toBeUndefined()
  })
})

describe('a blank film\'s files, as the studio counts them (features/prod-gallery.clan)', () => {
  it('a new film nothing was added to has the 10 files app/src/shell/nui/productionBlank.ts PRODUCTION_BLANK_FILES says', async () => {
    forgetSent()
    const fake = new FakeRelay()
    const film = await browser(fake, 'cli_0a1b2c3d').shell.newProject()
    const files = Object.keys(unzipSync(fake.projects.get(film.id)!.bytes))
    expect(files.some((f) => f.startsWith('human/assets/'))).toBe(false)
    expect(files.length).toBe(10)
  })
})

describe('the tidy-up of blank films (UAT acceptance A43: an untouched "Untitled project" left the library)', () => {
  it('an untouched new film goes to the Trash; one filled in from another browser meanwhile is kept', async () => {
    forgetSent()
    const fake = new FakeRelay()
    const laptop = browser(fake)
    const blank = await laptop.shell.newProject()
    await laptop.shell.goHome()
    expect(fake.projects.get(blank.id)!.trashed).toBeTruthy() // intended (owner 2026-11-18), and restorable
    expect(laptop.index.get(blank.id)).toBeUndefined()

    // Open and untouched here, while the desktop fills it in and saves.
    const filled = await laptop.shell.newProject()
    const desktop = browser(fake)
    const row = (await desktop.shell.serverProjects()).find((r) => r.id === filled.id)!
    await desktop.shell.openFromServer(row)
    const s = services(desktop.shell)
    await seedStages(s.doc)
    await s.clan!.flush()
    await s.clan!.clan.mirrorNow('manual')
    // Blank here only: leaving it keeps it, in the library and on this browser's list.
    await laptop.shell.goHome()
    await laptop.shell.pruneDrafts()
    expect(fake.projects.get(filled.id)!.trashed).toBeUndefined()
    expect(laptop.index.get(filled.id)).toBeDefined()
  })
})

/** The project napkin-web's spin-off writes from a brief that carried an uploaded file: clan-store's fixture (made by
 *  `make_production`, app ie.napkin.production) with that file held as a link, its bytes in the workspace. */
function spunOffWithFile(): Uint8Array {
  const z = unzipSync(new Uint8Array(readFileSync(new URL('../../../clan-store/test/fixtures/brief-spun-off.clan', import.meta.url))))
  const manifest = new TextDecoder().decode(z['manifest.yaml'])
  const entry = '- id: human-assets-document-1-0.txt\n  path: human/assets/document-1-0.txt\n  role: human-asset\n  type: application/octet-stream\n  sha256: sha256:' + 'a'.repeat(64) + '\n  linked: true\n'
  z['manifest.yaml'] = new TextEncoder().encode(manifest.replace(/^files:\n/m, `files:\n${entry}`))
  return zipSync(z)
}

describe('a project made by Continue in > Production saves (UAT acceptance A24: every save was refused, 422)', () => {
  it('opens, saves as a Production project with its link kept, and still does when this browser kept nothing', async () => {
    forgetSent()
    const fake = new FakeRelay()
    const id = 'doc-ie-napkin-production-a24'
    await fake.make(spunOffWithFile(), id, 'Copperell Refill')
    const laptop = browser(fake)
    await laptop.shell.openFromServer({ id, name: 'Copperell Refill' })
    const s = services(laptop.shell)
    expect(await s.clan!.clan.spunOffFrom()).toBeTruthy()
    await updateDoc(s.doc, (d) => { d.project.title = 'Copperell Refill' }, 'rename')
    await s.clan!.flush()
    await s.clan!.clan.mirrorNow('manual')
    expect(fake.refusedSaves).toBe(0)
    expect(fake.saves.filter((x) => x.id === id).length).toBeGreaterThan(0)
    const there = new TextDecoder().decode(unzipSync(fake.projects.get(id)!.bytes)['manifest.yaml'])
    expect(there).toMatch(/app_id: ie\.napkin\.production/)
    expect(there).toMatch(/path: human\/assets\/document-1-0\.txt[\s\S]*?linked: true/)
    // This browser loses its copy (what A15 left: nothing kept). The project opens from the workspace, not as a new
    // blank document, and its next save is taken.
    await laptop.shell.goHome()
    await laptop.storage.dropClan(clanDbFor(id))
    await laptop.shell.open(id)
    const again = services(laptop.shell)
    expect(await again.clan!.clan.spunOffFrom()).toBeTruthy()
    await updateDoc(again.doc, (d) => { d.project.title = 'Copperell Refill again' }, 'rename')
    await again.clan!.flush()
    await again.clan!.clan.mirrorNow('manual')
    expect(fake.refusedSaves).toBe(0)
  })
})

describe('a project saved in one browser opens in another', () => {
  it('saves with its name and pictures, and the other browser lists and opens it with every picture', async () => {
    forgetSent()
    const fake = new FakeRelay()
    const { p, front, frame } = await made(fake)
    // The save sent the picture the relay could not reach (the frame it had already), on the version the library made.
    expect(fake.uploads.has(front.sha256)).toBe(true)
    expect(fake.saves.at(-1)).toMatchObject({ id: p.id, reason: 'manual' })
    expect(fake.saves.at(-1)!.ifMatch).toBeTruthy()

    // The desktop: nothing of it in this browser.
    await deleteBlob(front.sha256)
    await deleteBlob(frame.sha256)
    const desktop = browser(fake)
    const listed = await desktop.shell.serverProjects()
    expect(listed.map((r) => [r.id, r.name])).toEqual([[p.id, 'Maya waves']])
    await desktop.shell.openFromServer(listed[0])
    const s = services(desktop.shell)
    expect(s.project.id).toBe(p.id) // the same project: its saves stay one project
    expect(Object.values(s.doc.get().refs).map((r) => `${r.key}_${r.variant}`)).toEqual(['maya_front'])
    expect(await getBlob(front.sha256)).toBeDefined()
    expect(await getBlob(frame.sha256)).toBeDefined()
    const e = desktop.index.get(p.id)!
    expect(e.name).toBe('Maya waves')
    expect(e.server).toEqual({ etag: fake.projects.get(p.id)!.row.etag, savedAt: fake.projects.get(p.id)!.row.savedAt })
    // Never a draft: a blank canvas opened after it, All projects and the tidy at boot leave it, nodes and all
    // (re-test 2026-11-19).
    expect(e.draft).toBeUndefined()
    await desktop.shell.newProject()
    await desktop.shell.goHome()
    await desktop.shell.pruneDrafts()
    expect(desktop.index.all().map((x) => x.id)).toEqual([p.id])
    await desktop.shell.open(p.id)
  })

  it('sends a picture whose location is another relay\'s: an opened Export has every picture on the relay it was opened in', async () => {
    forgetSent()
    const { sendAssets } = await import('./serverAssets')
    const own = await picture(`export own ${Math.random()}`)
    const foreign = { ...(await picture(`export foreign ${Math.random()}`)), origin: 'generated' as const, locations: ['https://other-relay.test/in/x'] }
    const doc = { assets: { [own.sha256]: own, [foreign.sha256]: foreign } } as unknown as ProductionDocument
    const sent: string[] = []
    const n = await sendAssets(doc, async (blob) => { sent.push(await sha256Hex(new Uint8Array(await blob.arrayBuffer()))) })
    expect(n).toBe(2)
    expect(sent.sort()).toEqual([hexOf(own.sha256), hexOf(foreign.sha256)].sort())
  })

  it('names the picture it could not download, and keeps nothing half-made', async () => {
    forgetSent()
    const fake = new FakeRelay()
    const { p, front } = await made(fake)
    fake.uploads.delete(front.sha256) // never reached the relay
    await deleteBlob(front.sha256)
    const desktop = browser(fake)
    const err = await desktop.shell.openFromServer({ id: p.id, name: 'Maya waves' }).catch((x: unknown) => x)
    expect(err).toBeInstanceOf(MissingPictures)
    expect((err as Error).message).toContain('@maya_front')
    expect(desktop.index.get(p.id)).toBeUndefined()
    expect(desktop.storage.clans.has(clanDbFor(p.id))).toBe(false)
    expect(desktop.shell.get().session).toBeNull()
  })

  it('a picture whose bytes do not match its hash counts as missing', async () => {
    const doc = { refs: {}, shots: {}, frames: {}, takes: {}, renders: {}, exports: {}, assets: {} } as unknown as ProductionDocument
    const a: DocAsset = { sha256: `sha256:${'0'.repeat(64)}`, kind: 'video', mime: 'video/mp4', origin: 'generated' }
    expect(describeAsset(doc, a)).toBe('a clip (00000000)')
    const { fetchAssets } = await import('./serverAssets')
    const err = await fetchAssets({ ...doc, assets: { [a.sha256]: a } }, { where: async () => null, download: async () => new TextEncoder().encode('not it') }, 'doc-1').catch((x: unknown) => x)
    expect(err).toBeInstanceOf(MissingPictures)
  })
})

describe('a fresh browser brings the pictures down', () => {
  it('several at once, never more than FETCH_AT_ONCE, and every one is kept', async () => {
    const { fetchAssets, FETCH_AT_ONCE } = await import('./serverAssets')
    const pics = await Promise.all(Array.from({ length: 14 }, async (_, i) => {
      const bytes = new TextEncoder().encode(`picture ${i} ${Math.random()}`)
      const hex = await sha256Hex(bytes)
      return { bytes, a: { sha256: `sha256:${hex}`, kind: 'image', mime: 'image/png', origin: 'generated' } as DocAsset }
    }))
    setMediaBase(CDN)
    const byUrl = new Map(pics.map((p) => [`${CDN}/out/${p.a.sha256}`, p.bytes]))
    let now = 0
    let most = 0
    const server = {
      where: async () => null,
      download: async (url: string) => {
        now++
        most = Math.max(most, now)
        await new Promise((r) => setTimeout(r, 5))
        now--
        return byUrl.get(url) ?? null
      },
    }
    const doc = { refs: {}, shots: {}, frames: {}, takes: {}, renders: {}, exports: {}, assets: Object.fromEntries(pics.map((p) => [p.a.sha256, p.a])) } as unknown as ProductionDocument
    expect(await fetchAssets(doc, server, 'doc-1')).toBe(14)
    expect(most).toBeGreaterThan(1)
    expect(most).toBeLessThanOrEqual(FETCH_AT_ONCE)
    for (const p of pics) expect(await getBlob(p.a.sha256)).toBeDefined()
    forgetMedia()
  })
})

describe('a save from somewhere else is never overwritten', () => {
  async function twoBrowsers() {
    forgetSent()
    const fake = new FakeRelay()
    const { laptop, p } = await made(fake)
    const desktop = browser(fake)
    await desktop.shell.openFromServer({ id: p.id })
    // The desktop changes it and saves: the laptop's copy is now behind.
    await nameKey(services(desktop.shell).doc, 'lamp')
    await services(desktop.shell).clan!.flush()
    await services(desktop.shell).clan!.clan.mirrorNow('manual')
    const theirs = fake.projects.get(p.id)!.row
    // The laptop changes it too, and saves on top of the copy it had.
    await nameKey(services(laptop.shell).doc, 'kite')
    await services(laptop.shell).clan!.flush()
    const err = await services(laptop.shell).clan!.clan.mirrorNow('manual').catch((x: unknown) => x)
    return { fake, laptop, desktop, p, theirs, err }
  }

  it('sends If-Match, and a stale one stops the save and asks', async () => {
    const { fake, laptop, p, theirs, err } = await twoBrowsers()
    expect(err).toBeInstanceOf(SaveConflict)
    expect(fake.projects.get(p.id)!.row.etag).toBe(theirs.etag) // theirs is still the project
    expect(fake.saves.at(-1)!.ifMatch).toBe(laptop.index.get(p.id)!.server!.etag)
    const copy = services(laptop.shell).serverCopy!
    expect(copy.get()?.message).toContain('saved from somewhere else')
    // Until the person chooses, no save goes (the 5-minute one included).
    const before = fake.saves.length
    await expect(copy.post(new Uint8Array([80, 75, 3, 4]), { reason: 'interval' })).rejects.toBeInstanceOf(SaveConflict)
    expect(fake.saves.length).toBe(before)
  })

  it('keep theirs as a copy: theirs becomes a project of its own, and this one saves on top', async () => {
    const { fake, laptop, p, theirs } = await twoBrowsers()
    const copy = await laptop.shell.keepTheirsAsCopy()
    expect(copy.name).toBe('Maya waves (copy)')
    expect(copy.id).not.toBe(p.id)
    expect(fake.projects.get(copy.id)!.row.etag).toBe(theirs.etag) // exactly their save, as the library's own document
    expect(laptop.index.get(copy.id)!.server!.etag).toBe(theirs.etag)
    // Theirs, as a copy, is on the relay too, with the canvas; mine is the project now, saved over theirs knowingly.
    expect(fake.saves.at(-1)).toMatchObject({ id: p.id, ifMatch: theirs.etag })
    expect(fake.projects.get(p.id)!.row.etag).not.toBe(theirs.etag)
    expect(services(laptop.shell).serverCopy!.get()).toBeNull()
    expect(Object.values(services(laptop.shell).doc.get().keys).map((k) => k.key)).toContain('kite')
  })

  it('save this as a new version: it goes on top of theirs, which stays among the earlier saves', async () => {
    const { fake, laptop, p, theirs } = await twoBrowsers()
    await laptop.shell.saveAsNewVersion()
    expect(fake.saves.at(-1)).toMatchObject({ id: p.id, ifMatch: theirs.etag })
    expect(fake.projects.get(p.id)!.row.etag).not.toBe(theirs.etag)
    expect(services(laptop.shell).serverCopy!.get()).toBeNull()
    expect(laptop.index.get(p.id)!.server!.etag).toBe(fake.projects.get(p.id)!.row.etag)
  })

  it('a save with nothing in between goes through with If-Match', async () => {
    forgetSent()
    const fake = new FakeRelay()
    const { laptop, p } = await made(fake)
    const first = fake.projects.get(p.id)!.row.etag
    await nameKey(services(laptop.shell).doc, 'kite')
    await services(laptop.shell).clan!.flush()
    await services(laptop.shell).clan!.clan.mirrorNow('manual')
    expect(fake.saves.at(-1)).toMatchObject({ ifMatch: first })
    expect(fake.projects.get(p.id)!.row.etag).not.toBe(first)
  })

  it('the session ending mid-edit: the save is refused 401, the copy stays, sign-in is asked, and the next save carries the right If-Match (S2-6)', async () => {
    forgetSent()
    const fake = new FakeRelay()
    const { laptop, p } = await made(fake)
    const first = fake.projects.get(p.id)!.row.etag
    await nameKey(services(laptop.shell).doc, 'kite')
    await services(laptop.shell).clan!.flush()
    fake.identity = false // the cookie ended
    const err = await services(laptop.shell).clan!.clan.mirrorNow('manual').catch((x: unknown) => x)
    expect(err).toMatchObject({ status: 401 })
    expect(fake.projects.get(p.id)!.row.etag).toBe(first) // nothing was saved
    // the working copy is still here, with the edit in it
    expect(Object.values((services(laptop.shell).doc.get() as ProductionDocument).keys).some((k) => k.key === 'kite')).toBe(true)
    // signed in again: the next save goes through on the version the copy started from
    fake.identity = true
    await services(laptop.shell).clan!.clan.mirrorNow('manual')
    expect(fake.saves.at(-1)).toMatchObject({ ifMatch: first })
    expect(fake.projects.get(p.id)!.row.etag).not.toBe(first)
  })

  it('a tab with no base never saves blind over the relay\u2019s copy: the person chooses (re-test N3)', async () => {
    forgetSent()
    const fake = new FakeRelay()
    const { laptop, p } = await made(fake)
    const first = fake.projects.get(p.id)!.row.etag
    const copy = services(laptop.shell).serverCopy!
    await copy.settle(null) // this tab knows no version of the relay's
    // The same bytes as the relay's: that is its base, and nothing is sent.
    const before = fake.saves.length
    await services(laptop.shell).clan!.clan.mirrorNow('manual')
    expect(fake.saves.length).toBe(before)
    expect(copy.basedOn()?.etag).toBe(first)
    expect(laptop.index.get(p.id)!.server!.etag).toBe(first)
    // Changed since: no save without If-Match, the choice is asked for.
    await copy.settle(null)
    await nameKey(services(laptop.shell).doc, 'kite')
    await services(laptop.shell).clan!.flush()
    const err = await services(laptop.shell).clan!.clan.mirrorNow('manual').catch((x: unknown) => x)
    expect(err).toBeInstanceOf(SaveConflict)
    expect(fake.saves.length).toBe(before)
    expect(fake.projects.get(p.id)!.row.etag).toBe(first)
    await laptop.shell.saveAsNewVersion()
    expect(fake.saves.at(-1)).toMatchObject({ id: p.id, ifMatch: first })
  })
})

describe('opening a project checks the relay for a newer version (re-test R2)', () => {
  const quiet = () => new Promise((r) => setTimeout(r, 30))
  /** The laptop saved and closed it; the desktop then saved a newer version. */
  async function newerElsewhere(laptopWorks: boolean) {
    forgetSent()
    const fake = new FakeRelay()
    const { laptop, p } = await made(fake)
    if (laptopWorks) {
      // Work on the laptop that never reached the relay (the tab was closed before its save went).
      await nameKey(services(laptop.shell).doc, 'kite')
      await services(laptop.shell).clan!.flush()
      services(laptop.shell).serverCopy!.hold('the tab closed before its save went') // its close-time save stops
    }
    await laptop.shell.goHome()
    await quiet()
    const desktop = browser(fake)
    await desktop.shell.openFromServer({ id: p.id })
    await nameKey(services(desktop.shell).doc, 'lamp')
    await services(desktop.shell).clan!.flush()
    await services(desktop.shell).clan!.clan.mirrorNow('manual')
    const theirs = fake.projects.get(p.id)!.row
    const listed = fake.saves.length
    await laptop.shell.open(p.id)
    return { fake, laptop, p, theirs, listed }
  }
  const keys = (shell: Shell) => Object.values(services(shell).doc.get().keys).map((k) => k.key)

  it('nothing of its own here: the newer version opens, and the next save goes on it', async () => {
    const { fake, laptop, p, theirs, listed } = await newerElsewhere(false)
    expect(keys(laptop.shell)).toContain('lamp')
    const copy = services(laptop.shell).serverCopy!
    expect(copy.get()).toBeNull()
    expect(copy.basedOn()?.etag).toBe(theirs.etag)
    expect(laptop.index.get(p.id)!.server).toEqual({ etag: theirs.etag, savedAt: theirs.savedAt })
    expect(fake.saves.length).toBe(listed) // opening saved nothing
    await nameKey(services(laptop.shell).doc, 'kite')
    await services(laptop.shell).clan!.flush()
    await services(laptop.shell).clan!.clan.mirrorNow('manual')
    expect(fake.saves.at(-1)).toMatchObject({ id: p.id, ifMatch: theirs.etag })
    expect(fake.projects.get(p.id)!.row.etag).not.toBe(theirs.etag)
  })

  it('work of its own here: it opens as it was, and the choice is asked for before any save', async () => {
    const { fake, laptop, p, theirs, listed } = await newerElsewhere(true)
    expect(keys(laptop.shell)).toContain('kite')
    expect(keys(laptop.shell)).not.toContain('lamp')
    const copy = services(laptop.shell).serverCopy!
    expect(copy.get()?.message).toContain('this browser has changes of its own')
    await expect(services(laptop.shell).clan!.clan.mirrorNow('manual')).rejects.toBeInstanceOf(SaveConflict)
    expect(fake.saves.length).toBe(listed)
    expect(fake.projects.get(p.id)!.row.etag).toBe(theirs.etag)
    await laptop.shell.saveAsNewVersion()
    expect(fake.saves.at(-1)).toMatchObject({ id: p.id, ifMatch: theirs.etag })
    expect(copy.get()).toBeNull()
  })

  it('its own save, whose answer never came back (the page closed as it went), and work after it: no question (UAT U7)', async () => {
    forgetSent()
    const fake = new FakeRelay()
    const { laptop, p } = await made(fake)
    await nameKey(services(laptop.shell).doc, 'kite')
    await services(laptop.shell).clan!.flush()
    fake.loseAnswers = true
    await services(laptop.shell).clan!.clan.mirrorNow('manual').catch(() => {})
    const mine = fake.projects.get(p.id)!.row
    // More work here after it went, and then the browser died: nothing more reaches the relay.
    await nameKey(services(laptop.shell).doc, 'lamp')
    await services(laptop.shell).clan!.flush()
    fake.offline = true
    await laptop.shell.goHome()
    await quiet()
    fake.loseAnswers = fake.offline = false
    const saves = fake.saves.length
    await laptop.shell.open(p.id)
    // Its own save is its base, not "saved from another browser or tab"; the work after it is still here, and it goes
    // up at once on that base (S1-12: not at the minute's save).
    const copy = services(laptop.shell).serverCopy!
    expect(copy.get()).toBeNull()
    expect(keys(laptop.shell)).toEqual(expect.arrayContaining(['kite', 'lamp']))
    await vi.waitFor(() => expect(fake.saves.length).toBe(saves + 1))
    expect(fake.saves.at(-1)).toMatchObject({ id: p.id, ifMatch: mine.etag })
    // The fake counts a save when it arrives and stores it after an async hash, so wait for it to land.
    await vi.waitFor(() => expect(fake.projects.get(p.id)!.row.etag).not.toBe(mine.etag))
    expect(copy.get()).toBeNull()
  })

  it('a rename made just before leaving the page is on the relay when the page has gone (Tidewell UAT: restored as "Untitled project")', async () => {
    forgetSent()
    const fake = new FakeRelay()
    const { laptop, p } = await made(fake)
    const before = fake.saves.length
    await laptop.shell.rename(p.id, 'Tidewell Tides In')
    await laptop.shell.goHome() // leaving at once: no minute tick, no waiting
    expect(fake.saves.length).toBeGreaterThan(before)
    await vi.waitFor(() => expect(fake.projects.get(p.id)!.row.name).toBe('Tidewell Tides In'))
  })

  it('the same version as here: it opens with no question and no download', async () => {
    forgetSent()
    const fake = new FakeRelay()
    const { laptop, p } = await made(fake)
    await laptop.shell.goHome()
    await quiet()
    const saves = fake.saves.length
    await laptop.shell.open(p.id)
    expect(services(laptop.shell).serverCopy!.get()).toBeNull()
    expect(services(laptop.shell).serverCopy!.basedOn()?.etag).toBe(fake.projects.get(p.id)!.row.etag)
    expect(fake.saves.length).toBe(saves)
  })
})

describe('one name on Home, in the library and in the Trash (UAT round 4: "Copperell Refill 2" vs "Copperell Refill")', () => {
  const quiet = () => new Promise((r) => setTimeout(r, 30))
  it('renaming a film that is not open here renames the host\'s copy too', async () => {
    forgetSent()
    const fake = new FakeRelay()
    const { laptop, p } = await made(fake)
    await laptop.shell.goHome()
    await quiet()
    await laptop.shell.rename(p.id, 'Copperell Refill 2')
    expect(fake.renamed).toEqual([{ id: p.id, title: 'Copperell Refill 2' }])
    expect(fake.projects.get(p.id)!.row.name).toBe('Copperell Refill 2')
    // Blank goes back to naming itself: nothing is sent for it.
    await laptop.shell.rename(p.id, '   ')
    expect(fake.renamed).toHaveLength(1)
  })

  it('a film that numbers its own name ("… 2") gives the library the same name', async () => {
    forgetSent()
    const fake = new FakeRelay()
    const laptop = browser(fake)
    const line = 'Copperell Refill'
    const named = async () => {
      const p = await laptop.shell.newProject()
      const s = services(laptop.shell)
      await seedStages(s.doc)
      await updateDoc(s.doc, (d) => {
        const sid = id('scene')
        d.scenes[sid] = { id: sid, v: 1, field_v: {}, script_id: mainScript(d)!.id, rank: 'a0', heading: 'INT. KITCHEN', text: line }
      }, 'write the script')
      await s.doc.flush()
      await laptop.shell.get().session!.record()
      await s.clan!.flush()
      await s.clan!.clan.mirrorNow('manual')
      await laptop.shell.goHome()
      await quiet()
      return p
    }
    const first = await named()
    const second = await named()
    expect(laptop.index.get(first.id)!.name).toBe(line)
    expect(laptop.index.get(second.id)!.name).toBe(`${line} 2`)
    expect(fake.projects.get(second.id)!.row.name).toBe(`${line} 2`)
  })
})

describe('the host client', () => {
  it('sends If-Match as the version, reads the ETag back, and a refusal carries `latest`', async () => {
    const seen: Headers[] = []
    const fake = new FakeRelay()
    const fetchFn = (async (u: RequestInfo | URL, i?: RequestInit) => {
      seen.push(new Headers(i?.headers))
      return fake.fetch(u, i)
    }) as typeof fetch
    const server = new ProjectServer({ host: '/api/', signedIn: () => true, fetchFn })
    const id = await server.create('Ad')
    const first = await server.open(id)
    const saved = await server.save(id, new Uint8Array([80, 75, 3, 4]), { reason: 'manual', ifMatch: first.etag })
    const sent = seen.find((h) => h.get('X-Clan-Reason'))!
    expect(sent.get('If-Match')).toBe(`"sha256:${first.etag}"`)
    expect(sent.has('Authorization')).toBe(false)
    const opened = await server.open(id)
    expect(opened.etag).toBe(saved.etag)
    expect(hexOf(`sha256:${opened.etag}`)).toBe(await sha256Hex(opened.bytes))
    const stale = await server.save(id, new Uint8Array([1]), { reason: 'interval', ifMatch: first.etag }).catch((e: unknown) => e)
    expect(stale).toBeInstanceOf(SaveConflict)
    expect((stale as SaveConflict).latest).toBe(saved.etag)
    expect((await server.version(id))?.etag).toBe(saved.etag)
    await expect(server.save(id, new Uint8Array([1]), { reason: 'interval' })).rejects.toThrow('based on')
    await expect(new ProjectServer({ signedIn: () => false, fetchFn }).list()).rejects.toThrow('Sign in through Napkin Studio.')
    fake.identity = false
    await expect(server.list()).rejects.toMatchObject({ status: 401 })
  })

  it('lists only the library\'s Production documents, newest first', async () => {
    const fake = new FakeRelay()
    const server = new ProjectServer({ host: '/api', signedIn: () => true, fetchFn: fake.fetch as typeof fetch })
    const a = await server.create('A')
    const b = await server.create('B')
    expect((await server.list()).map((r) => r.id)).toEqual([b, a])
  })
})

// UAT 2026-11-30 (develop c4de2f41): "One Week. Your Company · Territories", a Campaign · Key visual area with a 48-sheet,
// a 96-sheet, 6-sheets, print and display, could not be saved again: "Not saved: Invalid UploadRequest: bytes: 42815609
// is greater than the maximum of 33554432". The .clan was never the problem: each save first asks POST /uploads about
// every picture this browser holds, and the 48-sheet's file at full size (made by the relay, kept at out/<sha256>) is over
// the 32 MiB an UploadRequest may name, so the relay refused the question and the save stopped before the .clan went.
describe('a project with sizes at full size saves (UAT 2026-11-30: "Invalid UploadRequest: bytes: 42815609")', () => {
  /** The bytes the 48-sheet's file at full size had on UAT. */
  const FULL_48 = 42_815_609
  const FORMATS: [string, string, number, number][] = [
    ['ooh-uk-ie', 'uk-48-sheet', 7200, 3600], ['ooh-uk-ie', 'uk-96-sheet', 14400, 3600], ['ooh-uk-ie', 'uk-6-sheet', 3543, 5315],
    ['ooh-uk-ie', 'uk-d6', 1080, 1920], ['ooh-uk-ie', 'ie-48-sheet-hd', 7122, 3614], ['print', 'iso-a4', 2480, 3508],
    ['print', 'mag-a4-dps', 4961, 3508], ['display', 'iab-300x250', 300, 250], ['display', 'iab-728x90', 728, 90], ['display', 'iab-300x600', 300, 600],
  ]

  /** A picture the relay made: in this browser (it came down when the job landed) and at out/<sha256> on the relay. */
  async function madeByRelay(fake: FakeRelay, bytes: Uint8Array): Promise<DocAsset> {
    const sha = await putBlob(new Blob([bytes.slice().buffer as ArrayBuffer], { type: 'image/png' }))
    fake.made.set(sha, bytes)
    return { sha256: sha, kind: 'image', mime: 'image/png', origin: 'generated', rights: 'generated', bytes: bytes.length, job_id: id('job') }
  }
  const noise = (n: number, seed: string) => {
    const b = new Uint8Array(n)
    const tag = new TextEncoder().encode(seed)
    b.set(tag.subarray(0, Math.min(tag.length, n)))
    for (let i = tag.length; i < n; i += 997) b[i] = (i * 31) & 0xff
    return b
  }

  /** The Key visual area: a set of the formats above, each made (preview and plate), the OOH and print ones also at full
   *  size; the 48-sheet's full file is FULL_48 bytes, as on UAT. */
  async function keyVisual(fake: FakeRelay, doc: DocumentStore) {
    const master = await madeByRelay(fake, noise(300_000, `master ${Math.random()}`))
    const setId = id('fset')
    const assets: DocAsset[] = [master]
    const sizes: Size[] = []
    for (const [i, [pack, format, w, h]] of FORMATS.entries()) {
      const preview = await madeByRelay(fake, noise(200_000, `preview ${format} ${Math.random()}`))
      const plate = await madeByRelay(fake, noise(200_000, `plate ${format} ${Math.random()}`))
      assets.push(preview, plate)
      const size: Size = { id: id('size'), v: 1, field_v: {}, set_id: setId, rank: `a${i}`, format: { pack_id: pack, pack_version: '2026-10-13', format_id: format },
        aspect: { w, h }, delivery: { width: w, height: h }, method: 'regenerate', media: 'image', asset: preview.sha256, plate: plate.sha256, status: 'ready' }
      if (pack !== 'display') {
        const full = await madeByRelay(fake, noise(format === 'uk-48-sheet' ? FULL_48 : 400_000, `full ${format} ${Math.random()}`))
        assets.push(full)
        size.full = { asset: full.sha256, job_id: full.job_id, from: preview.sha256, scale: 8 }
      }
      sizes.push(size)
    }
    await updateDoc(doc, (d) => {
      for (const a of assets) d.assets[a.sha256] = a
      d.format_sets[setId] = { id: setId, v: 1, field_v: {}, master: { kind: 'picture', id: id('pic'), asset: master.sha256, w: 1536, h: 864 }, pack: { pack_id: 'ooh-uk-ie', pack_version: '2026-10-13' } }
      for (const s of sizes) d.sizes[s.id] = s
    }, 'make all sizes')
    const full48 = sizes[0].full!.asset!
    return { assets, sizes, full48, pictureBytes: assets.reduce((n, a) => n + (a.bytes ?? 0), 0) }
  }

  it('the save lands; the .clan carries the pictures by hash only and stays small; nothing over 32 MiB is asked about', async () => {
    forgetSent()
    const fake = new FakeRelay()
    const { laptop, p } = await made(fake)
    const s = services(laptop.shell)
    const kv = await keyVisual(fake, s.doc)
    const before = fake.saves.length
    await s.clan!.flush()
    await s.clan!.clan.mirrorNow('manual')
    expect(fake.saves.length).toBe(before + 1)
    const clan = fake.projects.get(p.id)!.bytes
    console.info(`[save size] ${FORMATS.length} sizes, ${Object.keys(s.doc.get().assets).length} pictures (${(kv.pictureBytes / 2 ** 20).toFixed(1)} MiB): the .clan saved is ${(clan.length / 1024).toFixed(1)} KiB`)
    expect(clan.length).toBeLessThan(256 * 1024)
    // No picture's bytes are in it: each is named by its hash.
    const files = unzipSync(clan)
    expect(Object.keys(files).filter((f) => /\.(png|jpe?g|webp|mp4|zip)$/.test(f))).toEqual([])
    const data = new TextDecoder().decode(files['shared/data.yaml'])
    expect(data).not.toMatch(/data:image|base64,/)
    expect(data.length).toBeLessThan(64 * 1024)
    const sizes = Object.values(s.doc.get().sizes)
    expect(sizes.find((x) => x.full?.asset === kv.full48)).toBeTruthy()
    // The relay's own files were never sent back, and no question named more than POST /uploads takes.
    expect(fake.asks.every((a) => a.bytes <= UPLOAD_MAX_BYTES)).toBe(true)
    expect(fake.uploads.has(kv.full48)).toBe(false)
    expect(s.serverCopy!.refused()).toBeNull()
  })

  it('a project already stuck saves again on its next save from the same browser, with no new project', async () => {
    forgetSent()
    const fake = new FakeRelay()
    const { laptop, p } = await made(fake)
    // The earlier page: the sizes landed and were kept in this browser, and no save reached the library after that
    // (every one was refused; held here, so none goes from this page).
    const s = services(laptop.shell)
    s.serverCopy!.hold('every save from this page was refused')
    const v1 = fake.projects.get(p.id)!.row.etag
    const savesBefore = fake.saves.length
    const kv = await keyVisual(fake, s.doc)
    await s.clan!.flush()
    await laptop.shell.goHome()
    // The next page in the same browser: it remembers no picture as sent, holds the 42.8 MB file, and opens its own copy.
    forgetSent()
    await laptop.shell.open(p.id)
    const again = services(laptop.shell)
    expect(again.doc.get().sizes[kv.sizes[0].id]?.full?.asset).toBe(kv.full48)
    await again.clan!.flush()
    await again.clan!.clan.mirrorNow('manual')
    // The saves from the new page went on the version the library had, and landed (none refused); the last is Save.
    const after = fake.saves.slice(savesBefore)
    expect(after[0]?.ifMatch).toBe(v1)
    expect(after.at(-1)?.reason).toBe('manual')
    const there = fake.projects.get(p.id)!
    expect(there.row.etag).toBe(await sha256Hex(there.bytes))
    expect(there.row.etag).not.toBe(v1)
    expect(new TextDecoder().decode(unzipSync(there.bytes)['shared/data.yaml'])).toContain(hexOf(kv.full48))
    expect(there.bytes.length).toBeLessThan(256 * 1024)
    expect(again.serverCopy!.refused()).toBeNull()
    // Another browser opens it whole: the full-size file comes down from the relay's out/, by its hash.
    await laptop.shell.goHome()
    await deleteBlob(kv.full48)
    const desktop = browser(fake)
    await desktop.shell.openFromServer({ id: p.id })
    expect((await getBlob(kv.full48))?.size).toBe(FULL_48)
  })

  it('a file over 32 MiB the relay does not have is left out with a warning, and the rest still go', async () => {
    forgetSent()
    const { sendAssets } = await import('./serverAssets')
    const big = new Uint8Array(UPLOAD_MAX_BYTES + 1)
    big.set(new TextEncoder().encode(`big ${Math.random()}`))
    const bigSha = await putBlob(new Blob([big], { type: 'video/mp4' }))
    const small = await picture(`small ${Math.random()}`)
    const doc = { assets: { [bigSha]: { sha256: bigSha, kind: 'video', mime: 'video/mp4', origin: 'generated' }, [small.sha256]: small }, refs: {}, shots: {}, renders: {}, exports: {} } as unknown as ProductionDocument
    const sent: string[] = []
    const asked: string[] = []
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const n = await sendAssets(doc, async (blob) => { sent.push(`sha256:${await sha256Hex(new Uint8Array(await blob.arrayBuffer()))}`) }, async (a) => { asked.push(a.sha256); return false })
    expect(n).toBe(1)
    expect(sent).toEqual([small.sha256])
    expect(asked).toEqual([bigSha])
    expect(warn.mock.calls.some((c) => String(c[0]).includes('over what the server takes'))).toBe(true)
    warn.mockRestore()
    await deleteBlob(bigSha)
  })

  it('UPLOAD_MAX_BYTES is the contract\'s UploadRequest.bytes maximum', () => {
    const schema = JSON.parse(readFileSync(new URL('../../../contracts/relay-api.schema.json', import.meta.url), 'utf8')) as { $defs?: Record<string, unknown> } & Record<string, unknown>
    const defs = (schema.$defs ?? schema.definitions ?? schema) as Record<string, { properties?: { bytes?: { maximum?: number } } }>
    expect(defs.UploadRequest.properties!.bytes!.maximum).toBe(UPLOAD_MAX_BYTES)
  })
})

describe('an edit reaches the server in seconds, and the bar never says Saved before it has (issue #582)', () => {
  it('posts the project a few seconds after an edit, with no Save now and no minute tick; Saving… until it lands', async () => {
    forgetSent()
    const fake = new FakeRelay()
    const { laptop } = await made(fake)
    const s = services(laptop.shell)
    const copy = s.serverCopy!
    const { merged } = await import('../ui/useSave')
    const { EDIT_SAVE_MS, MIRROR_EVERY_MS } = await import('./session')
    expect(EDIT_SAVE_MS).toBeLessThanOrEqual(5_000)
    expect(EDIT_SAVE_MS).toBeLessThan(MIRROR_EVERY_MS)
    await new Promise((r) => setTimeout(r, 50))
    copy.caughtUp(copy.editCount())
    const before = fake.saves.length
    expect(copy.unsent()).toBe(false)
    await updateDoc(s.doc, (d) => { d.project.title = 'Maya waves again' }, 'rename')
    expect(copy.unsent()).toBe(true)
    expect(merged({ kind: 'idle' }, '2026-12-22T10:00:00Z', copy.refused(), copy.unsent())).toEqual({ kind: 'saving', background: true })
    expect(fake.saves.length).toBe(before)
    for (let waited = 0; copy.unsent() && waited < EDIT_SAVE_MS + 6_000; waited += 100) await new Promise((r) => setTimeout(r, 100))
    expect(copy.unsent()).toBe(false)
    expect(fake.saves.length).toBeGreaterThan(before)
    expect(merged({ kind: 'idle' }, '2026-12-22T10:00:00Z', copy.refused(), copy.unsent()).kind).toBe('saved')
    await laptop.shell.goHome()
  }, 20_000)
})
