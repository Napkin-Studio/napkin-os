// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! One timing line per request (features/web-request-timing.clan).
//!
//! [`layer`] wraps every routed request. It notes the method and the route
//! template (`/api/t/{tenant}/d/{doc}`, never the path itself), runs the
//! request inside a task-local [`Record`], and writes one flat JSON object when
//! the handler has answered:
//!
//! ```json
//! {"kind":"request","method":"GET","route":"/api/t/{tenant}/d/{doc}",
//!  "status":200,"total_ms":412.3,"tenant":"9f2c1a0b","user":"51de07aa",
//!  "doc":"c03b2e91","bytes":1843221,
//!  "phases":{"session":388.0,"lock":0.0,"read":12.1,"verify":301.4,
//!            "resolve":70.2,"describe":4.1,"token":0.1}}
//! ```
//!
//! Tenant, user and document are short sha256 hashes: enough to tell one from
//! another across lines, nothing that names anyone. A request slower than
//! [`SLOW_MS`] is written at WARN (`"level":"warn"` in the line too).
//!
//! The handlers add phases with [`phase`], and an open of a document reports its
//! own steps through [`open`] — the host marks them (it keeps no clock: wasm32
//! has none it may use), this module measures. Code outside a timed request
//! (tests, background work) records nothing and costs nothing.
//!
//! The total runs until the handler has answered; compressing the body on the
//! way out is not in it.

use std::cell::RefCell;
use std::fmt::Write as _;
use std::time::Instant;

use axum::extract::{MatchedPath, Request};
use axum::middleware::Next;
use axum::response::Response;
use napkin_host::{DocId, HostResult, OpenMark, OpenResult, Session};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

/// The tracing target of the timing lines. `main` writes them raw, one JSON
/// object per line, so CloudWatch Logs Insights finds their fields itself.
pub const TARGET: &str = "napkin_web::timing";

/// Requests slower than this are written at WARN.
pub const SLOW_MS: f64 = 1000.0;

/// What one request did, gathered while it runs.
#[derive(Default)]
struct Record {
    phases: Vec<(&'static str, f64)>,
    bytes: Option<usize>,
    doc: Option<String>,
    tenant: Option<String>,
    user: Option<String>,
    op: Option<String>,
    /// The app of the document the request worked on.
    app: Option<String>,
    /// Bytes the request wrote to the store.
    written: Option<usize>,
}

tokio::task_local! {
    static REQUEST: RefCell<Record>;
}

thread_local! {
    /// The record of the request whose blocking part runs on this thread ([`blocking`]): a blocking
    /// thread has no task, so what it notes is gathered here and handed back to the request.
    static BLOCKING: RefCell<Option<Record>> = const { RefCell::new(None) };
}

fn with(f: impl FnOnce(&mut Record)) {
    let mut f = Some(f);
    let _ = REQUEST.try_with(|r| {
        if let Some(f) = f.take() {
            f(&mut r.borrow_mut())
        }
    });
    if let Some(f) = f {
        BLOCKING.with(|b| {
            if let Some(r) = b.borrow_mut().as_mut() {
                f(r)
            }
        });
    }
}

/// Run `f` on tokio's blocking pool (`spawn_blocking`), so a request that waits for a document's view lock or
/// reads the whole tenant holds a blocking thread, never one of the runtime's workers that every other tenant's
/// requests run on. What `f` notes (phases, bytes, the document) is added to this request's line, and every
/// host read it makes is timed ([`reads`]). A panic in `f` is the request's panic, as it would have been inline.
///
/// `lane` bounds how many such jobs run at once (see [`Lane`]); the wait for a permit is the `lane` phase.
pub async fn blocking<T: Send + 'static>(lane: Lane, f: impl FnOnce() -> T + Send + 'static) -> T {
    let waited = Instant::now();
    let _permit = match lane.semaphore() {
        Some(s) => {
            // Counted down on drop, so a request the browser gives up on while it queues is not left
            // counted as waiting for ever.
            let _queued = lane_stats::Queued::new(lane);
            Some(s.acquire().await.expect("lane semaphores are never closed"))
        }
        None => None,
    };
    if lane != Lane::Free {
        let ms = ms_since(waited);
        lane_stats::waited(lane, ms);
        add("lane", ms);
    }
    let joined = tokio::task::spawn_blocking(move || {
        let _job = jobs::start();
        BLOCKING.with(|b| *b.borrow_mut() = Some(Record::default()));
        let out = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| reads(f)));
        let noted = BLOCKING.with(|b| b.borrow_mut().take()).unwrap_or_default();
        (out, noted)
    })
    .await;
    let (out, noted) = match joined {
        Ok(done) => done,
        Err(e) => std::panic::resume_unwind(e.into_panic()),
    };
    with(|r| {
        for (name, ms) in noted.phases {
            match r.phases.iter_mut().find(|(n, _)| *n == name) {
                Some((_, total)) => *total += ms,
                None => r.phases.push((name, ms)),
            }
        }
        if let Some(b) = noted.bytes {
            r.bytes = Some(r.bytes.unwrap_or(0) + b);
        }
        if let Some(w) = noted.written {
            r.written = Some(r.written.unwrap_or(0) + w);
        }
        if noted.app.is_some() {
            r.app = noted.app;
        }
        for (mine, theirs) in [
            (&mut r.doc, noted.doc),
            (&mut r.tenant, noted.tenant),
            (&mut r.user, noted.user),
            (&mut r.op, noted.op),
        ] {
            if theirs.is_some() {
                *mine = theirs;
            }
        }
    });
    match out {
        Ok(v) => v,
        Err(p) => std::panic::resume_unwind(p),
    }
}

/// Time every read the host makes on this thread while `f` runs, as two phases: `lock` (taking the
/// document's snapshot, the wait for its view lock included) and `work` (what the read did with the snapshot,
/// outside the lock). Reads add up when a request makes several.
pub fn reads<T>(f: impl FnOnce() -> T) -> T {
    let mut last = Instant::now();
    napkin_host::session::observe_reads(
        Box::new(move |m| {
            let ms = ms_since(last);
            last = Instant::now();
            match m {
                OpenMark::Locked => add("lock", ms),
                OpenMark::Worked => add("work", ms),
                // a read begins: what came before it is not its time
                _ => {}
            }
        }),
        f,
    )
}

/// Where a blocking job runs (features/phase-0a.clan). A lane is a FIFO semaphore: at most this many jobs of
/// its kind hold blocking threads at once, so on one vCPU heavy work cannot crowd out the rest.
///
/// - `Write`: writes and cold opens, 2 at a time.
/// - `Scan`: the listings the shell polls (library, apps, recent), 2 at a time; pair with [`single_flight`].
/// - `Graph`: an app's tenant-wide reads (upstream, link targets, related, cite), 2 at a time. They can run
///   for seconds on a large tenant, so they have their own lane and never hold up the shell's polls (UAT,
///   2026-12-09: `/apps` waited 16 s behind two `upstream` scans when they shared `Scan`).
/// - `Export`: downloads, exports and PDFs, 1 at a time.
/// - `Background`: derivers, sweeps, audits, 1 at a time, taken per item so it yields between documents.
/// - `Free`: light, bounded work (a warm read, a small file): the blocking pool with no lane.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Lane {
    Write,
    Scan,
    Graph,
    Export,
    Background,
    Free,
}

impl Lane {
    /// Permits per lane.
    pub const fn permits(self) -> usize {
        match self {
            Lane::Write | Lane::Scan | Lane::Graph => 2,
            Lane::Export | Lane::Background => 1,
            Lane::Free => 0,
        }
    }

    fn semaphore(self) -> Option<&'static tokio::sync::Semaphore> {
        use std::sync::OnceLock;
        use tokio::sync::Semaphore;
        static LANES: OnceLock<[Semaphore; lane_stats::LANES]> = OnceLock::new();
        let lanes = LANES.get_or_init(|| {
            [
                Semaphore::new(Lane::Write.permits()),
                Semaphore::new(Lane::Scan.permits()),
                Semaphore::new(Lane::Graph.permits()),
                Semaphore::new(Lane::Export.permits()),
                Semaphore::new(Lane::Background.permits()),
            ]
        });
        lane_stats::slot(self).map(|i| &lanes[i])
    }

    /// Take a permit from a thread that is not on the runtime (a background loop). Returns when one is free.
    pub fn acquire_blocking(self) -> Option<tokio::sync::SemaphorePermit<'static>> {
        let s = self.semaphore()?;
        loop {
            if let Ok(p) = s.try_acquire() {
                return Some(p);
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    }
}

/// Run `f` once for every caller that asks with the same `key` while it runs: they all get its result
/// (one /library computation for ten tabs polling at once). The work runs in `lane`.
pub async fn single_flight<T>(lane: Lane, key: String, f: impl FnOnce() -> T + Send + 'static) -> T
where
    T: Clone + Send + Sync + 'static,
{
    use std::any::Any;
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex, OnceLock};
    type Cell<T> = tokio::sync::OnceCell<T>;
    static FLIGHTS: OnceLock<Mutex<HashMap<String, Arc<dyn Any + Send + Sync>>>> = OnceLock::new();
    let flights = FLIGHTS.get_or_init(Default::default);
    let cell: Arc<Cell<T>> = {
        let mut map = flights.lock().unwrap_or_else(|e| e.into_inner());
        match map
            .get(&key)
            .and_then(|c| c.clone().downcast::<Cell<T>>().ok())
        {
            Some(c) => c,
            None => {
                let c = Arc::new(Cell::<T>::new());
                map.insert(key.clone(), c.clone());
                c
            }
        }
    };
    let mut f = Some(f);
    let out = cell
        .get_or_init(|| {
            let f = f.take().expect("runs once");
            blocking(lane, f)
        })
        .await
        .clone();
    if f.is_none() {
        // This caller did the work: the next request computes afresh.
        let mut map = flights.lock().unwrap_or_else(|e| e.into_inner());
        if map
            .get(&key)
            .is_some_and(|c| Arc::as_ptr(c) as *const () == Arc::as_ptr(&cell) as *const ())
        {
            map.remove(&key);
        }
    }
    out
}

/// Per-lane queue depth and the longest wait since last read, for the runtime line.
pub mod lane_stats {
    use super::Lane;
    use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};

    /// Lanes with permits, in slot order.
    pub(super) const LANES: usize = 5;
    const NAMES: [&str; LANES] = ["write", "scan", "graph", "export", "background"];

    static WAITING: [AtomicI64; LANES] = [const { AtomicI64::new(0) }; LANES];
    static MAX_WAIT_US: [AtomicU64; LANES] = [const { AtomicU64::new(0) }; LANES];

    pub(super) fn slot(lane: Lane) -> Option<usize> {
        match lane {
            Lane::Write => Some(0),
            Lane::Scan => Some(1),
            Lane::Graph => Some(2),
            Lane::Export => Some(3),
            Lane::Background => Some(4),
            Lane::Free => None,
        }
    }

    /// One job queued for a lane, from creation until dropped (it got its permit, or its request went away).
    pub(super) struct Queued(Option<usize>);

    impl Queued {
        pub(super) fn new(lane: Lane) -> Self {
            let i = slot(lane);
            if let Some(i) = i {
                WAITING[i].fetch_add(1, Ordering::Relaxed);
            }
            Queued(i)
        }
    }

    impl Drop for Queued {
        fn drop(&mut self) {
            if let Some(i) = self.0 {
                WAITING[i].fetch_sub(1, Ordering::Relaxed);
            }
        }
    }

    /// Jobs queued for `lane` now.
    pub fn waiting(lane: Lane) -> i64 {
        slot(lane).map_or(0, |i| WAITING[i].load(Ordering::Relaxed))
    }

    pub(super) fn waited(lane: Lane, ms: f64) {
        if let Some(i) = slot(lane) {
            MAX_WAIT_US[i].fetch_max((ms * 1000.0) as u64, Ordering::Relaxed);
        }
    }

    /// `(name, waiting now, longest wait in ms since the last call)` per lane; the longest waits reset.
    pub fn take() -> Vec<(&'static str, i64, f64)> {
        NAMES
            .into_iter()
            .enumerate()
            .map(|(i, name)| {
                (
                    name,
                    WAITING[i].load(Ordering::Relaxed),
                    MAX_WAIT_US[i].swap(0, Ordering::Relaxed) as f64 / 1000.0,
                )
            })
            .collect()
    }
}

/// Running blocking jobs, for the readiness check: the age of the oldest says whether the pool is stuck.
pub mod jobs {
    use std::collections::BTreeMap;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Mutex, OnceLock};
    use std::time::Instant;

    fn running() -> &'static Mutex<BTreeMap<u64, Instant>> {
        static RUNNING: OnceLock<Mutex<BTreeMap<u64, Instant>>> = OnceLock::new();
        RUNNING.get_or_init(Default::default)
    }

    /// Marks a job running until dropped.
    pub struct Job(u64);

    pub fn start() -> Job {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        running()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id, Instant::now());
        Job(id)
    }

    impl Drop for Job {
        fn drop(&mut self) {
            running()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&self.0);
        }
    }

    /// Milliseconds the oldest running job has run, if any is running.
    pub fn oldest_ms() -> Option<u128> {
        let r = running().lock().unwrap_or_else(|e| e.into_inner());
        r.values().min().map(|t| t.elapsed().as_millis())
    }

    /// How many jobs are running.
    pub fn count() -> usize {
        running().lock().unwrap_or_else(|e| e.into_inner()).len()
    }
}

/// Write one JSON line beside the request lines (boot, runtime, a served page fallback): CloudWatch Logs
/// Insights reads its fields by `kind`.
pub fn emit(line: Value) {
    tracing::info!(target: TARGET, "{line}");
}

/// A short, stable stand-in for `s`: the first 8 hex digits of its sha256.
pub fn short_hash(s: &str) -> String {
    let digest = Sha256::digest(s.as_bytes());
    let mut out = String::with_capacity(8);
    for b in &digest[..4] {
        let _ = write!(out, "{b:02x}");
    }
    out
}

fn ms_since(t: Instant) -> f64 {
    (t.elapsed().as_secs_f64() * 10_000.0).round() / 10.0
}

/// Run `f` as the phase `name` of this request. Phases of the same name add up.
pub fn phase<T>(name: &'static str, f: impl FnOnce() -> T) -> T {
    let t = Instant::now();
    let out = f();
    add(name, ms_since(t));
    out
}

/// Record the time since `since` as the phase `name`.
pub fn add_ms(name: &'static str, since: Instant) {
    add(name, ms_since(since));
}

/// The size of what this request read or composed.
pub fn note_bytes(n: usize) {
    with(|r| r.bytes = Some(r.bytes.unwrap_or(0) + n));
}

/// Note the app of the document this request works on.
pub fn note_app(app: &str) {
    with(|r| r.app = Some(app.to_string()));
}

/// Note bytes this request wrote to the store (the store calls it after a write lands).
pub fn note_written(n: usize) {
    with(|r| r.written = Some(r.written.unwrap_or(0) + n));
}

fn add(name: &'static str, ms: f64) {
    with(|r| match r.phases.iter_mut().find(|(n, _)| *n == name) {
        Some((_, total)) => *total += ms,
        None => r.phases.push((name, ms)),
    });
}

/// Who this request is for. Only the hashes are kept.
pub fn note_who(tenant: &str, person: &str) {
    with(|r| {
        r.tenant = Some(short_hash(tenant));
        r.user = Some(short_hash(person));
    });
}

/// Which document this request reaches. Only the hash is kept.
pub fn note_doc(doc: &DocId) {
    with(|r| r.doc = Some(short_hash(doc.as_str())));
}

/// What a sandbox call asked the host for: the first segment of its path
/// (`decisions`, `upstream`, `api-proxy`, `assets`), never the rest.
pub fn note_op(path: &str) {
    let op: String = path
        .trim_start_matches('/')
        .split('/')
        .next()
        .unwrap_or_default()
        .chars()
        .take(32)
        .collect();
    with(|r| r.op = Some(op));
}

/// Open `id` in `session`, timing each step as a phase: `read`, `verify` (parse and signature), `resolve` (the
/// installed app's view), all outside the view lock, then `lock` (the wait for the view lock to put the
/// snapshot in place) and `describe`; and noting the archive's size.
pub fn open(session: &Session, id: DocId) -> HostResult<OpenResult> {
    let mut last = Instant::now();
    session
        .open_observed(id, &mut |m| {
            let ms = ms_since(last);
            last = Instant::now();
            let name = match m {
                OpenMark::Locked => "lock",
                OpenMark::Read { bytes } => {
                    note_bytes(bytes);
                    "read"
                }
                OpenMark::Verified => "verify",
                OpenMark::Resolved => "resolve",
                OpenMark::Described => "describe",
                OpenMark::Asking | OpenMark::Worked => return,
            };
            add(name, ms);
        })
        .inspect(|open| {
            if let Some(app) = &open.manifest.app {
                note_app(&app.app_id);
            }
            // An app's document shown with its own copy of the page, not the installed app's: the installed app is
            // another major, older, or missing. Each is logged, so the copies a document still needs are known
            // before any are removed (features/phase-0b-gens.clan).
            if open.render_model == "authored"
                && !open.is_template
                && open.view_source == napkin_host::ViewSource::Document
            {
                emit(json!({
                    "kind": "view_fallback",
                    "doc": short_hash(&open.path),
                    "view_version": open.view_version,
                }));
            }
        })
}

/// Time the request and write its line.
pub async fn layer(req: Request, next: Next) -> Response {
    let route = req
        .extensions()
        .get::<MatchedPath>()
        .map(|m| m.as_str().to_string())
        .unwrap_or_else(|| "(unmatched)".into());
    // The load balancer's health check is not a request anyone waits on.
    if route.ends_with("/healthz") {
        return next.run(req).await;
    }
    let method = req.method().to_string();
    let started = Instant::now();
    let (response, record) = REQUEST
        .scope(RefCell::new(Record::default()), async {
            let response = next.run(req).await;
            let record = REQUEST.with(|r| r.take());
            (response, record)
        })
        .await;
    let total = ms_since(started);
    let status = response.status().as_u16();
    let slow = total > SLOW_MS;
    let line = line(&method, &route, status, total, slow, record);
    if slow {
        tracing::warn!(target: TARGET, "{line}");
    } else {
        tracing::info!(target: TARGET, "{line}");
    }
    response
}

fn line(method: &str, route: &str, status: u16, total: f64, slow: bool, r: Record) -> String {
    let mut o = Map::new();
    o.insert("kind".into(), json!("request"));
    o.insert("level".into(), json!(if slow { "warn" } else { "info" }));
    o.insert("method".into(), json!(method));
    o.insert("route".into(), json!(route));
    o.insert("status".into(), json!(status));
    o.insert("total_ms".into(), json!(total));
    let fields = [
        ("op", r.op),
        ("tenant", r.tenant),
        ("user", r.user),
        ("doc", r.doc),
    ];
    for (k, v) in fields {
        if let Some(v) = v {
            o.insert(k.into(), json!(v));
        }
    }
    if let Some(b) = r.bytes {
        o.insert("bytes".into(), json!(b));
    }
    if let Some(a) = r.app {
        o.insert("app".into(), json!(a));
    }
    if let Some(w) = r.written {
        o.insert("written".into(), json!(w));
    }
    if !r.phases.is_empty() {
        let phases: Map<String, Value> = r
            .phases
            .into_iter()
            .map(|(k, ms)| (k.to_string(), json!((ms * 10.0).round() / 10.0)))
            .collect();
        o.insert("phases".into(), Value::Object(phases));
    }
    Value::Object(o).to_string()
}

/// Writes the timing lines as they are — the JSON object alone, one per line —
/// to stdout. `main` gives every other target the ordinary formatter.
pub struct Lines;

impl<S: tracing::Subscriber> tracing_subscriber::Layer<S> for Lines {
    fn on_event(
        &self,
        event: &tracing::Event<'_>,
        _ctx: tracing_subscriber::layer::Context<'_, S>,
    ) {
        if let Some(line) = message_of(event) {
            use std::io::Write;
            let mut out = std::io::stdout().lock();
            let _ = writeln!(out, "{line}");
        }
    }
}

/// The JSON line a timing event carries, or `None` for any other event.
pub fn message_of(event: &tracing::Event<'_>) -> Option<String> {
    struct Message(Option<String>);
    impl tracing::field::Visit for Message {
        fn record_debug(&mut self, field: &tracing::field::Field, value: &dyn std::fmt::Debug) {
            if field.name() == "message" {
                self.0 = Some(format!("{value:?}"));
            }
        }
    }
    if event.metadata().target() != TARGET {
        return None;
    }
    let mut m = Message(None);
    event.record(&mut m);
    m.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hash_is_short_stable_and_not_the_input() {
        let h = short_hash("ana@agency.example");
        assert_eq!(h.len(), 8);
        assert_eq!(h, short_hash("ana@agency.example"));
        assert_ne!(h, short_hash("bo@agency.example"));
        assert!(!h.contains("ana"));
    }

    #[test]
    fn a_sandbox_op_is_its_first_segment_only() {
        let op = |p: &str| {
            let mut out = None;
            let rec = RefCell::new(Record::default());
            block_on(REQUEST.scope(rec, async {
                note_op(p);
                out = REQUEST.with(|r| r.borrow().op.clone());
            }));
            out.unwrap()
        };
        assert_eq!(op("/decisions"), "decisions");
        assert_eq!(op("/assets/doc-1234/logo.png"), "assets");
        assert_eq!(op(""), "");
    }

    fn block_on<F: std::future::Future>(f: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap()
            .block_on(f)
    }

    /// Collects the timing lines, with the level each was written at.
    #[derive(Clone, Default)]
    struct Captured(std::sync::Arc<std::sync::Mutex<Vec<(tracing::Level, Value)>>>);

    impl<S: tracing::Subscriber> tracing_subscriber::Layer<S> for Captured {
        fn on_event(
            &self,
            event: &tracing::Event<'_>,
            _ctx: tracing_subscriber::layer::Context<'_, S>,
        ) {
            if let Some(line) = message_of(event) {
                let v = serde_json::from_str(&line).expect("a timing line is one JSON object");
                self.0.lock().unwrap().push((*event.metadata().level(), v));
            }
        }
    }

    fn capture() -> (Captured, tracing::subscriber::DefaultGuard) {
        use tracing_subscriber::prelude::*;
        let c = Captured::default();
        let guard =
            tracing::subscriber::set_default(tracing_subscriber::registry().with(c.clone()));
        (c, guard)
    }

    async fn call(app: &axum::Router, uri: &str) -> u16 {
        use tower::ServiceExt;
        let req = axum::http::Request::get(uri)
            .body(axum::body::Body::empty())
            .unwrap();
        app.clone().oneshot(req).await.unwrap().status().as_u16()
    }

    // One line per request, by route template, with who it was for as hashes:
    // never the document id or the person's email.
    #[tokio::test]
    async fn a_request_writes_one_line_with_its_route_template_and_no_raw_ids() {
        use axum::extract::Path;
        let (lines, _guard) = capture();
        let app = axum::Router::new()
            .route(
                "/t/{tenant}/d/{doc}",
                axum::routing::get(|Path((t, d)): Path<(String, String)>| async move {
                    note_who(&t, "ana@agency.example");
                    note_doc(&DocId::new(d));
                    phase("read", || note_bytes(1234));
                    "ok"
                }),
            )
            .route_layer(axum::middleware::from_fn(layer));

        assert_eq!(call(&app, "/t/agency-acme/d/doc-secret-plan").await, 200);

        let lines = lines.0.lock().unwrap();
        assert_eq!(lines.len(), 1, "one line per request");
        let (level, line) = &lines[0];
        assert_eq!(*level, tracing::Level::INFO);
        assert_eq!(line["kind"], "request");
        assert_eq!(line["method"], "GET");
        assert_eq!(line["route"], "/t/{tenant}/d/{doc}");
        assert_eq!(line["status"], 200);
        assert!(line["total_ms"].as_f64().unwrap() >= 0.0);
        assert_eq!(line["tenant"], short_hash("agency-acme"));
        assert_eq!(line["user"], short_hash("ana@agency.example"));
        assert_eq!(line["doc"], short_hash("doc-secret-plan"));
        assert_eq!(line["bytes"], 1234);
        assert!(line["phases"]["read"].is_number());
        let text = line.to_string();
        for raw in ["agency-acme", "doc-secret-plan", "ana@", "agency.example"] {
            assert!(!text.contains(raw), "{raw} leaked into {text}");
        }
    }

    #[tokio::test]
    async fn a_request_over_a_second_is_written_at_warn() {
        let (lines, _guard) = capture();
        let app = axum::Router::new()
            .route(
                "/slow",
                axum::routing::get(|| async {
                    tokio::time::sleep(std::time::Duration::from_millis(1050)).await;
                    "ok"
                }),
            )
            .route_layer(axum::middleware::from_fn(layer));
        call(&app, "/slow").await;
        let lines = lines.0.lock().unwrap();
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].0, tracing::Level::WARN);
        assert_eq!(lines[0].1["level"], "warn");
        assert!(lines[0].1["total_ms"].as_f64().unwrap() > SLOW_MS);
    }

    // Through the real router: opening a document names its phases, the open's
    // own steps among them, and the archive's size.
    #[tokio::test]
    async fn a_document_open_through_the_service_times_its_phases() {
        use tower::ServiceExt;
        let dir = tempfile::tempdir().unwrap();
        let ctx = std::sync::Arc::new(crate::state::AppCtx::new(
            dir.path().to_path_buf(),
            std::sync::Arc::new(napkin_host::NoConfig),
            None,
            0,
        ));
        let app = crate::router(ctx, None, false);
        let first = app
            .clone()
            .oneshot(
                axum::http::Request::get("/api/session")
                    .body(axum::body::Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let cookie = first.headers()[axum::http::header::SET_COOKIE]
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_string();
        let tenant = cookie.split_once('=').unwrap().1.to_string();
        let bytes = clan_sdk::create(clan_sdk::CreateOptions {
            title: "Timed".into(),
            brief: "test brief".into(),
            document_type: None,
            no_render: false,
            schema: None,
        })
        .unwrap();
        let up = app
            .clone()
            .oneshot(
                axum::http::Request::post(format!("/api/t/{tenant}/documents/upload"))
                    .header(axum::http::header::COOKIE, &cookie)
                    .body(axum::body::Body::from(bytes))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(up.status(), 200);

        let (lines, _guard) = capture();
        // the upload left its session cached: a warm open re-reads the
        // archive, so the open's own steps are timed too
        let docs = std::fs::read_dir(dir.path().join(&tenant).join("documents"))
            .unwrap()
            .flatten()
            .next()
            .unwrap();
        let doc = format!("doc-{}", docs.path().file_stem().unwrap().to_str().unwrap());
        let opened = app
            .clone()
            .oneshot(
                axum::http::Request::get(format!("/api/t/{tenant}/d/{doc}"))
                    .header(axum::http::header::COOKIE, &cookie)
                    .body(axum::body::Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(opened.status(), 200);
        let body = axum::body::to_bytes(opened.into_body(), usize::MAX)
            .await
            .unwrap();
        let token = serde_json::from_slice::<Value>(&body).unwrap()["token"]
            .as_str()
            .unwrap()
            .to_string();

        // A sandbox read, run on the blocking pool: its line says how long it waited for the document's view
        // lock and how long its work took, apart (features/store-scan-under-lock.clan).
        let read = app
            .clone()
            .oneshot(
                axum::http::Request::get(format!("/s/{token}/related"))
                    .body(axum::body::Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(read.status(), 200);

        let lines = lines.0.lock().unwrap();
        assert_eq!(lines.len(), 2);
        let sandbox = &lines[1].1;
        assert_eq!(sandbox["op"], "related");
        assert_eq!(sandbox["doc"], short_hash(&doc));
        for p in ["session", "lock", "work", "dispatch"] {
            assert!(
                sandbox["phases"][p].is_number(),
                "no {p} phase in {sandbox}"
            );
        }
        let line = &lines[0].1;
        assert_eq!(line["route"], "/api/t/{tenant}/d/{doc}");
        assert_eq!(line["tenant"], short_hash(&tenant));
        assert_eq!(line["doc"], short_hash(&doc));
        assert!(line["bytes"].as_u64().unwrap() > 0);
        for p in [
            "session", "lock", "read", "verify", "resolve", "describe", "token",
        ] {
            assert!(line["phases"][p].is_number(), "no {p} phase in {line}");
        }
        let text = line.to_string();
        assert!(!text.contains(&tenant) && !text.contains(&doc));
    }

    #[test]
    fn outside_a_request_nothing_is_recorded_and_nothing_fails() {
        assert_eq!(phase("x", || 7), 7);
        note_who("t", "p");
        note_op("/decisions");
    }
}
