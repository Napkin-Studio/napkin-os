// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Slim step 1, the page out of documents (features/slim-raw-copy P1-P7):
//! with `slim_page` on, the tenant store keeps a Brief, Research, Ideation or
//! Deck document's page as a link into its file store. With it off it stores
//! what it is given, as develop does. Templates, older documents, the Brand
//! Clan and Production are never slimmed. Whatever the library holds, a
//! document shows and hands out a page: the installed app's when it may use
//! it, else its own, read from the file store. Every download and export is
//! whole. The owner-only re-embed puts stored documents back whole.

use std::sync::{Arc, Mutex, MutexGuard};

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
    Session, Version,
};
use napkin_web::flags::Flags;
use napkin_web::slim_admin::run;
use napkin_web::state::{AppCtx, Workspace};
use napkin_web::store::TenantStore;
use napkin_web::tenant::TenantId;
use parking_lot::RwLock;
use serde_json::{json, Value};
use tower::ServiceExt;

const BRIEF: &str = "ie.napkin.brief-maker";
const PRODUCTION: &str = "ie.napkin.production";
const BRAND: &str = "ie.napkin.brand";
const PAGE: &str = "human/index.html";
const DATA: &str = "shared/data.yaml";
const NOW: &str = "2026-12-09T10:00:00Z";
/// When the fact below was pinned: the save that wrote the members, so the
/// projection it stored was built then, and a computed one says the same.
const PINNED: &str = "2026-09-21T09:00:04Z";
/// Brief Maker's schema: its projection must hold `built_from`, `pins` and
/// `findings`, and nothing else.
const SCHEMA: &str = include_str!("../../../app/templates/brief-maker/schema.json");

// ── Fixtures ─────────────────────────────────────────────────────────────────

/// `slim_summary` is process-wide (napkin-host's switch, set from the flags
/// as the server sets it): every test here runs alone, so one test's flags
/// never reach another's writes.
static SERIAL: Mutex<()> = Mutex::new(());

fn serial() -> MutexGuard<'static, ()> {
    let held = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    view::set_slim_summary(false);
    held
}

/// The heading of `app`'s page at `version`: what tells one page from another.
fn heading(name: &str, version: &str) -> String {
    format!("<h1>{name} {version}</h1>")
}

/// An installed app at `version`, with Brief Maker's schema and a page of its own.
fn template(app_id: &str, name: &str, version: &str) -> Vec<u8> {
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
             <body>{}<p data-bind=\"projection\"></p></body></html>",
            heading(name, version)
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
            version: version.into(),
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
            "decision": "d_01JA0D02EXT", "pinned_at": PINNED,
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

/// Brief Maker, Production and the Brand Clan installed in `store`, at 1.0.0.
fn install(store: &dyn DocStore) {
    install_app(store, template(BRIEF, "Brief Maker", "1.0.0")).unwrap();
    install_app(store, template(PRODUCTION, "Production", "1.0.0")).unwrap();
    install_app(store, template(BRAND, "Brand Clan", "1.0.0")).unwrap();
}

/// The bytes a members save hands the store for the document stored as
/// `stored`: its members and the projection built from them, as of when the
/// fact was pinned.
fn assembled(stored: &[u8]) -> Vec<u8> {
    let clan = clan(stored);
    let data: Value = serde_yaml::from_slice(&clan.read_entry(DATA).unwrap()).unwrap();
    assemble(
        &clan,
        data,
        members(),
        vec![Decision::new("tester", "pinned", "the rationale", NOW)],
        "members",
        PINNED,
        true,
    )
    .unwrap()
}

/// A members save of `id`: the bytes handed to the store.
fn save(store: &dyn DocStore, id: &DocId) -> Vec<u8> {
    let stored = store.read(id).unwrap();
    let bytes = assembled(&stored);
    store
        .apply(&Change::replace(
            id.clone(),
            Version::of_archive(&stored),
            bytes.clone(),
        ))
        .unwrap();
    bytes
}

/// A whole document of `app`, with members and the projection built from
/// them, as every save makes it: (its id, the bytes a save hands the store).
/// Made while the store keeps everything whole, so the bytes are the
/// document as develop stores it.
fn whole_doc(store: &dyn DocStore, app: &str) -> (DocId, Vec<u8>) {
    let id = create_instance(store, app, Some("Acme".into())).unwrap();
    assert!(
        clan(&store.read(&id).unwrap()).has_entry(PAGE),
        "the fixture is made whole"
    );
    let bytes = save(store, &id);
    (id, bytes)
}

/// `stored` with a note added and nothing else changed.
fn with_note(stored: &[u8]) -> Vec<u8> {
    let c = clan(stored);
    let mut b = ClanBuilder::new(c.manifest().clone());
    b.carry(&c, |_| true).unwrap();
    b.add_entry("human/notes.txt", b"a note".to_vec());
    b.build().unwrap()
}

/// Turn the slim flags to `page` and `summary`, as the flags file does: the
/// tenant stores read `slim_page`, and `slim_summary` is set process-wide.
fn set(flags: &RwLock<Flags>, page: bool, summary: bool) {
    let mut f = flags.write();
    f.slim_page = page;
    f.slim_summary = summary;
    napkin_web::flags::apply_process_wide(&f);
}

/// A tenant store on disk with the apps installed, and the flags it reads.
struct Tenant {
    _dir: tempfile::TempDir,
    store: Arc<TenantStore>,
    flags: Arc<RwLock<Flags>>,
}

fn tenant(page: bool, summary: bool) -> Tenant {
    let dir = tempfile::tempdir().unwrap();
    let flags = Arc::new(RwLock::new(Flags::default()));
    set(&flags, page, summary);
    let store = Arc::new(TenantStore::new(dir.path().join("t")).with_flags(flags.clone()));
    install(&*store);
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

/// The page of `stored` is a link to `page`, held in `blobs`.
fn assert_page_linked(stored: &[u8], page: &[u8], blobs: &dyn BlobStore) {
    let c = clan(stored);
    assert!(!c.has_entry(PAGE));
    let row = c.manifest().file_by_path(PAGE).unwrap();
    assert!(row.linked);
    let sha = row.sha256.as_deref().unwrap();
    assert_eq!(sha, clan_sdk::hash::sha256_prefixed(page));
    assert_eq!(blobs.get(sha).unwrap(), page);
    assert!(view::kept_slim(&c));
}

/// `bytes` opens clean: nothing structural and nothing failing integrity.
fn assert_valid(bytes: &[u8]) {
    let report = clan_sdk::validate(&clan(bytes));
    assert!(
        report.structural.is_empty() && report.integrity.is_empty(),
        "{:?} {:?}",
        report.structural,
        report.integrity
    );
}

/// `id` opened in a session of `store`.
fn opened(store: &Arc<TenantStore>, id: &DocId) -> Session {
    let s = Session::new(store.clone());
    s.open(id.clone()).unwrap();
    s
}

// ── The save path ────────────────────────────────────────────────────────────

#[test]
fn with_the_flags_off_a_document_is_stored_as_given() {
    let _serial = serial();
    let t = tenant(false, false);
    let (id, given) = whole_doc(&*t.store, BRIEF);
    assert_eq!(t.store.read(&id).unwrap(), given);
    assert_eq!(t.store.version(&id).unwrap(), Version::of_archive(&given));
    assert_eq!(t.store.prepare(&id, given.clone()).unwrap(), given);
    assert!(
        t.store.list().is_empty(),
        "no file was put in the file store"
    );
}

#[test]
fn with_slim_page_on_a_save_links_the_page() {
    let _serial = serial();
    let t = tenant(false, false);
    let (id, given) = whole_doc(&*t.store, BRIEF);
    set(&t.flags, true, false);

    // The same document saved again, now that the flag is on.
    let (version, kept) = t
        .store
        .apply_stored(&Change::replace(
            id.clone(),
            Version::of_archive(&given),
            given.clone(),
        ))
        .unwrap();
    let stored = t.store.read(&id).unwrap();
    assert!(stored.len() < given.len());
    // The version is of the bytes stored, and the session is handed them.
    assert_eq!(version, Version::of_archive(&stored));
    assert_eq!(t.store.version(&id).unwrap(), version);
    assert_eq!(kept.as_deref(), Some(&stored[..]));

    assert_page_linked(&stored, &page_of(&given), &*t.store);
    // The summary is `slim_summary`'s, and that is off: stored as given.
    assert_eq!(
        data_of(&stored)["projection"],
        data_of(&given)["projection"]
    );
    assert_valid(&stored);
}

/// P7: a new document, a save of the whole document, a members save of the
/// stored one and a save through an open session all store the page as a
/// link.
#[test]
fn every_write_path_links_the_page() {
    let _serial = serial();
    let s = server();
    let ws = s.ctx.workspace(&s.tenant);
    install(&*ws.store);
    set(&s.ctx.flags, true, false);
    let blobs = ws.store.blobs().unwrap();
    let page = page_of(&ws.store.read(&ws.store.app_template(BRIEF)).unwrap());
    let stored = || ws.store.read(&id_of(&ws)).unwrap();

    // A new document.
    let id = create_instance(&*ws.store, BRIEF, Some("Acme".into())).unwrap();
    assert_page_linked(&stored(), &page, blobs);
    // A members save of the stored (slim) document.
    save(&*ws.store, &id);
    assert_page_linked(&stored(), &page, blobs);
    // A save handed the whole document (a browser's copy, a take-newer).
    let whole = opened(ws.tenant_store.as_ref().unwrap(), &id)
        .raw_bytes()
        .unwrap();
    assert_whole(&whole);
    ws.store
        .apply(&Change::replace(
            id.clone(),
            Version::of_archive(&stored()),
            with_note(&whole),
        ))
        .unwrap();
    assert_page_linked(&stored(), &page, blobs);
    // A save through the document's session.
    ws.session(&id)
        .unwrap()
        .save_patch_as(&s.tenant.ctx(), "note", "<p>one</p>")
        .unwrap_or_else(|e| panic!("{e:?}"));
    assert_page_linked(&stored(), &page, blobs);
    assert!(clan(&stored()).has_entry("human/patches.yaml"));
}

/// The one document of `ws`.
fn id_of(ws: &Workspace) -> DocId {
    let docs = ws.store.documents();
    assert_eq!(docs.len(), 1, "{docs:?}");
    docs[0].clone()
}

/// Templates, the Brand Clan and Production (whose stored bytes are its
/// contract: V = sha256 = ETag) and documents older than app views are
/// stored as given, with both flags on.
#[test]
fn templates_older_documents_brand_and_production_stay_physical() {
    let _serial = serial();
    assert!(!SLIM_APPS.contains(&PRODUCTION));
    assert!(!SLIM_APPS.contains(&BRAND));

    let t = tenant(false, false);
    let (older, older_whole) = whole_doc(&*t.store, BRIEF);
    set(&t.flags, true, true);

    for app in [BRIEF, PRODUCTION, BRAND] {
        let template = t.store.read(&t.store.app_template(app)).unwrap();
        assert_whole(&template);
    }

    for app in [PRODUCTION, BRAND] {
        let id = create_instance(&*t.store, app, Some("Acme".into())).unwrap();
        let stored = t.store.read(&id).unwrap();
        assert_whole(&stored);
        // Saved as given, byte for byte.
        let given = with_note(&stored);
        let v = t
            .store
            .apply(&Change::replace(
                id.clone(),
                Version::of_archive(&stored),
                given.clone(),
            ))
            .unwrap();
        assert_eq!(t.store.read(&id).unwrap(), given, "{app}");
        assert_eq!(v, Version::of_archive(&given));
    }

    // A page drawn before app views (no `view.source: app`): its own, kept.
    let c = clan(&older_whole);
    let mut m = c.manifest().clone();
    m.view.as_mut().unwrap().source = None;
    let mut b = ClanBuilder::new(m);
    b.carry(&c, |_| true).unwrap();
    let legacy = b.build().unwrap();
    t.store
        .apply(&Change::replace(
            older.clone(),
            Version::of_archive(&older_whole),
            legacy.clone(),
        ))
        .unwrap();
    assert_eq!(t.store.read(&older).unwrap(), legacy);
}

/// An open document saved twice through its session, with the flag on: the
/// session moves on to the stored (slim) bytes, so its second save is not
/// refused as "saved from somewhere else", and what leaves is whole.
#[test]
fn a_session_saves_a_slim_document_again_and_hands_it_out_whole() {
    let _serial = serial();
    let s = server();
    let ws = s.ctx.workspace(&s.tenant);
    install(&*ws.store);
    let (id, given) = whole_doc(&*ws.store, BRIEF);
    set(&s.ctx.flags, true, false);

    let session = ws.session(&id).unwrap();
    let who = s.tenant.ctx();
    for content in ["<p>one</p>", "<p>two</p>"] {
        let applied = session
            .save_patch_as(&who, "note", content)
            .unwrap_or_else(|e| panic!("{e:?}"));
        let stored = ws.store.read(&id).unwrap();
        assert_eq!(applied.version, Some(Version::of_archive(&stored)));
        assert!(view::kept_slim(&clan(&stored)));
    }
    let blobs = ws.store.blobs().unwrap();
    assert_page_linked(&ws.store.read(&id).unwrap(), &page_of(&given), blobs);

    // The download is the whole document.
    let raw = session.raw_bytes().unwrap();
    assert_whole(&raw);
    assert_eq!(page_of(&raw), page_of(&given));
    assert_eq!(data_of(&raw)["projection"], data_of(&given)["projection"]);
}

// ── What a slim document shows and hands out ────────────────────────────────

/// A Brief made with Brief Maker `version` (installed), then kept slim:
/// (the tenant, the document, the whole bytes it was saved from).
fn slim_brief(version: &str) -> (Tenant, DocId, Vec<u8>) {
    let t = tenant(false, false);
    install_app(&*t.store, template(BRIEF, "Brief Maker", version)).unwrap();
    let (id, given) = whole_doc(&*t.store, BRIEF);
    set(&t.flags, true, false);
    t.store
        .apply(&Change::replace(
            id.clone(),
            Version::of_archive(&given),
            given.clone(),
        ))
        .unwrap();
    assert_page_linked(&t.store.read(&id).unwrap(), &page_of(&given), &*t.store);
    (t, id, given)
}

/// The page `id` is shown with in the frame, and its download, are its own
/// (the page it was made with, read from the file store), whole.
fn assert_own_page(t: &Tenant, id: &DocId, given: &[u8], version: &str) {
    let session = opened(&t.store, id);
    let html = session.human_html().unwrap();
    assert!(html.contains(&heading("Brief Maker", version)), "{html}");
    let raw = session.raw_bytes().unwrap();
    assert_whole(&raw);
    assert_eq!(page_of(&raw), page_of(given));
    assert_valid(&raw);
    let (export, _) = session.compose_export(false, true).unwrap();
    assert!(
        export.contains(&heading("Brief Maker", version)),
        "{export}"
    );
}

#[test]
fn a_document_of_another_major_shows_its_own_page_from_the_file_store() {
    let _serial = serial();
    let (t, id, given) = slim_brief("1.0.0");
    install_app(&*t.store, template(BRIEF, "Brief Maker", "2.0.0")).unwrap();
    assert_own_page(&t, &id, &given, "1.0.0");
}

#[test]
fn a_document_newer_than_the_installed_app_shows_its_own_page() {
    let _serial = serial();
    let (t, id, given) = slim_brief("1.2.0");
    install_app(&*t.store, template(BRIEF, "Brief Maker", "1.0.0")).unwrap();
    assert_own_page(&t, &id, &given, "1.2.0");
}

#[test]
fn a_document_of_an_uninstalled_app_shows_its_own_page() {
    let _serial = serial();
    let (t, id, given) = slim_brief("1.0.0");
    let installed = t.store.root().join("apps").join(BRIEF).join("app.clan");
    std::fs::remove_file(&installed).unwrap();
    assert!(!t.store.exists(&t.store.app_template(BRIEF)));
    assert_own_page(&t, &id, &given, "1.0.0");
}

/// The golden case: a slim document, then a newer app of the same major.
/// It is shown with the newer page, and downloads and exports whole with
/// it, clean.
#[test]
fn a_slim_document_downloads_whole_with_a_newer_app_page() {
    let _serial = serial();
    let (t, id, given) = slim_brief("1.0.0");
    let newer = template(BRIEF, "Brief Maker", "1.1.0");
    install_app(&*t.store, newer.clone()).unwrap();

    let session = opened(&t.store, &id);
    let html = session.human_html().unwrap();
    assert!(html.contains(&heading("Brief Maker", "1.1.0")), "{html}");
    let raw = session.raw_bytes().unwrap();
    assert_whole(&raw);
    assert_eq!(page_of(&raw), page_of(&newer));
    assert_eq!(data_of(&raw)["projection"], data_of(&given)["projection"]);
    assert_valid(&raw);
    let (export, _) = session.compose_export(false, true).unwrap();
    assert!(
        export.contains(&heading("Brief Maker", "1.1.0")),
        "{export}"
    );
}

#[test]
fn the_export_of_a_slim_document_shows_the_app_page() {
    let _serial = serial();
    let (t, id, _) = slim_brief("1.0.0");
    let (export, _) = opened(&t.store, &id).compose_export(true, false).unwrap();
    assert!(
        export.contains(&heading("Brief Maker", "1.0.0")),
        "{export}"
    );
}

// ── Uploads ──────────────────────────────────────────────────────────────────

/// A download of a slim document, uploaded into another tenant with the flag
/// on there too: stored as it came (and downloads byte for byte so), slim
/// after its first save, and whole again on the way out.
#[tokio::test]
async fn an_upload_is_stored_as_given_and_slims_on_its_next_save() {
    let _serial = serial();
    let (from, id, given) = slim_brief("1.0.0");
    let download = opened(&from.store, &id).raw_bytes().unwrap();
    assert_whole(&download);

    let s = server();
    let ws = s.ctx.workspace(&s.tenant);
    install(&*ws.store);
    set(&s.ctx.flags, true, false);
    let person = sign_in(&s, "visionary@napkin").await;
    let (status, _, body) = send(
        &s,
        Request::builder()
            .method("POST")
            .uri(format!("/api/t/{}/documents/upload", s.tenant))
            .header(header::HOST, "studio.test")
            .header(header::COOKIE, &person)
            .header(header::CONTENT_TYPE, "application/octet-stream")
            .body(Body::from(download.clone()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{}", String::from_utf8_lossy(&body));

    let up = id_of(&ws);
    assert_eq!(ws.store.read(&up).unwrap(), download, "stored as it came");
    let session = ws.session(&up).unwrap();
    assert_eq!(session.raw_bytes().unwrap(), download);

    session
        .save_patch_as(&s.tenant.ctx(), "note", "<p>here</p>")
        .unwrap_or_else(|e| panic!("{e:?}"));
    let stored = ws.store.read(&up).unwrap();
    assert_page_linked(&stored, &page_of(&given), ws.store.blobs().unwrap());

    let again = session.raw_bytes().unwrap();
    assert_whole(&again);
    assert_eq!(page_of(&again), page_of(&given));
    assert_eq!(data_of(&again)["projection"], data_of(&given)["projection"]);
    assert_valid(&again);
}

// ── Re-embed ─────────────────────────────────────────────────────────────────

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

/// A document and the bytes stored for it.
type Stored = (DocId, Vec<u8>);

/// A workspace holding a Brief kept slim with both flags on (its page a link
/// and its summary left out) and a Production project, which is never
/// slimmed; both flags then turned off for the rollback: (the workspace, the
/// Brief and the whole bytes it was first saved as, the project and its
/// bytes).
fn kept_slim(s: &Server) -> (Arc<Workspace>, Stored, Stored) {
    let ws = s.ctx.workspace(&s.tenant);
    install(&*ws.store);
    let (brief, whole) = whole_doc(&*ws.store, BRIEF);
    let project = whole_doc(&*ws.store, PRODUCTION);
    set(&s.ctx.flags, true, true);
    save(&*ws.store, &brief);
    let stored = ws.store.read(&brief).unwrap();
    assert_page_linked(&stored, &page_of(&whole), ws.store.blobs().unwrap());
    assert!(data_of(&stored).get("projection").is_none());
    set(&s.ctx.flags, false, false);
    (ws, (brief, whole), project)
}

#[test]
fn re_embed_puts_slim_documents_back_whole() {
    let _serial = serial();
    let s = server();
    let (ws, (brief, whole), (project, project_bytes)) = kept_slim(&s);
    let slim = ws.store.read(&brief).unwrap();
    let blobs = ws.store.blobs().unwrap();
    let files = blobs.list().len();
    // A session opened before the pass.
    ws.session(&brief).unwrap();

    // A dry run reports and writes nothing.
    let r = run(&ws, true);
    assert!(r.dry_run);
    assert!(r.failed.is_empty(), "{:?}", r.failed);
    assert_eq!(r.changed.len(), 1, "{:?}", r.changed);
    assert_eq!(r.changed[0].doc, brief.as_str());
    assert_eq!(r.changed[0].before, slim.len() as u64);
    assert!(r.changed[0].after > r.changed[0].before);
    assert!(r.unchanged >= 1, "the project is whole already");
    assert_eq!(ws.store.read(&brief).unwrap(), slim);
    assert_eq!(blobs.list().len(), files, "a dry run puts no file");

    let r = run(&ws, false);
    assert!(!r.dry_run);
    assert!(r.failed.is_empty(), "{:?}", r.failed);
    assert_eq!(r.changed.len(), 1);
    let back = ws.store.read(&brief).unwrap();
    assert_eq!(r.changed[0].after, back.len() as u64);
    assert_whole(&back);
    assert!(!view::kept_slim(&clan(&back)));
    // The page it was made with, and its summary stored again: as the
    // whole document was.
    assert_eq!(page_of(&back), page_of(&whole));
    assert_eq!(data_of(&back), data_of(&whole));
    assert_valid(&back);
    assert_eq!(ws.store.read(&project).unwrap(), project_bytes);

    // The cached session was dropped: the next one reads the whole form and
    // saves on top of it.
    ws.session(&brief)
        .unwrap()
        .save_patch_as(&s.tenant.ctx(), "note", "<p>after</p>")
        .unwrap_or_else(|e| panic!("{e:?}"));
    let saved = ws.store.read(&brief).unwrap();
    assert_whole(&saved);
    assert!(clan(&saved).has_entry("human/patches.yaml"));

    // And again: nothing left to put back.
    let again = run(&ws, false);
    assert!(again.changed.is_empty(), "{:?}", again.changed);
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

async fn re_embed(s: &Server, cookie: &str, query: &str) -> Reply {
    let (status, _, body) = send(
        s,
        Request::builder()
            .method("POST")
            .uri(format!("/api/t/{}/re-embed{query}", s.tenant))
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
async fn the_re_embed_route_is_for_admins_with_both_flags_off() {
    let _serial = serial();
    let s = server();
    let (ws, (brief, _), _) = kept_slim(&s);
    let slim = ws.store.read(&brief).unwrap();
    let admin = sign_in(&s, "engineer@napkin").await;
    let person = sign_in(&s, "visionary@napkin").await;

    let r = re_embed(&s, &person, "").await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);

    // With either flag on the next save would slim again.
    for (page, summary) in [(true, false), (false, true)] {
        set(&s.ctx.flags, page, summary);
        let r = re_embed(&s, &admin, "?dry_run=false").await;
        assert_eq!(r.status, StatusCode::CONFLICT, "{page} {summary}");
        assert_eq!(ws.store.read(&brief).unwrap(), slim);
    }
    set(&s.ctx.flags, false, false);

    // A dry run is the default.
    let r = re_embed(&s, &admin, "").await;
    assert_eq!(r.status, StatusCode::OK, "{:?}", r.body);
    let v = r.json();
    assert_eq!(v["dry_run"], true);
    assert_eq!(v["changed"].as_array().unwrap().len(), 1);
    assert_eq!(v["bytes_before"], slim.len() as u64);
    assert_eq!(ws.store.read(&brief).unwrap(), slim);

    let r = re_embed(&s, &admin, "?dry_run=false").await;
    assert_eq!(r.status, StatusCode::OK, "{:?}", r.body);
    assert_eq!(r.json()["dry_run"], false);
    assert_whole(&ws.store.read(&brief).unwrap());
}
