// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Write generations, `ETag`s answered before any work, write listeners and runtime flags
//! (features/phase-0b-gens.clan).

use std::sync::{Arc, Mutex};

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use http_body_util::BodyExt;
use napkin_host::NoConfig;
use napkin_web::state::AppCtx;
use napkin_web::store::StoreEventKind;
use serde_json::Value;
use tower::ServiceExt;

struct T {
    _dir: tempfile::TempDir,
    ctx: Arc<AppCtx>,
    app: axum::Router,
    tenant: String,
    cookie: String,
}

async fn setup() -> T {
    let dir = tempfile::tempdir().unwrap();
    let ctx = Arc::new(AppCtx::new(
        dir.path().to_path_buf(),
        Arc::new(NoConfig),
        None,
        1,
    ));
    let app = napkin_web::router(ctx.clone(), None, false);
    let resp = app
        .clone()
        .oneshot(Request::get("/api/session").body(Body::empty()).unwrap())
        .await
        .unwrap();
    let cookie = resp.headers()[header::SET_COOKIE]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();
    let body = resp.into_body().collect().await.unwrap().to_bytes();
    let tenant = serde_json::from_slice::<Value>(&body).unwrap()["tenant"]
        .as_str()
        .unwrap()
        .to_string();
    T {
        _dir: dir,
        ctx,
        app,
        tenant,
        cookie,
    }
}

struct Reply {
    status: StatusCode,
    etag: Option<String>,
    body: Vec<u8>,
}

impl T {
    async fn send(&self, method: &str, uri: &str, etag: Option<&str>, body: Body) -> Reply {
        let mut b = Request::builder()
            .method(method)
            .uri(uri)
            .header(header::COOKIE, &self.cookie);
        if let Some(t) = etag {
            b = b.header(header::IF_NONE_MATCH, t);
        }
        if method != "GET" && !uri.ends_with("/documents/upload") {
            b = b.header(header::CONTENT_TYPE, "application/json");
        }
        let resp = self
            .app
            .clone()
            .oneshot(b.body(body).unwrap())
            .await
            .unwrap();
        let status = resp.status();
        let etag = resp
            .headers()
            .get(header::ETAG)
            .map(|v| v.to_str().unwrap().to_string());
        let body = resp
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes()
            .to_vec();
        Reply { status, etag, body }
    }

    /// Wait for the tenant's catalog to finish its first build: a document written or trashed while
    /// it builds is put right only by the next watch pass, and these tests read every write at once.
    async fn catalog_ready(&self) {
        let tid = napkin_web::tenant::TenantId::parse(&self.tenant).unwrap();
        for _ in 0..400 {
            let ws = self.ctx.workspace(&tid);
            if ws
                .tenant_store
                .as_ref()
                .and_then(|t| t.catalog_store())
                .is_some_and(|c| c.catalog().ready())
            {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        panic!("the catalog never finished its first build");
    }

    async fn library(&self, etag: Option<&str>) -> Reply {
        self.send(
            "GET",
            &format!("/api/t/{}/library", self.tenant),
            etag,
            Body::empty(),
        )
        .await
    }

    async fn upload(&self, title: &str) -> String {
        let bytes = clan_sdk::create(clan_sdk::CreateOptions {
            title: title.into(),
            brief: "test brief".into(),
            document_type: None,
            no_render: false,
            schema: None,
        })
        .unwrap();
        let r = self
            .send(
                "POST",
                &format!("/api/t/{}/documents/upload", self.tenant),
                None,
                Body::from(bytes),
            )
            .await;
        assert_eq!(
            r.status,
            StatusCode::OK,
            "{}",
            String::from_utf8_lossy(&r.body)
        );
        serde_json::from_slice::<Value>(&r.body).unwrap()["path"]
            .as_str()
            .unwrap()
            .to_string()
    }

    fn titles(body: &[u8]) -> Vec<String> {
        let v: Value = serde_json::from_slice(body).unwrap();
        v["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["title"].as_str().unwrap().to_string())
            .collect()
    }
}

/// With nothing written, the second poll is a 304 from the generations, and its tag is the body's.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unchanged_library_answers_304_from_the_generations() {
    let t = setup().await;
    t.upload("Rail campaigns").await;
    let first = t.library(None).await;
    assert_eq!(first.status, StatusCode::OK);
    let tag = first.etag.clone().expect("a tag");
    assert_eq!(tag, napkin_web::etag::tag_of(&first.body));
    let again = t.library(Some(&tag)).await;
    assert_eq!(again.status, StatusCode::NOT_MODIFIED);
}

/// Every writer moves the generations: after each, the old tag no longer matches and the listing shows the
/// change. A writer that forgot its bump would leave a stale 304 forever.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_writer_ends_the_old_tag() {
    let t = setup().await;
    t.library(None).await;
    t.catalog_ready().await;
    let mut tag = t.library(None).await.etag.unwrap();

    // a new document
    let doc = t.upload("First").await;
    let r = t.library(Some(&tag)).await;
    assert_eq!(
        r.status,
        StatusCode::OK,
        "a new document must end the old tag"
    );
    assert!(T::titles(&r.body).contains(&"First".to_string()));
    tag = r.etag.unwrap();

    // a rename (a write to the document)
    let r = t
        .send(
            "POST",
            &format!("/api/t/{}/d/{doc}/title", t.tenant),
            None,
            Body::from(r#"{"title":"Renamed"}"#),
        )
        .await;
    assert_eq!(
        r.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&r.body)
    );
    let r = t.library(Some(&tag)).await;
    assert_eq!(r.status, StatusCode::OK, "a rename must end the old tag");
    assert!(T::titles(&r.body).contains(&"Renamed".to_string()));
    tag = r.etag.unwrap();

    // the trash
    let r = t
        .send(
            "DELETE",
            &format!("/api/t/{}/d/{doc}", t.tenant),
            None,
            Body::empty(),
        )
        .await;
    assert!(
        r.status.is_success(),
        "{}",
        String::from_utf8_lossy(&r.body)
    );
    let r = t.library(Some(&tag)).await;
    assert_eq!(r.status, StatusCode::OK, "a trashing must end the old tag");
    assert!(!T::titles(&r.body).contains(&"Renamed".to_string()));
    tag = r.etag.unwrap();

    // a restore
    let r = t
        .send(
            "POST",
            &format!("/api/t/{}/d/{doc}/restore", t.tenant),
            None,
            Body::empty(),
        )
        .await;
    assert!(
        r.status.is_success(),
        "{}",
        String::from_utf8_lossy(&r.body)
    );
    let r = t.library(Some(&tag)).await;
    assert_eq!(r.status, StatusCode::OK, "a restore must end the old tag");
    assert!(T::titles(&r.body).contains(&"Renamed".to_string()));
    tag = r.etag.unwrap();

    // the client registry: a new client no document names leaves the listing as it was (so its tag too),
    // but the registry generation moves, so the listing is worked out again rather than served from cache.
    let tenant = napkin_web::tenant::TenantId::parse(&t.tenant).unwrap();
    let store = t.ctx.workspace(&tenant).tenant_store.clone().unwrap();
    let before = store.gens().registry();
    let r = t
        .send(
            "POST",
            &format!("/api/t/{}/clients", t.tenant),
            None,
            Body::from(r#"{"name":"Hollow Oak Cider"}"#),
        )
        .await;
    assert_eq!(
        r.status,
        StatusCode::CREATED,
        "{}",
        String::from_utf8_lossy(&r.body)
    );
    assert!(
        store.gens().registry() > before,
        "a registry write moves the registry generation"
    );
    let r = t.library(Some(&tag)).await;
    assert!(matches!(
        r.status,
        StatusCode::OK | StatusCode::NOT_MODIFIED
    ));
}

/// The client list and the app list answer 304 from their own generations, and a registry write ends the
/// client list's tag.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn clients_and_apps_answer_from_their_generations() {
    let t = setup().await;
    let clients = format!("/api/t/{}/clients", t.tenant);
    let first = t.send("GET", &clients, None, Body::empty()).await;
    assert_eq!(first.status, StatusCode::OK);
    let tag = first.etag.unwrap();
    assert_eq!(
        t.send("GET", &clients, Some(&tag), Body::empty())
            .await
            .status,
        StatusCode::NOT_MODIFIED
    );
    t.send("POST", &clients, None, Body::from(r#"{"name":"Tidewell"}"#))
        .await;
    let after = t.send("GET", &clients, Some(&tag), Body::empty()).await;
    assert_eq!(after.status, StatusCode::OK);
    assert!(String::from_utf8_lossy(&after.body).contains("Tidewell"));

    let apps = format!("/api/t/{}/apps", t.tenant);
    let first = t.send("GET", &apps, None, Body::empty()).await;
    assert_eq!(first.status, StatusCode::OK);
    let tag = first.etag.unwrap();
    assert_eq!(
        t.send("GET", &apps, Some(&tag), Body::empty()).await.status,
        StatusCode::NOT_MODIFIED
    );
}

/// Listeners hear every durable write, after it lands, with the stored version.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn listeners_hear_writes_trashes_and_restores() {
    let t = setup().await;
    let tenant = napkin_web::tenant::TenantId::parse(&t.tenant).unwrap();
    let heard = Arc::new(Mutex::new(Vec::new()));
    {
        let heard = heard.clone();
        t.ctx
            .workspace(&tenant)
            .tenant_store
            .clone()
            .unwrap()
            .add_listener(Arc::new(move |e| {
                heard
                    .lock()
                    .unwrap()
                    .push((e.path.as_str().to_string(), e.kind.clone()))
            }));
    }
    let doc = t.upload("Heard").await;
    t.send(
        "DELETE",
        &format!("/api/t/{}/d/{doc}", t.tenant),
        None,
        Body::empty(),
    )
    .await;
    t.send(
        "POST",
        &format!("/api/t/{}/d/{doc}/restore", t.tenant),
        None,
        Body::empty(),
    )
    .await;
    let heard = heard.lock().unwrap();
    let kinds: Vec<&str> = heard
        .iter()
        .filter(|(p, _)| p == &doc)
        .map(|(_, k)| match k {
            StoreEventKind::Written { .. } => "written",
            StoreEventKind::Trashed => "trashed",
            StoreEventKind::Restored => "restored",
            StoreEventKind::Purged => "purged",
        })
        .collect();
    assert_eq!(kinds, ["written", "trashed", "restored"]);
    match &heard.iter().find(|(p, _)| p == &doc).unwrap().1 {
        StoreEventKind::Written { version, stamp } => {
            assert!(version.as_str().starts_with("sha256:"));
            assert!(stamp.is_some());
        }
        other => panic!("first event was {other:?}"),
    }
}

/// Two tenants whose generations read the same never get each other's listing.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_tenants_never_share_a_listing() {
    let (a, b) = (setup().await, setup().await);
    a.upload("Only in A").await;
    b.upload("Only in B").await;
    let (ra, rb) = tokio::join!(a.library(None), b.library(None));
    assert_eq!(T::titles(&ra.body), ["Only in A"]);
    assert_eq!(T::titles(&rb.body), ["Only in B"]);
}

/// A change only the catalog sees (a file gone from disk, found by its watch) ends the old tag too: the
/// listing is read from the catalog, so its generation is part of the base (CI, 2026-12-10).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_change_only_the_catalog_sees_ends_the_old_tag() {
    let t = setup().await;
    let doc = t.upload("Gone").await;
    t.library(None).await;
    t.catalog_ready().await;
    let first = t.library(None).await;
    assert!(T::titles(&first.body).contains(&"Gone".to_string()));
    let tag = first.etag.unwrap();
    assert_eq!(t.library(Some(&tag)).await.status, StatusCode::NOT_MODIFIED);

    // Removed behind the store's back: no write generation moves.
    let tid = napkin_web::tenant::TenantId::parse(&t.tenant).unwrap();
    let ws = t.ctx.workspace(&tid);
    let ts = ws.tenant_store.clone().unwrap();
    let name = doc.strip_prefix("doc-").unwrap();
    std::fs::remove_file(ts.root().join("documents").join(format!("{name}.clan"))).unwrap();
    let catalog = ts.catalog_store().unwrap();
    assert_eq!(
        catalog.tick(),
        Vec::<String>::new()
            .into_iter()
            .chain([doc.clone()])
            .collect::<Vec<_>>()
    );

    let r = t.library(Some(&tag)).await;
    assert_eq!(
        r.status,
        StatusCode::OK,
        "the catalog's change must end the old tag"
    );
    assert!(!T::titles(&r.body).contains(&"Gone".to_string()));
}
