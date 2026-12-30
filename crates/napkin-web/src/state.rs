// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Server state: one workspace per tenant, one host session per open document.
//!
//! `Session` models one open document, which on the desktop means one at a
//! time. Here it means one per document per tenant, held in a small cache: two
//! tabs on the same document share a session (so neither can hold a stale
//! archive), and two tenants never share anything at all.

use std::collections::HashMap;
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use napkin_host::{
    Ctx, DocId, DocStore, HostConfig, HostResult, LibraryCache, OpenResult, Session,
};

use crate::events::EventBus;
use crate::exports::ExportStore;
use crate::meter::Meter;
use crate::store::TenantStore;
use crate::tenant::TenantId;
use crate::tokens::TokenStore;

/// How many documents one tenant may hold open before the least recently
/// opened is dropped. Only view state is lost — the archive is always on disk.
const SESSION_CACHE: usize = 32;

/// Open documents, plus the order they were opened in, so the cache can shed
/// the least recently opened when it is full.
#[derive(Default)]
struct SessionCache {
    open: HashMap<DocId, Arc<Session>>,
    order: VecDeque<DocId>,
}

pub struct Workspace {
    pub store: Arc<dyn DocStore>,
    /// Who every session of this workspace acts as by default: its tenant.
    ctx: Ctx,
    sessions: Mutex<SessionCache>,
    /// What the library listing worked out per document, so a poll does not
    /// re-read every decision chain (napkin-host `listing`).
    pub library: LibraryCache,
    /// The same store as [`Self::store`], as the tenant's own: the whole-document
    /// save, snapshots and the trash need what the traits do not carry. `None`
    /// for a test's stand-in store.
    pub tenant_store: Option<Arc<TenantStore>>,
    /// Cached `/library`, `/apps` and `/clients` answers, by write generation (gen_etag.rs).
    pub gen_cache: Arc<crate::gen_etag::Cache>,
    /// Set while a blob sweep of this workspace runs ([`Workspace::sweeping`]).
    sweep_running: std::sync::atomic::AtomicBool,
}

/// Held while one blob sweep of a workspace runs; dropping it lets the next.
pub struct SweepTurn<'a>(&'a std::sync::atomic::AtomicBool);

impl Drop for SweepTurn<'_> {
    fn drop(&mut self) {
        self.0.store(false, std::sync::atomic::Ordering::Release);
    }
}

impl Workspace {
    fn new(store: Arc<dyn DocStore>, ctx: Ctx) -> Self {
        Self {
            store,
            tenant_store: None,
            ctx,
            sessions: Mutex::new(SessionCache::default()),
            library: LibraryCache::new(),
            gen_cache: Arc::default(),
            sweep_running: std::sync::atomic::AtomicBool::new(false),
        }
    }

    /// The turn to sweep this workspace's stored files, or `None` while
    /// another sweep of it runs: one at a time per tenant (features/slim-raw-copy,
    /// blob safety), so two sweeps never list and remove past each other.
    pub fn sweeping(&self) -> Option<SweepTurn<'_>> {
        use std::sync::atomic::Ordering;
        self.sweep_running
            .compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
            .ok()
            .map(|_| SweepTurn(&self.sweep_running))
    }

    /// The generations a library listing depends on, as one string, or `None` for a store that keeps
    /// none (a test's stand-in): such a workspace always takes the slow path.
    pub fn library_base(&self) -> Option<String> {
        let t = self.tenant_store.as_ref()?;
        let g = t.gens();
        Some(format!(
            "d{}.a{}.r{}.j{}",
            g.doc(),
            g.apps(),
            g.registry(),
            self.library.runs().gen()
        ))
    }

    /// Drop the cached session of `doc` (it was deleted or restored), so the
    /// next request reads the store afresh.
    pub fn forget(&self, doc: &DocId) {
        let mut cache = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        cache.open.remove(doc);
        cache.order.retain(|d| d != doc);
    }

    /// The lane a request on `doc` belongs in: a cold open reads, parses and verifies the archive, so it
    /// queues with the writes; a cached session is light.
    pub fn open_lane(&self, doc: &DocId) -> crate::timing::Lane {
        let cached = self
            .sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .open
            .contains_key(doc);
        if cached {
            crate::timing::Lane::Free
        } else {
            crate::timing::Lane::Write
        }
    }

    /// The session for one document, opening it if this is the first request.
    pub fn session(&self, doc: &DocId) -> HostResult<Arc<Session>> {
        Ok(self.cached_or_open(doc)?.0)
    }

    /// The session for one document, with the document read as it stands now
    /// and described. A cached session re-reads it (under its view lock, as
    /// [`Session::open`] always does); a session opened just now has read it
    /// already, and that one read is used, not repeated.
    pub fn open(&self, doc: &DocId) -> HostResult<(Arc<Session>, OpenResult)> {
        let (session, opened) = self.cached_or_open(doc)?;
        let open = match opened {
            Some(open) => open,
            None => crate::timing::open(&session, doc.clone())?,
        };
        Ok((session, open))
    }

    /// The cached session, or a new one with what its open described.
    fn cached_or_open(&self, doc: &DocId) -> HostResult<(Arc<Session>, Option<OpenResult>)> {
        crate::timing::note_doc(doc);
        {
            // Least recently used, not first opened: a busy document stays cached however many others open.
            let mut cache = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(s) = cache.open.get(doc).cloned() {
                if let Some(at) = cache.order.iter().position(|d| d == doc) {
                    if let Some(d) = cache.order.remove(at) {
                        cache.order.push_back(d);
                    }
                }
                return Ok((s, None));
            }
        }
        // Open outside the lock: reading and validating an archive is real work
        // and must not block every other document of this tenant.
        let session = Arc::new(
            Session::with_ctx(self.store.clone(), self.ctx.clone()).with_runs(self.library.runs()),
        );
        let opened = crate::timing::open(&session, doc.clone())?;

        let mut cache = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        // A concurrent request may have won the race; its session is as good,
        // but what it holds is its own read, so ours does not describe it.
        if let Some(existing) = cache.open.get(doc) {
            return Ok((existing.clone(), None));
        }
        cache.open.insert(doc.clone(), session.clone());
        cache.order.push_back(doc.clone());
        while cache.order.len() > SESSION_CACHE {
            if let Some(oldest) = cache.order.pop_front() {
                cache.open.remove(&oldest);
            }
        }
        Ok((session, Some(opened)))
    }
}

/// Behaviour switches read from `<data>/.napkin/flags.json` every 10 s, so a change needs no restart
/// (features/phase-0b-gens.clan). Every switch is off unless the file turns it on; off is today's behaviour.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(default)]
pub struct Flags {
    /// `/library`, `/apps` and `/clients` answer `304` from write generations, before any work.
    pub gen_etag: bool,
    /// Library-wide reads answer from the catalog (phase 1).
    pub catalog: bool,
    /// The frame page is cached per version, token-free (phase 1).
    pub frame_cache: bool,
    /// Saves copy unchanged archive entries without recompressing (phase 1).
    pub raw_copy: bool,
    /// Documents stop storing the app page (phase 2, step 1).
    pub slim_page: bool,
    /// Documents stop storing the summary block (phase 2, step 2): it is
    /// computed from the members as it is read (`napkin_host::view`), set
    /// process-wide by `flags::apply_process_wide`.
    pub slim_summary: bool,
    /// Guided tours: `/api/me/tours` answers, and the shell may start a tour (`tours.rs`).
    pub tours: bool,
    /// The Decisions panel reads the story (`/story`, features/decisions-panel-plain.clan), built in the
    /// background lane when a document opens or changes.
    pub decisions_story: bool,
}

pub struct AppCtx {
    root: PathBuf,
    /// Templates every new workspace starts with. A demo whose launcher is
    /// empty demonstrates nothing; a deployment can leave this unset.
    seed: Option<PathBuf>,
    pub config: Arc<dyn HostConfig>,
    pub tokens: TokenStore,
    pub events: EventBus,
    /// Turns what the catalogs tell (`CatalogChange`) into pushed events on
    /// [`Self::events`]; handed out by [`Self::change_sink`].
    pub push: Arc<crate::events::PushSink>,
    /// What `GET /desk` worked out per document version (`desk.rs`).
    pub desk: Arc<crate::desk::DeskMemo>,
    pub exports: ExportStore,
    pub meter: Meter,
    /// Origin the app frame loads from. Same-origin until the sandbox gets its
    /// own hostname, at which point this is the only thing that changes here.
    pub sandbox_origin: Option<String>,
    /// The dogfood build's record (`NAPKIN_DOGFOOD=1`); `None` everywhere else.
    pub dogfood: Option<Arc<crate::dogfood::Dogfood>>,
    /// Where Production's pictures live (`NAPKIN_PRODUCTION_MEDIA_BASE`),
    /// told to the tool in `/api/session`.
    pub media_base: Option<String>,
    /// Each agency's AI spend and its cap (`NAPKIN_USAGE_KEY`; features/spend-caps.clan).
    pub usage: Option<Arc<crate::usage::Usage>>,
    /// Card payments for Nap Credits (`NAPKIN_STRIPE_SECRET_KEY` and
    /// `NAPKIN_STRIPE_WEBHOOK_SECRET`; features/nap-credits.clan). `None`: Recharge
    /// says card payments are not set up yet.
    pub stripe: Option<Arc<crate::stripe::Stripe>>,
    /// One cell per tenant: the global lock is held only to find the cell, and a tenant's first request
    /// seeds its workspace without holding up any other tenant (features/phase-0a.clan).
    workspaces: Mutex<HashMap<TenantId, Arc<std::sync::OnceLock<Arc<Workspace>>>>>,
    /// Becomes true when the process starts shutting down: event streams end on it.
    shutdown: tokio::sync::watch::Sender<bool>,
    /// Run once, in order, when the process shuts down (a cache flush, a handoff marker).
    shutdown_hooks: Mutex<Vec<Box<dyn FnOnce() + Send>>>,
    /// The runtime flags (see [`Flags`]). In an `Arc` so a tenant's store and
    /// the token store read the same switches (features/slim-raw-copy.clan).
    pub flags: Arc<parking_lot::RwLock<Flags>>,
    /// 16 hex digits drawn at start: part of every generation `ETag`, so counters that restart at zero in a
    /// new process never match a tag the old one gave out.
    pub boot: String,
    /// Frame pages composed with no token in them, brotli-packed, while the
    /// flag `frame_cache` is on ([`crate::frame_cache`]).
    pub frame_cache: Arc<crate::frame_cache::FrameCache>,
    /// Where each tenant's catalog tells what changed (`catalog_change.rs`):
    /// nothing until the event bus is wired in ([`Self::set_catalog_sink`]).
    catalog_sink: parking_lot::RwLock<Arc<dyn crate::catalog_change::ChangeSink>>,
}

impl AppCtx {
    pub fn new(
        root: PathBuf,
        config: Arc<dyn HostConfig>,
        sandbox_origin: Option<String>,
        agent_cap: u32,
    ) -> Self {
        // One boot nonce per process: in generation `ETag`s and in every event id.
        let boot = uuid::Uuid::new_v4().simple().to_string()[..16].to_string();
        let events = EventBus::with_boot(boot.clone());
        let push = Arc::new(crate::events::PushSink::new(events.clone()));
        let push_sink: Arc<dyn crate::catalog_change::ChangeSink> = push.clone();
        let flags = Arc::new(parking_lot::RwLock::new(crate::flags::load(&root)));
        let tokens = TokenStore::new(flags.clone());
        let ctx = Self {
            seed: None,
            config,
            tokens,
            frame_cache: Arc::default(),
            events,
            push,
            desk: Default::default(),
            exports: ExportStore::default(),
            meter: Meter::new(agent_cap),
            sandbox_origin,
            dogfood: None,
            media_base: None,
            usage: None,
            stripe: None,
            workspaces: Mutex::new(HashMap::new()),
            shutdown: tokio::sync::watch::channel(false).0,
            // Every catalog of the process is flushed, and its handoff left, on stop.
            shutdown_hooks: Mutex::new(vec![Box::new(crate::catalog_store::shutdown_all)]),
            flags,
            boot,
            catalog_sink: parking_lot::RwLock::new(push_sink),
            root,
        };
        // Every stream's hello says whether library changes are pushed.
        ctx.events.set_push(ctx.flags.read().catalog);
        ctx
    }

    /// The data root: every tenant's directory is under it.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Where a catalog tells what changed, to be pushed to the tenant's tabs
    /// (`events::PushSink`).
    pub fn change_sink(&self) -> Arc<dyn crate::catalog_change::ChangeSink> {
        self.push.clone()
    }

    /// The runtime flags now.
    pub fn flags(&self) -> Flags {
        self.flags.read().clone()
    }

    /// Where the runtime flags are read from.
    pub fn flags_path(&self) -> PathBuf {
        crate::flags::path(&self.root)
    }

    /// Read the flags file again. A missing file means every flag is off; an unreadable one keeps the flags
    /// as they are, and says so. A `catalog` flip is told to open streams as a fresh hello (events.rs).
    pub fn reload_flags(&self) {
        let path = self.flags_path();
        let next = match std::fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice::<Flags>(&bytes) {
                Ok(f) => f,
                Err(e) => {
                    tracing::warn!(path = %path.display(), error = %e, "flags file unreadable; flags unchanged");
                    return;
                }
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Flags::default(),
            Err(e) => {
                tracing::warn!(path = %path.display(), error = %e, "flags file unreadable; flags unchanged");
                return;
            }
        };
        crate::flags::apply_process_wide(&next);
        let push = next.catalog;
        {
            let mut flags = self.flags.write();
            if *flags != next {
                tracing::info!(flags = ?next, "runtime flags changed");
                *flags = next;
            }
        }
        self.events.set_push(push);
    }

    /// Run `hook` when the process shuts down (SIGTERM drain), before it exits.
    pub fn on_shutdown(&self, hook: Box<dyn FnOnce() + Send>) {
        self.shutdown_hooks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push(hook);
    }

    /// Watch for shutdown: the value turns true once it begins.
    pub fn shutdown_signal(&self) -> tokio::sync::watch::Receiver<bool> {
        self.shutdown.subscribe()
    }

    /// Whether shutdown has begun.
    pub fn shutting_down(&self) -> bool {
        *self.shutdown.borrow()
    }

    /// Begin shutting down: event streams end, before any hook runs (the catalogs' flush is slow on EFS).
    /// Idempotent.
    pub fn begin_shutdown(&self) {
        self.shutdown.send_replace(true);
        self.events.shut_down();
    }

    /// Run the shutdown hooks, each once. Idempotent.
    pub fn run_shutdown_hooks(&self) {
        let hooks = std::mem::take(
            &mut *self
                .shutdown_hooks
                .lock()
                .unwrap_or_else(|e| e.into_inner()),
        );
        for hook in hooks {
            if std::panic::catch_unwind(std::panic::AssertUnwindSafe(hook)).is_err() {
                tracing::warn!("a shutdown hook panicked");
            }
        }
    }

    /// Templates installed into every new workspace.
    pub fn with_seed(mut self, seed: Option<PathBuf>) -> Self {
        self.seed = seed;
        self
    }

    /// Record everything consenting accounts do (the dogfood build).
    pub fn with_dogfood(mut self, dogfood: Option<Arc<crate::dogfood::Dogfood>>) -> Self {
        self.dogfood = dogfood;
        self
    }

    /// Seal frame tokens with keys drawn from `secret` (`NAPKIN_SESSION_SECRET`)
    /// while the flag `frame_cache` is on, so they outlive a deploy
    /// ([`crate::tokens`]). Without one, frame tokens stay in memory.
    pub fn with_token_secret(mut self, secret: Option<Vec<u8>>) -> Self {
        self.tokens = std::mem::take(&mut self.tokens).with_secret(secret.as_deref());
        self
    }

    /// Tell the tool where pictures live (see [`crate::media`]).
    pub fn with_usage(mut self, usage: Option<Arc<crate::usage::Usage>>) -> Self {
        self.usage = usage;
        self
    }

    /// Card payments for Nap Credits (see [`crate::stripe`]).
    pub fn with_stripe(mut self, stripe: Option<Arc<crate::stripe::Stripe>>) -> Self {
        self.stripe = stripe;
        self
    }

    pub fn with_media_base(mut self, base: Option<String>) -> Self {
        self.media_base = base;
        self
    }

    /// Give `tenant` a workspace on `store` (tests that count what reaches it).
    #[cfg(test)]
    pub(crate) fn put_workspace(&self, tenant: &TenantId, store: Arc<dyn DocStore>) {
        let ws = Arc::new(Workspace::new(store, tenant.ctx()));
        let cell = std::sync::OnceLock::new();
        let _ = cell.set(ws);
        self.workspaces
            .lock()
            .unwrap()
            .insert(tenant.clone(), Arc::new(cell));
    }

    /// Where the catalogs made from now on tell what changed.
    pub fn set_catalog_sink(&self, sink: Arc<dyn crate::catalog_change::ChangeSink>) {
        *self.catalog_sink.write() = sink;
    }

    /// The workspace of `tenant`, its catalog turned on or off as the
    /// `catalog` flag says now (`catalog_store::activate`; off, none is made).
    pub fn workspace(&self, tenant: &TenantId) -> Arc<Workspace> {
        let ws = self.workspace_only(tenant);
        if let Some(ts) = &ws.tenant_store {
            let flag = self.flags.read().catalog;
            if flag || ts.catalog_store().is_some() {
                let sink = self.catalog_sink.read().clone();
                if let Some(c) = crate::catalog_store::activate(ts, &tenant.ctx(), flag, &sink) {
                    self.desk_hooks(tenant, ts, &c);
                }
                self.push_gen_of(tenant, ts);
            }
        }
        ws
    }

    /// Once per tenant catalog: the deriver works out each document's desk answer as it builds the card,
    /// and the answers are kept beside the catalog. A restart of the same build takes them back; a new
    /// build re-derives every document's answer in the Background lane.
    fn desk_hooks(
        &self,
        tenant: &TenantId,
        ts: &TenantStore,
        c: &Arc<crate::catalog_store::CatalogStore>,
    ) {
        if c.has_hooks() {
            return;
        }
        let (desk, t) = (self.desk.clone(), tenant.clone());
        let derived: crate::catalog_store::DerivedHook =
            Arc::new(move |path: &str, doc: &napkin_host::Document| desk.warm(&t, path, doc));
        let (desk, t, root) = (self.desk.clone(), tenant.clone(), ts.root().to_path_buf());
        let flushed: crate::catalog_store::FlushedHook = Arc::new(move || desk.save(&t, &root));
        if c.set_hooks(derived, flushed) && !self.desk.load(tenant, ts.root()) {
            c.requeue_all();
        }
    }

    /// Tell the push sink where `tenant`'s `clan-library-changed` reads its
    /// `gen` from: its catalog, held weakly. Once per tenant.
    fn push_gen_of(&self, tenant: &TenantId, ts: &TenantStore) {
        if self.push.has_gen(tenant.as_str()) {
            return;
        }
        if let Some(c) = ts.catalog_store() {
            let c = Arc::downgrade(c);
            self.push.register_gen(
                tenant.as_str(),
                Arc::new(move || c.upgrade().map_or(0, |c| c.catalog().gen())),
            );
        }
    }

    /// The workspace of `tenant`, made on its first request (features/phase-0a.clan): one cell per tenant,
    /// so the global lock is held only to find the cell.
    fn workspace_only(&self, tenant: &TenantId) -> Arc<Workspace> {
        let cell = self
            .workspaces
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .entry(tenant.clone())
            .or_default()
            .clone();
        // Seeding installs every template (a read, a hash and an fsync'd write each): only this tenant's
        // first requests wait for it.
        cell.get_or_init(|| {
            let tenant_store = Arc::new(
                TenantStore::new(self.root.join(tenant.as_str())).with_flags(self.flags.clone()),
            );
            let store: Arc<dyn DocStore> = tenant_store.clone();
            if let Some(seed) = &self.seed {
                seed_library(&*store, seed);
            }
            retire_removed_tools(&tenant_store, tenant);
            let mut workspace = Workspace::new(store, tenant.ctx());
            // A job's run moving (working, needs input, failed, done) changes what
            // `/library` lists: pushed as a library change while push is on.
            let (bus, push, name) = (self.events.clone(), self.push.clone(), tenant.to_string());
            workspace.library.runs().observe(Box::new(move |doc| {
                if bus.pushes() {
                    crate::catalog_change::ChangeSink::send(
                        &*push,
                        &name,
                        crate::catalog_change::CatalogChange::Docs(vec![doc.as_str().to_string()]),
                    );
                }
            }));
            workspace.tenant_store = Some(tenant_store);
            Arc::new(workspace)
        })
        .clone()
    }
}

/// Tools Napkin no longer has. Their documents go to the Trash (restorable for 30
/// days, like any delete) and their installed template is removed, the first time
/// each tenant's workspace opens in a process (features/territories-removal.clan:
/// the owner, 2026-12-06, "remove the territory tool, completely"; its documents
/// to Trash). Ideation replaced Territories.
pub const REMOVED_TOOLS: &[&str] = &["ie.napkin.territories"];

/// Who the Trash page says moved a retired tool's document.
pub const REMOVED_BY: &str = "Napkin (Territories removed)";

/// Move the documents of [`REMOVED_TOOLS`] to the tenant's trash and uninstall
/// those tools. Best effort and idempotent: a trashed document is no longer in
/// the library, so the next open finds nothing to move.
fn retire_removed_tools(store: &TenantStore, tenant: &TenantId) {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    let moved = store.retire_apps(REMOVED_TOOLS, now, REMOVED_BY);
    if !moved.is_empty() {
        tracing::info!(tenant = %tenant.as_str(), documents = moved.len(), "a removed tool's documents moved to the trash");
    }
}

/// Install every template in `dir` into a fresh workspace. Best effort: a file
/// that is not a template app is skipped, not fatal — this is convenience, and
/// a broken seed must not stop someone from using the service.
fn seed_library(store: &dyn DocStore, dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        tracing::warn!(dir = %dir.display(), "seed directory is not readable");
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|x| x.to_str()) != Some("clan") {
            continue;
        }
        match std::fs::read(&path)
            .map_err(|e| e.to_string())
            .and_then(|bytes| {
                // The same template as installed: nothing to write (features/phase-0b-gens.clan). Every boot
                // used to rewrite every template, fsync included, and move the apps generation.
                let (app, change) = napkin_host::library::install_change(store, bytes)
                    .map_err(|e| e.to_string())?;
                if change.base == napkin_host::Base::At(change.archive_version()) {
                    return Ok((app, false));
                }
                store.apply(&change).map_err(|e| e.to_string())?;
                Ok((app, true))
            }) {
            Ok((app, true)) => tracing::info!(app = %app.app_id, "seeded"),
            Ok((_, false)) => {}
            Err(e) => tracing::warn!(file = %path.display(), error = %e, "seed skipped"),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use napkin_host::{Change, Library, NoConfig, PartStore, Version};
    use tower::ServiceExt;

    use super::*;

    /// A tenant's store that counts the reads of one document, as #220's
    /// `HeldRead` stands between a session and its store.
    struct Counting {
        inner: TenantStore,
        watched: DocId,
        reads: AtomicUsize,
    }

    impl PartStore for Counting {
        fn read(&self, id: &DocId) -> HostResult<Vec<u8>> {
            if id == &self.watched {
                self.reads.fetch_add(1, Ordering::SeqCst);
            }
            self.inner.read(id)
        }
        fn exists(&self, id: &DocId) -> bool {
            self.inner.exists(id)
        }
        fn apply(&self, change: &Change) -> HostResult<Version> {
            self.inner.apply(change)
        }
    }

    impl Library for Counting {
        fn app_candidates(&self) -> Vec<DocId> {
            self.inner.app_candidates()
        }
        fn app_template(&self, app_id: &str) -> DocId {
            self.inner.app_template(app_id)
        }
        fn documents(&self) -> Vec<DocId> {
            self.inner.documents()
        }
        fn new_document(&self, app_id: &str, id_short: &str) -> HostResult<DocId> {
            self.inner.new_document(app_id, id_short)
        }
        fn home(&self, version_tag: &str) -> HostResult<DocId> {
            self.inner.home(version_tag)
        }
        fn fork_branch(&self, parent: &DocId, agent: &str) -> DocId {
            self.inner.fork_branch(parent, agent)
        }
    }

    // Review 2026-12-08: the catalogs' flush ran first, so open streams
    // waited on every tenant's EFS write before they were ended. The streams
    // end when shutdown begins, before the drain and before any hook runs.
    #[test]
    fn the_event_streams_end_before_any_shutdown_hook_runs() {
        let dir = tempfile::tempdir().unwrap();
        let ctx = AppCtx::new(dir.path().to_path_buf(), Arc::new(NoConfig), None, 0);
        assert!(!ctx.events.is_shut_down());
        ctx.begin_shutdown();
        assert!(ctx.events.is_shut_down());
        assert!(
            !ctx.shutdown_hooks.lock().unwrap().is_empty(),
            "the catalogs' flush is still to run"
        );
    }

    // UAT round 12: on a cache miss, GET /d/<doc> opened the document in
    // `Workspace::session` and then again in `open_view` — two reads, parses
    // and signature checks of the same archive on a 256-unit CPU.
    #[tokio::test]
    async fn a_cold_open_reads_the_archive_once_and_a_warm_one_reads_it_again() {
        let dir = tempfile::tempdir().unwrap();
        let ctx = Arc::new(AppCtx::new(
            dir.path().to_path_buf(),
            Arc::new(NoConfig),
            None,
            0,
        ));
        let app = crate::router(ctx.clone(), None, false);

        let first = app
            .clone()
            .oneshot(Request::get("/api/session").body(Body::empty()).unwrap())
            .await
            .unwrap();
        let cookie = first.headers()[header::SET_COOKIE]
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_string();
        let tenant = TenantId::parse(cookie.split_once('=').unwrap().1).unwrap();

        let doc = DocId::new("doc-cold-open");
        let inner = TenantStore::new(dir.path().join(tenant.as_str()));
        let bytes = clan_sdk::create(clan_sdk::CreateOptions {
            title: "Cold Open".into(),
            brief: "test brief".into(),
            document_type: None,
            no_render: false,
            schema: None,
        })
        .unwrap();
        inner.apply(&Change::create(doc.clone(), bytes)).unwrap();
        let store = Arc::new(Counting {
            inner,
            watched: doc.clone(),
            reads: AtomicUsize::new(0),
        });
        ctx.put_workspace(&tenant, store.clone());

        let open = || {
            app.clone().oneshot(
                Request::get(format!("/api/t/{tenant}/d/{}", doc.as_str()))
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
        };
        assert_eq!(open().await.unwrap().status(), StatusCode::OK);
        assert_eq!(
            store.reads.load(Ordering::SeqCst),
            1,
            "a cold open reads the archive once"
        );
        assert_eq!(open().await.unwrap().status(), StatusCode::OK);
        assert_eq!(
            store.reads.load(Ordering::SeqCst),
            2,
            "a warm open re-reads it as it stands now"
        );
    }
}
