// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Push instead of polling (features/catalog-push): the event stream's ids,
//! replay from `Last-Event-ID`, `resync`, `hello`, the end of the stream on
//! shutdown, and the push sink's debounce and Brand events.

mod support;

use std::time::Duration;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use clan_sdk::{AppInfo, ClanFile, CreateOptions, MakeTemplateOptions};
use http_body_util::BodyExt;
use napkin_web::catalog_change::{CatalogChange, ChangeSink};
use napkin_web::events::{EventBus, PushSink, Resync, RING};
use napkin_web::tenant::TenantId;
use serde_json::{json, Value};
use support::server::*;
use tower::ServiceExt;

/// One SSE event as the browser parses it.
#[derive(Debug, Clone)]
struct Got {
    event: String,
    id: Option<String>,
    data: String,
}

impl Got {
    fn json(&self) -> Value {
        serde_json::from_str(&self.data).unwrap()
    }
    fn seq(&self) -> u64 {
        self.id
            .as_deref()
            .unwrap()
            .rsplit_once('.')
            .unwrap()
            .1
            .parse()
            .unwrap()
    }
}

enum Next {
    Event(Got),
    End,
    Quiet,
}

/// An open event stream, read frame by frame.
struct Stream {
    body: Body,
    buf: String,
}

impl Stream {
    async fn open(s: &Server, p: &Person, last: Option<&str>) -> Stream {
        let mut b = Request::builder()
            .uri(format!("/api/t/{}/events", p.tenant))
            .header(header::COOKIE, &p.cookie);
        if let Some(l) = last {
            b = b.header("last-event-id", l);
        }
        let resp = s
            .app
            .clone()
            .oneshot(b.body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        Stream {
            body: resp.into_body(),
            buf: String::new(),
        }
    }

    async fn next(&mut self, wait: Duration) -> Next {
        loop {
            if let Some(at) = self.buf.find("\n\n") {
                let block: String = self.buf.drain(..at + 2).collect();
                let mut got = Got {
                    event: "message".into(),
                    id: None,
                    data: String::new(),
                };
                let mut any = false;
                for line in block.lines() {
                    if let Some(v) = line.strip_prefix("event:") {
                        got.event = v.trim().into();
                        any = true;
                    } else if let Some(v) = line.strip_prefix("id:") {
                        got.id = Some(v.trim().into());
                        any = true;
                    } else if let Some(v) = line.strip_prefix("data:") {
                        got.data.push_str(v.trim_start());
                        any = true;
                    }
                }
                if any {
                    return Next::Event(got);
                }
                continue; // a keep-alive comment
            }
            match tokio::time::timeout(wait, self.body.frame()).await {
                Err(_) => return Next::Quiet,
                Ok(None) => return Next::End,
                Ok(Some(Err(e))) => panic!("stream error: {e}"),
                Ok(Some(Ok(f))) => {
                    if let Ok(d) = f.into_data() {
                        self.buf.push_str(&String::from_utf8_lossy(&d));
                    }
                }
            }
        }
    }

    async fn event(&mut self) -> Got {
        match self.next(Duration::from_secs(5)).await {
            Next::Event(g) => g,
            Next::End => panic!("the stream ended"),
            Next::Quiet => panic!("no event came"),
        }
    }

    /// Every event up to and including the opening `hello`.
    async fn until_hello(&mut self) -> Vec<Got> {
        let mut out = Vec::new();
        loop {
            let g = self.event().await;
            let hello = g.event == "hello";
            out.push(g);
            if hello {
                return out;
            }
        }
    }
}

fn note(s: &Server, p: &Person, n: u64) -> u64 {
    s.ctx
        .events
        .publish_raw(&p.tenant, "apps-changed", json!({ "n": n }))
}

#[tokio::test]
async fn a_new_stream_says_hello_with_the_current_id_and_keeps_no_hello() {
    let s = server();
    let me = sign_in(&s, "visionary", "napkin").await;
    let head = note(&s, &me, 1);
    let mut st = Stream::open(&s, &me, None).await;
    let opening = st.until_hello().await;
    assert_eq!(opening.len(), 1, "a first connection is replayed nothing");
    let hello = &opening[0];
    assert_eq!(hello.event, "hello");
    assert_eq!(
        hello.json(),
        json!({ "push": false }),
        "catalog off: nothing is pushed"
    );
    assert_eq!(
        hello.id.as_deref(),
        Some(s.ctx.events.id_of(head).as_str()),
        "hello carries the id of the newest event"
    );
    // The hello took no number: the next event is the next one.
    assert_eq!(note(&s, &me, 2), head + 1);
    let next = st.event().await;
    assert_eq!(next.event, "apps-changed");
    assert_eq!(next.seq(), head + 1);
    // A second tab's opening is not a run of hellos either.
    let mut again = Stream::open(&s, &me, Some(&s.ctx.events.id_of(head + 1))).await;
    let opening = again.until_hello().await;
    assert_eq!(opening.len(), 1);
}

#[tokio::test]
async fn a_reconnect_is_replayed_what_it_missed_in_order() {
    let s = server();
    let me = sign_in(&s, "visionary", "napkin").await;
    let mut seqs = Vec::new();
    for n in 0..5 {
        seqs.push(note(&s, &me, n));
    }
    let last = s.ctx.events.id_of(seqs[1]);
    let mut st = Stream::open(&s, &me, Some(&last)).await;
    let opening = st.until_hello().await;
    let replayed: Vec<u64> = opening
        .iter()
        .filter(|g| g.event == "apps-changed")
        .map(Got::seq)
        .collect();
    assert_eq!(replayed, seqs[2..].to_vec());
    assert_eq!(opening[0].json()["n"], 2);
    assert!(opening.iter().all(|g| g.event != "resync"));
    // Caught up: nothing replayed, still a hello.
    let mut st = Stream::open(&s, &me, Some(&s.ctx.events.id_of(seqs[4]))).await;
    assert_eq!(st.until_hello().await.len(), 1);
}

#[tokio::test]
async fn another_boot_or_an_id_older_than_the_ring_is_told_to_resync() {
    let s = server();
    let me = sign_in(&s, "visionary", "napkin").await;
    note(&s, &me, 0);
    for last in ["0123456789ab.1", "garbage", "1"] {
        let mut st = Stream::open(&s, &me, Some(last)).await;
        let opening = st.until_hello().await;
        assert_eq!(opening[0].event, "resync", "{last}");
        assert!(opening[0].id.is_some(), "a resync moves the tab to now");
        assert_eq!(opening.len(), 2, "nothing is replayed after a resync");
    }
    let first = s.ctx.events.id_of(1);
    for n in 0..RING as u64 + 5 {
        note(&s, &me, n);
    }
    let mut st = Stream::open(&s, &me, Some(&first)).await;
    let opening = st.until_hello().await;
    assert_eq!(opening[0].event, "resync");
    assert_eq!(opening.len(), 2);
}

#[test]
fn subscribe_from_says_why_it_cannot_replay() {
    let bus = EventBus::with_boot("b00t");
    let t = TenantId::mint();
    for n in 0..3 {
        bus.publish_raw(&t, "apps-changed", json!({ "n": n }));
    }
    let sub = bus.subscribe_from(&t, Some("b00t.1"));
    assert_eq!(sub.resync, None);
    assert_eq!(
        sub.replay.iter().map(|e| e.seq).collect::<Vec<_>>(),
        vec![2, 3]
    );
    assert_eq!(sub.head, 3);
    assert_eq!(
        bus.subscribe_from(&t, Some("other.1")).resync,
        Some(Resync::Boot)
    );
    assert_eq!(
        bus.subscribe_from(&t, Some("b00t.9")).resync,
        Some(Resync::Boot)
    );
    assert!(bus.subscribe_from(&t, None).replay.is_empty());
    for n in 0..RING {
        bus.publish_raw(&t, "apps-changed", json!({ "n": n }));
    }
    assert_eq!(
        bus.subscribe_from(&t, Some("b00t.1")).resync,
        Some(Resync::Old)
    );
    // The oldest the ring still holds, minus one, replays the whole ring.
    let oldest = bus.head(&t) - RING as u64 + 1;
    let sub = bus.subscribe_from(&t, Some(&format!("b00t.{}", oldest - 1)));
    assert_eq!(sub.resync, None);
    assert_eq!(sub.replay.len(), RING);
}

#[tokio::test]
async fn a_stream_that_lags_is_told_to_resync_and_carries_on() {
    let s = server();
    let me = sign_in(&s, "visionary", "napkin").await;
    let mut st = Stream::open(&s, &me, None).await;
    st.until_hello().await;
    // More than the receiver holds, while nobody reads.
    for n in 0..RING as u64 + 50 {
        note(&s, &me, n);
    }
    let first = st.event().await;
    assert_eq!(
        first.event, "resync",
        "a lagged receiver is not silently skipped"
    );
    assert!(
        first.id.is_none(),
        "the tab keeps the last id it really saw"
    );
    // It carries on with what the receiver still holds, and what comes next.
    let after = st.event().await;
    assert_eq!(after.event, "apps-changed");
    let n = note(&s, &me, 9999);
    loop {
        let g = st.event().await;
        if g.seq() == n {
            break;
        }
    }
}

#[tokio::test]
async fn every_stream_ends_when_the_process_stops() {
    let s = server();
    let me = sign_in(&s, "visionary", "napkin").await;
    let mut a = Stream::open(&s, &me, None).await;
    let mut b = Stream::open(&s, &me, None).await;
    a.until_hello().await;
    b.until_hello().await;
    // As main stops the process: shutdown begins (the streams end), then the hooks run.
    s.ctx.begin_shutdown();
    s.ctx.run_shutdown_hooks();
    for st in [&mut a, &mut b] {
        loop {
            match st.next(Duration::from_secs(5)).await {
                Next::End => break,
                Next::Quiet => panic!("the stream outlived the shutdown"),
                Next::Event(_) => {}
            }
        }
    }
    // One opened after the stop ends at once too.
    let mut late = Stream::open(&s, &me, None).await;
    loop {
        match late.next(Duration::from_secs(5)).await {
            Next::End => break,
            Next::Quiet => panic!("a stream opened after the stop stayed open"),
            Next::Event(_) => {}
        }
    }
}

// ── The push sink ───────────────────────────────────────────────────────────

/// Every event `rx` gets within `wait`.
async fn drain(
    rx: &mut tokio::sync::broadcast::Receiver<napkin_web::events::ServerEvent>,
    wait: Duration,
) -> Vec<napkin_web::events::ServerEvent> {
    let mut out = Vec::new();
    while let Ok(Ok(e)) = tokio::time::timeout(wait, rx.recv()).await {
        out.push(e);
    }
    out
}

#[tokio::test]
async fn the_sink_merges_a_burst_of_documents_into_one_event() {
    let bus = EventBus::with_boot("b00t");
    let t = TenantId::mint();
    let sink = PushSink::new(bus.clone());
    sink.register_gen(t.as_str(), std::sync::Arc::new(|| 42));
    let mut rx = bus.subscribe(&t);
    sink.send(t.as_str(), CatalogChange::Docs(vec!["doc-b".into()]));
    sink.send(
        t.as_str(),
        CatalogChange::Docs(vec!["doc-a".into(), "doc-b".into()]),
    );
    sink.send(t.as_str(), CatalogChange::Apps);
    sink.send(t.as_str(), CatalogChange::Clients);
    sink.send(t.as_str(), CatalogChange::Docs(vec!["doc-c".into()]));
    let got = drain(&mut rx, Duration::from_millis(700)).await;
    let names: Vec<&str> = got.iter().map(|e| e.name.as_str()).collect();
    assert_eq!(
        names,
        vec!["clan-library-changed", "apps-changed", "clients-changed"]
    );
    let lib = &got[0];
    assert_eq!(lib.data["docs"], json!(["doc-a", "doc-b", "doc-c"]));
    assert_eq!(lib.data["gen"], 42);
    assert_eq!(lib.data["seq"], lib.seq, "seq is the event's own number");
    // A later change is a later event.
    sink.send(t.as_str(), CatalogChange::Docs(vec!["doc-d".into()]));
    let got = drain(&mut rx, Duration::from_millis(700)).await;
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].data["docs"], json!(["doc-d"]));
}

#[tokio::test]
async fn the_sink_sends_a_brand_kit_at_once_and_holds_it_apart() {
    let bus = EventBus::with_boot("b00t");
    let t = TenantId::mint();
    let sink = PushSink::new(bus.clone());
    let mut rx = bus.subscribe(&t);
    let at = std::time::Instant::now();
    sink.send(
        t.as_str(),
        CatalogChange::Brand {
            client: None,
            document_id: "bc-1".into(),
            kit_version: "3".into(),
        },
    );
    let e = tokio::time::timeout(Duration::from_secs(2), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert!(at.elapsed() < Duration::from_millis(200), "not debounced");
    assert_eq!(e.name, "clan-brand-changed");
    assert_eq!(
        e.data,
        json!({ "client": null, "document_id": "bc-1", "kit_version": "3" })
    );
    // A tenant that is not one of ours is dropped, not panicked on.
    sink.send("not-a-tenant", CatalogChange::Docs(vec!["doc-x".into()]));
    assert!(drain(&mut rx, Duration::from_millis(500)).await.is_empty());
}

// ── Through the real write path (catalog flag on) ───────────────────────────

fn root() -> std::path::PathBuf {
    std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// A server with the catalog on whose seed also holds the Brand Clan app.
fn brand_server_with_catalog() -> Server {
    let dir = tempfile::tempdir().unwrap();
    let napkin = dir.path().join("data").join(".napkin");
    std::fs::create_dir_all(&napkin).unwrap();
    std::fs::write(napkin.join("flags.json"), r#"{"catalog":true}"#).unwrap();
    let seed = dir.path().join("seed");
    std::fs::create_dir_all(&seed).unwrap();
    let schema =
        std::fs::read_to_string(root().join("app/templates/brand-clan/schema.json")).unwrap();
    let base = clan_sdk::create(CreateOptions {
        title: "Brand Clan".into(),
        brief: "test".into(),
        document_type: None,
        no_render: false,
        schema: Some(schema),
    })
    .unwrap();
    let app = clan_sdk::make_template(
        &ClanFile::from_bytes(base).unwrap(),
        AppInfo {
            home: None,
            name: "Brand Clan".into(),
            app_id: "ie.napkin.brand".into(),
            version: "1.0.0".into(),
            icon: None,
            entry: "human/index.html".into(),
            schema: None,
            prompt_templates: vec![],
            data_seed: None,
            spinoff: None,
            attach: None,
        },
        MakeTemplateOptions::default(),
    )
    .unwrap();
    std::fs::write(seed.join("brand.app.clan"), app).unwrap();
    server_in(dir, None)
}

fn bible() -> Value {
    let mut v: Value = serde_json::from_str(
        &std::fs::read_to_string(
            root().join("docs/contracts/examples/brand-clan/data.zero-v2.json"),
        )
        .unwrap(),
    )
    .unwrap();
    v.as_object_mut().unwrap().remove("kit");
    v
}

fn ok(r: &Reply) -> Value {
    assert!(
        r.status.is_success(),
        "{} {}",
        r.status,
        String::from_utf8_lossy(&r.body)
    );
    r.json()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_write_through_the_store_reaches_an_open_stream_as_one_library_change() {
    let s = brand_server_with_catalog();
    let me = sign_in(&s, "visionary", "napkin").await;
    // The first request made the catalog, with the push sink in it.
    let mut st = Stream::open(&s, &me, None).await;
    st.until_hello().await;
    let doc = instance(&s, &me, "ie.napkin.brief-maker", "Pushed");
    let renamed = me
        .json(
            &s,
            "POST",
            &format!("/d/{doc}/title"),
            json!({"title": "Pushed again"}),
        )
        .await;
    ok(&renamed);
    let mut seen = Vec::new();
    let got = loop {
        let g = st.event().await;
        if g.event == "clan-library-changed" {
            break g;
        }
        seen.push(g.event);
    };
    assert!(got.id.is_some());
    let data = got.json();
    assert_eq!(data["docs"], json!([doc]), "both writes, one event: {data}");
    assert_eq!(data["seq"], got.seq());
    assert!(
        data["gen"].as_u64().unwrap() > 0,
        "gen is the catalog's: {data}"
    );
    // Nothing else comes for those two writes.
    match st.next(Duration::from_millis(600)).await {
        Next::Event(g) => assert_ne!(g.event, "clan-library-changed", "{g:?}"),
        Next::End => panic!("the stream ended"),
        Next::Quiet => {}
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_publish_pushes_the_brand_kit_and_a_draft_does_not() {
    let s = brand_server_with_catalog();
    let me = sign_in(&s, "visionary", "napkin").await;
    assert!(s.ctx.flags.read().catalog);
    let mut rx = s.ctx.events.subscribe(&me.tenant);
    let client = ok(&me
        .json(&s, "POST", "/clients", json!({"name": "Tidewell"}))
        .await)["id"]
        .as_str()
        .unwrap()
        .to_string();
    let made = me
        .json(
            &s,
            "POST",
            &format!("/clients/{client}/brand-clans"),
            json!({"name": "Zero", "candidate": bible(), "from": {"kind": "build"}}),
        )
        .await;
    assert_eq!(made.status, StatusCode::CREATED);
    let made = made.json();
    let path = made["path"].as_str().unwrap().to_string();
    let document_id = made["document_id"].as_str().unwrap().to_string();
    let first = drain(&mut rx, Duration::from_millis(800)).await;
    assert!(
        first.iter().any(|e| e.name == "clan-library-changed"
            && e.data["docs"]
                .as_array()
                .unwrap()
                .iter()
                .any(|d| d == &json!(path))),
        "the new Brand Clan is a library change: {first:?}"
    );
    assert!(
        first.iter().any(|e| e.name == "clients-changed"),
        "the registry was written: {first:?}"
    );

    // A draft is a write that leaves the kit where it was.
    let mut cand = bible();
    cand["voice"]["tone"] = json!("Dry.");
    ok(&me
        .json(
            &s,
            "PUT",
            &format!("/brand-clans/{path}/draft"),
            json!({"candidate": cand}),
        )
        .await);
    let drafted = drain(&mut rx, Duration::from_millis(800)).await;
    assert!(
        drafted.iter().all(|e| e.name != "clan-brand-changed"),
        "no kit moved: {drafted:?}"
    );
    assert!(drafted.iter().any(|e| e.name == "clan-library-changed"));

    let p = ok(&me
        .json(
            &s,
            "POST",
            &format!("/brand-clans/{path}/publish"),
            json!({"expect_version": 1}),
        )
        .await);
    assert_eq!(p["version"], 2);
    let published = drain(&mut rx, Duration::from_millis(800)).await;
    let brand: Vec<_> = published
        .iter()
        .filter(|e| e.name == "clan-brand-changed")
        .collect();
    assert_eq!(brand.len(), 1, "{published:?}");
    assert_eq!(
        brand[0].data,
        json!({ "client": client, "document_id": document_id, "kit_version": "2" })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn with_the_catalog_on_hello_says_push() {
    let s = brand_server_with_catalog();
    let me = sign_in(&s, "visionary", "napkin").await;
    let mut st = Stream::open(&s, &me, None).await;
    let hello = st.until_hello().await.pop().unwrap();
    assert_eq!(hello.json(), json!({ "push": true }));
    assert!(hello.id.is_some());
}

async fn hello_says(st: &mut Stream, push: bool) {
    loop {
        let g = st.event().await;
        if g.event == "hello" {
            assert_eq!(g.json(), json!({ "push": push }));
            assert!(g.id.is_none(), "a re-hello keeps the tab's last id");
            return;
        }
    }
}

#[tokio::test]
async fn a_flag_flip_is_said_again_to_every_open_stream_and_never_replayed() {
    let s = server();
    let admin = sign_in(&s, "engineer", "napkin").await;
    let pia = sign_in(&s, "planner", "javelin").await;
    let mut a = Stream::open(&s, &admin, None).await;
    let mut b = Stream::open(&s, &pia, None).await;
    assert_eq!(a.until_hello().await.pop().unwrap().json()["push"], false);
    assert_eq!(b.until_hello().await.pop().unwrap().json()["push"], false);

    let put = |body: Value| {
        let s = &s;
        let admin = &admin;
        async move {
            let r = send(
                s,
                Request::put("/api/admin/flags")
                    .header(header::COOKIE, &admin.cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await;
            assert_eq!(r.status, StatusCode::OK);
        }
    };
    put(json!({ "catalog": true })).await;
    hello_says(&mut a, true).await;
    hello_says(&mut b, true).await;
    // Setting it to what it is already says nothing.
    put(json!({ "catalog": true, "gen_etag": true })).await;
    assert!(matches!(
        a.next(Duration::from_millis(300)).await,
        Next::Quiet
    ));
    put(json!({})).await;
    hello_says(&mut a, false).await;
    hello_says(&mut b, false).await;

    // Not kept: a reconnect is replayed no hello, and its own says the flag now.
    let mut c = Stream::open(&s, &pia, Some(&s.ctx.events.id_of(0))).await;
    let opening = c.until_hello().await;
    assert_eq!(opening.len(), 1);
    assert_eq!(opening[0].json(), json!({ "push": false }));
}

#[tokio::test]
async fn a_reconnect_is_never_replayed_a_request_to_a_live_shell() {
    let s = server();
    let me = sign_in(&s, "visionary", "napkin").await;
    let mut st = Stream::open(&s, &me, None).await;
    let start = s.ctx.events.id_of(st.until_hello().await[0].seq());
    let bus = &s.ctx.events;
    let t = &me.tenant;
    let a = bus.publish_raw(t, "apps-changed", json!({}));
    let open = bus.publish_raw(t, "clan-open-document", json!({ "path": "doc-x" }));
    let save = bus.publish_raw(t, "clan-request-save", json!({}));
    let lib = bus.publish_raw(t, "clan-library-changed", json!({ "docs": ["doc-x"] }));
    // A live tab hears every one, each with an id.
    let mut heard = Vec::new();
    for _ in 0..4 {
        heard.push(st.event().await.seq());
    }
    assert_eq!(heard, vec![a, open, save, lib]);
    // A reconnect is replayed the refresh signals only, and no resync.
    let mut again = Stream::open(&s, &me, Some(&start)).await;
    let opening = again.until_hello().await;
    let names: Vec<&str> = opening.iter().map(|g| g.event.as_str()).collect();
    assert_eq!(names, vec!["apps-changed", "clan-library-changed", "hello"]);
    // Requests passing the ring's size are no loss: nothing to resync.
    for _ in 0..RING + 10 {
        bus.publish_raw(t, "clan-open-document", json!({ "path": "doc-y" }));
    }
    let mut later = Stream::open(&s, &me, Some(&bus.id_of(lib))).await;
    let opening = later.until_hello().await;
    assert_eq!(opening.len(), 1, "{opening:?}");
}

// Review 2026-12-08: a job's run (working, needs input, failed) is in the
// listing but came from the in-memory tracker, which told nobody.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_run_that_moves_is_pushed_as_a_library_change_only_with_push_on() {
    for on in [true, false] {
        let s = if on {
            brand_server_with_catalog()
        } else {
            server()
        };
        let me = sign_in(&s, "visionary", "napkin").await;
        let doc = instance(&s, &me, "ie.napkin.brief-maker", "Running");
        let mut st = Stream::open(&s, &me, None).await;
        st.until_hello().await;
        // Let the creation's own library change go by.
        while let Next::Event(_) = st.next(Duration::from_millis(600)).await {}
        let runs = s.ctx.workspace(&me.tenant).library.runs();
        let id = napkin_host::DocId::new(&doc);
        runs.record(&id, &json!({ "job": { "id": "j1", "state": "running" } }));
        runs.record(
            &id,
            &json!({ "job": { "id": "j1", "state": "needs_input" } }),
        );
        match st.next(Duration::from_millis(900)).await {
            Next::Event(g) if on => {
                assert_eq!(g.event, "clan-library-changed");
                assert_eq!(g.json()["docs"], json!([doc]), "both moves, one event");
            }
            Next::Quiet if !on => {}
            Next::Event(g) => panic!("push is off, yet {g:?}"),
            Next::Quiet => panic!("the run change was not pushed"),
            Next::End => panic!("the stream ended"),
        }
    }
}

/// UAT G5 (M-G5-1): one tenant's stream carries every person's events, so a
/// title change names its document. A bare string was taken by every open tab
/// as its own document's title.
#[test]
fn a_title_change_names_its_document() {
    let bus = EventBus::with_boot("b00t");
    let t = TenantId::mint();
    let mut rx = bus.subscribe(&t);
    bus.publish_for_doc(
        &t,
        &napkin_host::HostEvent::TitleChanged("Invitation to tender".into()),
        "doc-tender",
    );
    let got = rx.try_recv().unwrap();
    assert_eq!(got.name, "clan-title-changed");
    assert_eq!(
        got.data,
        json!({ "title": "Invitation to tender", "path": "doc-tender" })
    );
    // Any other event goes as it always did.
    bus.publish_for_doc(
        &t,
        &napkin_host::HostEvent::DataChanged(json!({ "path": "doc-a" })),
        "doc-a",
    );
    assert_eq!(rx.try_recv().unwrap().data, json!({ "path": "doc-a" }));
}
