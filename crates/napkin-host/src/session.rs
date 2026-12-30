// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The document a shell has open, and the thin wrapper that runs the OS
//! layer's operations against it.
//!
//! The store's version is the truth. What a session holds is a [`Document`]:
//! a snapshot of one document at the version it was read or last written at,
//! which another writer may already have moved past. Every operation lives in
//! [`crate::ops`] as a function from a snapshot to the [`Change`]s it implies;
//! this wrapper hands them the snapshot, applies what they return through the
//! store's single write funnel, and moves the snapshot on to the version the
//! store reports. The desktop and browser shells keep calling the same methods
//! they always have; a server calls the operations directly, inside its own
//! transaction, and never needs a `Session` at all.

use std::cell::RefCell;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::ctx::Ctx;
use crate::document::{Change, Document, Version};
use crate::error::{HostError, HostResult};
use crate::event::HostEvent;
use crate::library::{self, Backref, BackrefWritten};
use crate::ops::{edit, middleware, read, Outcome};
use crate::store::{DocId, DocStore};
use crate::view::{self, ViewSource};

pub use crate::ops::{attribute, content_type_for, sanitize_asset_name};

/// Napkin's app-signing public key (ed25519, base64). Safe to embed and ship
/// open-source: it can only VERIFY signatures, never forge them. Apps signed by
/// the matching private key are granted scoped host access.
pub const NAPKIN_PUBLIC_KEY: &str = "iE5TL/Am5Tu4jktPTXNp52HhgJWo8eLoDKgjtlyZ4fc=";

/// Scoped capabilities a trusted app may use (the allowlist — extend as needed).
/// Untrusted apps get none of these; they keep only the safe clan:// data/asset
/// /proxy routes.
pub const TRUSTED_CAPABILITIES: &[&str] = &["notify", "set-theme"];

#[derive(Serialize, Deserialize)]
pub struct ManifestInfo {
    pub title: String,
    pub id: String,
    pub version: String,
    pub created_at: String,
    pub updated_at: String,
    pub document_type: Option<String>,
    pub sha256: String,
    pub file_count: usize,
    pub lineage: Option<LineageInfo>,
    pub app: Option<AppMeta>,
    /// Who the document is for, when it has a client (`manifest.client`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client: Option<clan_sdk::ClientRef>,
}

/// App metadata surfaced to the shell (launcher cards, "running an app" chrome).
#[derive(Serialize, Deserialize, Clone)]
pub struct AppMeta {
    pub name: String,
    pub app_id: String,
    pub version: String,
    pub icon: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub struct LineageInfo {
    pub parent_id: String,
    pub parent_uri: String,
    pub parent_sha256: Option<String>,
    pub delta: String,
}

#[derive(Serialize, Deserialize)]
pub struct OpenResult {
    /// The document's id in its store. On the desktop that is its path, which
    /// is what the shell hands back to `install_app` and `open`.
    pub path: String,
    pub manifest: ManifestInfo,
    pub validation: String,
    pub has_human_view: bool,
    /// `"authored"` for template apps / their instances (view.source == "app"),
    /// else `"legacy"` (AI-generated HTML). Drives which edit bridge the shell
    /// injects and how the view is rendered.
    pub render_model: String,
    /// `true` when this file is a template app (document_type == "template").
    pub is_template: bool,
    /// `true` when the app is validly signed by Napkin's key → scoped host
    /// capabilities are available to it. With a library view this is the
    /// installed template's signature, not the document's (see [`crate::view`]).
    pub trusted: bool,
    /// Where the view is served from: `"library"` — the installed app's
    /// current view, same app id and major — or `"document"`, the copy the
    /// document carries. Absent from a reply that predates it: `"document"`.
    #[serde(default)]
    pub view_source: ViewSource,
    /// The app version of the view served: the installed app's for a library
    /// view, else the document's own. `None` for a document that is not an
    /// instance of an app.
    #[serde(default)]
    pub view_version: Option<String>,
}

/// What a write did, once its changes are in the store: the reply for the
/// caller, and the events to fan out.
#[derive(Debug)]
pub struct Applied {
    pub reply: Value,
    pub events: Vec<HostEvent>,
    /// Nothing needed writing (an unchanged edit). The caller still gets its
    /// reply; the shell may still want telling.
    pub noop: bool,
    /// The version the open document is at once the changes are in — the one
    /// the store reported, not one the operation guessed.
    pub version: Option<Version>,
}

/// What one shell is looking at: the snapshot it has open and how it is
/// showing it.
///
/// Shell-local by design. None of it is document state — two viewers of one
/// document each have their own — and none of it is an operation's input
/// except the snapshot, which an operation borrows and never keeps. A shell
/// that runs the operations itself can hold one of these directly; `Session`
/// holds one behind a lock for the shells that want the old object.
///
/// The snapshot is shared (`Arc`): a read takes its own handle under the lock
/// and works on it after letting the lock go, so a read that scans the whole
/// tenant never holds the document up. Nothing changes a snapshot in place; a
/// write or an open puts a new one in (`installs` counts them).
#[derive(Default)]
pub struct ViewState {
    /// The document this view has open, at the version it last read or wrote.
    pub open: Option<Arc<Document>>,
    /// Whether the edit bridge is live (`clan://edit-mode`).
    pub edit_mode: bool,
    /// How many snapshots have been put in, by an open or a write: an open
    /// that read before the count moved does not put its older read over the
    /// newer one ([`Session::open_observed`]).
    pub installs: u64,
}

/// Where [`Session::open_observed`] has got to: each step of an open, as it
/// ends; and where a read ([`Session::read_observed`]) has got to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpenMark {
    /// A read asks for the document's snapshot (it may wait for the view lock).
    Asking,
    /// The view lock is held (the wait for it is over). A read lets it go at
    /// once, with its own handle on the snapshot.
    Locked,
    /// The archive is read from the store.
    Read { bytes: usize },
    /// The archive is parsed and its app signature checked.
    Verified,
    /// The installed app's view is chosen (it may read the template).
    Resolved,
    /// What the shell is told about the document is worked out.
    Described,
    /// A read's work on its snapshot is done (the view lock was not held for it).
    Worked,
}

/// Who hears the marks of a thread's reads ([`observe_reads`]).
pub type ReadMarks = Box<dyn FnMut(OpenMark)>;

thread_local! {
    /// Who hears the marks of every read this thread makes ([`observe_reads`]).
    static READ_MARKS: RefCell<Option<ReadMarks>> = const { RefCell::new(None) };
}

/// Run `f` with `mark` told the steps of every [`Session::read`] made on this
/// thread meanwhile ([`OpenMark::Asking`], [`OpenMark::Locked`],
/// [`OpenMark::Worked`]), so a server can time the wait for the view lock
/// apart from the work. The host keeps no clock; the caller measures.
pub fn observe_reads<T>(mark: ReadMarks, f: impl FnOnce() -> T) -> T {
    struct Restore(Option<ReadMarks>);
    impl Drop for Restore {
        fn drop(&mut self) {
            let before = self.0.take();
            READ_MARKS.with(|m| *m.borrow_mut() = before);
        }
    }
    let _restore = Restore(READ_MARKS.with(|m| m.borrow_mut().replace(mark)));
    f()
}

fn read_mark(m: OpenMark) {
    READ_MARKS.with(|cell| {
        // a mark inside a mark (an observer that reads) is not told twice
        if let Ok(mut held) = cell.try_borrow_mut() {
            if let Some(f) = held.as_mut() {
                f(m);
            }
        }
    });
}

/// The thin wrapper the desktop and browser shells use: a store, the context
/// they act as, and one [`ViewState`].
/// A story and the decision view it was built from.
pub type StoryPair = (
    Arc<crate::ops::decisions::DecisionsView>,
    Arc<crate::ops::story::Built>,
);

pub struct Session {
    store: Arc<dyn DocStore>,
    /// Who this shell acts as when a caller does not say otherwise: the one
    /// local user on the desktop and in the browser. A server passes its own
    /// per-request [`Ctx`] to the `_as` operations instead.
    ctx: Ctx,
    view: Mutex<ViewState>,
    /// Where the jobs a middleware reply names are noted, so the library can say
    /// what is running. Absent for a session nobody lists (tests, one-offs).
    runs: Option<Arc<crate::runs::RunTracker>>,
    /// The decision view of the open snapshot, worked out once per version for
    /// every viewer ([`Self::decisions_view`]).
    decisions: Mutex<Option<(Version, Arc<crate::ops::decisions::DecisionsView>)>>,
    /// The Decisions panel's story of the open snapshot, once per version
    /// ([`Self::story`]), with the decision view it was built from.
    story: Mutex<Option<(Version, StoryPair)>>,
    /// What an agent is shown of the open snapshot, once per version
    /// ([`Self::clan_context_for_agent`]), without `upstream_payload`: that
    /// is built at each call and never kept (clan-extract.md §1.2). The flag
    /// says whether the context carries one.
    agent_ctx: Mutex<Option<(Version, Arc<Value>, bool)>>,
    /// The open document as it leaves the workspace ([`view::full_form`] of
    /// the served archive), kept for the version it was made from: a document
    /// kept slim is made whole once, not on every download and export.
    served: Mutex<Option<(Version, Arc<Served>)>>,
}

/// One handoff [`Session::served`] keeps: the view it carries (the installed
/// template, its version and build time; `None` for the document's own), its
/// bytes (`None` when they are the stored bytes as they are), and whether the
/// stored form is slim ([`view::kept_slim`]).
struct Served {
    view: Option<String>,
    bytes: Option<Vec<u8>>,
    slim: bool,
}

/// Counts the legacy patches that reached the store, so tests can assert that
/// one edit is one write (#9) and an unchanged one is none (F4).
#[cfg(test)]
pub(crate) static SAVE_COUNT: std::sync::atomic::AtomicUsize =
    std::sync::atomic::AtomicUsize::new(0);

impl Session {
    /// The view lock. A panic inside one request's operation must not make every later request on this
    /// document panic too (features/phase-0a.clan), so a poisoned lock is taken back: operations build a new
    /// snapshot and swap it in whole, so a panic leaves the last good one in place.
    fn view_lock(&self) -> std::sync::MutexGuard<'_, ViewState> {
        self.view.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// A session acting as the local user — what the desktop and browser
    /// shells want, and what every existing caller got before `Ctx` existed.
    pub fn new(store: Arc<dyn DocStore>) -> Self {
        Self::with_ctx(store, Ctx::local())
    }

    pub fn with_ctx(store: Arc<dyn DocStore>, ctx: Ctx) -> Self {
        Self {
            store,
            ctx,
            view: Mutex::new(ViewState::default()),
            runs: None,
            decisions: Mutex::new(None),
            story: Mutex::new(None),
            agent_ctx: Mutex::new(None),
            served: Mutex::new(None),
        }
    }

    /// Note every middleware job this session sees in `runs` (the tenant's
    /// [`crate::LibraryCache::runs`]).
    pub fn with_runs(mut self, runs: Arc<crate::runs::RunTracker>) -> Self {
        self.runs = Some(runs);
        self
    }

    pub fn store(&self) -> &Arc<dyn DocStore> {
        &self.store
    }

    /// The context this session acts under by default.
    pub fn ctx(&self) -> &Ctx {
        &self.ctx
    }

    /// The open snapshot: the view lock is held only to take a handle on it.
    fn snapshot_now(&self) -> Option<Arc<Document>> {
        self.view_lock().open.clone()
    }

    /// Run a read against the open snapshot, or fail with "no file open".
    ///
    /// The view lock is held only to take the snapshot; `f` runs after it is
    /// let go, so a read that scans the whole tenant (`/related`,
    /// `/attach-targets`, `/upstream`) does not hold up every other request on
    /// the document. A write meanwhile puts a newer snapshot in and this read
    /// answers from the one it took: the answer it would have given a moment
    /// earlier. Every decision that matters is made again inside
    /// [`Self::perform`], under the lock. The steps are told to whoever
    /// [`observe_reads`] on this thread.
    pub fn read<T>(&self, f: impl FnOnce(&Document) -> HostResult<T>) -> HostResult<T> {
        self.read_observed(&mut read_mark, f)
    }

    /// [`Self::read`], telling `mark` when it asks for the snapshot
    /// ([`OpenMark::Asking`]), when it has it and the lock is let go
    /// ([`OpenMark::Locked`]) and when its work is done ([`OpenMark::Worked`]).
    pub fn read_observed<T>(
        &self,
        mark: &mut dyn FnMut(OpenMark),
        f: impl FnOnce(&Document) -> HostResult<T>,
    ) -> HostResult<T> {
        mark(OpenMark::Asking);
        let doc = self.snapshot_now();
        mark(OpenMark::Locked);
        let doc = doc.ok_or_else(HostError::no_file_open)?;
        let out = f(&doc);
        mark(OpenMark::Worked);
        out
    }

    /// Run a write operation against the open snapshot and apply what it
    /// returns.
    ///
    /// The lock is held from the snapshot the operation sees until the store
    /// has taken its changes, so two writes through one session cannot
    /// interleave, and an open cannot put its read in between (it sees the
    /// install count move). That serialises this process only; another writer
    /// to the same store is what `Change::base` — checked at apply, W2-A4 — is
    /// for.
    pub fn perform(
        &self,
        ctx: &Ctx,
        op: impl FnOnce(&Ctx, &Document) -> HostResult<Outcome>,
    ) -> HostResult<Applied> {
        let mut view = self.view_lock();
        let open = view.open.clone().ok_or_else(HostError::no_file_open)?;
        // A document made before its app widened its schema is written under the app's newer
        // schema when that only widens ([`crate::ops::upgrade`], owner decision 2026-11-25).
        let upgraded = match crate::ops::upgrade::upgraded(&open) {
            Ok(d) => d,
            Err(e) => {
                crate::log::log(&format!("schema upgrade not made: {}", e.message));
                None
            }
        };
        let doc: &Document = upgraded.as_ref().unwrap_or(&*open);
        let outcome = op(ctx, doc)?;
        let events = outcome.events();
        let noop = outcome.is_noop();
        for change in &outcome.changes {
            if let Err(e) = self.commit(&mut view, change) {
                // Another writer moved the stored document on (a background job, another server): the write is refused
                // (409) and nothing is lost, but a snapshot left behind would refuse every write after it until the page
                // was opened again (UAT 2026-12-11, #75: Keep and Cut failed silently). Read the stored document again,
                // so the page's retry is based on the version stored now.
                if e.latest.is_some() && change.doc == *open.id() {
                    drop(view);
                    if let Err(again) = self.open(open.id().clone()) {
                        crate::log::log(&format!(
                            "after a version conflict, the document could not be read again: {}",
                            again.message
                        ));
                    }
                }
                return Err(e);
            }
        }
        Ok(Applied {
            reply: outcome.reply,
            events,
            noop,
            version: view.open.as_ref().map(|d| d.version().clone()),
        })
    }

    /// Apply one change through the store — the only write a session makes —
    /// and, when it is to the open document, put in the snapshot at the
    /// version the store now reports, holding the bytes the store kept. The
    /// snapshot it replaces is not touched: a read still working on it
    /// finishes on it.
    fn commit(&self, view: &mut ViewState, change: &Change) -> HostResult<()> {
        let (version, stored) = self.store.apply_stored(change)?;
        if let Some(open) = view.open.as_ref() {
            if open.id() == &change.doc {
                let next = open.advance_to(change, version, stored)?;
                view.open = Some(Arc::new(next));
                view.installs += 1;
            }
        }
        Ok(())
    }

    pub fn is_open(&self) -> bool {
        self.view_lock().open.is_some()
    }

    pub fn trusted(&self) -> bool {
        self.snapshot_now().is_some_and(|d| d.trusted())
    }

    pub fn current_id(&self) -> Option<DocId> {
        self.snapshot_now().map(|d| d.id().clone())
    }

    /// The version the open snapshot is at — what a write from it is based on.
    pub fn current_version(&self) -> Option<Version> {
        self.snapshot_now().map(|d| d.version().clone())
    }

    /// The packed archive of the open snapshot as handed out — the single-file
    /// handoff ("save as", the web download). It carries the view the user
    /// sees: with a library view, that view is swapped into the copy
    /// ([`view::served_archive`]). A file the workspace keeps as a link is
    /// embedded again and a summary left out is put back, so the copy opens
    /// alone ([`view::full_form`]). The stored document is not
    /// touched; see [`Self::stored_bytes`] for it exactly as stored.
    pub fn raw_bytes(&self) -> HostResult<Vec<u8>> {
        self.read(|d| {
            Ok(match &self.served(d)?.bytes {
                Some(bytes) => bytes.clone(),
                None => d.bytes().to_vec(),
            })
        })
    }

    /// `d` as it leaves the workspace: the library view swapped in, every
    /// link embedded again and the summary whole ([`view::full_form`]),
    /// made once for each version and view.
    fn served(&self, d: &Document) -> HostResult<Arc<Served>> {
        let view = view::served_label(d);
        let mut cache = self.served.lock().unwrap();
        if let Some((_, s)) = cache
            .as_ref()
            .filter(|(v, s)| v == d.version() && s.view == view)
        {
            return Ok(s.clone());
        }
        let bytes = match view::full_form(d, self.store.blobs())? {
            std::borrow::Cow::Borrowed(_) => None,
            std::borrow::Cow::Owned(bytes) => Some(bytes),
        };
        let slim = view::kept_slim(d.clan());
        let s = Arc::new(Served { view, bytes, slim });
        *cache = Some((d.version().clone(), s.clone()));
        Ok(s)
    }

    /// The packed archive as it is kept, links and all: what a store or the
    /// workspace it came from holds (a browser saving its working copy, or
    /// sending it back). Unlike [`Self::raw_bytes`] nothing is materialised,
    /// so a host with no file store can still keep a document whose files
    /// are links (UAT round 4 A15: every save of a spun-off project failed).
    pub fn kept_bytes(&self) -> HostResult<Vec<u8>> {
        self.read(|d| Ok(view::served_archive(d)?.into_owned()))
    }

    /// The packed archive of the open snapshot exactly as stored.
    pub fn stored_bytes(&self) -> HostResult<Vec<u8>> {
        self.read(|d| Ok(d.bytes().to_vec()))
    }

    pub fn title(&self) -> HostResult<String> {
        self.read(|d| Ok(d.title().to_string()))
    }

    /// The open document's app id, when it is an instance of one. What decides
    /// which apps will accept it as a spin-off source.
    pub fn app_id(&self) -> Option<String> {
        self.snapshot_now()
            .and_then(|d| d.app_id().map(String::from))
    }

    // ── Opening ─────────────────────────────────────────────────────────────

    /// Read `id` as it stands now and make it the open snapshot, shown with
    /// the installed app's view when the library has one of the same major
    /// ([`crate::view`]).
    ///
    /// The archive is read, parsed, verified and resolved outside the view
    /// lock, so an open does not hold up the document's other requests. It
    /// must still never put old bytes back: a reopen racing a write could read
    /// the bytes from before the write, and putting them over the snapshot the
    /// write had moved on took the open document back a version, and the reply
    /// to the write carried the old data (UAT round 12: the desk re-read a
    /// Research document while its report was being written, and the page was
    /// handed the document without it). So the read is put in only if no
    /// snapshot went in since the open began (the install count, under the
    /// lock); if one did (a write's, which is newer than anything this open
    /// could have read, or another open's), it stands, and the open answers
    /// from it.
    pub fn open(&self, id: DocId) -> HostResult<OpenResult> {
        self.open_observed(id, &mut |_| {})
    }

    /// [`Self::open`], telling `mark` as each step ends, so a server can time
    /// where an open spends its time. The host keeps no clock (wasm32 has
    /// none it may use); the caller measures between marks. The steps come in
    /// the order `Read`, `Verified`, `Resolved` (outside the lock), `Locked`
    /// (the snapshot is in place, or a newer one is kept) and `Described`.
    pub fn open_observed(
        &self,
        id: DocId,
        mark: &mut dyn FnMut(OpenMark),
    ) -> HostResult<OpenResult> {
        loop {
            let began = self.view_lock().installs;
            // One read: the snapshot holds the bytes it was built from (#10).
            let (bytes, stamp) = self.store.parts().read_stamped(&id)?;
            mark(OpenMark::Read { bytes: bytes.len() });
            // When the catalog's card was made from this very file (same stamp),
            // its version is these bytes' version: the hash is not taken again.
            let catalog = self.store.catalog().filter(|c| c.ready());
            let known = catalog
                .and_then(|c| c.card(id.as_str()))
                .filter(|card| stamp.is_some() && card.stamp == stamp)
                .map(|card| card.version());
            let doc = match known {
                Some(version) => Document::from_bytes_with_version(id.clone(), bytes, version)?,
                None => Document::from_bytes(id.clone(), bytes)?,
            };
            mark(OpenMark::Verified);
            let doc = view::resolve(&*self.store, doc, NAPKIN_PUBLIC_KEY);
            mark(OpenMark::Resolved);
            let shown = {
                let mut state = self.view_lock();
                mark(OpenMark::Locked);
                if state.installs == began {
                    let doc = Arc::new(doc);
                    state.open = Some(doc.clone());
                    state.installs += 1;
                    Some(doc)
                } else {
                    // A write or another open put a snapshot in meanwhile: it
                    // stands. When it is of another document, read again.
                    state.open.clone().filter(|d| d.id() == &id)
                }
            };
            if let Some(doc) = shown {
                let validated = catalog.and_then(|c| c.validated(doc.version()));
                let result = read::describe_with(&doc, validated);
                mark(OpenMark::Described);
                return Ok(result);
            }
        }
    }

    // ── Reading ─────────────────────────────────────────────────────────────

    /// One entry of the open archive, as text. Backs the shell's `get_data` /
    /// `get_chain` / `get_agent_state` / `get_context`.
    pub fn entry_string(&self, path: &str) -> HostResult<String> {
        self.read(|d| read::entry_string(d, path))
    }

    pub fn human_html(&self) -> HostResult<String> {
        let store = self.store.clone();
        self.read(|d| read::human_html_with(d, store.blobs()))
    }

    /// The page the app frame loads (`clan://document?model=&capture=&theme=`),
    /// composed from the open view for the frame's `reach` ([`crate::frame`]).
    pub fn frame_page(&self, query: &str, reach: crate::frame::Reach) -> HostResult<String> {
        let store = self.store.clone();
        self.read(|d| read::frame_page_with(d, query, reach, store.blobs()))
    }

    /// The frame page for `query` composed for [`crate::frame::Reach::Relative`],
    /// with its key ([`read::frame_key`]), both read from one snapshot so they
    /// agree. `held` is asked first: when it says the caller already holds the
    /// page under that key, or the browser does, nothing is composed and the
    /// page is `None`.
    pub fn frame_page_keyed(
        &self,
        query: &str,
        held: &mut dyn FnMut(&crate::frame::FrameKey) -> bool,
    ) -> HostResult<(crate::frame::FrameKey, Option<String>)> {
        let store = self.store.clone();
        self.read(|d| {
            let key = read::frame_key(d, query)?;
            if held(&key) {
                return Ok((key, None));
            }
            let page =
                read::frame_page_with(d, query, crate::frame::Reach::Relative, store.blobs())?;
            Ok((key, Some(page)))
        })
    }

    /// `GET /assets/<rel>` — serve a binary asset from inside the artifact ZIP.
    pub fn serve_asset(&self, rel: &str) -> HostResult<(String, Vec<u8>)> {
        read::check_asset_path(rel)?;
        let store = self.store.clone();
        self.read(|d| read::serve_asset(d, rel, store.blobs()))
    }

    /// `GET /chain` — the decision chain as JSON (lazy fetch for the view).
    pub fn chain_json(&self) -> HostResult<Value> {
        self.read(read::chain_json)
    }

    /// Compose a standalone document from the open `.clan`. Returns
    /// `(html, filename_stem)`.
    pub fn compose_export(&self, provenance: bool, no_brand: bool) -> HostResult<(String, String)> {
        let store = self.store.clone();
        self.read(|d| {
            let served = self.served(d)?;
            if let (true, Some(bytes)) = (served.slim, &served.bytes) {
                // Kept slim: the handoff carries the view, its page and the
                // whole projection, and the export is composed from it.
                let whole = Document::from_bytes(d.id().clone(), bytes.clone())?;
                return read::compose_export(&whole, provenance, no_brand);
            }
            if !d.clan().manifest().files.iter().any(|f| f.linked) {
                return read::compose_export(d, provenance, no_brand);
            }
            // The export inlines pictures from the archive: give it one
            // that holds them.
            let whole = crate::blobs::materialise(d.clan(), store.blobs())?;
            let d = Document::from_bytes(d.id().clone(), whole)?;
            read::compose_export(&d, provenance, no_brand)
        })
    }

    /// Splice each attachment's cached extracted text into `payload`. A no-op
    /// with nothing open.
    pub fn attach_extracted_text(&self, payload: &mut Value) {
        if let Some(d) = self.snapshot_now() {
            read::attach_extracted_text(&d, self.store.blobs(), payload);
        }
    }

    /// Put a Deck's attached files into `context` for its `build_deck`
    /// request ([`read::attach_deck_documents`]). A no-op with nothing open,
    /// for any other task and for any other app.
    pub fn attach_deck_documents(&self, payload: &Value, context: &mut Value) {
        if let Some(d) = self.view_lock().open.as_ref() {
            read::attach_deck_documents(d, self.store.blobs(), payload, context);
        }
    }

    /// The open document's client: its registry record, when the document names a client the registry knows.
    pub fn open_client(&self) -> Option<crate::clients::ClientRecord> {
        let id = self
            .view
            .lock()
            .unwrap()
            .open
            .as_ref()
            .and_then(|d| d.clan().manifest().client.as_ref().map(|c| c.id.clone()))?;
        crate::clients::get(&*self.store, &id).ok()
    }

    /// The open document's client's model settings, as the middleware reads them (`clan.client_models`,
    /// features/ideation-fable-consent.clan): `{"fable": bool}`. A document with no client, or one the registry
    /// does not know, reads as on: the default (owner, 2026-12-06).
    pub fn client_models(&self) -> Value {
        serde_json::json!({ "fable": self.open_client().map_or(true, |c| c.fable_on()) })
    }

    /// The provenance bundle an agent reads; `null` with nothing open. Worked
    /// out once per version of the open snapshot.
    pub fn clan_context_for_agent(&self) -> Value {
        let Some(snapshot) = self.snapshot_now() else {
            return Value::Null;
        };
        let d: &Document = &snapshot;
        // The research a brief carries is sent and thrown away, never kept
        // (clan-extract.md §1.2): it is left out of what is cached and built
        // again at each call.
        let with_payload = |mut ctx: Value, has: bool| {
            if has {
                if let (Some(obj), Some(up)) = (ctx.as_object_mut(), read::upstream_payload(d)) {
                    obj.insert("upstream_payload".into(), up.payload);
                }
            }
            ctx
        };
        let mut cached = self.agent_ctx.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((v, ctx, has)) = cached.as_ref() {
            if v == d.version() {
                return with_payload((**ctx).clone(), *has);
            }
        }
        let mut ctx = read::clan_context_for_agent(d);
        let payload = ctx
            .as_object_mut()
            .and_then(|o| o.remove("upstream_payload"));
        *cached = Some((
            d.version().clone(),
            Arc::new(ctx.clone()),
            payload.is_some(),
        ));
        if let (Some(obj), Some(p)) = (ctx.as_object_mut(), payload) {
            obj.insert("upstream_payload".into(), p);
        }
        ctx
    }

    /// `GET /decisions` of the open snapshot for no viewer in particular,
    /// worked out once per version: a caller marks its own viewer with
    /// [`crate::ops::decisions::mark_viewer`] on a clone.
    pub fn decisions_view(&self) -> HostResult<Arc<crate::ops::decisions::DecisionsView>> {
        self.read(|d| {
            let mut cached = self.decisions.lock().unwrap_or_else(|e| e.into_inner());
            if let Some((v, view)) = cached.as_ref() {
                if v == d.version() {
                    return Ok(view.clone());
                }
            }
            let view = Arc::new(crate::ops::decisions::decisions_for(d, None)?);
            *cached = Some((d.version().clone(), view.clone()));
            Ok(view)
        })
    }

    /// The story of the open snapshot (features/decisions-panel-plain.clan),
    /// built once per version from [`Self::decisions_view`] and cached with it.
    pub fn story(&self) -> HostResult<StoryPair> {
        let dv = self.decisions_view()?;
        self.read(|d| {
            let mut cached = self.story.lock().unwrap_or_else(|e| e.into_inner());
            if let Some((v, pair)) = cached.as_ref() {
                if v == d.version() {
                    return Ok(pair.clone());
                }
            }
            // A write may have landed since the view was read: build from this snapshot's own view.
            let dv = if dv.version == d.version().as_str() {
                dv.clone()
            } else {
                Arc::new(crate::ops::decisions::decisions_for(d, None)?)
            };
            let built = Arc::new(crate::ops::story::build(d, &dv));
            let pair = (dv, built);
            *cached = Some((d.version().clone(), pair.clone()));
            Ok(pair)
        })
    }

    /// `GET /story/row?id=`: one row's detail, read from the open snapshot.
    pub fn story_row(
        &self,
        id: &str,
        viewer: Option<&str>,
    ) -> HostResult<Option<crate::ops::story::RowDetail>> {
        let (dv, built) = self.story()?;
        self.read(|d| Ok(built.row(d, &dv, id, viewer)))
    }

    /// `GET /upstream` — what changed in each ancestor the open document
    /// carries (Contract 4 §8.1, item 6), the ancestors as the store holds
    /// them for `ctx`.
    pub fn upstream_as(&self, ctx: &Ctx) -> HostResult<Value> {
        self.read(|d| Ok(library::upstream_status(&*self.store, ctx, d)))
    }

    /// Tell the open document's parents what its decision `decision` did
    /// with something it carried (Contract 4 §7.4), as the person in `ctx`.
    /// Called after the decision is written: the snapshot holds it. Writes
    /// only to the parents, never to the open document, and runs on the
    /// snapshot with the view lock let go (finding a parent may read the
    /// tenant).
    pub fn write_backrefs_as(
        &self,
        ctx: &Ctx,
        decision: &str,
        backref: &Backref,
    ) -> Vec<BackrefWritten> {
        self.read(|d| {
            Ok(library::write_backrefs(
                &*self.store,
                ctx,
                d,
                decision,
                backref,
            ))
        })
        .unwrap_or_default()
    }

    // ── Transient view state ────────────────────────────────────────────────

    pub fn set_edit_mode(&self, active: bool) {
        self.view_lock().edit_mode = active;
    }

    pub fn edit_mode(&self) -> bool {
        self.view_lock().edit_mode
    }

    // ── Writing ─────────────────────────────────────────────────────────────
    //
    // Each write comes twice: as the session's own context (what the desktop
    // and browser shells have always called) and `_as` an explicit one (what
    // the routing table calls with the context the shell resolved).

    pub fn snapshot(&self, rendered_html: &str) -> HostResult<()> {
        self.snapshot_as(&self.ctx, rendered_html).map(|_| ())
    }

    pub fn snapshot_as(&self, ctx: &Ctx, rendered_html: &str) -> HostResult<Applied> {
        let applied = self.perform(ctx, |c, d| edit::snapshot(c, d, rendered_html))?;
        crate::log::log("snapshot: written to human/index.html");
        Ok(applied)
    }

    pub fn save_patch(&self, id: String, content: String) -> HostResult<()> {
        self.save_patch_as(&self.ctx, &id, &content).map(|_| ())
    }

    pub fn save_patch_as(&self, ctx: &Ctx, id: &str, content: &str) -> HostResult<Applied> {
        let applied = self.perform(ctx, |c, d| edit::save_patch(c, d, id, content))?;
        if !applied.noop {
            #[cfg(test)]
            SAVE_COUNT.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            crate::log::log(&format!("save_patch: done, file repacked. id={id:?}"));
        }
        Ok(applied)
    }

    /// Handle a `clan://patch` request body. Saves the patch exactly once and
    /// returns the payload for the informational `clan-patch-saved` event.
    /// The frontend listener must treat that event as a notification only and
    /// never call `save_patch` in response — doing so writes the file twice (#9).
    pub fn handle_patch_request(&self, body: &str) -> Option<Value> {
        self.handle_patch_request_as(&self.ctx, body)
            .map(|a| a.reply)
    }

    pub fn handle_patch_request_as(&self, ctx: &Ctx, body: &str) -> Option<Applied> {
        let json = serde_json::from_str::<Value>(body).ok()?;
        let id = json["id"].as_str()?;
        let content = json["content"].as_str()?;
        self.save_patch_as(ctx, id, content).ok()
    }

    /// `POST /patch-data` — structured write to shared/data.yaml with attribution,
    /// recorded in the decision chain (the provenance-native human/AI co-author
    /// write path).
    pub fn patch_data(&self, body: &str) -> HostResult<Value> {
        self.patch_data_as(&self.ctx, body).map(|a| a.reply)
    }

    /// [`Self::patch_data`] under an explicit context — the server's path, where
    /// the actor is whoever authenticated this request.
    pub fn patch_data_as(&self, ctx: &Ctx, body: &str) -> HostResult<Applied> {
        let input = edit::PatchData::parse(body)?;
        self.perform(ctx, |c, d| edit::patch_data(c, d, input))
    }

    /// `POST /patch-schema` — move the document to a newer output schema (ops::edit::patch_schema).
    pub fn patch_schema_as(&self, ctx: &Ctx, body: &str) -> HostResult<Applied> {
        let schema = body.to_string();
        self.perform(ctx, |c, d| edit::patch_schema(c, d, &schema))
    }

    /// `POST /fork` — fork into ≥2 branch siblings written next to the parent.
    /// Does NOT advance the open document.
    pub fn fork(&self, body: &str) -> HostResult<Value> {
        self.fork_as(&self.ctx, body).map(|a| a.reply)
    }

    pub fn fork_as(&self, ctx: &Ctx, body: &str) -> HostResult<Applied> {
        let agents = edit::parse_fork(body)?;
        let store = self.store.clone();
        self.perform(ctx, |c, d| edit::fork(c, d, &*store, &agents))
    }

    /// `POST /upload-asset?name=&agent=` — store a binary asset inside the archive.
    pub fn upload_asset(
        &self,
        name: &str,
        agent: Option<&str>,
        body: Vec<u8>,
    ) -> HostResult<Value> {
        self.upload_asset_as(&self.ctx, name, agent, body)
            .map(|a| a.reply)
    }

    pub fn upload_asset_as(
        &self,
        ctx: &Ctx,
        name: &str,
        agent: Option<&str>,
        body: Vec<u8>,
    ) -> HostResult<Applied> {
        let name = edit::parse_asset_name(name)?;
        let store = self.store.clone();
        self.perform(ctx, |c, d| {
            edit::upload_asset(c, d, store.blobs(), &name, agent, body)
        })
    }

    /// `GET /asset-text?name=`: the words written down from a recording ([`read::asset_text`]).
    pub fn asset_text(&self, name: &str) -> HostResult<Value> {
        let store = self.store.clone();
        self.read(|d| read::asset_text(d, store.blobs(), name))
    }

    /// The sha256 of a file in the open document, without reading its bytes.
    pub fn recording_sha(&self, name: &str) -> Option<String> {
        read::recording_sha(&*self.snapshot_now()?, name)
    }

    /// `POST /set-asset-text?name=`, and the listener's words landing ([`edit::set_asset_text`]).
    pub fn set_asset_text_as(
        &self,
        ctx: &Ctx,
        name: &str,
        text: &str,
        heard: Option<&Value>,
    ) -> HostResult<Applied> {
        let store = self.store.clone();
        self.perform(ctx, |c, d| {
            edit::set_asset_text(c, d, store.blobs(), name, text, heard)
        })
    }

    /// Update the open document's title (e.g. to the AI-set brief name).
    pub fn set_title(&self, title: &str) -> HostResult<Value> {
        self.set_title_as(&self.ctx, title).map(|a| a.reply)
    }

    pub fn set_title_as(&self, ctx: &Ctx, title: &str) -> HostResult<Applied> {
        self.perform(ctx, |c, d| edit::set_title(c, d, title))
    }

    /// Replace or append `agent/context.md`.
    pub fn set_context(&self, markdown: &str, append: bool) -> HostResult<Value> {
        self.set_context_as(&self.ctx, markdown, append)
            .map(|a| a.reply)
    }

    pub fn set_context_as(&self, ctx: &Ctx, markdown: &str, append: bool) -> HostResult<Applied> {
        self.perform(ctx, |c, d| edit::set_context(c, d, markdown, append))
    }

    /// Apply the `change` a `napkin.middleware/1` reply carries to the open
    /// document, as `process:middleware` (see [`middleware::apply`]).
    pub fn apply_middleware_as(&self, ctx: &Ctx, reply: &Value) -> HostResult<Applied> {
        let store = self.store.clone();
        self.perform(ctx, |c, d| middleware::apply(c, d, reply, store.blobs()))
    }

    /// Settle what the proxy brought back for `request_kind: "middleware"`:
    /// `envelope` is the proxy's `{ok, status, endpoint, data, error}`.
    ///
    /// A reply that is not `napkin.middleware/1` becomes an error the app sees
    /// (M4 — see [`middleware::check_api`]). A reply with a `change` has it
    /// applied here, by the host, and the app gets the envelope back with
    /// `change` replaced by `{applied: true, version, base_stale, applied_fields,
    /// contested_fields, contests}` or
    /// `{applied: false, reason}`. When a change landed, or was `already
    /// applied` by another poll, the envelope also
    /// carries `clan: {id, revision, version, data}` — the document as it now stands —
    /// so the view can refresh without writing anything. The app never writes
    /// middleware output itself; what it is handed is informational. Returns
    /// the events the apply fans out: the same `clan-data-changed` a
    /// patch-data emits.
    pub fn settle_middleware(&self, ctx: &Ctx, mut envelope: Value) -> (Value, Vec<HostEvent>) {
        // The upstream call itself failed: already an error, nothing to settle.
        if envelope.get("ok").and_then(Value::as_bool) != Some(true) {
            return (envelope, Vec::new());
        }
        let data = envelope.get("data").cloned().unwrap_or(Value::Null);
        if let Err(e) = middleware::check_api(&data) {
            return (
                serde_json::json!({
                    "ok": false,
                    "status": envelope.get("status").cloned().unwrap_or(Value::Null),
                    "endpoint": envelope.get("endpoint").cloned().unwrap_or(Value::Null),
                    // Whatever answered is not the middleware; its body is not
                    // passed on as if it were.
                    "data": Value::Null,
                    "error": e.message,
                }),
                Vec::new(),
            );
        }
        // A finished Brand Clan build hands its write plan to the host, which saves it once
        // (features/brand-build-host-save.clan): before the job is recorded, so a save that
        // fails is recorded as the failure it is.
        let data = match self.settle_brand_build(data) {
            Some(d) => {
                envelope["data"] = d.clone();
                d
            }
            None => envelope.get("data").cloned().unwrap_or(Value::Null),
        };
        // Whatever else it carries, the reply says what the job is doing.
        if let (Some(runs), Some(doc)) = (&self.runs, self.current_id()) {
            runs.record(&doc, &data);
        }
        if data.get("change").map_or(true, Value::is_null) {
            return (envelope, Vec::new());
        }
        let (settled, events) = match self.apply_middleware_as(ctx, &data) {
            Ok(done) => {
                let mut reply = done.reply;
                if reply.get("applied").and_then(Value::as_bool) == Some(true) {
                    if let (Some(obj), Some(v)) = (reply.as_object_mut(), done.version) {
                        obj.insert("version".into(), Value::String(v.to_string()));
                    }
                }
                (reply, done.events)
            }
            Err(e) => (middleware::refused(e.message), Vec::new()),
        };
        let landed = settled.get("applied").and_then(Value::as_bool) == Some(true)
            && settled.get("noop").is_none();
        // Someone else's poll (the shell's job watcher, another tab) applied
        // this change first: the page asking now holds data from before it,
        // so it is handed the document too, or it never redraws.
        let caught_up = settled.get("reason").and_then(Value::as_str) == Some("already applied");
        envelope["data"]["change"] = settled;
        // The view holds its own copy of the data (`window.__CLAN__.data`) and
        // nothing re-reads the archive into it after a host-side write — a
        // patch-data refreshes it from the patch the page itself sent. So the
        // document as it now stands rides back beside the middleware's reply,
        // in the same shape the request's `clan` had, for the bridge to swap
        // in and announce with `clan:dataupdated`. Outside `data`: that is the
        // middleware's body, and this is the host's.
        if landed || caught_up {
            if let Some(clan) = self.document_now() {
                envelope["clan"] = clan;
            }
        }
        (envelope, events)
    }

    /// A done `brand_build` reply with a write plan (`result.write`): the plan carried out
    /// ([`crate::brand_clan::settle_build`]) and the reply rewritten for the page: where the
    /// Brand Clan was saved instead of the plan and its bytes, or a failed job with the
    /// host's reason. `None` for every other reply, which goes on untouched.
    fn settle_brand_build(&self, mut data: Value) -> Option<Value> {
        let done = data.get("task").and_then(Value::as_str) == Some("brand_build")
            && data.pointer("/job/state").and_then(Value::as_str) == Some("done");
        let write = data
            .pointer("/result/write")
            .filter(|w| w.is_object())?
            .clone();
        if !done {
            return None;
        }
        let job = data
            .pointer("/job/id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let result = data.get_mut("result").and_then(Value::as_object_mut)?;
        result.remove("write");
        match crate::brand_clan::settle_build(self.store().as_ref(), &job, &write) {
            Ok(saved) => {
                for k in ["document_id", "path", "pending"] {
                    result.insert(k.into(), saved.get(k).cloned().unwrap_or(Value::Null));
                }
                if saved.get("unchanged").and_then(Value::as_bool) == Some(true) {
                    result.insert("unchanged".into(), Value::Bool(true));
                }
            }
            Err(e) => {
                data["job"]["state"] = Value::from("failed");
                data["job"]["error"] = serde_json::json!({
                    "type": "host_write_failed",
                    "message": format!("The Brand Clan could not be saved: {}", e.message),
                });
                data["result"] = Value::Null;
            }
        }
        Some(data)
    }

    /// The open document as it now stands, in the shape a request's `clan`
    /// has — what rides back beside a reply after a host-side write, so the
    /// view can swap it into `window.__CLAN__.data`.
    pub fn document_now(&self) -> Option<Value> {
        self.read(|d| {
            Ok(serde_json::json!({
                "id": d.clan().document_id(),
                "revision": d.clan().manifest().id,
                "version": d.version().as_str(),
                "data": read::data_json(d),
                "edits": crate::ops::members::edits_map(d.clan()),
            }))
        })
        .ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::FsStore;
    use clan_sdk::ClanFile;

    /// Serialises tests that assert on the global SAVE_COUNT, so one test's
    /// saves never land inside another's before/after delta window.
    static SAVE_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// Create a real .clan file on disk and open it into a fresh session.
    fn open_temp_clan() -> (tempfile::TempDir, Session, DocId) {
        let dir = tempfile::tempdir().unwrap();
        let id = DocId::from(dir.path().join("test.clan"));
        let bytes = clan_sdk::create(clan_sdk::CreateOptions {
            title: "Viewer Test".into(),
            brief: "test brief".into(),
            document_type: None,
            no_render: false,
            schema: None,
        })
        .unwrap();
        std::fs::write(id.as_str(), bytes).unwrap();

        let session = Session::new(Arc::new(FsStore::new(dir.path().to_path_buf())));
        session.open(id.clone()).unwrap();
        (dir, session, id)
    }

    fn saves() -> usize {
        SAVE_COUNT.load(std::sync::atomic::Ordering::SeqCst)
    }

    // features/phase-0a.clan: a panic while one request holds the view lock must not make every later request
    // on the same document panic on a poisoned lock.
    #[test]
    fn a_panic_under_the_view_lock_does_not_poison_later_requests() {
        let (_dir, session, _id) = open_temp_clan();
        let session = std::sync::Arc::new(session);
        let s = session.clone();
        let _ = std::thread::spawn(move || {
            let _held = s.view_lock();
            panic!("an operation that panics");
        })
        .join();
        assert!(session.view.is_poisoned());
        assert!(session.is_open());
        assert_eq!(session.title().unwrap(), "Viewer Test");
    }

    // Regression for #10: opening must not read the file from disk twice.
    // The snapshot's own bytes are the ones that were read, and must match
    // what is on disk at the version it was opened at.
    #[test]
    fn open_populates_state_from_single_read() {
        let (_dir, session, id) = open_temp_clan();

        let view = session.view.lock().unwrap();
        let loaded = view.open.as_ref().expect("state must hold the opened file");
        assert_eq!(loaded.title(), "Viewer Test");
        assert_eq!(
            loaded.bytes(),
            std::fs::read(id.as_str()).unwrap().as_slice(),
            "in-memory archive must match the file on disk"
        );
    }

    // Regression for #9: one clan://patch request must produce exactly one
    // save (one repack + one disk write), with the emitted payload echoing
    // the edit. The frontend listener must never save again.
    #[test]
    fn patch_request_saves_exactly_once() {
        let _guard = SAVE_TEST_LOCK.lock().unwrap();
        let (_dir, session, id) = open_temp_clan();

        let before = saves();
        let payload = session
            .handle_patch_request(r#"{"id":"heading-0","content":"Edited Title"}"#)
            .expect("valid patch body must save and return a payload");
        assert_eq!(saves() - before, 1, "a single edit must save exactly once");
        assert_eq!(payload["id"], "heading-0");
        assert_eq!(payload["content"], "Edited Title");

        // The patch landed on disk exactly once.
        let on_disk = ClanFile::open(id.as_str()).unwrap();
        let patches = on_disk.read_entry_string("human/patches.yaml").unwrap();
        assert_eq!(patches.matches("heading-0").count(), 1);
        assert!(patches.contains("Edited Title"));
    }

    #[test]
    fn patch_request_rejects_malformed_bodies() {
        let _guard = SAVE_TEST_LOCK.lock().unwrap();
        let (_dir, session, _id) = open_temp_clan();
        let before = saves();
        assert!(session.handle_patch_request("not json").is_none());
        assert!(session.handle_patch_request(r#"{"id":"x"}"#).is_none());
        assert_eq!(saves(), before, "malformed bodies must not trigger saves");
    }

    // F4: re-saving identical content for the same id is a no-op — the blur
    // bridge can fire on focus-without-change, and that must not churn the file.
    #[test]
    fn resaving_identical_content_is_a_noop() {
        let _guard = SAVE_TEST_LOCK.lock().unwrap();
        let (_dir, session, id) = open_temp_clan();

        // First save lands.
        session
            .save_patch("heading-0".into(), "Same Title".into())
            .unwrap();
        let after_first = std::fs::read(id.as_str()).unwrap();
        let count_after_first = saves();

        // Identical re-save: no rewrite, no SAVE_COUNT increment, bytes unchanged.
        session
            .save_patch("heading-0".into(), "Same Title".into())
            .unwrap();
        assert_eq!(
            saves(),
            count_after_first,
            "identical re-save must be skipped (F4)"
        );
        assert_eq!(
            after_first,
            std::fs::read(id.as_str()).unwrap(),
            "file must be byte-identical"
        );

        // A genuine change still writes.
        session
            .save_patch("heading-0".into(), "Changed Title".into())
            .unwrap();
        assert!(saves() > count_after_first, "a real edit must still save");
        let on_disk = ClanFile::open(id.as_str()).unwrap();
        assert!(on_disk
            .read_entry_string("human/patches.yaml")
            .unwrap()
            .contains("Changed Title"));
    }

    // --- clan:// API routes ---

    #[test]
    fn patch_schema_moves_a_document_to_a_newer_schema_once() {
        let (_dir, session, id) = open_temp_clan();
        let ctx = session.ctx.clone();
        let schema =
            r#"{"type":"object","properties":{"script":{"type":"string","maxLength":1500}}}"#;
        let first = session
            .patch_schema_as(&ctx, schema)
            .expect("patch-schema should succeed");
        assert_eq!(first.reply["changed"], true);
        let on_disk = ClanFile::open(id.as_str()).unwrap();
        let stored: Value = serde_json::from_str(
            &on_disk
                .read_entry_string("agent/output-schema.json")
                .unwrap(),
        )
        .unwrap();
        assert_eq!(stored, serde_json::from_str::<Value>(schema).unwrap());
        // The same schema again changes nothing.
        let again = session.patch_schema_as(&ctx, schema).unwrap();
        assert_eq!(again.reply["changed"], false);
        // Not JSON: refused.
        assert!(session.patch_schema_as(&ctx, "{not json").is_err());
    }

    #[test]
    fn patch_data_writes_data_and_attributed_decision() {
        let (_dir, session, id) = open_temp_clan();

        let body = r#"{"patch":{"verdict":"HubSpot"},"agent":"human","action":"set verdict","rationale":"best fit","pinned":true}"#;
        let out = session.patch_data(body).expect("patch-data should succeed");
        assert_eq!(out["ok"], true);
        assert_eq!(out["keys"][0], "verdict");

        let on_disk = ClanFile::open(id.as_str()).unwrap();
        let data = on_disk.read_entry_string("shared/data.yaml").unwrap();
        assert!(data.contains("HubSpot"), "data layer updated: {data}");
        let chain = on_disk
            .read_entry_string("agent/decision-chain.yaml")
            .unwrap();
        assert!(
            chain.contains("human"),
            "decision attributed to human: {chain}"
        );
        assert!(
            chain.contains("verdict"),
            "fields_changed records the key: {chain}"
        );
    }

    // The body's `agent` is a claim; the actor is whoever the shell says asked.
    // Both survive in the chain, and the claim cannot displace the actor.
    #[test]
    fn attribution_comes_from_ctx_and_the_body_agent_is_only_a_claim() {
        let (_dir, session, id) = open_temp_clan();
        let ctx = Ctx::new(crate::ctx::Actor::human("u-42").unwrap());
        let body = r#"{"patch":{"tone":"warm"},"agent":"analysis-model","rationale":"drafted"}"#;
        session.patch_data_as(&ctx, body).unwrap();

        let chain = ClanFile::open(id.as_str())
            .unwrap()
            .read_entry("agent/decision-chain.yaml")
            .unwrap();
        let chain = clan_sdk::DecisionChain::from_yaml(&chain).unwrap();
        let newest = &chain.decisions[0];
        assert_eq!(newest.agent, "analysis-model", "the claim is kept");
        assert_eq!(newest.actor.as_deref(), Some("human:u-42"));
        assert_eq!(newest.claimed_agent.as_deref(), Some("analysis-model"));
        assert_eq!(newest.kind.as_deref(), Some("edit"));
        assert_eq!(newest.rationale, "drafted", "the rationale is the caller's");
        assert_eq!(newest.fields_changed, vec!["tone".to_string()]);
        assert!(newest.scope.is_none(), "no tenancy, no scope");
        assert!(newest.id.as_deref().unwrap().starts_with("d_"));

        // A scoped context records its scope; a claim equal to the actor is
        // not recorded twice.
        let ctx = ctx.with_scope(crate::ctx::Scope {
            org: Some("o1".into()),
            brand: Some("b1".into()),
        });
        let body = r#"{"patch":{"tone":"cool"},"agent":"human:u-42"}"#;
        session.patch_data_as(&ctx, body).unwrap();
        let chain = ClanFile::open(id.as_str())
            .unwrap()
            .read_entry("agent/decision-chain.yaml")
            .unwrap();
        let chain = clan_sdk::DecisionChain::from_yaml(&chain).unwrap();
        let newest = &chain.decisions[0];
        let scope = newest.scope.as_ref().unwrap();
        assert_eq!(scope.org.as_deref(), Some("o1"));
        assert_eq!(scope.brand.as_deref(), Some("b1"));
        assert!(newest.claimed_agent.is_none());
        assert_eq!(newest.rationale, "");
    }

    // Contract 3 (features/contract-v3.clan): /patch-data records the
    // decision's targets and cites, so a decision tree can tell versions apart
    // without parsing the action's words.
    #[test]
    fn patch_data_records_targets_and_cites() {
        let (_dir, session, id) = open_temp_clan();
        let doc_id = ClanFile::open(id.as_str())
            .unwrap()
            .document_id()
            .to_string();
        let body = serde_json::json!({
            "patch": {"shots": {"shot_A": {"rank": "a1"}}},
            "agent": "dex",
            "action": "plan shot 1",
            "targets": [format!("{doc_id}#shots[shot_A]"), format!("{doc_id}#shots[shot_A].rank")],
            "cites": [format!("{doc_id}#jobs[job_B]"), "other_doc#findings[f_1]", "d_01K7ABCDEF0123456789"],
        });
        session.patch_data(&body.to_string()).unwrap();
        let chain = ClanFile::open(id.as_str())
            .unwrap()
            .read_entry("agent/decision-chain.yaml")
            .unwrap();
        let newest = &clan_sdk::DecisionChain::from_yaml(&chain)
            .unwrap()
            .decisions[0];
        assert_eq!(
            newest.targets,
            vec![
                format!("{doc_id}#shots[shot_A]"),
                format!("{doc_id}#shots[shot_A].rank")
            ]
        );
        assert_eq!(newest.cites.len(), 3);
        assert_eq!(
            newest.kind.as_deref(),
            Some("edit"),
            "the kind stays edit; the verb is the contract"
        );
    }

    // A body without targets and cites records the same decision it always
    // did: no targets or cites keys appear in the chain.
    #[test]
    fn patch_data_without_targets_writes_the_decision_as_before() {
        let (_dir, session, id) = open_temp_clan();
        session
            .patch_data(
                r#"{"patch":{"tone":"warm"},"agent":"human","action":"set tone","rationale":"r"}"#,
            )
            .unwrap();
        let chain = ClanFile::open(id.as_str())
            .unwrap()
            .read_entry_string("agent/decision-chain.yaml")
            .unwrap();
        assert!(!chain.contains("targets"), "{chain}");
        assert!(!chain.contains("cites"), "{chain}");
        let parsed = clan_sdk::DecisionChain::from_yaml(chain.as_bytes()).unwrap();
        let newest = &parsed.decisions[0];
        let mut expected = newest.clone();
        expected.targets = Vec::new();
        expected.cites = Vec::new();
        assert_eq!(
            serde_yaml::to_string(newest).unwrap(),
            serde_yaml::to_string(&expected).unwrap()
        );
    }

    #[test]
    fn patch_data_refuses_bad_targets_and_cites() {
        let (_dir, session, id) = open_temp_clan();
        let doc_id = ClanFile::open(id.as_str())
            .unwrap()
            .document_id()
            .to_string();
        let bad = |extra: serde_json::Value| {
            let mut body =
                serde_json::json!({"patch": {"tone": "x"}, "agent": "dex", "action": "set"});
            body.as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            session.patch_data(&body.to_string()).unwrap_err().status
        };
        assert_eq!(bad(serde_json::json!({"targets": "not-a-list"})), 400);
        assert_eq!(bad(serde_json::json!({"targets": [7]})), 400);
        assert_eq!(bad(serde_json::json!({"targets": ["no-hash"]})), 400);
        assert_eq!(
            bad(serde_json::json!({"targets": [format!("{doc_id}#shots[0]")]})),
            400,
            "positional"
        );
        assert_eq!(
            bad(serde_json::json!({"targets": [format!("{doc_id}#shots[a.b]")]})),
            400
        );
        assert_eq!(
            bad(serde_json::json!({"targets": ["another_doc#shots[shot_A]"]})),
            400,
            "not this document"
        );
        assert_eq!(bad(serde_json::json!({"cites": ["x_123"]})), 400);
        // Targets with no agent have no decision to sit on.
        let body =
            serde_json::json!({"patch": {"tone": "y"}, "targets": [format!("{doc_id}#tone")]});
        assert_eq!(
            session.patch_data(&body.to_string()).unwrap_err().status,
            400
        );
    }

    #[test]
    fn patch_data_rejects_non_object_patch() {
        let (_dir, session, _id) = open_temp_clan();
        assert!(session.patch_data(r#"{"patch":"nope"}"#).is_err());
        assert!(session.patch_data("not json").is_err());
    }

    #[test]
    fn patch_data_noop_skips_unchanged_write() {
        let (_dir, session, id) = open_temp_clan();
        let body = r#"{"patch":{"verdict":"HubSpot"},"agent":"human","action":"set"}"#;
        session.patch_data(body).unwrap();
        let chain1 = ClanFile::open(id.as_str())
            .unwrap()
            .read_entry_string("agent/decision-chain.yaml")
            .unwrap();
        // Same value again → no-op: no rewrite, no new decision.
        let res = session.patch_data(body).unwrap();
        assert_eq!(res["noop"], true, "unchanged patch must be a no-op");
        let chain2 = ClanFile::open(id.as_str())
            .unwrap()
            .read_entry_string("agent/decision-chain.yaml")
            .unwrap();
        assert_eq!(chain1, chain2, "no-op must not append a decision");
    }

    #[test]
    fn serve_asset_rejects_traversal() {
        let (_dir, session, _id) = open_temp_clan();
        assert_eq!(
            session.serve_asset("../manifest.yaml").unwrap_err().status,
            400
        );
        assert_eq!(session.serve_asset("/etc/passwd").unwrap_err().status, 400);
        // A missing-but-safe path is a 404, not a 400.
        assert_eq!(session.serve_asset("logo.png").unwrap_err().status, 404);
    }

    #[test]
    fn sanitize_asset_name_blocks_separators() {
        assert!(sanitize_asset_name("logo.png").is_some());
        assert!(sanitize_asset_name("../x").is_none());
        assert!(sanitize_asset_name("a/b.png").is_none());
        assert!(sanitize_asset_name("a\\b.png").is_none());
        assert!(sanitize_asset_name("  ").is_none());
    }

    // A route with nothing open answers 409 "no file open", not a panic.
    #[test]
    fn routes_without_an_open_document_are_a_conflict() {
        let dir = tempfile::tempdir().unwrap();
        let session = Session::new(Arc::new(FsStore::new(dir.path().to_path_buf())));
        let err = session.chain_json().unwrap_err();
        assert_eq!(err.status, 409);
        assert_eq!(err.to_string(), "no file open");
    }

    /// A store that, when armed, holds its next read open after taking the
    /// bytes: it says the read is done and waits (a short while at most) for
    /// a write to land, so a test can put a write between a reopen's read and
    /// its snapshot.
    struct HeldRead {
        inner: FsStore,
        armed: std::sync::atomic::AtomicBool,
        read_done: Mutex<Option<std::sync::mpsc::Sender<()>>>,
        write_done: Mutex<Option<std::sync::mpsc::Receiver<()>>>,
    }

    impl crate::store::PartStore for HeldRead {
        fn read(&self, id: &DocId) -> HostResult<Vec<u8>> {
            let bytes = self.inner.read(id)?;
            if self.armed.swap(false, std::sync::atomic::Ordering::SeqCst) {
                if let Some(tx) = self.read_done.lock().unwrap().take() {
                    tx.send(()).unwrap();
                }
                if let Some(rx) = self.write_done.lock().unwrap().take() {
                    let _ = rx.recv_timeout(std::time::Duration::from_millis(300));
                }
            }
            Ok(bytes)
        }
        fn exists(&self, id: &DocId) -> bool {
            self.inner.exists(id)
        }
        fn apply(&self, change: &Change) -> HostResult<Version> {
            self.inner.apply(change)
        }
    }

    impl crate::store::Library for HeldRead {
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

    #[test]
    fn an_observed_open_marks_each_step_in_order() {
        let (_dir, session, id) = open_temp_clan();
        let mut marks = Vec::new();
        session.open_observed(id, &mut |m| marks.push(m)).unwrap();
        assert_eq!(marks.len(), 5);
        assert!(matches!(marks[0], OpenMark::Read { bytes } if bytes > 0));
        // read, parsed and resolved outside the lock; then put in under it, and described
        assert_eq!(
            &marks[1..],
            &[
                OpenMark::Verified,
                OpenMark::Resolved,
                OpenMark::Locked,
                OpenMark::Described
            ]
        );
    }

    // UAT round 12: the desk reopened a Research document (GET /d/<path>)
    // while the run's last reply was writing the report into it. The reopen
    // read the bytes from before the write and put them back over the
    // snapshot the write had moved on, so the reply carried the document
    // without its report and the page never showed it.
    #[test]
    fn a_reopen_racing_a_write_never_puts_the_old_document_back() {
        use crate::store::PartStore;
        let dir = tempfile::tempdir().unwrap();
        let id = DocId::from(dir.path().join("test.clan"));
        let bytes = clan_sdk::create(clan_sdk::CreateOptions {
            title: "Race Test".into(),
            brief: "test brief".into(),
            document_type: None,
            no_render: false,
            schema: None,
        })
        .unwrap();
        std::fs::write(id.as_str(), bytes).unwrap();
        let (read_tx, read_rx) = std::sync::mpsc::channel();
        let (write_tx, write_rx) = std::sync::mpsc::channel();
        let store = Arc::new(HeldRead {
            inner: FsStore::new(dir.path().to_path_buf()),
            armed: std::sync::atomic::AtomicBool::new(false),
            read_done: Mutex::new(Some(read_tx)),
            write_done: Mutex::new(Some(write_rx)),
        });
        let session = Arc::new(Session::new(store.clone()));
        session.open(id.clone()).unwrap();

        // The reopen reads, then waits for the write.
        store.armed.store(true, std::sync::atomic::Ordering::SeqCst);
        let reopen = {
            let (session, id) = (session.clone(), id.clone());
            std::thread::spawn(move || session.open(id).unwrap())
        };
        read_rx.recv().unwrap();
        // The write, while the reopen holds the bytes from before it.
        let write = {
            let session = session.clone();
            std::thread::spawn(move || {
                session.set_context("the report is in", false).unwrap();
                let _ = write_tx.send(());
            })
        };
        reopen.join().unwrap();
        write.join().unwrap();

        let on_disk = store.version(&id).unwrap();
        assert_eq!(
            session.current_version().unwrap(),
            on_disk,
            "the open snapshot is the document as the store holds it"
        );
        assert!(
            session
                .entry_string("agent/context.md")
                .unwrap()
                .contains("the report is in"),
            "the write is in what the session reads back"
        );
    }

    // ── The view lock is not held across a scan or a read (store-scan-under-lock) ──

    /// One parked call: the store says it has entered, then waits until the test lets it go.
    struct Park {
        armed: std::sync::atomic::AtomicBool,
        entered: Mutex<Option<std::sync::mpsc::Sender<()>>>,
        release: Mutex<Option<std::sync::mpsc::Receiver<()>>>,
    }

    impl Park {
        fn new() -> Self {
            Self {
                armed: std::sync::atomic::AtomicBool::new(false),
                entered: Mutex::new(None),
                release: Mutex::new(None),
            }
        }

        /// Arm the next call; the receiver hears when it has entered, the sender lets it go.
        fn arm(&self) -> (std::sync::mpsc::Receiver<()>, std::sync::mpsc::Sender<()>) {
            let (entered_tx, entered_rx) = std::sync::mpsc::channel();
            let (release_tx, release_rx) = std::sync::mpsc::channel();
            *self.entered.lock().unwrap() = Some(entered_tx);
            *self.release.lock().unwrap() = Some(release_rx);
            self.armed.store(true, std::sync::atomic::Ordering::SeqCst);
            (entered_rx, release_tx)
        }

        fn hold_if_armed(&self) {
            if self.armed.swap(false, std::sync::atomic::Ordering::SeqCst) {
                if let Some(tx) = self.entered.lock().unwrap().take() {
                    let _ = tx.send(());
                }
                if let Some(rx) = self.release.lock().unwrap().take() {
                    let _ = rx.recv();
                }
            }
        }
    }

    /// A store whose `documents()` (the scan every whole-tenant read starts with) or whose `read` of one
    /// document can be parked, so a test can look at the session while a scan or an open is inside it.
    struct Parked {
        inner: FsStore,
        scan: Park,
        read_of: Mutex<Option<DocId>>,
        read: Park,
    }

    impl crate::store::PartStore for Parked {
        fn read(&self, id: &DocId) -> HostResult<Vec<u8>> {
            let bytes = self.inner.read(id)?;
            if self.read_of.lock().unwrap().as_ref() == Some(id) {
                self.read.hold_if_armed();
            }
            Ok(bytes)
        }
        fn exists(&self, id: &DocId) -> bool {
            self.inner.exists(id)
        }
        fn apply(&self, change: &Change) -> HostResult<Version> {
            self.inner.apply(change)
        }
    }

    impl crate::store::Library for Parked {
        fn app_candidates(&self) -> Vec<DocId> {
            self.inner.app_candidates()
        }
        fn app_template(&self, app_id: &str) -> DocId {
            self.inner.app_template(app_id)
        }
        fn documents(&self) -> Vec<DocId> {
            self.scan.hold_if_armed();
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

    /// A document of `app_id` in the store's documents folder, filed under job J001, with `data` and,
    /// when given, `lineage`.
    fn stored(
        dir: &std::path::Path,
        file: &str,
        app_id: &str,
        data: Value,
        lineage: Option<clan_sdk::Lineage>,
    ) -> (DocId, String) {
        let base = ClanFile::from_bytes(
            clan_sdk::create(clan_sdk::CreateOptions {
                title: file.into(),
                brief: "a document".into(),
                document_type: None,
                no_render: false,
                schema: None,
            })
            .unwrap(),
        )
        .unwrap();
        let mut m = base.manifest().clone();
        m.app = Some(clan_sdk::AppInfo {
            home: None,
            name: app_id.into(),
            app_id: app_id.into(),
            version: "0.1.0".into(),
            icon: None,
            entry: "human/index.html".into(),
            schema: None,
            prompt_templates: vec![],
            data_seed: None,
            spinoff: None,
            // the room lets a deck be linked, so `/attach-targets` reads the tenant
            attach: Some(clan_sdk::AttachSpec {
                accepts: vec!["ie.napkin.deck-maker".into()],
                ..Default::default()
            }),
        });
        m.lineage = lineage;
        let mut b = clan_sdk::ClanBuilder::new(m);
        for (p, bytes) in base.read_all_entries().unwrap() {
            if p != clan_sdk::MANIFEST_PATH && p != "shared/data.yaml" {
                b.add_entry(p, bytes);
            }
        }
        b.add_entry(
            "shared/data.yaml",
            serde_yaml::to_string(&data).unwrap().into_bytes(),
        );
        let docs = dir.join("documents");
        std::fs::create_dir_all(&docs).unwrap();
        let id = DocId::from(docs.join(file));
        let bytes = b.build().unwrap();
        let doc_id = ClanFile::from_bytes(bytes.clone())
            .unwrap()
            .document_id()
            .to_string();
        std::fs::write(id.as_str(), bytes).unwrap();
        (id, doc_id)
    }

    /// An Idea room spun off a brief (it carries the brief, so `/upstream`, `/related` and `/judge` look the
    /// brief up in the store), filed under a job with an open contest (so `/decisions` reads the job index),
    /// open in a session with the job index behind it, as the web server holds one.
    fn room_on_a_parked_store() -> (tempfile::TempDir, Arc<Parked>, Arc<Session>, DocId) {
        let dir = tempfile::tempdir().unwrap();
        let (brief, brief_id) = stored(
            dir.path(),
            "brief.clan",
            "ie.napkin.brief-maker",
            serde_json::json!({ "insight": "Younger drinkers think it is for someone else." }),
            None,
        );
        let lineage = clan_sdk::Lineage {
            parent_id: brief_id.clone(),
            parent_uri: format!("clan-store:{}", brief.as_str()),
            parent_sha256: None,
            delta: "spinoff".into(),
            parents: vec![],
            merge: false,
            carried: Some(clan_sdk::Carried {
                document_id: brief_id.clone(),
                data_sha256: "sha256:0".into(),
                facts_sha256: None,
                findings_sha256: None,
                sources_sha256: None,
                last_decision: None,
            }),
            attached: vec![],
        };
        let (room, _) = stored(
            dir.path(),
            "room.clan",
            crate::ops::read::IDEATION_APP,
            serde_json::json!({
                "upstream": { brief_id: { "insight": "Younger drinkers think it is for someone else." } },
                "selection": { "contested": [
                    { "id": "c1", "key": "tone", "status": "open", "values": [] }
                ] },
            }),
            Some(lineage),
        );
        let store = Arc::new(Parked {
            inner: FsStore::new(dir.path().to_path_buf()),
            scan: Park::new(),
            read_of: Mutex::new(None),
            read: Park::new(),
        });
        let session = Arc::new(Session::new(store.clone()));
        session.open(room.clone()).unwrap();
        (dir, store, session, room)
    }

    fn get(session: &Session, path: &str) -> crate::routes::HostResponse {
        crate::routes::handle(
            session,
            &crate::config::NoConfig,
            crate::routes::HostRequest::new(path, "", Vec::new()),
        )
    }

    // The design's test 1: while a read route scans the tenant, the document's view lock is free, so the
    // routes that do no work (`/capabilities`) are not queued behind it. Deterministic: the scan is parked
    // in the store until the test has looked.
    #[test]
    fn the_view_lock_is_free_while_a_read_scans_the_tenant() {
        let (_dir, store, session, _room) = room_on_a_parked_store();
        let mut held = Vec::new();
        for path in ["/related", "/attach-targets", "/upstream"] {
            let (entered, release) = store.scan.arm();
            let scan = {
                let session = session.clone();
                std::thread::spawn(move || get(&session, path).status)
            };
            if entered
                .recv_timeout(std::time::Duration::from_secs(60))
                .is_err()
            {
                store
                    .scan
                    .armed
                    .store(false, std::sync::atomic::Ordering::SeqCst);
                scan.join().unwrap();
                panic!("{path} never read the tenant: the fixture is wrong");
            }
            // Inside the scan now. Look at the lock without waiting for it, and answer a no-work route
            // only when it is free (else it would wait for the scan this thread holds parked).
            let free = session.view.try_lock().is_ok();
            let capabilities = free.then(|| get(&session, "/capabilities").status);
            release.send(()).unwrap();
            assert_eq!(scan.join().unwrap(), 200, "{path} answers");
            if !free || capabilities != Some(200) {
                held.push(path);
            }
        }
        assert!(
            held.is_empty(),
            "the view lock is held across the scan of {held:?}"
        );
    }

    // The design's test 2: an open reads, parses and verifies outside the lock. A write through the same
    // session while the open is parked in its read completes, and when the open goes on its install is
    // refused (an install happened since it started): the write's version stands.
    #[test]
    fn an_open_does_not_hold_the_lock_while_it_reads_and_a_write_meanwhile_stands() {
        let (_dir, store, session, room) = room_on_a_parked_store();
        *store.read_of.lock().unwrap() = Some(room.clone());
        let (entered, release) = store.read.arm();
        let open = {
            let (session, room) = (session.clone(), room.clone());
            std::thread::spawn(move || session.open(room).unwrap())
        };
        entered.recv().unwrap();
        let free = session.view.try_lock().is_ok();
        let wrote = free.then(|| session.set_context("written while the open read", false));
        release.send(()).unwrap();
        let opened = open.join().unwrap();
        assert!(free, "the view lock is held while the open reads");
        wrote.unwrap().unwrap();
        let on_disk = crate::store::PartStore::version(&*store, &room).unwrap();
        assert_eq!(
            session.current_version().unwrap(),
            on_disk,
            "the write's version stands"
        );
        assert!(session
            .entry_string("agent/context.md")
            .unwrap()
            .contains("written while the open read"));
        assert_eq!(
            opened.manifest.id,
            session
                .read(|d| Ok(d.clan().manifest().id.clone()))
                .unwrap(),
            "the open answers from the snapshot that stands"
        );
    }
}
