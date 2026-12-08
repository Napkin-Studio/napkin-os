// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! One tenant's catalog, kept current (features/catalog-push.clan): the host's
//! in-memory [`Catalog`] plus everything that needs a filesystem.
//!
//! - **Write hook.** A [`TenantStore`] write listener turns each durable write
//!   into a thin card at once and queues the document for the deriver.
//! - **Deriver.** A per-document coalesced queue, worked one item at a time in
//!   the Background lane: the upstream memo, the children re-queued, the rich
//!   card and the validation (recorded, never refusing anything).
//! - **Boot.** The persisted file (`.napkin/catalog.v<CARD_SCHEMA>.json`) is a
//!   hint: a readdir diff (and, after a deploy handoff or with no hint, an
//!   `open()+fstat` of every file) decides what is read again. Then ready.
//! - **Watch.** Every 10 s, for tenants with a request in the last 10 min: the
//!   documents and apps directories diffed, the client registry `fstat`ed, and
//!   a rotating slice of cards `fstat`ed, which is the only thing that sees an
//!   in-place write (the CLI, `repair_sources.py`) that keeps the inode.
//! - **Persistence.** Flushed at most every 5 min when dirty and on shutdown,
//!   unless the file on disk is a newer boot's; a handoff marker is left for
//!   the next task.
//! - **Audit.** Once a day, at the lowest-traffic hour, every card is compared
//!   with a fresh derive; a mismatch is logged and put right.
//!
//! Nothing here exists while the `catalog` flag is off: the catalog is made on
//! a tenant's first request with it on ([`activate`]), and [`Library::catalog`]
//! answers only while it stays on. Flag off is today's develop.

use std::collections::{BTreeMap, BTreeSet, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::Duration;

use napkin_host::catalog::{Card, Catalog, CARD_SCHEMA, DERIVER_VERSION};
use napkin_host::{Ctx, DocId, Document, Library, PartStore, Stamp, Version};
use serde::{Deserialize, Serialize};

use crate::catalog_change::{CatalogChange, ChangeSink};
use crate::lanes::{blocking, Lane};
use crate::store::{stamp_of, StoreEvent, StoreEventKind, TenantStore};

/// The Brand Clan app.
const BRAND_APP: &str = napkin_host::library::BRAND_APP_ID;
/// The client registry's store id (`clients::registry_id`).
const REGISTRY: &str = "home-clients-v1";
/// How often the watch looks.
pub const WATCH_EVERY: Duration = Duration::from_secs(10);
/// A tenant is watched while it had a request this recently.
pub const WATCH_IDLE_MS: u64 = 10 * 60 * 1000;
/// The catalog is written at most this often while it changes.
pub const FLUSH_EVERY_MS: u64 = 5 * 60 * 1000;
/// Cards `fstat`ed per watch tick, at least.
pub const ROTATE_MIN: usize = 32;
/// The hour (UTC, 0–23) the daily audit runs in: `NAPKIN_CATALOG_AUDIT_HOUR`,
/// default 3 (night in Ireland, morning in India: the quietest overlap).
pub const AUDIT_HOUR_ENV: &str = "NAPKIN_CATALOG_AUDIT_HOUR";

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// This process: a random nonce and when it started. A catalog file names the
/// boot that wrote it; a newer boot's file is never overwritten.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Boot {
    pub nonce: String,
    pub started_at: u64,
}

impl Boot {
    pub fn new() -> Self {
        Self {
            nonce: uuid::Uuid::new_v4().simple().to_string()[..12].to_string(),
            started_at: now_ms(),
        }
    }
}

impl Default for Boot {
    fn default() -> Self {
        Self::new()
    }
}

/// The boot of this process.
pub fn boot() -> &'static Boot {
    static BOOT: OnceLock<Boot> = OnceLock::new();
    BOOT.get_or_init(Boot::new)
}

/// The catalog as kept on disk: a hint, never the truth.
#[derive(Serialize, Deserialize)]
pub struct Persisted {
    pub boot: String,
    pub started_at: u64,
    pub build: String,
    pub deriver_version: u32,
    pub cards: Vec<Card>,
    #[serde(default)]
    pub apps: Vec<Card>,
}

/// `<tenant>/.napkin/catalog.v<CARD_SCHEMA>.json`.
pub fn persisted_path(tenant_root: &Path) -> PathBuf {
    tenant_root
        .join(".napkin")
        .join(format!("catalog.v{CARD_SCHEMA}.json"))
}

#[derive(Default)]
struct Queue {
    order: VecDeque<String>,
    queued: HashSet<String>,
}

/// One tenant's catalog and its upkeep.
pub struct CatalogStore {
    tenant: String,
    root: PathBuf,
    store: Weak<TenantStore>,
    ctx: Ctx,
    catalog: Catalog,
    sink: Arc<dyn ChangeSink>,
    boot: Boot,
    /// The `catalog` flag, as the last request saw it.
    enabled: AtomicBool,
    /// A boot pass is running.
    booting: AtomicBool,
    /// Writes arrived while the flag was off: the next enable reconciles.
    stale: AtomicBool,
    last_request_ms: AtomicU64,
    dirty: AtomicBool,
    last_flush_ms: AtomicU64,
    last_audit_ms: AtomicU64,
    queue: Mutex<Queue>,
    wake: Arc<tokio::sync::Notify>,
    rotate: AtomicUsize,
    registry_stamp: Mutex<Option<Stamp>>,
    /// How many items the deriver has finished (tests wait on it).
    derived: AtomicU64,
}

/// Every catalog made in this process, for the watch.
fn all() -> &'static Mutex<Vec<Weak<CatalogStore>>> {
    static ALL: OnceLock<Mutex<Vec<Weak<CatalogStore>>>> = OnceLock::new();
    ALL.get_or_init(Default::default)
}

/// Turn the catalog on for `store` when `flag` is on: made on the first such
/// request, its boot started in the background. With the flag off nothing is
/// made, and an existing catalog stops answering. Every request calls this
/// (`AppCtx::workspace`); it is a few atomic loads when nothing changes.
pub fn activate(
    store: &Arc<TenantStore>,
    ctx: &Ctx,
    flag: bool,
    sink: &Arc<dyn ChangeSink>,
) -> Option<Arc<CatalogStore>> {
    match store.catalog_store() {
        Some(c) => {
            c.touch(flag);
            Some(c.clone())
        }
        None if !flag => None,
        None => {
            let c = CatalogStore::new(store, ctx.clone(), sink.clone(), boot().clone());
            if store.set_catalog(c.clone()) {
                c.attach(store);
                c.touch(true);
                c.start();
                Some(c)
            } else {
                store.catalog_store().cloned()
            }
        }
    }
}

impl CatalogStore {
    /// A cold catalog for `store`: nothing answers until [`Self::boot_now`] (or
    /// the background boot [`activate`] starts) has run. Not yet listening:
    /// see [`Self::attach`].
    pub fn new(
        store: &Arc<TenantStore>,
        ctx: Ctx,
        sink: Arc<dyn ChangeSink>,
        boot: Boot,
    ) -> Arc<Self> {
        let c = Arc::new(Self {
            tenant: store.tenant(),
            root: store.root().to_path_buf(),
            store: Arc::downgrade(store),
            ctx,
            catalog: Catalog::new(),
            sink,
            boot,
            enabled: AtomicBool::new(false),
            booting: AtomicBool::new(false),
            stale: AtomicBool::new(false),
            last_request_ms: AtomicU64::new(now_ms()),
            dirty: AtomicBool::new(false),
            last_flush_ms: AtomicU64::new(now_ms()),
            last_audit_ms: AtomicU64::new(0),
            queue: Mutex::new(Queue::default()),
            wake: Arc::new(tokio::sync::Notify::new()),
            rotate: AtomicUsize::new(0),
            registry_stamp: Mutex::new(None),
            derived: AtomicU64::new(0),
        });
        all()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push(Arc::downgrade(&c));
        c
    }

    /// Listen to `store`'s writes.
    pub fn attach(self: &Arc<Self>, store: &TenantStore) {
        let me = Arc::downgrade(self);
        store.add_listener(Arc::new(move |e: &StoreEvent| {
            if let Some(me) = me.upgrade() {
                me.on_event(e);
            }
        }));
    }

    /// The catalog itself.
    pub fn catalog(&self) -> &Catalog {
        &self.catalog
    }

    /// The catalog while the flag is on, for [`Library::catalog`].
    pub fn answering(&self) -> Option<&Catalog> {
        self.enabled
            .load(Ordering::Acquire)
            .then_some(&self.catalog)
    }

    /// The flag as a request saw it, and that a request came.
    pub fn touch(self: &Arc<Self>, flag: bool) {
        self.last_request_ms.store(now_ms(), Ordering::Relaxed);
        let was = self.enabled.swap(flag, Ordering::AcqRel);
        if flag && !was && self.stale.swap(false, Ordering::AcqRel) {
            // Back on after writes it did not follow: rebuild before answering.
            self.catalog.set_ready(false);
            self.start();
        }
    }

    pub fn boot_info(&self) -> &Boot {
        &self.boot
    }

    fn store(&self) -> Option<Arc<TenantStore>> {
        self.store.upgrade()
    }

    fn send(&self, change: CatalogChange) {
        self.sink.send(&self.tenant, change);
    }

    /// Start the boot and the deriver in the background, when there is a
    /// runtime to start them on (a test without one calls [`Self::boot_now`]
    /// and [`Self::drain`]).
    pub fn start(self: &Arc<Self>) {
        let Ok(rt) = tokio::runtime::Handle::try_current() else {
            return;
        };
        if !self.booting.swap(true, Ordering::AcqRel) {
            let me = self.clone();
            rt.spawn(async move {
                let m = me.clone();
                blocking(Lane::Background, move || m.boot_now()).await;
                me.booting.store(false, Ordering::Release);
            });
        }
        self.spawn_deriver(&rt);
        start_watch(&rt);
    }

    fn spawn_deriver(self: &Arc<Self>, rt: &tokio::runtime::Handle) {
        static STARTED: OnceLock<Mutex<HashSet<usize>>> = OnceLock::new();
        let key = Arc::as_ptr(self) as usize;
        if !STARTED
            .get_or_init(Default::default)
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(key)
        {
            return;
        }
        let me = Arc::downgrade(self);
        rt.spawn(async move {
            loop {
                let Some(c) = me.upgrade() else { return };
                let next = c.pop();
                match next {
                    Some(path) => {
                        let c2 = c.clone();
                        drop(c);
                        // TODO(phase-0): timing::blocking(Lane::Background) takes a permit per item.
                        blocking(Lane::Background, move || c2.derive_one(&path)).await;
                    }
                    None => {
                        let wake = c.wake.clone();
                        drop(c);
                        wake.notified().await;
                    }
                }
            }
        });
    }

    // ── The write hook ──────────────────────────────────────────────────────

    /// What a durable write means for the catalog. Runs on the writer's
    /// thread, under the document's lock: cheap work only, the rest queued.
    pub fn on_event(&self, e: &StoreEvent) {
        if !self.enabled.load(Ordering::Acquire) {
            self.stale.store(true, Ordering::Release);
            return;
        }
        let path = e.path.as_str();
        match &e.kind {
            StoreEventKind::Written { .. } | StoreEventKind::Restored => {
                if path.starts_with("doc-") {
                    self.thin_now(path);
                } else if path.starts_with("app-") {
                    self.app_now(path);
                } else if path == REGISTRY {
                    *self
                        .registry_stamp
                        .lock()
                        .unwrap_or_else(|e| e.into_inner()) =
                        self.store().and_then(|s| s.stamp(&e.path));
                    self.catalog.note_registry_changed();
                    self.send(CatalogChange::Clients);
                }
            }
            StoreEventKind::Trashed | StoreEventKind::Purged => {
                if self.catalog.remove(path).is_some() {
                    self.dirty.store(true, Ordering::Release);
                    self.send(CatalogChange::Docs(vec![path.to_string()]));
                }
            }
        }
    }

    /// Read `path` again and put its thin card in now; the deriver does the rest.
    fn thin_now(&self, path: &str) -> bool {
        let Some(store) = self.store() else {
            return false;
        };
        let id = DocId::new(path);
        let prev = self.catalog.card(path);
        let card = store.read_stamped(&id).ok().and_then(|(bytes, stamp)| {
            let v = Version::of_archive(&bytes);
            Card::thin_from_bytes(path, &bytes, v, stamp, prev.as_deref())
        });
        match card {
            Some(card) => {
                let brand = brand_moved(prev.as_deref(), &card);
                self.catalog.upsert(card);
                self.push(path);
                self.dirty.store(true, Ordering::Release);
                if let Some(b) = brand {
                    self.send(b);
                }
                self.send(CatalogChange::Docs(vec![path.to_string()]));
                true
            }
            None => {
                if self.catalog.remove(path).is_some() {
                    self.send(CatalogChange::Docs(vec![path.to_string()]));
                }
                false
            }
        }
    }

    /// Read the app template at `path` again.
    fn app_now(&self, path: &str) {
        let Some(store) = self.store() else { return };
        let id = DocId::new(path);
        match store.read_stamped(&id) {
            Ok((bytes, stamp)) => {
                let v = Version::of_archive(&bytes);
                if let Some(c) = Card::thin_from_bytes(path, &bytes, v, stamp, None) {
                    self.catalog.upsert_app(c);
                }
            }
            Err(_) => {
                self.catalog.remove(path);
            }
        }
        self.dirty.store(true, Ordering::Release);
        self.send(CatalogChange::Apps);
    }

    // ── The deriver ─────────────────────────────────────────────────────────

    /// Queue `path` for the deriver (once, however often it is asked).
    pub fn push(&self, path: &str) {
        let mut q = self.queue.lock().unwrap_or_else(|e| e.into_inner());
        if q.queued.insert(path.to_string()) {
            q.order.push_back(path.to_string());
        }
        drop(q);
        self.wake.notify_one();
    }

    fn pop(&self) -> Option<String> {
        let mut q = self.queue.lock().unwrap_or_else(|e| e.into_inner());
        let p = q.order.pop_front()?;
        q.queued.remove(&p);
        Some(p)
    }

    /// Items waiting for the deriver.
    pub fn pending(&self) -> usize {
        self.queue
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .order
            .len()
    }

    /// Work the queue here until it is empty (tests, and a shutdown).
    pub fn drain(&self) {
        while let Some(p) = self.pop() {
            self.derive_one(&p);
        }
    }

    /// One deriver item, in order: the file read; a changed file's whole card
    /// (rich half and validation, which records and never refuses, Production
    /// included); its children re-queued; its upstream memo warmed. A child
    /// queued for its parent's change finds its own card current and only
    /// warms its memo, so a cycle of links stops there.
    pub fn derive_one(&self, path: &str) {
        let Some(store) = self.store() else { return };
        let id = DocId::new(path);
        let Ok((bytes, stamp)) = store.read_stamped(&id) else {
            if self.catalog.remove(path).is_some() {
                self.send(CatalogChange::Docs(vec![path.to_string()]));
            }
            self.derived.fetch_add(1, Ordering::AcqRel);
            return;
        };
        let version = Version::of_archive(&bytes);
        let prev = self.catalog.card(path);
        let current = prev.as_ref().is_some_and(|c| {
            c.version == version.as_str() && c.rich_current().is_some_and(|r| r.validated.is_some())
        });
        let doc = if current {
            Document::from_bytes_with_version(id, bytes, version).ok()
        } else {
            match Card::full_from_bytes(path, bytes, version, stamp, prev.as_deref()) {
                Some((card, doc)) => {
                    let moved = prev.as_ref().map_or(true, |p| p.version != card.version);
                    let brand = brand_moved(prev.as_deref(), &card);
                    let document_id = card.document_id.clone();
                    self.catalog.upsert(card);
                    self.dirty.store(true, Ordering::Release);
                    if moved {
                        if let Some(b) = brand {
                            self.send(b);
                        }
                        self.send(CatalogChange::Docs(vec![path.to_string()]));
                    }
                    for child in self.catalog.children_of(&document_id) {
                        self.push(&child.path);
                    }
                    Some(doc)
                }
                None => {
                    if self.catalog.remove(path).is_some() {
                        self.send(CatalogChange::Docs(vec![path.to_string()]));
                    }
                    None
                }
            }
        };
        if let Some(doc) = doc {
            let m = doc.clan().manifest();
            if self.catalog.ready() && (m.carried().is_some() || !m.attached().is_empty()) {
                napkin_host::library::upstream_status(&*store, &self.ctx, &doc);
            }
        }
        self.derived.fetch_add(1, Ordering::AcqRel);
    }

    /// How many deriver items have finished.
    pub fn derived(&self) -> u64 {
        self.derived.load(Ordering::Acquire)
    }

    // ── Boot ────────────────────────────────────────────────────────────────

    /// Build the catalog: from the hint on disk where the files agree with it,
    /// else by reading them; then mark it ready. Without a hint, or after a
    /// deploy handoff, every file is `open()+fstat`ed first; otherwise a
    /// readdir (name, inode) diff decides, and the full pass runs after ready.
    pub fn boot_now(&self) {
        let Some(store) = self.store() else { return };
        self.catalog.set_ready(false);
        self.boot_apps(&store);
        *self
            .registry_stamp
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = store.stamp(&DocId::new(REGISTRY));

        let hint = self.read_hint();
        let handoff = self.take_handoffs();
        let full = hint.is_none() || handoff;
        let hinted: BTreeMap<String, Card> = match hint {
            Some(p) => {
                let stale_rich = p.deriver_version != DERIVER_VERSION;
                // A newer deriver keeps the thin fields and works the rich
                // ones out again, in the background.
                p.cards
                    .into_iter()
                    .map(|mut c| {
                        if stale_rich {
                            c.rich = None;
                        }
                        (c.path.clone(), c)
                    })
                    .collect()
            }
            None => BTreeMap::new(),
        };
        let on_disk = self.read_documents_dir();
        let names: BTreeSet<&String> = on_disk.keys().collect();
        for p in self.catalog.cards() {
            if !names.contains(&p.path) {
                self.catalog.remove(&p.path);
            }
        }
        for (path, ino) in &on_disk {
            let card = hinted.get(path).filter(|c| {
                let Some(s) = c.stamp else { return false };
                if full {
                    stamp_of(&self.doc_file(path)) == Some(s)
                } else {
                    ino.map_or(true, |i| i == s.inode)
                }
            });
            match card {
                Some(c) => {
                    self.catalog.upsert(c.clone());
                    if c.rich_current().is_none() {
                        self.push(path);
                    }
                }
                None => self.load_full(&store, path),
            }
        }
        self.catalog.set_ready(true);
        self.dirty.store(true, Ordering::Release);
        if !full {
            // The hint agreed by name and inode; now every file, fresh.
            for c in self.catalog.cards() {
                if stamp_of(&self.doc_file(&c.path)) != c.stamp {
                    self.thin_now(&c.path);
                }
            }
        }
    }

    fn load_full(&self, store: &TenantStore, path: &str) {
        let Ok((bytes, stamp)) = store.read_stamped(&DocId::new(path)) else {
            return;
        };
        let v = Version::of_archive(&bytes);
        if let Some((card, _)) = Card::full_from_bytes(path, bytes, v, stamp, None) {
            self.catalog.upsert(card);
        }
    }

    fn boot_apps(&self, store: &TenantStore) {
        let on_disk: BTreeSet<String> = store
            .app_candidates()
            .into_iter()
            .map(|d| d.to_string())
            .collect();
        for c in self.catalog.apps() {
            if !on_disk.contains(&c.path) {
                self.catalog.remove(&c.path);
            }
        }
        for p in on_disk {
            if let Ok((bytes, stamp)) = store.read_stamped(&DocId::new(&p)) {
                let v = Version::of_archive(&bytes);
                if let Some(c) = Card::thin_from_bytes(&p, &bytes, v, stamp, None) {
                    self.catalog.upsert_app(c);
                }
            }
        }
    }

    fn doc_file(&self, path: &str) -> PathBuf {
        let name = path.strip_prefix("doc-").unwrap_or(path);
        self.root.join("documents").join(format!("{name}.clan"))
    }

    fn app_file(&self, path: &str) -> PathBuf {
        let name = path.strip_prefix("app-").unwrap_or(path);
        self.root.join("apps").join(name).join("app.clan")
    }

    /// `documents/` now: each document's id and inode (from the directory
    /// entry, no `stat`).
    fn read_documents_dir(&self) -> BTreeMap<String, Option<u64>> {
        let mut out = BTreeMap::new();
        let Ok(rd) = std::fs::read_dir(self.root.join("documents")) else {
            return out;
        };
        for e in rd.flatten() {
            let name = e.file_name();
            let Some(name) = name.to_str() else { continue };
            let Some(stem) = name.strip_suffix(".clan") else {
                continue;
            };
            if stem.starts_with('.') {
                continue;
            }
            out.insert(crate::store::doc_id(stem).to_string(), dir_ino(&e));
        }
        out
    }

    /// Re-read `documents/` and add a card for every name the catalog does not
    /// know (only those are opened). What the host asks on a lookup miss.
    pub fn rescan(&self) -> usize {
        let Some(store) = self.store() else { return 0 };
        let known = self.catalog.paths();
        let mut added = Vec::new();
        for path in self.read_documents_dir().into_keys() {
            if !known.contains(&path) && self.thin_now(&path) {
                added.push(path);
            }
        }
        let _ = store;
        added.len()
    }

    // ── Persistence ─────────────────────────────────────────────────────────

    fn read_hint(&self) -> Option<Persisted> {
        let bytes = std::fs::read(persisted_path(&self.root)).ok()?;
        serde_json::from_slice(&bytes).ok()
    }

    /// Write the catalog to disk, unless the file there is a newer boot's.
    /// Returns whether it was written.
    pub fn flush(&self) -> bool {
        let path = persisted_path(&self.root);
        if let Some(on_disk) = self.read_hint_meta() {
            if on_disk.1 > self.boot.started_at && on_disk.0 != self.boot.nonce {
                return false;
            }
        }
        let p = Persisted {
            boot: self.boot.nonce.clone(),
            started_at: self.boot.started_at,
            build: env!("CARGO_PKG_VERSION").to_string(),
            deriver_version: DERIVER_VERSION,
            cards: self.catalog.cards().iter().map(|c| (**c).clone()).collect(),
            apps: self.catalog.apps().iter().map(|c| (**c).clone()).collect(),
        };
        let Ok(json) = serde_json::to_vec(&p) else {
            return false;
        };
        self.dirty.store(false, Ordering::Release);
        let ok = write_with_nonce(&path, &json, &self.boot.nonce).is_ok();
        if ok {
            self.last_flush_ms.store(now_ms(), Ordering::Release);
        } else {
            self.dirty.store(true, Ordering::Release);
        }
        ok
    }

    /// `(boot, started_at)` of the file on disk, without its cards.
    fn read_hint_meta(&self) -> Option<(String, u64)> {
        #[derive(Deserialize)]
        struct Meta {
            boot: String,
            started_at: u64,
        }
        let bytes = std::fs::read(persisted_path(&self.root)).ok()?;
        let m: Meta = serde_json::from_slice(&bytes).ok()?;
        Some((m.boot, m.started_at))
    }

    /// On shutdown: flush (unless a newer boot's file is there) and leave
    /// `.napkin/handoff-<boot>` for the next task.
    pub fn shutdown(&self) {
        self.flush();
        let dir = self.root.join(".napkin");
        let _ = std::fs::create_dir_all(&dir);
        let _ = std::fs::write(
            dir.join(format!("handoff-{}", self.boot.nonce)),
            self.boot.started_at.to_string(),
        );
    }

    /// Whether another task left a handoff marker; every marker is taken.
    fn take_handoffs(&self) -> bool {
        let Ok(rd) = std::fs::read_dir(self.root.join(".napkin")) else {
            return false;
        };
        let mut seen = false;
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with("handoff-") {
                seen = true;
                let _ = std::fs::remove_file(e.path());
            }
        }
        seen
    }

    // ── The watch ───────────────────────────────────────────────────────────

    /// One watch tick: directories diffed, the registry and a slice of cards
    /// `fstat`ed, the catalog flushed when due, the audit run when due.
    /// Returns the documents it found changed.
    pub fn tick(&self) -> Vec<String> {
        if !self.enabled.load(Ordering::Acquire) || !self.catalog.ready() {
            return Vec::new();
        }
        let Some(store) = self.store() else {
            return Vec::new();
        };
        let mut changed = Vec::new();
        // documents/
        let on_disk = self.read_documents_dir();
        let cards: BTreeMap<String, Arc<Card>> = self
            .catalog
            .cards()
            .into_iter()
            .map(|c| (c.path.clone(), c))
            .collect();
        for (path, card) in &cards {
            if !on_disk.contains_key(path) && self.catalog.remove(path).is_some() {
                changed.push(path.clone());
            }
            let _ = card;
        }
        for (path, ino) in &on_disk {
            let moved = match cards.get(path) {
                None => true,
                Some(c) => match (ino, c.stamp) {
                    (Some(i), Some(s)) => *i != s.inode,
                    _ => false,
                },
            };
            if moved && self.thin_now(path) {
                changed.push(path.clone());
            }
        }
        // A rotating slice of cards, fstat'ed: an in-place write keeps the inode.
        let all: Vec<Arc<Card>> = self.catalog.cards();
        if !all.is_empty() {
            let n = (all.len() / 30).max(ROTATE_MIN).min(all.len());
            let start = self.rotate.fetch_add(n, Ordering::AcqRel) % all.len();
            for i in 0..n {
                let c = &all[(start + i) % all.len()];
                if changed.contains(&c.path) {
                    continue;
                }
                if stamp_of(&self.doc_file(&c.path)) != c.stamp && self.thin_now(&c.path) {
                    changed.push(c.path.clone());
                }
            }
        }
        // apps/
        let apps_now: BTreeSet<String> = store
            .app_candidates()
            .into_iter()
            .map(|d| d.to_string())
            .collect();
        let mut apps_changed = false;
        for c in self.catalog.apps() {
            if !apps_now.contains(&c.path) {
                self.catalog.remove(&c.path);
                apps_changed = true;
            } else if stamp_of(&self.app_file(&c.path)) != c.stamp {
                self.app_quiet(&store, &c.path);
                apps_changed = true;
            }
        }
        let known: BTreeSet<String> = self.catalog.apps().iter().map(|c| c.path.clone()).collect();
        for p in apps_now.difference(&known) {
            self.app_quiet(&store, p);
            apps_changed = true;
        }
        if apps_changed {
            self.dirty.store(true, Ordering::Release);
            self.send(CatalogChange::Apps);
        }
        // The client registry.
        let reg = store.stamp(&DocId::new(REGISTRY));
        let mut held = self
            .registry_stamp
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if *held != reg {
            *held = reg;
            drop(held);
            self.catalog.note_registry_changed();
            self.send(CatalogChange::Clients);
        } else {
            drop(held);
        }
        if self.dirty.load(Ordering::Acquire)
            && now_ms().saturating_sub(self.last_flush_ms.load(Ordering::Acquire)) >= FLUSH_EVERY_MS
        {
            self.flush();
        }
        if self.audit_due() {
            self.audit();
        }
        changed
    }

    fn app_quiet(&self, store: &TenantStore, path: &str) {
        if let Ok((bytes, stamp)) = store.read_stamped(&DocId::new(path)) {
            let v = Version::of_archive(&bytes);
            if let Some(c) = Card::thin_from_bytes(path, &bytes, v, stamp, None) {
                self.catalog.upsert_app(c);
            }
        }
    }

    /// A request came in the last 10 minutes.
    pub fn recently_used(&self) -> bool {
        now_ms().saturating_sub(self.last_request_ms.load(Ordering::Relaxed)) <= WATCH_IDLE_MS
    }

    // ── The audit ───────────────────────────────────────────────────────────

    fn audit_due(&self) -> bool {
        let hour: u64 = std::env::var(AUDIT_HOUR_ENV)
            .ok()
            .and_then(|v| v.parse().ok())
            .filter(|h| *h < 24)
            .unwrap_or(3);
        let now = now_ms();
        let this_hour = (now / 3_600_000) % 24;
        this_hour == hour
            && now.saturating_sub(self.last_audit_ms.load(Ordering::Acquire)) > 20 * 3_600_000
    }

    /// Compare every card with a fresh derive from its file; put each mismatch
    /// right. Logs `{"kind":"catalog_audit","mismatches":N}` on the timing
    /// target and returns N.
    pub fn audit(&self) -> usize {
        self.last_audit_ms.store(now_ms(), Ordering::Release);
        let Some(store) = self.store() else { return 0 };
        let mut mismatches = 0;
        for c in self.catalog.cards() {
            let Ok((bytes, stamp)) = store.read_stamped(&DocId::new(&c.path)) else {
                self.catalog.remove(&c.path);
                mismatches += 1;
                continue;
            };
            let v = Version::of_archive(&bytes);
            let Some((fresh, _)) = Card::full_from_bytes(&c.path, bytes, v, stamp, Some(&c)) else {
                continue;
            };
            if comparable(&fresh) != comparable(&c) {
                mismatches += 1;
                self.catalog.upsert(fresh);
                self.send(CatalogChange::Docs(vec![c.path.clone()]));
            }
            // Throttled: the audit never takes the CPU from requests.
            std::thread::sleep(Duration::from_millis(2));
        }
        tracing::info!(
            target: crate::timing::TARGET,
            "{}",
            serde_json::json!({"kind": "catalog_audit", "tenant": crate::timing::short_hash(&self.tenant), "mismatches": mismatches})
        );
        mismatches
    }
}

/// A card as the audit compares it: everything but when it was validated.
fn comparable(c: &Card) -> serde_json::Value {
    let mut c = c.clone();
    if let Some(r) = c.rich.as_mut() {
        r.validated = None;
    }
    c.stamp = None;
    serde_json::to_value(c).unwrap_or_default()
}

/// The Brand event a card change owes, when a Brand Clan's `kit_version` moved.
fn brand_moved(prev: Option<&Card>, next: &Card) -> Option<CatalogChange> {
    if next.app_id.as_deref() != Some(BRAND_APP) {
        return None;
    }
    if prev.is_some_and(|p| p.kit_version == next.kit_version) {
        return None;
    }
    next.kit_version.map(|v| CatalogChange::Brand {
        client: next.client.as_ref().map(|c| c.id.clone()),
        document_id: next.document_id.clone(),
        kit_version: v.to_string(),
    })
}

#[cfg(unix)]
fn dir_ino(e: &std::fs::DirEntry) -> Option<u64> {
    use std::os::unix::fs::DirEntryExt as _;
    Some(e.ino())
}

#[cfg(not(unix))]
fn dir_ino(_e: &std::fs::DirEntry) -> Option<u64> {
    None
}

/// Temp file named for this boot, fsync, rename over `target`, fsync the
/// directory: a crashed flush never leaves half a catalog, and two boots
/// never write the same temp file.
fn write_with_nonce(target: &Path, bytes: &[u8], nonce: &str) -> std::io::Result<()> {
    use std::io::Write as _;
    let dir = target.parent().unwrap_or(Path::new("."));
    std::fs::create_dir_all(dir)?;
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("catalog");
    let tmp = dir.join(format!(".{name}.{nonce}.tmp"));
    let written = (|| {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        std::fs::rename(&tmp, target)
    })();
    if written.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    written?;
    if let Ok(d) = std::fs::File::open(dir) {
        let _ = d.sync_all();
    }
    Ok(())
}

/// The one watch task of this process: every [`WATCH_EVERY`], each catalog
/// that is on and was used lately gets a [`CatalogStore::tick`] in the
/// Background lane.
fn start_watch(rt: &tokio::runtime::Handle) {
    static STARTED: AtomicBool = AtomicBool::new(false);
    if STARTED.swap(true, Ordering::AcqRel) {
        return;
    }
    rt.spawn(async {
        let mut every = tokio::time::interval(WATCH_EVERY);
        every.tick().await;
        loop {
            every.tick().await;
            let live: Vec<Arc<CatalogStore>> = {
                let mut list = all().lock().unwrap_or_else(|e| e.into_inner());
                list.retain(|w| w.strong_count() > 0);
                list.iter().filter_map(Weak::upgrade).collect()
            };
            for c in live {
                if !c.enabled.load(Ordering::Acquire) || !c.recently_used() {
                    continue;
                }
                blocking(Lane::Background, move || {
                    c.tick();
                })
                .await;
            }
        }
    });
}

/// Flush every catalog of this process and leave the handoff markers: the
/// shutdown hook (`AppCtx::on_shutdown`).
pub fn shutdown_all() {
    let live: Vec<Arc<CatalogStore>> = all()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .filter_map(Weak::upgrade)
        .collect();
    for c in live {
        c.shutdown();
    }
}
