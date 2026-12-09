// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Slim steps 1 and 2, the read side (decided 2026-12-08, 2026-12-09): a
//! document a workspace keeps slim — its page a link into the file store, its
//! projection left out and computed from its members — opens, shows, exports
//! and downloads exactly as the whole document it was made from. A document
//! never slimmed reads as before.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};

use clan_sdk::{
    create, make_template, AppInfo, ClanBuilder, ClanFile, CreateOptions, Decision,
    MakeTemplateOptions,
};
use napkin_host::blobs::testing::MemBlobs;
use napkin_host::frame::Reach;
use napkin_host::ops::assemble::{assemble, Members};
use napkin_host::ops::read::data_json;
use napkin_host::store::BlobStore;
use napkin_host::view::{self, slim_eligible, slim_form};
use napkin_host::{
    create_instance, install_app, Change, DocId, DocStore, Document, HostError, HostResult,
    Library, PartStore, Session, Version,
};
use serde_json::{json, Value};

const APP: &str = "ie.napkin.brief-maker";
const PAGE: &str = "human/index.html";
const DATA: &str = "shared/data.yaml";
const NOW: &str = "2026-12-08T10:00:00Z";
/// When the fact below was pinned: the save that wrote the members, so the
/// projection it stored was built then, and a computed one says the same.
const PINNED: &str = "2026-09-21T09:00:04Z";
/// Brief Maker's schema: its projection must hold `built_from`, `pins` and
/// `findings`, and nothing else.
const SCHEMA: &str = include_str!("../../../app/templates/brief-maker/schema.json");

#[derive(Default)]
struct MemStore {
    files: Mutex<HashMap<String, Vec<u8>>>,
    blobs: MemBlobs,
}

impl PartStore for MemStore {
    fn read(&self, id: &DocId) -> HostResult<Vec<u8>> {
        self.files
            .lock()
            .unwrap()
            .get(id.as_str())
            .cloned()
            .ok_or_else(|| HostError::not_found(format!("no such document: {id}")))
    }
    fn exists(&self, id: &DocId) -> bool {
        self.files.lock().unwrap().contains_key(id.as_str())
    }
    fn apply(&self, change: &Change) -> HostResult<Version> {
        self.files
            .lock()
            .unwrap()
            .insert(change.doc.to_string(), change.bytes.clone());
        Ok(change.archive_version())
    }
    fn blobs(&self) -> Option<&dyn BlobStore> {
        Some(&self.blobs)
    }
}

impl Library for MemStore {
    fn app_candidates(&self) -> Vec<DocId> {
        let mut v: Vec<DocId> = self
            .files
            .lock()
            .unwrap()
            .keys()
            .filter(|k| k.starts_with("apps/"))
            .map(DocId::new)
            .collect();
        v.sort();
        v
    }
    fn app_template(&self, app_id: &str) -> DocId {
        DocId::new(format!("apps/{app_id}/app.clan"))
    }
    fn documents(&self) -> Vec<DocId> {
        self.files
            .lock()
            .unwrap()
            .keys()
            .filter(|k| k.starts_with("docs/"))
            .map(DocId::new)
            .collect()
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
}

impl MemStore {
    fn put(&self, id: &DocId, bytes: Vec<u8>) {
        self.files.lock().unwrap().insert(id.to_string(), bytes);
    }
    fn get(&self, id: &DocId) -> Vec<u8> {
        self.files.lock().unwrap()[id.as_str()].clone()
    }
}

/// An installed Brief Maker of `version`, with Brief Maker's schema and a page
/// that names its version.
fn template(app_id: &str, version: &str) -> Vec<u8> {
    let base = create(CreateOptions {
        title: "Brief Maker".into(),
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
             <body><h1>VIEW {version}</h1><p data-bind=\"projection\"></p></body></html>"
        )
        .into_bytes(),
    );
    let with_view = ClanFile::from_bytes(b.build().unwrap()).unwrap();
    make_template(
        &with_view,
        AppInfo {
            home: None,
            name: "Brief Maker".into(),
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

/// A whole document: an instance of the template, with members and the
/// projection built from them, as every save writes it with `slim_summary`
/// off. Saved when its fact was pinned.
fn whole_doc(store: &MemStore) -> (DocId, Vec<u8>) {
    let id = create_instance(store, APP, Some("Acme".into())).unwrap();
    let clan = ClanFile::from_bytes(store.get(&id)).unwrap();
    let data: Value = serde_yaml::from_slice(&clan.read_entry(DATA).unwrap()).unwrap();
    let bytes = assemble(
        &clan,
        data,
        members(),
        vec![Decision::new("tester", "pinned", "the rationale", NOW)],
        "members",
        PINNED,
        true,
    )
    .unwrap();
    store.put(&id, bytes.clone());
    (id, bytes)
}

struct Fixture {
    store: Arc<MemStore>,
    whole: DocId,
    slim: DocId,
}

impl Fixture {
    /// A whole document and its slim twin. With `installed`, the library
    /// still holds the app, so both are shown with its view; without, each
    /// is shown with the page it carries (the slim one's, a link).
    fn new(installed: bool) -> Self {
        let store = Arc::new(MemStore::default());
        install_app(&*store, template(APP, "1.0.0")).unwrap();
        let (whole, bytes) = whole_doc(&store);
        let slim = DocId::new("docs/slim.clan");
        let page_out = slim_form(&bytes, &store.blobs).unwrap().unwrap();
        store.put(&slim, without_summary(&page_out));
        if !installed {
            store
                .files
                .lock()
                .unwrap()
                .remove(store.app_template(APP).as_str());
        }
        Fixture { store, whole, slim }
    }

    fn session(&self, id: &DocId) -> Session {
        let s = Session::new(self.store.clone() as Arc<dyn DocStore>);
        s.open(id.clone()).unwrap();
        s
    }
}

/// `bytes` with no projection in its data, serialised as `assemble` writes
/// data: what a save with `slim_summary` on stores.
fn without_summary(bytes: &[u8]) -> Vec<u8> {
    let clan = ClanFile::from_bytes(bytes.to_vec()).unwrap();
    let mut data = data_of(bytes);
    data.as_object_mut().unwrap().remove("projection").unwrap();
    let mut b = ClanBuilder::new(clan.manifest().clone());
    b.carry(&clan, |p| p != DATA).unwrap();
    b.add_entry(DATA, serde_yaml::to_string(&data).unwrap().into_bytes());
    b.build().unwrap()
}

fn data_of(bytes: &[u8]) -> Value {
    let clan = ClanFile::from_bytes(bytes.to_vec()).unwrap();
    serde_yaml::from_slice(&clan.read_entry(DATA).unwrap()).unwrap()
}

/// Every entry but the manifest, by path.
fn entries(bytes: &[u8]) -> BTreeMap<String, Vec<u8>> {
    ClanFile::from_bytes(bytes.to_vec())
        .unwrap()
        .read_all_entries()
        .unwrap()
        .into_iter()
        .filter(|(p, _)| p != "manifest.yaml")
        .collect()
}

#[test]
fn the_stored_form_is_slim() {
    let f = Fixture::new(true);
    let whole = f.store.get(&f.whole);
    let slim = f.store.get(&f.slim);
    let clan = ClanFile::from_bytes(slim.clone()).unwrap();

    // Step 1: the page is a link, its bytes once in the file store.
    assert!(!clan.has_entry(PAGE));
    let row = clan.manifest().file_by_path(PAGE).unwrap();
    assert!(row.linked);
    let page = ClanFile::from_bytes(whole.clone())
        .unwrap()
        .read_entry(PAGE)
        .unwrap();
    assert_eq!(
        row.sha256.as_deref(),
        Some(&*clan_sdk::hash::sha256_prefixed(&page))
    );
    assert_eq!(
        f.store.blobs.get(row.sha256.as_deref().unwrap()).unwrap(),
        page
    );

    // Step 2: no projection is stored; the one computed from the members is
    // the one the save stored, build time and all.
    let full = data_of(&whole)["projection"].clone();
    assert!(!full["pins"].as_object().unwrap().is_empty(), "{full}");
    assert!(data_of(&slim).get("projection").is_none());
    assert_eq!(view::computed_projection(&clan), Some(full));
    assert!(slim.len() < whole.len());

    assert!(view::kept_slim(&clan));
    assert!(!view::kept_slim(&ClanFile::from_bytes(whole).unwrap()));

    // Still a valid file: a linked page counts as present.
    let report = clan_sdk::validate(&clan);
    assert!(report.structural.is_empty(), "{:?}", report.structural);
    // And slimming it again changes nothing.
    assert!(slim_form(&slim, &f.store.blobs).unwrap().is_none());
}

#[test]
fn a_slim_document_shows_as_the_whole_one_with_its_own_view() {
    let f = Fixture::new(false);
    let (whole, slim) = (f.session(&f.whole), f.session(&f.slim));

    let opened = slim.open(f.slim.clone()).unwrap();
    assert!(opened.has_human_view);
    assert_eq!(opened.view_source, napkin_host::ViewSource::Document);
    assert!(
        !opened.validation.contains("missing"),
        "{}",
        opened.validation
    );

    assert_eq!(slim.human_html().unwrap(), whole.human_html().unwrap());
    let reach = || Reach::Origin("https://napkin.test/s/tok".into());
    assert_eq!(
        slim.frame_page("", reach()).unwrap(),
        whole.frame_page("", reach()).unwrap()
    );
    let doc = |id: &DocId| Document::from_bytes(id.clone(), f.store.get(id)).unwrap();
    assert_eq!(data_json(&doc(&f.slim)), data_json(&doc(&f.whole)));
    assert_eq!(
        slim.clan_context_for_agent()["data"]["projection"],
        whole.clan_context_for_agent()["data"]["projection"]
    );
}

#[test]
fn a_slim_document_shows_as_the_whole_one_with_the_library_view() {
    let f = Fixture::new(true);
    let (whole, slim) = (f.session(&f.whole), f.session(&f.slim));
    let opened = slim.open(f.slim.clone()).unwrap();
    assert!(opened.has_human_view);
    assert_eq!(opened.view_source, napkin_host::ViewSource::Library);
    assert_eq!(slim.human_html().unwrap(), whole.human_html().unwrap());
    assert!(slim.human_html().unwrap().contains("VIEW 1.0.0"));
}

#[test]
fn what_leaves_the_workspace_is_whole() {
    for installed in [false, true] {
        let f = Fixture::new(installed);
        let (whole, slim) = (f.session(&f.whole), f.session(&f.slim));
        let handed = slim.raw_bytes().unwrap();
        let clan = ClanFile::from_bytes(handed.clone()).unwrap();
        assert!(clan.manifest().files.iter().all(|r| !r.linked));
        assert!(clan_sdk::validate(&clan).structural.is_empty());
        assert_eq!(entries(&handed), entries(&whole.raw_bytes().unwrap()));
        assert_eq!(data_of(&handed), data_of(&f.store.get(&f.whole)));
        // Every row names the bytes it holds.
        for row in &clan.manifest().files {
            if let Ok(bytes) = clan.read_entry(&row.path) {
                assert_eq!(
                    row.sha256.as_deref(),
                    Some(&*clan_sdk::hash::sha256_prefixed(&bytes)),
                    "{}",
                    row.path
                );
            }
        }
        assert_eq!(
            slim.compose_export(true, false).unwrap().0,
            whole.compose_export(true, false).unwrap().0,
        );
        // The stored document is not touched.
        assert!(!ClanFile::from_bytes(f.store.get(&f.slim))
            .unwrap()
            .has_entry(PAGE));
    }
}

#[test]
fn a_document_never_slimmed_is_handed_out_as_stored() {
    let f = Fixture::new(false);
    let whole = f.session(&f.whole);
    assert_eq!(whole.raw_bytes().unwrap(), f.store.get(&f.whole));
    // Twice: the second answer comes from the cache, and is the same.
    assert_eq!(whole.raw_bytes().unwrap(), f.store.get(&f.whole));
}

#[test]
fn a_new_version_is_handed_out_anew() {
    let f = Fixture::new(false);
    let slim = f.session(&f.slim);
    let first = slim.raw_bytes().unwrap();
    slim.set_title("Renamed").unwrap();
    let second = slim.raw_bytes().unwrap();
    assert_ne!(first, second);
    assert_eq!(
        ClanFile::from_bytes(second).unwrap().manifest().title,
        "Renamed"
    );
}

#[test]
fn a_missing_page_file_refuses_naming_it() {
    let f = Fixture::new(false);
    let sha = ClanFile::from_bytes(f.store.get(&f.slim))
        .unwrap()
        .manifest()
        .file_by_path(PAGE)
        .unwrap()
        .sha256
        .clone()
        .unwrap();
    f.store.blobs.remove(&sha).unwrap();
    let slim = Session::new(f.store.clone() as Arc<dyn DocStore>);
    slim.open(f.slim.clone()).unwrap();
    let err = slim.human_html().unwrap_err().to_string();
    assert!(err.contains(PAGE) || err.contains(&sha), "{err}");
    assert!(slim.raw_bytes().is_err());
}

#[test]
fn a_summary_left_out_follows_its_members() {
    let f = Fixture::new(false);
    let clan = ClanFile::from_bytes(f.store.get(&f.slim)).unwrap();
    let mut b = ClanBuilder::new(clan.manifest().clone());
    b.carry(&clan, |p| p != "shared/facts.yaml").unwrap();
    b.add_entry("shared/facts.yaml", b"facts: []\n".to_vec());
    let changed = ClanFile::from_bytes(b.build().unwrap()).unwrap();
    let p = view::computed_projection(&changed).unwrap();
    assert_eq!(p["pins"], json!({}), "{p}");
    assert_eq!(
        p["built_from"]["facts_sha256"],
        clan_sdk::hash::sha256_prefixed(b"facts: []\n")
    );
    // A projection that is there is never replaced, whatever it says.
    let mut data = data_of(f.store.get(&f.whole).as_slice());
    let stored = data["projection"].clone();
    assert!(!view::with_summary(&changed, &mut data));
    assert_eq!(data["projection"], stored);
}

#[test]
fn a_saved_slim_document_still_meets_its_schema() {
    let f = Fixture::new(false);
    let slim = f.session(&f.slim);
    // A data patch merges into the stored data, which has no projection, and
    // the result is checked against Brief Maker's schema.
    slim.patch_data(
        &json!({ "patch": { "title": "Acme brief" }, "agent": "tester",
                 "action": "titled", "rationale": "test" })
        .to_string(),
    )
    .unwrap();
    // And members written again rebuild the projection whole.
    let clan = ClanFile::from_bytes(f.store.get(&f.slim)).unwrap();
    let data: Value = serde_yaml::from_slice(&clan.read_entry(DATA).unwrap()).unwrap();
    let again = assemble(&clan, data, members(), vec![], "members", NOW, true).unwrap();
    assert!(!data_of(&again)["projection"]["pins"]
        .as_object()
        .unwrap()
        .is_empty());
}

#[test]
fn only_eligible_documents_are_slimmed() {
    let store = MemStore::default();
    let whole = |app: &str| {
        let s = MemStore::default();
        install_app(&s, template(app, "1.0.0")).unwrap();
        let id = create_instance(&s, app, Some("Acme".into())).unwrap();
        s.get(&id)
    };
    for app in view::SLIM_APPS {
        let bytes = whole(app);
        assert!(slim_eligible(&ClanFile::from_bytes(bytes.clone()).unwrap()));
        assert!(slim_form(&bytes, &store.blobs).unwrap().is_some());
    }
    for app in ["ie.napkin.production", "ie.napkin.brand", "ie.napkin.other"] {
        let bytes = whole(app);
        assert!(slim_form(&bytes, &store.blobs).unwrap().is_none());
    }
    // An app template is never slimmed.
    let t = template(APP, "1.0.0");
    assert!(slim_form(&t, &store.blobs).unwrap().is_none());
    // Nor a page an agent drew.
    let bytes = whole(APP);
    let clan = ClanFile::from_bytes(bytes).unwrap();
    let mut b = ClanBuilder::new(clan.manifest().clone());
    b.manifest_mut().view.as_mut().unwrap().source = Some("agent".into());
    b.carry(&clan, |_| true).unwrap();
    let drawn = b.build().unwrap();
    assert!(slim_form(&drawn, &store.blobs).unwrap().is_none());
}

/// A slim document keeps its app's signature: shown with its own page (no
/// installed app to lend one, as when the app is retired or a major apart), it
/// has the host access the whole one has. The link must name the signed page.
#[test]
fn a_slim_document_keeps_its_signature() {
    let (private, public) = clan_sdk::generate_keypair();
    let store = MemStore::default();
    let tpl = ClanFile::from_bytes(template(APP, "1.0.0")).unwrap();
    install_app(&store, clan_sdk::sign_app(&tpl, &private, None).unwrap()).unwrap();
    let (id, whole) = whole_doc(&store);
    let slim = slim_form(&whole, &store.blobs).unwrap().unwrap();
    assert!(!ClanFile::from_bytes(slim.clone()).unwrap().has_entry(PAGE));

    let trusted = |bytes: &[u8]| {
        Document::from_bytes_with_key(id.clone(), bytes.to_vec(), &public)
            .unwrap()
            .document_trusted()
    };
    assert!(
        trusted(&whole),
        "an instance carries its template's signature"
    );
    assert!(trusted(&slim));

    // The same link, naming a page the app was not signed with.
    let clan = ClanFile::from_bytes(slim).unwrap();
    let mut manifest = clan.manifest().clone();
    let row = manifest.files.iter_mut().find(|f| f.path == PAGE).unwrap();
    row.sha256 = Some(
        store
            .blobs
            .put(b"<!doctype html><p>another page</p>")
            .unwrap(),
    );
    let mut b = ClanBuilder::new(manifest);
    b.carry(&clan, |_| true).unwrap();
    assert!(!trusted(&b.build().unwrap()));
}
