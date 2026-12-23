// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The catalog behind the `catalog` flag (features/catalog-push.clan), on the
//! real tenant store: what the routes read from disk once it is warm, that
//! every write path keeps it equal to a fresh scan, its persistence and the
//! newer-boot guard, the deploy handoff, another process writing, an in-place
//! write, random write sequences, and the deriver's source guard.
//!
//! Bytes are counted by the store (`TenantStore::document_bytes_read`), the
//! way `a_cold_open_reads_the_archive_once` counts reads.

use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use clan_sdk::{
    create, make_template, AppInfo, AttachSpec, ClanBuilder, ClanFile, CreateOptions,
    MakeTemplateOptions, SpinoffSpec,
};
use http_body_util::BodyExt;
use napkin_host::catalog::{deriver_src_hash, DERIVER_SRC_HASH};
use napkin_host::library::{self, AttachMode};
use napkin_host::{
    install_app, scan_library, Change, Ctx, DocId, Document, Library, LibraryCache, LibraryFilter,
    NoConfig, PartStore,
};
use napkin_web::catalog_change::{CatalogChange, ChangeSink, NoSink};
use napkin_web::catalog_store::{persisted_path, Boot, CatalogStore};
use napkin_web::state::AppCtx;
use napkin_web::store::{doc_id, TenantStore};
use serde_json::{json, Value};
use tower::ServiceExt;

// ── Fixtures ────────────────────────────────────────────────────────────────

const BRIEF: &str = "ie.napkin.brief";
const RESEARCH: &str = "ie.napkin.research";
const DECK: &str = "ie.napkin.deck-maker";

fn a_clan(title: &str) -> Vec<u8> {
    create(CreateOptions {
        title: title.into(),
        brief: "fixture".into(),
        document_type: None,
        no_render: false,
        schema: None,
    })
    .unwrap()
}

fn template(app_id: &str, name: &str, accepts: &[&str], from: &[&str]) -> Vec<u8> {
    let base = ClanFile::from_bytes(a_clan(name)).unwrap();
    make_template(
        &base,
        AppInfo {
            home: None,
            name: name.into(),
            app_id: app_id.into(),
            version: "1.0.0".into(),
            icon: None,
            entry: "human/index.html".into(),
            schema: None,
            prompt_templates: vec![],
            data_seed: None,
            spinoff: (!from.is_empty()).then(|| SpinoffSpec {
                accepts: from.iter().map(|s| s.to_string()).collect(),
                upstream: true,
                ..Default::default()
            }),
            attach: (!accepts.is_empty()).then(|| AttachSpec {
                accepts: accepts.iter().map(|s| s.to_string()).collect(),
                many: accepts.iter().map(|s| s.to_string()).collect(),
                ..Default::default()
            }),
        },
        MakeTemplateOptions::default(),
    )
    .unwrap()
}

fn install_apps(s: &TenantStore) {
    install_app(s, template(RESEARCH, "Research", &[BRIEF], &[])).unwrap();
    install_app(s, template(BRIEF, "Brief", &[RESEARCH], &[RESEARCH])).unwrap();
    install_app(s, template(DECK, "Deck", &[BRIEF, RESEARCH], &[BRIEF])).unwrap();
}

fn set_data(s: &TenantStore, id: &DocId, yaml: &str) {
    let clan = ClanFile::from_bytes(s.read(id).unwrap()).unwrap();
    let mut b = ClanBuilder::new(clan.manifest().clone());
    for (path, bytes) in clan.read_all_entries().unwrap() {
        if path != "manifest.yaml" && path != "shared/data.yaml" {
            b.add_entry(path, bytes);
        }
    }
    b.add_entry("shared/data.yaml", yaml.as_bytes().to_vec());
    let at = s.version(id).unwrap();
    s.apply(&Change::replace(id.clone(), at, b.build().unwrap()))
        .unwrap();
}

fn document_id(s: &TenantStore, id: &DocId) -> String {
    ClanFile::from_bytes(s.read(id).unwrap())
        .unwrap()
        .document_id()
        .to_string()
}

fn person() -> Ctx {
    Ctx::new(napkin_host::Actor::human("aoife").unwrap())
}

fn attach(s: &TenantStore, doc: &DocId, source: &DocId) -> bool {
    let d = Document::load(s, doc.clone()).unwrap();
    let src = document_id(s, source);
    match library::attach_change(s, &person(), &d, &src, AttachMode::Attach) {
        Ok((change, _)) => s.apply(&change).is_ok(),
        Err(_) => false,
    }
}

/// A research, a brief spun off from it, a brief linking it, a deck spun off
/// from that brief: `(research, spun brief, linking brief, deck)`.
fn chain(s: &TenantStore) -> (DocId, DocId, DocId, DocId) {
    install_apps(s);
    let r = library::create_instance(s, RESEARCH, Some("Market scan".into())).unwrap();
    set_data(s, &r, "summary: tides\n");
    let b1 = library::spinoff_document(s, &r, BRIEF, Some("Spun brief".into()), None).unwrap();
    let b2 = library::create_instance(s, BRIEF, Some("Linking brief".into())).unwrap();
    assert!(attach(s, &b2, &r));
    let d = library::spinoff_document(s, &b2, DECK, Some("The deck".into()), None).unwrap();
    (r, b1, b2, d)
}

/// A tenant store with its catalog, outside any runtime: nothing runs in the
/// background, so a test drives the deriver and the watch itself.
struct Tenant {
    dir: tempfile::TempDir,
    store: Arc<TenantStore>,
    cat: Arc<CatalogStore>,
}

fn tenant_with(dir: tempfile::TempDir, boot: Boot) -> Tenant {
    tenant_sink(dir, boot, Arc::new(NoSink))
}

fn tenant_sink(dir: tempfile::TempDir, boot: Boot, sink: Arc<dyn ChangeSink>) -> Tenant {
    let store = Arc::new(TenantStore::new(dir.path().join("tenant-a")));
    let cat = CatalogStore::new(&store, ctx(), sink, boot);
    assert!(store.set_catalog(cat.clone()));
    cat.attach(&store);
    cat.touch(true);
    Tenant { dir, store, cat }
}

fn tenant() -> Tenant {
    tenant_with(tempfile::tempdir().unwrap(), Boot::new())
}

fn boot(nonce: &str, started_at: u64) -> Boot {
    Boot {
        nonce: nonce.into(),
        started_at,
    }
}

fn ctx() -> Ctx {
    Ctx::new(napkin_host::Actor::human("tenant-a").unwrap()).with_scope(napkin_host::Scope {
        org: Some("tenant-a".into()),
        brand: None,
    })
}

// ── The catalog against the scan ────────────────────────────────────────────

/// Every library-wide answer, ordered where the scan's order is the store's
/// listing (which a directory does not fix).
fn answers(s: &TenantStore) -> Value {
    let mut out = serde_json::Map::new();
    out.insert(
        "library".into(),
        serde_json::to_value(scan_library(
            s,
            &LibraryCache::new(),
            &LibraryFilter::default(),
        ))
        .unwrap(),
    );
    let mut ids = s.documents();
    ids.sort();
    for id in ids {
        let Ok(d) = Document::load(s, id.clone()) else {
            continue;
        };
        let c = ctx();
        let mut targets = serde_json::to_value(library::attach_targets(s, &c, &d)).unwrap();
        sort_by_path(&mut targets);
        let mut related = library::related(s, &c, &d);
        sort_by_path(&mut related["downstream"]);
        out.insert(
            id.to_string(),
            json!({
                "targets": targets,
                "related": related,
                "upstream": library::upstream_status(s, &c, &d),
            }),
        );
    }
    Value::Object(out)
}

fn sort_by_path(v: &mut Value) {
    if let Some(a) = v.as_array_mut() {
        a.sort_by(|x, y| x["path"].as_str().cmp(&y["path"].as_str()));
    }
}

/// The catalog's answers equal a fresh scan: the scan from a store of the same
/// directory that has no catalog.
fn assert_same(t: &Tenant) {
    t.cat.drain();
    let scan = answers(&TenantStore::new(t.store.root().to_path_buf()));
    assert!(t.cat.catalog().ready());
    let cat = answers(&t.store);
    assert_eq!(cat, scan);
}

#[test]
fn every_write_path_updates_the_catalog() {
    let t = tenant();
    let s = &*t.store;
    t.cat.boot_now();
    let (r, b1, b2, _d) = chain(s);
    assert_same(&t);
    // save
    set_data(s, &r, "summary: tides turned\n");
    assert_same(&t);
    // new document, upload
    library::create_instance(s, RESEARCH, Some("Second scan".into())).unwrap();
    s.apply(&Change::create(doc_id("upload-1"), a_clan("Uploaded")))
        .unwrap();
    assert_same(&t);
    // spin-off, attach, detach
    library::spinoff_document(s, &r, BRIEF, Some("Third brief".into()), None).unwrap();
    assert!(attach(s, &b1, &doc_id_of(s, "Second scan")));
    let d = Document::load(s, b2.clone()).unwrap();
    let (change, _) = library::detach_change(&person(), &d, &document_id(s, &r)).unwrap();
    s.apply(&change).unwrap();
    assert_same(&t);
    // trash, restore, purge
    s.trash(&r, 1000, Some("aoife")).unwrap();
    assert_same(&t);
    s.restore(&r).unwrap();
    assert_same(&t);
    s.trash(&r, 2000, None).unwrap();
    s.purge_trash(u128::MAX, false).unwrap();
    assert_same(&t);
}

// ── Reads ───────────────────────────────────────────────────────────────────

#[test]
fn upstream_reads_exactly_the_named_ancestors_and_a_missing_one_nothing() {
    let t = tenant();
    let s = &*t.store;
    let (r, b1, _b2, _d) = chain(s);
    let unrelated = a_clan("Unrelated");
    for i in 0..2000 {
        std::fs::write(
            t.dir.path().join(format!("tenant-a/documents/u-{i}.clan")),
            &unrelated,
        )
        .unwrap();
    }
    t.cat.boot_now();
    t.cat.drain();
    let child = Document::load(s, b1.clone()).unwrap();
    let ancestor = s.read(&r).unwrap().len() as u64;

    t.cat.catalog().forget_memos();
    let before = s.document_bytes_read();
    let up = library::upstream_status(s, &ctx(), &child);
    assert_eq!(up["upstream"][0]["status"], "current");
    assert_eq!(
        s.document_bytes_read() - before,
        ancestor,
        "the ancestor's bytes and nothing else"
    );
    let before = s.document_bytes_read();
    library::upstream_status(s, &ctx(), &child);
    assert_eq!(s.document_bytes_read(), before, "then nothing at all");

    // The ancestor goes: nothing is read to say so.
    s.trash(&r, 1, None).unwrap();
    t.cat.drain();
    t.cat.catalog().forget_memos();
    let before = s.document_bytes_read();
    let up = library::upstream_status(s, &ctx(), &child);
    assert_eq!(up["upstream"][0]["status"], "unknown");
    assert_eq!(
        s.document_bytes_read(),
        before,
        "a missing ancestor reads 0 bytes"
    );
}

// ── Over HTTP ───────────────────────────────────────────────────────────────

struct Server {
    _dir: tempfile::TempDir,
    root: std::path::PathBuf,
    ctx: Arc<AppCtx>,
    app: axum::Router,
}

fn server() -> Server {
    let dir = tempfile::tempdir().unwrap();
    let ctx = Arc::new(AppCtx::new(
        dir.path().to_path_buf(),
        Arc::new(NoConfig),
        None,
        40,
    ));
    let app = napkin_web::router(ctx.clone(), None, false);
    Server {
        root: dir.path().to_path_buf(),
        _dir: dir,
        ctx,
        app,
    }
}

async fn get(s: &Server, uri: &str, cookie: Option<&str>) -> (StatusCode, Value) {
    let mut b = Request::get(uri);
    if let Some(c) = cookie {
        b = b.header(header::COOKIE, c);
    }
    let resp = s
        .app
        .clone()
        .oneshot(b.body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = resp.status();
    let headers = resp.headers().clone();
    let body = resp.into_body().collect().await.unwrap().to_bytes();
    let mut v: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    if let Some(c) = headers.get(header::SET_COOKIE) {
        v["__cookie"] = json!(c.to_str().unwrap().split(';').next().unwrap());
    }
    (status, v)
}

/// Wait for the tenant's catalog to be ready and the deriver idle.
async fn settle(ws_store: &Arc<TenantStore>) {
    let cat = ws_store
        .catalog_store()
        .expect("the flag made a catalog")
        .clone();
    for _ in 0..600 {
        if cat.catalog().ready() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(cat.catalog().ready(), "the catalog never became ready");
    let c = cat.clone();
    tokio::task::spawn_blocking(move || c.drain())
        .await
        .unwrap();
    // An item the background deriver had in hand finishes.
    let mut last = cat.derived();
    for _ in 0..40 {
        tokio::time::sleep(Duration::from_millis(50)).await;
        let now = cat.derived();
        if now == last && cat.pending() == 0 {
            break;
        }
        last = now;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_library_twice_over_2000_documents_reads_nothing_the_second_time() {
    let s = server();
    let (_, session) = get(&s, "/api/session", None).await;
    let cookie = session["__cookie"].as_str().unwrap().to_string();
    let tenant = session["tenant"].as_str().unwrap().to_string();
    let docs = s.root.join(&tenant).join("documents");
    std::fs::create_dir_all(&docs).unwrap();
    let bytes = a_clan("Synthetic");
    for i in 0..2000 {
        std::fs::write(docs.join(format!("syn-{i:04}.clan")), &bytes).unwrap();
    }
    let lib = format!("/api/t/{tenant}/library");
    let (_, scan) = get(&s, &lib, Some(&cookie)).await;
    assert_eq!(scan["items"].as_array().unwrap().len(), 2000);

    s.ctx.flags.write().catalog = true;
    get(&s, &lib, Some(&cookie)).await; // the first request with the flag on starts it
    let tid = napkin_web::tenant::TenantId::parse(&tenant).unwrap();
    let store = s.ctx.workspace(&tid).tenant_store.clone().unwrap();
    settle(&store).await;

    let before = store.document_bytes_read();
    let (st, first) = get(&s, &lib, Some(&cookie)).await;
    assert_eq!(st, StatusCode::OK);
    let (_, second) = get(&s, &lib, Some(&cookie)).await;
    assert_eq!(
        store.document_bytes_read(),
        before,
        "a warm catalog reads 0 bytes"
    );
    assert_eq!(first, scan);
    assert_eq!(second, scan);

    // Flag off: develop again, the scan.
    s.ctx.flags.write().catalog = false;
    let before = store.document_bytes_read();
    let (_, off) = get(&s, &lib, Some(&cookie)).await;
    assert!(store.document_bytes_read() > before, "flag off scans");
    assert_eq!(off, scan);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn attach_targets_and_related_read_nothing_beyond_the_open() {
    let s = server();
    let (_, session) = get(&s, "/api/session", None).await;
    let cookie = session["__cookie"].as_str().unwrap().to_string();
    let tenant = session["tenant"].as_str().unwrap().to_string();
    let tid = napkin_web::tenant::TenantId::parse(&tenant).unwrap();
    s.ctx.flags.write().catalog = true;
    let store = s.ctx.workspace(&tid).tenant_store.clone().unwrap();
    let (_r, _b1, b2, _d) = chain(&store);
    settle(&store).await;

    let (st, open) = get(&s, &format!("/api/t/{tenant}/d/{b2}"), Some(&cookie)).await;
    assert_eq!(st, StatusCode::OK);
    let token = open["token"].as_str().unwrap().to_string();
    let before = store.document_bytes_read();
    let (st, targets) = get(&s, &format!("/s/{token}/attach-targets"), None).await;
    assert_eq!(st, StatusCode::OK);
    assert!(!targets.as_array().unwrap().is_empty());
    let (st, related) = get(&s, &format!("/s/{token}/related"), None).await;
    assert_eq!(st, StatusCode::OK);
    assert!(!related["upstream"].as_array().unwrap().is_empty());
    assert_eq!(
        store.document_bytes_read(),
        before,
        "attach targets and related read 0 bytes beyond the open"
    );
}

// ── Persistence, handoff, other writers ─────────────────────────────────────

#[test]
fn persistence_and_the_newer_boot_guard() {
    let t = tenant_with(tempfile::tempdir().unwrap(), boot("aaaa", 1000));
    chain(&t.store);
    t.cat.boot_now();
    t.cat.drain();
    assert!(t.cat.flush());
    let file: Value =
        serde_json::from_slice(&std::fs::read(persisted_path(t.store.root())).unwrap()).unwrap();
    assert_eq!(file["boot"], "aaaa");
    assert_eq!(
        file["cards"].as_array().unwrap().len(),
        t.store.documents().len()
    );

    // A newer task boots from the hint: no document is read.
    let store = Arc::new(TenantStore::new(t.store.root().to_path_buf()));
    let newer = CatalogStore::new(&store, ctx(), Arc::new(NoSink), boot("bbbb", 2000));
    store.set_catalog(newer.clone());
    newer.attach(&store);
    newer.touch(true);
    newer.boot_now();
    assert!(newer.catalog().ready());
    assert_eq!(
        store.document_bytes_read(),
        0,
        "a hint that agrees reads nothing"
    );
    assert_eq!(newer.catalog().cards().len(), t.cat.catalog().cards().len());
    assert!(newer.flush());
    // The older one may not write over it.
    assert!(!t.cat.flush(), "a newer boot's file is never overwritten");
    let file: Value =
        serde_json::from_slice(&std::fs::read(persisted_path(t.store.root())).unwrap()).unwrap();
    assert_eq!(file["boot"], "bbbb");
}

#[test]
fn a_handoff_marker_makes_the_next_task_fstat_every_file() {
    let t = tenant_with(tempfile::tempdir().unwrap(), boot("aaaa", 1000));
    let (r, ..) = chain(&t.store);
    t.cat.boot_now();
    t.cat.drain();
    t.cat.shutdown();
    let marker = t.store.root().join(".napkin/handoff-aaaa");
    assert!(marker.is_file());

    // Between the two tasks a file is rewritten in place (same inode).
    let path = t.store.file_of(&r).unwrap();
    let other =
        std::fs::read(t.store.file_of(&doc_id_of(&t.store, "Spun brief")).unwrap()).unwrap();
    overwrite_in_place(&path, &other);

    let store = Arc::new(TenantStore::new(t.store.root().to_path_buf()));
    let next = CatalogStore::new(&store, ctx(), Arc::new(NoSink), boot("bbbb", 2000));
    store.set_catalog(next.clone());
    next.attach(&store);
    next.touch(true);
    next.boot_now();
    assert!(!marker.exists(), "the marker is taken");
    let card = next.catalog().card(r.as_str()).unwrap();
    assert_eq!(
        card.version,
        napkin_host::Version::of_archive(&other).as_str()
    );
}

fn doc_id_of(s: &TenantStore, title: &str) -> DocId {
    s.documents()
        .into_iter()
        .find(|id| {
            ClanFile::from_bytes(s.read(id).unwrap())
                .unwrap()
                .manifest()
                .title
                == title
        })
        .unwrap()
}

/// Write `bytes` over `path` keeping its inode, as the CLI does.
fn overwrite_in_place(path: &std::path::Path, bytes: &[u8]) {
    use std::io::Write as _;
    let mut f = std::fs::OpenOptions::new()
        .write(true)
        .truncate(true)
        .open(path)
        .unwrap();
    f.write_all(bytes).unwrap();
    f.sync_all().unwrap();
}

#[test]
fn another_process_writing_after_this_one_started_is_caught_by_the_watch() {
    let t = tenant();
    let (r, ..) = chain(&t.store);
    t.cat.boot_now();
    // The other process: its own store on the same directory, no catalog.
    let other = TenantStore::new(t.store.root().to_path_buf());
    other
        .apply(&Change::create(
            doc_id("from-elsewhere"),
            a_clan("Elsewhere"),
        ))
        .unwrap();
    set_data(&other, &r, "summary: written elsewhere\n");
    let changed = t.cat.tick();
    assert!(changed.contains(&"doc-from-elsewhere".to_string()));
    assert!(changed.contains(&r.to_string()));
    assert_same(&t);
}

#[test]
fn an_in_place_write_is_caught_by_the_rotating_fstat() {
    let t = tenant();
    let (r, b1, ..) = chain(&t.store);
    t.cat.boot_now();
    let other = t.store.read(&b1).unwrap();
    std::thread::sleep(Duration::from_millis(5));
    overwrite_in_place(&t.store.file_of(&r).unwrap(), &other);
    // Same inode: the directory diff sees nothing; the rotating fstat does.
    let changed = t.cat.tick();
    assert!(changed.contains(&r.to_string()));
    let card = t.cat.catalog().card(r.as_str()).unwrap();
    assert_eq!(
        card.version,
        napkin_host::Version::of_archive(&other).as_str()
    );
}

#[test]
fn the_audit_finds_nothing_on_a_current_catalog_and_puts_a_drifted_card_right() {
    let t = tenant();
    let (r, ..) = chain(&t.store);
    t.cat.boot_now();
    t.cat.drain();
    assert_eq!(t.cat.audit(), 0);
    let mut card = (*t.cat.catalog().card(r.as_str()).unwrap()).clone();
    card.title = "drifted".into();
    t.cat.catalog().upsert(card);
    assert_eq!(t.cat.audit(), 1);
    assert_eq!(
        t.cat.catalog().card(r.as_str()).unwrap().title,
        "Market scan"
    );
}

// ── Random write sequences ──────────────────────────────────────────────────

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn pick<'a, T>(&mut self, v: &'a [T]) -> Option<&'a T> {
        (!v.is_empty()).then(|| &v[(self.next() % v.len() as u64) as usize])
    }
}

fn of_app(s: &TenantStore, app: &str) -> Vec<DocId> {
    let mut v: Vec<DocId> = s
        .documents()
        .into_iter()
        .filter(|id| {
            s.read(id)
                .ok()
                .and_then(|b| ClanFile::from_bytes(b).ok())
                .is_some_and(|c| c.manifest().app.as_ref().is_some_and(|a| a.app_id == app))
        })
        .collect();
    v.sort();
    v
}

#[test]
fn random_write_sequences_keep_the_catalog_equal_to_a_fresh_scan() {
    for seed in [7u64, 1234, 98765] {
        let t = tenant();
        let s = &*t.store;
        chain(s);
        t.cat.boot_now();
        let mut rng = Rng(seed);
        for step in 0..14 {
            let title = format!("Doc {seed}-{step}");
            match rng.next() % 9 {
                0 => {
                    library::create_instance(s, RESEARCH, Some(title)).unwrap();
                }
                1 => {
                    let docs = s.documents();
                    if let Some(id) = rng.pick(&docs) {
                        set_data(s, id, &format!("summary: step {step}\n"));
                    }
                }
                2 => {
                    s.apply(&Change::create(
                        doc_id(&format!("up-{seed}-{step}")),
                        a_clan(&title),
                    ))
                    .unwrap();
                }
                3 => {
                    if let Some(r) = rng.pick(&of_app(s, RESEARCH)) {
                        let _ = library::spinoff_document(s, r, BRIEF, Some(title), None);
                    }
                }
                4 => {
                    let (b, r) = (of_app(s, BRIEF), of_app(s, RESEARCH));
                    if let (Some(b), Some(r)) = (rng.pick(&b), rng.pick(&r)) {
                        attach(s, b, r);
                    }
                }
                5 => {
                    if let Some(b) = rng.pick(&of_app(s, BRIEF)) {
                        let d = Document::load(s, b.clone()).unwrap();
                        let linked = d
                            .clan()
                            .manifest()
                            .attached()
                            .first()
                            .map(|a| a.carried.document_id.clone());
                        if let Some(l) = linked {
                            if let Ok((c, _)) = library::detach_change(&person(), &d, &l) {
                                s.apply(&c).unwrap();
                            }
                        }
                    }
                }
                6 => {
                    let docs = s.documents();
                    if let Some(id) = rng.pick(&docs) {
                        s.trash(id, step as u128 + 1, None).unwrap();
                    }
                }
                7 => {
                    if let Some((id, _)) = s.trashed().first().cloned() {
                        let _ = s.restore(&id);
                    } else {
                        let _ = s.purge_trash(u128::MAX, false);
                    }
                }
                _ => {
                    // Another process writes, then the watch looks.
                    let other = TenantStore::new(s.root().to_path_buf());
                    other
                        .apply(&Change::create(
                            doc_id(&format!("ext-{seed}-{step}")),
                            a_clan(&title),
                        ))
                        .unwrap();
                    t.cat.tick();
                }
            }
            assert_same(&t);
        }
    }
}

// ── The deriver's source guard ──────────────────────────────────────────────

#[test]
fn the_deriver_source_hash_matches_catalog_rs() {
    let now = deriver_src_hash(include_str!("../../napkin-host/src/catalog.rs"));
    assert_eq!(
        now, DERIVER_SRC_HASH,
        "napkin-host/src/catalog.rs changed without DERIVER_SRC_HASH: bump \
         DERIVER_VERSION if what a card says changed (CARD_SCHEMA for its shape), \
         then set DERIVER_SRC_HASH to {now}"
    );
}

// ── Regressions from review ─────────────────────────────────────────────────

/// A sink that keeps what it was told.
#[derive(Default)]
struct Heard(std::sync::Mutex<Vec<CatalogChange>>);

impl ChangeSink for Heard {
    fn send(&self, _tenant: &str, change: CatalogChange) {
        self.0.lock().unwrap().push(change);
    }
}

impl Heard {
    fn docs(&self) -> Vec<String> {
        self.0
            .lock()
            .unwrap()
            .iter()
            .filter_map(|c| match c {
                CatalogChange::Docs(d) => Some(d.clone()),
                _ => None,
            })
            .flatten()
            .collect()
    }
}

#[test]
fn a_panic_on_one_document_stops_neither_the_deriver_nor_the_watch_nor_a_write() {
    let t = tenant();
    let s = &*t.store;
    let (r, b1, ..) = chain(s);
    t.cat.boot_now();
    t.cat.drain();
    t.cat.panic_on(Some(r.as_str()));
    // The write lands; the hook's panic is swallowed.
    set_data(s, &r, "summary: under a panic\n");
    // The deriver skips it and goes on to the next.
    t.cat.push(r.as_str());
    t.cat.push(b1.as_str());
    let before = t.cat.derived();
    t.cat.drain();
    assert_eq!(t.cat.derived(), before + 2);
    // The watch skips it too.
    let other = TenantStore::new(s.root().to_path_buf());
    set_data(&other, &r, "summary: elsewhere\n");
    let _ = t.cat.tick();
    // Once the document is good again, the next look puts it right.
    t.cat.panic_on(None);
    assert!(t.cat.tick().contains(&r.to_string()));
    assert_same(&t);
}

#[test]
fn boot_fstats_every_hinted_card_before_it_is_ready() {
    let t = tenant_with(tempfile::tempdir().unwrap(), boot("aaaa", 1000));
    let (r, b1, ..) = chain(&t.store);
    t.cat.boot_now();
    t.cat.drain();
    assert!(t.cat.flush());
    // No handoff marker: the file changes keeping its name and inode.
    let other = t.store.read(&b1).unwrap();
    std::thread::sleep(Duration::from_millis(5));
    overwrite_in_place(&t.store.file_of(&r).unwrap(), &other);
    let store = Arc::new(TenantStore::new(t.store.root().to_path_buf()));
    let next = CatalogStore::new(&store, ctx(), Arc::new(NoSink), boot("bbbb", 2000));
    store.set_catalog(next.clone());
    next.attach(&store);
    next.touch(true);
    next.boot_now();
    assert!(next.catalog().ready());
    let card = next.catalog().card(r.as_str()).unwrap();
    assert_eq!(
        card.version,
        napkin_host::Version::of_archive(&other).as_str()
    );
}

#[test]
fn every_flip_on_is_not_ready_until_it_boots_again() {
    let t = tenant();
    let s = &*t.store;
    chain(s);
    t.cat.boot_now();
    t.cat.touch(false);
    // Written while off: the hook follows nothing.
    let id = library::create_instance(s, RESEARCH, Some("While off".into())).unwrap();
    t.cat.touch(true);
    assert!(
        !t.cat.catalog().ready(),
        "a flip on never answers from what was kept while off"
    );
    assert!(t.cat.catalog().card(id.as_str()).is_none());
    t.cat.boot_now();
    assert!(t.cat.catalog().card(id.as_str()).is_some());
    assert_same(&t);
}

#[test]
fn the_watch_says_a_removal_and_marks_the_catalog_dirty() {
    let heard = Arc::new(Heard::default());
    let t = tenant_sink(tempfile::tempdir().unwrap(), Boot::new(), heard.clone());
    let (r, ..) = chain(&t.store);
    t.cat.boot_now();
    t.cat.drain();
    assert!(t.cat.flush());
    assert!(!t.cat.is_dirty());
    heard.0.lock().unwrap().clear();
    std::fs::remove_file(t.store.file_of(&r).unwrap()).unwrap();
    assert!(t.cat.tick().contains(&r.to_string()));
    assert!(heard.docs().contains(&r.to_string()));
    assert!(t.cat.is_dirty());
    assert!(t.cat.catalog().card(r.as_str()).is_none());
}

#[test]
fn a_purge_of_an_old_copy_keeps_the_live_documents_card() {
    let t = tenant();
    let s = &*t.store;
    t.cat.boot_now();
    let id = doc_id("same-name");
    s.apply(&Change::create(id.clone(), a_clan("First")))
        .unwrap();
    s.trash(&id, 1, None).unwrap();
    s.apply(&Change::create(id.clone(), a_clan("Second")))
        .unwrap();
    s.purge_trash(u128::MAX, false).unwrap();
    let card = t
        .cat
        .catalog()
        .card(id.as_str())
        .expect("the live one stays");
    assert_eq!(card.title, "Second");
    assert_same(&t);
}

#[test]
fn flushes_at_once_each_write_their_own_temp_file() {
    let t = tenant();
    chain(&t.store);
    t.cat.boot_now();
    let threads: Vec<_> = (0..8)
        .map(|_| {
            let c = t.cat.clone();
            std::thread::spawn(move || c.flush())
        })
        .collect();
    for th in threads {
        assert!(th.join().unwrap());
    }
    let path = persisted_path(t.store.root());
    let file: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert!(!file["cards"].as_array().unwrap().is_empty());
    let leftovers = std::fs::read_dir(path.parent().unwrap())
        .unwrap()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
        .count();
    assert_eq!(leftovers, 0);
}
