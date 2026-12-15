// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The frame page's key (features/slim-raw-copy.clan, the frame cache): read
//! without composing, the same for every request that gets the same page, and
//! different as soon as the page would be — a write, a newer library view, or
//! other options.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use clan_sdk::{
    create, make_template, AppInfo, ClanBuilder, ClanFile, CreateOptions, MakeTemplateOptions,
};
use napkin_host::frame::{FrameKey, Reach};
use napkin_host::{
    create_instance, install_app, Change, DocId, DocStore, HostError, HostResult, Library,
    PartStore, Session, Version,
};

const APP: &str = "ie.napkin.frame-key";

#[derive(Default)]
struct MemStore {
    files: Mutex<HashMap<String, Vec<u8>>>,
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
        vec![]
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

/// An app of `version` whose page names its version.
fn template(version: &str) -> Vec<u8> {
    let base = create(CreateOptions {
        title: "Frame key".into(),
        brief: "fixture".into(),
        document_type: None,
        no_render: false,
        schema: None,
    })
    .unwrap();
    let clan = ClanFile::from_bytes(base).unwrap();
    let mut b = ClanBuilder::new(clan.manifest().clone());
    for (p, by) in clan.read_all_entries().unwrap() {
        if p != "manifest.yaml" && p != "human/index.html" {
            b.add_entry(p, by);
        }
    }
    b.add_entry(
        "human/index.html",
        format!(
            "<!doctype html><html><head><title>t</title></head>\
             <body><h1>VIEW {version}</h1>\
             <script>fetch('clan://localhost/data')</script></body></html>"
        )
        .into_bytes(),
    );
    let with_view = ClanFile::from_bytes(b.build().unwrap()).unwrap();
    make_template(
        &with_view,
        AppInfo {
            home: None,
            name: "Frame key".into(),
            app_id: APP.into(),
            version: version.into(),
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
    .unwrap()
}

fn opened() -> (Arc<MemStore>, Session, DocId) {
    let store = Arc::new(MemStore::default());
    install_app(&*store, template("1.0.0")).unwrap();
    let doc = create_instance(&*store, APP, Some("Acme".into())).unwrap();
    let session = Session::new(store.clone() as Arc<dyn DocStore>);
    session.open(doc.clone()).unwrap();
    (store, session, doc)
}

fn key(session: &Session, query: &str) -> FrameKey {
    session.frame_page_keyed(query, &mut |_| true).unwrap().0
}

const QUERY: &str = "model=authored&capture=0&theme=light&v=one";

#[test]
fn the_page_under_a_key_is_the_relative_frame_page() {
    let (_, session, _) = opened();
    let (k, page) = session.frame_page_keyed(QUERY, &mut |_| false).unwrap();
    assert_eq!(
        page.unwrap(),
        session.frame_page(QUERY, Reach::Relative).unwrap()
    );
    assert_eq!(k, key(&session, QUERY));
    assert!(k.made_from.starts_with("sha256:"), "{k:?}");
    assert_eq!(k.options, "authored 0 light");
}

#[test]
fn a_held_page_is_not_composed() {
    let (_, session, _) = opened();
    let mut asked = vec![];
    let (k, page) = session
        .frame_page_keyed(QUERY, &mut |k| {
            asked.push(k.clone());
            true
        })
        .unwrap();
    assert!(page.is_none());
    assert_eq!(asked, vec![k]);
}

#[test]
fn the_key_moves_with_the_page_and_only_then() {
    let (store, session, doc) = opened();
    let first = key(&session, QUERY);

    // The shell's cache-busting `v` and the order of the options make no page.
    assert_eq!(
        key(&session, "theme=light&v=two&capture=0&model=authored"),
        first
    );

    // Other options: another page of the same document.
    let dark = key(&session, "model=authored&capture=0&theme=dark");
    assert_eq!(dark.made_from, first.made_from);
    assert_eq!(dark.options, "authored 0 dark");
    assert_ne!(
        key(&session, "model=authored&capture=1").options,
        first.options
    );

    // A write: a new version.
    session
        .patch_data(r#"{"patch":{"campaign":{"name":"Lúnasa"}},"agent":"human"}"#)
        .unwrap();
    let written = key(&session, QUERY);
    assert_ne!(written.made_from, first.made_from);
    assert_eq!(written.options, first.options);

    // A newer view of the same major, installed while the document stays as
    // it is: the same version, shown with another page.
    let before = store.read(&doc).unwrap();
    install_app(&*store, template("1.1.0")).unwrap();
    session.open(doc.clone()).unwrap();
    assert_eq!(store.read(&doc).unwrap(), before);
    let upgraded = key(&session, QUERY);
    assert_ne!(upgraded.made_from, written.made_from);
    let (_, page) = session.frame_page_keyed(QUERY, &mut |_| false).unwrap();
    assert!(page.unwrap().contains("VIEW 1.1.0"));
}
