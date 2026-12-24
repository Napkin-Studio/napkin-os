// ClanDocumentStore: the Production Tool document (contract 3) as a real .clan.
//
// napkin-wasm holds the archive; every write is a `/patch-data` with the
// writer's claim as the agent, so the SDK records it in the decision chain,
// with the targets and cites the buses derive (contracts/collab.md §8), and
// checks it against the schema the document carries. Before it gets there the
// merged result is validated here against the contract (ajv) and the rules the
// schema cannot say (integrity.ts), so a bad write is refused with the
// contract's words and leaves the document as it was.
//
// The app writes through the buses (src/bus): field patches through
// LocalPatchBus, live text through LocalTextBus. This store is what they call.
import { parse as parseYaml } from 'yaml'
import { APP_SCHEMA } from './app-template.gen'
import { APP_ID, asBytes, freshHost, HostRefused, route, type NapkinHost, type RawResponse, type WasmSource } from './host'
import { integrity } from './integrity'
import { diffMergePatch, mergePatch } from './merge-patch'
import { migrateToGenerations, needsGenerations } from './migrate'
import { indexedDbPersistence, type Persistence } from './persist'
import { MAP_NAMES, type Doc, type DocumentStore, type Person, type Why } from './types'
import { assertValid, InvalidDocument, problems } from './validate'
import { allowing, newProblems, unexpectedNames } from './schemaUnion'

export interface ClanStoreOptions {
  /** Where napkin_wasm_bg.wasm comes from. Browser default: beside the glue. */
  wasm?: WasmSource
  /** Where the bytes are kept between visits. Default: IndexedDB. null: nowhere. */
  persistence?: Persistence | null
  /** Saves after a write wait this long for the next one (ms). */
  saveDebounceMs?: number
  /** Who is writing (recorded as human:<id>). Can be set later with setPerson(). */
  person?: Person
  /** Ids for a new project's first entities; tests pass a fixed one. */
  newId?: (prefix: string) => string
  /** The time, as ISO 8601. */
  now?: () => string
  /** The version a linked brief has now in Napkin (Brief Maker's "v2"), or null when it cannot be read. Used once, when a
   *  document made before `source.version` opens, to fill it for a Brief node that was linked (not spun off). */
  briefVersion?: (documentId: string) => Promise<number | null>
}

/** One entry of agent/decision-chain.yaml, as `/chain` gives it. */
export interface ChainEntry {
  id?: string
  agent: string
  action: string
  rationale?: string
  timestamp: string
  fields_changed?: string[]
  kind?: string
  actor?: string
  claimed_agent?: string
  pinned?: boolean
  targets?: string[]
  cites?: string[]
  reasoning?: Record<string, unknown>
  [k: string]: unknown
}

/**
 * Why the bytes are posted: the 5-minute interval, a lock (accept), a person's Save (manual), and,
 * with the canvas checkpoint (features/engine-store.clan), a handoff and an export.
 */
export type MirrorReason = 'interval' | 'accept' | 'manual' | 'handoff' | 'export' | 'landing'

export type MirrorPost = (bytes: Uint8Array, meta: { handle: string; reason: MirrorReason }) => Promise<void>

/**
 * Called before the bytes leave at one of the four checkpoint moments (a mirror post of any reason,
 * and exportClan as 'export'), so a quiet asset (the canvas checkpoint) can be written first.
 */
export type BeforeBytes = (reason: MirrorReason) => Promise<void>

/** What a project was spun off from, as its manifest says (lineage.carried): the parent's document id (its key in
 * data.upstream), the hash of its data when it was taken, and the project's title (a spin-off is named for its parent). */
export interface SpunOffFrom {
  document_id: string
  data_sha256: string
  title: string
  /** The parent's version as its app says it: its approve decisions carried in this project's chain, at least 1
   *  (Brief Maker's "v2": the same count its docVersion() makes, the parent's own address being `<id>#…`). */
  version: number
  /** The findings the parent carried as its member (shared/findings.yaml: a research's, which data.upstream does not hold),
   *  in its order; absent when it carried none (features/pt-upstream-node-open.clan). */
  findings?: Record<string, unknown>[]
  /** How many facts it carried pinned (shared/facts.yaml); absent when none. */
  facts?: number
}

/**
 * The store's public API (features/engine-store.clan): what ClanDocumentStore does on its own
 * thread and what the store Worker's proxy (production-tool/web/src/store/client.ts) does from the
 * main thread. The buses and the web app's ModelStore depend on this, never on the class.
 */
export interface ClanStoreApi {
  load(): Promise<Doc | null>
  open(bytes: Uint8Array): Promise<Doc>
  create(init: { person: Person; title?: string; ratio?: string; target_s?: number; blank?: boolean }): Promise<Doc>
  get(): Doc
  documentId(): string
  setPerson(person: Person): void
  personClaim(): string
  patch(mergePatchBody: object, why: Why): Promise<Doc>
  /** The document's name in the library (manifest.title): the library lists this one, so a rename must reach it. */
  setTitle(title: string): Promise<void>
  /** The document's name in the library (manifest.title) as these bytes hold it: a rename in the OS changes it there
   *  first (features/campaign-name-exports.clan). '' with no document. */
  title(): Promise<string>
  record(entry: { action: string; rationale?: string; agent?: string; pinned?: boolean; targets?: string[]; cites?: string[] }, opts?: { once?: boolean }): Promise<boolean>
  exportClan(): Promise<Uint8Array>
  /** What this project was spun off from (the manifest's lineage.carried), or null when it was not. */
  spunOffFrom(): Promise<SpunOffFrom | null>
  onChange(cb: (d: Doc) => void): () => void
  /** A save that could not be made: this browser's copy, or the server's before anything was posted (its bytes could
   *  not be made). A post the server answers goes to startMirror's post, not here. (UAT acceptance A24 re-test: the
   *  store Worker logged "could not save the document" and the bar kept "saved 09:45 AM".) */
  onSaveError(cb: (e: unknown, where: SaveWhere) => void): () => void
  chain(): Promise<ChainEntry[]>
  flush(): Promise<void>
  startMirror(post: MirrorPost, opts?: { everyMs?: number; onError?: (e: unknown) => void }): () => void
  stopMirror(): void
  mirrorNow(reason?: Exclude<MirrorReason, 'interval'>): Promise<void>
  /** Store a binary under human/assets/<name> with no decision entry (a quiet write). */
  writeAsset(name: string, bytes: Uint8Array): Promise<void>
  /** The bytes of human/assets/<name>, or null. */
  readAsset(name: string): Promise<Uint8Array | null>
  setBeforeBytes(fn: BeforeBytes | null): void
  dispose(): void
}

/** Which copy a save could not make: this browser's, or the one bound for the server. */
export type SaveWhere = 'browser' | 'server'

/** The contract this build reads. */
export const CONTRACT = '3'

/** A .clan made under another contract: refused, never read or overwritten (features/contract-v3.clan). */
export class UnsupportedContract extends Error {
  readonly found: string | null
  constructor(found: string | null) {
    super(found
      ? `This project was made with an older version of the Production Tool (contract ${found}); this one reads contract ${CONTRACT}, so it cannot open it.`
      : `This file is not a Production Tool project this build can read (contract ${CONTRACT}).`)
    this.name = 'UnsupportedContract'
    this.found = found
  }
}

/** What a build with an older napkin-wasm (no keptBytes) says on every save. */
export const STALE_WASM = 'This build\'s napkin-wasm is older than its clan-store (no keptBytes), so nothing can be saved: run `npm run wasm` in production-tool/clan-store, then build the web app again.'

/** Who records the move to generations, and its decision (features/make-and-edit.clan). */
export const MIGRATION_AGENT = 'clan-store'
export const MIGRATION_ACTION = 'move takes and the edl to generations and the timeline'
export const BRIEF_VERSION_ACTION = 'fill the version of each Brief node'
/** The schema a document holds for the one write that moves it: any object (the data is checked by ajv first). */
const MOVING_SCHEMA = { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object' }

/** The data key named in a record's no-op `append_keys`: never in the patch, so
 * nothing is appended; it only lets a decision with no data change through the
 * host's no-op guard. */
const RECORD_GUARD_KEY = 'record'

function recordKey(agent: string, action: string): string {
  return `${agent}\u0000${action}`
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
/** The last id's time and random digits, so ids made in one millisecond still sort in the order
 * they were made (a monotonic ULID). "The first created" (selectors' first(), mainScript) relies
 * on it; without it two ids from the same millisecond sorted at random. */
let lastMs = -1
const lastRand: number[] = []

/** A prefixed ULID (common id): 48 bits of time, 80 of randomness. Within one millisecond (or when
 * the clock steps back) the random part counts up by one from the previous id. */
export function newUlidId(prefix: string, now = Date.now()): string {
  let ms = now
  if (ms <= lastMs) {
    ms = lastMs
    let i = lastRand.length - 1
    while (i >= 0 && lastRand[i] === 31) lastRand[i--] = 0
    if (i >= 0) lastRand[i]++
  } else {
    const r = new Uint8Array(16)
    crypto.getRandomValues(r)
    lastRand.splice(0, lastRand.length, ...Array.from(r, (b) => b % 32))
    lastMs = ms
  }
  let t = ''
  let x = ms
  for (let i = 0; i < 10; i++) {
    t = CROCKFORD[x % 32] + t
    x = Math.floor(x / 32)
  }
  return `${prefix}_${t}${lastRand.map((d) => CROCKFORD[d]).join('')}`
}

/** A new project's data. With `blank`, an empty document: the canvas starts blank and the person adds
 * Script, Storyboard, Video and other nodes from the "+ Node" menu (owner 2026-11-03: a blank canvas,
 * the user adds nodes as they please) — the app's new-project path asks for this. Otherwise the three
 * stages a project used to be born with — a script driving a storyboard, the storyboard rendering a
 * video — which an import and the tests still want. */
export function newProjectData(args: { person: Person; title: string; newId: (p: string) => string; now: string; ratio?: string; target_s?: number; blank?: boolean }): Doc {
  const { person, newId, now } = args
  const doc = {
    contract_version: '3',
    app: 'production-tool',
    project: { id: newId('proj'), tenant_id: person.tenant_id, title: args.title, created_by: `human:${person.id}`, created_at: now },
    assets: {},
    ...Object.fromEntries(MAP_NAMES.map((m) => [m, {}])),
  } as unknown as Doc
  if (args.blank) return doc
  const ratio = args.ratio ?? '16:9'
  const target_s = args.target_s ?? 15
  const e = (id: string, rest: Record<string, unknown>) => ({ id, v: 1, field_v: {}, ...rest })
  const script = newId('script')
  const storyboard = newId('storyboard')
  const video = newId('video')
  const drives = newId('link')
  const renders = newId('link')
  doc.scripts[script] = e(script, { title: 'Script', target_s })
  doc.storyboards[storyboard] = e(storyboard, { title: 'Storyboard', ratio, target_s })
  doc.videos[video] = e(video, { title: 'Video', ratio, target_s, timeline: {} })
  doc.links[drives] = e(drives, { from: { kind: 'script', id: script }, to: { kind: 'storyboard', id: storyboard }, role: 'drives' })
  doc.links[renders] = e(renders, { from: { kind: 'storyboard', id: storyboard }, to: { kind: 'video', id: video }, role: 'renders' })
  return doc
}

/** Refuse a write whose result breaks a rule the schema cannot say, unless the
 * document already broke it (a restored document is never locked out). */
export function assertIntegrity(before: Doc | null, after: Doc, what = 'the patched document') {
  const had = new Set(before ? integrity(before) : [])
  const fresh = integrity(after).filter((p) => !had.has(p))
  if (fresh.length) throw new InvalidDocument(fresh, what)
}

export class ClanDocumentStore implements DocumentStore, ClanStoreApi {
  private host: NapkinHost | null = null
  private doc: Doc | null = null
  private docId: string | null = null
  private listeners = new Set<(d: Doc) => void>()
  private queue: Promise<unknown> = Promise.resolve()
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private dirty = false
  private readonly persistence: Persistence | null
  private readonly debounceMs: number
  private readonly wasm?: WasmSource
  private readonly newId: (prefix: string) => string
  private readonly now: () => string
  private person: Person | null
  private mirror: { post: MirrorPost; timer: ReturnType<typeof setInterval> | null; lastPosted: string | null; onError: (e: unknown) => void } | null = null
  private revision = 0
  /** `agent action` of every entry in the chain, built on first need. */
  private recorded: Set<string> | null = null
  private beforeBytes: BeforeBytes | null = null
  private readonly saveErrors = new Set<(e: unknown, where: SaveWhere) => void>()

  constructor(opts: ClanStoreOptions = {}) {
    this.wasm = opts.wasm
    this.persistence = opts.persistence === undefined ? indexedDbPersistence() : opts.persistence
    this.debounceMs = opts.saveDebounceMs ?? 300
    this.person = opts.person ?? null
    this.newId = opts.newId ?? ((p) => newUlidId(p))
    this.now = opts.now ?? (() => new Date().toISOString())
    this.briefVersion = opts.briefVersion ?? null
  }

  // ── DocumentStore ─────────────────────────────────────────────────────────

  /** Restore the last document. Throws UnsupportedContract (and keeps the saved
   * bytes) when it was made under another contract. */
  load(): Promise<Doc | null> {
    return this.serial(async () => {
      let saved = null
      try {
        saved = this.persistence ? await this.persistence.read() : null
      } catch {
        saved = null
      }
      if (!saved) return null
      return this.openBytesNow(saved.bytes)
    })
  }

  /** Open a .clan from bytes (an import, or an offline copy). It becomes the
   * current document and is saved. Throws UnsupportedContract for another
   * contract's document, leaving the current one (and the bytes) as they were. */
  open(bytes: Uint8Array): Promise<Doc> {
    return this.serial(async () => {
      const d = await this.openBytesNow(bytes)
      this.scheduleSave()
      return d
    })
  }

  /** Open bytes without making them current: what contract they hold, or the refusal. */
  static contractOf(data: unknown): string | null {
    const v = (data as { contract_version?: unknown } | null)?.contract_version
    return typeof v === 'string' ? v : null
  }

  /** A document with no contract and no project, only what it was spun off from: data.upstream (spin-off, os-layer §5). */
  static isSpunOff(data: unknown): boolean {
    const d = data as { contract_version?: unknown; project?: unknown; upstream?: unknown } | null
    return !!d && typeof d === 'object' && d.contract_version === undefined && d.project === undefined && !!d.upstream && typeof d.upstream === 'object'
  }

  /** A document the host made from the app's template (POST /documents): no contract, no project, nothing carried. */
  static isBlankInstance(data: unknown): boolean {
    const d = data as { contract_version?: unknown; project?: unknown; upstream?: unknown } | null
    return !!d && typeof d === 'object' && d.contract_version === undefined && d.project === undefined && d.upstream === undefined
  }

  /** The one write that starts a spun-off project: a blank project beside the carried upstream, by the person opening it. */
  private startSpunOff(h: NapkinHost, data: Doc): Doc {
    if (!this.person) throw new Error('no person: setPerson() before opening a spun-off project')
    const m = (parseYaml(h.entry('manifest.yaml')) ?? {}) as { document_id?: string; id?: string; title?: string }
    const first = newProjectData({ person: this.person, title: m.title?.trim() || 'Untitled film', newId: this.newId, now: this.now(), blank: true })
    // The tool validates its own write, as every other one (the carried upstream is the host's and read-only).
    const whole = { ...(data as object), ...first } as Doc
    assertValid(whole, 'the new project')
    assertIntegrity(null, whole, 'the new project')
    const docId = m.document_id || m.id
    route(h, '/patch-data', {
      patch: first, agent: `human:${this.person.id}`, action: 'start the project', rationale: 'Opened for the first time from a spin-off: a blank canvas beside what it carries.',
      ...(docId ? { targets: [`${docId}#project`] } : {}),
    })
    return readData(h)
  }

  create(init: { person: Person; title?: string; ratio?: string; target_s?: number; blank?: boolean }): Promise<Doc> {
    return this.serial(async () => {
      this.person = init.person
      const first = newProjectData({ person: init.person, title: init.title ?? 'Untitled ad', newId: this.newId, now: this.now(), ratio: init.ratio, target_s: init.target_s, blank: init.blank })
      assertValid(first, 'the new document')
      assertIntegrity(null, first, 'the new document')
      const h = await freshHost(this.wasm)
      try {
        h.newDocument(APP_ID, first.project.title)
        const m = (parseYaml(h.entry('manifest.yaml')) ?? {}) as { document_id?: string; id?: string }
        const docId = m.document_id || m.id
        route(h, '/patch-data', {
          patch: first, agent: `human:${init.person.id}`, action: 'start the project', rationale: '',
          ...(docId ? { targets: [`${docId}#project`] } : {}),
        })
      } catch (e) {
        h.free()
        throw e
      }
      this.swapHost(h)
      this.doc = this.readData()
      this.changed()
      this.scheduleSave()
      return this.get()
    })
  }

  get(): Doc {
    if (!this.doc) throw new Error('no document: call load() or create() first')
    return this.doc
  }

  /** The document id addresses start with (<doc-id>#…): stable across revisions. */
  documentId(): string {
    if (!this.docId) {
      const m = (parseYaml(this.need().entry('manifest.yaml')) ?? {}) as { document_id?: string; id?: string }
      this.docId = m.document_id || m.id || ''
    }
    return this.docId
  }

  /** Who is writing. */
  setPerson(person: Person) {
    this.person = person
  }

  /** The claim a person's write carries. */
  personClaim(): string {
    if (!this.person) throw new Error('no person: create() or setPerson() first')
    return `human:${this.person.id}`
  }

  patch(mergePatchBody: object, why: Why): Promise<Doc> {
    return this.serial(async () => {
      const h = this.need()
      if (!mergePatchBody || typeof mergePatchBody !== 'object' || Array.isArray(mergePatchBody)) {
        throw new TypeError('a merge patch is an object')
      }
      if (!why?.action?.trim()) throw new TypeError('why.action is required: it is the decision-chain entry')
      if ('upstream' in mergePatchBody) throw new InvalidDocument(['/upstream is read-only: the host writes it at spin-off'], 'the patch')
      const before = this.get()
      const next = mergePatch(before, mergePatchBody)
      // Refused only for what this write brings: a field another build left in the document (UAT 2026-12-06: a
      // video's `poster`) is not this write's problem, or every write to that document would be refused.
      const wrong = problems(next)
      if (wrong.length) {
        const brought = newProblems(wrong, problems(before))
        if (brought.length) throw new InvalidDocument(brought, 'the patched document')
      }
      assertIntegrity(before, next)
      // A body without `agent` writes the data and no decision (the host's
      // rule), which is what a quiet write is.
      const agent = why.agent?.trim() || this.personClaim()
      route(h, '/patch-data', why.quiet
        ? { patch: mergePatchBody }
        : {
            patch: mergePatchBody,
            agent,
            action: why.action,
            rationale: why.rationale ?? '',
            ...(why.pinned ? { pinned: true } : {}),
            ...(why.targets?.length ? { targets: why.targets } : {}),
            ...(why.cites?.length ? { cites: why.cites } : {}),
            ...(why.reasoning ? { reasoning: why.reasoning } : {}),
          })
      if (!why.quiet) this.recorded?.add(recordKey(agent, why.action))
      // The SDK applied the same RFC 7396 merge to the same data, so the result
      // is `next`; reading data.yaml back would parse the whole document again
      // on every write (store.test.ts checks the bytes reopen to the same data).
      this.doc = next
      this.changed()
      this.scheduleSave()
      return this.doc
    })
  }

  setTitle(title: string): Promise<void> {
    return this.serial(async () => {
      const h = this.need()
      const t = title.trim()
      if (!t) throw new TypeError('a title is required')
      route(h, '/set-title', { title: t })
      this.revision++
      this.scheduleSave()
    })
  }

  /**
   * A decision that changes no data: pin_decision, an ignored check's note, a
   * job that failed. With `once`, it is written only if the chain has no entry
   * by the same agent with the same action. Resolves true when it was written.
   */
  record(entry: { action: string; rationale?: string; agent?: string; pinned?: boolean; targets?: string[]; cites?: string[] }, opts: { once?: boolean } = {}): Promise<boolean> {
    return this.serial(async () => {
      const h = this.need()
      if (!entry?.action?.trim()) throw new TypeError('record: action is required')
      const agent = entry.agent?.trim() || this.personClaim()
      const key = recordKey(agent, entry.action)
      if (opts.once && this.recordedKeys(h).has(key)) return false
      route(h, '/patch-data', {
        patch: {},
        append_keys: [RECORD_GUARD_KEY],
        agent,
        action: entry.action,
        rationale: entry.rationale ?? '',
        ...(entry.pinned ? { pinned: true } : {}),
        ...(entry.targets?.length ? { targets: entry.targets } : {}),
        ...(entry.cites?.length ? { cites: entry.cites } : {}),
      })
      this.recorded?.add(key)
      this.revision++
      this.changed()
      this.scheduleSave()
      return true
    })
  }

  async title(): Promise<string> {
    await this.queue.catch(() => {})
    if (!this.host) return ''
    const m = (parseYaml(this.host.entry('manifest.yaml')) ?? {}) as { title?: unknown }
    return typeof m.title === 'string' ? m.title.trim() : ''
  }

  async spunOffFrom(): Promise<SpunOffFrom | null> {
    await this.queue.catch(() => {})
    const m = (parseYaml(this.need().entry('manifest.yaml')) ?? {}) as { title?: string; lineage?: { carried?: { document_id?: string; data_sha256?: string } } }
    const c = m.lineage?.carried
    if (!c?.document_id || !c.data_sha256) return null
    const chain = (parseYaml(this.need().entry('agent/decision-chain.yaml')) ?? {}) as { decisions?: ChainEntry[] }
    const approvals = approvalsCarried(chain.decisions ?? [], c.document_id)
    // A spin-off carries the parent's members beside its data: a research's findings and pinned facts live there, not in
    // data.upstream, and its Research node reads them (web brief/research.ts). An entry that is not there is none.
    const member = (path: string, key: string): Record<string, unknown>[] => {
      try {
        const v = ((parseYaml(this.need().entry(path)) ?? {}) as Record<string, unknown>)[key]
        return Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)) : []
      } catch { return [] }
    }
    const findings = member('shared/findings.yaml', 'findings')
    const facts = member('shared/facts.yaml', 'facts').length
    return { document_id: c.document_id, data_sha256: c.data_sha256, title: m.title ?? '', version: Math.max(1, approvals), ...(findings.length ? { findings } : {}), ...(facts ? { facts } : {}) }
  }

  async exportClan(): Promise<Uint8Array> {
    await this.runBeforeBytes('export')
    await this.queue.catch(() => {})
    return this.wholeBytes()
  }

  /**
   * Store a binary under human/assets/<name> through the host's /upload-asset with no agent: no
   * decision entry. The data is unchanged, so listeners are not called; the bytes are saved and the
   * next interval mirror posts them.
   */
  writeAsset(name: string, bytes: Uint8Array): Promise<void> {
    return this.serial(async () => {
      const h = this.need()
      const resp = h.handle('/upload-asset', `name=${encodeURIComponent(name)}`, bytes) as RawResponse
      if (resp.status !== 200) throw new HostRefused(resp.status, new TextDecoder().decode(asBytes(resp.body)) || `/upload-asset: ${resp.status}`)
      this.revision++
      this.scheduleSave()
    })
  }

  /** The bytes of human/assets/<name>, or null when the document has none. */
  async readAsset(name: string): Promise<Uint8Array | null> {
    await this.queue.catch(() => {})
    const h = this.need()
    const resp = h.handle(`/assets/${name}`, '', new Uint8Array()) as RawResponse
    return resp.status === 200 ? asBytes(resp.body) : null
  }

  /** What runs before the bytes leave at a checkpoint moment (the canvas checkpoint). */
  setBeforeBytes(fn: BeforeBytes | null): void {
    this.beforeBytes = fn
  }

  private async runBeforeBytes(reason: MirrorReason) {
    if (!this.beforeBytes || !this.host || !this.doc) return
    try {
      await this.beforeBytes(reason)
    } catch (e) {
      console.warn(`could not write before the ${reason} bytes`, e)
    }
  }

  onChange(cb: (d: Doc) => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  onSaveError(cb: (e: unknown, where: SaveWhere) => void): () => void {
    this.saveErrors.add(cb)
    return () => this.saveErrors.delete(cb)
  }

  private saveFailed(e: unknown, where: SaveWhere) {
    console.warn(`could not save the document (${where})`, e)
    for (const cb of this.saveErrors) {
      try {
        cb(e, where)
      } catch (err) {
        console.error('onSaveError listener failed', err)
      }
    }
  }

  // ── Beyond the interface ──────────────────────────────────────────────────

  /** The decision chain, newest first. */
  async chain(): Promise<ChainEntry[]> {
    await this.queue.catch(() => {})
    const c = route<{ decisions?: ChainEntry[] }>(this.need(), '/chain')
    return c?.decisions ?? []
  }

  /** Save now instead of after the debounce (e.g. on `pagehide`). */
  async flush(): Promise<void> {
    await this.queue.catch(() => {})
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
    await this.save()
  }

  /**
   * Post the .clan bytes every `everyMs` (when something changed since the
   * last post) and on mirrorNow('accept'). Returns the stop.
   */
  startMirror(post: MirrorPost, opts: { everyMs?: number; onError?: (e: unknown) => void } = {}): () => void {
    this.stopMirror()
    const every = opts.everyMs ?? 300_000
    const m = { post, timer: null as ReturnType<typeof setInterval> | null, lastPosted: null as string | null, onError: opts.onError ?? ((e: unknown) => console.warn('clan mirror failed', e)) }
    m.timer = setInterval(() => void this.postMirror('interval'), every)
    this.mirror = m
    return () => this.stopMirror()
  }

  stopMirror(): void {
    if (this.mirror?.timer) clearInterval(this.mirror.timer)
    this.mirror = null
  }

  /** Post the bytes now, whatever changed (e.g. on a lock: reason 'accept'). */
  mirrorNow(reason: Exclude<MirrorReason, 'interval'> = 'manual'): Promise<void> {
    return this.postMirror(reason)
  }

  /** Release the wasm host and timers. */
  dispose(): void {
    this.stopMirror()
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
    this.host?.free()
    this.host = null
    this.doc = null
    this.docId = null
    this.listeners.clear()
  }

  // ── Inside ────────────────────────────────────────────────────────────────

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn)
    this.queue = run.catch(() => {})
    return run
  }

  private need(): NapkinHost {
    if (!this.host || !this.doc) throw new Error('no document: call load() or create() first')
    return this.host
  }

  private swapHost(h: NapkinHost) {
    this.host?.free()
    this.host = h
    this.recorded = null
    this.docId = null
  }

  private recordedKeys(h: NapkinHost): Set<string> {
    if (!this.recorded) {
      const c = route<{ decisions?: ChainEntry[] }>(h, '/chain')
      this.recorded = new Set((c?.decisions ?? []).map((d) => recordKey(d.agent, d.action)))
    }
    return this.recorded
  }

  private async openBytesNow(bytes: Uint8Array): Promise<Doc> {
    const h = await freshHost(this.wasm)
    let data: Doc
    try {
      h.upload(bytes, 'production-tool')
      data = readData(h)
    } catch (e) {
      h.free()
      throw e
    }
    // A project born as a spin-off (features/production-spinoff.clan) is data.upstream and nothing else: the
    // OS wrote what it carries, the tool starts the project the first time it is opened, as a blank canvas.
    // The manifest, the carried brief and the carried decisions stay as they came; only the project is added.
    if (ClanDocumentStore.isSpunOff(data)) {
      try {
        data = this.startSpunOff(h, data)
      } catch (e) {
        h.free()
        throw e
      }
    }
    // Contract 3 reads contract 3 only. Nothing is written to a document made
    // under another contract: not the schema move below, not a save.
    // A document the library made from the app's template is blank: the tool starts the project, keeping the
    // manifest as the host wrote it (its id is the library's document id, and a save is refused for any other).
    if (ClanDocumentStore.isBlankInstance(data)) {
      try {
        data = this.startSpunOff(h, data)
      } catch (e) {
        h.free()
        throw e
      }
    }
    const found = ClanDocumentStore.contractOf(data)
    if (found !== CONTRACT) {
      h.free()
      throw new UnsupportedContract(found)
    }
    // Make and Edit (features/make-and-edit.clan): a document with takes and an edl moves once to
    // generations and a timeline, in this host, before anything else reads it. Its own schema forbids
    // the new shape and the app's forbids the old, so the one write goes through a schema that holds
    // both (any object; ajv and the integrity rules check the result first), then to the app's. Any
    // refusal leaves the saved bytes as they were: nothing is saved until the move has succeeded.
    let moved = false
    if (needsGenerations(data)) {
      try {
        const next = migrateToGenerations(data)
        assertValid(next, 'the document moved to generations')
        assertIntegrity(data, next, 'the document moved to generations')
        route(h, '/patch-schema', MOVING_SCHEMA)
        route(h, '/patch-data', {
          patch: diffMergePatch(data, next),
          agent: MIGRATION_AGENT,
          action: MIGRATION_ACTION,
          rationale: 'Every take became a generation (the takes of a box made together, one), and each video\'s edl its timeline (features/make-and-edit.clan).',
        })
        route(h, '/patch-schema', APP_SCHEMA)
        data = readData(h)
        moved = true
      } catch (e) {
        h.free()
        throw e
      }
    }
    // A Brief node made before `source.version` (owner, 2026-11-23: "Migrate once on open"): the version is filled once,
    // from the linked brief as Napkin has it now, or from the approves carried in a spun-off project's chain, else 1.
    // Same way as the move above: through a schema that holds both, then the app's. Once filled the field is required.
    // A spun-off Brief node filled before UAT round 4 F24 was fixed holds v1 though its chain carries more locks: put right
    // once the same way (only one that never took a newer brief, whose version is still the one it was born with).
    if (needsBriefVersion(data) || spunOffBelow(data, route<{ decisions?: ChainEntry[] }>(h, '/chain')?.decisions ?? [])) {
      try {
        const next = await this.withBriefVersions(h, data)
        assertValid(next, 'the document got its Brief node versions')
        assertIntegrity(data, next, 'the document got its Brief node versions')
        route(h, '/patch-schema', MOVING_SCHEMA)
        route(h, '/patch-data', {
          patch: diffMergePatch(data, next),
          agent: MIGRATION_AGENT,
          action: BRIEF_VERSION_ACTION,
          rationale: 'Each Brief node now keeps the brief\'s own version (Brief Maker\'s v2), not only Production\'s copy counter.',
        })
        route(h, '/patch-schema', APP_SCHEMA)
        data = readData(h)
        moved = true
      } catch (e) {
        h.free()
        throw e
      }
    }
    // A document keeps the schema it was made with; one made under an older
    // contract-3 schema moves to the app's when it opens (loosening only).
    // One saved by another build carries fields this build does not know: it moves to the app's schema with exactly
    // those names allowed (schemaUnion.ts), rather than keeping its own, which would refuse this build's new fields.
    let upgraded = moved
    let names: string[] = []
    for (let round = 0; round < 4; round++) {
      try {
        const target = names.length ? allowing(APP_SCHEMA, names) : APP_SCHEMA
        upgraded = !!route<{ changed?: boolean }>(h, '/patch-schema', target)?.changed || moved
        if (names.length) console.warn(`moved to the app's schema, keeping fields this build does not know: ${names.join(', ')}`)
        break
      } catch (e) {
        const more = unexpectedNames(e).filter((n) => !names.includes(n))
        if (!more.length || round === 3) {
          console.warn('kept the document\'s own schema: it did not move to the app\'s', e)
          break
        }
        names = [...names, ...more]
      }
    }
    this.swapHost(h)
    this.doc = data
    this.changed()
    if (upgraded) this.scheduleSave()
    return data
  }

  private briefVersion: ((documentId: string) => Promise<number | null>) | null

  /** The document with `source.version` on every Brief node that lacks it. */
  private async withBriefVersions(h: NapkinHost, data: Doc): Promise<Doc> {
    const next = structuredClone(data) as Doc & { briefs?: Record<string, { source: { document_id: string; how?: string; version?: number } }> }
    const chain = route<{ decisions?: ChainEntry[] }>(h, '/chain')?.decisions ?? []
    for (const b of Object.values(next.briefs ?? {}) as { source: { document_id: string; how?: string; version?: number; taken?: number } }[]) {
      const carried = approvalsCarried(chain, b.source.document_id)
      if (typeof b.source.version === 'number') {
        if (bornBelow(b.source, carried)) b.source.version = carried
        continue
      }
      let v: number | null = null
      if (b.source.how === 'spinoff' || carried > 0) v = Math.max(1, carried)
      else if (this.briefVersion) v = await this.briefVersion(b.source.document_id).catch(() => null)
      b.source.version = typeof v === 'number' && v >= 1 ? Math.floor(v) : 1
    }
    return next
  }

  /** shared/data.yaml of the open document, as the SDK wrote it. */
  private readData(): Doc {
    return readData(this.host!)
  }

  /** The document as it is kept, for this browser's store and for sending back to the workspace: its files that are
   *  links stay links (UAT round 4 A15: a project spun off from a brief with an uploaded file could never be saved, as
   *  `download` makes links whole and this host has no file store, so it reopened blank). */
  private bytes(): Uint8Array {
    const h = this.need() as NapkinHost & { keptBytes?: () => Uint8Array | number[] }
    // Never a quiet fallback to download(): with a link in the document it throws, and a build whose napkin-wasm is
    // older than this store saved nothing while looking fine (UAT acceptance re-test: the web app was rebuilt, the wasm
    // was not). Say what to rebuild instead.
    if (typeof h.keptBytes !== 'function') throw new Error(STALE_WASM)
    const b = h.keptBytes()
    return b instanceof Uint8Array ? b : Uint8Array.from(b)
  }

  /** The document whole, for what leaves the workspace (an export): links made back into their files. */
  private wholeBytes(): Uint8Array {
    const b = this.need().download() as Uint8Array | number[]
    return b instanceof Uint8Array ? b : Uint8Array.from(b)
  }

  private changed() {
    this.revision++
    const d = this.doc
    if (!d) return
    for (const cb of this.listeners) {
      try {
        cb(d)
      } catch (e) {
        console.error('onChange listener failed', e)
      }
    }
  }

  private scheduleSave() {
    this.dirty = true
    if (!this.persistence) return
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      void this.save()
    }, this.debounceMs)
  }

  private async save() {
    if (!this.persistence || !this.dirty || !this.host || !this.doc) return
    this.dirty = false
    try {
      await this.persistence.write({
        bytes: this.bytes(),
        handle: this.person?.handle ?? this.doc.project.created_by,
        savedAt: new Date().toISOString(),
      })
    } catch (e) {
      this.dirty = true
      this.saveFailed(e, 'browser')
    }
  }

  /** The mirror posts in order, one at a time (UAT 2026-11-21, F1: a landing's save and the minute's save went
   *  0.24 s apart, both on the same base, and the second was refused as if another browser had saved). A post that
   *  comes while one is on its way waits for it, and an interval post then finds nothing new to send. */
  private mirrorChain: Promise<unknown> = Promise.resolve()

  private postMirror(reason: MirrorReason): Promise<void> {
    const run = this.mirrorChain.then(() => this.postMirrorNow(reason), () => this.postMirrorNow(reason))
    this.mirrorChain = run.catch(() => {})
    return run
  }

  private async postMirrorNow(reason: MirrorReason) {
    const m = this.mirror
    if (!m && reason !== 'manual') return
    if (!this.host || !this.doc) return
    // The checkpoint moment: a quiet asset may be written first, and goes with these bytes.
    await this.runBeforeBytes(reason)
    await this.queue.catch(() => {})
    if (!this.host || !this.doc) return
    const rev = String(this.revision)
    if (reason === 'interval' && m?.lastPosted === rev) return
    const post = m?.post
    if (!post) throw new Error('no mirror: call startMirror() first')
    let bytes: Uint8Array
    try {
      bytes = this.bytes()
    } catch (e) {
      // Nothing went: the server's copy is behind, and the person must see it (never an older "saved").
      this.saveFailed(e, 'server')
      m?.onError(e)
      if (reason === 'manual') throw e
      return
    }
    try {
      await post(bytes, { handle: this.person?.handle ?? this.doc.project.created_by, reason })
      if (m) m.lastPosted = rev
    } catch (e) {
      m?.onError(e)
      if (reason === 'manual') throw e
    }
  }
}

/** The approve decisions in `chain` aimed at the document `id`: a brief's version, as Brief Maker counts. The host's lock
 *  (napkin-host ops/review.rs `approve`) targets the bare document id, which the decisions view qualifies as `<id>#`; a
 *  target may also be written `<id>#…`. Both count (UAT round 4 F24: only `<id>#…` counted, so every spun-off brief was v1). */
function approvalsCarried(chain: ChainEntry[], id: string): number {
  const mine = `${id}#`
  return chain.filter((d) => d.kind === 'approve' && (d.targets ?? []).some((t) => typeof t === 'string' && (t === id || t.startsWith(mine)))).length
}

/** A spun-off Brief node that never took a newer brief, holding a version below the locks its chain carries. */
function bornBelow(src: { how?: string; version?: number; taken?: number }, carried: number): boolean {
  return src.how === 'spinoff' && (src.taken ?? 1) === 1 && typeof src.version === 'number' && carried > src.version
}

/** Whether any Brief node is a spun-off one filled too low (UAT round 4 F24). */
function spunOffBelow(data: Doc, chain: ChainEntry[]): boolean {
  const briefs = (data as { briefs?: Record<string, { source?: { document_id?: string; how?: string; version?: number; taken?: number } }> }).briefs
  return Object.values(briefs ?? {}).some((b) => !!b?.source?.document_id && bornBelow(b.source, approvalsCarried(chain, b.source.document_id)))
}

/** Whether a Brief node still lacks `source.version` (a document made before it). */
function needsBriefVersion(data: Doc): boolean {
  const briefs = (data as { briefs?: Record<string, { source?: { version?: unknown } }> }).briefs
  return Object.values(briefs ?? {}).some((b) => typeof b?.source?.version !== 'number')
}

function readData(h: NapkinHost): Doc {
  const yaml = h.entry('shared/data.yaml')
  const data = (parseYaml(yaml) ?? {}) as Doc & { $schema?: unknown }
  delete data.$schema
  return data
}
