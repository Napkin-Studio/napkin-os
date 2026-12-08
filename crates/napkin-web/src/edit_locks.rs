// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! One person at a time on a field: the edit-lock table (features/
//! multi-user-sync.clan; docs/analysis/multi-user-sync/03-fix-options.md §3;
//! owner decision 2, 2026-12-07; test plan phase L).
//!
//! Per agency and document, keyed by the field's dotted data path: who holds
//! it (person and tab), since when, their last heartbeat and their last
//! keystroke. In memory only, on purpose: a focus is not a document write
//! (no fsync, no version, no stale read-sets), a dead tab's lock lapses by
//! itself, and a server restart loses every lock (pages take theirs again on
//! their next beat; a collision then goes to the picker). One web task holds
//! the table; more than one needs a shared store first (03 §"Multi-task").
//!
//! - **Take** is a compare-and-set under one lock: of two people grabbing at
//!   once exactly one wins, and the other is answered who holds it at once.
//! - **Heartbeat** every [`Timings::beat`]; **stale** after [`Timings::stale`]
//!   with no beat (the tab died or went offline).
//! - **Take over**: at once from a stale lock or from the same person's other
//!   tab, otherwise after [`Timings::idle`] with no keystroke. It is recorded
//!   (a pinned `lease` decision, `napkin_host::ops::edit_lock`), and the
//!   previous holder is told on their next beat or at once over the event
//!   stream; their page sends its unsaved words to the picker.
//! - **Ask to release** tells the holder; when they let go, the asker gets it.
//!
//! The frame reaches this through `clan://edit-lock/<op>` (an app frame cannot
//! open a socket, `napkin_host::frame` CSP `connect-src 'none'`): the sandbox
//! answers those paths here, before the host. Every change goes out on the
//! agency's SSE as `clan-edit-lock`: the document, the field, the person's id,
//! name and tab. Never a field's value.

use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use napkin_host::ops::edit_lock::{record_takeover, Takeover, Why};
use napkin_host::{FieldWaits, HostEvent};
use serde_json::{json, Value};

use crate::state::AppCtx;
use crate::tenant::TenantId;
use crate::tokens::Grant;

/// Every timing the locks and the agents' waits run on, in one place (owner
/// defaults, 2026-12-07).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Timings {
    /// How often a page says it still holds its fields.
    pub beat: Duration,
    /// No beat for this long: the holder's page is gone or offline.
    pub stale: Duration,
    /// No keystroke for this long: someone else may take over.
    pub idle: Duration,
    /// The longest an agent's result waits on a field before it lands in the
    /// picker anyway.
    pub agent_cap: Duration,
    /// How often a waiting result looks at the table again.
    pub agent_poll: Duration,
    /// How long a page that lost a field by a take-over is still told so.
    pub lost_for: Duration,
}

/// Heartbeat 10 s.
pub const BEAT: Duration = Duration::from_secs(10);
/// Stale after 30 s with no beat.
pub const STALE: Duration = Duration::from_secs(30);
/// Take over after 2 minutes with no keystroke.
pub const IDLE: Duration = Duration::from_secs(2 * 60);
/// Agents wait at most 10 minutes.
pub const AGENT_CAP: Duration = Duration::from_secs(10 * 60);
/// A waiting result looks again every 2 s.
pub const AGENT_POLL: Duration = Duration::from_secs(2);
/// A lost field is reported for an hour (a laptop closed over lunch).
pub const LOST_FOR: Duration = Duration::from_secs(60 * 60);

impl Default for Timings {
    fn default() -> Self {
        Self {
            beat: BEAT,
            stale: STALE,
            idle: IDLE,
            agent_cap: AGENT_CAP,
            agent_poll: AGENT_POLL,
            lost_for: LOST_FOR,
        }
    }
}

/// Milliseconds on a monotonic clock. Injectable, so tests move time by hand.
pub trait Clock: Send + Sync {
    fn now_ms(&self) -> u64;
}

/// The real clock.
pub struct SystemClock(Instant);

impl Default for SystemClock {
    fn default() -> Self {
        Self(Instant::now())
    }
}

impl Clock for SystemClock {
    fn now_ms(&self) -> u64 {
        self.0.elapsed().as_millis() as u64
    }
}

/// A clock that moves only when told (tests).
#[derive(Default)]
pub struct FakeClock(AtomicU64);

impl FakeClock {
    pub fn advance(&self, by: Duration) {
        self.0.fetch_add(by.as_millis() as u64, Ordering::SeqCst);
    }
}

impl Clock for FakeClock {
    fn now_ms(&self) -> u64 {
        self.0.load(Ordering::SeqCst)
    }
}

/// Who is asking: the person the grant names (never the body) and the tab
/// the page says it is (a random id per page load; two tabs of one person
/// share a token).
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Who {
    pub person: String,
    pub tab: String,
}

#[derive(Clone, Debug)]
struct Lock {
    who: Who,
    since_at: String,
    beat_ms: u64,
    active_ms: u64,
    /// Someone asked for it: they get it when the holder lets go.
    asked: Option<Who>,
}

/// Someone else's hold on a field, as the asker is told it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Holder {
    pub person: String,
    pub name: String,
    pub tab: String,
    /// The asker themself, in another tab.
    pub mine: bool,
    /// Their page has not beaten for [`Timings::stale`].
    pub stale: bool,
    pub can_take_over: bool,
    /// How long until Take over is allowed (0 when it is).
    pub take_over_in_ms: u64,
    pub since: String,
}

impl Holder {
    pub fn json(&self) -> Value {
        json!({
            "person": self.person, "name": self.name, "tab": self.tab, "mine": self.mine,
            "stale": self.stale, "can_take_over": self.can_take_over,
            "take_over_in_ms": self.take_over_in_ms, "since": self.since,
        })
    }
}

/// What a take answered.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Take {
    /// It is the asker's (`again`: it already was, from this tab).
    Granted {
        again: bool,
    },
    Blocked(Holder),
}

/// What a take-over answered.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TakeOver {
    /// It is the asker's; `from` held it before (none when nobody did).
    Granted { from: Option<(Who, Why)> },
    /// Not yet: the holder is typing and their page answers.
    NotYet(Holder),
}

/// One field of a heartbeat.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Beat {
    Held,
    /// Someone took it over (`by`, when the table still knows who).
    Lost {
        by: Option<(String, String)>,
    },
    /// Nobody holds it and nothing says it was taken: the server restarted,
    /// or it went stale and was let go. The page takes it again.
    Gone,
}

type DocKey = (TenantId, String);

#[derive(Default)]
struct Table {
    docs: HashMap<DocKey, BTreeMap<String, Lock>>,
    /// A field taken over from someone: their page is told on its next beat.
    lost: HashMap<(DocKey, String, Who), (String, String, u64)>,
}

/// The edit-lock table, and the results that wait on it ([`crate::agent_wait`]).
pub struct EditLocks {
    table: Mutex<Table>,
    clock: RwLock<Arc<dyn Clock>>,
    timings: RwLock<Timings>,
    pub(crate) waits: crate::agent_wait::Waits,
    /// Whose names the list and the events say: the accounts' (crate::names).
    pub(crate) names: crate::names::Directory,
}

impl Default for EditLocks {
    fn default() -> Self {
        Self {
            table: Mutex::new(Table::default()),
            clock: RwLock::new(Arc::new(SystemClock::default())),
            timings: RwLock::new(Timings::default()),
            waits: Default::default(),
            names: Default::default(),
        }
    }
}

fn wall() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

impl EditLocks {
    /// A table that names people from `names` (the server's directory).
    pub fn with_names(names: crate::names::Directory) -> Self {
        Self {
            names,
            ..Default::default()
        }
    }

    /// `person`'s name as their account gives it (crate::names), else read from the id.
    pub fn name_of(&self, person: &str) -> String {
        self.names.name(person)
    }

    /// The event every tab of the agency hears: ids and names, never a value.
    pub fn event(&self, state: &str, doc: &str, field: &str, who: &Who) -> Value {
        json!({
            "path": doc, "doc": doc, "field": field, "state": state,
            "person": who.person, "name": self.name_of(&who.person), "tab": who.tab, "at": wall(),
        })
    }

    /// Run on another clock (tests).
    pub fn use_clock(&self, clock: Arc<dyn Clock>) {
        *self.clock.write().unwrap() = clock;
    }

    /// Run on other timings (tests, a short agent cap).
    pub fn set_timings(&self, t: Timings) {
        *self.timings.write().unwrap() = t;
    }

    pub fn timings(&self) -> Timings {
        *self.timings.read().unwrap()
    }

    pub fn now_ms(&self) -> u64 {
        self.clock.read().unwrap().now_ms()
    }

    fn view(&self, l: &Lock, asker: &Who, now: u64, t: &Timings) -> Holder {
        let since_beat = now.saturating_sub(l.beat_ms);
        let idle = now.saturating_sub(l.active_ms);
        let stale = since_beat >= t.stale.as_millis() as u64;
        let mine = l.who.person == asker.person;
        let can = mine || stale || idle >= t.idle.as_millis() as u64;
        let wait = if can {
            0
        } else {
            (t.idle.as_millis() as u64)
                .saturating_sub(idle)
                .min((t.stale.as_millis() as u64).saturating_sub(since_beat))
        };
        Holder {
            person: l.who.person.clone(),
            name: self.name_of(&l.who.person),
            tab: l.who.tab.clone(),
            mine,
            stale,
            can_take_over: can,
            take_over_in_ms: wait,
            since: l.since_at.clone(),
        }
    }

    fn fresh(&self, who: &Who, now: u64) -> Lock {
        Lock {
            who: who.clone(),
            since_at: wall(),
            beat_ms: now,
            active_ms: now,
            asked: None,
        }
    }

    /// Forget locks long stale and lost-notes long past, so the table stays small.
    fn prune(table: &mut Table, now: u64, t: &Timings) {
        let gone = (t.stale.as_millis() as u64) * 20;
        for locks in table.docs.values_mut() {
            locks.retain(|_, l| now.saturating_sub(l.beat_ms) < gone);
        }
        table.docs.retain(|_, l| !l.is_empty());
        let keep = t.lost_for.as_millis() as u64;
        table
            .lost
            .retain(|_, (_, _, at)| now.saturating_sub(*at) < keep);
    }

    /// Take `field` for `who`: compare-and-set.
    pub fn take(&self, tenant: &TenantId, doc: &str, field: &str, who: &Who) -> (Take, Vec<Value>) {
        let now = self.now_ms();
        let t = self.timings();
        let mut table = self.table.lock().unwrap();
        Self::prune(&mut table, now, &t);
        let key = (tenant.clone(), doc.to_string());
        table
            .lost
            .remove(&(key.clone(), field.to_string(), who.clone()));
        let locks = table.docs.entry(key).or_default();
        match locks.get_mut(field) {
            None => {
                locks.insert(field.to_string(), self.fresh(who, now));
                (
                    Take::Granted { again: false },
                    vec![self.event("taken", doc, field, who)],
                )
            }
            Some(l) if l.who == *who => {
                l.beat_ms = now;
                l.active_ms = now;
                (Take::Granted { again: true }, Vec::new())
            }
            Some(l) => {
                let l = l.clone();
                (Take::Blocked(self.view(&l, who, now, &t)), Vec::new())
            }
        }
    }

    /// `who`'s page still holds `fields`; it typed in `active` since its last
    /// beat. Each field: still held, lost to a take-over, or gone.
    pub fn beat(
        &self,
        tenant: &TenantId,
        doc: &str,
        who: &Who,
        fields: &[String],
        active: &[String],
    ) -> Vec<(String, Beat)> {
        let now = self.now_ms();
        let t = self.timings();
        let mut table = self.table.lock().unwrap();
        Self::prune(&mut table, now, &t);
        let key = (tenant.clone(), doc.to_string());
        let mut out = Vec::new();
        for f in fields {
            let lost = table
                .lost
                .remove(&(key.clone(), f.clone(), who.clone()))
                .map(|(p, n, _)| (p, n));
            let locks = table.docs.entry(key.clone()).or_default();
            let answer = match locks.get_mut(f) {
                Some(l) if l.who == *who => {
                    l.beat_ms = now;
                    if active.contains(f) {
                        l.active_ms = now;
                    }
                    Beat::Held
                }
                Some(l) => Beat::Lost {
                    by: lost.or_else(|| Some((l.who.person.clone(), self.name_of(&l.who.person)))),
                },
                None if lost.is_some() => Beat::Lost { by: lost },
                None => Beat::Gone,
            };
            out.push((f.clone(), answer));
        }
        out
    }

    /// Let go of `field` (or every field `who` holds here, when leaving). A
    /// field someone asked for passes to them.
    pub fn release(
        &self,
        tenant: &TenantId,
        doc: &str,
        who: &Who,
        field: Option<&str>,
    ) -> (Vec<String>, Vec<Value>) {
        let now = self.now_ms();
        let mut table = self.table.lock().unwrap();
        let key = (tenant.clone(), doc.to_string());
        let Some(locks) = table.docs.get_mut(&key) else {
            return (Vec::new(), Vec::new());
        };
        let mine: Vec<String> = locks
            .iter()
            .filter(|(f, l)| l.who == *who && field.map_or(true, |x| x == f.as_str()))
            .map(|(f, _)| f.clone())
            .collect();
        let mut events = Vec::new();
        for f in &mine {
            let l = locks.remove(f).expect("listed above");
            events.push(self.event("released", doc, f, who));
            if let Some(asker) = l.asked {
                locks.insert(f.clone(), self.fresh(&asker, now));
                let mut e = self.event("taken", doc, f, &asker);
                e["after_ask"] = true.into();
                events.push(e);
            }
        }
        (mine, events)
    }

    /// Take `field` over from whoever holds it, when that is allowed.
    pub fn take_over(
        &self,
        tenant: &TenantId,
        doc: &str,
        field: &str,
        who: &Who,
    ) -> (TakeOver, Vec<Value>) {
        let now = self.now_ms();
        let t = self.timings();
        let mut table = self.table.lock().unwrap();
        Self::prune(&mut table, now, &t);
        let key = (tenant.clone(), doc.to_string());
        let held = table
            .docs
            .entry(key.clone())
            .or_default()
            .get(field)
            .cloned();
        match held {
            None => {
                table
                    .docs
                    .entry(key)
                    .or_default()
                    .insert(field.to_string(), self.fresh(who, now));
                (
                    TakeOver::Granted { from: None },
                    vec![self.event("taken", doc, field, who)],
                )
            }
            Some(l) if l.who == *who => (TakeOver::Granted { from: None }, Vec::new()),
            Some(l) => {
                let v = self.view(&l, who, now, &t);
                if !v.can_take_over {
                    return (TakeOver::NotYet(v), Vec::new());
                }
                let why = if v.mine {
                    Why::OtherTab
                } else if v.stale {
                    Why::Stale
                } else {
                    Why::Idle
                };
                table.lost.insert(
                    (key.clone(), field.to_string(), l.who.clone()),
                    (who.person.clone(), self.name_of(&who.person), now),
                );
                table
                    .docs
                    .entry(key)
                    .or_default()
                    .insert(field.to_string(), self.fresh(who, now));
                let mut e = self.event("taken_over", doc, field, who);
                e["from"] = json!({ "person": l.who.person, "name": self.name_of(&l.who.person), "tab": l.who.tab });
                e["why"] = why.as_str().into();
                (
                    TakeOver::Granted {
                        from: Some((l.who, why)),
                    },
                    vec![e],
                )
            }
        }
    }

    /// `who` asks the holder of `field` to let go. `None` when nobody else
    /// holds it (the asker may simply take it).
    pub fn ask(
        &self,
        tenant: &TenantId,
        doc: &str,
        field: &str,
        who: &Who,
    ) -> (Option<Holder>, Vec<Value>) {
        let now = self.now_ms();
        let t = self.timings();
        let mut table = self.table.lock().unwrap();
        let key = (tenant.clone(), doc.to_string());
        let Some(l) = table.docs.get_mut(&key).and_then(|m| m.get_mut(field)) else {
            return (None, Vec::new());
        };
        if l.who == *who {
            return (None, Vec::new());
        }
        l.asked = Some(who.clone());
        let l = l.clone();
        let mut e = self.event("asked", doc, field, who);
        e["to"] = json!({ "person": l.who.person, "tab": l.who.tab });
        (Some(self.view(&l, who, now, &t)), vec![e])
    }

    /// Every field held on `doc`, as `who` is told it.
    pub fn list(&self, tenant: &TenantId, doc: &str, who: &Who) -> Vec<Value> {
        let now = self.now_ms();
        let t = self.timings();
        let table = self.table.lock().unwrap();
        let key = (tenant.clone(), doc.to_string());
        table
            .docs
            .get(&key)
            .map(|m| {
                m.iter()
                    .map(|(f, l)| {
                        let mut v = self.view(l, who, now, &t).json();
                        v["field"] = f.clone().into();
                        v["yours"] = (l.who == *who).into();
                        v
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    /// The fields someone is editing on `doc` now (stale locks are not: their
    /// page is gone). What an agent's result waits on.
    pub fn held_fields(&self, tenant: &TenantId, doc: &str) -> Vec<String> {
        let now = self.now_ms();
        let stale = self.timings().stale.as_millis() as u64;
        let table = self.table.lock().unwrap();
        table
            .docs
            .get(&(tenant.clone(), doc.to_string()))
            .map(|m| {
                m.iter()
                    .filter(|(_, l)| now.saturating_sub(l.beat_ms) < stale)
                    .map(|(f, _)| f.clone())
                    .collect()
            })
            .unwrap_or_default()
    }

    /// How many results wait on `doc` (tests, diagnostics).
    pub fn waits_count(&self, tenant: &TenantId, doc: &str) -> usize {
        self.waits.count(tenant, doc)
    }

    /// What a middleware call on `doc` is told (napkin_host `FieldWaits`):
    /// the fields held now, and the ones a result waited on that are free.
    pub fn field_waits(&self, tenant: &TenantId, doc: &str) -> FieldWaits {
        let held = self.held_fields(tenant, doc);
        let settle = self.waits.free_fields(tenant, doc, &held);
        FieldWaits { held, settle }
    }
}

// ── the clan://edit-lock/<op> routes ────────────────────────────────────────

/// A dotted data path, as the host reads one.
fn field_ok(f: &str) -> bool {
    !f.is_empty()
        && f.len() <= 256
        && f.split('.')
            .all(|s| !s.is_empty() && !s.contains(['[', ']', '#']))
}

fn tab_ok(t: &str) -> bool {
    !t.is_empty()
        && t.len() <= 64
        && t.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn reply(status: StatusCode, body: Value) -> Response {
    (
        status,
        [
            (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*".to_string()),
            (header::CONTENT_TYPE, "application/json".to_string()),
        ],
        body.to_string(),
    )
        .into_response()
}

fn bad(msg: &str) -> Response {
    reply(
        StatusCode::BAD_REQUEST,
        json!({ "ok": false, "error": msg }),
    )
}

fn publish(ctx: &AppCtx, tenant: &TenantId, events: Vec<Value>) {
    for e in events {
        ctx.events.publish(tenant, &HostEvent::EditLock(e));
    }
}

fn strings(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .filter(|s| field_ok(s))
                .take(256)
                .map(String::from)
                .collect()
        })
        .unwrap_or_default()
}

/// Answer `path` when it is one of the lock routes (`/edit-lock/<op>`), for
/// the grant's person and document; `None` for any other path.
pub fn route(ctx: &AppCtx, grant: &Grant, path: &str, body: &[u8]) -> Option<Response> {
    let op = path.strip_prefix("/edit-lock/")?;
    let b: Value = if body.is_empty() {
        json!({})
    } else {
        match serde_json::from_slice(body) {
            Ok(v @ Value::Object(_)) => v,
            _ => return Some(bad("the body is a JSON object")),
        }
    };
    let tab = b.get("tab").and_then(Value::as_str).unwrap_or("");
    if !tab_ok(tab) {
        return Some(bad("`tab` names this page: letters, digits, - and _"));
    }
    let who = Who {
        person: grant.person.clone(),
        tab: tab.to_string(),
    };
    let tenant = &grant.tenant;
    let doc = grant.doc.as_str();
    let field = b.get("field").and_then(Value::as_str);
    let need = field.filter(|f| field_ok(f));
    const NEED: &str = "`field` is the part's dotted data path";
    let locks = &ctx.edit_locks;
    let you = json!({ "person": who.person, "name": ctx.edit_locks.name_of(&who.person), "tab": who.tab });
    Some(match op {
        "take" => {
            let Some(f) = need else {
                return Some(bad(NEED));
            };
            let (t, ev) = locks.take(tenant, doc, f, &who);
            publish(ctx, tenant, ev);
            match t {
                Take::Granted { again } => reply(
                    StatusCode::OK,
                    json!({ "ok": true, "held": true, "again": again, "field": f, "you": you }),
                ),
                Take::Blocked(h) => reply(
                    StatusCode::OK,
                    json!({ "ok": true, "held": false, "field": f, "holder": h.json(), "you": you }),
                ),
            }
        }
        "take-over" => {
            let Some(f) = need else {
                return Some(bad(NEED));
            };
            let (t, ev) = locks.take_over(tenant, doc, f, &who);
            match t {
                TakeOver::NotYet(h) => reply(
                    StatusCode::CONFLICT,
                    json!({ "ok": false, "held": false, "field": f, "holder": h.json(),
                            "error": format!("{} is editing this. You can take over once they stop typing for a while.", h.name) }),
                ),
                TakeOver::Granted { from } => {
                    let mut recorded = Value::Null;
                    let mut from_json = Value::Null;
                    if let Some((prev, why)) = from {
                        from_json = json!({ "person": prev.person, "name": ctx.edit_locks.name_of(&prev.person), "tab": prev.tab, "why": why.as_str() });
                        // A take-over is a recorded decision; the lock is the
                        // taker's whether or not the document could take it.
                        recorded = record(ctx, grant, f, &prev, why);
                    }
                    publish(ctx, tenant, ev);
                    reply(
                        StatusCode::OK,
                        json!({ "ok": true, "held": true, "field": f, "from": from_json,
                                "decision": recorded, "you": you }),
                    )
                }
            }
        }
        "beat" => {
            let fields = strings(b.get("fields"));
            let active = strings(b.get("active"));
            let mut held = Vec::new();
            let mut lost = Vec::new();
            let mut gone = Vec::new();
            for (f, a) in locks.beat(tenant, doc, &who, &fields, &active) {
                match a {
                    Beat::Held => held.push(Value::String(f)),
                    Beat::Lost { by } => lost.push(json!({ "field": f,
                        "by": by.map(|(p, n)| json!({ "person": p, "name": n })) })),
                    Beat::Gone => gone.push(Value::String(f)),
                }
            }
            reply(
                StatusCode::OK,
                json!({ "ok": true, "held": held, "lost": lost, "gone": gone,
                        "beat_ms": locks.timings().beat.as_millis() as u64 }),
            )
        }
        "release" => {
            let (released, ev) = locks.release(tenant, doc, &who, need);
            publish(ctx, tenant, ev);
            reply(StatusCode::OK, json!({ "ok": true, "released": released }))
        }
        "ask" => {
            let Some(f) = need else {
                return Some(bad(NEED));
            };
            let (h, ev) = locks.ask(tenant, doc, f, &who);
            publish(ctx, tenant, ev);
            reply(
                StatusCode::OK,
                json!({ "ok": true, "asked": h.is_some(), "field": f,
                        "holder": h.map(|h| h.json()) }),
            )
        }
        "list" => reply(
            StatusCode::OK,
            json!({ "ok": true, "locks": locks.list(tenant, doc, &who), "you": you,
                    "beat_ms": locks.timings().beat.as_millis() as u64 }),
        ),
        _ => reply(
            StatusCode::NOT_FOUND,
            json!({ "ok": false, "error": "no such lock route" }),
        ),
    })
}

/// Record a take-over in the document as the taker. The decision's id, or
/// null when it could not be written (logged; the lock stands).
fn record(ctx: &AppCtx, grant: &Grant, field: &str, from: &Who, why: Why) -> Value {
    let host_ctx = ctx.names.ctx_for(&grant.tenant, &grant.person);
    let t = Takeover {
        field: field.to_string(),
        from: from.person.clone(),
        why,
    };
    let done = ctx
        .workspace(&grant.tenant)
        .session(&grant.doc)
        .and_then(|s| s.perform(&host_ctx, |c, d| record_takeover(c, d, &t)));
    match done {
        Ok(a) => {
            for mut e in a.events {
                if let HostEvent::DataChanged(v) = &mut e {
                    v["path"] = grant.doc.as_str().into();
                }
                ctx.events.publish(&grant.tenant, &e);
            }
            a.reply.get("decision").cloned().unwrap_or(Value::Null)
        }
        Err(e) => {
            tracing::warn!(target: "napkin_web::edit_locks", status = e.status, "take-over not recorded: {}", e.message);
            Value::Null
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> (EditLocks, Arc<FakeClock>, TenantId) {
        let locks = EditLocks::default();
        let clock = Arc::new(FakeClock::default());
        locks.use_clock(clock.clone());
        (locks, clock, TenantId::of_agency("wk"))
    }

    fn who(p: &str, t: &str) -> Who {
        Who {
            person: p.into(),
            tab: t.into(),
        }
    }

    const DOC: &str = "doc-brief";

    #[test]
    fn a_field_is_one_persons_at_a_time() {
        let (l, _, t) = setup();
        let ann = who("ann@wk", "tab1");
        let ben = who("ben@wk", "tab2");
        let (a, ev) = l.take(&t, DOC, "insight", &ann);
        assert_eq!(a, Take::Granted { again: false });
        assert_eq!(ev[0]["state"], "taken");
        let (b, ev) = l.take(&t, DOC, "insight", &ben);
        let Take::Blocked(h) = b else {
            panic!("ben is told who holds it")
        };
        assert_eq!(h.person, "ann@wk");
        assert_eq!(h.name, "Ann");
        assert!(!h.mine && !h.stale && !h.can_take_over);
        assert!(ev.is_empty());
        // Another field is free; taking your own again is a refresh.
        assert_eq!(
            l.take(&t, DOC, "audience", &ben).0,
            Take::Granted { again: false }
        );
        assert_eq!(
            l.take(&t, DOC, "insight", &ann).0,
            Take::Granted { again: true }
        );
        // Another agency's document of the same id is another table.
        assert_eq!(
            l.take(&TenantId::of_agency("tbwa"), DOC, "insight", &ben).0,
            Take::Granted { again: false }
        );
    }

    // L1 · Two people grab at once: exactly one wins, the other is told who.
    #[test]
    fn of_many_grabbing_at_once_exactly_one_wins() {
        let (l, _, t) = setup();
        let l = Arc::new(l);
        let barrier = Arc::new(std::sync::Barrier::new(8));
        let handles: Vec<_> = (0..8)
            .map(|i| {
                let (l, t, b) = (l.clone(), t.clone(), barrier.clone());
                std::thread::spawn(move || {
                    b.wait();
                    l.take(&t, DOC, "insight", &who(&format!("p{i}@wk"), "tab"))
                        .0
                })
            })
            .collect();
        let answers: Vec<Take> = handles.into_iter().map(|h| h.join().unwrap()).collect();
        let won = answers
            .iter()
            .filter(|a| matches!(a, Take::Granted { .. }))
            .count();
        assert_eq!(won, 1, "{answers:?}");
        let winner = l.list(&t, DOC, &who("x", "y"))[0]["person"].clone();
        for a in &answers {
            if let Take::Blocked(h) = a {
                assert_eq!(serde_json::Value::String(h.person.clone()), winner);
            }
        }
    }

    #[test]
    fn a_lock_goes_stale_after_thirty_seconds_without_a_beat() {
        let (l, c, t) = setup();
        let ann = who("ann@wk", "tab1");
        let ben = who("ben@wk", "tab2");
        l.take(&t, DOC, "insight", &ann);
        c.advance(Duration::from_secs(25));
        assert_eq!(
            l.beat(&t, DOC, &ann, &["insight".into()], &[]),
            vec![("insight".to_string(), Beat::Held)]
        );
        c.advance(Duration::from_secs(29));
        let Take::Blocked(h) = l.take(&t, DOC, "insight", &ben).0 else {
            panic!()
        };
        assert!(!h.stale, "29 s since the last beat");
        assert_eq!(l.held_fields(&t, DOC), vec!["insight"]);
        c.advance(Duration::from_secs(1));
        let Take::Blocked(h) = l.take(&t, DOC, "insight", &ben).0 else {
            panic!("a stale lock is still shown, with Take over open")
        };
        assert!(h.stale && h.can_take_over);
        assert_eq!(h.take_over_in_ms, 0);
        assert!(
            l.held_fields(&t, DOC).is_empty(),
            "agents do not wait on a dead tab"
        );
    }

    // L3 · Take over only after 2 minutes idle while the holder's page answers.
    #[test]
    fn take_over_waits_two_minutes_of_idle_or_none_when_stale() {
        let (l, c, t) = setup();
        let ann = who("ann@wk", "tab1");
        let ben = who("ben@wk", "tab2");
        l.take(&t, DOC, "insight", &ann);
        // Ann types for a minute, then stops; her page keeps beating.
        c.advance(Duration::from_secs(10));
        l.beat(&t, DOC, &ann, &["insight".into()], &["insight".into()]);
        for _ in 0..11 {
            c.advance(Duration::from_secs(10));
            l.beat(&t, DOC, &ann, &["insight".into()], &[]);
        }
        let (a, ev) = l.take_over(&t, DOC, "insight", &ben);
        let TakeOver::NotYet(h) = a else {
            panic!("110 s idle is not yet 2 minutes")
        };
        assert_eq!(h.take_over_in_ms, 10_000);
        assert!(ev.is_empty());
        c.advance(Duration::from_secs(10));
        l.beat(&t, DOC, &ann, &["insight".into()], &[]);
        let (a, ev) = l.take_over(&t, DOC, "insight", &ben);
        assert_eq!(
            a,
            TakeOver::Granted {
                from: Some((ann.clone(), Why::Idle))
            }
        );
        assert_eq!(ev[0]["state"], "taken_over");
        assert_eq!(ev[0]["from"]["person"], "ann@wk");
        assert_eq!(ev[0]["person"], "ben@wk");
        // Ann's page learns it on its next beat, with who.
        assert_eq!(
            l.beat(&t, DOC, &ann, &["insight".into()], &[]),
            vec![(
                "insight".into(),
                Beat::Lost {
                    by: Some(("ben@wk".into(), "Ben".into()))
                }
            )]
        );

        // A stale holder: at once.
        let (l, c, t) = setup();
        l.take(&t, DOC, "insight", &ann);
        c.advance(Duration::from_secs(30));
        assert!(matches!(
            l.take_over(&t, DOC, "insight", &ben).0,
            TakeOver::Granted {
                from: Some((_, Why::Stale))
            }
        ));
    }

    // L10 · The same person in a second tab is told so, and may take over at once.
    #[test]
    fn a_second_tab_of_the_same_person_may_take_over_at_once() {
        let (l, _, t) = setup();
        let one = who("ann@wk", "tab1");
        let two = who("ann@wk", "tab2");
        l.take(&t, DOC, "insight", &one);
        let Take::Blocked(h) = l.take(&t, DOC, "insight", &two).0 else {
            panic!()
        };
        assert!(
            h.mine && h.can_take_over,
            "You are editing this in another tab"
        );
        assert_eq!(
            l.take_over(&t, DOC, "insight", &two).0,
            TakeOver::Granted {
                from: Some((one.clone(), Why::OtherTab))
            }
        );
        assert!(matches!(
            l.beat(&t, DOC, &one, &["insight".into()], &[])[0].1,
            Beat::Lost { .. }
        ));
    }

    // L2 · Ask to release: the holder is told; when they let go, the asker has it.
    #[test]
    fn asking_tells_the_holder_and_the_asker_gets_it_on_release() {
        let (l, _, t) = setup();
        let ann = who("ann@wk", "tab1");
        let ben = who("ben@wk", "tab2");
        l.take(&t, DOC, "insight", &ann);
        let (h, ev) = l.ask(&t, DOC, "insight", &ben);
        assert_eq!(h.unwrap().person, "ann@wk");
        assert_eq!(ev[0]["state"], "asked");
        assert_eq!(ev[0]["person"], "ben@wk");
        assert_eq!(ev[0]["to"]["person"], "ann@wk");
        assert_eq!(ev[0]["to"]["tab"], "tab1");
        let (released, ev) = l.release(&t, DOC, &ann, Some("insight"));
        assert_eq!(released, vec!["insight"]);
        assert_eq!(ev[0]["state"], "released");
        assert_eq!(ev[1]["state"], "taken");
        assert_eq!(ev[1]["person"], "ben@wk");
        assert_eq!(
            l.take(&t, DOC, "insight", &ben).0,
            Take::Granted { again: true }
        );
        // Asking about a free field asks nobody.
        assert!(l.ask(&t, DOC, "audience", &ben).0.is_none());
    }

    #[test]
    fn leaving_lets_go_of_every_field_of_that_tab_only() {
        let (l, _, t) = setup();
        let one = who("ann@wk", "tab1");
        let two = who("ann@wk", "tab2");
        l.take(&t, DOC, "insight", &one);
        l.take(&t, DOC, "audience", &one);
        l.take(&t, DOC, "job", &two);
        let (mut r, _) = l.release(&t, DOC, &one, None);
        r.sort();
        assert_eq!(r, vec!["audience", "insight"]);
        assert_eq!(l.held_fields(&t, DOC), vec!["job"]);
        // Someone else cannot let go of your field.
        assert!(l
            .release(&t, DOC, &who("ben@wk", "x"), Some("job"))
            .0
            .is_empty());
    }

    // L12 · Events carry ids and names only, never a field's value.
    #[test]
    fn events_carry_who_and_where_never_a_value() {
        let (l, c, t) = setup();
        let ann = who("ann@wk", "tab1");
        let ben = who("ben@wk", "tab2");
        let mut all = l.take(&t, DOC, "insight", &ann).1;
        all.extend(l.ask(&t, DOC, "insight", &ben).1);
        c.advance(Duration::from_secs(31));
        all.extend(l.take_over(&t, DOC, "insight", &ben).1);
        all.extend(l.release(&t, DOC, &ben, None).1);
        let allowed = [
            "path",
            "doc",
            "field",
            "state",
            "person",
            "name",
            "tab",
            "at",
            "from",
            "to",
            "why",
            "after_ask",
        ];
        for e in &all {
            for k in e.as_object().unwrap().keys() {
                assert!(allowed.contains(&k.as_str()), "{k} in {e}");
            }
            assert!(!e.to_string().contains("value"), "{e}");
        }
        assert_eq!(all.len(), 4);
    }

    // L4 · A restart loses every lock: a page's next beat finds its field
    // gone (not lost to anyone), and it takes it again.
    #[test]
    fn a_restart_loses_the_locks_and_pages_take_them_again() {
        let (l, _, t) = setup();
        let ann = who("ann@wk", "tab1");
        l.take(&t, DOC, "insight", &ann);
        let (restarted, _, _) = setup();
        assert!(restarted.held_fields(&t, DOC).is_empty());
        assert_eq!(
            restarted.beat(&t, DOC, &ann, &["insight".into()], &[]),
            vec![("insight".to_string(), Beat::Gone)]
        );
        assert_eq!(
            restarted.take(&t, DOC, "insight", &ann).0,
            Take::Granted { again: false }
        );
        // A collision on re-take: someone else got there first.
        let (restarted, _, _) = setup();
        restarted.take(&t, DOC, "insight", &who("ben@wk", "b"));
        assert!(matches!(
            restarted.take(&t, DOC, "insight", &ann).0,
            Take::Blocked(_)
        ));
    }

    #[test]
    fn the_defaults_are_the_owners() {
        let t = Timings::default();
        assert_eq!(t.beat, Duration::from_secs(10));
        assert_eq!(t.stale, Duration::from_secs(30));
        assert_eq!(t.idle, Duration::from_secs(120));
        assert_eq!(t.agent_cap, Duration::from_secs(600));
    }

    #[test]
    fn paths_and_tabs_are_checked() {
        assert!(field_ok("insight") && field_ok("campaign.problem"));
        assert!(!field_ok("") && !field_ok("a..b") && !field_ok("a[0]") && !field_ok("a#b"));
        assert!(tab_ok("tab_3f9a-1") && !tab_ok("") && !tab_ok("a b") && !tab_ok(&"x".repeat(65)));
    }
}
