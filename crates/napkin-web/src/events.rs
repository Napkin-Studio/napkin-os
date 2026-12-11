// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Host → shell, over one SSE stream per tenant.
//!
//! On the desktop a [`HostEvent`] becomes a Tauri event. Here it becomes an SSE
//! frame under the same name, so the shell's listener list is identical on both
//! and the route table stays the only source of truth for what can be raised.
//!
//! Every event a tenant is sent gets the next number of that tenant's
//! sequence. The replayable ones ([`REPLAYED`]: refresh signals) are kept in a
//! ring of the last [`RING`], so a tab that reconnects with
//! `Last-Event-ID: <boot>.<seq>` is sent those it missed, or `resync` when
//! that cannot be known (another process's id, a replayable event that fell
//! out of the ring since, a receiver that lagged). Requests to a live shell are
//! never replayed. The push events of features/catalog-push
//! (`clan-library-changed`, `apps-changed`, `clients-changed`,
//! `clan-brand-changed`) are napkin-web's own and come from the catalog through
//! [`PushSink`]; they are not `HostEvent`s.

use std::collections::{BTreeSet, HashMap, VecDeque};
use std::convert::Infallible;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use axum::response::sse::Event;
use futures_core::Stream;
use napkin_host::HostEvent;
use serde_json::{json, Value};
use tokio::sync::{broadcast, mpsc, watch};
use tokio_stream::wrappers::errors::BroadcastStreamRecvError;
use tokio_stream::wrappers::{BroadcastStream, WatchStream};
use tokio_stream::StreamExt;

use crate::catalog_change::{CatalogChange, ChangeSink};
use crate::tenant::TenantId;

/// How many events of one tenant are kept for a reconnecting tab.
pub const RING: usize = 512;

/// How far a live receiver may fall behind before it is told to resync. As
/// deep as the ring: a tab that fell further behind could not be replayed to
/// either.
const BACKLOG: usize = RING;

/// How long the push sink waits for a quiet moment before it sends what the
/// catalog told it, and the longest it holds a change while writes keep coming.
pub const DEBOUNCE: Duration = Duration::from_millis(250);
pub const DEBOUNCE_MAX: Duration = Duration::from_secs(1);

#[derive(Clone, Debug)]
pub struct ServerEvent {
    pub name: String,
    pub data: Value,
    /// Its number in the tenant's sequence (from 1); the SSE id is
    /// `<boot>.<seq>`.
    pub seq: u64,
}

/// One tenant's sequence, ring and live channel. `ring` is locked while an
/// event is numbered, kept and sent, so a subscriber that takes its receiver
/// under the same lock misses nothing and is sent nothing twice.
struct Channel {
    seq: AtomicU64,
    /// Replayable events only ([`REPLAYED`]), and the number of the newest
    /// one that fell out of it (0 when none has).
    ring: parking_lot::Mutex<Ring>,
    tx: broadcast::Sender<ServerEvent>,
}

#[derive(Default)]
struct Ring {
    kept: VecDeque<(u64, ServerEvent)>,
    dropped: u64,
}

impl Channel {
    fn new() -> Self {
        Self {
            seq: AtomicU64::new(0),
            ring: parking_lot::Mutex::new(Ring {
                kept: VecDeque::with_capacity(RING),
                dropped: 0,
            }),
            tx: broadcast::channel(BACKLOG).0,
        }
    }
}

/// The events a reconnecting tab is replayed: state-refresh signals, safe to
/// hear late. Every other event (`clan-open-document`, `clan-request-save`,
/// `clan-export-request`, `napkin-notify`, …) is a request to a shell that was
/// live when it was raised: it keeps an id but is never replayed, as before
/// the ring existed.
pub const REPLAYED: &[&str] = &[
    "clan-library-changed",
    "apps-changed",
    "clients-changed",
    "clan-brand-changed",
    "napkin-job-settled",
];

struct Inner {
    /// This process's name in every event id.
    /// `AppCtx.boot` in the server, so event ids and generation `ETag`s name the same process.
    boot: String,
    channels: parking_lot::Mutex<HashMap<TenantId, Arc<Channel>>>,
    /// Set once when the process is told to stop: every open stream ends.
    shutdown: watch::Sender<bool>,
    /// Whether this process pushes library changes (the `catalog` flag):
    /// what every `hello` says, and a change is said again to open streams.
    push: watch::Sender<bool>,
}

/// The tenants' event streams. Cheap to clone: every clone is the same bus.
#[derive(Clone)]
pub struct EventBus {
    inner: Arc<Inner>,
}

impl Default for EventBus {
    fn default() -> Self {
        let boot = uuid::Uuid::new_v4().simple().to_string()[..12].to_string();
        Self::with_boot(boot)
    }
}

/// Why a stream opened with `resync` instead of a replay.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Resync {
    /// The id is another process's (a restart, another task), or not one of ours.
    Boot,
    /// The id is older than the ring: what came after it is gone.
    Old,
}

/// What a stream opening at `Last-Event-ID` is sent first, and its live feed.
pub struct Subscription {
    pub rx: broadcast::Receiver<ServerEvent>,
    /// The tenant's sequence when the receiver was taken.
    pub head: u64,
    /// What the tab missed, oldest first; empty on `resync`.
    pub replay: Vec<ServerEvent>,
    pub resync: Option<Resync>,
}

impl EventBus {
    /// A bus whose ids carry `boot` (tests name it; [`Default`] draws one).
    pub fn with_boot(boot: impl Into<String>) -> Self {
        Self {
            inner: Arc::new(Inner {
                boot: boot.into(),
                channels: parking_lot::Mutex::new(HashMap::new()),
                shutdown: watch::channel(false).0,
                push: watch::channel(false).0,
            }),
        }
    }

    /// This process's boot nonce: the part of every id before the dot.
    pub fn boot(&self) -> &str {
        &self.inner.boot
    }

    /// The SSE id of event `seq`.
    pub fn id_of(&self, seq: u64) -> String {
        format!("{}.{seq}", self.inner.boot)
    }

    fn channel(&self, tenant: &TenantId) -> Arc<Channel> {
        self.inner
            .channels
            .lock()
            .entry(tenant.clone())
            .or_insert_with(|| Arc::new(Channel::new()))
            .clone()
    }

    /// The last number the tenant's sequence gave (0 before any event).
    pub fn head(&self, tenant: &TenantId) -> u64 {
        self.channel(tenant).seq.load(Ordering::SeqCst)
    }

    /// Live events only, from now on (what tests and in-process listeners use).
    pub fn subscribe(&self, tenant: &TenantId) -> broadcast::Receiver<ServerEvent> {
        self.channel(tenant).tx.subscribe()
    }

    /// Live events, plus what a tab that last saw `last` (`<boot>.<seq>`, the
    /// `Last-Event-ID` header) missed. `None` is a first connection: nothing
    /// to replay, nothing to resync.
    pub fn subscribe_from(&self, tenant: &TenantId, last: Option<&str>) -> Subscription {
        let ch = self.channel(tenant);
        let ring = ch.ring.lock();
        let rx = ch.tx.subscribe();
        let head = ch.seq.load(Ordering::SeqCst);
        let last = last.map(str::trim).filter(|s| !s.is_empty());
        let (replay, resync) = match last.map(|id| self.parse_id(id)) {
            None => (Vec::new(), None),
            Some(None) => (Vec::new(), Some(Resync::Boot)),
            // Within one process an id ahead of the sequence cannot happen; say resync.
            Some(Some(n)) if n > head => (Vec::new(), Some(Resync::Boot)),
            Some(Some(n)) if n == head => (Vec::new(), None),
            // Only a replayable event that fell out of the ring after `n` is a loss.
            Some(Some(n)) => {
                if n < ring.dropped {
                    (Vec::new(), Some(Resync::Old))
                } else {
                    let missed = ring
                        .kept
                        .iter()
                        .filter(|(s, _)| *s > n)
                        .map(|(_, e)| e.clone())
                        .collect();
                    (missed, None)
                }
            }
        };
        drop(ring);
        Subscription {
            rx,
            head,
            replay,
            resync,
        }
    }

    /// The sequence number in `id` when it is this process's, else `None`.
    fn parse_id(&self, id: &str) -> Option<u64> {
        let (boot, seq) = id.rsplit_once('.')?;
        (boot == self.inner.boot).then_some(())?;
        seq.parse().ok()
    }

    /// Number, keep and send one event; `data` is given its number. A tenant
    /// with no tab open has no receivers: the event is kept for a tab that
    /// reconnects, and otherwise falls out of the ring.
    fn emit(&self, tenant: &TenantId, name: &str, data: impl FnOnce(u64) -> Value) -> u64 {
        let ch = self.channel(tenant);
        let mut ring = ch.ring.lock();
        let seq = ch.seq.fetch_add(1, Ordering::SeqCst) + 1;
        let event = ServerEvent {
            name: name.to_string(),
            data: data(seq),
            seq,
        };
        if REPLAYED.contains(&name) {
            if ring.kept.len() >= RING {
                if let Some((s, _)) = ring.kept.pop_front() {
                    ring.dropped = s;
                }
            }
            ring.kept.push_back((seq, event.clone()));
        }
        let _ = ch.tx.send(event);
        seq
    }

    /// Publish one event. These are requests to a live shell, not durable
    /// state: a tab that is not open when it falls out of the ring never sees it.
    pub fn publish(&self, tenant: &TenantId, event: &HostEvent) {
        self.emit(tenant, event.name(), |_| event.payload());
    }

    /// Publish one event a document's own request raised. The stream is the
    /// whole tenant's (in accounts mode, the whole agency), so a title change
    /// names its document: `{title, path}`, as `clan-data-changed` does. It was
    /// a bare string, and every open tab took it as its own document's title: a
    /// deck spun off a Fizzwell board was named after a tender deck another
    /// person was building at the same moment (UAT G5, M-G5-1).
    pub fn publish_for_doc(&self, tenant: &TenantId, event: &HostEvent, doc: &str) {
        match event {
            HostEvent::TitleChanged(title) => {
                self.emit(
                    tenant,
                    event.name(),
                    |_| json!({ "title": title, "path": doc }),
                );
            }
            other => self.publish(tenant, other),
        }
    }

    /// Publish one of napkin-web's own events (no `HostEvent` names it).
    /// Returns its number.
    pub fn publish_raw(&self, tenant: &TenantId, name: &str, data: Value) -> u64 {
        self.emit(tenant, name, |_| data)
    }

    /// Publish an event meant for one tab: it still reaches every tab of the
    /// tenant, carrying `frame` (`tokens::frame_id`) so the others ignore it.
    pub fn publish_to_frame(&self, tenant: &TenantId, event: &HostEvent, frame: &str) {
        self.emit(tenant, event.name(), |_| {
            let mut data = event.payload();
            if let Value::Object(map) = &mut data {
                map.insert("frame".into(), Value::String(frame.to_string()));
            }
            data
        });
    }

    pub fn publish_all(&self, tenant: &TenantId, events: &[HostEvent]) {
        for e in events {
            self.publish(tenant, e);
        }
    }

    /// End every open stream, now and for any opened later: the process is
    /// stopping, and graceful shutdown waits on open responses.
    pub fn shut_down(&self) {
        self.inner.shutdown.send_replace(true);
    }

    /// Say whether library changes are pushed (the `catalog` flag, as it is
    /// now). A change is sent at once to every open stream of every tenant
    /// as a fresh `hello {push}`; it is never kept in a ring.
    pub fn set_push(&self, on: bool) {
        self.inner.push.send_if_modified(|v| {
            let changed = *v != on;
            *v = on;
            changed
        });
    }

    /// What `hello` says now.
    pub fn pushes(&self) -> bool {
        *self.inner.push.borrow()
    }

    /// Whether [`Self::shut_down`] was called.
    pub fn is_shut_down(&self) -> bool {
        *self.inner.shutdown.borrow()
    }

    /// The SSE stream of one tab: what it missed since `last` (or `resync`),
    /// then `hello` carrying the current id, then every live event, each
    /// with id `<boot>.<seq>`. A receiver that lags is sent `resync` and
    /// carries on. The stream ends when the process is told to stop.
    pub fn sse(
        &self,
        tenant: &TenantId,
        last: Option<&str>,
    ) -> impl Stream<Item = Result<Event, Infallible>> + Send + 'static {
        let sub = self.subscribe_from(tenant, last);
        let mut opening: Vec<Event> = Vec::with_capacity(sub.replay.len() + 2);
        if let Some(why) = sub.resync {
            tracing::info!(tenant = %tenant, last = ?last, reason = ?why, "event stream: resync");
            opening.push(
                Event::default()
                    .event("resync")
                    .id(self.id_of(sub.head))
                    .data("{}"),
            );
        }
        for e in &sub.replay {
            opening.push(self.frame(e));
        }
        // Sent to this tab only, under the current number: it is not kept,
        // so a reconnect is never replayed a run of hellos. It says whether
        // library changes are pushed; the push watch is taken first, so a
        // flip after this is sent again below.
        let mut push_rx = self.inner.push.subscribe();
        let push = *push_rx.borrow_and_update();
        opening.push(
            Event::default()
                .event("hello")
                .id(self.id_of(sub.head))
                .data(json!({ "push": push }).to_string()),
        );

        let bus = self.clone();
        let who = tenant.clone();
        let live = BroadcastStream::new(sub.rx).map(move |m| match m {
            Ok(e) => Item::Event(bus.frame(&e)),
            Err(BroadcastStreamRecvError::Lagged(n)) => {
                tracing::warn!(tenant = %who, missed = n, "event stream lagged: resync");
                // No id: the events still queued for this receiver carry lower
                // numbers than the head, and the tab's last id stays the last
                // one it really saw.
                Item::Event(Event::default().event("resync").data("{}"))
            }
        });
        let stop = WatchStream::new(self.inner.shutdown.subscribe()).map(|down| {
            if down {
                Item::Stop
            } else {
                Item::Skip
            }
        });
        // A flip of the flag: a fresh hello, with no id (the tab's last id
        // stays the last event it really saw).
        let rehello = WatchStream::from_changes(push_rx).map(|on| {
            Item::Event(
                Event::default()
                    .event("hello")
                    .data(json!({ "push": on }).to_string()),
            )
        });
        tokio_stream::iter(opening.into_iter().map(Item::Event))
            .chain(live.merge(rehello))
            .merge(stop)
            .take_while(|i| !matches!(i, Item::Stop))
            .filter_map(|i| match i {
                Item::Event(e) => Some(Ok(e)),
                _ => None,
            })
    }

    fn frame(&self, e: &ServerEvent) -> Event {
        Event::default()
            .event(e.name.clone())
            .id(self.id_of(e.seq))
            .data(e.data.to_string())
    }
}

enum Item {
    Event(Event),
    Skip,
    Stop,
}

// ── From the catalog ────────────────────────────────────────────────────────

/// A tenant's catalog generation, when the catalog has one to tell.
pub type GenSource = Arc<dyn Fn() -> u64 + Send + Sync>;

/// What the catalog tells the bus ([`CatalogChange`]), turned into events.
/// Document changes wait for a quiet [`DEBOUNCE`] (at most [`DEBOUNCE_MAX`])
/// and go out as one `clan-library-changed {seq, gen, docs[]}` per tenant;
/// `apps-changed` and `clients-changed` go out with them; a Brand Clan's new
/// kit goes out at once as `clan-brand-changed`. Sending never blocks: the
/// work happens on the sink's own thread, started at the first change.
///
/// It publishes whatever it is given. The catalog is what runs only with the
/// `catalog` flag on, so with it off nothing reaches here.
pub struct PushSink {
    shared: Arc<Shared>,
    tx: parking_lot::Mutex<Option<mpsc::UnboundedSender<(String, CatalogChange)>>>,
}

struct Shared {
    bus: EventBus,
    gens: parking_lot::RwLock<HashMap<String, GenSource>>,
    debounce: Duration,
    debounce_max: Duration,
}

impl PushSink {
    pub fn new(bus: EventBus) -> Self {
        Self::with_debounce(bus, DEBOUNCE, DEBOUNCE_MAX)
    }

    pub fn with_debounce(bus: EventBus, debounce: Duration, debounce_max: Duration) -> Self {
        Self {
            shared: Arc::new(Shared {
                bus,
                gens: parking_lot::RwLock::new(HashMap::new()),
                debounce,
                debounce_max,
            }),
            tx: parking_lot::Mutex::new(None),
        }
    }

    /// Where `clan-library-changed` reads `tenant`'s `gen` from: its
    /// catalog's generation. A tenant with none registered says 0.
    /// The catalog's generation, not the store's `Gens`: it is what the shell compares with the
    /// catalog-backed reads it makes on the event.
    pub fn register_gen(&self, tenant: &str, gen: GenSource) {
        self.shared.gens.write().insert(tenant.to_string(), gen);
    }

    /// Whether `tenant` has a `gen` source registered.
    pub fn has_gen(&self, tenant: &str) -> bool {
        self.shared.gens.read().contains_key(tenant)
    }

    fn sender(&self) -> Option<mpsc::UnboundedSender<(String, CatalogChange)>> {
        let mut tx = self.tx.lock();
        if tx.as_ref().is_some_and(|t| !t.is_closed()) {
            return tx.clone();
        }
        let (send, recv) = mpsc::unbounded_channel();
        let shared = self.shared.clone();
        let started = std::thread::Builder::new()
            .name("napkin-push".into())
            .spawn(move || {
                match tokio::runtime::Builder::new_current_thread()
                    .enable_time()
                    .build()
                {
                    Ok(rt) => rt.block_on(dispatch(shared, recv)),
                    Err(e) => tracing::error!(error = %e, "push sink: no runtime"),
                }
            });
        if let Err(e) = started {
            tracing::error!(error = %e, "push sink: no thread");
            return None;
        }
        *tx = Some(send);
        tx.clone()
    }
}

impl ChangeSink for PushSink {
    fn send(&self, tenant: &str, change: CatalogChange) {
        if let Some(tx) = self.sender() {
            let _ = tx.send((tenant.to_string(), change));
        }
    }
}

/// What one tenant has waiting to go out.
struct Pending {
    first: tokio::time::Instant,
    last: tokio::time::Instant,
    docs: BTreeSet<String>,
    apps: bool,
    clients: bool,
}

impl Pending {
    fn due(&self, shared: &Shared) -> tokio::time::Instant {
        (self.last + shared.debounce).min(self.first + shared.debounce_max)
    }
}

async fn dispatch(shared: Arc<Shared>, mut rx: mpsc::UnboundedReceiver<(String, CatalogChange)>) {
    let mut pending: HashMap<String, Pending> = HashMap::new();
    loop {
        let next = pending.values().map(|p| p.due(&shared)).min();
        tokio::select! {
            msg = rx.recv() => {
                let Some((tenant, change)) = msg else { break };
                let now = tokio::time::Instant::now();
                if let CatalogChange::Brand { client, document_id, kit_version } = change {
                    if let Some(t) = TenantId::parse(&tenant) {
                        shared.bus.publish_raw(&t, "clan-brand-changed", json!({
                            "client": client,
                            "document_id": document_id,
                            "kit_version": kit_version,
                        }));
                    }
                    continue;
                }
                let p = pending.entry(tenant).or_insert_with(|| Pending {
                    first: now,
                    last: now,
                    docs: BTreeSet::new(),
                    apps: false,
                    clients: false,
                });
                p.last = now;
                match change {
                    CatalogChange::Docs(docs) => p.docs.extend(docs),
                    CatalogChange::Apps => p.apps = true,
                    CatalogChange::Clients => p.clients = true,
                    CatalogChange::Brand { .. } => {}
                }
            }
            _ = tokio::time::sleep_until(next.unwrap_or_else(tokio::time::Instant::now)), if next.is_some() => {
                let now = tokio::time::Instant::now();
                let due: Vec<String> = pending
                    .iter()
                    .filter(|(_, p)| p.due(&shared) <= now)
                    .map(|(t, _)| t.clone())
                    .collect();
                for t in due {
                    if let Some(p) = pending.remove(&t) {
                        flush(&shared, &t, p);
                    }
                }
            }
        }
    }
    for (t, p) in pending {
        flush(&shared, &t, p);
    }
}

fn flush(shared: &Shared, tenant: &str, p: Pending) {
    let Some(t) = TenantId::parse(tenant) else {
        tracing::debug!(tenant, "push sink: not a tenant id; dropped");
        return;
    };
    if !p.docs.is_empty() {
        let gen = shared.gens.read().get(tenant).map_or(0, |g| g());
        let docs: Vec<String> = p.docs.into_iter().collect();
        shared.bus.emit(
            &t,
            "clan-library-changed",
            |seq| json!({ "seq": seq, "gen": gen, "docs": docs }),
        );
    }
    if p.apps {
        shared.bus.publish_raw(&t, "apps-changed", json!({}));
    }
    if p.clients {
        shared.bus.publish_raw(&t, "clients-changed", json!({}));
    }
}
