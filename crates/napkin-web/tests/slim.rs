// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Slim steps 1 and 2, the write side (features/slim-raw-copy, decided
//! 2026-12-08): with `slim_page` or `slim_summary` on, the tenant store keeps
//! a Brief, Research, Ideation or Deck document slim (its page a link into the
//! file store, its projection kept as its stamp). With both off it stores
//! what it is given, as develop does. Production documents and templates are
//! never slimmed. The admin backfill slims what is already stored, and its
//! undo puts it back whole.

use std::sync::Arc;

use axum::body::{Body, Bytes};
use axum::http::{header, Request, StatusCode};
use axum::Router;
use clan_sdk::{
    create, make_template, AppInfo, ClanBuilder, ClanFile, CreateOptions, Decision,
    MakeTemplateOptions,
};
use http_body_util::BodyExt;
use napkin_host::ops::assemble::{assemble, Members};
use napkin_host::view::{self, SLIM_APPS};
use napkin_host::{
    create_instance, install_app, BlobStore, Change, DocId, DocStore, Library, NoConfig, PartStore,
    Version,
};
use napkin_web::flags::Flags;
use napkin_web::slim_admin::{run, Pass};
use napkin_web::state::{AppCtx, Workspace};
use napkin_web::store::TenantStore;
use napkin_web::tenant::TenantId;
use parking_lot::RwLock;
use serde_json::{json, Value};
use tower::ServiceExt;

const BRIEF: &str = "ie.napkin.brief-maker";
const PRODUCTION: &str = "ie.napkin.production";
const PAGE: &str = "human/index.html";
const DATA: &str = "shared/data.yaml";
const NOW: &str = "2026-12-09T10:00:00Z";
/// Brief Maker's schema: its projection must hold `built_from`, `pins` and
/// `findings`, and nothing else.
const SCHEMA: &str = include_str!("../../../app/templates/brief-maker/schema.json");

// ── Fixtures ─────────────────────────────────────────────────────────────────

/// An installed app with Brief Maker's schema and a page of its own.
fn template(app_id: &str, name: &str) -> Vec<u8> {
    let base = create(CreateOptions {
        title: name.into(),
        brief: "fixture".into(),
        document_type: None,
        no_render: false,
        schema: Some(SCHEMA.into()),
    })
    .unwrap();
    let clan = ClanFile::from_bytes(base).unwrap();
    let mut b = ClanBuilder::new(clan.manifest().clone());
    b.carry(&clan, |p| p != PAGE).unwrap();
    b.add_entry(
        PAGE,
        format!(
            "<!doctype html><html><head><title>t</title></head>\
             <body><h1>{name}</h1><p data-bind=\"projection\"></p></body></html>"
        )
        .into_bytes(),
    );
    let with_view = ClanFile::from_bytes(b.build().unwrap()).unwrap();
    make_template(
        &with_view,
        AppInfo {
            home: None,
            name: name.into(),
            app_id: app_id.into(),
            version: "1.0.0".into(),
            icon: None,
            entry: PAGE.into(),
            schema: Some("agent/output-schema.json".into()),
            prompt_templates: vec![],
            data_seed: None,
            spinoff: None,
            attach: None,
        },
        MakeTemplateOptions::default(),
    )
    .unwrap()
}

fn yaml(v: Value) -> serde_yaml::Value {
    serde_yaml::to_value(v).unwrap()
}

fn members() -> Members {
    Members {
        facts: vec![yaml(json!({
            "id": "f_01JA0B1A2B", "entity": "brand/lunasa", "key": "awareness.prompted",
            "value": 0.41, "unit": "proportion", "as_of": "2026-06-30",
            "retrieved_at": "2026-09-12", "sources": ["src_4f2a"], "confidence": "high",
            "licence": "client-confidential", "status": "active", "version": 2,
            "supersedes": null, "origin": "fact://brand/lunasa/awareness.prompted@2",
            "decision": "d_01JA0D02EXT", "pinned_at": "2026-09-21T09:00:04Z",
            "pin_reason": "cited in the problem", "layer": "brand", "market": "IE",
            "method": "measurement",
        }))],
        findings: vec![yaml(json!({
            "id": "fi_01JA0C1A2B", "statement": "Prompted awareness is high",
            "status": "verified", "confidence": "high", "cites": ["f_01JA0B1A2B"],
        }))],
        sources: vec![],
        edits: vec![],
    }
}

/// Both apps installed in `store`.
fn install(store: &dyn DocStore) {
    install_app(store, template(BRIEF, "Brief Maker")).unwrap();
    install_app(store, template(PRODUCTION, "Production")).unwrap();
}

/// A whole document of `app`, with members and the projection built from
/// them, as every save makes it: (its id, the bytes a save hands the store).
/// Created while the store keeps everything whole, so the bytes are the
/// document as develop stores it.
fn whole_doc(store: &dyn DocStore, app: &str) -> (DocId, Vec<u8>) {
    let id = create_instance(store, app, Some("Acme".into())).unwrap();
    let stored = store.read(&id).unwrap();
    let clan = ClanFile::from_bytes(stored.clone()).unwrap();
    assert!(clan.has_entry(PAGE), "the fixture is made whole");
    let data: Value = serde_yaml::from_slice(&clan.read_entry(DATA).unwrap()).unwrap();
    let bytes = assemble(
        &clan,
        data,
        members(),
        vec![Decision::new("tester", "pinned", "the rationale", NOW)],
        "members",
        NOW,
        true,
    )
    .unwrap();
    store
        .apply(&Change::replace(
            id.clone(),
            Version::of_archive(&stored),
            bytes.clone(),
        ))
        .unwrap();
    (id, bytes)
}

fn flags(page: bool, summary: bool) -> Arc<RwLock<Flags>> {
    Arc::new(RwLock::new(Flags {
        slim_page: page,
        slim_summary: summary,
        ..Flags::default()
    }))
}

fn set(flags: &RwLock<Flags>, page: bool, summary: bool) {
    let mut f = flags.write();
    f.slim_page = page;
    f.slim_summary = summary;
}

/// A tenant store on disk with both apps installed, and the flags it reads.
struct Tenant {
    _dir: tempfile::TempDir,
    store: TenantStore,
    flags: Arc<RwLock<Flags>>,
}

fn tenant(page: bool, summary: bool) -> Tenant {
    let dir = tempfile::tempdir().unwrap();
    let flags = flags(page, summary);
    let store = TenantStore::new(dir.path().join("t")).with_flags(flags.clone());
    install(&store);
    Tenant {
        _dir: dir,
        store,
        flags,
    }
}

fn clan(bytes: &[u8]) -> ClanFile {
    ClanFile::from_bytes(bytes.to_vec()).unwrap()
}

fn data_of(bytes: &[u8]) -> Value {
    serde_yaml::from_slice(&clan(bytes).read_entry(DATA).unwrap()).unwrap()
}

fn page_of(bytes: &[u8]) -> Vec<u8> {
    clan(bytes).read_entry(PAGE).unwrap()
}

fn stamp_of(whole: &[u8]) -> Value {
    let full = data_of(whole)["projection"].clone();
    json!({ "built_from": full["built_from"], "pins": {}, "findings": {} })
}

/// No file row of `bytes` is a link, and the page is embedded.
fn assert_whole(bytes: &[u8]) {
    let c = clan(bytes);
    assert!(c.has_entry(PAGE));
    assert!(
        c.manifest().files.iter().all(|f| !f.linked),
        "{:?}",
        c.manifest().files
    );
}

/// The page of `stored` is a link to the bytes of `whole`'s, held in `blobs`.
fn assert_page_linked(stored: &[u8], whole: &[u8], blobs: &dyn BlobStore) {
    let c = clan(stored);
    assert!(!c.has_entry(PAGE));
    let row = c.manifest().file_by_path(PAGE).unwrap();
    assert!(row.linked);
    let page = page_of(whole);
    let sha = row.sha256.as_deref().unwrap();
    assert_eq!(sha, clan_sdk::hash::sha256_prefixed(&page));
    assert_eq!(blobs.get(sha).unwrap(), page);
}

// ── The save path ────────────────────────────────────────────────────────────

#[test]
fn with_the_flags_off_a_document_is_stored_as_given() {
    let t = tenant(false, false);
    let (id, given) = whole_doc(&t.store, BRIEF);
    assert_eq!(t.store.read(&id).unwrap(), given);
    assert_eq!(t.store.version(&id).unwrap(), Version::of_archive(&given));
    assert_eq!(t.store.prepare(&id, given.clone()).unwrap(), given);
    assert!(
        t.store.list().is_empty(),
        "no file was put in the file store"
    );
}

#[test]
fn with_both_flags_on_a_save_stores_the_slim_form() {
    let t = tenant(false, false);
    let (id, given) = whole_doc(&t.store, BRIEF);
    set(&t.flags, true, true);

    // The same document saved again, now that the flags are on.
    let (version, kept) = t
        .store
        .apply_stored(&Change::replace(
            id.clone(),
            Version::of_archive(&given),
            given.clone(),
        ))
        .unwrap();
    let stored = t.store.read(&id).unwrap();
    assert_ne!(stored, given);
    assert!(stored.len() < given.len());
    // The version is of the bytes stored, and the session is handed them.
    assert_eq!(version, Version::of_archive(&stored));
    assert_eq!(t.store.version(&id).unwrap(), version);
    assert_eq!(kept.as_deref(), Some(&stored[..]));

    // Step 1: the page is a link, its bytes in the file store.
    assert_page_linked(&stored, &given, &t.store);
    // Step 2: the projection is kept as its stamp.
    assert_eq!(data_of(&stored)["projection"], stamp_of(&given));
    assert!(view::kept_slim(&clan(&stored)).unwrap());
    // Still a valid file.
    let report = clan_sdk::validate(&clan(&stored));
    assert!(report.structural.is_empty(), "{:?}", report.structural);
}

#[test]
fn each_flag_slims_its_own_part() {
    let t = tenant(false, false);
    let (page_doc, page_given) = whole_doc(&t.store, BRIEF);
    let (summary_doc, summary_given) = whole_doc(&t.store, BRIEF);

    set(&t.flags, true, false);
    t.store
        .apply(&Change::replace(
            page_doc.clone(),
            Version::of_archive(&page_given),
            page_given.clone(),
        ))
        .unwrap();
    let stored = t.store.read(&page_doc).unwrap();
    assert_page_linked(&stored, &page_given, &t.store);
    assert_eq!(
        data_of(&stored)["projection"],
        data_of(&page_given)["projection"]
    );

    set(&t.flags, false, true);
    t.store
        .apply(&Change::replace(
            summary_doc.clone(),
            Version::of_archive(&summary_given),
            summary_given.clone(),
        ))
        .unwrap();
    let stored = t.store.read(&summary_doc).unwrap();
    assert_eq!(page_of(&stored), page_of(&summary_given));
    assert_eq!(data_of(&stored)["projection"], stamp_of(&summary_given));
}

#[test]
fn production_documents_and_templates_are_stored_as_given() {
    // Production's stored bytes are its contract (V = sha256 = ETag).
    assert!(!SLIM_APPS.contains(&PRODUCTION));

    let t = tenant(true, true);
    for app in [BRIEF, PRODUCTION] {
        let template = t.store.read(&t.store.app_template(app)).unwrap();
        assert_whole(&template);
    }

    let id = create_instance(&t.store, PRODUCTION, Some("Acme".into())).unwrap();
    let stored = t.store.read(&id).unwrap();
    assert_whole(&stored);
    // Saved as given, byte for byte, with the flags on.
    let mut b = ClanBuilder::new(clan(&stored).manifest().clone());
    b.carry(&clan(&stored), |_| true).unwrap();
    b.add_entry("human/notes.txt", b"a note".to_vec());
    let given = b.build().unwrap();
    let v = t
        .store
        .apply(&Change::replace(
            id.clone(),
            Version::of_archive(&stored),
            given.clone(),
        ))
        .unwrap();
    assert_eq!(t.store.read(&id).unwrap(), given);
    assert_eq!(v, Version::of_archive(&given));
}

/// An open document saved twice through its session, with the flags on: the
/// session moves on to the stored (slim) bytes, so its second save is not
/// refused as "saved from somewhere else", and what leaves is whole.
#[test]
fn a_session_saves_a_slim_document_again_and_hands_it_out_whole() {
    let s = server();
    let ws = s.ctx.workspace(&s.tenant);
    install(&*ws.store);
    let (id, given) = whole_doc(&*ws.store, BRIEF);
    set(&s.ctx.flags, true, true);

    let session = ws.session(&id).unwrap();
    let who = s.tenant.ctx();
    for content in ["<p>one</p>", "<p>two</p>"] {
        let applied = session
            .save_patch_as(&who, "note", content)
            .unwrap_or_else(|e| panic!("{e:?}"));
        let stored = ws.store.read(&id).unwrap();
        assert_eq!(applied.version, Some(Version::of_archive(&stored)));
        assert!(view::kept_slim(&clan(&stored)).unwrap());
    }
    let blobs = ws.store.blobs().unwrap();
    assert_page_linked(&ws.store.read(&id).unwrap(), &given, blobs);

    // The download is the whole document.
    let raw = session.raw_bytes().unwrap();
    assert_whole(&raw);
    assert_eq!(page_of(&raw), page_of(&given));
    assert_eq!(data_of(&raw)["projection"], data_of(&given)["projection"]);
}

// ── The backfill ─────────────────────────────────────────────────────────────

struct Server {
    _dir: tempfile::TempDir,
    ctx: Arc<AppCtx>,
    tenant: TenantId,
    app: Router,
}

/// A service with accounts: `engineer@napkin` is a Napkin admin,
/// `visionary@napkin` is not.
fn server() -> Server {
    let dir = tempfile::tempdir().unwrap();
    let ctx = Arc::new(AppCtx::new(
        dir.path().join("data"),
        Arc::new(NoConfig),
        None,
        40,
    ));
    let roster = dir.path().join("accounts.tsv");
    std::fs::write(
        &roster,
        "visionary@napkin\tLaurance\nengineer@napkin\tEngineer\n",
    )
    .unwrap();
    let identity = napkin_web::tenant::Identity {
        mode: napkin_web::tenant::Mode::Accounts {
            provider: napkin_web::auth::Provider::Roster(
                napkin_web::auth::Roster::open(dir.path().join("_people"), &roster).unwrap(),
            ),
            sessions: napkin_web::auth::Sessions::new(&[9u8; 32]).unwrap(),
        },
        secure: false,
    };
    let app = napkin_web::router_with(ctx.clone(), None, Arc::new(identity));
    Server {
        _dir: dir,
        ctx,
        tenant: TenantId::of_agency("napkin"),
        app,
    }
}

/// A workspace holding a whole brief and a whole Production project, kept
/// while both flags were off: (the workspace, the brief and its bytes, the
/// project and its bytes).
/// A document and the bytes stored for it.
type Stored = (DocId, Vec<u8>);

fn stored_whole(s: &Server) -> (Arc<Workspace>, Stored, Stored) {
    let ws = s.ctx.workspace(&s.tenant);
    install(&*ws.store);
    let brief = whole_doc(&*ws.store, BRIEF);
    let project = whole_doc(&*ws.store, PRODUCTION);
    (ws, brief, project)
}

#[test]
fn a_dry_run_reports_and_writes_nothing() {
    let s = server();
    let (ws, (brief, brief_bytes), (project, project_bytes)) = stored_whole(&s);
    let blobs = ws.store.blobs().unwrap();
    let files = blobs.list().len();
    set(&s.ctx.flags, true, true);

    let r = run(
        &ws,
        Pass::Slim {
            page: true,
            summary: true,
        },
        true,
    );
    assert!(r.dry_run);
    assert!(r.failed.is_empty(), "{:?}", r.failed);
    assert_eq!(r.changed.len(), 1, "{:?}", r.changed);
    assert_eq!(r.changed[0].doc, brief.as_str());
    assert_eq!(r.changed[0].before, brief_bytes.len() as u64);
    assert!(r.changed[0].after < r.changed[0].before);
    assert!(r.unchanged >= 1, "the project is never slimmed");

    assert_eq!(ws.store.read(&brief).unwrap(), brief_bytes);
    assert_eq!(ws.store.read(&project).unwrap(), project_bytes);
    assert_eq!(blobs.list().len(), files, "a dry run puts no file");
}

#[test]
fn the_backfill_slims_and_the_undo_puts_back_whole() {
    let s = server();
    let (ws, (brief, brief_bytes), (project, project_bytes)) = stored_whole(&s);
    set(&s.ctx.flags, true, true);
    // A session opened before the backfill.
    ws.session(&brief).unwrap();

    let slim = Pass::Slim {
        page: true,
        summary: true,
    };
    let r = run(&ws, slim, false);
    assert!(r.failed.is_empty(), "{:?}", r.failed);
    assert_eq!(r.changed.len(), 1);
    let stored = ws.store.read(&brief).unwrap();
    assert_eq!(r.changed[0].after, stored.len() as u64);
    assert_page_linked(&stored, &brief_bytes, ws.store.blobs().unwrap());
    assert_eq!(data_of(&stored)["projection"], stamp_of(&brief_bytes));
    assert_eq!(ws.store.read(&project).unwrap(), project_bytes);

    // The cached session was dropped: the next one reads the slim form and
    // saves on top of it.
    let session = ws.session(&brief).unwrap();
    session
        .save_patch_as(&s.tenant.ctx(), "note", "<p>after</p>")
        .unwrap_or_else(|e| panic!("{e:?}"));

    // Run again: nothing left to slim.
    let again = run(&ws, slim, false);
    assert!(again.changed.is_empty(), "{:?}", again.changed);

    // The undo, with both flags off.
    set(&s.ctx.flags, false, false);
    let r = run(&ws, Pass::Undo, false);
    assert!(r.undo);
    assert!(r.failed.is_empty(), "{:?}", r.failed);
    assert_eq!(r.changed.len(), 1);
    let whole = ws.store.read(&brief).unwrap();
    assert_whole(&whole);
    assert!(!view::kept_slim(&clan(&whole)).unwrap());
    assert_eq!(page_of(&whole), page_of(&brief_bytes));
    assert_eq!(
        data_of(&whole)["projection"],
        data_of(&brief_bytes)["projection"]
    );
    assert!(
        clan(&whole).has_entry("human/patches.yaml"),
        "the save kept"
    );
    assert_eq!(ws.store.read(&project).unwrap(), project_bytes);

    // And again: nothing left to undo.
    assert!(run(&ws, Pass::Undo, false).changed.is_empty());
}

// ── The route ────────────────────────────────────────────────────────────────

struct Reply {
    status: StatusCode,
    body: Bytes,
}

impl Reply {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or_else(|e| {
            panic!(
                "JSON expected, got {:?}: {e}",
                String::from_utf8_lossy(&self.body)
            )
        })
    }
}

async fn send(s: &Server, req: Request<Body>) -> (StatusCode, axum::http::HeaderMap, Bytes) {
    let resp = s.app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let headers = resp.headers().clone();
    let body = resp.into_body().collect().await.unwrap().to_bytes();
    (status, headers, body)
}

async fn sign_in(s: &Server, username: &str) -> String {
    let (status, headers, _) = send(
        s,
        Request::builder()
            .method("POST")
            .uri("/api/auth/sign-in")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({ "username": username }).to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    headers
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .find(|v| v.starts_with("napkin_session="))
        .map(|v| v.split(';').next().unwrap().to_string())
        .unwrap()
}

async fn slim(s: &Server, cookie: &str, query: &str) -> Reply {
    let (status, _, body) = send(
        s,
        Request::builder()
            .method("POST")
            .uri(format!("/api/t/{}/slim{query}", s.tenant))
            .header(header::HOST, "studio.test")
            .header(header::COOKIE, cookie)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from("{}"))
            .unwrap(),
    )
    .await;
    Reply { status, body }
}

#[tokio::test]
async fn the_route_is_for_admins_and_follows_the_flags() {
    let s = server();
    let (ws, (brief, brief_bytes), _) = stored_whole(&s);
    let admin = sign_in(&s, "engineer@napkin").await;
    let person = sign_in(&s, "visionary@napkin").await;

    // With both flags off a save keeps documents whole: nothing to backfill.
    let r = slim(&s, &admin, "").await;
    assert_eq!(r.status, StatusCode::CONFLICT, "{:?}", r.body);

    set(&s.ctx.flags, true, true);
    let r = slim(&s, &person, "").await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    // With a flag on the next save would slim again: no undo.
    let r = slim(&s, &admin, "?undo=true").await;
    assert_eq!(r.status, StatusCode::CONFLICT);

    // A dry run is the default.
    let r = slim(&s, &admin, "").await;
    assert_eq!(r.status, StatusCode::OK, "{:?}", r.body);
    let v = r.json();
    assert_eq!(v["dry_run"], true);
    assert_eq!(v["changed"].as_array().unwrap().len(), 1);
    assert_eq!(v["bytes_before"], brief_bytes.len() as u64);
    assert_eq!(ws.store.read(&brief).unwrap(), brief_bytes);

    let r = slim(&s, &admin, "?dry_run=false").await;
    assert_eq!(r.status, StatusCode::OK, "{:?}", r.body);
    assert_eq!(r.json()["dry_run"], false);
    assert!(view::kept_slim(&clan(&ws.store.read(&brief).unwrap())).unwrap());

    set(&s.ctx.flags, false, false);
    let r = slim(&s, &admin, "?undo=true&dry_run=false").await;
    assert_eq!(r.status, StatusCode::OK, "{:?}", r.body);
    assert_eq!(r.json()["undo"], true);
    assert_whole(&ws.store.read(&brief).unwrap());
}
