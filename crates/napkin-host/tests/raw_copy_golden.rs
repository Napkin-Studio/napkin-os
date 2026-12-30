// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! One golden per writer that carries members by raw copy
//! (features/slim-raw-copy.clan, flag `raw_copy`): each write is made twice
//! from the same starting state, with raw copy off and on, and the two
//! documents must hold the same thing member for member and validate clean.
//! Archive bytes may differ; what is minted per write (ids, clocks) is left
//! out of the comparison.
//!
//! The attach and back-reference writers are not repeated here: their own
//! suites (brand_clan, routes, ideation_spinoff) run with raw copy on under
//! `CLAN_RAW_COPY=1`, where the builder re-hashes every raw-copied member.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};

use clan_sdk::container::set_raw_copy;
use clan_sdk::{
    create, make_template, validate, AppInfo, ClanBuilder, ClanFile, CreateOptions, Decision,
    FileEntry, MakeTemplateOptions, MANIFEST_PATH,
};
use napkin_host::clients::{self, ClientPatch};
use napkin_host::ops::assemble::{assemble, Members};
use napkin_host::view::{resolve, served_archive};
use napkin_host::{
    create_instance, install_app, Change, Ctx, DocId, DocStore, Document, HostError, HostResult,
    Library, PartStore, Session, Version,
};
use serde_yaml::Value as Yaml;

const APP: &str = "ie.napkin.brief-maker";
const NOW: &str = "2026-12-08T10:00:00Z";

/// The switch is process-wide: every test here takes this first.
static SWITCH: Mutex<()> = Mutex::new(());

struct Switch(#[allow(dead_code)] MutexGuard<'static, ()>);

impl Switch {
    fn on(on: bool) -> Self {
        let guard = SWITCH.lock().unwrap_or_else(|e| e.into_inner());
        set_raw_copy(on);
        Switch(guard)
    }
}

impl Drop for Switch {
    fn drop(&mut self) {
        set_raw_copy(false);
    }
}

#[derive(Default)]
struct MemStore {
    files: Mutex<HashMap<String, Vec<u8>>>,
}

impl MemStore {
    /// A separate store holding what this one holds now.
    fn copy(&self) -> Arc<MemStore> {
        Arc::new(MemStore {
            files: Mutex::new(self.files.lock().unwrap().clone()),
        })
    }

    fn put(&self, id: &str, bytes: Vec<u8>) {
        self.files.lock().unwrap().insert(id.into(), bytes);
    }

    fn bytes(&self, id: &str) -> Vec<u8> {
        self.files.lock().unwrap()[id].clone()
    }

    /// The one stored document whose name starts with `prefix`.
    fn only(&self, prefix: &str) -> Vec<u8> {
        let files = self.files.lock().unwrap();
        let mut hits: Vec<_> = files.keys().filter(|k| k.starts_with(prefix)).collect();
        assert_eq!(hits.len(), 1, "{hits:?}");
        files[hits.pop().unwrap()].clone()
    }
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

/// `op` run on its own copy of `base`, with raw copy off and then on.
fn both(base: &MemStore, op: impl Fn(&Arc<MemStore>) -> Vec<u8>) -> [Vec<u8>; 2] {
    let full = {
        let _s = Switch::on(false);
        op(&base.copy())
    };
    let raw = {
        let _s = Switch::on(true);
        op(&base.copy())
    };
    [full, raw]
}

/// The two writes of one golden hold the same document, and both validate.
fn same([full, raw]: [Vec<u8>; 2]) {
    for bytes in [&full, &raw] {
        let report = validate(&ClanFile::from_bytes(bytes.clone()).unwrap());
        assert!(report.is_valid(), "{report:?}");
        assert!(report.integrity.is_empty(), "{report:?}");
    }
    let (fm, fe) = logical(&full);
    let (rm, re) = logical(&raw);
    assert_eq!(rm, fm, "manifests differ");
    let paths = |e: &[(String, String)]| e.iter().map(|(p, _)| p.clone()).collect::<Vec<_>>();
    assert_eq!(paths(&re), paths(&fe), "member order differs");
    for ((path, r), (_, f)) in re.iter().zip(fe.iter()) {
        assert_eq!(r, f, "{path} differs");
    }
}

/// What a document holds, less what each write mints: its manifest and
/// every member in archive order, YAML members with their clocks and the
/// chain's ids blanked.
fn logical(bytes: &[u8]) -> (String, Vec<(String, String)>) {
    let clan = ClanFile::from_bytes(bytes.to_vec()).unwrap();
    let mut manifest = clan.manifest().clone();
    manifest.id = String::new();
    manifest.document_id = None;
    manifest.created_at = String::new();
    manifest.updated_at = String::new();
    let mut manifest: Yaml = serde_yaml::from_slice(&manifest.to_yaml().unwrap()).unwrap();
    blank(&mut manifest, false);
    // A YAML member is compared below with its minted values blanked, so its
    // row's hash is left out here; so is the lineage, which names the
    // previous write's minted version.
    if let Some(files) = manifest.get_mut("files").and_then(Yaml::as_sequence_mut) {
        for row in files {
            if row["path"].as_str().is_some_and(|p| p.ends_with(".yaml")) {
                row["sha256"] = Yaml::Null;
            }
        }
    }
    if let Some(m) = manifest.as_mapping_mut() {
        m.remove("lineage");
    }
    let members = clan
        .entry_paths()
        .unwrap()
        .into_iter()
        .filter(|p| p != MANIFEST_PATH)
        .map(|p| {
            let bytes = clan.read_entry(&p).unwrap();
            let text = if p.ends_with(".yaml") {
                let mut v: Yaml = serde_yaml::from_slice(&bytes).unwrap();
                blank(&mut v, p == "agent/decision-chain.yaml");
                serde_yaml::to_string(&v).unwrap()
            } else {
                String::from_utf8_lossy(&bytes).into_owned()
            };
            (p, text)
        })
        .collect();
    (serde_yaml::to_string(&manifest).unwrap(), members)
}

fn blank(v: &mut Yaml, ids: bool) {
    match v {
        Yaml::Mapping(m) => {
            for (k, v) in m.iter_mut() {
                let k = k.as_str().unwrap_or_default();
                let minted = k == "timestamp"
                    || k.ends_with("_at")
                    || k == "document_id"
                    || (ids && (k == "id" || k.ends_with("_id")));
                if minted && !v.is_mapping() && !v.is_sequence() {
                    *v = Yaml::Null;
                } else {
                    blank(v, ids);
                }
            }
        }
        Yaml::Sequence(s) => s.iter_mut().for_each(|v| blank(v, ids)),
        _ => {}
    }
}

const SCHEMA: &str = r#"{
  "type": "object",
  "properties": {
    "title": {"type": "string"},
    "tone": {"type": "string", "x-clan-appearance": true}
  }
}"#;

fn doc_bytes() -> Vec<u8> {
    create(CreateOptions {
        title: "Golden".into(),
        brief: "a brief".into(),
        document_type: None,
        no_render: false,
        schema: Some(SCHEMA.into()),
    })
    .unwrap()
}

/// A store holding one document at `docs/golden.clan`.
fn with_doc() -> MemStore {
    let store = MemStore::default();
    store.put("docs/golden.clan", doc_bytes());
    store
}

/// A Brief Maker template of `version`, its view and one asset naming it.
fn template(version: &str) -> Vec<u8> {
    let clan = ClanFile::from_bytes(doc_bytes()).unwrap();
    let mut b = ClanBuilder::new(clan.manifest().clone());
    b.carry(&clan, |p| p != "human/index.html").unwrap();
    b.add_entry(
        "human/index.html",
        format!("<!doctype html><html><body><h1>VIEW {version}</h1></body></html>").into_bytes(),
    );
    b.add_entry(
        "human/assets/mark.svg",
        format!("<svg>{version}</svg>").into_bytes(),
    );
    b.manifest_mut().files.push(FileEntry {
        id: "human-asset-mark-svg".into(),
        path: "human/assets/mark.svg".into(),
        role: "human-asset".into(),
        content_type: "image/svg+xml".into(),
        priority: None,
        sha256: None,
        linked: false,
    });
    let with_view = ClanFile::from_bytes(b.build().unwrap()).unwrap();
    make_template(
        &with_view,
        AppInfo {
            home: None,
            name: "Brief Maker".into(),
            app_id: APP.into(),
            version: version.into(),
            icon: None,
            entry: "human/index.html".into(),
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

fn decision(action: &str) -> Decision {
    Decision::new("tester", action, "the rationale", NOW.to_string())
}

fn yaml(s: &str) -> Yaml {
    serde_yaml::from_str(s).unwrap()
}

fn members() -> Members {
    Members {
        facts: vec![yaml("id: f1\ntext: a fact")],
        findings: vec![yaml("id: g1\ntext: a finding")],
        sources: vec![yaml("id: s1\nurl: https://example.org")],
        edits: vec![],
    }
}

fn data_of(clan: &ClanFile) -> serde_json::Value {
    let mut data: serde_json::Value =
        serde_yaml::from_slice(&clan.read_entry("shared/data.yaml").unwrap()).unwrap();
    data["title"] = "Golden, assembled".into();
    data
}

#[test]
fn assemble_writes_the_same_document_both_ways() {
    let clan = ClanFile::from_bytes(doc_bytes()).unwrap();
    let run = |clan: &ClanFile| {
        assemble(
            clan,
            data_of(clan),
            members(),
            vec![decision("first"), decision("second")],
            "golden",
            NOW,
            true,
        )
        .unwrap()
    };
    let [full, raw] = both(&MemStore::default(), |_| run(&clan));
    // Once the members are there, the next write carries what it keeps.
    let again = ClanFile::from_bytes(full.clone()).unwrap();
    same([full, raw]);
    same(both(&MemStore::default(), |_| run(&again)));
}

#[test]
fn a_snapshot_writes_the_same_document_both_ways() {
    let base = with_doc();
    same(both(&base, |store| {
        let s = Session::new(store.clone() as Arc<dyn DocStore>);
        s.open(DocId::new("docs/golden.clan")).unwrap();
        s.snapshot("<!doctype html><html><body><h1>Saved</h1></body></html>")
            .unwrap();
        store.bytes("docs/golden.clan")
    }));
}

#[test]
fn a_new_title_writes_the_same_document_both_ways() {
    let base = with_doc();
    same(both(&base, |store| {
        let s = Session::new(store.clone() as Arc<dyn DocStore>);
        s.open(DocId::new("docs/golden.clan")).unwrap();
        s.set_title("Golden, renamed").unwrap();
        store.bytes("docs/golden.clan")
    }));
}

#[test]
fn a_look_change_writes_the_same_document_both_ways() {
    let base = with_doc();
    same(both(&base, |store| {
        let s = Session::new(store.clone() as Arc<dyn DocStore>);
        s.open(DocId::new("docs/golden.clan")).unwrap();
        s.patch_data(r#"{"patch":{"tone":"warm"},"agent":"human"}"#)
            .unwrap();
        // The second look change rolls into the first entry.
        s.patch_data(r#"{"patch":{"tone":"cool"},"agent":"human"}"#)
            .unwrap();
        store.bytes("docs/golden.clan")
    }));
}

#[test]
fn a_new_document_from_an_app_is_the_same_both_ways() {
    let base = MemStore::default();
    install_app(&base, template("1.0.0")).unwrap();
    same(both(&base, |store| {
        let id = create_instance(&**store, APP, Some("Acme".into())).unwrap();
        store.bytes(id.as_str())
    }));
}

#[test]
fn the_served_archive_is_the_same_both_ways() {
    let base = MemStore::default();
    install_app(&base, template("1.0.0")).unwrap();
    let id = {
        let _s = Switch::on(false);
        create_instance(&base, APP, Some("Acme".into())).unwrap()
    };
    install_app(&base, template("1.1.0")).unwrap();
    same(both(&base, |store| {
        let doc = Document::from_bytes(id.clone(), store.bytes(id.as_str())).unwrap();
        let doc = resolve(&**store, doc, "");
        let served = served_archive(&doc).unwrap().into_owned();
        let html = ClanFile::from_bytes(served.clone())
            .unwrap()
            .read_entry_string("human/index.html")
            .unwrap();
        assert!(html.contains("VIEW 1.1.0"), "{html}");
        served
    }));
}

#[test]
fn the_client_list_is_the_same_both_ways() {
    let base = MemStore::default();
    let ctx = Ctx::local();
    let (acme, bravo) = {
        let _s = Switch::on(false);
        (
            clients::create_client(&base, &ctx, "Acme", None).unwrap(),
            clients::create_client(&base, &ctx, "Bravo", None).unwrap(),
        )
    };
    same(both(&base, |store| {
        clients::update_client(
            &**store,
            &ctx,
            &acme.id,
            ClientPatch {
                name: Some("Acme Ltd".into()),
                ..Default::default()
            },
        )
        .unwrap();
        clients::update_client(
            &**store,
            &ctx,
            &bravo.id,
            ClientPatch {
                initials: Some("BV".into()),
                ..Default::default()
            },
        )
        .unwrap();
        store.only("home-")
    }));
}
