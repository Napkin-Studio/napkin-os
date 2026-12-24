// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! One tenant's documents, addressed by opaque ids.
//!
//! The desktop's `FsStore` makes a [`DocId`] a filesystem path, which is right
//! there — the user picks files and the shell hands the path back. On the web a
//! document id travels in URLs and comes from a browser, so a path would be
//! both a traversal hazard and a leak of the server's layout. Here an id is an
//! opaque `<kind>-<name>` token this module alone knows how to resolve, and
//! everything lives under the tenant's own directory:
//!
//! ```text
//! <root>/<tenant>/documents/<slug>.clan     doc-<slug>
//! <root>/<tenant>/apps/<app_id>/app.clan    app-<app_id>
//! <root>/<tenant>/home-<version>.clan       home-<version>
//! ```
//!
//! That the same handlers serve both shapes is the whole point of splitting
//! storage into a `PartStore` and a `Library`.

use std::collections::HashMap;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use napkin_host::{
    Base, BlobInfo, BlobStore, Change, DocId, HostError, HostResult, Library, PartStore, Stamp,
    Version,
};

/// What a trashed document said about itself, and who trashed it.
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct TrashNote {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub app_id: Option<String>,
    #[serde(default)]
    pub client_id: Option<String>,
    #[serde(default)]
    pub by: Option<String>,
}

/// One durable change to a tenant's documents, as the write listeners hear it.
#[derive(Debug, Clone)]
pub struct StoreEvent {
    /// The tenant's directory name.
    pub tenant: String,
    /// The tenant's directory.
    pub tenant_root: PathBuf,
    /// The document's id in this store (`doc-…`, `app-…`, `home-…`).
    pub path: DocId,
    pub kind: StoreEventKind,
}

#[derive(Debug, Clone)]
pub enum StoreEventKind {
    /// The bytes are on disk: `version` is the version of the bytes actually
    /// stored, `stamp` the file as a fresh descriptor sees it after the write.
    Written {
        version: Version,
        stamp: Option<Stamp>,
    },
    Trashed,
    Restored,
    Purged,
}

/// A write listener: called on the blocking thread after every durable write.
pub type StoreListener = Arc<dyn Fn(&StoreEvent) + Send + Sync>;

pub struct TenantStore {
    root: PathBuf,
    /// One lock per document path: the version check and the write are one
    /// critical section, so two writers from the same version cannot both win.
    locks: Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>,
    /// The tenant's catalog, once the `catalog` flag has been on for one of
    /// its requests (`catalog_store.rs`). Never set while the flag is off.
    catalog: std::sync::OnceLock<Arc<crate::catalog_store::CatalogStore>>,
    /// Bytes of documents (`doc-…`) read from disk, for tests and logs.
    doc_bytes_read: AtomicU64,
    /// Counts this process's completed writes to the tenant (documents, templates, trash). A read cached or
    /// shared across requests is keyed by it, so no request is ever answered from work that began before a
    /// write it should see (features/phase-0a.clan).
    writes: AtomicU64,
    /// What each kind of write changes, for caches and `ETag`s that answer before any work.
    gens: Gens,
    /// Told about every durable write, after it lands (see [`StoreEvent`]).
    listeners: std::sync::RwLock<Vec<Listener>>,
    /// The deployment's flags, shared with `AppCtx` so a reload reaches every
    /// tenant; [`Self::prepare`] reads `slim_page`. None
    /// in a store made without them: nothing is slimmed.
    flags: Option<Arc<parking_lot::RwLock<crate::flags::Flags>>>,
}

/// A function told about every durable write of a tenant, on the thread that wrote (a blocking thread).
pub type Listener = StoreListener;

/// A tenant's write generations (features/phase-0b-gens.clan). Each moves after a write of its kind lands,
/// never before, so a cache keyed by them is never older than a write a request should see.
#[derive(Default)]
pub struct Gens {
    /// Any library document written, trashed or restored.
    pub doc: AtomicU64,
    /// Any app template installed or removed.
    pub apps: AtomicU64,
    /// The client registry.
    pub registry: AtomicU64,
    per_app: Mutex<HashMap<String, u64>>,
}

impl Gens {
    fn get(a: &AtomicU64) -> u64 {
        a.load(std::sync::atomic::Ordering::SeqCst)
    }
    fn bump(a: &AtomicU64) {
        a.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }
    /// Documents written, trashed or restored.
    pub fn doc(&self) -> u64 {
        Self::get(&self.doc)
    }
    /// Templates installed or removed.
    pub fn apps(&self) -> u64 {
        Self::get(&self.apps)
    }
    /// The client registry.
    pub fn registry(&self) -> u64 {
        Self::get(&self.registry)
    }
    /// Writes touching `app`'s documents or template.
    pub fn app(&self, app: &str) -> u64 {
        self.per_app
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(app)
            .copied()
            .unwrap_or(0)
    }
    fn bump_app(&self, app: Option<&str>) {
        if let Some(app) = app {
            *self
                .per_app
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .entry(app.to_string())
                .or_default() += 1;
        }
    }
}

/// Distinguishes the temp files of concurrent writers within one process.
static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// 16 hex digits drawn once per process, the boot nonce of temp file names.
/// Temp files carry it, not the PID: the tasks of a deploy overlap each start
/// at PID 1 and write the same EFS directories (features/slim-raw-copy, blob
/// safety).
pub fn boot_nonce() -> &'static str {
    static BOOT: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    BOOT.get_or_init(|| uuid::Uuid::new_v4().simple().to_string()[..16].to_string())
}

/// A temp file name no other writer uses, in this process or another:
/// `.{stem}.{boot nonce}-{seq}.tmp`. It starts with a dot and ends in `.tmp`,
/// so no listing takes it for a document, a snapshot or a stored file.
pub fn temp_name(stem: &str) -> String {
    format!(
        ".{stem}.{}-{}.tmp",
        boot_nonce(),
        TMP_SEQ.fetch_add(1, Ordering::Relaxed)
    )
}

impl TenantStore {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            locks: Mutex::new(HashMap::new()),
            writes: AtomicU64::new(0),
            gens: Gens::default(),
            listeners: std::sync::RwLock::new(Vec::new()),
            flags: None,
            catalog: std::sync::OnceLock::new(),
            doc_bytes_read: AtomicU64::new(0),
        }
    }

    /// Give this store its catalog; `false` when it has one already.
    pub fn set_catalog(&self, c: Arc<crate::catalog_store::CatalogStore>) -> bool {
        self.catalog.set(c).is_ok()
    }

    /// The tenant's catalog, when one was made (whether or not it may answer).
    pub fn catalog_store(&self) -> Option<&Arc<crate::catalog_store::CatalogStore>> {
        self.catalog.get()
    }

    /// How many bytes of documents this store has read from disk.
    pub fn document_bytes_read(&self) -> u64 {
        self.doc_bytes_read.load(Ordering::Relaxed)
    }

    fn count_read(&self, id: &DocId, n: usize) {
        if id.as_str().starts_with("doc-") {
            self.doc_bytes_read.fetch_add(n as u64, Ordering::Relaxed);
        }
    }

    /// Where `id` lives on disk, or a refusal (see `path_for`).
    pub fn file_of(&self, id: &DocId) -> HostResult<PathBuf> {
        self.path_for(id)
    }

    /// The tenant this store holds: its directory's name.
    pub fn tenant(&self) -> String {
        self.root
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default()
    }

    /// Read the slim switches from `flags` on every write.
    pub fn with_flags(mut self, flags: Arc<parking_lot::RwLock<crate::flags::Flags>>) -> Self {
        self.flags = Some(flags);
        self
    }

    /// Whether `slim_page` is on now.
    fn slim_page(&self) -> bool {
        self.flags.as_ref().is_some_and(|f| f.read().slim_page)
    }

    /// The tenant's write generations.
    pub fn gens(&self) -> &Gens {
        &self.gens
    }

    /// Be told about every durable write of this tenant, after it lands.
    pub fn add_listener(&self, listener: Listener) {
        self.listeners
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .push(listener);
    }

    fn tell(&self, path: &DocId, kind: StoreEventKind) {
        let listeners = self
            .listeners
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if listeners.is_empty() {
            return;
        }
        let event = StoreEvent {
            tenant: self.tenant(),
            tenant_root: self.root.clone(),
            path: path.clone(),
            kind,
        };
        for l in listeners {
            // A listener is told, never trusted: one that panics does not undo or fail the write.
            if std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| l(&event))).is_err() {
                tracing::warn!(path = %event.path, "a store listener panicked");
            }
        }
    }

    /// How many writes this process has completed for the tenant.
    pub fn generation(&self) -> u64 {
        self.writes.load(std::sync::atomic::Ordering::SeqCst)
    }

    fn wrote(&self) {
        self.writes
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }

    /// Move the generations a write of `id` changes (features/phase-0b-gens.clan): a document moves `doc` and
    /// its app's; a template moves `apps` and that app's; the client registry moves `registry`.
    fn after_write(&self, id: &DocId, bytes: &[u8]) {
        let name = id.as_str();
        let app_of = || {
            clan_sdk::ClanFile::from_bytes(bytes.to_vec())
                .ok()
                .and_then(|c| c.manifest().app.as_ref().map(|a| a.app_id.clone()))
        };
        if name.starts_with("doc-") {
            Gens::bump(&self.gens.doc);
            self.gens.bump_app(app_of().as_deref());
        } else if name.starts_with("app-") {
            Gens::bump(&self.gens.apps);
            self.gens.bump_app(app_of().as_deref());
        } else if name.starts_with("home-clients-") {
            Gens::bump(&self.gens.registry);
        }
        self.wrote();
    }

    /// Move a document to the trash (see [`Self::trash_inner`]).
    pub fn trash(&self, id: &DocId, now_ms: u128, by: Option<&str>) -> HostResult<()> {
        let app = self.trash_inner(id, now_ms, by)?;
        Gens::bump(&self.gens.doc);
        self.gens.bump_app(app.as_deref());
        self.wrote();
        self.tell(id, StoreEventKind::Trashed);
        Ok(())
    }

    /// Bring a document back from the trash (see [`Self::restore_inner`]).
    pub fn restore(&self, id: &DocId) -> HostResult<()> {
        let app = self.restore_inner(id)?;
        Gens::bump(&self.gens.doc);
        self.gens.bump_app(app.as_deref());
        self.wrote();
        self.tell(id, StoreEventKind::Restored);
        Ok(())
    }

    /// This tenant's directory.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// The stored form of `bytes`, about to be written as `path`: called by
    /// [`PartStore::apply`] before the version check and the durable write, and
    /// the place any blob put of that write happens. The bytes unchanged
    /// unless a flag says otherwise.
    ///
    /// With `slim_page` on, a library document of the apps
    /// [`napkin_host::view::SLIM_APPS`] names is kept slim
    /// ([`napkin_host::view::slim_form`]): its page goes into this tenant's
    /// file store. Never an app template or the home page (not `doc-`), and
    /// never Production, whose bytes are exact by contract (not in
    /// `SLIM_APPS`). A document that cannot be slimmed is stored whole:
    /// slimming never costs a save. `slim_summary` is not this function's: the
    /// save that writes `shared/data.yaml` leaves the summary out
    /// ([`napkin_host::view::stores_summary`]).
    pub fn prepare(&self, path: &DocId, bytes: Vec<u8>) -> HostResult<Vec<u8>> {
        if !self.slim_page() || !path.as_str().starts_with("doc-") {
            return Ok(bytes);
        }
        match napkin_host::view::slim_form(&bytes, self) {
            Ok(Some(slim)) => Ok(slim),
            Ok(None) => Ok(bytes),
            Err(e) => {
                tracing::warn!(doc = %path, error = %e, "stored whole: no slim form");
                Ok(bytes)
            }
        }
    }

    /// Whether [`Self::prepare`] can change anything now: when not, a write
    /// stores the change's bytes without copying them.
    fn prepares(&self) -> bool {
        self.slim_page()
    }

    /// [`PartStore::apply`] without [`Self::prepare`]: the change's bytes are
    /// stored exactly as given, whatever the flags say. For an upload, the
    /// file a person handed in (features/slim-raw-copy P7): it downloads
    /// byte for byte as it came until its first save, which slims it like
    /// any other.
    pub fn apply_as_given(&self, change: &Change) -> HostResult<Version> {
        Ok(self.write(change, false)?.0)
    }

    /// [`PartStore::apply`], with the bytes it stored when they are not the
    /// change's own.
    fn apply_kept(&self, change: &Change) -> HostResult<(Version, Option<Vec<u8>>)> {
        self.write(change, true)
    }

    /// The one write: `change` checked against the version on disk and
    /// stored durably, in its stored form when `prepare` is set.
    fn write(&self, change: &Change, prepare: bool) -> HostResult<(Version, Option<Vec<u8>>)> {
        let prepared = if prepare && self.prepares() {
            Some(self.prepare(&change.doc, change.bytes.clone())?)
        } else {
            None
        }
        .filter(|b| *b != change.bytes);
        let stored: &[u8] = prepared.as_deref().unwrap_or(&change.bytes);
        let path = self.path_for(&change.doc)?;
        let lock = self.lock_for(&path);
        let _held = lock.lock().unwrap_or_else(|p| p.into_inner());
        let current = match std::fs::read(&path) {
            Ok(b) => Some(Version::of_archive(&b)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(HostError::internal(e.to_string())),
        };
        match (&change.base, &current) {
            (Base::Absent, Some(latest)) => {
                return Err(HostError::conflict_with_latest(
                    format!("{} already exists", change.doc),
                    latest.as_str(),
                ))
            }
            (Base::At(_), None) => {
                return Err(HostError::not_found(format!(
                    "{}: no such document",
                    change.doc
                )))
            }
            (Base::At(v), Some(latest)) if v != latest => {
                return Err(HostError::conflict_with_latest(
                    "This project was saved from somewhere else since you opened it.",
                    latest.as_str(),
                ))
            }
            _ => {}
        }
        let dir = path.parent().expect("a document path has a parent");
        std::fs::create_dir_all(dir).map_err(|e| HostError::internal(e.to_string()))?;
        write_durably(dir, &path, stored)?;
        let version = match &prepared {
            Some(b) => Version::of_archive(b),
            None => change.archive_version(),
        };
        crate::timing::note_written(stored.len());
        self.after_write(&change.doc, stored);
        self.tell(
            &change.doc,
            StoreEventKind::Written {
                version: version.clone(),
                stamp: stamp_of(&path),
            },
        );
        Ok((version, prepared))
    }

    /// Where this tenant's snapshots live (never listed in the library).
    pub fn snapshots_dir(&self) -> PathBuf {
        self.root.join("snapshots")
    }

    /// When `id` was last written, as milliseconds since the epoch.
    pub fn saved_at_ms(&self, id: &DocId) -> Option<u128> {
        let m = std::fs::metadata(self.path_for(id).ok()?).ok()?;
        m.modified()
            .ok()?
            .duration_since(std::time::UNIX_EPOCH)
            .ok()
            .map(|d| d.as_millis())
    }

    /// Where deleted documents wait: `<tenant>/trash/<unix-ms>-<slug>.clan`.
    fn trash_dir(&self) -> PathBuf {
        self.root.join("trash")
    }

    /// Move a document to the trash and say when (ms since the epoch).
    /// Only `doc-` documents: an app template or the home page is never trashed.
    /// What the Trash page shows (title, tool, client, who) is read from the
    /// document and kept beside it in `<ms>-<slug>.json`.
    fn trash_inner(
        &self,
        id: &DocId,
        now_ms: u128,
        by: Option<&str>,
    ) -> HostResult<Option<String>> {
        if !id.as_str().starts_with("doc-") {
            return Err(HostError::bad_request("only a document can be deleted"));
        }
        let path = self.path_for(id)?;
        let lock = self.lock_for(&path);
        let _held = lock.lock().unwrap_or_else(|p| p.into_inner());
        if !path.is_file() {
            return Err(HostError::not_found(format!("{id}: no such document")));
        }
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("doc.clan");
        let dir = self.trash_dir();
        let io = |e: std::io::Error| HostError::internal(e.to_string());
        std::fs::create_dir_all(&dir).map_err(io)?;
        let note = std::fs::read(&path)
            .ok()
            .and_then(|b| clan_sdk::ClanFile::from_bytes(b).ok())
            .map(|c| {
                let m = c.manifest();
                TrashNote {
                    title: Some(m.title.clone()),
                    app_id: m.app.as_ref().map(|a| a.app_id.clone()),
                    client_id: m.client.as_ref().map(|r| r.id.clone()),
                    by: by.map(String::from),
                }
            })
            .unwrap_or(TrashNote {
                by: by.map(String::from),
                ..TrashNote::default()
            });
        // The note first: a trashed document without one still lists (as
        // untitled), a note without a document is never read.
        if let Ok(json) = serde_json::to_vec(&note) {
            let stem = name.strip_suffix(".clan").unwrap_or(name);
            let _ = std::fs::write(dir.join(format!("{now_ms}-{stem}.json")), json);
        }
        std::fs::rename(&path, dir.join(format!("{now_ms}-{name}"))).map_err(io)?;
        sync_dir(&dir);
        if let Some(d) = path.parent() {
            sync_dir(d);
        }
        Ok(note.app_id)
    }

    /// Every trashed document, as `(id, trashed_at_ms)`, newest first. A
    /// document trashed twice (restored in between) lists once per trashing.
    pub fn trashed(&self) -> Vec<(DocId, u128)> {
        let Ok(rd) = std::fs::read_dir(self.trash_dir()) else {
            return Vec::new();
        };
        let mut out: Vec<(DocId, u128)> = rd
            .flatten()
            .filter_map(|e| {
                let n = e.file_name().into_string().ok()?;
                let stem = n.strip_suffix(".clan")?;
                let (ms, slug) = stem.split_once('-')?;
                Some((doc_id(slug), ms.parse().ok()?))
            })
            .collect();
        out.sort_by_key(|(_, ms)| std::cmp::Reverse(*ms));
        out
    }

    /// What was kept about the copy of `id` trashed at `ms`, if anything.
    pub fn trash_note(&self, id: &DocId, ms: u128) -> TrashNote {
        let slug = id.as_str().trim_start_matches("doc-");
        std::fs::read(self.trash_dir().join(format!("{ms}-{slug}.json")))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    /// Put the newest trashed copy of `id` back. A 409 when a document of that
    /// id is in the library already, a 404 when nothing of it is in the trash.
    fn restore_inner(&self, id: &DocId) -> HostResult<Option<String>> {
        let path = self.path_for(id)?;
        let lock = self.lock_for(&path);
        let _held = lock.lock().unwrap_or_else(|p| p.into_inner());
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("doc.clan");
        let (_, ms) = self
            .trashed()
            .into_iter()
            .find(|(d, _)| d == id)
            .ok_or_else(|| HostError::not_found(format!("{id}: not in the trash")))?;
        if path.exists() {
            return Err(HostError::conflict(format!(
                "{id} is in the library already"
            )));
        }
        // The note goes with the restore: read which tool the document belongs to first.
        let app_id = self.trash_note(id, ms).app_id;
        let io = |e: std::io::Error| HostError::internal(e.to_string());
        let dir = path.parent().expect("a document path has a parent");
        std::fs::create_dir_all(dir).map_err(io)?;
        std::fs::rename(self.trash_dir().join(format!("{ms}-{name}")), &path).map_err(io)?;
        let _ = std::fs::remove_file(self.trash_dir().join(format!(
            "{ms}-{}.json",
            name.strip_suffix(".clan").unwrap_or(name)
        )));
        sync_dir(dir);
        sync_dir(&self.trash_dir());
        Ok(app_id)
    }

    /// Retire the tools in `apps` from this tenant (features/territories-removal.clan): every
    /// library document made with one of them goes to the trash, through [`TenantStore::trash`],
    /// so it lists on the Trash page with `by` and can be restored for 30 days like any delete;
    /// and the tool's installed template (`apps/<app id>/`) is removed, so nothing offers it.
    ///
    /// Once per tool per tenant: when every document has moved, `retired/<app id>` records it,
    /// and later opens leave the library alone, so a document a person restores from the trash
    /// stays restored. A document that cannot be read or moved stays where it is, is logged, and
    /// the next open tries again. Returns the documents moved.
    pub fn retire_apps(&self, apps: &[&str], now_ms: u128, by: &str) -> Vec<DocId> {
        use napkin_host::Library as _;
        let mut moved = Vec::new();
        if !self.root.is_dir() {
            return moved; // a new tenant: nothing was ever made with a retired tool
        }
        let done = self.root.join("retired");
        let pending: Vec<&str> = apps
            .iter()
            .copied()
            .filter(|a| !done.join(slugify(a)).exists())
            .collect();
        if pending.is_empty() {
            return moved;
        }
        let mut failed: Vec<String> = Vec::new();
        for id in self.documents() {
            let app = self
                .read(&id)
                .ok()
                .and_then(|b| clan_sdk::ClanFile::from_bytes(b).ok())
                .and_then(|c| c.manifest().app.as_ref().map(|a| a.app_id.clone()));
            let Some(app) = app.filter(|a| pending.contains(&a.as_str())) else {
                continue;
            };
            match self.trash(&id, now_ms, Some(by)) {
                Ok(()) => moved.push(id),
                Err(e) => {
                    tracing::warn!(doc = %id, app = %app, error = %e.message, "a retired tool's document could not be moved to the trash");
                    failed.push(app);
                }
            }
        }
        for app in pending {
            let dir = self.apps_dir().join(slugify(app));
            if dir.is_dir() {
                if let Err(e) = std::fs::remove_dir_all(&dir) {
                    tracing::warn!(app = %app, error = %e, "a retired tool's template could not be removed");
                    continue;
                }
                sync_dir(&self.apps_dir());
                Gens::bump(&self.gens.apps);
                self.gens.bump_app(Some(app));
                self.wrote();
            }
            if !failed.iter().any(|f| f == app) {
                let _ = std::fs::create_dir_all(&done)
                    .and_then(|()| std::fs::write(done.join(slugify(app)), format!("{now_ms}\n")));
            }
        }
        if !moved.is_empty() {
            self.wrote();
        }
        moved
    }

    /// Remove trashed documents trashed at or before `cutoff_ms`; with
    /// `dry_run` only list them. Returns the files' document ids.
    pub fn purge_trash(&self, cutoff_ms: u128, dry_run: bool) -> HostResult<Vec<DocId>> {
        let mut out = Vec::new();
        for (id, ms) in self.trashed() {
            if ms > cutoff_ms {
                continue;
            }
            if !dry_run {
                let name = format!("{ms}-{}.clan", id.as_str().trim_start_matches("doc-"));
                std::fs::remove_file(self.trash_dir().join(&name))
                    .map_err(|e| HostError::internal(e.to_string()))?;
                let _ = std::fs::remove_file(self.trash_dir().join(name.replace(".clan", ".json")));
                self.tell(&id, StoreEventKind::Purged);
            }
            out.push(id);
        }
        Ok(out)
    }

    fn lock_for(&self, path: &Path) -> Arc<Mutex<()>> {
        self.locks
            .lock()
            .unwrap()
            .entry(path.to_path_buf())
            .or_default()
            .clone()
    }

    /// Resolve an id to a path inside this tenant's tree, or refuse it.
    ///
    /// Refusal is the security boundary: ids arrive from the browser, so
    /// anything that is not one of the three known shapes — or that carries a
    /// separator or a `..` — never becomes a path at all.
    fn path_for(&self, id: &DocId) -> HostResult<PathBuf> {
        let raw = id.as_str();
        let (kind, name) = raw
            .split_once('-')
            .ok_or_else(|| HostError::bad_request(format!("malformed document id: {raw}")))?;
        if name.is_empty() || name.contains('/') || name.contains('\\') || name.contains("..") {
            return Err(HostError::bad_request(format!("unsafe document id: {raw}")));
        }
        Ok(match kind {
            "doc" => self.documents_dir().join(format!("{name}.clan")),
            "app" => self.apps_dir().join(name).join("app.clan"),
            "home" => self.root.join(format!("home-{name}.clan")),
            _ => {
                return Err(HostError::bad_request(format!(
                    "unknown document id kind: {raw}"
                )))
            }
        })
    }

    fn documents_dir(&self) -> PathBuf {
        self.root.join("documents")
    }

    fn apps_dir(&self) -> PathBuf {
        self.root.join("apps")
    }
}

/// Keep an id URL- and path-safe: everything outside the allowed set collapses
/// to `-`. Dots survive because app ids are reverse-DNS (`ie.napkin.home`) and
/// fork branches are `<slug>.<agent>`.
fn slugify(s: &str) -> String {
    s.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect()
}

/// Temp file, fsync, rename over `target`, fsync the directory. A leftover
/// `*.tmp` from a crash ends in `.tmp`, so no listing takes it for a document.
pub(crate) fn write_durably(dir: &Path, target: &Path, bytes: &[u8]) -> HostResult<()> {
    let io = |e: std::io::Error| HostError::internal(e.to_string());
    let name = target.file_name().and_then(|n| n.to_str()).unwrap_or("doc");
    let tmp = dir.join(temp_name(name));
    let written = (|| {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        std::fs::rename(&tmp, target)
    })();
    if let Err(e) = written {
        let _ = std::fs::remove_file(&tmp);
        return Err(io(e));
    }
    // Directory fsync makes the rename itself durable (not available everywhere).
    sync_dir(dir);
    Ok(())
}

/// `path` as a fresh descriptor sees it: inode, size and mtime from `fstat`.
pub fn stamp_of(path: &Path) -> Option<Stamp> {
    let m = std::fs::File::open(path).ok()?.metadata().ok()?;
    Some(stamp_of_meta(&m))
}

/// The [`Stamp`] of metadata already in hand.
pub fn stamp_of_meta(m: &std::fs::Metadata) -> Stamp {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt as _;
        Stamp {
            inode: m.ino(),
            size: m.size(),
            mtime_ns: m.mtime().saturating_mul(1_000_000_000) + m.mtime_nsec(),
        }
    }
    #[cfg(not(unix))]
    {
        let mtime_ns = m
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_nanos() as i64);
        Stamp {
            inode: 0,
            size: m.len(),
            mtime_ns,
        }
    }
}

fn sync_dir(dir: &Path) {
    if let Ok(d) = std::fs::File::open(dir) {
        let _ = d.sync_all();
    }
}

pub fn doc_id(slug: &str) -> DocId {
    DocId::new(format!("doc-{}", slugify(slug)))
}

pub fn app_id(app: &str) -> DocId {
    DocId::new(format!("app-{}", slugify(app)))
}

impl PartStore for TenantStore {
    fn read(&self, id: &DocId) -> HostResult<Vec<u8>> {
        let path = self.path_for(id)?;
        let bytes = std::fs::read(&path).map_err(|e| HostError::not_found(format!("{id}: {e}")))?;
        self.count_read(id, bytes.len());
        Ok(bytes)
    }

    /// Open, `fstat` the descriptor, read through it: the stamp is of the very
    /// file the bytes came from.
    fn read_stamped(&self, id: &DocId) -> HostResult<(Vec<u8>, Option<Stamp>)> {
        use std::io::Read as _;
        let path = self.path_for(id)?;
        let nf = |e: std::io::Error| HostError::not_found(format!("{id}: {e}"));
        let mut f = std::fs::File::open(&path).map_err(nf)?;
        let m = f.metadata().map_err(nf)?;
        let mut bytes = Vec::with_capacity(m.len() as usize);
        f.read_to_end(&mut bytes).map_err(nf)?;
        self.count_read(id, bytes.len());
        Ok((bytes, Some(stamp_of_meta(&m))))
    }

    fn stamp(&self, id: &DocId) -> Option<Stamp> {
        stamp_of(&self.path_for(id).ok()?)
    }

    fn exists(&self, id: &DocId) -> bool {
        self.path_for(id).map(|p| p.exists()).unwrap_or(false)
    }

    /// The only write. Under the document's lock it compares `change.base`
    /// with the version on disk (read again here, not remembered from open):
    /// `Base::Absent` over an existing document and `Base::At(v)` when the
    /// document has moved on are both a 409 that names the version now there;
    /// `Base::At` on a missing document is a 404. The bytes go to a temp file
    /// beside the target, are fsynced, renamed over it, and the directory is
    /// fsynced, so an answered write survives a kill and a reader never sees
    /// half a file. The bytes written are [`TenantStore::prepare`]'s, and the
    /// version returned is theirs.
    fn apply(&self, change: &Change) -> HostResult<Version> {
        Ok(self.apply_kept(change)?.0)
    }

    fn apply_stored(&self, change: &Change) -> HostResult<(Version, Option<Vec<u8>>)> {
        self.apply_kept(change)
    }

    fn blobs(&self) -> Option<&dyn BlobStore> {
        Some(self)
    }
}

/// The tenant's files, each once, under the sha256 of its bytes:
///
/// ```text
/// <root>/<tenant>/blobs/<aa>/<hex>          the file (aa: first two hex digits)
/// <root>/<tenant>/blobs/.pins/<hex>         held by a document outside the library
/// ```
///
/// The directory is the tenant's own, so a hash another tenant stores does not
/// exist here (features/spinoff-asset-links).
impl TenantStore {
    fn blobs_dir(&self) -> PathBuf {
        self.root.join("blobs")
    }

    /// The path of `sha256` (`sha256:<64 hex>`), or a refusal: the hash comes
    /// from a document and must not become any other path.
    fn blob_path(&self, sha256: &str) -> HostResult<PathBuf> {
        let hex = sha256
            .strip_prefix("sha256:")
            .filter(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit()))
            .ok_or_else(|| HostError::bad_request(format!("not a sha256: {sha256}")))?;
        let hex = hex.to_ascii_lowercase();
        Ok(self.blobs_dir().join(&hex[..2]).join(hex))
    }
}

impl BlobStore for TenantStore {
    /// A file already stored is checked against its hash: whole, it is kept
    /// and only its time is refreshed (so a sweep counts its grace period from
    /// the latest put and does not remove a file a save is about to link
    /// again); damaged, it is written again. A new file is written whole under
    /// a name no other writer uses ([`temp_name`]), synced, then renamed, and
    /// the directory synced, so a reader never sees half a file and a crash
    /// never leaves one. The refreshed time is synced too.
    fn put(&self, bytes: &[u8]) -> HostResult<String> {
        let io = |e: std::io::Error| HostError::internal(e.to_string());
        let sha = clan_sdk::hash::sha256_prefixed(bytes);
        let path = self.blob_path(&sha)?;
        let dir = path.parent().expect("a blob path has a parent");
        match std::fs::read(&path) {
            Ok(held)
                if held.len() == bytes.len() && clan_sdk::hash::sha256_prefixed(&held) == sha =>
            {
                let f = std::fs::File::options()
                    .write(true)
                    .open(&path)
                    .map_err(io)?;
                f.set_modified(std::time::SystemTime::now()).map_err(io)?;
                f.sync_all().map_err(io)?;
                sync_dir(dir);
                return Ok(sha);
            }
            Ok(held) => tracing::warn!(
                target: "napkin_web::blobs",
                sha256 = %sha,
                held = held.len(),
                want = bytes.len(),
                "a stored file did not match its hash: writing it again"
            ),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(io(e)),
        }
        if !dir.is_dir() {
            std::fs::create_dir_all(dir).map_err(io)?;
            // The new shard's own entry in `blobs/`.
            if let Some(up) = dir.parent() {
                sync_dir(up);
            }
        }
        write_durably(dir, &path, bytes)?;
        Ok(sha)
    }

    fn written_at(&self, sha256: &str) -> Option<u64> {
        let m = std::fs::metadata(self.blob_path(sha256).ok()?).ok()?;
        let t = m.modified().ok()?;
        t.duration_since(std::time::UNIX_EPOCH)
            .ok()
            .map(|d| d.as_secs())
    }

    fn get(&self, sha256: &str) -> HostResult<Vec<u8>> {
        let path = self.blob_path(sha256)?;
        std::fs::read(path).map_err(|_| HostError::not_found(format!("no stored file {sha256}")))
    }

    fn has(&self, sha256: &str) -> bool {
        self.blob_path(sha256).map(|p| p.is_file()).unwrap_or(false)
    }

    fn list(&self) -> Vec<BlobInfo> {
        let mut out = Vec::new();
        let Ok(top) = std::fs::read_dir(self.blobs_dir()) else {
            return out;
        };
        for shard in top.flatten() {
            let name = shard.file_name().to_string_lossy().to_string();
            if name.len() != 2 || !shard.path().is_dir() {
                continue; // .pins and anything else
            }
            let Ok(files) = std::fs::read_dir(shard.path()) else {
                continue;
            };
            for f in files.flatten() {
                let hex = f.file_name().to_string_lossy().to_string();
                if hex.len() != 64 {
                    continue; // a .tmp file mid-write
                }
                let written_at = f
                    .metadata()
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map_or(0, |d| d.as_secs());
                out.push(BlobInfo {
                    sha256: format!("sha256:{hex}"),
                    written_at,
                });
            }
        }
        out
    }

    fn remove(&self, sha256: &str) -> HostResult<()> {
        let path = self.blob_path(sha256)?;
        match std::fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(HostError::internal(e.to_string())),
        }
    }

    fn pin(&self, sha256: &str) -> HostResult<()> {
        let hex = self.blob_path(sha256)?;
        let hex = hex.file_name().expect("a name").to_owned();
        let dir = self.blobs_dir().join(".pins");
        std::fs::create_dir_all(&dir).map_err(|e| HostError::internal(e.to_string()))?;
        std::fs::write(dir.join(hex), b"").map_err(|e| HostError::internal(e.to_string()))
    }

    fn pinned(&self) -> Vec<String> {
        let Ok(rd) = std::fs::read_dir(self.blobs_dir().join(".pins")) else {
            return Vec::new();
        };
        rd.flatten()
            .filter_map(|e| e.file_name().into_string().ok())
            .map(|h| format!("sha256:{h}"))
            .collect()
    }

    fn unpin(&self, sha256: &str) -> HostResult<()> {
        let hex = self.blob_path(sha256)?;
        let hex = hex.file_name().expect("a name").to_owned();
        match std::fs::remove_file(self.blobs_dir().join(".pins").join(hex)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(HostError::internal(e.to_string())),
        }
    }
}

impl Library for TenantStore {
    fn app_candidates(&self) -> Vec<DocId> {
        let Ok(rd) = std::fs::read_dir(self.apps_dir()) else {
            return Vec::new();
        };
        rd.flatten()
            .filter(|e| e.path().is_dir())
            .filter_map(|e| e.file_name().into_string().ok())
            .map(|name| app_id(&name))
            .collect()
    }

    fn app_template(&self, app: &str) -> DocId {
        app_id(app)
    }

    fn documents(&self) -> Vec<DocId> {
        let Ok(rd) = std::fs::read_dir(self.documents_dir()) else {
            return Vec::new();
        };
        rd.flatten()
            .filter_map(|e| {
                let p = e.path();
                (p.extension().and_then(|x| x.to_str()) == Some("clan"))
                    .then(|| p.file_stem().and_then(|s| s.to_str()).map(doc_id))
                    .flatten()
            })
            .collect()
    }

    fn new_document(&self, app: &str, id_short: &str) -> HostResult<DocId> {
        std::fs::create_dir_all(self.documents_dir())
            .map_err(|e| HostError::internal(e.to_string()))?;
        Ok(doc_id(&format!("{}-{}", app.replace('.', "-"), id_short)))
    }

    fn home(&self, version_tag: &str) -> HostResult<DocId> {
        std::fs::create_dir_all(&self.root).map_err(|e| HostError::internal(e.to_string()))?;
        Ok(DocId::new(format!("home-{}", slugify(version_tag))))
    }

    /// The catalog, while the `catalog` flag is on (checked at each call).
    fn catalog(&self) -> Option<&napkin_host::catalog::Catalog> {
        self.catalog.get().and_then(|c| c.answering())
    }

    fn catalog_rescan(&self) -> usize {
        self.catalog.get().map_or(0, |c| c.rescan())
    }

    fn fork_branch(&self, parent: &DocId, agent: &str) -> DocId {
        // Branches are siblings of the parent, exactly as on disk: the id keeps
        // the parent's slug and gains the agent's name.
        let slug = parent
            .as_str()
            .strip_prefix("doc-")
            .unwrap_or(parent.as_str());
        doc_id(&format!("{slug}.{agent}"))
    }

    /// Trashed documents (`trash/<ms>-<slug>.clan`) and snapshots
    /// (`snapshots/<slug>/<ms>-<reason>-<hex>.clan`), named from the tenant
    /// root: both can come back, so the files they link must stay.
    fn kept(&self) -> Vec<String> {
        let clans = |dir: &Path| -> Vec<String> {
            let Ok(rd) = std::fs::read_dir(dir) else {
                return Vec::new();
            };
            rd.flatten()
                .filter_map(|e| e.file_name().into_string().ok())
                .filter(|n| n.ends_with(".clan") && !n.starts_with('.'))
                .collect()
        };
        let mut out: Vec<String> = clans(&self.trash_dir())
            .into_iter()
            .map(|n| format!("trash/{n}"))
            .collect();
        if let Ok(rd) = std::fs::read_dir(self.snapshots_dir()) {
            for d in rd.flatten().filter(|e| e.path().is_dir()) {
                let Ok(slug) = d.file_name().into_string() else {
                    continue;
                };
                out.extend(
                    clans(&d.path())
                        .into_iter()
                        .map(|n| format!("snapshots/{slug}/{n}")),
                );
            }
        }
        out.sort();
        out
    }

    /// Every directory a sweep reads links from (documents, apps, trash,
    /// each snapshot ring, the pins) either does not exist or can be listed.
    /// One that cannot stops the sweep before it removes anything: a listing
    /// that came back empty would otherwise read as "nothing links this".
    fn sweep_roots(&self) -> HostResult<()> {
        let listable = |dir: &Path| -> HostResult<()> {
            match std::fs::read_dir(dir) {
                Ok(rd) => {
                    for e in rd {
                        e.map_err(|e| {
                            HostError::internal(format!(
                                "sweep stopped: {} cannot be listed ({e})",
                                dir.display()
                            ))
                        })?;
                    }
                    Ok(())
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(e) => Err(HostError::internal(format!(
                    "sweep stopped: {} cannot be listed ({e})",
                    dir.display()
                ))),
            }
        };
        for dir in [
            self.documents_dir(),
            self.apps_dir(),
            self.trash_dir(),
            self.snapshots_dir(),
            self.blobs_dir().join(".pins"),
        ] {
            listable(&dir)?;
        }
        if let Ok(rd) = std::fs::read_dir(self.snapshots_dir()) {
            for d in rd.flatten().filter(|e| e.path().is_dir()) {
                listable(&d.path())?;
            }
        }
        Ok(())
    }

    fn read_kept(&self, name: &str) -> HostResult<Vec<u8>> {
        let parts: Vec<&str> = name.split('/').collect();
        let shaped = match parts.as_slice() {
            ["trash", f] | ["snapshots", _, f] => f.ends_with(".clan"),
            _ => false,
        };
        let plain = parts
            .iter()
            .all(|p| !p.is_empty() && *p != "." && *p != ".." && !p.contains('\\'));
        if !shaped || !plain {
            return Err(HostError::bad_request(format!(
                "not a kept archive: {name}"
            )));
        }
        std::fs::read(self.root.join(name))
            .map_err(|_| HostError::not_found(format!("no kept archive {name}")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (tempfile::TempDir, TenantStore, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("tenant-a");
        let store = TenantStore::new(root.clone());
        (dir, store, root)
    }

    #[test]
    fn ids_resolve_inside_the_tenant_tree() {
        let (_d, s, _root) = store();
        assert!(s
            .path_for(&DocId::new("doc-brief-1a2b"))
            .unwrap()
            .ends_with("documents/brief-1a2b.clan"));
        assert!(s
            .path_for(&DocId::new("app-ie.napkin.home"))
            .unwrap()
            .ends_with("apps/ie.napkin.home/app.clan"));
        assert!(s
            .path_for(&DocId::new("home-v6"))
            .unwrap()
            .ends_with("home-v6.clan"));
    }

    // Document ids come from the browser. Anything that is not one of the three
    // known shapes must never reach the filesystem.
    #[test]
    fn hostile_ids_never_become_paths() {
        let (_d, s, _root) = store();
        for bad in [
            "doc-../../etc/passwd",
            "doc-..",
            "app-../../../root/.ssh/id_rsa",
            "home-a/b",
            "doc-a\\b",
            "secret-x",
            "nodash",
            "doc-",
        ] {
            assert!(
                s.path_for(&DocId::new(bad)).is_err(),
                "{bad} must be refused"
            );
        }
    }

    #[test]
    fn two_tenants_cannot_see_each_others_documents() {
        let dir = tempfile::tempdir().unwrap();
        let a = TenantStore::new(dir.path().join("a"));
        let b = TenantStore::new(dir.path().join("b"));
        let id = doc_id("shared-name");

        a.apply(&Change::create(id.clone(), b"tenant a's bytes".to_vec()))
            .unwrap();
        assert!(
            !b.exists(&id),
            "the same id in another tenant must not resolve"
        );
        assert!(b.read(&id).is_err());
        assert_eq!(a.read(&id).unwrap(), b"tenant a's bytes");
    }

    #[test]
    fn a_file_is_stored_once_and_one_tenant_cannot_read_anothers() {
        let dir = tempfile::tempdir().unwrap();
        let a = TenantStore::new(dir.path().join("a"));
        let b = TenantStore::new(dir.path().join("b"));
        let sha = a.put(b"a client pdf").unwrap();
        assert_eq!(a.put(b"a client pdf").unwrap(), sha);
        assert_eq!(a.list().len(), 1);
        assert_eq!(a.get(&sha).unwrap(), b"a client pdf");
        assert!(!b.has(&sha));
        assert_eq!(b.get(&sha).unwrap_err().status, 404);
        // A hash from a document is never a path.
        for bad in ["sha256:../../x", "../x", "sha256:abc", "sha256:"] {
            assert!(a.get(bad).is_err(), "{bad}");
        }
        a.pin(&sha).unwrap();
        assert_eq!(a.pinned(), vec![sha.clone()]);
        assert_eq!(a.list().len(), 1, "a pin is not a file");
        a.remove(&sha).unwrap();
        assert!(a.list().is_empty());
    }

    #[test]
    fn fork_branches_stay_documents_of_the_same_tenant() {
        let (_d, s, root) = store();
        let branch = s.fork_branch(&doc_id("brief-1a2b"), "researcher");
        assert_eq!(branch.as_str(), "doc-brief-1a2b.researcher");
        assert!(s.path_for(&branch).unwrap().starts_with(&root));
    }

    #[test]
    fn listings_round_trip_through_ids() {
        let (_d, s, _root) = store();
        let id = doc_id("brief-1a2b");
        s.apply(&Change::create(id.clone(), b"x".to_vec())).unwrap();
        assert_eq!(s.documents(), vec![id]);

        let app = s.app_template("ie.napkin.home");
        s.apply(&Change::create(app.clone(), b"y".to_vec()))
            .unwrap();
        assert_eq!(s.app_candidates(), vec![app.clone()]);
        assert_eq!(s.read(&app).unwrap(), b"y");
    }
}
