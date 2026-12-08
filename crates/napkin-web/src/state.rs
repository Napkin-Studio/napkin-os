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
}

impl Workspace {
    fn new(store: Arc<dyn DocStore>, ctx: Ctx) -> Self {
        Self {
            store,
            tenant_store: None,
            ctx,
            sessions: Mutex::new(SessionCache::default()),
            library: LibraryCache::new(),
        }
    }

    /// Drop the cached session of `doc` (it was deleted or restored), so the
    /// next request reads the store afresh.
    pub fn forget(&self, doc: &DocId) {
        let mut cache = self.sessions.lock().unwrap();
        cache.open.remove(doc);
        cache.order.retain(|d| d != doc);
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
        if let Some(s) = self.sessions.lock().unwrap().open.get(doc) {
            return Ok((s.clone(), None));
        }
        // Open outside the lock: reading and validating an archive is real work
        // and must not block every other document of this tenant.
        let session = Arc::new(
            Session::with_ctx(self.store.clone(), self.ctx.clone()).with_runs(self.library.runs()),
        );
        let opened = crate::timing::open(&session, doc.clone())?;

        let mut cache = self.sessions.lock().unwrap();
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
    pub desk: crate::desk::DeskMemo,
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
    workspaces: Mutex<HashMap<TenantId, Arc<Workspace>>>,
    /// The feature flags, re-read from `<root>/.napkin/flags.json` every 10 s
    /// (`crate::flags::spawn_reload`). All off by default.
    // TODO(phase-0): Shrey's 0a reload.
    pub flags: parking_lot::RwLock<crate::flags::Flags>,
    /// Run once when the process is told to stop (SIGTERM, Ctrl-C).
    // TODO(phase-0): Shrey's 0a SIGTERM drain.
    shutdown_hooks: parking_lot::Mutex<Vec<Box<dyn FnOnce() + Send>>>,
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
        let events = EventBus::default();
        let push = Arc::new(crate::events::PushSink::new(events.clone()));
        let push_sink: Arc<dyn crate::catalog_change::ChangeSink> = push.clone();
        let ctx = Self {
            seed: None,
            config,
            tokens: TokenStore::default(),
            events,
            push,
            desk: Default::default(),
            exports: ExportStore::default(),
            meter: Meter::new(agent_cap),
            sandbox_origin,
            dogfood: None,
            media_base: None,
            workspaces: Mutex::new(HashMap::new()),
            flags: parking_lot::RwLock::new(crate::flags::load(&root)),
            // Every catalog of the process is flushed, and its handoff left, on stop.
            shutdown_hooks: parking_lot::Mutex::new(vec![Box::new(
                crate::catalog_store::shutdown_all,
            )]),
            catalog_sink: parking_lot::RwLock::new(push_sink),
            root,
        };
        // Open event streams end as the stop arrives, before any other hook
        // (the catalogs' flush is slow on EFS): graceful shutdown waits on them.
        let bus = ctx.events.clone();
        ctx.shutdown_hooks
            .lock()
            .insert(0, Box::new(move || bus.shut_down()));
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

    /// Run `f` once when the process is told to stop, before it exits.
    // TODO(phase-0): Shrey's 0a SIGTERM drain.
    pub fn on_shutdown(&self, f: Box<dyn FnOnce() + Send>) {
        self.shutdown_hooks.lock().push(f);
    }

    /// Run every shutdown hook once, in the order they were added. A hook
    /// that panics does not stop the others.
    pub fn run_shutdown_hooks(&self) {
        let hooks = std::mem::take(&mut *self.shutdown_hooks.lock());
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

    /// Tell the tool where pictures live (see [`crate::media`]).
    pub fn with_media_base(mut self, base: Option<String>) -> Self {
        self.media_base = base;
        self
    }

    /// Give `tenant` a workspace on `store` (tests that count what reaches it).
    #[cfg(test)]
    pub(crate) fn put_workspace(&self, tenant: &TenantId, store: Arc<dyn DocStore>) {
        let ws = Arc::new(Workspace::new(store, tenant.ctx()));
        self.workspaces.lock().unwrap().insert(tenant.clone(), ws);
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
                crate::catalog_store::activate(ts, &tenant.ctx(), flag, &sink);
                self.push_gen_of(tenant, ts);
            }
        }
        ws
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

    fn workspace_only(&self, tenant: &TenantId) -> Arc<Workspace> {
        let mut workspaces = self.workspaces.lock().unwrap();
        if let Some(existing) = workspaces.get(tenant) {
            return existing.clone();
        }
        let tenant_store = Arc::new(TenantStore::new(self.root.join(tenant.as_str())));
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
        let workspace = Arc::new(workspace);
        workspaces.insert(tenant.clone(), workspace.clone());
        workspace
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
                napkin_host::library::install_app(store, bytes).map_err(|e| e.to_string())
            }) {
            Ok(app) => tracing::info!(app = %app.app_id, "seeded"),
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
    // waited on every tenant's EFS write before they were ended.
    #[test]
    fn the_event_streams_end_before_any_other_shutdown_hook_runs() {
        let dir = tempfile::tempdir().unwrap();
        let ctx = AppCtx::new(dir.path().to_path_buf(), Arc::new(NoConfig), None, 0);
        let first = ctx.shutdown_hooks.lock().remove(0);
        first();
        assert!(ctx.events.is_shut_down());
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
