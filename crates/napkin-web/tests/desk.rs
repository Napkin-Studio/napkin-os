// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `GET /api/t/{tenant}/desk?paths=…` (features/catalog-push §6): what the
//! desk and the tool pages read of many documents, in one call, with no frame
//! opened. It must say everything the shell reads today through
//! `Host.docOps` (a frame token, `/decisions`, `/upstream`, `entry/data`),
//! with the catalog off and on.

mod support;

use axum::http::StatusCode;
use clan_sdk::{ClanBuilder, ClanFile};
use napkin_host::DocId;
use serde_json::{json, Value};
use support::server::*;

const RESEARCH: &str = "ie.napkin.campaign-research";

fn set_data(s: &Server, p: &Person, doc: &str, data: &str) {
    let id = DocId::new(doc);
    let ws = s.ctx.workspace(&p.tenant);
    let clan = ClanFile::from_bytes(ws.store.read(&id).unwrap()).unwrap();
    let mut b = ClanBuilder::new(clan.manifest().clone());
    for (path, bytes) in clan.read_all_entries().unwrap() {
        if path != clan_sdk::MANIFEST_PATH && path != "shared/data.yaml" {
            b.add_entry(path, bytes);
        }
    }
    b.add_entry("shared/data.yaml", data.as_bytes().to_vec());
    let base = ws.store.version(&id).unwrap();
    ws.store
        .apply(&napkin_host::Change::replace(id, base, b.build().unwrap()))
        .unwrap();
}

const DATA: &str = "\
selection:
  lenses_run:
    - { lens: consumer, market: IE }
    - { lens: consumer, market: GB }
    - { lens: media, market: IE }
  lenses_skipped:
    - { lens: rhythm, market: IE }
board:
  ideas:
    a: { state: live }
    b: { state: aside }
    c: {}
  themes:
    t1: {}
greenlit: [x, y]
";

/// A Research document with data and one decision a person made.
async fn a_document(s: &Server, p: &Person, title: &str) -> (String, String) {
    let doc = instance(s, p, RESEARCH, title);
    set_data(s, p, &doc, DATA);
    let opened = p.get(s, &format!("/d/{doc}")).await;
    assert_eq!(opened.status, StatusCode::OK);
    let token = opened.json()["token"].as_str().unwrap().to_string();
    let r = send(
        s,
        axum::http::Request::post(format!("/s/{token}/patch-data"))
            .header("content-type", "application/json")
            .body(axum::body::Body::from(
                json!({"patch": {"note": "kept"}, "agent": "human", "rationale": "because"})
                    .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(
        r.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&r.body)
    );
    (doc, token)
}

async fn frame(s: &Server, token: &str, route: &str) -> Value {
    let r = send(
        s,
        axum::http::Request::get(format!("/s/{token}/{route}"))
            .body(axum::body::Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{route}");
    r.json()
}

async fn desk(s: &Server, p: &Person, paths: &[&str]) -> Reply {
    p.get(s, &format!("/desk?paths={}", paths.join(","))).await
}

/// Everything the desk answer says is what the frame routes say.
async fn says_what_the_frame_says(s: &Server, me: &Person, doc: &str, token: &str) {
    let r = desk(s, me, &[doc]).await;
    assert_eq!(r.status, StatusCode::OK);
    let all = r.json();
    let d = &all["docs"][doc];
    assert!(d.get("error").is_none(), "{d}");
    assert!(
        !all.to_string().contains(token),
        "no frame token in the answer"
    );
    let view = frame(s, token, "decisions").await;
    let up = frame(s, token, "upstream").await;
    let decisions = view["decisions"].as_array().unwrap();
    assert_eq!(d["path"], doc);
    assert_eq!(d["version"], view["version"]);
    assert_eq!(d["decisions"], decisions.len());
    assert!(!decisions.is_empty());
    let newest = decisions.iter().find(|b| b["superseded"] != true).unwrap();
    // The frame marks the viewer ("You"); the desk names the actor and leaves `you` to the shell.
    assert_eq!(d["editor"]["at"], newest["decision"]["timestamp"]);
    assert_eq!(d["editor"]["kind"], newest["who"]["kind"]);
    assert_eq!(d["editor"]["id"], newest["who"]["id"]);
    assert_eq!(d["editor"]["actor"], "human:visionary@napkin");
    assert_eq!(newest["who"]["you"], true);
    assert_eq!(d["canLock"], view["lock"]["can_lock"]);
    assert_eq!(d["locked"], view["lock"]["locked"]);
    let blockers: Vec<&Value> = view["attention"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|a| a["blocks_lock"] == true)
        .collect();
    assert_eq!(d["calls"].as_array().unwrap().len(), blockers.len());
    assert!(d["thin"].is_array());
    // Nothing upstream: null, as the frame's /upstream has no changed parent.
    assert!(up["upstream"].as_array().unwrap().is_empty());
    assert_eq!(d["upstreamChanged"], Value::Null);
    // The data counts the tool pages read from `entry/data`.
    assert_eq!(
        d["lenses"],
        json!({ "run": ["consumer", "media"], "skipped": ["rhythm"] })
    );
    assert_eq!(
        d["board"],
        json!({ "cards": 2, "themes": 1, "greenlit": 2 })
    );
    assert_eq!(d["dataBlank"], false);
    let opened = me.get(s, &format!("/d/{doc}")).await.json();
    assert_eq!(d["fileCount"], opened["manifest"]["file_count"]);
}

#[tokio::test]
async fn the_desk_says_what_the_frame_routes_say_with_the_catalog_off() {
    let s = server();
    let me = sign_in(&s, "visionary", "napkin").await;
    assert!(!s.ctx.flags.read().catalog);
    let (doc, token) = a_document(&s, &me, "Desk").await;
    says_what_the_frame_says(&s, &me, &doc, &token).await;
}

fn catalog_server() -> Server {
    let dir = tempfile::tempdir().unwrap();
    let napkin = dir.path().join("data").join(".napkin");
    std::fs::create_dir_all(&napkin).unwrap();
    std::fs::write(napkin.join("flags.json"), r#"{"catalog":true}"#).unwrap();
    server_in(dir, None)
}

async fn ready(s: &Server, p: &Person) {
    for _ in 0..200 {
        let ws = s.ctx.workspace(&p.tenant);
        if ws.store.catalog().is_some_and(|c| c.ready()) {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    panic!("the catalog never became ready");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn with_the_catalog_on_a_second_call_reads_no_document_bytes() {
    let s = catalog_server();
    let me = sign_in(&s, "visionary", "napkin").await;
    let (doc, token) = a_document(&s, &me, "Desk").await;
    let other = instance(&s, &me, RESEARCH, "Untouched");
    ready(&s, &me).await;
    says_what_the_frame_says(&s, &me, &doc, &token).await;

    let first = desk(&s, &me, &[&doc, &other]).await.json();
    let ts = s.ctx.workspace(&me.tenant).tenant_store.clone().unwrap();
    let before = ts.document_bytes_read();
    let again = desk(&s, &me, &[&doc, &other]).await.json();
    assert_eq!(
        ts.document_bytes_read(),
        before,
        "kept answers and the catalog's versions: nothing read"
    );
    assert_eq!(first, again);

    // A write moves the version: the next call says so.
    set_data(&s, &me, &other, "greenlit: [a]\n");
    let after = desk(&s, &me, &[&other]).await.json();
    assert_eq!(after["docs"][&other]["board"]["greenlit"], 1);
    assert_ne!(
        after["docs"][&other]["version"],
        first["docs"][&other]["version"]
    );
}

#[tokio::test]
async fn paths_it_cannot_answer_are_named_and_too_many_are_refused() {
    let s = server();
    let me = sign_in(&s, "visionary", "napkin").await;
    let doc = instance(&s, &me, RESEARCH, "Blank");
    let r = desk(&s, &me, &[&doc, "doc-nothing-here", "..%2Fescape", &doc]).await;
    assert_eq!(r.status, StatusCode::OK);
    let v = r.json();
    let docs = v["docs"].as_object().unwrap();
    assert_eq!(docs.len(), 3, "each distinct path once: {v}");
    assert!(docs["doc-nothing-here"]["error"].is_string());
    assert!(docs["../escape"]["error"].is_string());
    // A document nobody has written into yet: no editor, nothing to call.
    let d = &docs[&doc];
    assert_eq!(d["editor"], Value::Null, "{d}");
    assert_eq!(d["calls"], json!([]));
    assert_eq!(d["decisions"], 0);
    assert_eq!(d["lenses"], json!({ "run": [], "skipped": [] }));

    assert_eq!(desk(&s, &me, &[]).await.json(), json!({ "docs": {} }));
    let many: Vec<String> = (0..201).map(|i| format!("doc-{i}")).collect();
    let refs: Vec<&str> = many.iter().map(String::as_str).collect();
    assert_eq!(desk(&s, &me, &refs).await.status, StatusCode::BAD_REQUEST);
    assert_eq!(desk(&s, &me, &refs[..200]).await.status, StatusCode::OK);
}

#[tokio::test]
async fn another_agency_cannot_read_the_desk() {
    let s = server();
    let me = sign_in(&s, "visionary", "napkin").await;
    let pia = sign_in(&s, "planner", "javelin").await;
    let doc = instance(&s, &me, RESEARCH, "Ours");
    let r = call(
        &s,
        Some(&pia),
        &me.tenant,
        "GET",
        &format!("/desk?paths={doc}"),
        &[],
        vec![],
    )
    .await;
    assert!(r.status.is_client_error(), "{}", r.status);
    assert!(!String::from_utf8_lossy(&r.body).contains("Ours"));
    // Her own desk does not find it either.
    let v = desk(&s, &pia, &[&doc]).await.json();
    assert!(v["docs"][&doc]["error"].is_string());
}

// Review 2026-12-08: the desk read through the 32-entry session cache, so a
// desk of many documents evicted the sessions people had open (and their caches).
#[tokio::test]
async fn the_desk_leaves_the_open_sessions_alone() {
    let s = server();
    let me = sign_in(&s, "visionary", "napkin").await;
    let open = instance(&s, &me, RESEARCH, "Open");
    let ws = s.ctx.workspace(&me.tenant);
    ws.session(&DocId::new(&open)).unwrap().set_edit_mode(true);
    let others: Vec<String> = (0..40)
        .map(|i| instance(&s, &me, RESEARCH, &format!("Other {i}")))
        .collect();
    let refs: Vec<&str> = others.iter().map(String::as_str).collect();
    let r = desk(&s, &me, &refs).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.json()["docs"].as_object().unwrap().len(), 40);
    assert!(
        ws.session(&DocId::new(&open)).unwrap().edit_mode(),
        "the open document's session is still the one it was"
    );
}

/// The deriver works out a document's desk answer as it builds the card: after a write, the FIRST desk
/// call already reads no document bytes (UAT, 2026-12-09: misses loaded whole documents, 1-16 s a call).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn after_a_write_the_deriver_has_the_desk_answer_ready() {
    let s = catalog_server();
    let me = sign_in(&s, "visionary", "napkin").await;
    let (doc, _token) = a_document(&s, &me, "Warm").await;
    ready(&s, &me).await;
    let ts = s.ctx.workspace(&me.tenant).tenant_store.clone().unwrap();
    set_data(&s, &me, &doc, "greenlit: [a, b]\n");
    let version = napkin_host::PartStore::version(&*ts, &DocId::new(doc.as_str())).unwrap();
    // This write's card built at its new version, then one more finished item: the hook runs before the
    // deriver counts the item.
    let mut seen = None;
    for _ in 0..250 {
        let c = ts.catalog_store().unwrap();
        let built = c
            .catalog()
            .card(&doc)
            .is_some_and(|card| card.version == version.as_str() && card.rich_current().is_some());
        if built {
            seen = Some(c.derived());
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    let n = seen.expect("the card was never built at the new version");
    // The hook runs after the card is committed and before the item is counted: give that item up to 1 s
    // to be counted (it may already have been, when the count read above included it).
    let c = ts.catalog_store().unwrap();
    for _ in 0..50 {
        if c.derived() > n {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }

    let before = ts.document_bytes_read();
    let answer = desk(&s, &me, &[&doc]).await.json();
    assert_eq!(
        ts.document_bytes_read(),
        before,
        "the deriver had the answer waiting"
    );
    assert_eq!(answer["docs"][&doc]["board"]["greenlit"], 2);
}

/// The desk answers are kept beside the catalog on flush, for the code that made them only.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn desk_answers_are_kept_for_the_code_that_made_them_only() {
    let s = catalog_server();
    let me = sign_in(&s, "visionary", "napkin").await;
    let (doc, _token) = a_document(&s, &me, "Kept").await;
    ready(&s, &me).await;
    let _ = desk(&s, &me, &[&doc]).await;
    let ts = s.ctx.workspace(&me.tenant).tenant_store.clone().unwrap();
    assert!(ts.catalog_store().unwrap().flush());
    let file = ts.root().join(".napkin").join("desk.v1.json");
    let kept: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    assert!(kept["docs"]
        .as_array()
        .unwrap()
        .iter()
        .any(|d| d["path"] == doc.as_str()));

    let fresh = napkin_web::desk::DeskMemo::default();
    assert_eq!(kept["facts"], napkin_web::desk::facts_stamp());
    assert!(fresh.load(&me.tenant, ts.root()), "same code: taken back");
    let mut other = kept.clone();
    other["facts"] = json!("other-code");
    std::fs::write(&file, serde_json::to_vec(&other).unwrap()).unwrap();
    assert!(
        !napkin_web::desk::DeskMemo::default().load(&me.tenant, ts.root()),
        "answers made by other code are not trusted"
    );
}

/// The pass that re-derives every document (a new build's desk answers) waits until the catalog has been
/// ready for a while: a deploy's cold first minutes are left to the boot and the first requests (UAT,
/// 2026-12-09: run beside a cold /library scan, one job ran 145 s and readiness failed).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_warm_pass_waits_until_the_catalog_has_settled() {
    let s = catalog_server();
    let me = sign_in(&s, "visionary", "napkin").await;
    let (_doc, _token) = a_document(&s, &me, "Settle").await;
    ready(&s, &me).await;
    let ts = s.ctx.workspace(&me.tenant).tenant_store.clone().unwrap();
    let c = ts.catalog_store().unwrap().clone();
    // Let what the boot and the writes queued finish.
    let mut last = c.derived();
    loop {
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        let now = c.derived();
        if now == last {
            break;
        }
        last = now;
    }

    c.requeue_all();
    c.tick();
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!(c.derived(), last, "not in the first minutes after ready");

    c.backdate_ready(napkin_web::catalog_store::WARM_AFTER_READY_MS);
    c.tick();
    for _ in 0..250 {
        if c.derived() > last {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    panic!("the warm pass never ran once it was due");
}
