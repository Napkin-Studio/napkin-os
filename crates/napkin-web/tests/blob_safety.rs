// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The tenant's file store keeps every file a document can still need
//! (features/slim-raw-copy, blob safety). Slimmed documents link their page,
//! so a lost file is a lost page:
//!
//! - a put is durable and safe beside other writers of the same file;
//! - putting a stored file again refreshes its time, and a sweep asks again
//!   before it removes one;
//! - a sweep keeps the files trashed documents and snapshots link, because
//!   both can come back;
//! - putting a damaged file again writes it whole;
//! - temp files carry the boot nonce, not the PID;
//! - a place links are kept that cannot be listed stops a sweep, and one
//!   sweep of a workspace runs at a time.

mod support;

use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use clan_sdk::{create, ClanBuilder, ClanFile, CreateOptions};
use napkin_host::blobs;
use napkin_host::store::{BlobInfo, BlobStore, DocId, Library};
use napkin_host::{Change, HostResult, PartStore, Version};
use napkin_web::snapshots::{Reason, Ring};
use napkin_web::store::{boot_nonce, doc_id, temp_name, TenantStore};

const HOUR: u64 = 3600;

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis()
}

fn store() -> (tempfile::TempDir, TenantStore) {
    let dir = tempfile::tempdir().unwrap();
    let store = TenantStore::new(dir.path().join("tenant"));
    (dir, store)
}

fn blob_file(root: &std::path::Path, sha: &str) -> std::path::PathBuf {
    let hex = sha.strip_prefix("sha256:").unwrap();
    root.join("tenant/blobs").join(&hex[..2]).join(hex)
}

/// Set the stored file's time to a day ago, past any grace this file uses.
fn age(root: &std::path::Path, sha: &str) {
    let f = std::fs::File::options()
        .write(true)
        .open(blob_file(root, sha))
        .unwrap();
    f.set_modified(SystemTime::now() - Duration::from_secs(24 * HOUR))
        .unwrap();
}

/// A document whose `human/assets/mark.svg` is a link into `store`, and the
/// hash it links.
fn linked_doc(store: &TenantStore, svg: &[u8]) -> (Vec<u8>, String) {
    let base = ClanFile::from_bytes(
        create(CreateOptions {
            title: "Blob safety".into(),
            brief: "a brief".into(),
            document_type: None,
            no_render: false,
            schema: None,
        })
        .unwrap(),
    )
    .unwrap();
    let mut b = ClanBuilder::new(base.manifest().clone());
    b.carry(&base, |_| true).unwrap();
    b.add_entry("human/assets/mark.svg", svg.to_vec());
    let clan = ClanFile::from_bytes(b.build().unwrap()).unwrap();
    let bytes = blobs::link_embedded(store, &clan, None).unwrap();
    let linked = ClanFile::from_bytes(bytes.clone()).unwrap();
    assert!(linked
        .manifest()
        .files
        .iter()
        .any(|f| f.linked && f.path == "human/assets/mark.svg"));
    (bytes, blobs::link_of(svg))
}

#[test]
fn putting_a_stored_file_again_refreshes_its_time() {
    let (dir, store) = store();
    let sha = store.put(b"<svg/>").unwrap();
    age(dir.path(), &sha);
    assert!(now_secs() - store.written_at(&sha).unwrap() >= 23 * HOUR);

    assert_eq!(store.put(b"<svg/>").unwrap(), sha);
    assert!(now_secs() - store.written_at(&sha).unwrap() < 60);
    assert_eq!(store.get(&sha).unwrap(), b"<svg/>");
}

#[test]
fn many_writers_of_the_same_file_all_succeed_and_leave_one_file() {
    let (dir, store) = store();
    let store = Arc::new(store);
    let bytes: Arc<Vec<u8>> = Arc::new((0..512 * 1024).map(|i| (i % 251) as u8).collect());
    let handles: Vec<_> = (0..16)
        .map(|_| {
            let (s, b) = (store.clone(), bytes.clone());
            std::thread::spawn(move || s.put(&b))
        })
        .collect();
    let shas: Vec<String> = handles
        .into_iter()
        .map(|h| h.join().unwrap().unwrap())
        .collect();
    assert!(shas.windows(2).all(|w| w[0] == w[1]));

    let file = blob_file(dir.path(), &shas[0]);
    let shard: Vec<_> = std::fs::read_dir(file.parent().unwrap())
        .unwrap()
        .flatten()
        .map(|e| e.file_name().into_string().unwrap())
        .collect();
    assert_eq!(shard.len(), 1, "no temporary file is left: {shard:?}");
    assert_eq!(std::fs::read(file).unwrap(), *bytes);
}

#[test]
fn a_sweep_keeps_what_a_trashed_document_links() {
    let (dir, store) = store();
    let (doc, sha) = linked_doc(&store, b"<svg>trashed</svg>");
    let id = doc_id("brief");
    store.apply(&Change::create(id.clone(), doc)).unwrap();
    store.trash(&id, now_ms(), Some("me")).unwrap();
    age(dir.path(), &sha);
    let loose = store.put(b"linked by nothing").unwrap();
    age(dir.path(), &loose);

    let r = blobs::sweep(&store, now_secs(), HOUR, false).unwrap();
    assert_eq!(r.removed, vec![loose.clone()]);
    assert_eq!(r.referenced, 1);
    assert!(store.has(&sha));
    assert!(!store.has(&loose));

    // Restored, it opens whole: its link still has a file.
    store.restore(&id).unwrap();
    let back = ClanFile::from_bytes(store.read(&id).unwrap()).unwrap();
    let whole = ClanFile::from_bytes(blobs::materialise(&back, Some(&store)).unwrap()).unwrap();
    assert_eq!(
        whole.read_entry("human/assets/mark.svg").unwrap(),
        b"<svg>trashed</svg>"
    );
}

#[test]
fn a_sweep_keeps_what_a_snapshot_links() {
    let (dir, store) = store();
    let (doc, sha) = linked_doc(&store, b"<svg>snapshot</svg>");
    // Only a snapshot links it: the document itself is gone.
    let ring = Ring::new(store.snapshots_dir());
    assert!(ring
        .record("brief", Reason::Manual, &doc, now_ms())
        .unwrap());
    age(dir.path(), &sha);

    let r = blobs::sweep(&store, now_secs(), HOUR, false).unwrap();
    assert!(r.removed.is_empty(), "{r:?}");
    assert!(store.has(&sha));
}

#[test]
fn kept_archives_are_named_from_the_tenant_and_cannot_leave_it() {
    let (_dir, store) = store();
    let (doc, _) = linked_doc(&store, b"<svg/>");
    let id = doc_id("brief");
    store
        .apply(&Change::create(id.clone(), doc.clone()))
        .unwrap();
    store.trash(&id, 1_000, None).unwrap();
    Ring::new(store.snapshots_dir())
        .record("brief", Reason::Manual, &doc, 2_000)
        .unwrap();

    let kept = store.kept();
    assert_eq!(kept.len(), 2, "{kept:?}");
    assert!(kept[0].starts_with("snapshots/brief/2000-"));
    assert_eq!(kept[1], "trash/1000-brief.clan");
    for name in &kept {
        assert_eq!(store.read_kept(name).unwrap(), doc);
    }
    for bad in [
        "trash/../../escape.clan",
        "snapshots/../trash/1000-brief.clan",
        "../tenant/trash/1000-brief.clan",
        "/etc/passwd",
        "trash/1000-brief.json",
        "documents/brief.clan",
    ] {
        assert!(store.read_kept(bad).is_err(), "{bad} was read");
    }
}

/// A store whose file listing is followed, before the sweep removes
/// anything, by a save storing `again` once more: the race the re-check is
/// for.
struct Racing<'a> {
    inner: &'a TenantStore,
    again: Vec<u8>,
}

impl PartStore for Racing<'_> {
    fn read(&self, id: &DocId) -> HostResult<Vec<u8>> {
        self.inner.read(id)
    }
    fn exists(&self, id: &DocId) -> bool {
        self.inner.exists(id)
    }
    fn apply(&self, change: &Change) -> HostResult<Version> {
        self.inner.apply(change)
    }
    fn blobs(&self) -> Option<&dyn BlobStore> {
        Some(self)
    }
}

impl Library for Racing<'_> {
    fn app_candidates(&self) -> Vec<DocId> {
        self.inner.app_candidates()
    }
    fn app_template(&self, app_id: &str) -> DocId {
        self.inner.app_template(app_id)
    }
    fn documents(&self) -> Vec<DocId> {
        self.inner.documents()
    }
    fn new_document(&self, app_id: &str, id_short: &str) -> HostResult<DocId> {
        self.inner.new_document(app_id, id_short)
    }
    fn home(&self, version_tag: &str) -> HostResult<DocId> {
        self.inner.home(version_tag)
    }
    fn fork_branch(&self, parent: &DocId, agent: &str) -> DocId {
        self.inner.fork_branch(parent, agent)
    }
}

impl BlobStore for Racing<'_> {
    fn put(&self, bytes: &[u8]) -> HostResult<String> {
        self.inner.put(bytes)
    }
    fn get(&self, sha256: &str) -> HostResult<Vec<u8>> {
        self.inner.get(sha256)
    }
    fn has(&self, sha256: &str) -> bool {
        self.inner.has(sha256)
    }
    fn list(&self) -> Vec<BlobInfo> {
        let listed = self.inner.list();
        self.inner.put(&self.again).unwrap();
        listed
    }
    fn written_at(&self, sha256: &str) -> Option<u64> {
        self.inner.written_at(sha256)
    }
    fn remove(&self, sha256: &str) -> HostResult<()> {
        self.inner.remove(sha256)
    }
    fn pin(&self, sha256: &str) -> HostResult<()> {
        self.inner.pin(sha256)
    }
    fn pinned(&self) -> Vec<String> {
        self.inner.pinned()
    }
}

#[test]
fn a_file_stored_again_while_a_sweep_runs_stays() {
    let (dir, store) = store();
    let sha = store.put(b"<html>the page</html>").unwrap();
    age(dir.path(), &sha);
    let racing = Racing {
        inner: &store,
        again: b"<html>the page</html>".to_vec(),
    };

    let r = blobs::sweep(&racing, now_secs(), HOUR, false).unwrap();
    assert!(r.removed.is_empty(), "{r:?}");
    assert_eq!(r.young, 1);
    assert!(store.has(&sha));

    // A dry run reports what a sweep would remove and keeps it all.
    age(dir.path(), &sha);
    let r = blobs::sweep(&store, now_secs(), HOUR, true).unwrap();
    assert_eq!(r.removed, vec![sha.clone()]);
    assert!(store.has(&sha));
}

#[test]
fn putting_a_damaged_file_again_writes_it_whole() {
    let (dir, store) = store();
    let page = b"<!doctype html><p>the page</p>".to_vec();
    let sha = store.put(&page).unwrap();
    let file = blob_file(dir.path(), &sha);

    // Cut short, then flipped: either way the put writes it again.
    for damaged in [page[..10].to_vec(), {
        let mut d = page.clone();
        d[3] ^= 0xff;
        d
    }] {
        std::fs::write(&file, &damaged).unwrap();
        age(dir.path(), &sha);
        assert_eq!(store.put(&page).unwrap(), sha);
        assert_eq!(std::fs::read(&file).unwrap(), page);
        assert!(now_secs() - store.written_at(&sha).unwrap() < 60);
    }
    let shard: Vec<_> = std::fs::read_dir(file.parent().unwrap())
        .unwrap()
        .flatten()
        .collect();
    assert_eq!(shard.len(), 1, "no temporary file is left");
}

#[test]
fn a_snapshot_swept_then_restored_opens_with_its_linked_files() {
    let (dir, store) = store();
    let (doc, sha) = linked_doc(&store, b"<svg>kept by a snapshot</svg>");
    let ring = Ring::new(store.snapshots_dir());
    assert!(ring
        .record("brief", Reason::Manual, &doc, now_ms())
        .unwrap());
    age(dir.path(), &sha);
    let r = blobs::sweep(&store, now_secs(), HOUR, false).unwrap();
    assert!(r.removed.is_empty(), "{r:?}");

    // Restore is a documented copy: the snapshot uploaded as a new document.
    let name = store
        .kept()
        .into_iter()
        .find(|n| n.starts_with("snapshots/brief/"))
        .unwrap();
    let id = doc_id("brief-restored");
    store
        .apply(&Change::create(id.clone(), store.read_kept(&name).unwrap()))
        .unwrap();
    let back = ClanFile::from_bytes(store.read(&id).unwrap()).unwrap();
    let whole = ClanFile::from_bytes(blobs::materialise(&back, Some(&store)).unwrap()).unwrap();
    assert_eq!(
        whole.read_entry("human/assets/mark.svg").unwrap(),
        b"<svg>kept by a snapshot</svg>"
    );
}

/// Two tasks of a deploy overlap each run as PID 1 on one file system: a
/// temp name from the PID would be the same in both.
#[test]
fn temp_files_are_named_by_the_boot_nonce() {
    let boot = boot_nonce();
    assert_eq!(boot.len(), 16);
    assert!(boot.bytes().all(|b| b.is_ascii_hexdigit()));
    assert_eq!(boot, boot_nonce(), "one per process");
    let (a, b) = (temp_name("brief.clan"), temp_name("brief.clan"));
    assert_ne!(a, b);
    for t in [&a, &b] {
        assert!(t.starts_with(&format!(".brief.clan.{boot}-")), "{t}");
        assert!(t.ends_with(".tmp"), "{t}");
    }
}

/// A place links are kept that cannot be listed would read as "nothing links
/// this": the sweep stops instead, before it removes anything.
#[cfg(unix)]
#[test]
fn a_sweep_stops_when_it_cannot_list_where_links_are_kept() {
    use std::os::unix::fs::PermissionsExt;

    let (dir, store) = store();
    let (doc, sha) = linked_doc(&store, b"<svg>only the trash links this</svg>");
    let id = doc_id("brief");
    store.apply(&Change::create(id.clone(), doc)).unwrap();
    store.trash(&id, now_ms(), None).unwrap();
    age(dir.path(), &sha);

    let trash = dir.path().join("tenant/trash");
    std::fs::set_permissions(&trash, std::fs::Permissions::from_mode(0o000)).unwrap();
    let listable = std::fs::read_dir(&trash).is_ok(); // root reads it anyway
    let r = blobs::sweep(&store, now_secs(), HOUR, false);
    std::fs::set_permissions(&trash, std::fs::Permissions::from_mode(0o755)).unwrap();
    if listable {
        return;
    }
    let e = r.unwrap_err();
    assert!(e.to_string().contains("cannot be listed"), "{e}");
    assert!(store.has(&sha), "nothing was removed");
}

#[tokio::test]
async fn one_sweep_of_a_workspace_runs_at_a_time() {
    use support::server::{call, server, sign_in};

    let s = server();
    let admin = sign_in(&s, "engineer", "napkin").await;
    let ws = s.ctx.workspace(&admin.tenant);
    let sweep = || {
        call(
            &s,
            Some(&admin),
            &admin.tenant,
            "POST",
            "/blobs/sweep",
            &[],
            vec![],
        )
    };

    let turn = ws.sweeping().expect("no sweep runs yet");
    assert!(ws.sweeping().is_none(), "one at a time");
    let r = sweep().await;
    assert_eq!(
        r.status,
        axum::http::StatusCode::CONFLICT,
        "{}",
        String::from_utf8_lossy(&r.body)
    );

    drop(turn);
    let r = sweep().await;
    assert_eq!(
        r.status,
        axum::http::StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&r.body)
    );
    assert_eq!(r.json()["dry_run"], true);
    assert!(ws.sweeping().is_some(), "the turn is given back");
}
