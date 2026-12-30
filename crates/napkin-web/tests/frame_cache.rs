// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The frame cache (features/slim-raw-copy.clan, flag `frame_cache`): with
//! the flag off `/s/{token}/document` is develop's; with it on the page holds
//! no token, its tag is its key's (stable across tokens and a restart of the
//! same build), a revalidation is a `304`, a browser that takes `br` gets the
//! kept bytes as kept, and a write moves the tag.

mod support;

use std::sync::Arc;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use http_body_util::BodyExt;
use napkin_host::NoConfig;
use napkin_web::state::AppCtx;
use serde_json::Value;
use tower::ServiceExt;

struct T {
    root: std::path::PathBuf,
    ctx: Arc<AppCtx>,
    app: axum::Router,
    tenant: String,
    cookie: String,
}

/// The session secret every server in these tests shares, as tasks behind one
/// load balancer do: frame tokens are sealed with it while the flag is on.
const SECRET: &[u8] = b"the frame cache tests' session secret, 32+ bytes";

fn server(root: &std::path::Path, frame_cache: bool) -> (Arc<AppCtx>, axum::Router) {
    let ctx = Arc::new(
        AppCtx::new(root.to_path_buf(), Arc::new(NoConfig), None, 1)
            .with_token_secret(Some(SECRET.to_vec())),
    );
    ctx.flags.write().frame_cache = frame_cache;
    let app = napkin_web::router(ctx.clone(), None, false);
    (ctx, app)
}

async fn setup(dir: &tempfile::TempDir, frame_cache: bool) -> T {
    let (ctx, app) = server(dir.path(), frame_cache);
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
        root: dir.path().to_path_buf(),
        ctx,
        app,
        tenant,
        cookie,
    }
}

struct Reply {
    status: StatusCode,
    headers: axum::http::HeaderMap,
    body: Vec<u8>,
}

impl Reply {
    fn header(&self, name: header::HeaderName) -> Option<&str> {
        self.headers.get(name).map(|v| v.to_str().unwrap())
    }
    fn etag(&self) -> String {
        self.header(header::ETAG).expect("an ETag").to_string()
    }
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap()
    }
    fn text(&self) -> String {
        String::from_utf8(self.body.clone()).unwrap()
    }
}

impl T {
    async fn send(&self, req: axum::http::request::Builder, body: Body) -> Reply {
        let resp = self
            .app
            .clone()
            .oneshot(req.header(header::COOKIE, &self.cookie).body(body).unwrap())
            .await
            .unwrap();
        let status = resp.status();
        let headers = resp.headers().clone();
        let body = resp
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes()
            .to_vec();
        Reply {
            status,
            headers,
            body,
        }
    }

    /// Upload a document; its path and a token for it.
    async fn upload(&self, title: &str) -> (String, String) {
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
                Request::post(format!("/api/t/{}/documents/upload", self.tenant)),
                Body::from(bytes),
            )
            .await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.text());
        let v = r.json();
        (
            v["path"].as_str().unwrap().into(),
            v["token"].as_str().unwrap().into(),
        )
    }

    /// Open `doc` again: a fresh token for it.
    async fn reopen(&self, doc: &str) -> String {
        let r = self
            .send(
                Request::get(format!("/api/t/{}/d/{doc}", self.tenant)),
                Body::empty(),
            )
            .await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.text());
        r.json()["token"].as_str().unwrap().to_string()
    }

    /// `GET /s/{token}/document`, taking `encoding`, holding `etag`.
    async fn page(&self, token: &str, encoding: Option<&str>, etag: Option<&str>) -> Reply {
        self.page_with(token, "", encoding, etag).await
    }

    /// The same, with the query `query` (`?theme=dark`, …).
    async fn page_with(
        &self,
        token: &str,
        query: &str,
        encoding: Option<&str>,
        etag: Option<&str>,
    ) -> Reply {
        let mut req = Request::get(format!("/s/{token}/document{query}"));
        if let Some(e) = encoding {
            req = req.header(header::ACCEPT_ENCODING, e);
        }
        if let Some(t) = etag {
            req = req.header(header::IF_NONE_MATCH, t);
        }
        self.send(req, Body::empty()).await
    }

    async fn patch(&self, token: &str, note: &str) {
        let body = serde_json::json!({ "patch": { "note": note } }).to_string();
        let r = self
            .send(
                Request::post(format!("/s/{token}/patch-data"))
                    .header(header::CONTENT_TYPE, "application/json"),
                Body::from(body),
            )
            .await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    }
}

fn unbrotli(br: &[u8]) -> String {
    String::from_utf8(napkin_web::frame_cache::unpack(br).unwrap()).unwrap()
}

#[tokio::test]
async fn with_the_flag_off_the_page_is_develops() {
    let dir = tempfile::tempdir().unwrap();
    let t = setup(&dir, false).await;
    let (_, token) = t.upload("Off").await;
    let r = t.page(&token, Some("gzip, br"), None).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_ne!(r.header(header::CONTENT_ENCODING), Some("br"));
    assert_eq!(t.ctx.frame_cache.size(), (0, 0), "nothing kept");
    // develop's page names its token; its tag is the page's hash.
    let plain = t.page(&token, None, None).await;
    assert!(
        plain.text().contains(&token),
        "develop's page holds the token"
    );
    assert_eq!(
        plain.etag(),
        napkin_web::etag::tag_of(&plain.body),
        "develop's tag"
    );
}

#[tokio::test]
async fn with_the_flag_on_one_page_serves_every_token_and_outlives_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let t = setup(&dir, true).await;
    let (doc, token) = t.upload("On").await;
    assert!(token.starts_with("v1."), "sealed: {token}");

    let first = t.page(&token, None, None).await;
    assert_eq!(first.status, StatusCode::OK, "{}", first.text());
    assert!(first.header(header::CONTENT_ENCODING).is_none());
    assert_eq!(first.header(header::VARY), Some("accept-encoding"));
    assert_eq!(
        first.header(header::CACHE_CONTROL),
        Some("private, no-cache")
    );
    let page = first.text();
    assert!(!page.contains(&token), "the page holds no token");
    assert!(
        page.contains("<html"),
        "a page: {}",
        &page[..200.min(page.len())]
    );
    assert_eq!(t.ctx.frame_cache.size().0, 1, "kept");

    // Another token for the same document: the same page and tag.
    let other = t.reopen(&doc).await;
    let again = t.page(&other, None, None).await;
    assert_eq!(again.etag(), first.etag());
    assert_eq!(again.text(), page);

    // A new server on the same volume and build, with the same secret: the
    // token still reads, the tag is the same, so the browser's copy is still
    // good.
    let (ctx, app) = server(&t.root, true);
    let restarted = T {
        root: t.root.clone(),
        ctx,
        app,
        tenant: t.tenant.clone(),
        cookie: t.cookie.clone(),
    };
    let held = restarted.page(&token, None, Some(&first.etag())).await;
    assert_eq!(held.status, StatusCode::NOT_MODIFIED);
    assert_eq!(held.etag(), first.etag());
    assert_eq!(
        restarted.ctx.frame_cache.size().0,
        0,
        "answered from the key alone"
    );
}

#[tokio::test]
async fn a_revalidation_is_answered_from_the_key_and_a_kept_page_is_not_composed() {
    let dir = tempfile::tempdir().unwrap();
    let t = setup(&dir, true).await;
    let (_, token) = t.upload("Kept").await;

    let br = t.page(&token, Some("gzip, deflate, br"), None).await;
    assert_eq!(br.status, StatusCode::OK);
    assert_eq!(br.header(header::CONTENT_ENCODING), Some("br"));
    assert_eq!(br.header(header::VARY), Some("accept-encoding"));
    let page = unbrotli(&br.body);
    assert!(!page.contains(&token));
    let (slots, bytes) = t.ctx.frame_cache.size();
    assert_eq!((slots, bytes), (1, br.body.len()), "kept as served");

    let held = t.page(&token, Some("br"), Some(&br.etag())).await;
    assert_eq!(held.status, StatusCode::NOT_MODIFIED);
    assert!(held.body.is_empty());

    // A browser that takes gzip only: the kept page, unpacked and gzipped.
    let gz = t.page(&token, Some("gzip"), None).await;
    assert_eq!(gz.status, StatusCode::OK);
    assert_eq!(gz.header(header::CONTENT_ENCODING), Some("gzip"));
    assert_eq!(gz.etag(), br.etag(), "one tag whatever the coding");
    let mut plain = String::new();
    std::io::Read::read_to_string(&mut flate2::read::GzDecoder::new(&gz.body[..]), &mut plain)
        .unwrap();
    assert_eq!(plain, page);
    assert_eq!(
        t.ctx.frame_cache.size(),
        (slots, bytes),
        "served from the slot"
    );
}

#[tokio::test]
async fn a_write_moves_the_tag_and_replaces_the_slot() {
    let dir = tempfile::tempdir().unwrap();
    let t = setup(&dir, true).await;
    let (_, token) = t.upload("Written").await;
    let before = t.page(&token, Some("br"), None).await;
    assert_eq!(before.status, StatusCode::OK);

    t.patch(&token, "changed").await;
    let stale = t.page(&token, Some("br"), Some(&before.etag())).await;
    assert_eq!(
        stale.status,
        StatusCode::OK,
        "the old tag is not this version's"
    );
    assert_ne!(stale.etag(), before.etag());
    assert_eq!(t.ctx.frame_cache.size().0, 1, "one slot, replaced in place");

    // Another theme is another page under its own tag.
    let dark = t.page_with(&token, "?theme=dark", Some("br"), None).await;
    assert_eq!(dark.status, StatusCode::OK);
    assert_ne!(dark.etag(), stale.etag());
    assert!(unbrotli(&dark.body).contains("data-color-scheme=\"dark\""));
    assert_eq!(t.ctx.frame_cache.size().0, 2);
}

/// `p` opens `doc`: the frame token the shell would put in the frame's URL.
async fn open_as(s: &support::server::Server, p: &support::server::Person, doc: &str) -> String {
    let r = p.get(s, &format!("/d/{doc}")).await;
    assert_eq!(r.status, StatusCode::OK);
    r.json()["token"].as_str().unwrap().to_string()
}

/// A call through a frame token, as the frame makes it: no cookie, the token
/// in the path.
async fn through(
    s: &support::server::Server,
    method: &str,
    token: &str,
    route: &str,
    body: Option<Value>,
) -> support::server::Reply {
    let mut req = Request::builder()
        .method(method)
        .uri(format!("/s/{token}/{route}"))
        .header(header::HOST, "studio.test");
    if body.is_some() {
        req = req.header(header::CONTENT_TYPE, "application/json");
    }
    let body = body.map_or_else(Body::empty, |b| Body::from(b.to_string()));
    support::server::send(s, req.body(body).unwrap()).await
}

// The brief's two-person test: two people open one document. They are served
// one kept page, the same bytes under the same tag with neither token in it,
// and each one's calls carry their own token: a write through it is theirs.
#[tokio::test]
async fn two_people_share_one_page_and_each_call_carries_its_own_token() {
    let s = support::server::server_sealing(SECRET);
    s.ctx.flags.write().frame_cache = true;
    let laurance = support::server::sign_in(&s, "visionary", "napkin").await;
    let engineer = support::server::sign_in(&s, "engineer", "napkin").await;
    assert_eq!(laurance.tenant, engineer.tenant, "one agency, one library");
    let doc = support::server::instance(&s, &laurance, "ie.napkin.brief-maker", "Shared");

    let mine = open_as(&s, &laurance, &doc).await;
    let theirs = open_as(&s, &engineer, &doc).await;
    assert_ne!(mine, theirs, "a token is one person's");

    let a = through(&s, "GET", &mine, "document", None).await;
    let b = through(&s, "GET", &theirs, "document", None).await;
    assert_eq!((a.status, b.status), (StatusCode::OK, StatusCode::OK));
    assert_eq!(a.header("etag"), b.header("etag"), "one page, one tag");
    assert_eq!(a.body, b.body, "the same bytes");
    let page = String::from_utf8(a.body.to_vec()).unwrap();
    assert!(!page.contains(&mine) && !page.contains(&theirs));
    assert_eq!(s.ctx.frame_cache.size().0, 1, "kept once, for both");

    // Each write says who made it, from the token alone.
    let chain_head = |bytes: &[u8]| {
        let clan = clan_sdk::ClanFile::from_bytes(bytes.to_vec()).unwrap();
        let chain = clan_sdk::decision::DecisionChain::from_yaml(
            &clan.read_entry("agent/decision-chain.yaml").unwrap(),
        )
        .unwrap();
        chain.decisions[0].actor.clone()
    };
    for (token, person, note) in [
        (&mine, "visionary@napkin", "from Laurance"),
        (&theirs, "engineer@napkin", "from the engineer"),
    ] {
        let r = through(
            &s,
            "POST",
            token,
            "patch-data",
            // The body may claim an agent; the actor is the token's person.
            Some(serde_json::json!({
                "patch": { "note": note },
                "agent": "brief-maker",
                "action": "edit",
            })),
        )
        .await;
        assert_eq!(r.status, StatusCode::OK, "{:?}", r.body);
        let (bytes, _) = laurance.download(&s, &doc).await;
        assert_eq!(
            chain_head(&bytes).as_deref(),
            Some(format!("human:{person}").as_str()),
            "the write through {person}'s token is theirs"
        );
    }
}
