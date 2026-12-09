// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The tenant store's listeners (Phase 0's contract, which the speed work in
//! features/slim-raw-copy.clan builds on): told after every write, trash,
//! restore and purge, with the version of the bytes actually stored.

use std::sync::{Arc, Mutex};

use napkin_host::{Change, PartStore, Version};
use napkin_web::store::{doc_id, StoreEvent, StoreEventKind, TenantStore};

fn recording(store: &TenantStore) -> Arc<Mutex<Vec<StoreEvent>>> {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let sink = seen.clone();
    store.add_listener(Arc::new(move |e: &StoreEvent| {
        sink.lock().unwrap().push(e.clone())
    }));
    seen
}

#[test]
fn a_listener_hears_every_kind_of_change_in_order() {
    let dir = tempfile::tempdir().unwrap();
    let store = TenantStore::new(dir.path().join("tenant-a"));
    let seen = recording(&store);
    let id = doc_id("brief");

    let v = store
        .apply(&Change::create(id.clone(), b"one".to_vec()))
        .unwrap();
    assert_eq!(v, Version::of_archive(b"one"));
    store.trash(&id, 1_000, Some("me")).unwrap();
    store.restore(&id).unwrap();
    store.trash(&id, 2_000, None).unwrap();
    store.purge_trash(5_000, false).unwrap();

    let seen = seen.lock().unwrap();
    assert!(
        matches!(&seen[0].kind, StoreEventKind::Written { version, stamp } if version == &v && stamp.is_some())
    );
    let rest: Vec<&str> = seen[1..]
        .iter()
        .map(|e| match e.kind {
            StoreEventKind::Written { .. } => "written",
            StoreEventKind::Trashed => "trashed",
            StoreEventKind::Restored => "restored",
            StoreEventKind::Purged => "purged",
        })
        .collect();
    assert_eq!(rest, ["trashed", "restored", "trashed", "purged"]);
    let root = dir.path().join("tenant-a");
    assert!(seen.iter().all(|e| e.tenant_root == root && e.path == id));
}

#[test]
fn a_refused_write_tells_no_one() {
    let dir = tempfile::tempdir().unwrap();
    let store = TenantStore::new(dir.path().join("t"));
    let id = doc_id("brief");
    store
        .apply(&Change::create(id.clone(), b"one".to_vec()))
        .unwrap();
    let seen = recording(&store);
    assert!(store
        .apply(&Change::create(id.clone(), b"two".to_vec()))
        .is_err());
    assert!(store.purge_trash(10, true).unwrap().is_empty());
    assert!(seen.lock().unwrap().is_empty());
}

#[test]
fn with_every_flag_off_the_store_keeps_the_change_s_own_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let store = TenantStore::new(dir.path().join("t"));
    let id = doc_id("brief");
    let (v, kept) = store
        .apply_stored(&Change::create(id.clone(), b"bytes".to_vec()))
        .unwrap();
    assert_eq!(v, Version::of_archive(b"bytes"));
    assert!(kept.is_none(), "prepare is the identity when no flag is on");
    assert_eq!(store.prepare(&id, b"x".to_vec()).unwrap(), b"x".to_vec());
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
    let a = napkin_web::store::stamp_of(&path).unwrap();
    store
        .apply(&Change::replace(id, v, b"two!".to_vec()))
        .unwrap();
    let b = napkin_web::store::stamp_of(&path).unwrap();
    assert_ne!(a, b, "a write renames a new file over the old one");
}
