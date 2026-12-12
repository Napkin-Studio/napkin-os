// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A removed tool's documents go to the Trash (features/territories-removal.clan; the owner,
//! 2026-12-06: remove Territories completely, its documents to Trash, restorable). When a
//! tenant's workspace opens, every library document made with Territories is moved through the
//! Trash's own move (`TenantStore::trash`), so the Trash page lists it with who moved it and it
//! can be restored for 30 days; the installed Territories template is removed; every other
//! document stays. It happens once: a document a person restores stays restored.

mod support;

use std::sync::Arc;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use napkin_host::{library, Library, NoConfig};
use napkin_web::state::{AppCtx, REMOVED_BY, REMOVED_TOOLS};
use napkin_web::store::TenantStore;
use napkin_web::tenant::TenantId;

use support::big_doc;
use support::server::{send, server_in, sign_in};

const TERRITORIES: &str = "ie.napkin.territories";
const IDEATION: &str = "ie.napkin.ideation";

/// A tenant's library as it stood before the removal: Territories and Ideation installed, two
/// Territories documents and one Ideation board.
fn library_before(root: &std::path::Path) -> (Vec<String>, String) {
    let store = TenantStore::new(root.to_path_buf());
    library::install_app(&store, big_doc::template(TERRITORIES, "Territories")).unwrap();
    library::install_app(&store, big_doc::template(IDEATION, "Ideation")).unwrap();
    let terr: Vec<String> = ["Rail routes", "Cider routes"]
        .into_iter()
        .map(|t| {
            library::create_instance(&store, TERRITORIES, Some(t.into()))
                .unwrap()
                .as_str()
                .to_string()
        })
        .collect();
    let board = library::create_instance(&store, IDEATION, Some("Rail board".into()))
        .unwrap()
        .as_str()
        .to_string();
    assert!(root.join("apps").join(TERRITORIES).is_dir());
    (terr, board)
}

fn ctx(data: &std::path::Path) -> AppCtx {
    AppCtx::new(data.to_path_buf(), Arc::new(NoConfig), None, 40)
}

fn library_ids(store: &TenantStore) -> Vec<String> {
    let mut v: Vec<String> = store
        .documents()
        .into_iter()
        .map(|d| d.as_str().to_string())
        .collect();
    v.sort();
    v
}

#[test]
fn territories_documents_go_to_the_trash_and_the_tool_is_uninstalled_on_open() {
    assert_eq!(REMOVED_TOOLS, &[TERRITORIES]);
    let dir = tempfile::tempdir().unwrap();
    let tenant = TenantId::of_agency("napkin");
    let root = dir.path().join("data").join(tenant.as_str());
    let (terr, board) = library_before(&root);

    let ws = ctx(&dir.path().join("data")).workspace(&tenant);
    let store = ws.tenant_store.clone().unwrap();

    // only the Ideation board is left in the library; the tool is gone from the apps
    assert_eq!(library_ids(&store), vec![board.clone()]);
    assert!(!root.join("apps").join(TERRITORIES).exists());
    assert!(root.join("apps").join(IDEATION).is_dir());
    assert!(library::scan_apps(&*ws.store)
        .iter()
        .all(|a| a.app_id != TERRITORIES));
    assert!(ws
        .store
        .read(&napkin_host::DocId::new(board.clone()))
        .is_ok());

    // both Territories documents are in the Trash, saying what they were and who moved them
    let trashed = store.trashed();
    let mut ids: Vec<String> = trashed
        .iter()
        .map(|(d, _)| d.as_str().to_string())
        .collect();
    ids.sort();
    let mut want = terr.clone();
    want.sort();
    assert_eq!(ids, want);
    for (id, ms) in &trashed {
        let note = store.trash_note(id, *ms);
        assert_eq!(note.app_id.as_deref(), Some(TERRITORIES));
        assert_eq!(note.by.as_deref(), Some(REMOVED_BY));
        assert!(note.title.is_some());
    }

    // restorable like any delete, and a restored one stays: the next process does not move it again
    store.restore(&trashed[0].0).unwrap();
    drop(ws);
    let again = ctx(&dir.path().join("data")).workspace(&tenant);
    let store = again.tenant_store.clone().unwrap();
    assert!(library_ids(&store).contains(&trashed[0].0.as_str().to_string()));
    assert_eq!(store.trashed().len(), 1, "nothing moved twice");
}

#[test]
fn a_new_tenant_and_a_library_without_territories_are_left_alone() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    // a tenant that has never opened: nothing is created for it
    let fresh = TenantId::of_agency("fresh");
    let ws = ctx(&data).workspace(&fresh);
    assert!(ws.tenant_store.as_ref().unwrap().trashed().is_empty());
    assert!(!data.join(fresh.as_str()).join("retired").exists());

    // a library with no Territories document: nothing goes to the trash
    let tenant = TenantId::of_agency("napkin");
    let root = data.join(tenant.as_str());
    let store = TenantStore::new(root.clone());
    library::install_app(&store, big_doc::template(IDEATION, "Ideation")).unwrap();
    let board = library::create_instance(&store, IDEATION, Some("Board".into())).unwrap();
    let ws = ctx(&data).workspace(&tenant);
    let store = ws.tenant_store.clone().unwrap();
    assert!(store.trashed().is_empty());
    assert_eq!(library_ids(&store), vec![board.as_str().to_string()]);
}

#[tokio::test]
async fn the_trash_page_lists_a_moved_document_and_it_restores() {
    let dir = tempfile::tempdir().unwrap();
    let tenant = TenantId::of_agency("napkin");
    let (terr, _board) = library_before(&dir.path().join("data").join(tenant.as_str()));
    let s = server_in(dir, None);
    let me = sign_in(&s, "visionary", "napkin").await;
    let get = |path: String| {
        Request::builder()
            .uri(path)
            .header(header::COOKIE, &me.cookie)
            .body(Body::empty())
            .unwrap()
    };
    let r = send(&s, get(format!("/api/t/{}/trash", me.tenant.as_str()))).await;
    assert_eq!(r.status, StatusCode::OK);
    let items = r.json();
    let items = items.as_array().unwrap();
    assert_eq!(items.len(), terr.len(), "{items:?}");
    assert!(items.iter().all(|i| i["app_id"] == TERRITORIES
        && i["by"] == REMOVED_BY
        && i["restorable_until"].is_string()));
    let r = send(
        &s,
        Request::builder()
            .method("POST")
            .uri(format!(
                "/api/t/{}/d/{}/restore",
                me.tenant.as_str(),
                terr[0]
            ))
            .header(header::COOKIE, &me.cookie)
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(
        r.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&r.body)
    );
    let r = send(&s, get(format!("/api/t/{}/trash", me.tenant.as_str()))).await;
    assert_eq!(r.json().as_array().unwrap().len(), terr.len() - 1);
}
