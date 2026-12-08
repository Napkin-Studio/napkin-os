// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The tenant store's write listeners (the Phase 0 contract): every durable
//! write is told once, after it is on disk, with the version stored and the
//! file's stamp.

use std::sync::{Arc, Mutex};

use napkin_host::{Change, PartStore, Version};
use napkin_web::store::{doc_id, stamp_of, StoreEvent, StoreEventKind, TenantStore};

#[test]
fn every_durable_write_is_told_once_after_it_lands() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("tenant-a");
    let store = TenantStore::new(root.clone());
    let heard: Arc<Mutex<Vec<StoreEvent>>> = Arc::default();
    let h = heard.clone();
    store.add_listener(Arc::new(move |e: &StoreEvent| {
        h.lock().unwrap().push(e.clone())
    }));

    let id = doc_id("brief-1");
    let v = store
        .apply(&Change::create(id.clone(), b"one".to_vec()))
        .unwrap();
    store.trash(&id, 1000, Some("aoife")).unwrap();
    store.restore(&id).unwrap();
    store.trash(&id, 2000, None).unwrap();
    store.purge_trash(5000, false).unwrap();

    let heard = heard.lock().unwrap();
    let kinds: Vec<&str> = heard
        .iter()
        .map(|e| match e.kind {
            StoreEventKind::Written { .. } => "written",
            StoreEventKind::Trashed => "trashed",
            StoreEventKind::Restored => "restored",
            StoreEventKind::Purged => "purged",
        })
        .collect();
    assert_eq!(
        kinds,
        ["written", "trashed", "restored", "trashed", "purged"]
    );
    assert!(heard.iter().all(|e| e.tenant == "tenant-a" && e.path == id));
    let StoreEventKind::Written { version, stamp } = &heard[0].kind else {
        unreachable!()
    };
    assert_eq!(*version, v);
    assert_eq!(*version, Version::of_archive(b"one"));
    assert_eq!(stamp.unwrap().size, 3);
}

#[test]
fn a_stamp_moves_when_the_file_is_replaced() {
    let dir = tempfile::tempdir().unwrap();
    let store = TenantStore::new(dir.path().join("t"));
    let id = doc_id("x");
    let path = dir.path().join("t/documents/x.clan");
    let v = store
        .apply(&Change::create(id.clone(), b"one".to_vec()))
        .unwrap();
    let a = stamp_of(&path).unwrap();
    store
        .apply(&Change::replace(id, v, b"two!".to_vec()))
        .unwrap();
    let b = stamp_of(&path).unwrap();
    assert_ne!(a, b, "a write renames a new file over the old one");
}
