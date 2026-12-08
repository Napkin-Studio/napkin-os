// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Edit locks, agents that wait, and the quota on a refused second press,
//! through the real router (features/multi-user-sync.clan; test plan L1–L4,
//! L7, L8, L10, L12; baseline D3).
//!
//! Two people of one agency on one document are two sandbox tokens of one
//! tenant, minted for two people. Time is the lock table's fake clock. The
//! middleware is a stub on 127.0.0.1 answering canned replies: no model is
//! called. Invented people and words only.

#![recursion_limit = "256"]

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::http::{header, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use napkin_host::DocId;
use napkin_web::edit_locks::{FakeClock, Timings, Who};
use napkin_web::state::AppCtx;
use napkin_web::tenant::TenantId;
use serde_json::{json, Value};
use tower::ServiceExt;

const BRIEF_SCHEMA: &str = include_str!("../../../app/templates/brief-maker/schema.json");

struct Server {
    _dir: tempfile::TempDir,
    ctx: Arc<AppCtx>,
    app: Router,
    clock: Arc<FakeClock>,
}

fn server_with(config: Arc<dyn napkin_host::HostConfig>, cap: u32) -> Server {
    let dir = tempfile::tempdir().unwrap();
    let ctx = Arc::new(AppCtx::new(dir.path().to_path_buf(), config, None, cap));
    let clock = Arc::new(FakeClock::default());
    ctx.edit_locks.use_clock(clock.clone());
    // The watcher sleeps; the tests land what waits by calling tick themselves.
    ctx.edit_locks.set_timings(Timings {
        agent_poll: Duration::from_secs(3600),
        ..Timings::default()
    });
    let app = napkin_web::router(ctx.clone(), None, false);
    Server {
        _dir: dir,
        ctx,
        app,
        clock,
    }
}

struct Reply {
    status: StatusCode,
    body: Bytes,
}

impl Reply {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body)
            .unwrap_or_else(|e| panic!("{e}: {}", String::from_utf8_lossy(&self.body)))
    }
}

async fn send(s: &Server, req: Request<Body>) -> Reply {
    let resp = s.app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let body = resp.into_body().collect().await.unwrap().to_bytes();
    Reply { status, body }
}

async fn post(s: &Server, uri: &str, cookie: Option<&str>, body: impl Into<Body>) -> Reply {
    let mut b = Request::builder().method("POST").uri(uri);
    if let Some(c) = cookie {
        b = b.header(header::COOKIE, c);
    }
    send(s, b.body(body.into()).unwrap()).await
}

/// One document of one agency, opened by Ann and by Ben.
struct Doc {
    tenant: TenantId,
    doc: DocId,
    ann: String,
    ben: String,
}

async fn brief(s: &Server) -> Doc {
    let resp = s
        .app
        .clone()
        .oneshot(Request::get("/api/session").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let cookie = resp.headers()[header::SET_COOKIE]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();
    let body = resp.into_body().collect().await.unwrap().to_bytes();
    let tenant_s = serde_json::from_slice::<Value>(&body).unwrap()["tenant"]
        .as_str()
        .unwrap()
        .to_string();
    let bytes = clan_sdk::create(clan_sdk::CreateOptions {
        title: "Harbour Oat brief".into(),
        brief: "an invented brief".into(),
        document_type: None,
        no_render: false,
        schema: Some(BRIEF_SCHEMA.to_string()),
    })
    .unwrap();
    let up = post(
        s,
        &format!("/api/t/{tenant_s}/documents/upload"),
        Some(&cookie),
        bytes,
    )
    .await;
    assert_eq!(
        up.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&up.body)
    );
    let v = up.json();
    let doc = DocId::new(v["path"].as_str().unwrap());
    let tenant = s
        .ctx
        .tokens
        .resolve(v["token"].as_str().unwrap())
        .unwrap()
        .tenant;
    let ann = s.ctx.tokens.mint(&tenant, "ann@wk", &doc);
    let ben = s.ctx.tokens.mint(&tenant, "ben@wk", &doc);
    let d = Doc {
        tenant,
        doc,
        ann,
        ben,
    };
    let r = post(
        s,
        &format!("/s/{}/patch-data", d.ann),
        None,
        json!({ "patch": { "insight": "Base words", "background": "Old background" },
                "agent": "human", "action": "seed" })
        .to_string(),
    )
    .await;
    assert_eq!(
        r.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&r.body)
    );
    d
}

async fn lock(s: &Server, token: &str, op: &str, body: Value) -> Reply {
    post(
        s,
        &format!("/s/{token}/edit-lock/{op}"),
        None,
        body.to_string(),
    )
    .await
}

fn data(s: &Server, d: &Doc) -> Value {
    s.ctx
        .workspace(&d.tenant)
        .session(&d.doc)
        .unwrap()
        .document_now()
        .unwrap()["data"]
        .clone()
}

fn decisions(s: &Server, d: &Doc) -> Vec<Value> {
    s.ctx
        .workspace(&d.tenant)
        .session(&d.doc)
        .unwrap()
        .chain_json()
        .unwrap()["decisions"]
        .as_array()
        .cloned()
        .unwrap_or_default()
}

/// Every `clan-edit-lock` event the agency's stream carried so far.
fn lock_events(
    rx: &mut tokio::sync::broadcast::Receiver<napkin_web::events::ServerEvent>,
) -> Vec<Value> {
    let mut out = Vec::new();
    while let Ok(e) = rx.try_recv() {
        if e.name == "clan-edit-lock" {
            out.push(e.data);
        }
    }
    out
}

// L1, L3, L12 · One holder; the other is told who at once; take-over waits
// for the timeout, then is recorded; the previous holder learns it on its
// beat; the events carry ids and names only.
#[tokio::test]
async fn take_block_and_take_over_through_the_sandbox() {
    let s = server_with(Arc::new(napkin_host::NoConfig), 40);
    let d = brief(&s).await;
    let mut rx = s.ctx.events.subscribe(&d.tenant);

    let a = lock(
        &s,
        &d.ann,
        "take",
        json!({ "field": "insight", "tab": "ann1" }),
    )
    .await;
    assert_eq!(a.status, StatusCode::OK);
    assert_eq!(a.json()["held"], true);
    let b = lock(
        &s,
        &d.ben,
        "take",
        json!({ "field": "insight", "tab": "ben1" }),
    )
    .await
    .json();
    assert_eq!(b["held"], false, "{b}");
    assert_eq!(b["holder"]["person"], "ann@wk");
    assert_eq!(b["holder"]["name"], "Ann");
    assert_eq!(b["holder"]["can_take_over"], false);

    // Not yet: Ann's page answers and she typed just now.
    let t = lock(
        &s,
        &d.ben,
        "take-over",
        json!({ "field": "insight", "tab": "ben1" }),
    )
    .await;
    assert_eq!(t.status, StatusCode::CONFLICT);
    assert!(t.json()["error"]
        .as_str()
        .unwrap()
        .starts_with("Ann is editing this."));

    // Ann's tab goes quiet for 30 s: Ben may take over at once.
    s.clock.advance(Duration::from_secs(30));
    let t = lock(
        &s,
        &d.ben,
        "take-over",
        json!({ "field": "insight", "tab": "ben1" }),
    )
    .await;
    assert_eq!(
        t.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&t.body)
    );
    let t = t.json();
    assert_eq!(t["held"], true);
    assert_eq!(t["from"]["person"], "ann@wk");
    assert_eq!(t["from"]["why"], "stale");
    let id = t["decision"].as_str().expect("the take-over is recorded");
    let rec = decisions(&s, &d)
        .into_iter()
        .find(|x| x["id"] == id)
        .expect("in the chain");
    assert_eq!(rec["kind"], "lease");
    assert_eq!(rec["action"], "lock_takeover");
    assert_eq!(rec["pinned"], true);
    assert_eq!(rec["actor"], "human:ben@wk");
    assert_eq!(rec["from"], "human:ann@wk");
    assert_eq!(data(&s, &d)["insight"], "Base words", "nothing written");

    // Ann's page comes back: its beat says the field was taken, and by whom.
    let beat = lock(
        &s,
        &d.ann,
        "beat",
        json!({ "tab": "ann1", "fields": ["insight"] }),
    )
    .await
    .json();
    assert_eq!(beat["lost"][0]["field"], "insight");
    assert_eq!(beat["lost"][0]["by"]["name"], "Ben");

    let events = lock_events(&mut rx);
    let states: Vec<&str> = events
        .iter()
        .map(|e| e["state"].as_str().unwrap())
        .collect();
    assert_eq!(states, vec!["taken", "taken_over"]);
    for e in &events {
        assert_eq!(e["path"], d.doc.as_str(), "each names its document");
        assert!(!e.to_string().contains("Base words"), "never a value: {e}");
    }
}

// L10 · The same person in a second tab: told so, and may take over at once.
#[tokio::test]
async fn a_second_tab_of_the_same_person_takes_over_at_once() {
    let s = server_with(Arc::new(napkin_host::NoConfig), 40);
    let d = brief(&s).await;
    lock(
        &s,
        &d.ann,
        "take",
        json!({ "field": "insight", "tab": "one" }),
    )
    .await;
    let b = lock(
        &s,
        &d.ann,
        "take",
        json!({ "field": "insight", "tab": "two" }),
    )
    .await
    .json();
    assert_eq!(b["held"], false);
    assert_eq!(b["holder"]["mine"], true);
    assert_eq!(b["holder"]["can_take_over"], true);
    let t = lock(
        &s,
        &d.ann,
        "take-over",
        json!({ "field": "insight", "tab": "two" }),
    )
    .await
    .json();
    assert_eq!(t["from"]["why"], "other_tab");
}

// L2 · Ask to release: the holder's page hears it; when it lets go, the asker has it.
#[tokio::test]
async fn ask_to_release_passes_the_field_on() {
    let s = server_with(Arc::new(napkin_host::NoConfig), 40);
    let d = brief(&s).await;
    let mut rx = s.ctx.events.subscribe(&d.tenant);
    lock(
        &s,
        &d.ann,
        "take",
        json!({ "field": "insight", "tab": "ann1" }),
    )
    .await;
    let a = lock(
        &s,
        &d.ben,
        "ask",
        json!({ "field": "insight", "tab": "ben1" }),
    )
    .await
    .json();
    assert_eq!(a["asked"], true);
    let r = lock(
        &s,
        &d.ann,
        "release",
        json!({ "field": "insight", "tab": "ann1" }),
    )
    .await
    .json();
    assert_eq!(r["released"], json!(["insight"]));
    let ev = lock_events(&mut rx);
    let asked = ev.iter().find(|e| e["state"] == "asked").unwrap();
    assert_eq!(asked["to"]["tab"], "ann1");
    assert_eq!(asked["name"], "Ben");
    let given = ev.iter().rev().find(|e| e["state"] == "taken").unwrap();
    assert_eq!(given["person"], "ben@wk");
    assert_eq!(given["tab"], "ben1");
    assert_eq!(
        s.ctx.edit_locks.held_fields(&d.tenant, d.doc.as_str()),
        vec!["insight"]
    );
}

#[tokio::test]
async fn the_lock_routes_check_what_they_are_given() {
    let s = server_with(Arc::new(napkin_host::NoConfig), 40);
    let d = brief(&s).await;
    for (op, body) in [
        ("take", json!({ "field": "insight" })),
        ("take", json!({ "field": "insight", "tab": "a b" })),
        ("take", json!({ "field": "a..b", "tab": "t" })),
        ("take-over", json!({ "tab": "t" })),
        ("ask", json!({ "field": "x[0]", "tab": "t" })),
    ] {
        let r = lock(&s, &d.ann, op, body.clone()).await;
        assert_eq!(r.status, StatusCode::BAD_REQUEST, "{op} {body}");
    }
    let r = lock(&s, &d.ann, "nope", json!({ "tab": "t" })).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    let r = post(&s, "/s/not-a-token/edit-lock/take", None, "{}").await;
    assert_eq!(
        r.status,
        StatusCode::FORBIDDEN,
        "the token is the authority"
    );
}

// ── agents wait ──────────────────────────────────────────────────────────────

/// A middleware that answers every task with the reply in `reply`, counting
/// the calls.
#[derive(Clone)]
struct Stub {
    reply: Arc<Mutex<(u16, Value)>>,
    calls: Arc<AtomicUsize>,
}

struct StubConfig(String);

impl napkin_host::HostConfig for StubConfig {
    fn workspace(&self) -> Option<napkin_host::WorkspaceConfig> {
        serde_json::from_value(json!({ "proxies": { "middleware": { "endpoint": self.0 } } })).ok()
    }
    fn secret(&self, _: &str) -> Option<String> {
        None
    }
}

async fn stub() -> (Stub, String) {
    let st = Stub {
        reply: Arc::new(Mutex::new((200, Value::Null))),
        calls: Arc::new(AtomicUsize::new(0)),
    };
    let s2 = st.clone();
    let app = Router::new().route(
        "/v1/tasks",
        axum::routing::post(move || {
            let s = s2.clone();
            async move {
                s.calls.fetch_add(1, Ordering::SeqCst);
                let (code, body) = s.reply.lock().unwrap().clone();
                (StatusCode::from_u16(code).unwrap(), axum::Json(body))
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (st, format!("http://{addr}/v1/tasks"))
}

/// A finished Brief draft that read `insight` and `background` as seeded.
fn draft(s: &Server, d: &Doc) -> Value {
    let now = s
        .ctx
        .workspace(&d.tenant)
        .session(&d.doc)
        .unwrap()
        .clan_context_for_agent();
    let id = now["id"].as_str().unwrap().to_string();
    json!({
        "api": "napkin.middleware/1", "task": "draft_brief", "handler": "draft_brief@1.0",
        "job": { "id": "job_draft_1", "state": "done" }, "result": {},
        "change": {
            "doc": id, "base_version": now["version"],
            "read": { "insight": "Base words", "background": "Old background" },
            "data_patch": { "insight": "The agent's insight", "background": "The agent's background" },
            "decisions": []
        },
        "trace": {}
    })
}

fn poll() -> String {
    json!({ "request_kind": "middleware",
            "payload": { "task": "job_status", "input": { "job_id": "job_draft_1" } } })
    .to_string()
}

// L7 · The draft's write to `insight` waits while Ann edits it; `background`
// applies; when Ann saves and lets go, the agent's version is in the picker,
// labelled with the agent, and Ann's words stay.
#[tokio::test]
async fn a_drafts_result_waits_for_the_person_then_lands_in_the_picker() {
    let (st, url) = stub().await;
    let s = server_with(Arc::new(StubConfig(url)), 40);
    let d = brief(&s).await;
    *st.reply.lock().unwrap() = (200, draft(&s, &d));
    let mut rx = s.ctx.events.subscribe(&d.tenant);

    lock(
        &s,
        &d.ann,
        "take",
        json!({ "field": "insight", "tab": "ann1" }),
    )
    .await;
    let r = post(&s, &format!("/s/{}/api-proxy", d.ben), None, poll())
        .await
        .json();
    let change = &r["data"]["change"];
    assert_eq!(change["applied_fields"], json!(["background"]), "{r}");
    assert_eq!(change["waiting_fields"], json!(["insight"]));
    let now = data(&s, &d);
    assert_eq!(
        now["background"], "The agent's background",
        "other fields apply"
    );
    assert_eq!(now["insight"], "Base words");
    assert_eq!(s.ctx.edit_locks.waits_count(&d.tenant, d.doc.as_str()), 1);
    let ev = lock_events(&mut rx);
    let w = ev.iter().find(|e| e["state"] == "agent_waiting").unwrap();
    assert_eq!(w["fields"], json!(["insight"]));
    assert_eq!(w["name"], "Draft Brief agent");

    // Still held: nothing lands.
    assert!(napkin_web::agent_wait::tick(&s.ctx, &d.tenant, &d.doc));
    assert_eq!(data(&s, &d)["insight"], "Base words");

    // Ann saves and lets go.
    let saved = post(
        &s,
        &format!("/s/{}/patch-data", d.ann),
        None,
        json!({ "patch": { "insight": "Ann's insight" }, "agent": "human", "action": "edit insight",
                "read": { "insight": "Base words" } })
        .to_string(),
    )
    .await
    .json();
    assert_ne!(saved["applied"], false, "{saved}");
    lock(
        &s,
        &d.ann,
        "release",
        json!({ "field": "insight", "tab": "ann1" }),
    )
    .await;
    assert!(
        !napkin_web::agent_wait::tick(&s.ctx, &d.tenant, &d.doc),
        "nothing waits now"
    );

    let now = data(&s, &d);
    assert_eq!(
        now["insight"], "Ann's insight",
        "an agent never overwrites a person"
    );
    let e = &now["selection"]["contested"][0];
    assert_eq!(e["key"], "insight");
    assert_eq!(e["values"][0]["by"], "human:ann@wk");
    assert_eq!(e["values"][1]["by"], "draft_brief@1.0");
    assert_eq!(e["values"][1]["value"], "The agent's insight");
    let ev = lock_events(&mut rx);
    let landed = ev.iter().find(|e| e["state"] == "agent_landed").unwrap();
    assert_eq!(landed["job_state"], "done");
    assert_eq!(
        st.calls.load(Ordering::SeqCst),
        1,
        "no second call to the middleware"
    );
}

// L8 · Held past the cap: it lands in the picker anyway, the job ends done
// (waiting for a choice), and nothing is asked of the middleware again.
#[tokio::test]
async fn a_result_held_past_the_cap_lands_in_the_picker_anyway() {
    let (st, url) = stub().await;
    let s = server_with(Arc::new(StubConfig(url)), 40);
    let d = brief(&s).await;
    *st.reply.lock().unwrap() = (200, draft(&s, &d));
    let mut rx = s.ctx.events.subscribe(&d.tenant);
    lock(
        &s,
        &d.ann,
        "take",
        json!({ "field": "insight", "tab": "ann1" }),
    )
    .await;
    post(&s, &format!("/s/{}/api-proxy", d.ben), None, poll()).await;

    // Ann's page keeps beating (she never lets go) past 10 minutes.
    let ann = Who {
        person: "ann@wk".into(),
        tab: "ann1".into(),
    };
    for _ in 0..59 {
        s.clock.advance(Duration::from_secs(10));
        s.ctx
            .edit_locks
            .beat(&d.tenant, d.doc.as_str(), &ann, &["insight".into()], &[]);
        assert!(
            napkin_web::agent_wait::tick(&s.ctx, &d.tenant, &d.doc),
            "still waiting"
        );
    }
    assert_eq!(
        data(&s, &d)["selection"]["contested"],
        Value::Null,
        "nothing yet"
    );
    s.clock.advance(Duration::from_secs(10));
    s.ctx
        .edit_locks
        .beat(&d.tenant, d.doc.as_str(), &ann, &["insight".into()], &[]);
    assert!(
        !napkin_web::agent_wait::tick(&s.ctx, &d.tenant, &d.doc),
        "no job waits for ever"
    );
    let now = data(&s, &d);
    assert_eq!(
        now["insight"], "Base words",
        "never written over the field Ann holds"
    );
    let e = &now["selection"]["contested"][0];
    assert_eq!(e["values"][1]["by"], "draft_brief@1.0");
    let ev = lock_events(&mut rx);
    let landed = ev.iter().find(|e| e["state"] == "agent_landed").unwrap();
    assert_eq!(landed["job_state"], "done (waiting for a choice)");
    assert_eq!(st.calls.load(Ordering::SeqCst), 1);
}

// ── D3: a refused second press is not charged ────────────────────────────────

#[tokio::test]
async fn a_second_press_refused_because_the_job_runs_costs_nothing() {
    let (st, url) = stub().await;
    let s = server_with(Arc::new(StubConfig(url)), 40);
    let d = brief(&s).await;
    let press = json!({ "request_kind": "middleware",
                        "payload": { "task": "start_campaign", "input": {} } })
    .to_string();
    *st.reply.lock().unwrap() = (
        200,
        json!({ "api": "napkin.middleware/1", "task": "start_campaign", "handler": "start_campaign@1.0",
                "job": { "id": "job_1", "state": "queued" }, "result": {}, "change": null, "trace": {} }),
    );
    let first = post(&s, &format!("/s/{}/api-proxy", d.ann), None, press.clone()).await;
    assert_eq!(first.json()["ok"], true);
    *st.reply.lock().unwrap() = (
        409,
        json!({ "error": { "type": "job_state",
                           "message": "a start_campaign job on this document is still running" } }),
    );
    let second = post(&s, &format!("/s/{}/api-proxy", d.ben), None, press).await;
    assert_eq!(second.json()["error"]["type"], "job_state");
    assert_eq!(
        s.ctx.meter.usage(&d.tenant).used,
        1,
        "one job ran: one unit, not two"
    );
}
