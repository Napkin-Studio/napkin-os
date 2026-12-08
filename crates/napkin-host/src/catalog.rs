// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The tenant's catalog: one [`Card`] per document, kept current by the write
//! path, so the library-wide routes answer from memory instead of opening
//! every document (features/catalog-push.clan).
//!
//! The packed `.clan` files stay the truth. A card is derived from one file and
//! is disposable: a card that is missing, or whose version is not the file's,
//! is worked out again from the file. Nothing here touches a filesystem (the
//! browser build keeps it); the web layer feeds it (`catalog_store.rs`):
//!
//! - a write listener turns each stored file into a thin card
//!   ([`Card::thin_from_bytes`], cheap: the manifest, and the chain only when
//!   it must) and [`Catalog::upsert`]s it; a trash or purge
//!   [`Catalog::remove`]s it;
//! - a deriver works out each card's rich half ([`Card::derive`], one parse
//!   of the chain and the data) and [`Catalog::set_rich`]s it;
//! - once every document has a card, it marks the catalog [`Catalog::set_ready`].
//!
//! A route uses the catalog only through [`crate::store::Library::catalog`]
//! and only when it is [`Catalog::ready`]; otherwise it scans as it always has.
//! A cold catalog never answers.
//!
//! Where two documents share a `document_id` (legal after an upload), the
//! first match is the one with the smallest path: the scan's first match is
//! the store's listing order, which a filesystem does not fix, so the catalog
//! makes it deterministic.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};

use clan_sdk::{ClanFile, ClientRef, DecisionChain};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::ctx::Ctx;
use crate::document::{Document, Version};
use crate::library::RecentState;
use crate::listing::RunInfo;
use crate::ops::members::{FACTS, FINDINGS, SOURCES};
use crate::store::{DocId, PartStore};

pub use crate::store::Stamp;

/// The shape of a [`Card`] as kept on disk. Bump it when a field changes
/// meaning or a reader would misread an older file; the persisted catalog of
/// another schema is not read.
pub const CARD_SCHEMA: u32 = 1;

/// The version of [`Card::derive`] and the thin derivation. Bump it when what
/// a card says about a file changes: a catalog kept on disk by an older
/// deriver keeps its thin fields and re-derives the rich ones.
pub const DERIVER_VERSION: u32 = 1;

/// The first 16 hex digits of [`deriver_src_hash`] over this file as it was
/// when [`DERIVER_VERSION`] and [`CARD_SCHEMA`] were last set. A test fails
/// when this file changes without this being updated, which is the moment to
/// ask whether either must be bumped.
pub const DERIVER_SRC_HASH: &str = "11eec1f0e4bcc1b1";

/// The hash [`DERIVER_SRC_HASH`] records: of `src` (this file's text), its
/// own line left out, line endings ignored.
pub fn deriver_src_hash(src: &str) -> String {
    let kept: Vec<&str> = src
        .lines()
        .filter(|l| !l.contains(concat!("DERIVER_SRC_", "HASH: &str")))
        .collect();
    let full = clan_sdk::hash::sha256_prefixed(kept.join("\n").as_bytes());
    full.trim_start_matches("sha256:")
        .chars()
        .take(16)
        .collect()
}

const DATA: &str = "shared/data.yaml";

/// A document another links in, as the linking document holds it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Link {
    pub document_id: String,
    pub app_id: String,
    /// The linked document's `kit.version` taken, when it declares one.
    pub held: Option<u64>,
}

/// What the deriver works out from a whole document: the chain and the data,
/// parsed once.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Rich {
    /// The version these were derived from; a card whose version differs
    /// has none that is current.
    pub for_version: String,
    pub deriver_version: u32,
    /// What the desk counts ([`crate::library::RecentState`]); `None` when the
    /// chain does not read.
    pub state: Option<RecentState>,
    /// What the document records about a run (Deck Maker's `data.run`).
    pub run: Option<RunInfo>,
    /// The newest person to write a decision, `human:` left off.
    pub last_editor: Option<String>,
    pub locked: bool,
    /// How many decisions the chain holds.
    pub decisions: usize,
    /// `clan_sdk::validate`'s display string, once the deriver has run it.
    #[serde(default)]
    pub validated: Option<String>,
}

/// One document as the catalog knows it. The thin half comes from the bytes
/// in hand at a write; the rich half ([`Rich`]) from the deriver.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Card {
    /// The store's id for it.
    pub path: String,
    pub document_id: String,
    /// `manifest.id`: the revision.
    pub revision: String,
    pub app_id: Option<String>,
    pub app_name: Option<String>,
    pub app_version: Option<String>,
    /// What one document of its app is called (`app.home.noun[0]`).
    pub noun: Option<String>,
    /// `manifest.document_type`.
    pub kind: Option<String>,
    pub title: String,
    pub client: Option<ClientRef>,
    pub created_at: String,
    pub updated_at: String,
    /// A fork branch.
    pub fork: bool,
    /// A template (`document_type: template`).
    pub template: bool,
    /// `None` when the document is work whatever its app marks as a look;
    /// otherwise the top-level data keys that are not looks of its own
    /// schema. It is blank when its app's template marks all of them
    /// ([`Card::is_blank_with`]).
    pub blank_rest: Option<Vec<String>>,
    /// A template's look keys (`x-clan-appearance`); empty otherwise.
    pub looks: Vec<String>,
    /// The free-text client name its data gives, when it has no client.
    pub legacy_name: Option<String>,
    /// The store id `lineage.parent_uri` names, for a spin-off.
    pub parent: Option<String>,
    /// What it was made from (`lineage.carried`).
    pub carried: Option<clan_sdk::Carried>,
    /// What is linked into it (`lineage.attached`).
    pub attached: Vec<Link>,
    /// `sha256:` of each member a link or a spin-off compares
    /// (`shared/data.yaml`, facts, findings, sources), by archive path.
    pub members: BTreeMap<String, String>,
    /// The archive's version (its sha256).
    pub version: String,
    /// The file as a fresh descriptor saw it when this card was made.
    pub stamp: Option<Stamp>,
    /// The tenant its chain names (the newest decision with an org).
    pub org: Option<String>,
    /// A Brand Clan's first colours.
    pub swatches: Vec<String>,
    /// `data.kit.version`, when the document declares one.
    pub kit_version: Option<u64>,
    #[serde(default)]
    pub rich: Option<Rich>,
}

impl Card {
    /// A thin card from a file's bytes: about what a manifest read costs,
    /// plus the chain only when it must be read (a new document, or one that
    /// may still be blank). `prev` is the card the catalog held for the same
    /// path, whose org is carried over. `None` when the bytes are not a CLAN
    /// archive (the scan skips such a file too).
    pub fn thin_from_bytes(
        path: &str,
        bytes: &[u8],
        version: Version,
        stamp: Option<Stamp>,
        prev: Option<&Card>,
    ) -> Option<Card> {
        let clan = ClanFile::from_bytes(bytes.to_vec()).ok()?;
        Some(Self::thin_from_clan(path, &clan, version, stamp, prev))
    }

    /// [`Self::thin_from_bytes`] for an archive already parsed.
    pub fn thin_from_clan(
        path: &str,
        clan: &ClanFile,
        version: Version,
        stamp: Option<Stamp>,
        prev: Option<&Card>,
    ) -> Card {
        let m = clan.manifest();
        let document_id = m.document_id().to_string();
        let template = m.document_type.as_deref() == Some("template");
        let mut chain: Option<DecisionChain> = None;
        let entries = clan.entry_paths();
        let entries_ok = entries.is_ok();
        let paths: Vec<String> = entries.unwrap_or_default();

        let blank_rest = blank_rest(clan, &mut chain, &paths, entries_ok);
        // A tenant's documents are written under its own org, so a card's org,
        // once known, is carried; a document that named none yet is read again.
        let org = match prev.filter(|p| p.document_id == document_id && p.org.is_some()) {
            Some(p) => p.org.clone(),
            None => {
                let chain = chain.get_or_insert_with(|| crate::library::chain_of(clan));
                chain
                    .decisions
                    .iter()
                    .find_map(|d| d.scope.as_ref().and_then(|s| s.org.clone()))
            }
        };

        let app = m.app.as_ref();
        let is_brand = app.is_some_and(|a| a.app_id == crate::library::BRAND_APP_ID);
        let mut members = BTreeMap::new();
        for p in [DATA, FACTS.path, FINDINGS.path, SOURCES.path] {
            if !paths.iter().any(|e| e == p) {
                continue;
            }
            let sha = m
                .file_by_path(p)
                .filter(|f| !f.linked)
                .and_then(|f| f.sha256.clone())
                .or_else(|| {
                    clan.read_entry(p)
                        .ok()
                        .map(|b| clan_sdk::hash::sha256_prefixed(&b))
                });
            if let Some(sha) = sha {
                members.insert(p.to_string(), sha);
            }
        }
        // `kit.version` is read only where it can be: a Brand Clan, or data
        // with a top-level `kit` key (a style pack).
        let kit_version = if is_brand || has_top_level_key(clan, "kit") {
            crate::library::kit_version(clan)
        } else {
            None
        };

        Card {
            path: path.to_string(),
            document_id,
            revision: m.id.clone(),
            app_id: app.map(|a| a.app_id.clone()),
            app_name: app.map(|a| a.name.clone()),
            app_version: app.map(|a| a.version.clone()),
            noun: app
                .and_then(|a| a.home.as_ref())
                .and_then(|h| h.noun.first().cloned()),
            kind: m.document_type.clone(),
            title: m.title.clone(),
            client: m.client.clone(),
            created_at: m.created_at.clone(),
            updated_at: m.updated_at.clone(),
            fork: m.fork.is_some(),
            template,
            blank_rest,
            looks: if template {
                crate::ops::edit::clan_appearance_keys(clan)
                    .into_iter()
                    .collect()
            } else {
                Vec::new()
            },
            legacy_name: if m.client.is_none() {
                crate::clients::legacy_name(clan)
            } else {
                None
            },
            parent: m
                .carried()
                .and(m.lineage.as_ref())
                .and_then(|l| crate::library::parse_source_uri(&l.parent_uri).ok())
                .map(|(id, _)| id.to_string()),
            carried: m.carried().cloned(),
            attached: m
                .attached()
                .iter()
                .map(|a| Link {
                    document_id: a.carried.document_id.clone(),
                    app_id: a.app_id.clone(),
                    held: a.version,
                })
                .collect(),
            members,
            version: version.as_str().to_string(),
            stamp,
            org,
            swatches: if is_brand {
                crate::library::brand_swatches(clan)
            } else {
                Vec::new()
            },
            kit_version,
            rich: prev
                .filter(|p| p.version == version.as_str())
                .and_then(|p| p.rich.clone()),
        }
    }

    /// A whole card from a file's bytes: the thin half, the rich half and the
    /// validation, from one parse; and the snapshot it was read as (for
    /// reading only: its signature is not checked). What the deriver and a
    /// boot pass make. `None` when the bytes are not a CLAN archive.
    pub fn full_from_bytes(
        path: &str,
        bytes: Vec<u8>,
        version: Version,
        stamp: Option<Stamp>,
        prev: Option<&Card>,
    ) -> Option<(Card, Document)> {
        let clan = ClanFile::from_bytes(bytes).ok()?;
        let mut card = Self::thin_from_clan(path, &clan, version.clone(), stamp, prev);
        let doc = Document::for_reading(DocId::new(path), clan, version);
        let mut rich = Self::derive(&doc);
        rich.validated = Some(Self::validation_of(&doc));
        card.rich = Some(rich);
        Some((card, doc))
    }

    /// The rich half of a card for `doc`: what the desk and the library list
    /// show, from one parse of its chain and its data. Replaces the separate
    /// parses the listing did per document (`recent_state`, `run_of`,
    /// `last_editor`). Always the whole chain and data: a card is never
    /// patched by decision count, because a look roll or a compression
    /// rewrites old entries.
    pub fn derive(doc: &Document) -> Rich {
        let chain = crate::ops::decisions::chain_for_view(doc.clan());
        let data = crate::ops::read::data_raw(doc);
        Self::derive_parsed(doc, &chain, &data)
    }

    /// [`Self::derive`] from a chain and data already parsed.
    pub fn derive_parsed(
        doc: &Document,
        chain: &Result<DecisionChain, String>,
        data: &Value,
    ) -> Rich {
        let view = crate::ops::decisions::decisions_parsed(doc, chain, data).ok();
        Rich {
            for_version: doc.version().as_str().to_string(),
            deriver_version: DERIVER_VERSION,
            state: view.as_ref().and_then(crate::library::recent_state_of),
            run: crate::listing::run_in(data),
            last_editor: chain.as_ref().ok().and_then(|c| {
                c.decisions
                    .iter()
                    .find_map(|d| d.actor.as_deref()?.strip_prefix("human:").map(String::from))
            }),
            locked: view.as_ref().is_some_and(|v| v.lock.locked),
            decisions: chain.as_ref().map_or(0, |c| c.decisions.len()),
            validated: None,
        }
    }

    /// `clan_sdk::validate`'s display string for `doc`: what the open path
    /// tells the shell, recorded by the deriver, never refusing anything.
    pub fn validation_of(doc: &Document) -> String {
        clan_sdk::validate(doc.clan()).display()
    }

    pub fn id(&self) -> DocId {
        DocId::new(self.path.clone())
    }

    pub fn version(&self) -> Version {
        Version::new(self.version.clone())
    }

    /// The rich half, when it was derived from this card's version by this
    /// deriver.
    pub fn rich_current(&self) -> Option<&Rich> {
        self.rich
            .as_ref()
            .filter(|r| r.for_version == self.version && r.deriver_version == DERIVER_VERSION)
    }

    /// Blank (not work yet) when its app's template marks `template_looks`
    /// as looks: `library::is_blank_in`, from the card.
    pub fn is_blank_with(&self, template_looks: &[String]) -> bool {
        self.blank_rest
            .as_ref()
            .is_some_and(|rest| rest.iter().all(|k| template_looks.contains(k)))
    }

    /// It belongs to another tenant than the one `ctx` acts for
    /// (`library::foreign`, from the card).
    pub fn foreign_to(&self, ctx: &Ctx) -> bool {
        match (&ctx.scope.org, &self.org) {
            (Some(ours), Some(theirs)) => ours != theirs,
            _ => false,
        }
    }

    /// The `document_id`s this document links to or was made from.
    fn parents(&self) -> impl Iterator<Item = &str> {
        self.carried
            .as_ref()
            .map(|c| c.document_id.as_str())
            .into_iter()
            .chain(self.attached.iter().map(|a| a.document_id.as_str()))
    }
}

/// `library::is_blank_with` as far as a document's own archive can say it:
/// `None` when it is work whatever looks its app marks, else the top-level
/// data keys that are not looks of its own schema.
fn blank_rest(
    clan: &ClanFile,
    chain: &mut Option<DecisionChain>,
    paths: &[String],
    entries_ok: bool,
) -> Option<Vec<String>> {
    let m = clan.manifest();
    if m.document_type.as_deref() == Some("template") {
        return None;
    }
    let title = m.title.trim();
    if !title.is_empty() && m.app.as_ref().map_or(true, |a| a.name != title) {
        return None;
    }
    let chain = chain.get_or_insert_with(|| crate::library::chain_of(clan));
    if chain
        .decisions
        .iter()
        .any(|d| !clan_sdk::decision::is_look_action(&d.action))
    {
        return None;
    }
    if chain.decisions.is_empty() && m.updated_at != m.created_at {
        return None;
    }
    let added = !entries_ok || paths.iter().any(|p| p.starts_with("human/assets/"));
    if added {
        return None;
    }
    let own = crate::ops::edit::clan_appearance_keys(clan);
    match clan.read_entry(DATA) {
        Err(_) => Some(Vec::new()),
        Ok(b) => match serde_yaml::from_slice::<serde_yaml::Value>(&b) {
            Ok(serde_yaml::Value::Null) => Some(Vec::new()),
            Ok(serde_yaml::Value::Mapping(map)) => {
                let mut rest = Vec::new();
                for k in map.keys() {
                    let k = k.as_str()?;
                    if !own.contains(k) {
                        rest.push(k.to_string());
                    }
                }
                Some(rest)
            }
            _ => None,
        },
    }
}

/// Whether `shared/data.yaml` has a line that starts `<key>:`: a top-level
/// key as YAML block style writes it. Cheaper than a parse, and only ever
/// used to decide whether a parse is needed.
fn has_top_level_key(clan: &ClanFile, key: &str) -> bool {
    let Ok(b) = clan.read_entry(DATA) else {
        return false;
    };
    let needle = format!("{key}:");
    b.split(|c| *c == b'\n')
        .any(|line| line.starts_with(needle.as_bytes()))
}

/// What [`Catalog::upstream_memo`] keeps for one document: `upstream_status`
/// for its version against the versions its ancestors were at.
#[derive(Debug, Clone)]
pub struct UpstreamMemo {
    pub version: String,
    pub org: Option<String>,
    /// The ancestors it names, in `upstream_status` order of discovery.
    pub ids: Vec<String>,
    /// Where each of `ids` was found, and at what version; `None` when the
    /// store did not hold it.
    pub parents: Vec<Option<(String, String)>>,
    pub value: Arc<Value>,
}

/// The key `attach_targets` is memoised under.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttachKey {
    pub version: String,
    pub org: Option<String>,
    /// Each accepted app, and its generation.
    pub apps: Vec<(String, u64)>,
    pub registry: RegistryKey,
}

/// What the client registry is at: its file's stamp, when the store has one,
/// and the catalog's own registry generation.
// TODO(phase-0): registry_gen
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RegistryKey {
    pub stamp: Option<Stamp>,
    pub gen: u64,
}

/// The client registry as the library reads it: by id, or why it did not read.
pub type Registry = Result<HashMap<String, crate::clients::ClientRecord>, String>;

/// A small least-recently-used map, by path.
struct Lru<V> {
    cap: usize,
    tick: u64,
    map: HashMap<String, (u64, V)>,
}

impl<V: Clone> Lru<V> {
    fn new(cap: usize) -> Self {
        Self {
            cap,
            tick: 0,
            map: HashMap::new(),
        }
    }

    fn get(&mut self, k: &str) -> Option<V> {
        self.tick += 1;
        let tick = self.tick;
        let e = self.map.get_mut(k)?;
        e.0 = tick;
        Some(e.1.clone())
    }

    fn put(&mut self, k: String, v: V) {
        self.tick += 1;
        self.map.insert(k, (self.tick, v));
        if self.map.len() > self.cap {
            if let Some(oldest) = self
                .map
                .iter()
                .min_by_key(|(_, (t, _))| *t)
                .map(|(k, _)| k.clone())
            {
                self.map.remove(&oldest);
            }
        }
    }

    fn remove(&mut self, k: &str) {
        self.map.remove(k);
    }
}

/// How many memo entries of each kind a tenant keeps.
pub const MEMO_CAP: usize = 512;

#[derive(Default)]
struct Inner {
    docs: BTreeMap<String, Arc<Card>>,
    apps: BTreeMap<String, Arc<Card>>,
    by_id: HashMap<String, BTreeSet<String>>,
    by_app: HashMap<String, BTreeSet<String>>,
    /// Parent `document_id` → the paths of documents made from or linking it.
    children: HashMap<String, BTreeSet<String>>,
    by_version: HashMap<String, String>,
    app_gens: HashMap<String, u64>,
}

impl Inner {
    fn index(&mut self, c: &Card) {
        self.by_id
            .entry(c.document_id.clone())
            .or_default()
            .insert(c.path.clone());
        if let Some(app) = &c.app_id {
            self.by_app
                .entry(app.clone())
                .or_default()
                .insert(c.path.clone());
        }
        for p in c.parents() {
            self.children
                .entry(p.to_string())
                .or_default()
                .insert(c.path.clone());
        }
        self.by_version.insert(c.version.clone(), c.path.clone());
    }

    fn unindex(&mut self, c: &Card) {
        fn drop_from(m: &mut HashMap<String, BTreeSet<String>>, k: &str, path: &str) {
            if let Some(set) = m.get_mut(k) {
                set.remove(path);
                if set.is_empty() {
                    m.remove(k);
                }
            }
        }
        drop_from(&mut self.by_id, &c.document_id, &c.path);
        if let Some(app) = &c.app_id {
            drop_from(&mut self.by_app, app, &c.path);
        }
        for p in c.parents() {
            drop_from(&mut self.children, p, &c.path);
        }
        if self.by_version.get(&c.version) == Some(&c.path) {
            self.by_version.remove(&c.version);
        }
    }

    fn bump_app(&mut self, app: Option<&str>, gen: u64) {
        if let Some(app) = app {
            self.app_gens.insert(app.to_string(), gen);
        }
    }

    fn cards(&self, paths: Option<&BTreeSet<String>>) -> Vec<Arc<Card>> {
        paths
            .into_iter()
            .flatten()
            .filter_map(|p| self.docs.get(p).cloned())
            .collect()
    }
}

/// One tenant's cards and their indexes, in memory. Thread-safe; holds no
/// file handles.
pub struct Catalog {
    inner: RwLock<Inner>,
    ready: AtomicBool,
    gen: AtomicU64,
    registry_gen: AtomicU64,
    upstream: Mutex<Lru<Arc<UpstreamMemo>>>,
    attach: Mutex<Lru<(AttachKey, Arc<Vec<crate::library::AttachTarget>>)>>,
    registry: Mutex<Option<(RegistryKey, Arc<Registry>)>>,
}

impl Default for Catalog {
    fn default() -> Self {
        Self::new()
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Catalog {
    /// An empty, cold catalog: it answers nothing until [`Self::set_ready`].
    pub fn new() -> Self {
        Self {
            inner: RwLock::new(Inner::default()),
            ready: AtomicBool::new(false),
            gen: AtomicU64::new(0),
            registry_gen: AtomicU64::new(0),
            upstream: Mutex::new(Lru::new(MEMO_CAP)),
            attach: Mutex::new(Lru::new(MEMO_CAP)),
            registry: Mutex::new(None),
        }
    }

    fn read(&self) -> std::sync::RwLockReadGuard<'_, Inner> {
        self.inner.read().unwrap_or_else(|e| e.into_inner())
    }

    fn write(&self) -> std::sync::RwLockWriteGuard<'_, Inner> {
        self.inner.write().unwrap_or_else(|e| e.into_inner())
    }

    /// Every document has a card: routes may answer from it.
    pub fn ready(&self) -> bool {
        self.ready.load(Ordering::Acquire)
    }

    /// Say whether routes may answer from the catalog. The web layer sets it
    /// once its first full pass is done, and clears it to fall back to the scan.
    pub fn set_ready(&self, ready: bool) {
        self.ready.store(ready, Ordering::Release);
    }

    /// Bumped by every change to a card: a memo keyed on it is stale when it
    /// moves.
    pub fn gen(&self) -> u64 {
        self.gen.load(Ordering::Acquire)
    }

    /// The generation at which a card of `app` (a document or its template)
    /// last changed; 0 when none ever has.
    pub fn app_gen(&self, app: &str) -> u64 {
        self.read().app_gens.get(app).copied().unwrap_or(0)
    }

    /// The catalog's own count of client registry changes.
    // TODO(phase-0): registry_gen
    pub fn registry_gen(&self) -> u64 {
        self.registry_gen.load(Ordering::Acquire)
    }

    /// The client registry was written (or a watch saw it change).
    // TODO(phase-0): registry_gen
    pub fn note_registry_changed(&self) {
        self.registry_gen.fetch_add(1, Ordering::AcqRel);
        *lock(&self.registry) = None;
        self.gen.fetch_add(1, Ordering::AcqRel);
    }

    fn bump(&self) -> u64 {
        self.gen.fetch_add(1, Ordering::AcqRel) + 1
    }

    /// Put a document's card in, replacing what the catalog held at its path.
    /// A rich half derived from the same version is kept.
    pub fn upsert(&self, card: Card) -> Arc<Card> {
        self.put(card, false).0
    }

    /// [`Self::upsert`] for a card made from a read that may have raced a
    /// write: the card the catalog holds is kept when it comes from a newer
    /// file (a different stamp with a later mtime), so an older read never
    /// puts back what a writer had moved past. Returns the card held after,
    /// and whether `card` went in.
    pub fn upsert_fresher(&self, card: Card) -> (Arc<Card>, bool) {
        self.put(card, true)
    }

    fn put(&self, mut card: Card, only_if_fresher: bool) -> (Arc<Card>, bool) {
        if only_if_fresher {
            let inner = self.read();
            if let Some(held) = inner.docs.get(&card.path) {
                if newer_file(held.stamp, card.stamp) {
                    return (held.clone(), false);
                }
            }
        }
        let gen = self.bump();
        let mut inner = self.write();
        if only_if_fresher {
            // Again under the write lock: a writer may have got in between.
            if let Some(held) = inner.docs.get(&card.path) {
                if newer_file(held.stamp, card.stamp) {
                    return (held.clone(), false);
                }
            }
        }
        let old = inner.docs.remove(&card.path);
        if let Some(old) = &old {
            if card.rich.is_none() && old.version == card.version {
                card.rich = old.rich.clone();
            }
            inner.unindex(old);
            inner.bump_app(old.app_id.as_deref(), gen);
        }
        inner.bump_app(card.app_id.as_deref(), gen);
        inner.index(&card);
        let card = Arc::new(card);
        inner.docs.insert(card.path.clone(), card.clone());
        (card, true)
    }

    /// Put an installed app's template card in (`apps/<app>/app.clan`).
    pub fn upsert_app(&self, card: Card) -> Arc<Card> {
        let gen = self.bump();
        let mut inner = self.write();
        if let Some(old) = inner.apps.get(&card.path).cloned() {
            inner.bump_app(old.app_id.as_deref(), gen);
        }
        inner.bump_app(card.app_id.as_deref(), gen);
        let card = Arc::new(card);
        inner.apps.insert(card.path.clone(), card.clone());
        card
    }

    /// Forget the card at `path` (trashed, purged, or gone from disk).
    pub fn remove(&self, path: &str) -> Option<Arc<Card>> {
        let gen = self.bump();
        let mut inner = self.write();
        let old = inner.docs.remove(path).or_else(|| inner.apps.remove(path));
        if let Some(old) = &old {
            inner.unindex(old);
            inner.bump_app(old.app_id.as_deref(), gen);
        }
        drop(inner);
        lock(&self.upstream).remove(path);
        lock(&self.attach).remove(path);
        old
    }

    /// Record the rich half for `path`, when the card there is still at
    /// `version`. Returns whether it was recorded. A validation already
    /// recorded for the version is kept.
    pub fn set_rich(&self, path: &str, version: &Version, mut rich: Rich) -> bool {
        let mut inner = self.write();
        let Some(card) = inner.docs.get(path) else {
            return false;
        };
        if card.version != version.as_str() {
            return false;
        }
        if rich.validated.is_none() {
            rich.validated = card
                .rich
                .as_ref()
                .filter(|r| r.for_version == card.version)
                .and_then(|r| r.validated.clone());
        }
        let mut next = (**card).clone();
        next.rich = Some(rich);
        inner.docs.insert(path.to_string(), Arc::new(next));
        true
    }

    /// Record `clan_sdk::validate`'s display string for `path` at `version`.
    pub fn set_validated(&self, path: &str, version: &Version, validated: String) -> bool {
        let mut inner = self.write();
        let Some(card) = inner.docs.get(path) else {
            return false;
        };
        if card.version != version.as_str() {
            return false;
        }
        let mut next = (**card).clone();
        match next.rich.as_mut().filter(|r| r.for_version == next.version) {
            Some(r) => r.validated = Some(validated),
            None => return false,
        }
        inner.docs.insert(path.to_string(), Arc::new(next));
        true
    }

    /// The display string `clan_sdk::validate` gave for the document at
    /// `version`, when the deriver has recorded it.
    pub fn validated(&self, version: &Version) -> Option<String> {
        let inner = self.read();
        let path = inner.by_version.get(version.as_str())?;
        let card = inner.docs.get(path)?;
        card.rich
            .as_ref()
            .filter(|r| r.for_version == version.as_str())
            .and_then(|r| r.validated.clone())
    }

    /// The document card at `path`.
    pub fn card(&self, path: &str) -> Option<Arc<Card>> {
        self.read().docs.get(path).cloned()
    }

    /// The app template card at `path` (`Library::app_template`).
    pub fn app(&self, path: &str) -> Option<Arc<Card>> {
        self.read().apps.get(path).cloned()
    }

    /// Every document card, by path.
    pub fn cards(&self) -> Vec<Arc<Card>> {
        self.read().docs.values().cloned().collect()
    }

    /// Every app template card, by path.
    pub fn apps(&self) -> Vec<Arc<Card>> {
        self.read().apps.values().cloned().collect()
    }

    /// Every path the catalog holds a card for, documents and apps.
    pub fn paths(&self) -> BTreeSet<String> {
        let inner = self.read();
        inner
            .docs
            .keys()
            .chain(inner.apps.keys())
            .cloned()
            .collect()
    }

    /// The documents with `document_id`, by path: the first is the one a
    /// route takes.
    pub fn by_document_id(&self, document_id: &str) -> Vec<Arc<Card>> {
        let inner = self.read();
        inner.cards(inner.by_id.get(document_id))
    }

    /// The documents of `app`, by path.
    pub fn by_app(&self, app: &str) -> Vec<Arc<Card>> {
        let inner = self.read();
        inner.cards(inner.by_app.get(app))
    }

    /// The documents made from `document_id` or linking it, by path.
    pub fn children_of(&self, document_id: &str) -> Vec<Arc<Card>> {
        let inner = self.read();
        inner.cards(inner.children.get(document_id))
    }

    /// The look keys the template at `path` marks; empty when there is none.
    pub fn template_looks(&self, path: &str) -> Vec<String> {
        self.read()
            .apps
            .get(path)
            .map(|c| c.looks.clone())
            .unwrap_or_default()
    }

    /// Drop every memo (upstream, attach targets, registry): they are worked
    /// out again as routes ask. For memory pressure, and for tests that
    /// measure a cold answer.
    pub fn forget_memos(&self) {
        *lock(&self.upstream) = Lru::new(MEMO_CAP);
        *lock(&self.attach) = Lru::new(MEMO_CAP);
        *lock(&self.registry) = None;
    }

    /// What `upstream_status` last worked out for `path`.
    pub fn upstream_memo(&self, path: &str) -> Option<Arc<UpstreamMemo>> {
        lock(&self.upstream).get(path)
    }

    pub fn set_upstream_memo(&self, path: &str, memo: UpstreamMemo) {
        lock(&self.upstream).put(path.to_string(), Arc::new(memo));
    }

    /// What `attach_targets` last answered for `path`, when it was worked out
    /// under `key`.
    pub fn attach_memo(
        &self,
        path: &str,
        key: &AttachKey,
    ) -> Option<Arc<Vec<crate::library::AttachTarget>>> {
        lock(&self.attach)
            .get(path)
            .filter(|(k, _)| k == key)
            .map(|(_, v)| v)
    }

    pub fn set_attach_memo(
        &self,
        path: &str,
        key: AttachKey,
        targets: Arc<Vec<crate::library::AttachTarget>>,
    ) {
        lock(&self.attach).put(path.to_string(), (key, targets));
    }

    /// The client registry as last read under `key`.
    pub fn registry_memo(&self, key: &RegistryKey) -> Option<Arc<Registry>> {
        lock(&self.registry)
            .as_ref()
            .filter(|(k, _)| k == key)
            .map(|(_, r)| r.clone())
    }

    pub fn set_registry_memo(&self, key: RegistryKey, registry: Arc<Registry>) {
        *lock(&self.registry) = Some((key, registry));
    }

    /// Read `path` from `store` again and put what it holds now in: a new thin
    /// card (or none, when it is gone or not a CLAN archive) and its rich
    /// half. What a route does when a card is missing its rich half or its
    /// file has moved on; the web layer's deriver does the same in the
    /// background.
    pub fn refresh(&self, store: &dyn PartStore, path: &str) -> Option<Arc<Card>> {
        let id = DocId::new(path);
        let Ok((bytes, stamp)) = store.read_stamped(&id) else {
            self.remove(path);
            return None;
        };
        let version = Version::of_archive(&bytes);
        let prev = self.card(path);
        let Ok(clan) = ClanFile::from_bytes(bytes) else {
            self.remove(path);
            return None;
        };
        let thin = Card::thin_from_clan(path, &clan, version.clone(), stamp, prev.as_deref());
        let doc = Document::for_reading(id, clan, version.clone());
        let mut card = thin;
        if card.rich_current().is_none() {
            card.rich = Some(Card::derive(&doc));
        }
        // A writer may have moved the file on since it was read: never put an
        // older card back over the one its write made.
        Some(self.upsert_fresher(card).0)
    }
}

/// `held` comes from a later file than `next`: both stamped, different, and
/// `held` modified later.
fn newer_file(held: Option<Stamp>, next: Option<Stamp>) -> bool {
    match (held, next) {
        (Some(h), Some(n)) => h != n && h.mtime_ns > n.mtime_ns,
        _ => false,
    }
}

/// A card with its rich half current: the card as held, or, when its rich
/// half is missing or from another version, the document read again
/// ([`Catalog::refresh`]). `None` when the document is gone.
pub fn with_rich(catalog: &Catalog, store: &dyn PartStore, card: Arc<Card>) -> Option<Arc<Card>> {
    if card.rich_current().is_some() {
        return Some(card);
    }
    catalog.refresh(store, &card.path)
}
