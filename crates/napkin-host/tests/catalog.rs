// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The catalog (features/catalog-push.clan) against the scan it replaces:
//! every library-wide route answers the same from cards as from opening every
//! document, a cold catalog never answers, the upstream memo follows a parent's
//! write, the open path skips the hash only on a matching stamp, and the
//! decision view cached once per version reads the same for every viewer.
//!
//! The store is in memory, as the browser build's; it feeds its catalog on
//! every write the way napkin-web's write listener does, and a switch says
//! whether routes may use it, so one library is asked both ways.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use clan_sdk::{
    create, make_template, AppInfo, AttachSpec, ClanBuilder, ClanFile, CreateOptions,
    MakeTemplateOptions, SpinoffSpec,
};
use napkin_host::catalog::{deriver_src_hash, Card, Catalog, DERIVER_SRC_HASH};
use napkin_host::library::{self, AttachMode};
use napkin_host::listing::{scan_library, LibraryCache, LibraryFilter};
use napkin_host::ops::decisions::{decisions_for, mark_viewer};
use napkin_host::{
    clients, create_instance_for, install_app, scan_recent, Actor, Change, Ctx, DocId, DocStore,
    Document, HostError, HostResult, Library, PartStore, Scope, Session, Stamp, Version,
};
use serde_json::{json, Value};

// ── The store ───────────────────────────────────────────────────────────────

#[derive(Default)]
struct CatStore {
    files: Mutex<BTreeMap<String, (Vec<u8>, Stamp)>>,
    catalog: Catalog,
    /// Routes may use the catalog.
    on: AtomicBool,
    /// Writes reach the catalog (napkin-web's write listener).
    feed: AtomicBool,
    /// Bytes of documents (`docs/`) read.
    doc_reads: AtomicUsize,
    seq: AtomicU64,
    rescans: AtomicUsize,
}

impl CatStore {
    fn new() -> Arc<Self> {
        let s = Self::default();
        s.feed.store(true, Ordering::SeqCst);
        Arc::new(s)
    }

    fn put(&self, path: &str, bytes: Vec<u8>) {
        let seq = self.seq.fetch_add(1, Ordering::SeqCst) + 1;
        let stamp = Stamp {
            inode: seq,
            size: bytes.len() as u64,
            mtime_ns: seq as i64,
        };
        self.files
            .lock()
            .unwrap()
            .insert(path.to_string(), (bytes.clone(), stamp));
        if self.feed.load(Ordering::SeqCst) {
            feed(&self.catalog, path, &bytes, Some(stamp));
        }
    }

    fn reads(&self) -> usize {
        self.doc_reads.load(Ordering::SeqCst)
    }

    fn with_catalog<T>(&self, on: bool, f: impl FnOnce() -> T) -> T {
        let was = self.on.swap(on, Ordering::SeqCst);
        let out = f();
        self.on.store(was, Ordering::SeqCst);
        out
    }

    fn doc_ids(&self) -> Vec<DocId> {
        self.documents()
    }
}

/// What napkin-web's write listener does with a stored file.
fn feed(cat: &Catalog, path: &str, bytes: &[u8], stamp: Option<Stamp>) {
    let version = Version::of_archive(bytes);
    if path.starts_with("docs/") {
        let prev = cat.card(path);
        match Card::thin_from_bytes(path, bytes, version, stamp, prev.as_deref()) {
            Some(c) => {
                cat.upsert(c);
            }
            None => {
                cat.remove(path);
            }
        }
    } else if path.starts_with("apps/") {
        if let Some(c) = Card::thin_from_bytes(path, bytes, version, stamp, None) {
            cat.upsert_app(c);
        }
    } else if path.starts_with("home-") {
        cat.note_registry_changed();
    }
}

impl PartStore for CatStore {
    fn read(&self, id: &DocId) -> HostResult<Vec<u8>> {
        Ok(self.read_stamped(id)?.0)
    }
    fn read_stamped(&self, id: &DocId) -> HostResult<(Vec<u8>, Option<Stamp>)> {
        let (bytes, stamp) = self
            .files
            .lock()
            .unwrap()
            .get(id.as_str())
            .cloned()
            .ok_or_else(|| HostError::not_found(format!("no such document: {id}")))?;
        if id.as_str().starts_with("docs/") {
            self.doc_reads.fetch_add(1, Ordering::SeqCst);
        }
        Ok((bytes, Some(stamp)))
    }
    fn stamp(&self, id: &DocId) -> Option<Stamp> {
        self.files.lock().unwrap().get(id.as_str()).map(|(_, s)| *s)
    }
    fn exists(&self, id: &DocId) -> bool {
        self.files.lock().unwrap().contains_key(id.as_str())
    }
    fn apply(&self, change: &Change) -> HostResult<Version> {
        self.put(change.doc.as_str(), change.bytes.clone());
        Ok(change.archive_version())
    }
}

impl Library for CatStore {
    fn app_candidates(&self) -> Vec<DocId> {
        self.keys("apps/")
    }
    fn app_template(&self, app_id: &str) -> DocId {
        DocId::new(format!("apps/{app_id}/app.clan"))
    }
    /// By path: the order the catalog keeps for documents sharing an id.
    fn documents(&self) -> Vec<DocId> {
        self.keys("docs/")
    }
    fn new_document(&self, app_id: &str, id_short: &str) -> HostResult<DocId> {
        Ok(DocId::new(format!("docs/{app_id}-{id_short}.clan")))
    }
    fn home(&self, version_tag: &str) -> HostResult<DocId> {
        Ok(DocId::new(format!("home-{version_tag}.clan")))
    }
    fn fork_branch(&self, parent: &DocId, agent: &str) -> DocId {
        DocId::new(format!("{parent}.{agent}.clan"))
    }
    fn catalog(&self) -> Option<&Catalog> {
        self.on.load(Ordering::SeqCst).then_some(&self.catalog)
    }
    fn catalog_rescan(&self) -> usize {
        self.rescans.fetch_add(1, Ordering::SeqCst);
        let known = self.catalog.paths();
        let missing: Vec<(String, Vec<u8>, Stamp)> = self
            .files
            .lock()
            .unwrap()
            .iter()
            .filter(|(p, _)| p.starts_with("docs/") && !known.contains(*p))
            .map(|(p, (b, s))| (p.clone(), b.clone(), *s))
            .collect();
        for (p, b, s) in &missing {
            feed(&self.catalog, p, b, Some(*s));
        }
        missing.len()
    }
}

impl CatStore {
    fn keys(&self, prefix: &str) -> Vec<DocId> {
        self.files
            .lock()
            .unwrap()
            .keys()
            .filter(|k| k.starts_with(prefix))
            .map(DocId::new)
            .collect()
    }
}

/// A catalog built from every file in `store`, as napkin-web's first pass
/// builds it: thin cards, rich halves derived, ready.
fn rebuild(store: &CatStore) {
    let files: Vec<(String, Vec<u8>, Stamp)> = store
        .files
        .lock()
        .unwrap()
        .iter()
        .map(|(p, (b, s))| (p.clone(), b.clone(), *s))
        .collect();
    for p in store.catalog.paths() {
        store.catalog.remove(&p);
    }
    for (p, b, s) in files {
        feed(&store.catalog, &p, &b, Some(s));
        if p.starts_with("docs/") {
            let v = Version::of_archive(&b);
            let doc = Document::from_bytes(DocId::new(p.clone()), b).unwrap();
            store.catalog.set_rich(&p, &v, Card::derive(&doc));
            store
                .catalog
                .set_validated(&p, &v, Card::validation_of(&doc));
        }
    }
    store.catalog.set_ready(true);
}

// ── The library ─────────────────────────────────────────────────────────────

const BRAND: &str = "ie.napkin.brand";
const BRIEF: &str = "ie.napkin.brief";
const RESEARCH: &str = "ie.napkin.research";
const DECK: &str = "ie.napkin.deck-maker";

fn root() -> std::path::PathBuf {
    std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn base(title: &str, schema: Option<String>) -> ClanFile {
    ClanFile::from_bytes(
        create(CreateOptions {
            title: title.into(),
            brief: "fixture".into(),
            document_type: None,
            no_render: false,
            schema,
        })
        .unwrap(),
    )
    .unwrap()
}

fn template(
    app_id: &str,
    name: &str,
    attach: Option<AttachSpec>,
    spinoff: Option<SpinoffSpec>,
    schema: Option<String>,
) -> Vec<u8> {
    make_template(
        &base(name, schema),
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
            spinoff,
            attach,
        },
        MakeTemplateOptions::default(),
    )
    .unwrap()
}

fn accepts(apps: &[&str], many: &[&str]) -> AttachSpec {
    AttachSpec {
        accepts: apps.iter().map(|s| s.to_string()).collect(),
        many: many.iter().map(|s| s.to_string()).collect(),
        ..Default::default()
    }
}

fn upstream_from(apps: &[&str]) -> SpinoffSpec {
    SpinoffSpec {
        accepts: apps.iter().map(|s| s.to_string()).collect(),
        upstream: true,
        ..Default::default()
    }
}

fn aoife() -> Ctx {
    Ctx::new(Actor::human("aoife").unwrap())
}

fn tom() -> Ctx {
    Ctx::new(Actor::human("tom").unwrap())
}

fn in_org(ctx: Ctx, org: &str) -> Ctx {
    ctx.with_scope(Scope {
        org: Some(org.into()),
        brand: None,
    })
}

/// Replace `id`'s `shared/data.yaml` with `yaml`.
fn set_data(store: &CatStore, id: &DocId, yaml: &str) {
    let clan = ClanFile::from_bytes(store.read(id).unwrap()).unwrap();
    let mut b = ClanBuilder::new(clan.manifest().clone());
    for (path, bytes) in clan.read_all_entries().unwrap() {
        if path == "manifest.yaml" || path == "shared/data.yaml" {
            continue;
        }
        b.add_entry(path, bytes);
    }
    b.add_entry("shared/data.yaml", yaml.as_bytes().to_vec());
    let at = store.version(id).unwrap();
    store
        .apply(&Change::replace(id.clone(), at, b.build().unwrap()))
        .unwrap();
}

fn attach(store: &CatStore, ctx: &Ctx, doc: &DocId, source_document_id: &str) {
    let d = Document::load(store, doc.clone()).unwrap();
    let (change, _) =
        library::attach_change(store, ctx, &d, source_document_id, AttachMode::Attach).unwrap();
    store.apply(&change).unwrap();
}

fn document_id(store: &CatStore, id: &DocId) -> String {
    ClanFile::from_bytes(store.read(id).unwrap())
        .unwrap()
        .document_id()
        .to_string()
}

/// The first Brand Clan of `client`, by path.
fn brand_of(s: &CatStore, client: &clients::ClientRecord) -> DocId {
    s.documents()
        .into_iter()
        .find(|id| {
            let c = ClanFile::from_bytes(s.read(id).unwrap()).unwrap();
            let m = c.manifest();
            m.app.as_ref().is_some_and(|a| a.app_id == BRAND)
                && m.client.as_ref().map(|r| r.id.as_str()) == Some(client.id.as_str())
        })
        .unwrap()
}

struct Lib {
    store: Arc<CatStore>,
    research: DocId,
    brief_from_research: DocId,
    brief: DocId,
    deck: DocId,
    tidewell: clients::ClientRecord,
    acme: clients::ClientRecord,
}

/// A tenant's library with everything the routes tell apart: clients and
/// their Brand Clans, a research, a brief spun off from it, a brief linking
/// a Brand Clan and the research, a deck spun off from that brief, a blank
/// document, a document whose data names an unregistered client, another
/// tenant's document, a template kept as a document, and two documents
/// sharing one document id.
fn library() -> Lib {
    let store = CatStore::new();
    let s: &CatStore = &store;
    let brand_schema =
        std::fs::read_to_string(root().join("app/templates/brand-clan/schema.json")).unwrap();
    install_app(
        s,
        template(BRAND, "Brand Clan", None, None, Some(brand_schema)),
    )
    .unwrap();
    install_app(
        s,
        template(
            RESEARCH,
            "Research",
            Some(accepts(&[BRIEF], &[])),
            None,
            None,
        ),
    )
    .unwrap();
    install_app(
        s,
        template(
            BRIEF,
            "Brief",
            Some(accepts(&[BRAND, RESEARCH], &[RESEARCH])),
            Some(upstream_from(&[RESEARCH])),
            None,
        ),
    )
    .unwrap();
    install_app(
        s,
        template(
            DECK,
            "Deck Maker",
            Some(accepts(&[BRIEF, RESEARCH, BRAND], &[])),
            Some(upstream_from(&[BRIEF])),
            None,
        ),
    )
    .unwrap();

    let tidewell = clients::create_client(s, &aoife(), "Tidewell", None).unwrap();
    let acme = clients::create_client(s, &aoife(), "Acme", None).unwrap();
    for (c, name) in [
        (&tidewell, "Zero"),
        (&tidewell, "Original"),
        (&acme, "Acme look"),
    ] {
        napkin_host::brand_clan::call_json(
            s,
            &aoife(),
            "create",
            &json!({"client_id": c.id, "name": name}),
        )
        .unwrap();
    }

    let research =
        create_instance_for(s, RESEARCH, Some("Market scan".into()), Some(&tidewell)).unwrap();
    set_data(
        s,
        &research,
        "summary: tides\nselection:\n  contested: []\n",
    );
    let brief_from_research = library::spinoff_document(s, &research, BRIEF, None, None).unwrap();

    let brief =
        create_instance_for(s, BRIEF, Some("Launch brief".into()), Some(&tidewell)).unwrap();
    let zero = brand_of(s, &tidewell);
    attach(s, &aoife(), &brief, &document_id(s, &zero));
    attach(s, &aoife(), &brief, &document_id(s, &research));
    let deck = library::spinoff_document(s, &brief, DECK, None, None).unwrap();

    // A blank research of no client, and one of Acme.
    library::create_instance(s, RESEARCH, None).unwrap();
    create_instance_for(s, RESEARCH, None, Some(&acme)).unwrap();
    // Data that names a client the registry does not have.
    let legacy = library::create_instance(s, BRIEF, Some("Old work".into())).unwrap();
    set_data(s, &legacy, "client: Old Co\n");
    // Another tenant's brief: its decisions carry org t2.
    let theirs = library::create_instance(s, BRIEF, Some("Their brief".into())).unwrap();
    attach(s, &in_org(tom(), "t2"), &theirs, &document_id(s, &research));
    // A template kept as a document is not work.
    s.apply(&Change::create(
        DocId::new("docs/kept-template.clan"),
        template("ie.napkin.kept", "Kept", None, None, None),
    ))
    .unwrap();
    // The same document twice (an upload): the first by path is the one used.
    let copy = s.read(&research).unwrap();
    s.apply(&Change::create(DocId::new("docs/zz-copy.clan"), copy))
        .unwrap();

    Lib {
        store,
        research,
        brief_from_research,
        brief,
        deck,
        tidewell,
        acme,
    }
}

// ── Every route, both ways ──────────────────────────────────────────────────

/// What every library-wide route answers for `doc` as `ctx`, as JSON.
fn answers(store: &CatStore, ctx: &Ctx, doc: &DocId, clients_: &[&str]) -> Value {
    let d = Document::load(store, doc.clone()).unwrap();
    let mut out = serde_json::Map::new();
    out.insert(
        "attach_targets".into(),
        serde_json::to_value(library::attach_targets(store, ctx, &d)).unwrap(),
    );
    out.insert("related".into(), library::related(store, ctx, &d));
    out.insert("upstream".into(), library::upstream_status(store, ctx, &d));
    let ids = napkin_host::ops::read::upstream_ids_of(&d);
    let found: Vec<Option<String>> = ids
        .iter()
        .map(|id| library::find_upstream(store, ctx, &d, id).map(|p| p.id().to_string()))
        .collect();
    out.insert("find_upstream".into(), json!(found));
    let spec = d
        .clan()
        .manifest()
        .app
        .as_ref()
        .and_then(|a| a.attach.clone())
        .unwrap_or_default();
    let mut links = Vec::new();
    for app in &spec.accepts {
        for id in store.documents() {
            let c = ClanFile::from_bytes(store.read(&id).unwrap()).unwrap();
            if c.manifest().app.as_ref().is_some_and(|a| &a.app_id == app) {
                let r = library::attach_change(store, ctx, &d, c.document_id(), AttachMode::Attach);
                links.push(json!({"id": c.document_id(), "ok": r.as_ref().map(|(_, v)| v["document_id"].clone()).map_err(|e| e.status).ok(), "err": r.err().map(|e| e.status)}));
            }
        }
    }
    let r = library::attach_change(store, ctx, &d, "no-such-document", AttachMode::Attach);
    links.push(json!({"missing": r.err().map(|e| e.status)}));
    out.insert("attach_change".into(), json!(links));
    let _ = clients_;
    Value::Object(out)
}

/// What the tenant-wide routes answer, as JSON.
fn tenant_answers(store: &CatStore, clients_: &[&str]) -> Value {
    let mut out = serde_json::Map::new();
    let mut filters = vec![LibraryFilter::default()];
    for c in clients_ {
        filters.push(LibraryFilter {
            client: Some(c.to_string()),
            app: None,
        });
    }
    for a in [BRIEF, RESEARCH, DECK, BRAND] {
        filters.push(LibraryFilter {
            client: None,
            app: Some(a.into()),
        });
    }
    for (i, f) in filters.iter().enumerate() {
        let l = scan_library(store, &LibraryCache::new(), f);
        out.insert(format!("library{i}"), serde_json::to_value(&l).unwrap());
    }
    out.insert(
        "recent".into(),
        serde_json::to_value(scan_recent(store)).unwrap(),
    );
    out.insert(
        "legacy_names".into(),
        json!(clients::legacy_names(store).unwrap()),
    );
    let mut blanks = Vec::new();
    for a in [BRIEF, RESEARCH, DECK, BRAND] {
        for c in [None].into_iter().chain(clients_.iter().map(|c| Some(*c))) {
            blanks.push(json!(
                library::blank_instance_for(store, a, c).map(|d| d.to_string())
            ));
        }
    }
    out.insert("blank_instance".into(), json!(blanks));
    for c in clients_ {
        let list =
            napkin_host::brand_clan::call_json(store, &aoife(), "list", &json!({"client_id": c}))
                .unwrap();
        out.insert(format!("brands_{c}"), list.clone());
        for item in list["items"].as_array().unwrap() {
            let path = item["path"].as_str().unwrap();
            let got =
                napkin_host::brand_clan::call_json(store, &aoife(), "get", &json!({"path": path}));
            out.insert(
                format!("brand_{path}"),
                got.map(|v| v["used_by"].clone()).unwrap_or(Value::Null),
            );
        }
    }
    Value::Object(out)
}

fn assert_same(store: &CatStore, clients_: &[&str]) {
    let ctxs = [
        Ctx::local(),
        aoife(),
        in_org(aoife(), "t1"),
        in_org(tom(), "t2"),
    ];
    let tenant_scan = store.with_catalog(false, || tenant_answers(store, clients_));
    let tenant_cat = store.with_catalog(true, || tenant_answers(store, clients_));
    assert_eq!(tenant_cat, tenant_scan, "tenant-wide routes");
    for doc in store.doc_ids() {
        for ctx in &ctxs {
            let scan = store.with_catalog(false, || answers(store, ctx, &doc, clients_));
            let cat = store.with_catalog(true, || answers(store, ctx, &doc, clients_));
            assert_eq!(cat, scan, "{doc} as {}", ctx.actor);
        }
    }
}

#[test]
fn from_clan_matches_the_scan() {
    let lib = library();
    let clients_ = [lib.tidewell.id.as_str(), lib.acme.id.as_str()];
    // Built afresh from the files, as a first pass would.
    rebuild(&lib.store);
    assert_same(&lib.store, &clients_);

    // The library is not a trivial one: each route has something to say.
    let s: &CatStore = &lib.store;
    s.on.store(true, Ordering::SeqCst);
    let brief = Document::load(s, lib.brief.clone()).unwrap();
    let research = Document::load(s, lib.research.clone()).unwrap();
    let deck = Document::load(s, lib.deck.clone()).unwrap();
    let t1 = in_org(aoife(), "t1");
    assert!(library::attach_targets(s, &t1, &brief).len() >= 3);
    let downstream = library::related(s, &t1, &research)["downstream"]
        .as_array()
        .unwrap()
        .len();
    assert!(downstream >= 2, "made into a brief, linked into another");
    assert!(
        library::related(s, &t1, &research)["downstream"]
            .as_array()
            .unwrap()
            .iter()
            .all(|d| d["title"] != "Their brief"),
        "another tenant's document is not listed"
    );
    assert!(!library::upstream_status(s, &t1, &deck)["upstream"]
        .as_array()
        .unwrap()
        .is_empty());
    let listed = scan_library(s, &LibraryCache::new(), &LibraryFilter::default()).items;
    assert!(listed.len() >= 5);
    assert!(
        listed.iter().all(|i| i.title != "Kept"),
        "a template is not work"
    );
    assert!(clients::legacy_names(s)
        .unwrap()
        .iter()
        .any(|(n, _)| n == "Old Co"));
    assert!(library::blank_instance_for(s, RESEARCH, None).is_some());
    assert!(library::blank_instance_for(s, RESEARCH, Some(&lib.acme.id)).is_some());
    s.on.store(false, Ordering::SeqCst);

    // Every fixture CLAN file under test-sandbox/, each in a library of its own.
    let mut fixtures = Vec::new();
    collect_clans(&root().join("test-sandbox"), &mut fixtures);
    for f in fixtures {
        let store = CatStore::new();
        store.put("docs/fixture.clan", std::fs::read(&f).unwrap());
        rebuild(&store);
        assert_same(&store, &[]);
    }
}

fn collect_clans(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    for e in rd.flatten() {
        let p = e.path();
        if p.is_dir() {
            collect_clans(&p, out);
        } else if p.extension().and_then(|x| x.to_str()) == Some("clan") {
            out.push(p);
        }
    }
}

#[test]
fn the_write_path_keeps_the_catalog_equal_to_the_scan() {
    // No rebuild: only the cards each write made, rich halves worked out by
    // the routes as they find them missing.
    let lib = library();
    let clients_ = [lib.tidewell.id.as_str(), lib.acme.id.as_str()];
    lib.store.catalog.set_ready(true);
    assert_same(&lib.store, &clients_);

    // More writes: an edit, a link, a new document.
    let s: &CatStore = &lib.store;
    set_data(s, &lib.research, "summary: tides turned\n");
    let zero = brand_of(s, &lib.tidewell);
    attach(
        s,
        &aoife(),
        &lib.brief_from_research,
        &document_id(s, &zero),
    );
    library::create_instance(s, DECK, Some("Second deck".into())).unwrap();
    assert_same(s, &clients_);

    // A document removed behind the catalog's back is gone from both, once
    // the catalog hears of it.
    let gone = lib.brief_from_research.clone();
    lib.store.files.lock().unwrap().remove(gone.as_str());
    lib.store.catalog.remove(gone.as_str());
    assert_same(s, &clients_);
}

// ── Reads ───────────────────────────────────────────────────────────────────

#[test]
fn a_warm_catalog_reads_no_document_for_the_library_and_attach_targets() {
    let lib = library();
    rebuild(&lib.store);
    let s: &CatStore = &lib.store;
    s.on.store(true, Ordering::SeqCst);
    let d = Document::load(s, lib.brief.clone()).unwrap();
    let before = s.reads();
    scan_library(s, &LibraryCache::new(), &LibraryFilter::default());
    library::attach_targets(s, &aoife(), &d);
    library::attach_targets(s, &aoife(), &d);
    assert_eq!(
        s.reads(),
        before,
        "the library and attach targets read 0 documents"
    );

    // upstream reads exactly its named ancestors once, then nothing.
    let deck = Document::load(s, lib.deck.clone()).unwrap();
    let before = s.reads();
    library::upstream_status(s, &aoife(), &deck);
    let ancestors = napkin_host::ops::read::upstream_ids_of(&deck).len();
    assert!(
        s.reads() - before <= ancestors,
        "only the named ancestors are read"
    );
    let before = s.reads();
    library::upstream_status(s, &aoife(), &deck);
    library::related(s, &aoife(), &deck);
    assert_eq!(s.reads(), before, "a memo hit reads nothing");
}

#[test]
fn a_cold_catalog_never_answers() {
    let lib = library();
    let s: &CatStore = &lib.store;
    s.on.store(true, Ordering::SeqCst);
    // Cards are there, but the catalog was never marked ready: routes scan.
    assert!(!s.catalog.ready());
    let before = s.reads();
    scan_library(s, &LibraryCache::new(), &LibraryFilter::default());
    assert!(s.reads() > before, "a cold catalog scans");

    // An empty catalog that is not ready answers as the scan does.
    s.catalog.set_ready(false);
    for p in s.catalog.paths() {
        s.catalog.remove(&p);
    }
    let scan = s.with_catalog(false, || {
        scan_library(s, &LibraryCache::new(), &LibraryFilter::default())
    });
    let cold = scan_library(s, &LibraryCache::new(), &LibraryFilter::default());
    assert_eq!(cold, scan);
}

#[test]
fn a_parent_edit_then_the_child_reads_changed() {
    let lib = library();
    rebuild(&lib.store);
    let s: &CatStore = &lib.store;
    s.on.store(true, Ordering::SeqCst);
    let child = Document::load(s, lib.brief_from_research.clone()).unwrap();
    let first = library::upstream_status(s, &aoife(), &child);
    assert_eq!(first["upstream"][0]["status"], "current");
    set_data(s, &lib.research, "summary: a new finding\n");
    let after = library::upstream_status(s, &aoife(), &child);
    assert_eq!(after["upstream"][0]["status"], "changed");
    let scan = s.with_catalog(false, || library::upstream_status(s, &aoife(), &child));
    assert_eq!(after, scan);
}

#[test]
fn a_document_the_catalog_has_not_heard_of_is_found_by_a_rescan() {
    let lib = library();
    rebuild(&lib.store);
    let s: &CatStore = &lib.store;
    s.on.store(true, Ordering::SeqCst);
    // The research is written by another process: the catalog never heard.
    s.feed.store(false, Ordering::SeqCst);
    let bytes = s.read(&lib.research).unwrap();
    s.catalog.remove(lib.research.as_str());
    s.catalog.remove("docs/zz-copy.clan");
    s.put(lib.research.as_str(), bytes);
    s.feed.store(true, Ordering::SeqCst);
    let child = Document::load(s, lib.brief_from_research.clone()).unwrap();
    let rid = document_id(s, &lib.research);
    let found = library::find_upstream(s, &aoife(), &child, &rid);
    assert_eq!(found.map(|d| d.id().clone()), Some(lib.research.clone()));
    assert!(s.rescans.load(Ordering::SeqCst) > 0);
    // A document that is nowhere is not found, after one more look.
    let rescans = s.rescans.load(Ordering::SeqCst);
    assert!(library::find_upstream(s, &aoife(), &child, "nowhere").is_none());
    assert_eq!(s.rescans.load(Ordering::SeqCst), rescans + 1);
}

// ── The open path ───────────────────────────────────────────────────────────

#[test]
fn an_open_skips_the_hash_and_validation_only_on_a_matching_stamp() {
    let lib = library();
    rebuild(&lib.store);
    let s = lib.store.clone();
    let doc = lib.brief.clone();
    let version = s.version(&doc).unwrap();
    let open = |on: bool| {
        s.with_catalog(on, || {
            let session = Session::new(s.clone() as Arc<dyn DocStore>);
            serde_json::to_value(session.open(doc.clone()).unwrap()).unwrap()
        })
    };
    assert_eq!(open(true), open(false), "the same answer either way");

    // The validation the catalog recorded is the one told.
    assert!(s
        .catalog
        .set_validated(doc.as_str(), &version, "from the catalog".into()));
    assert_eq!(open(true)["validation"], "from the catalog");
    assert_ne!(open(false)["validation"], "from the catalog");

    // A card whose stamp is not the file's is not trusted for the version.
    let mut card = (*s.catalog.card(doc.as_str()).unwrap()).clone();
    card.stamp = Some(Stamp {
        inode: 0,
        size: 0,
        mtime_ns: 0,
    });
    card.version = "sha256:not-these-bytes".into();
    s.catalog.upsert(card);
    let reopened = open(true);
    assert_eq!(reopened["manifest"]["sha256"], version.as_str());
}

// ── The decision view, once per version ─────────────────────────────────────

#[test]
fn decisions_cached_equal_uncached_for_two_viewers() {
    let lib = library();
    let s = lib.store.clone();
    let session = Session::new(s.clone() as Arc<dyn DocStore>);
    session.open(lib.brief.clone()).unwrap();
    for viewer in [aoife(), tom()] {
        let v = viewer.actor.as_str().to_string();
        let uncached = session
            .read(|d| decisions_for(d, Some(&v)))
            .map(|x| serde_json::to_value(x).unwrap())
            .unwrap();
        for _ in 0..2 {
            let mut cached = (*session.decisions_view().unwrap()).clone();
            mark_viewer(&mut cached, Some(&v));
            assert_eq!(serde_json::to_value(cached).unwrap(), uncached, "{v}");
        }
    }
    // aoife made the links, so she reads "You" and tom does not.
    let mut a = (*session.decisions_view().unwrap()).clone();
    mark_viewer(&mut a, Some(aoife().actor.as_str()));
    assert!(a.decisions.iter().any(|b| b.who.you));
    let mut t = (*session.decisions_view().unwrap()).clone();
    mark_viewer(&mut t, Some(tom().actor.as_str()));
    assert!(t.decisions.iter().all(|b| !b.who.you));
}

#[test]
fn the_agent_context_is_the_same_cached() {
    let lib = library();
    let s = lib.store.clone();
    let session = Session::new(s.clone() as Arc<dyn DocStore>);
    session.open(lib.deck.clone()).unwrap();
    let direct = session
        .read(|d| Ok(napkin_host::ops::read::clan_context_for_agent(d)))
        .unwrap();
    assert_eq!(session.clan_context_for_agent(), direct);
    assert_eq!(session.clan_context_for_agent(), direct);
}

// ── The deriver's source guard ──────────────────────────────────────────────

#[test]
fn the_deriver_source_hash_is_recorded() {
    let now = deriver_src_hash(include_str!("../src/catalog.rs"));
    assert_eq!(
        now, DERIVER_SRC_HASH,
        "catalog.rs changed. If what a card says about a file changed, bump \
         DERIVER_VERSION (or CARD_SCHEMA, for the card's shape); then set \
         DERIVER_SRC_HASH to {now}"
    );
}

// ── The catalog's own bookkeeping ───────────────────────────────────────────

fn card_of(path: &str, bytes: &[u8]) -> Card {
    Card::thin_from_bytes(path, bytes, Version::of_archive(bytes), None, None).unwrap()
}

#[test]
fn indexes_follow_upserts_and_removals_and_ties_go_to_the_smaller_path() {
    let lib = library();
    let s: &CatStore = &lib.store;
    let cat = Catalog::new();
    let bytes = s.read(&lib.research).unwrap();
    let rid = document_id(s, &lib.research);
    // Inserted out of order: the answer is by path, whatever the order.
    cat.upsert(card_of("docs/b.clan", &bytes));
    cat.upsert(card_of("docs/a.clan", &bytes));
    let paths: Vec<String> = cat
        .by_document_id(&rid)
        .iter()
        .map(|c| c.path.clone())
        .collect();
    assert_eq!(paths, ["docs/a.clan", "docs/b.clan"]);
    assert_eq!(cat.by_app(RESEARCH).len(), 2);

    // A child is indexed under each document it was made from or links.
    let deck = s.read(&lib.deck).unwrap();
    let brief_id = document_id(s, &lib.brief);
    cat.upsert(card_of("docs/deck.clan", &deck));
    assert_eq!(cat.children_of(&brief_id).len(), 1);

    // Writing a document moves its app's generation; removing it unindexes it.
    let g = cat.app_gen(RESEARCH);
    cat.remove("docs/a.clan");
    assert!(cat.app_gen(RESEARCH) > g);
    assert_eq!(cat.by_document_id(&rid).len(), 1);
    cat.remove("docs/deck.clan");
    assert!(cat.children_of(&brief_id).is_empty());
    assert!(cat.by_app(DECK).is_empty());
}

#[test]
fn a_rich_half_is_kept_only_for_the_version_it_was_derived_from() {
    let lib = library();
    let s: &CatStore = &lib.store;
    let cat = Catalog::new();
    let bytes = s.read(&lib.brief).unwrap();
    let v = Version::of_archive(&bytes);
    let doc = Document::from_bytes(lib.brief.clone(), bytes.clone()).unwrap();
    cat.upsert(card_of("docs/x.clan", &bytes));
    assert!(!cat.set_rich(
        "docs/x.clan",
        &Version::new("sha256:other"),
        Card::derive(&doc)
    ));
    assert!(cat.set_rich("docs/x.clan", &v, Card::derive(&doc)));
    assert!(cat.set_validated("docs/x.clan", &v, "ok".into()));
    assert_eq!(cat.validated(&v).as_deref(), Some("ok"));
    // The same bytes again keep it; other bytes do not.
    cat.upsert(card_of("docs/x.clan", &bytes));
    assert!(cat.card("docs/x.clan").unwrap().rich_current().is_some());
    let other = s.read(&lib.deck).unwrap();
    cat.upsert(card_of("docs/x.clan", &other));
    assert!(cat.card("docs/x.clan").unwrap().rich_current().is_none());
    assert_eq!(cat.validated(&v), None);
}

#[test]
fn a_derived_card_says_what_the_scan_works_out() {
    let lib = library();
    let s: &CatStore = &lib.store;
    for id in s.documents() {
        let bytes = s.read(&id).unwrap();
        let doc = Document::from_bytes(id.clone(), bytes.clone()).unwrap();
        let rich = Card::derive(&doc);
        let view = napkin_host::ops::decisions::decisions(&doc).unwrap();
        assert_eq!(rich.locked, view.lock.locked, "{id}");
        if view.problem.is_none() {
            let state = rich.state.unwrap();
            assert_eq!(state.locked, view.lock.locked, "{id}");
        }
        let card = card_of(id.as_str(), &bytes);
        let clan = ClanFile::from_bytes(bytes).unwrap();
        let looks: Vec<String> = clan
            .manifest()
            .app
            .as_ref()
            .and_then(|a| s.catalog.app(s.app_template(&a.app_id).as_str()))
            .map(|t| t.looks.clone())
            .unwrap_or_default();
        assert_eq!(
            card.is_blank_with(&looks),
            library::is_blank_in(s, &clan),
            "{id}"
        );
    }
}

#[test]
fn memos_are_bounded() {
    let cat = Catalog::new();
    for i in 0..(napkin_host::catalog::MEMO_CAP + 50) {
        cat.set_upstream_memo(
            &format!("docs/{i}.clan"),
            napkin_host::catalog::UpstreamMemo {
                version: String::new(),
                org: None,
                ids: Vec::new(),
                parents: Vec::new(),
                value: Arc::new(Value::Null),
            },
        );
    }
    assert!(
        cat.upstream_memo("docs/0.clan").is_none(),
        "the oldest went"
    );
    assert!(cat
        .upstream_memo(&format!(
            "docs/{}.clan",
            napkin_host::catalog::MEMO_CAP + 49
        ))
        .is_some());
}

#[test]
fn an_older_read_never_puts_back_a_card_a_writer_moved_past() {
    let lib = library();
    let s: &CatStore = &lib.store;
    let cat = Catalog::new();
    let old = s.read(&lib.research).unwrap();
    let new = s.read(&lib.brief).unwrap();
    let stamped = |bytes: &[u8], mtime_ns: i64| {
        Card::thin_from_bytes(
            "docs/x.clan",
            bytes,
            Version::of_archive(bytes),
            Some(Stamp {
                inode: mtime_ns as u64,
                size: bytes.len() as u64,
                mtime_ns,
            }),
            None,
        )
        .unwrap()
    };
    // The writer's card (later file) is in; a read from before it comes late.
    cat.upsert(stamped(&new, 20));
    let (held, put) = cat.upsert_fresher(stamped(&old, 10));
    assert!(!put);
    assert_eq!(held.version, Version::of_archive(&new).as_str());
    // A later read does replace it.
    let (_, put) = cat.upsert_fresher(stamped(&old, 30));
    assert!(put);
}
