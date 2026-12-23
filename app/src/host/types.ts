// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The contract between the shell and whatever is hosting it.
//
// Every call the UI makes into the host goes through `Host`; nothing in
// `src/` imports `@tauri-apps/api` directly. The desktop implementation maps
// these onto Tauri commands and events; a web build maps the same names onto
// HTTP and a server-sent event stream, and no component changes.

/** App metadata surfaced to the shell (launcher cards, "running an app" chrome). */
export interface AppMeta {
  name: string
  app_id: string
  version: string
  icon?: string | null
}

export interface LineageInfo {
  parent_id: string
  parent_uri: string
  parent_sha256?: string
  delta: string
}

export interface ManifestInfo {
  title: string
  id: string
  version: string
  created_at: string
  updated_at: string
  document_type?: string
  sha256: string
  file_count: number
  lineage?: LineageInfo
  app?: AppMeta
  /** Who the document is for (`manifest.client`), when it has a client. */
  client?: ClientRef
}

export interface OpenResult {
  /** The document's id in its store — a filesystem path on the desktop. */
  path: string
  manifest: ManifestInfo
  validation: string
  has_human_view: boolean
  render_model: 'authored' | 'legacy'
  is_template: boolean
  trusted: boolean
  /** The installed app's version when the view is the library's (napkin-host `view`). */
  view_version?: string | null
}

/** A template app installed in the local library, listed on the launcher. */
export interface InstalledApp {
  app_id: string
  name: string
  version: string
  path: string
  icon?: string | null
  /** Its card on the OS home (`app.home` in its manifest), when it declares one. */
  home?: AppHome | null
  /** The apps whose documents it may link (`app.attach.accepts`); absent from an older host, read as none. */
  attach?: { accepts: string[] } | null
}

/** An app's card on the OS home, in the app's own words (clan-sdk `AppHome`). */
export interface AppHome {
  /** The app's one colour, `#rrggbb`. */
  colour?: string
  /** The card's title, verb first. */
  job?: string
  /** One sentence: the tooltip, and what a screen reader hears. */
  line?: string
  /** The button's words. */
  start?: string
  /** The app's agents, by id (older apps list crew keys); the shell draws each as its role (shell/agents/engine.ts). */
  crew?: string[]
  /** What one document is called, and many. */
  noun?: string[]
  /** A new document's name until it has its own. */
  untitled?: string
  /** The app's own name after "Napkin Studio" in the OS bar: "Research". */
  brand?: string
  /** The CSS font-family that name is set in, when the app has its own face. */
  brand_font?: string
  /** A Google Fonts stylesheet for that face, when the OS does not carry it. */
  brand_font_url?: string
}

/**
 * An installed app that will take the open document as a spin-off source —
 * what "Continue in…" offers. `map` is the dotted key the document's data will
 * be grafted under, when the target app declares one.
 */
export interface SpinoffTarget {
  app_id: string
  name: string
  version: string
  icon?: string | null
  map?: string | null
}

export interface RecentDoc {
  title: string
  path: string
  app_id?: string | null
  updated_at: string
  /** Worked out from its decisions; absent when they could not be read. */
  state?: RecentState | null
}

export interface RecentState {
  /** Things a person must check before the lock, one per place (the document’s own "Needs you"). */
  needs_you: number
  locked: boolean
}

// ── Clients and the library listing (`napkin_host::{clients, listing}`) ──────

/** Who a document is for: the registry's id, and the name it has now. */
export interface ClientRef {
  /** `cli_` and eight lowercase hex digits. */
  id: string
  name: string
}

/** One client of the studio, as the registry holds it. */
export interface ClientRecord {
  id: string
  name: string
  /** One to three characters for the circle. */
  initials: string
  material: ClientMaterial
  /** Who opened it (`human:name@agency`): informational, never a permission. */
  owner: string
  created_at: string
  /** When it was archived; absent while it is live. */
  archived_at?: string | null
  /** The `document_id` of its default Brand Clan (docs/contracts/brand-clan.md section 3). */
  default_brand_clan?: string | null
}

export type ClientMaterial = 'pearl' | 'ceramic' | 'stone' | 'graphite'

// ── Brand Clans (docs/contracts/brand-clan.md; `napkin_host::brand_clan`) ────

export type BrandChangeArea =
  | 'name' | 'note' | 'logo' | 'logo_note' | 'colour' | 'typography' | 'tone' | 'rule'
  | 'imagery_style' | 'imagery_ban' | 'example' | 'source'

/** One difference between two Brand Bibles. `id` is `<area>:<item id>`, or the bare area for a scalar. */
export interface BrandChange {
  id: string
  area: BrandChangeArea
  kind: 'added' | 'changed' | 'removed'
  label: string
  old: unknown
  new: unknown
  text: string
}

export interface BrandLogo { id: string; label: string; variant: 'light' | 'dark' | 'mark' | 'other'; asset?: string; note?: string }
export interface BrandColour { id: string; name: string; hex: string; role?: string }
export interface BrandFace { id: string; family: string; weight?: string; use?: string; role?: 'head' | 'body' | 'other' }
export interface BrandRule { id: string; text: string; kind?: 'do' | 'dont' }
export type BrandPictureRights = 'own' | 'licensed' | 'client_supplied' | 'generated' | 'unknown'
export interface BrandExample { id: string; asset?: string; note?: string; rights?: BrandPictureRights }
export interface BrandSource { file: string; asset?: string; kind?: string; pages?: number; by?: string; at?: string }
export interface BrandFrom { kind: 'create' | 'build' | 'upload' | 'edit' | 'restore'; file?: string; version?: number }

/** A Brand Bible: `shared/data.yaml` without `kit`. */
/** A competitor of the client (Brand Clan phase 2): added by a person, or found by research and taken into a draft by one. */
export interface BrandCompetitor {
  id: string
  name: string
  note?: string
  from?: { kind: 'person' | 'research'; document_id?: string; title?: string; fact_ids?: string[] }
}

export interface BrandBible {
  name: string
  note?: string
  visual?: { logos?: BrandLogo[]; logo_note?: string; colours?: BrandColour[]; typography?: BrandFace[] }
  voice?: { tone?: string; rules?: BrandRule[] }
  imagery?: { style?: string; bans?: string[]; examples?: BrandExample[] }
  source?: BrandSource
  gaps?: { area: string; note: string }[]
  competitors?: BrandCompetitor[]
  previous_work?: unknown[]
  categories_explored?: unknown[]
  likes_dislikes?: unknown[]
  preferences?: Record<string, unknown>
}

export interface BrandClanData extends BrandBible {
  kit: {
    version: number
    published?: { by?: string; at?: string }
    changelog?: { version: number; at: string; by: string; from: BrandFrom; summary: string; changes?: BrandChange[] }[]
  }
}

export interface BrandDraft {
  based_on: number
  from: BrandFrom
  started_by: string
  started_at: string
  edited_by: string[]
  edited_at: string
  candidate: BrandBible
  changes: BrandChange[]
}

export interface BrandPending {
  from_version: number
  at: string
  by: string
  from: BrandFrom
  source: BrandSource | null
  candidate: BrandBible
  changes: BrandChange[]
}

/** One Brand Clan, opened (`get`; any other op that answers a Brand Clan). */
export interface BrandClanView {
  document_id: string
  path: string
  client: ClientRef | null
  name: string
  note: string | null
  version: number
  default: boolean
  readonly: boolean
  shown: { version: number; state: 'published' | 'draft' | 'pending' }
  data: BrandClanData
  draft: BrandDraft | null
  pending: BrandPending | null
  used_by: { path: string; title: string; app_id: string | null; held: number | null; behind: boolean }[]
}

export interface BrandClanSummary {
  document_id: string
  path: string
  name: string
  note: string | null
  version: number
  default: boolean
  updated_at: string
  palette: string[]
  logo: string | null
  source: { file: string } | null
  pending: { from_version: number; changes: number; at: string; by: string; file: string | null } | null
  draft: { based_on: number; changes: number; by: string | null; at: string } | null
}

/** Work whose frozen Brand Clan is older than the Brand Clan's published version: what the Update chip reads. */
export interface BrandBehind {
  path: string
  title: string
  app_id: string | null
  brand_clan: string
  brand_name: string
  held: number
  current: number
}

export interface BrandClanList { default: string | null; items: BrandClanSummary[]; behind: BrandBehind[] }

export interface BrandHistoryEntry {
  version: number
  state: 'published' | 'draft'
  at: string
  by: string
  from: BrandFrom
  summary: string
  changes: BrandChange[]
}

/** The operations of `napkin_host::brand_clan::call`, by the names the contract gives them. */
export type BrandOp =
  | 'list' | 'create' | 'default.set' | 'get' | 'history'
  | 'draft.save' | 'draft.start' | 'draft.discard' | 'publish'
  | 'proposal.set' | 'proposal.accept' | 'proposal.keep' | 'work.update' | 'asset.put'

/** What a person may change on a client. */
export interface ClientPatch {
  name?: string
  initials?: string
  material?: ClientMaterial
}

/** A free-text client name the documents carry, offered to `clients.adopt`. */
export interface LegacyName {
  name: string
  /** How many documents carry it. */
  documents: number
}

/** What `clients.adopt` did. */
export interface Adopted {
  created: ClientRecord[]
  linked: number
}

/** A tool running on a document, as the landing says it. */
export interface RunInfo {
  state: 'idle' | 'working' | 'waiting' | 'failed' | 'done'
  label: string
  /** The stage it is at (`research`, `Layout`), when it says: what the ring shows. */
  stage?: string
  since?: string
  /** Steps done and steps in all, when the job says. */
  progress?: [number, number]
}

/** One piece of work in the library, with who it is for. */
export interface LibraryItem {
  path: string
  app_id: string | null
  title: string
  updated_at: string
  client: ClientRef | null
  state?: RecentState | null
  run: RunInfo | null
  /** Who last wrote it: the signed-in account's username (`name@agency`). Absent from an older host. */
  last_editor?: string
  /** Middleware jobs on it the host has not seen finish: the shell polls each (`settleJob`). */
  jobs?: string[]
}

/** One deleted document, as the client's Trash lists it (`GET /trash`; production-clan-app.md 8a). The details are what it said when it was deleted, and are null for one deleted before they were kept. */
export interface TrashItem {
  path: string
  title: string | null
  app_id: string | null
  client_id: string | null
  /** Who deleted it: the signed-in person's name. */
  by: string | null
  trashed_at: string
  restorable_until: string
}

/** The one Trash for every tool: delete is a move, restore is a move back, for 30 days. There is no permanent delete here. */
export interface TrashApi {
  /** Deleted documents, newest first; `client` narrows to one client's. */
  list(client?: string | null): Promise<TrashItem[]>
  move(path: string): Promise<void>
  restore(path: string): Promise<void>
}

export interface LibraryListing {
  /** Newest first, uncapped, after the filter. */
  items: LibraryItem[]
  /** Documents with no client, whatever the filter. */
  clients_unassigned: number
  /** Set when the client registry could not be read; the names shown are then the documents' own. */
  registry_error?: string
}

export interface LibraryFilter {
  /** A client id. */
  client?: string
  /** An app id. */
  app?: string
}

/** The client registry, through the host. */
export interface ClientsApi {
  /** Live clients in the order made; archived ones too with `includeArchived`. */
  list(includeArchived?: boolean): Promise<ClientRecord[]>
  /** Open a client. A name already in use is refused with the host's words. */
  create(name: string, material?: ClientMaterial): Promise<ClientRecord>
  update(id: string, patch: ClientPatch): Promise<ClientRecord>
  archive(id: string): Promise<ClientRecord>
  restore(id: string): Promise<ClientRecord>
  /** Free-text client names in the documents that no client has yet. */
  legacy(): Promise<LegacyName[]>
  /** Turn chosen free-text names into clients and link the documents that name them. */
  adopt(names: string[]): Promise<Adopted>
}

// ── The decision view (`napkin_host::ops::decisions`) ─────────────────────────

/** One point of evidence, and the ids it rests on. */
export interface ReasonPoint {
  point: string
  cites?: string[]
}

/** A decision's structured reasoning (OS-layer contract §3). */
export interface Reasoning {
  decided: string
  because: ReasonPoint[]
  rejected: { option: string; why: string }[]
  only_option?: string
  certainty: { level: 'high' | 'medium' | 'low' | string; why: string }
  would_change_if: string
  attention?: string
}

/** A decision as the chain holds it. Unknown fields ride along. */
export interface Decision {
  id?: string
  kind?: string
  agent: string
  actor?: string
  handler?: string
  backend?: string
  action: string
  targets?: string[]
  cites?: string[]
  superseded_by?: string
  polarity?: string
  reason_code?: string
  rationale: string
  reasoning?: Reasoning
  timestamp: string
  fields_changed?: string[]
  [extra: string]: unknown
}

/** Why something needs a person. `blocks_lock` items are the lock list. */
export interface AttentionReason {
  code:
    | 'flagged' | 'low_certainty' | 'open_contest' | 'unverified_finding'
    | 'flagged_field' | 'bad_verdict' | 'unmerged_branch'
    // The agents stopped before every part was written; the host cannot tell it from a draft still being written.
    | 'unfinished_draft'
    // A client's answer to the locked document (OS-layer contract §7.5.4).
    | 'client_rejected' | 'client_rejected_parts_unknown' | 'client_change_asked' | 'client_part_suggested'
  text: string
  blocks_lock: boolean
}

export interface AttentionItem extends AttentionReason {
  /** The decision it belongs to, when there is one. */
  decision?: string
  address?: string
  label?: string
  /** A carried item this document cannot settle (a frozen field citing a finding
   *  rejected here, a carried agent branch or merge-report conflict): a person may
   *  set it aside with a written reason (`/acknowledge {target, rationale}`,
   *  OS-layer contract §7.2.1). Absent when false. */
  can_set_aside?: boolean
}

export interface DecisionTarget {
  address: string
  path: string
  label: string
  kind: 'field' | 'contest' | 'finding' | 'fact' | 'decision' | 'document' | 'branch'
  /** False when the address is on another document, carried from upstream. */
  here: boolean
}

export interface DecisionBlock {
  decision: Decision
  who: { kind: 'person' | 'agent'; id: string; name: string; you?: boolean }
  targets: DecisionTarget[]
  attention: AttentionReason[]
  superseded: boolean
}

/** What a cite names, resolved by the host. */
export interface CiteInfo {
  kind:
    | 'fact'
    | 'finding'
    | 'source'
    | 'material'
    | 'passage'
    | 'capture'
    | 'decision'
    | 'person'
    | 'address'
    | 'unknown'
  label: string
  detail?: string
  quote?: string
  /** A fact: its value as a person reads it, and the sources behind it. */
  value?: string
  sources?: string[]
  /** A source the document carries. */
  uri?: string
  publisher?: string
  title?: string
  published_at?: string
  tier?: string
}

/** Where a fact came from (OS-layer contract §8.3). `document` when nothing recorded it. */
export type SourceOrigin = 'research' | 'client' | 'brand' | 'layer' | 'person' | 'document'

/** One review verdict on a fact, finding or field. */
export interface SourceReview {
  verdict: 'verified' | 'rejected' | 'set_aside'
  /** Who, as a person would say it. */
  by: string
  actor?: string
  at?: string
  decision?: string
  note?: string
  /** A later decision replaced it. */
  superseded?: boolean
}

/** The source card for one ref (`GET /cite?ref=`, `POST /cite {refs}`). */
export interface SourceCard extends CiteInfo {
  ref: string
  origin: SourceOrigin
  /** Carried from an upstream document: which one. */
  from?: { document_id: string; title?: string; app_id?: string; version?: string; path?: string }
  /** The latest review that still stands. */
  review?: SourceReview
  /** Every review, newest first: what the card folds under Record. */
  history?: SourceReview[]
}

// ── The Decisions panel's story (features/decisions-panel-plain.clan) ───────
// Structure and facts from the host; the app writes the sentences.

export type StoryWho = { kind: 'person' | 'agent'; id: string; name: string; you?: boolean }
export interface StoryPartRef { path: string; label: string }

export interface StoryRow {
  /** The first decision's id: the key for getStoryRow. */
  id: string
  at: string
  until: string
  who: StoryWho
  agent: string
  kind?: string
  action: string
  /** start, answer, lock, unlock, used, edit, agree, disagree, attach, detach, spinoff, extract, capture, score,
   *  review, questions, draft, rewrite, flag, pass, research, build, finding, other. */
  step: string
  n: number
  tally: Record<string, number>
  written: number
  parts: StoryPartRef[]
  /** Agent rows: earlier agent rows that drafted (0 = the first draft). */
  run: number
  text?: string
  prompt?: boolean
  flags?: string[]
  used_in?: string
  repeats?: number
}

export interface StoryPart {
  path: string
  label: string
  you: number
  agents: number
  flags: number
  last?: StoryWho
  last_at?: string
  now?: string
  confirm?: boolean
}

export interface StoryCostLine { name: string; calls: number; usd: number }
export interface StoryCost {
  total: number
  calls: number
  estimated: boolean
  by_model: StoryCostLine[]
  by_step: StoryCostLine[]
  carried: StoryCostLine[]
}

export interface StoryLinkDoc { document_id: string; title: string; at?: string }

export interface StoryView {
  document_id: string
  version: string
  lock: DecisionsView['lock']
  todo: AttentionItem[]
  /** Oldest first. */
  rows: StoryRow[]
  parts: StoryPart[]
  parts_total: number
  linked: { from: StoryLinkDoc[]; used: StoryLinkDoc[] }
  /** Only when the document records spend. */
  cost?: StoryCost
  unknown?: string[]
  problem?: string
}

export interface StoryStep { at: string; step: string; agent: string; who: StoryWho; n: number; parts: string[]; text?: string }
export interface StoryChange { path: string; label: string; was: string; now: string; why?: string; same?: boolean }
export interface StoryRowDetail {
  steps: StoryStep[]
  changes: StoryChange[]
  qa: { q?: string; a: string }[]
  prompt?: { source: 'brief_input' | 'chat' | 'deck'; text: string; at?: string; cut?: boolean }
}

export interface StoryPartEvent {
  at: string
  row: string
  who: StoryWho
  agent: string
  step: string
  text?: string
  because?: string[]
  ask?: string
  basis?: string
  certainty?: [string, string]
  would_change_if?: string
  together?: string[]
  confirm?: boolean
  same?: boolean
}
export interface StoryPartDetail { path: string; label: string; now?: StoryPartEvent; events: StoryPartEvent[] }

export interface DecisionsView {
  document_id: string
  version: string
  /** Newest first. */
  decisions: DecisionBlock[]
  /** Lock blockers first. */
  attention: AttentionItem[]
  cites: Record<string, CiteInfo>
  lock: {
    can_lock: boolean
    blockers: number
    /** An `approve` of this document holds (§7.1). Absent from an older host. */
    locked?: boolean
    /** Parts reopened for a client's request since the lock (§7.5.6). */
    reopened?: ReopenedPart[]
  }
  /** Client review (§7.5, §8.2 item 6). Absent from an older host. */
  client?: ClientView
  /** Set when the chain could not be read. */
  problem?: string
}

// ── Client review (OS-layer contract §7.5, §8.2) ──────────────────────────────

export type ClientAnswerKind = 'accepted' | 'accepted_with_changes' | 'rejected'
export type ClientReason = 'off_brief' | 'wrong_audience' | 'tone' | 'facts_wrong' | 'budget' | 'other'
export type ClientChannel = 'pasted_email' | 'file' | 'call' | 'none'

/** Who answered, as the recorder typed it. Data, not identity. */
export interface ClientWho {
  name: string
  email?: string
}

/** A part the app declared: a dotted data path and what to call it. */
export interface ClientPartRef {
  address: string
  label: string
  /**
   * Other words the client may call it by (`data-clan-part-aliases`), for the
   * host's matcher. The host adds the label and its last word itself.
   */
  aliases?: string[]
}

export interface ReopenedPart {
  address: string
  label: string
  /** The `unlock`. */
  decision: string
  /** The part answer it was reopened for. */
  answers: string
}

/** One document answer, as `/decisions` reads it. */
export interface ClientAnswerView {
  decision: string
  answer: ClientAnswerKind
  reasons?: ClientReason[]
  /** The client's words, verbatim — or, on a call, the recorder's note of them. */
  said?: string
  client: ClientWho
  channel?: ClientChannel
  evidence: { asset?: string; sha256?: string; strength: 'strong' | 'weaker' }
  recorded_by: { id: string; name: string }
  at: string
  seen: { version: string; doc_hash: string; parts: (ClientPartRef & { part_hash: string })[] }
  /** It answers the version the lock names now. */
  current: boolean
  /** A part answer names it as its review. */
  parts_known: boolean
}

export interface ClientPartView {
  address: string
  label: string
  state: ClientAnswerKind
  decision: string
  review: string
  /** `document`: an accepted document answer marks every part. */
  found_by: 'person' | 'agent' | 'document'
  quote?: string
  /** What the client said about this part, as the recorder typed it under it: verbatim. */
  said?: string
  client: ClientWho
  at: string
  stale: boolean
  answered: boolean
  reopened: boolean
}

/** One of the Knowledge agent's suggestions nobody has confirmed or dismissed yet. */
export interface ClientSuggestionView {
  decision: string
  review: string
  address: string
  label: string
  answer: ClientAnswerKind
  quote: string
}

export interface ClientView {
  /** `POST /client-review` would be accepted now: locked, nothing reopened. */
  available: boolean
  answer: ClientAnswerView | null
  /** Every document answer, newest first. */
  answers: ClientAnswerView[]
  parts: ClientPartView[]
  /** Oldest first. */
  suggestions: ClientSuggestionView[]
}

/** `POST /client-review`. The recorder is whoever is signed in; never sent. */
export interface ClientReviewBody {
  answer: ClientAnswerKind
  client: ClientWho
  reasons?: ClientReason[]
  channel: ClientChannel
  said?: string
  /** `human/assets/<name>`, stored first with `uploadAsset`. */
  asset?: string
  /** The app's whole list, every time. */
  parts: ClientPartRef[]
  /**
   * The parts the recorder marked. `said` is what they typed under the part
   * ("What they said about it"), verbatim; absent when it is only whitespace.
   */
  marked?: { address: string; answer: ClientAnswerKind; said?: string }[]
}

export interface ClientReviewReply {
  ok: boolean
  decision: string
  parts: string[]
  suggestions: {
    /**
     * From the host's own matcher, in the same reply: `none`, nothing was
     * looked for (accepted, parts marked, no parts, no words); `found`, it
     * looked (`decisions` may be empty: no part is named in the words).
     */
    status: 'none' | 'found' | 'unavailable'
    decisions: string[]
    dropped: number
    reason?: string
  }
}

/** `POST /client-review/confirm`: settle a suggestion, or mark a part after the fact. */
export type ClientConfirmBody =
  | { suggestion: string; confirm: boolean; answer?: ClientAnswerKind; rationale?: string; /** confirm only: the part's words, verbatim */ said?: string }
  | { review: string; address: string; answer: ClientAnswerKind; rationale?: string; /** the part's words, verbatim */ said?: string }

export interface ClientConfirmReply {
  ok: boolean
  decision: string
  targets: string[]
}

/** `POST /client-review/reopen`: what edit mode opens with. */
export interface ClientReopenReply {
  ok: boolean
  decision: string
  address: string
  label: string
  /** The part answer the edit answers: send it as the `/edit`'s `answers`. */
  answers: string
  /** "<client> asked: …" — the edit's reason, pre-filled. */
  reason: string
}

/** `POST /upload-asset`. */
export interface UploadedAsset {
  ok: boolean
  internal_path: string
  extracted_chars: number
}

// ── What changed upstream (§8.1, item 6) ──────────────────────────────────────

export interface UpstreamCarried {
  document_id: string
  data_sha256: string
  facts_sha256?: string
  findings_sha256?: string
  sources_sha256?: string
  last_decision?: string
}

export interface UpstreamEntry {
  document_id: string
  direct: boolean
  in_store: boolean
  title?: string
  app_id?: string
  /** What its app calls it ("report", "brief"), when it is in the store. */
  noun?: string | null
  /** Where the shell opens it (the store's id for it); absent when it is not in the store. */
  path?: string
  version?: string
  locked?: boolean
  status: 'current' | 'changed' | 'not_compared' | 'unknown'
  /** `made_from` (the direct parent), `linked` (attached, os-layer §5.7) or `carried` (further upstream). */
  how?: 'made_from' | 'linked' | 'carried'
  /** A linked document: how many times this one took it (1 on link, one more on each update). */
  taken?: number | null
  /** A linked document in the store: how many of its facts and findings this one holds now (what the link brought in). */
  holds?: { facts: number; findings: number }
  changed?: { data: boolean; facts: boolean; findings: boolean; sources: boolean }
  decisions_since?: number | null
  pins?: { id: string; change: 'added' | 'replaced' | 'changed'; label: string; replaced_by?: string }[]
  findings?: { id: string; change: 'added' | 'verified' | 'rejected'; statement: string; reason?: string; cited_by: string[] }[]
  contests?: { id: string; change: 'opened' | 'resolved'; key: string; chosen?: string; resolved_here: boolean }[]
}

export interface UpstreamView {
  document_id: string
  carried: UpstreamCarried | null
  upstream: UpstreamEntry[]
}

// ── Links (os-layer §5.7, §8.1 item 9) ─────────────────────────────────────────

/** A document the open one could link (`GET /attach-targets`). */
export interface AttachTarget {
  app_id: string
  app_name: string
  document_id: string
  title: string
  version?: number | null
  path: string
  updated_at: string
  /** Linked to the open document now. */
  attached: boolean
  /** The open document may hold several of this app at once. */
  many: boolean
  /** The open document is locked, so a link would be refused. */
  locked: boolean
  /** The version the open document holds of it, when linked; a newer `version` is what Update takes. */
  held_version?: number | null
  /** Its client's default Brand Clan: what new work of that client starts on. */
  default?: boolean
  /** A Brand Clan's first colours (at most three, #RRGGBB), for a picker; empty for anything else. */
  swatches?: string[]
  /** Who it is for, as the library names it (the registry's id and name); null when it has no client. */
  client: { id: string; name: string } | null
}

/**
 * What an Update adds to its reply (features/portals-update-feedback.clan): `already` when the
 * source had not moved (nothing written, 200), else the versions as a person counts them (`from`
 * → `to`: 1 when made or linked, one more per Update), the source's decisions since the one taken
 * last (`since`, newest first, backrefs left out) and whether Undo can put it back.
 */
export interface UpdateFacts {
  already?: boolean
  title?: string
  /** Already: how many times it was taken (the "vN" it holds). */
  taken?: number
  /** A linked kit's (Brand Clan, Style Pack) own published version: the one now held. */
  kit_version?: number | null
  /** A linked kit's version held before this Update: Portals counts a kit by its own versions. */
  kit_from?: number | null
  from?: number
  to?: number
  decisions_since?: number
  since?: string[]
  /** The source's decision taken last before this Update: its story after it is what changed. */
  last?: string | null
  undo?: boolean
}

/** `POST /upstream/undo {decision}`: what the document held before that Update, back. */
export interface UndoReply {
  ok: true
  decision: string
  action: string
  undid: string
  document_id?: string | null
}

/** `POST /attach`, `/attach/update` or `/attach/detach`: what was written. */
export interface AttachReply extends UpdateFacts {
  ok: true
  verb?: 'attached' | 'updated' | 'replaced'
  decision: string | null
  action: string
  document_id: string
  version?: string
}

/** One document related to the open one (`GET /related`). */
export interface RelatedDoc {
  document_id: string
  title?: string | null
  app_id?: string | null
  path?: string | null
  how: 'made_from' | 'linked' | 'made_into' | 'linked_in'
  noun?: string | null
  taken?: number | null
  /** A linked kit's (Style Pack, Brand Clan) own published version held, its `kit.version`. */
  kit_version?: number | null
  /** How many times it has been locked (the "v2" a person says), null when it is not locked. */
  lock_number?: number | null
  status?: UpstreamEntry['status'] | null
  /** Upstream: how many of its decisions are newer than the one this took last (backrefs left out). */
  decisions_since?: number | null
  /** Downstream: when it was last written. */
  updated_at?: string | null
}

export interface RelatedView {
  document_id: string
  upstream: RelatedDoc[]
  downstream: RelatedDoc[]
}

/** `POST /upstream/update`: the parent's newer version, taken (Contract 4 §5.5, §8.1 item 8). */
export interface UpstreamUpdateReply extends UpdateFacts {
  ok: true
  /** The one decision written: `update_from_<noun>`; absent when it was current already. */
  decision?: string
  action?: string
  /** The parent taken from, and the version taken. */
  document_id: string
  version: string
  /** How many of the parent's decisions were new here. */
  decisions_taken?: number
}

/**
 * Events the host pushes at the shell. The names are the host's own
 * (`napkin_host::event::HostEvent::name`), so this map and the Rust route
 * table stay in step by construction.
 */
export interface HostEvents {
  /** The OS handed us a .clan to open (double-click, "Open with"). */
  'open-file': string
  /** A launch from inside a CLAN app, or a freshly instantiated document. */
  'clan-open-document': string
  'clan-open-file-request': null
  'clan-request-save': null
  'clan-export-request': { kind: string; filename: string; tmpHtml: string; frame?: string }
  'clan-title-changed': string
  'napkin-notify': { title: string; body: string }
  'clan-theme-changed': Record<string, string>
  /** Informational: a legacy fragment patch was saved. Never save in response (#9).
   * `path` is the document's (`OpenResult.path`): the stream is the workspace's. */
  'clan-patch-saved': { id: string; content: string; path: string }
  /** A document's data changed. `path` names it (`OpenResult.path`); act only on your own. */
  'clan-data-changed': { path: string; [key: string]: unknown }
  /** A Production job finished while the host settled it; its outcome waits in the project's inbox (production.rs). */
  'napkin-job-settled': { doc: string; job: string; state?: unknown }
  // The push events below are napkin-web's own (events.rs, features/catalog-push), not `HostEvent`s: a server
  // that never sends them leaves the shell polling as it always has.
  /** Documents of the library were written, trashed, restored or purged (debounced 250 ms): their paths. */
  'clan-library-changed': { seq: number; gen: number; docs: string[] }
  /** An app was installed or changed: read `/apps` again. */
  'apps-changed': Record<string, never>
  /** The client registry changed: read `/clients` again. */
  'clients-changed': Record<string, never>
  /** A Brand Clan published a new kit. `client` is its client's id, or null when it has none. Shell only. */
  'clan-brand-changed': { client: string | null; document_id: string; kit_version: unknown }
  /** The server could not replay what this tab missed (a new server, too old an id, lag): read everything again. */
  'resync': Record<string, never>
}

export type Unlisten = () => void

/** One document's data facts in a desk answer: its files, its board's counts, its lenses, whether its data is blank. */
export interface DeskData {
  path: string
  version: string
  /** `manifest.file_count`. */
  fileCount: number
  /** `boardCount(data)`. */
  board: { cards: number; themes: number; greenlit: number }
  /** Each lens once, in first-named order, from `lenses_run` and `lenses_skipped`. */
  lenses: { run: string[]; skipped: string[] }
  /** `productionDataBlank(data)`. */
  dataBlank: boolean
}

/** A desk answer whose decision chain read: the facts the desk shows (useDeskFacts). */
export interface DeskFacts extends DeskData {
  /** The newest decision not superseded (else the newest); `you` is the shell's to work out from `actor`. */
  editor: { id: string; kind: string; name: string; actor: string | null; at: string } | null
  /** `needsOf(view)`. */
  calls: (AttentionItem & { by?: 'person' | 'agent' })[]
  /** `thinOf(view.attention)`. */
  thin: { text: string; kind: 'finding' | 'fact' | 'point' }[]
  upstreamChanged: { title: string | null; path: string | null } | null
  locked: boolean
  canLock: boolean
  decisions: number
}

/** One path's desk answer: its facts; its data facts only, when its chain does not read (`problem`); or why it could not be read. */
export type DeskAnswer = DeskFacts | (DeskData & { problem: string }) | { path: string; error: string }

/**
 * Who this page is signed in as: the actor the host records a person's writes
 * under (`Ctx.actor`), which is what the decision view calls "You". Nobody
 * gives the host a name yet, so `name` is null until an account system does.
 */
export interface Person {
  /** `human:<id>`, as the chain records it. */
  actor: string
  id: string
  name: string | null
}

/** A stored document's own routes (`Host.docOps`), on a token of its own. */
export interface DocOps {
  /** The document's manifest as it was opened (its file count says whether anything was added beside the data). */
  manifest?: ManifestInfo
  decisions(): Promise<DecisionsView>
  related(): Promise<RelatedView>
  upstream(): Promise<UpstreamView>
  /** "Looks right" on a finding: `POST /verify`. */
  verify(finding: string, rationale: string): Promise<void>
  /** "Looks right" on an agent's call: `POST /acknowledge`. */
  acknowledge(decision: string): Promise<void>
  /** Its data entry as stored (YAML or JSON text): what a tool home reads its lens coverage from. */
  data(): Promise<string>
  /** Lock it: `POST /approve`. Refused, in the host's words, while its lock list holds. */
  approve(rationale: string): Promise<void>
}

/** What the app frame's page is composed for: everything but the view (napkin-host `frame`). */
export interface FrameOptions {
  /** Which edit bridge: the document's `render_model`. */
  model: 'authored' | 'legacy'
  /** The dogfood build records, and the person agreed: add the frame listener. */
  capture: boolean
  /** Stamped on the page's `<html>`, so a light reader sees no dark flash. */
  theme: 'light' | 'dark'
  /** The document as opened (its sha256): a changed document is a new address. */
  version: string
}

export interface Host {
  // ── Who is here ───────────────────────────────────────────────────────────
  /** The signed-in person, as the host acts for them. Read-only. */
  whoAmI(): Promise<Person>

  // ── Documents ─────────────────────────────────────────────────────────────
  openClan(path: string): Promise<OpenResult>
  openHome(): Promise<OpenResult>
  /** A new document of `appId`, for `clientId` when one is given (`manifest.client`). */
  newDocumentFromApp(appId: string, title: string | null, clientId?: string | null): Promise<OpenResult>
  /** The .clan path the app was launched with, if any. Cleared by reading it. */
  takeLaunchFile(): Promise<string | null>

  // ── Reading the open document ─────────────────────────────────────────────
  getData(): Promise<string>
  /**
   * Every decision in the open document, newest first, with what needs a
   * person and why — derived by the host, the same for every app.
   */
  getDecisions(): Promise<DecisionsView>
  /** The Decisions panel's story: rows and parts, oldest first (`/story`). */
  getStory(): Promise<StoryView>
  /** One row's steps, before → after, answers and prompt (`/story/row`). */
  getStoryRow(id: string): Promise<StoryRowDetail>
  /** One part's history and why it reads as it does (`/story/part`). */
  getStoryPart(path: string): Promise<StoryPartDetail>
  /** A person accepts an agent's call ("Looks right"): `/acknowledge`. */
  acknowledge(decision: string): Promise<void>
  /**
   * A person checks an agent's finding and finds it right: `POST /verify`, the
   * same verification the app's own Verify records ("Looks right" on the
   * Decisions card).
   */
  verify(finding: string, rationale: string): Promise<void>
  /** What changed upstream since this document was spun off (`GET /upstream`). */
  upstream(): Promise<UpstreamView>
  /**
   * Take the direct parent's newer version into this spin-off
   * (`POST /upstream/update`). Refused on a locked document, and when the
   * parent has not changed.
   */
  updateFromUpstream(): Promise<UpstreamUpdateReply>
  /** The documents the open one could link (`GET /attach-targets`); empty when its app links nothing. */
  attachTargets(): Promise<AttachTarget[]>
  /** Link an existing document into the open one (`POST /attach`). Refused on a locked document, in the host's words. */
  attach(documentId: string): Promise<AttachReply>
  /** Take a linked document's newer version (`POST /upstream/update {document_id}`). */
  updateLinked(documentId: string): Promise<AttachReply>
  /** Put back what the open document held before the Update `decision` (`POST /upstream/undo`); refused once it was worked on since. */
  undoUpdate?(decision: string): Promise<UndoReply>
  /** The story of what the open document was made from or links, only after `since` (`GET /upstream/story`); absent where the story is not served. */
  getSourceStory?(documentId: string, since?: string): Promise<StoryView>
  /** Let go of a linked document (`POST /attach/detach`). */
  detach(documentId: string): Promise<AttachReply>
  /** What it was made from and links, and what was made from it or links it (`GET /related`). */
  related(): Promise<RelatedView>
  /** Rename the open document (`POST /set-title`). Absent on a host that cannot. */
  setTitle?(title: string): Promise<void>
  /** The source card for each ref, in one call (`POST /cite`). */
  cites(refs: string[]): Promise<Record<string, SourceCard>>

  // ── Client review (OS-layer contract §7.5) ────────────────────────────────
  /**
   * Record a client's answer to the locked document: `POST /client-review`.
   * The host's matcher suggests which parts it was about in the same reply
   * (shown as the Knowledge agent's; nothing waits on a model).
   */
  clientReview(body: ClientReviewBody): Promise<ClientReviewReply>
  /** Confirm or dismiss one of the Knowledge agent's suggestions, or mark a part after the fact. */
  clientReviewConfirm(body: ClientConfirmBody): Promise<ClientConfirmReply>
  /** "Make this change": reopen the one part a client's answer asked about. */
  clientReviewReopen(answer: string): Promise<ClientReopenReply>
  /** Store a file in the open document (`/upload-asset`) — the client's email or PDF. */
  uploadAsset(name: string, bytes: Uint8Array): Promise<UploadedAsset>

  // ── The render surface ────────────────────────────────────────────────────
  setEditMode(active: boolean): Promise<void>
  savePatch(id: string, content: string): Promise<void>
  /**
   * Origin the sandboxed app frame reaches the clan:// API on. A custom URI
   * scheme on the desktop; a separate sandbox origin on the web, so a
   * third-party app's JS can never touch the shell's own.
   */
  clanOrigin(): string
  /**
   * The web host only: the open document's frame origin after its token was
   * refused as stale (napkin-web keeps tokens in memory, so a deploy ends
   * them). Opens the document again for a new token, unless the open document
   * already has an origin other than `held`. Null when it cannot. The frame's
   * fetch shim asks for it (`clan:token?`) and retries its call once.
   */
  renewToken?(held?: string): Promise<string | null>
  /**
   * How the app frame gets its page. `'url'` means the host serves it and the
   * frame loads it by address (`frameSrc`); `'srcdoc'` means there is no
   * server to serve it from, so it is inlined (`compose`).
   */
  readonly frameLoad: 'url' | 'srcdoc'
  /**
   * The address of the open document's frame page, composed by the host on
   * request (`{clanOrigin}/document?model=&capture=&theme=&v=`): the web and
   * the desktop. Throws on the device host.
   */
  frameSrc(opts: FrameOptions): string
  /**
   * The open document's frame page itself, for a `srcdoc` frame: the device
   * host, composed by the same napkin-host code. Rejects on the others.
   */
  compose(opts: FrameOptions): Promise<string>
  /**
   * Answer a `clan://` request the app frame made, when the shim routes those
   * through the shell instead of the network. Only the serverless host needs
   * this; the others let the frame talk to the host directly.
   */
  handleFromFrame(
    path: string,
    query: string,
    body: Uint8Array,
  ): Promise<{ status: number; headers: [string, string][]; body: Uint8Array }>

  // ── The app library ───────────────────────────────────────────────────────
  listApps(): Promise<InstalledApp[]>
  installApp(srcPath: string): Promise<InstalledApp>
  /** Documents in the store, most recently updated first (the host keeps 12). */
  listRecent(): Promise<RecentDoc[]>
  /**
   * Every piece of work, by client: uncapped, newest first, optionally narrowed
   * to a client and/or an app. Rejects on a host that predates it (the shell
   * then keeps the Launcher as home).
   */
  listLibrary(filter?: LibraryFilter): Promise<LibraryListing>
  /**
   * Poll one middleware job of a document, open or not, the way its page
   * does (`job_status`), so the host lands a change that finished after the
   * page closed. Absent on a host with one document at a time.
   */
  settleJob?(path: string, jobId: string): Promise<unknown>
  /** The client registry. */
  readonly clients: ClientsApi
  /** Delete and restore any document (the library's Trash). Absent on a host with no server-side library. */
  readonly trash?: TrashApi
  /**
   * One Brand Clan operation (docs/contracts/brand-clan.md section 5). `input`
   * carries the route's own keys (`client_id`, `path`, `name`, `version`) and
   * the body; `bytes` is a file for `asset.put`. A refusal rejects with the
   * host's words.
   */
  /** The typed Brand Clan operations (`list`, `get`, `publish`…) over `brandClan`. */
  readonly brandClans: import('./brandClans').BrandApi
  brandClan<T>(op: BrandOp, input: Record<string, unknown>, bytes?: Uint8Array): Promise<T>
  /** An address a picture of a Brand Clan can be shown from (`<img src>`). */
  brandClanAsset(path: string, name: string): Promise<string>
  /**
   * One stored document's own routes, open or not (the desk's Decisions and
   * its Worth a look read and settle calls across documents with it). Absent
   * on a host with one document at a time.
   */
  /** A document's data as JSON (napkin-web GET /d/{doc}/data): the Brand Clans section reads research found competitors from it. Absent where the host has no such route. */
  documentData?(path: string): Promise<{ data: unknown; title?: string }>
  docOps?(path: string): Promise<DocOps>
  /**
   * What the desk and the tool pages show of many documents, in one read (`GET /desk?paths=…`, os-layer §12.7):
   * no frame token, no frame opened. Keyed by path; null when the host has no such route (a server older than
   * the shell), so the caller reads each document as before. Absent on a host with one document at a time.
   */
  desk?(paths: readonly string[]): Promise<Record<string, DeskAnswer> | null>

  // ── Branching one document into another app ───────────────────────────────
  /**
   * Which installed apps have declared they will take the open document as a
   * spin-off source. Empty is a normal answer — it means nothing downstream is
   * installed, not that anything failed.
   */
  spinoffTargets(): Promise<SpinoffTarget[]>
  /**
   * Branch the open document into `appId`, carrying its data and its decision
   * chain, and open the result. `map` overrides the target app's declared graft.
   */
  spinoffDocument(
    appId: string,
    title: string | null,
    map: string | null,
  ): Promise<OpenResult>

  // ── Getting bytes out ─────────────────────────────────────────────────────
  saveClanTo(path: string): Promise<void>
  /** Resolves with the saved file's name when the host delivered it itself (the browser), or nothing when a `clan-export-request` event follows (the desktop). */
  exportCurrent(kind: 'html' | 'pdf', provenance: boolean, noBrand: boolean): Promise<string | void>
  finishExport(kind: string, tmpHtml: string, dest: string): Promise<string>
  /** Ask the user where a .clan or an export should go. `null` if cancelled. */
  pickSaveDestination(defaultName: string, ext: string): Promise<string | null>
  /** Ask the user for a .clan to open. `null` if cancelled. */
  pickClanToOpen(): Promise<string | null>

  // ── The agent ─────────────────────────────────────────────────────────────
  agentEndpoint(): Promise<string>
  agentPrompt(text: string): Promise<unknown>

  // ── Host → shell ──────────────────────────────────────────────────────────
  on<K extends keyof HostEvents>(
    event: K,
    handler: (payload: HostEvents[K]) => void,
  ): Promise<Unlisten>
  /**
   * Whether the host's event stream is live and pushing (features/catalog-push): `true` once it is open and the
   * server's `hello` said `{"push": true}`, `false` when it drops or a later hello says otherwise. Told once at once, then on every change. A
   * host without it (the desktop, the device) never pushes, and the shell polls.
   */
  onStream?(cb: (live: boolean) => void): Promise<Unlisten>
}
