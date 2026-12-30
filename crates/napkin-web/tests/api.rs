// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The service, driven through its real router.
//!
//! The interesting properties here are the ones the desktop never had to have:
//! that a tenant is isolated, that a document id from a browser cannot become
//! an arbitrary path, and that the sandbox's authority is its token alone.

use std::sync::Arc;

use axum::body::{Body, Bytes};
use axum::http::{header, HeaderMap, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use napkin_host::NoConfig;
use napkin_web::state::AppCtx;
use serde_json::Value;
use tower::ServiceExt;

struct Server {
    _dir: tempfile::TempDir,
    ctx: Arc<AppCtx>,
    app: Router,
}

fn server(agent_cap: u32) -> Server {
    let dir = tempfile::tempdir().unwrap();
    let ctx = Arc::new(AppCtx::new(
        dir.path().to_path_buf(),
        Arc::new(NoConfig),
        None,
        agent_cap,
    ));
    let app = napkin_web::router(ctx.clone(), None, false);
    Server {
        _dir: dir,
        ctx,
        app,
    }
}

struct Reply {
    status: StatusCode,
    headers: HeaderMap,
    body: Bytes,
}

impl Reply {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or_else(|e| {
            panic!(
                "expected JSON, got {:?}: {e}",
                String::from_utf8_lossy(&self.body)
            )
        })
    }
}

async fn send(s: &Server, req: Request<Body>) -> Reply {
    let resp = s.app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let headers = resp.headers().clone();
    let body = resp.into_body().collect().await.unwrap().to_bytes();
    Reply {
        status,
        headers,
        body,
    }
}

fn request(method: &str, uri: &str, cookie: Option<&str>, body: Body) -> Request<Body> {
    let mut b = Request::builder().method(method).uri(uri);
    if let Some(c) = cookie {
        b = b.header(header::COOKIE, c);
    }
    b.body(body).unwrap()
}

async fn get(s: &Server, uri: &str, cookie: Option<&str>) -> Reply {
    send(s, request("GET", uri, cookie, Body::empty())).await
}

async fn post(s: &Server, uri: &str, cookie: &str, body: impl Into<Body>) -> Reply {
    send(s, request("POST", uri, Some(cookie), body.into())).await
}

async fn post_json(s: &Server, uri: &str, cookie: &str, body: Value) -> Reply {
    let req = Request::builder()
        .method("POST")
        .uri(uri)
        .header(header::COOKIE, cookie)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    send(s, req).await
}

/// A browser session: its cookie and the tenant it resolved to.
struct Browser {
    cookie: String,
    tenant: String,
}

async fn browser(s: &Server) -> Browser {
    let reply = get(s, "/api/session", None).await;
    assert_eq!(reply.status, StatusCode::OK);
    let set = reply
        .headers
        .get(header::SET_COOKIE)
        .expect("a first visit must be given a session")
        .to_str()
        .unwrap();
    let cookie = set.split(';').next().unwrap().to_string();
    assert!(
        set.contains("HttpOnly"),
        "the session cookie must not be script-readable"
    );
    Browser {
        cookie,
        tenant: reply.json()["tenant"].as_str().unwrap().to_string(),
    }
}

fn a_clan(title: &str) -> Vec<u8> {
    clan_sdk::create(clan_sdk::CreateOptions {
        title: title.into(),
        brief: "test brief".into(),
        document_type: None,
        no_render: false,
        schema: None,
    })
    .unwrap()
}

/// Upload a document and return `(doc id, sandbox token)`.
async fn upload(s: &Server, b: &Browser, title: &str) -> (String, String) {
    let reply = post(
        s,
        &format!("/api/t/{}/documents/upload", b.tenant),
        &b.cookie,
        a_clan(title),
    )
    .await;
    assert_eq!(
        reply.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&reply.body)
    );
    let v = reply.json();
    (
        v["path"].as_str().unwrap().into(),
        v["token"].as_str().unwrap().into(),
    )
}

// ── Sessions and tenancy ─────────────────────────────────────────────────────

#[tokio::test]
async fn a_first_visit_is_given_a_session_and_keeps_it() {
    let s = server(40);
    let b = browser(&s).await;

    // Coming back with the cookie is the same tenant, and no new cookie.
    let again = get(&s, "/api/session", Some(&b.cookie)).await;
    assert_eq!(again.json()["tenant"], b.tenant);
    assert!(again.headers.get(header::SET_COOKIE).is_none());
}

#[tokio::test]
async fn a_forged_cookie_does_not_become_a_workspace() {
    let s = server(40);
    // The tenant id becomes a directory name; a hand-written cookie is ignored
    // and the visitor is simply given a fresh session.
    let reply = get(&s, "/api/session", Some("napkin_tenant=../../etc")).await;
    assert_eq!(reply.status, StatusCode::OK);
    assert!(
        reply.headers.get(header::SET_COOKIE).is_some(),
        "must be re-issued a real session"
    );
    assert_ne!(reply.json()["tenant"], "../../etc");
}

#[tokio::test]
async fn one_tenant_cannot_address_anothers_workspace() {
    let s = server(40);
    let alice = browser(&s).await;
    let mallory = browser(&s).await;
    let (doc, _) = upload(&s, &alice, "Alice's brief").await;

    // Mallory knows the URL. The path says Alice; the session says Mallory.
    let reply = get(
        &s,
        &format!("/api/t/{}/d/{}/human-html", alice.tenant, doc),
        Some(&mallory.cookie),
    )
    .await;
    assert_eq!(reply.status, StatusCode::FORBIDDEN);

    // And the same document id under her own tenant simply does not exist.
    let reply = get(
        &s,
        &format!("/api/t/{}/d/{}/human-html", mallory.tenant, doc),
        Some(&mallory.cookie),
    )
    .await;
    assert_eq!(reply.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn document_ids_from_the_browser_cannot_escape_the_tenant() {
    let s = server(40);
    let b = browser(&s).await;
    for id in [
        "doc-..%2f..%2fetc%2fpasswd",
        "..",
        "home-..",
        "secret-x",
        "nodash",
    ] {
        let reply = get(
            &s,
            &format!("/api/t/{}/d/{}/human-html", b.tenant, id),
            Some(&b.cookie),
        )
        .await;
        assert!(
            reply.status.is_client_error(),
            "{id} answered {} — a browser-supplied id must never resolve",
            reply.status
        );
    }
}

// ── Documents ────────────────────────────────────────────────────────────────

#[tokio::test]
async fn an_uploaded_document_opens_and_comes_back_out_intact() {
    let s = server(40);
    let b = browser(&s).await;
    let bytes = a_clan("Round Trip");

    let reply = post(
        &s,
        &format!("/api/t/{}/documents/upload", b.tenant),
        &b.cookie,
        bytes.clone(),
    )
    .await;
    let v = reply.json();
    assert_eq!(v["manifest"]["title"], "Round Trip");
    assert_eq!(v["has_human_view"], true);
    assert!(
        v["token"].as_str().is_some(),
        "an open document carries its sandbox token"
    );

    let doc = v["path"].as_str().unwrap();
    let out = get(
        &s,
        &format!("/api/t/{}/d/{}/download", b.tenant, doc),
        Some(&b.cookie),
    )
    .await;
    assert_eq!(out.status, StatusCode::OK);
    assert_eq!(
        out.body.as_ref(),
        bytes.as_slice(),
        "the handoff is the archive, byte for byte"
    );
    assert!(out
        .headers
        .get(header::CONTENT_DISPOSITION)
        .unwrap()
        .to_str()
        .unwrap()
        .contains("Round-Trip.clan"));
}

#[tokio::test]
async fn junk_uploads_are_refused_rather_than_stored() {
    let s = server(40);
    let b = browser(&s).await;
    let reply = post(
        &s,
        &format!("/api/t/{}/documents/upload", b.tenant),
        &b.cookie,
        "not a zip",
    )
    .await;
    assert_eq!(reply.status, StatusCode::BAD_REQUEST);
    assert_eq!(reply.json()["ok"], false);
}

#[tokio::test]
async fn the_home_app_is_built_on_demand_and_listed_apps_start_empty() {
    let s = server(40);
    let b = browser(&s).await;

    let apps = get(&s, &format!("/api/t/{}/apps", b.tenant), Some(&b.cookie)).await;
    assert_eq!(apps.json(), serde_json::json!([]));

    let home = get(&s, &format!("/api/t/{}/home", b.tenant), Some(&b.cookie)).await;
    assert_eq!(home.status, StatusCode::OK);
    let v = home.json();
    assert_eq!(v["manifest"]["title"], "Napkin Studio");
    assert_eq!(v["is_template"], true);
    assert_eq!(v["render_model"], "authored");
}

#[tokio::test]
async fn entries_are_readable_and_unknown_ones_are_not_invented() {
    let s = server(40);
    let b = browser(&s).await;
    let (doc, _) = upload(&s, &b, "Entries").await;

    for which in ["data", "chain", "state", "context"] {
        let reply = get(
            &s,
            &format!("/api/t/{}/d/{}/entry/{}", b.tenant, doc, which),
            Some(&b.cookie),
        )
        .await;
        assert_eq!(reply.status, StatusCode::OK, "{which}");
    }
    let reply = get(
        &s,
        &format!("/api/t/{}/d/{}/entry/secrets", b.tenant, doc),
        Some(&b.cookie),
    )
    .await;
    assert_eq!(reply.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_documents_data_reads_as_json_with_the_hash_links_compare() {
    // features/brief-node.clan: the Production Tool freezes a brief's spine from this.
    let s = server(40);
    let b = browser(&s).await;
    let (doc, _) = upload(&s, &b, "First Light brief").await;
    let url = format!("/api/t/{}/d/{}/data", b.tenant, doc);
    let reply = get(&s, &url, Some(&b.cookie)).await;
    assert_eq!(reply.status, StatusCode::OK);
    let v = reply.json();
    assert_eq!(v["title"], "First Light brief");
    assert_eq!(v["path"], doc.as_str());
    assert!(v["data"].is_object(), "{v}");
    // Not approved yet: no approvals, and the version a person says is v1.
    assert_eq!(v["approvals"], 0, "{v}");
    assert_eq!(v["version"], 1, "{v}");
    let yaml = get(
        &s,
        &format!("/api/t/{}/d/{}/entry/data", b.tenant, doc),
        Some(&b.cookie),
    )
    .await;
    assert_eq!(
        v["data_sha256"],
        clan_sdk::hash::sha256_prefixed(&yaml.body),
        "the same hash a link keeps"
    );
    // Reading changes nothing: the same hash the second time.
    assert_eq!(
        get(&s, &url, Some(&b.cookie)).await.json()["data_sha256"],
        v["data_sha256"]
    );
    // Another browser (another tenant) cannot read it.
    let other = browser(&s).await;
    let theirs = get(
        &s,
        &format!("/api/t/{}/d/{}/data", b.tenant, doc),
        Some(&other.cookie),
    )
    .await;
    assert_ne!(theirs.status, StatusCode::OK);
}

#[tokio::test]
async fn a_documents_attached_files_read_with_their_words_in_its_own_workspace_only() {
    // features/producer-reads-all.clan: the Set's Producer reads a linked brief's own files.
    let s = server(40);
    let b = browser(&s).await;
    let open = |bytes: Vec<u8>| clan_sdk::ClanFile::from_bytes(bytes).unwrap();
    let data = serde_json::json!({
        "reference_assets": [
            {"type": "file", "name": "schedule.csv", "path": "human/assets/schedule.csv", "label": "Schedule.csv", "sha256": "not a hash"},
            {"type": "image", "name": "plan.png", "path": "human/assets/plan.png", "caption": "Site plan", "role": "site", "sha256": "abababababababababababababababababababababababababababababababab"},
            {"type": "file", "name": "rates.csv", "path": "human/assets/rates.csv", "label": "Our rates.csv"},
            {"type": "file", "name": "x", "path": "../../manifest.json"},
        ],
        "internal_fields": ["reference_assets[2]"],
        "materials": {"mat_1": {"kind": "prompt", "name": "Ask", "text": "Build the quayside market."}},
    });
    let mut clan = clan_sdk::patch_data(&open(a_clan("Quayside brief")), &data, None).unwrap();
    let files: [(&str, &[u8]); 6] = [
        ("human/assets/schedule.csv", b"Exit sign,6\n"),
        ("human/assets/plan.png", b"\x89PNG plan"),
        ("human/assets/rates.csv", b"Margin,40\n"),
        (
            "human/assets/.extracted/schedule.csv.txt",
            b"Row 1: Exit sign | 6",
        ),
        (
            "human/assets/.extracted/rates.csv.txt",
            b"Row 1: Margin | 40",
        ),
        (
            "human/assets/.extracted/forgotten.docx.txt",
            b"The hall is 30 by 15 m.",
        ),
    ];
    for (path, bytes) in files {
        let name = path.strip_prefix("human/assets/").unwrap();
        clan = clan_sdk::patch_asset_with(&open(clan), name, bytes.to_vec(), None).unwrap();
    }
    let up = post(
        &s,
        &format!("/api/t/{}/documents/upload", b.tenant),
        &b.cookie,
        clan,
    )
    .await;
    assert_eq!(up.status, StatusCode::OK);
    let doc = up.json()["path"].as_str().unwrap().to_string();
    let url = format!("/api/t/{}/d/{}/materials", b.tenant, doc);
    let reply = get(&s, &url, Some(&b.cookie)).await;
    assert_eq!(reply.status, StatusCode::OK);
    let v = reply.json();
    assert_eq!(v["asked"][0], "Build the quayside market.");
    let rows = v["materials"].as_array().unwrap();
    let names: Vec<&str> = rows.iter().map(|m| m["name"].as_str().unwrap()).collect();
    // every file but the one marked Internal only and the path that leaves the assets
    assert_eq!(names, ["Schedule.csv", "plan.png", "forgotten.docx"], "{v}");
    assert_eq!(rows[0]["text"], "Row 1: Exit sign | 6");
    assert_eq!(rows[1]["caption"], "Site plan");
    // features/producer-whole-brief.clan: a picture is matched and checked by the hash its brief stored
    assert_eq!(
        rows[1]["sha256"],
        "sha256:abababababababababababababababababababababababababababababababab"
    );
    assert!(
        rows[0].get("sha256").is_none(),
        "a value that is not a hash is left out"
    );
    assert!(rows[1].get("text").is_none() && rows[1]["viewed"] == true);
    assert!(!v.to_string().contains("Margin"), "{v}");

    // The picture itself, and nothing the list does not offer.
    let id = |k: usize| rows[k]["id"].as_str().unwrap().to_string();
    let plan = id(1);
    assert!(
        !plan.contains("plan"),
        "an address never carries a client's file name"
    );
    let file = get(&s, &format!("{url}/{plan}/file"), Some(&b.cookie)).await;
    assert_eq!(file.status, StatusCode::OK);
    assert_eq!(file.headers[header::CONTENT_TYPE], "image/png");
    assert_eq!(&file.body[..], b"\x89PNG plan");
    for other in [
        id(0).as_str(),
        "plan.png",
        "..%2F..%2Fshared%2Fdata.yaml",
        "nope",
    ] {
        let r = get(&s, &format!("{url}/{other}/file"), Some(&b.cookie)).await;
        assert_eq!(r.status, StatusCode::NOT_FOUND, "{other}");
    }

    // Another workspace reads neither.
    let other = browser(&s).await;
    for path in [url.clone(), format!("{url}/{plan}/file")] {
        let theirs = get(&s, &path, Some(&other.cookie)).await;
        assert_ne!(theirs.status, StatusCode::OK, "{path}");
    }
}

// ── The sandbox ──────────────────────────────────────────────────────────────

#[tokio::test]
async fn the_sandbox_token_is_the_only_authority_it_needs() {
    let s = server(40);
    let b = browser(&s).await;
    let (_doc, token) = upload(&s, &b, "Sandboxed").await;

    // No cookie: an app frame is third-party code and sends no credentials.
    let reply = get(&s, &format!("/s/{token}/chain"), None).await;
    assert_eq!(reply.status, StatusCode::OK);
    assert_eq!(
        reply
            .headers
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .unwrap(),
        "*",
        "the frame will be on another origin"
    );

    // And it is the whole authority: nothing else opens the door.
    let reply = get(&s, "/s/deadbeef/chain", Some(&b.cookie)).await;
    assert_eq!(reply.status, StatusCode::FORBIDDEN);
}

/// A deploy restarts the server, and sandbox tokens live in its memory: every
/// open page's token is dead. The refusal says so in a way the page can tell
/// from every other one (`code`), so the shell can open the document again
/// for a fresh token and retry (features/stale-token-and-menus.clan).
#[tokio::test]
async fn a_token_from_before_a_restart_is_refused_as_stale_and_a_reopen_mints_one_that_works() {
    let s = server(40);
    let b = browser(&s).await;
    let (doc, token) = upload(&s, &b, "Survives").await;

    // The same data, a new process: what a deploy does.
    let ctx = Arc::new(AppCtx::new(
        s._dir.path().to_path_buf(),
        Arc::new(NoConfig),
        None,
        40,
    ));
    let after = Server {
        _dir: tempfile::tempdir().unwrap(),
        app: napkin_web::router(ctx.clone(), None, false),
        ctx,
    };

    let body = serde_json::json!({ "patch": { "note": "kept" } }).to_string();
    for reply in [
        post(&after, &format!("/s/{token}/patch-data"), "", body.clone()).await,
        get(&after, &format!("/s/{token}/document"), None).await,
        get(&after, &format!("/s/{token}/chain"), None).await,
    ] {
        assert_eq!(reply.status, StatusCode::FORBIDDEN);
        let v = reply.json();
        assert_eq!(v["ok"], false);
        assert_eq!(v["code"], napkin_web::sandbox::STALE_TOKEN);
        assert_eq!(v["error"], "invalid or expired sandbox token");
    }

    // Any other refusal carries no such code: only a dead token makes the
    // page ask for a new one.
    let other = post(&s, &format!("/s/{token}/attach"), "", "{}").await;
    assert_eq!(other.status, StatusCode::BAD_REQUEST);
    assert!(other.json().get("code").is_none(), "{:?}", other.json());

    // Opening the document again, as the shell does, mints a token the new
    // process holds, and the write goes through on it.
    let reopened = get(
        &after,
        &format!("/api/t/{}/d/{doc}", b.tenant),
        Some(&b.cookie),
    )
    .await;
    assert_eq!(
        reopened.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&reopened.body)
    );
    let fresh = reopened.json()["token"].as_str().unwrap().to_string();
    assert_ne!(fresh, token);
    let wrote = post(&after, &format!("/s/{fresh}/patch-data"), "", body).await;
    assert_eq!(
        wrote.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&wrote.body)
    );
}

/// The same document answers the same way on the server and in the browser.
///
/// napkin-wasm is `napkin_host::handle` over a session acting as the local
/// user; napkin-web is the same table behind a token, acting as the tenant.
/// For one `.clan` the two must agree on what an app reads — its decision
/// chain above all, which is what the Research Tool counts History and its
/// blockers from — and on how the shell describes it when opened. (They once
/// seemed not to: the web shell had opened home underneath the document, so
/// its frame read home's empty chain. That was the shell's bookkeeping, pinned
/// in app/tests/httpHost.test.ts; this pins the hosts.)
#[tokio::test]
async fn the_server_and_the_browser_host_answer_alike_for_one_document() {
    let s = server(40);
    let b = browser(&s).await;
    let (doc, token) = upload(&s, &b, "Parity").await;
    // Give it a history: a person's write, then an agent's.
    for body in [
        r#"{"patch":{"verdict":"yes"},"agent":"human","rationale":"the brief says so"}"#,
        r#"{"patch":{"notes":"checked"},"agent":"agent","rationale":"a second look"}"#,
    ] {
        let r = post(&s, &format!("/s/{token}/patch-data"), &b.cookie, body).await;
        assert_eq!(
            r.status,
            StatusCode::OK,
            "{}",
            String::from_utf8_lossy(&r.body)
        );
    }
    let web_open = get(&s, &format!("/api/t/{}/d/{doc}", b.tenant), Some(&b.cookie))
        .await
        .json();
    let bytes = get(
        &s,
        &format!("/api/t/{}/d/{doc}/download", b.tenant),
        Some(&b.cookie),
    )
    .await
    .body;

    // The browser's host, as napkin-wasm builds it, over the downloaded file.
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("parity.clan");
    std::fs::write(&path, &bytes).unwrap();
    let device = napkin_host::Session::with_ctx(
        Arc::new(napkin_host::FsStore::new(dir.path().to_path_buf())),
        napkin_host::Ctx::local(),
    );
    let device_open = serde_json::to_value(device.open(path.into()).unwrap()).unwrap();

    for key in [
        "validation",
        "has_human_view",
        "render_model",
        "is_template",
        "trusted",
    ] {
        assert_eq!(
            web_open[key], device_open[key],
            "open result differs on {key}"
        );
    }
    for key in [
        "title",
        "id",
        "version",
        "updated_at",
        "sha256",
        "file_count",
    ] {
        assert_eq!(
            web_open["manifest"][key], device_open["manifest"][key],
            "manifest differs on {key}"
        );
    }

    for route in ["/chain", "/capabilities", "/spinoff-targets"] {
        let web = get(&s, &format!("/s/{token}{route}"), None).await;
        let dev = napkin_host::handle(
            &device,
            &NoConfig,
            napkin_host::HostRequest::new(route, "", Vec::new()),
        );
        assert_eq!(web.status.as_u16(), dev.status, "{route} status");
        let web: Value = serde_json::from_slice(&web.body).unwrap();
        let dev: Value = serde_json::from_slice(&dev.body).unwrap();
        assert_eq!(web, dev, "{route} differs between the hosts");
    }
    let chain: Value = serde_json::from_slice(
        &napkin_host::handle(
            &device,
            &NoConfig,
            napkin_host::HostRequest::new("/chain", "", Vec::new()),
        )
        .body,
    )
    .unwrap();
    assert!(
        chain["decisions"].as_array().is_some_and(|d| d.len() >= 2),
        "the writes must be in the chain both hosts read: {chain}"
    );
}

#[tokio::test]
async fn a_token_reaches_exactly_one_document() {
    let s = server(40);
    let b = browser(&s).await;
    let (_first, token_a) = upload(&s, &b, "First").await;
    let (_second, _token_b) = upload(&s, &b, "Second").await;

    // The token names its document; there is no path by which it names another.
    let title = get(&s, &format!("/s/{token_a}/document"), None).await;
    assert_eq!(title.status, StatusCode::OK);

    let patched = post(
        &s,
        &format!("/s/{token_a}/patch-data"),
        &b.cookie,
        r#"{"patch":{"verdict":"yes"},"agent":"human"}"#,
    )
    .await;
    assert_eq!(patched.status, StatusCode::OK);
    assert_eq!(patched.json()["keys"][0], "verdict");
}

#[tokio::test]
async fn sandbox_writes_reach_the_shell_as_events() {
    let s = server(40);
    let b = browser(&s).await;
    let (doc, token) = upload(&s, &b, "Events").await;

    let tenant = napkin_web::tenant::TenantId::parse(&b.tenant).unwrap();
    let mut rx = s.ctx.events.subscribe(&tenant);

    post(
        &s,
        &format!("/s/{token}/patch-data"),
        &b.cookie,
        r#"{"patch":{"verdict":"yes"},"agent":"human"}"#,
    )
    .await;

    let event = rx.try_recv().expect("a data write must reach the shell");
    assert_eq!(event.name, "clan-data-changed");
    // the stream is the whole tenant's: the event names its document
    assert_eq!(event.data["path"], doc.as_str());
}

#[tokio::test]
async fn an_export_the_app_builds_reaches_the_browser_as_a_handle_it_can_fetch() {
    let s = server(40);
    let b = browser(&s).await;
    let (_doc, token) = upload(&s, &b, "Export").await;

    let tenant = napkin_web::tenant::TenantId::parse(&b.tenant).unwrap();
    let mut rx = s.ctx.events.subscribe(&tenant);

    // What Brief Maker and Research do: build the HTML, hand it to clan://export.
    let r = post(
        &s,
        &format!("/s/{token}/export"),
        &b.cookie,
        r#"{"kind":"html","filename":"brief","html":"<!DOCTYPE html><html><body><h1>Probe</h1></body></html>"}"#,
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);

    let event = rx.try_recv().expect("the export must reach the shell");
    assert_eq!(event.name, "clan-export-request");
    let handle = event.data["tmpHtml"].as_str().unwrap().to_string();
    assert!(
        !handle.contains('/'),
        "the browser is given a handle, never a server path: {handle}"
    );

    // only the asking frame's token claims an app's export
    let dl = get(
        &s,
        &format!(
            "/api/t/{}/export/{handle}?kind=html&token={token}",
            b.tenant
        ),
        Some(&b.cookie),
    )
    .await;
    assert_eq!(
        dl.status,
        StatusCode::OK,
        "the shell's download of that handle must work"
    );
    assert!(String::from_utf8_lossy(&dl.body).contains("Probe"));
}

#[tokio::test]
async fn unknown_sandbox_paths_are_not_part_of_the_api_surface() {
    let s = server(40);
    let b = browser(&s).await;
    let (_doc, token) = upload(&s, &b, "Surface").await;

    assert_eq!(
        get(&s, &format!("/s/{token}/nope"), None).await.status,
        StatusCode::NOT_FOUND
    );
    // Traversal inside the sandbox path lands on an unknown route, not a file.
    let reply = get(
        &s,
        &format!("/s/{token}/assets/..%2f..%2fmanifest.yaml"),
        None,
    )
    .await;
    assert!(reply.status.is_client_error(), "answered {}", reply.status);
}

// ── Quota ────────────────────────────────────────────────────────────────────

#[tokio::test]
async fn the_agent_is_metered_on_both_paths_it_can_be_reached_from() {
    // Cap of zero: refused before anything is dispatched, so no call is made.
    let s = server(0);
    let b = browser(&s).await;
    let (_doc, token) = upload(&s, &b, "Metered").await;

    let via_shell = post_json(
        &s,
        &format!("/api/t/{}/agent/prompt", b.tenant),
        &b.cookie,
        serde_json::json!({ "text": "hi" }),
    )
    .await;
    assert_eq!(via_shell.status, StatusCode::TOO_MANY_REQUESTS);

    let via_sandbox = post(
        &s,
        &format!("/s/{token}/api-proxy"),
        &b.cookie,
        r#"{"request_kind":"agent","payload":{}}"#,
    )
    .await;
    assert_eq!(via_sandbox.status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(via_sandbox.json()["ok"], false);
}

fn middleware_task(task: &str) -> String {
    serde_json::json!({ "request_kind": "middleware",
                        "payload": { "task": task, "input": { "job_id": "job_1" } } })
    .to_string()
}

// Owner decision: only submitting work spends the quota. Polling a job is
// free; a body the meter cannot read as a poll is not.
#[tokio::test]
async fn only_task_submissions_spend_the_agent_quota() {
    let s = server(2);
    let b = browser(&s).await;
    let (_doc, token) = upload(&s, &b, "Intake").await;
    let tenant = s.ctx.tokens.resolve(&token).unwrap().tenant;
    let proxy = format!("/s/{token}/api-proxy");

    // No endpoint is configured, so each call is answered without a network
    // round trip — but a charged call is charged before it is dispatched.
    for _ in 0..5 {
        let r = post(&s, &proxy, &b.cookie, middleware_task("job_status")).await;
        assert_eq!(r.status, StatusCode::OK);
    }
    assert_eq!(s.ctx.meter.usage(&tenant).used, 0, "polls are free");

    let r = post(&s, &proxy, &b.cookie, middleware_task("start_campaign")).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(s.ctx.meter.usage(&tenant).used, 1);
    let r = post(&s, &proxy, &b.cookie, middleware_task("answer_question")).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(s.ctx.meter.usage(&tenant).used, 2);

    // The cap bites on submissions; polls of the job still get through.
    let r = post(&s, &proxy, &b.cookie, middleware_task("compose_report")).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS);
    let r = post(&s, &proxy, &b.cookie, middleware_task("job_status")).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(s.ctx.meter.usage(&tenant).used, 2);
}

#[tokio::test]
async fn a_malformed_proxy_body_is_charged() {
    let s = server(40);
    let b = browser(&s).await;
    let (_doc, token) = upload(&s, &b, "Malformed").await;
    let tenant = s.ctx.tokens.resolve(&token).unwrap().tenant;
    let proxy = format!("/s/{token}/api-proxy");

    let bodies = [
        r#"{"request_kind":"middleware","payload":{"task":"job_status""#.to_string(),
        r#"{"request_kind":"middleware","payload":{}}"#.to_string(),
        r#"{"payload":{"task":"job_status"}}"#.to_string(),
        "not json".to_string(),
    ];
    for (n, body) in bodies.iter().enumerate() {
        post(&s, &proxy, &b.cookie, body.clone()).await;
        assert_eq!(s.ctx.meter.usage(&tenant).used, n as u32 + 1, "{body}");
    }
}

// ── The shell itself ─────────────────────────────────────────────────────────

#[tokio::test]
async fn without_a_build_the_shell_says_so_instead_of_404ing() {
    let s = server(40);
    let reply = get(&s, "/", None).await;
    assert_eq!(reply.status, StatusCode::OK);
    assert!(String::from_utf8_lossy(&reply.body).contains("npm run build"));
}

/// A server with a (stand-in) shell build to serve.
fn server_with_shell() -> (Server, tempfile::TempDir) {
    let shell = tempfile::tempdir().unwrap();
    std::fs::write(
        shell.path().join("index.html"),
        "<!doctype html><title>shell</title>",
    )
    .unwrap();
    std::fs::write(shell.path().join("sw.js"), "// worker").unwrap();
    std::fs::create_dir(shell.path().join("assets")).unwrap();
    std::fs::write(
        shell.path().join("assets").join("index-abc123.js"),
        "// app",
    )
    .unwrap();
    let mut s = server(40);
    s.app = napkin_web::router(s.ctx.clone(), Some(shell.path()), false);
    (s, shell)
}

#[tokio::test]
async fn the_public_viewer_is_the_shell_and_starts_no_session() {
    let (s, _shell) = server_with_shell();
    for path in ["/view", "/view/"] {
        let reply = get(&s, path, None).await;
        assert_eq!(reply.status, StatusCode::OK, "{path}");
        assert!(String::from_utf8_lossy(&reply.body).contains("<title>shell</title>"));
        assert!(
            reply.headers.get(header::SET_COOKIE).is_none(),
            "{path} must not mint a tenant for someone who only opened a file"
        );
    }
    // The installed app's worker is served beside it, also without a session.
    let sw = get(&s, "/sw.js", None).await;
    assert_eq!(sw.status, StatusCode::OK);
    assert!(sw.headers.get(header::SET_COOKIE).is_none());
}

// ── Install and launch ───────────────────────────────────────────────────────

fn a_template(app_id: &str, name: &str) -> Vec<u8> {
    a_template_with(app_id, name, None)
}

fn a_template_with(app_id: &str, name: &str, spinoff: Option<clan_sdk::SpinoffSpec>) -> Vec<u8> {
    let base = clan_sdk::ClanFile::from_bytes(a_clan(name)).unwrap();
    clan_sdk::make_template(
        &base,
        clan_sdk::AppInfo {
            home: None,
            name: name.into(),
            app_id: app_id.into(),
            version: "1.0.0".into(),
            icon: None,
            entry: "human/index.html".into(),
            schema: Some("agent/output-schema.json".into()),
            prompt_templates: vec![],
            data_seed: None,
            spinoff,
            attach: None,
        },
        clan_sdk::MakeTemplateOptions::default(),
    )
    .unwrap()
}

// The launcher's whole loop: upload a template, install it, instantiate a
// document from it, and get back something the shell can run.
#[tokio::test]
async fn a_template_can_be_uploaded_installed_and_launched() {
    let s = server(40);
    let b = browser(&s).await;

    let uploaded = post(
        &s,
        &format!("/api/t/{}/documents/upload", b.tenant),
        &b.cookie,
        a_template("ie.napkin.test", "Test App"),
    )
    .await;
    let v = uploaded.json();
    assert_eq!(
        v["is_template"], true,
        "the shell offers to install a template"
    );
    let doc = v["path"].as_str().unwrap().to_string();

    let installed = post(
        &s,
        &format!("/api/t/{}/apps/from/{}", b.tenant, doc),
        &b.cookie,
        Body::empty(),
    )
    .await;
    assert_eq!(
        installed.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&installed.body)
    );
    assert_eq!(installed.json()["app_id"], "ie.napkin.test");

    let apps = get(&s, &format!("/api/t/{}/apps", b.tenant), Some(&b.cookie)).await;
    assert_eq!(apps.json()[0]["name"], "Test App");

    let launched = post_json(
        &s,
        &format!("/api/t/{}/documents", b.tenant),
        &b.cookie,
        serde_json::json!({ "app_id": "ie.napkin.test", "title": "My Instance" }),
    )
    .await;
    assert_eq!(
        launched.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&launched.body)
    );
    let v = launched.json();
    assert_eq!(v["manifest"]["title"], "My Instance");
    assert_eq!(
        v["is_template"], false,
        "an instance is a document, not a template"
    );
    assert_eq!(v["manifest"]["app"]["app_id"], "ie.napkin.test");

    // And it shows up as recent work.
    let recent = get(&s, &format!("/api/t/{}/recent", b.tenant), Some(&b.cookie)).await;
    let listing = recent.json();
    let titles: Vec<&str> = listing
        .as_array()
        .unwrap()
        .iter()
        .map(|d| d["title"].as_str().unwrap())
        .collect();
    assert!(titles.contains(&"My Instance"), "recents: {titles:?}");
}

// ── Export ───────────────────────────────────────────────────────────────────

// Export is the one two-step flow: the host composes and raises an event, the
// shell comes back for the bytes. The handle is the browser's stand-in for the
// desktop's save dialog, so it has to be single use and tenant-scoped.
#[tokio::test]
async fn an_export_is_composed_once_and_claimed_once() {
    let s = server(40);
    let b = browser(&s).await;
    let mallory = browser(&s).await;
    let (doc, _) = upload(&s, &b, "Exported").await;

    let tenant = napkin_web::tenant::TenantId::parse(&b.tenant).unwrap();
    let mut rx = s.ctx.events.subscribe(&tenant);

    let started = post_json(
        &s,
        &format!("/api/t/{}/d/{}/export", b.tenant, doc),
        &b.cookie,
        serde_json::json!({ "kind": "html" }),
    )
    .await;
    assert_eq!(started.status, StatusCode::OK);
    let handle = started.json()["handle"].as_str().unwrap().to_string();

    // The reply carries the handle, never a server path, and only the tab
    // that asked is told: nothing goes out on the tenant's event stream.
    assert!(!handle.contains('/'));
    assert_eq!(started.json()["filename"], "Exported");
    assert!(
        rx.try_recv().is_err(),
        "the OS export is not broadcast to the tenant's tabs"
    );

    // Nobody else can claim it.
    let stolen = get(
        &s,
        &format!("/api/t/{}/export/{}?kind=html", mallory.tenant, handle),
        Some(&mallory.cookie),
    )
    .await;
    assert_eq!(stolen.status, StatusCode::NOT_FOUND);

    let claimed = get(
        &s,
        &format!("/api/t/{}/export/{}?kind=html", b.tenant, handle),
        Some(&b.cookie),
    )
    .await;
    assert_eq!(claimed.status, StatusCode::OK);
    assert!(String::from_utf8_lossy(&claimed.body).contains("<!DOCTYPE html>"));
    assert!(claimed
        .headers
        .get(header::CONTENT_DISPOSITION)
        .unwrap()
        .to_str()
        .unwrap()
        .contains("Exported.html"));

    let again = get(
        &s,
        &format!("/api/t/{}/export/{}?kind=html", b.tenant, handle),
        Some(&b.cookie),
    )
    .await;
    assert_eq!(
        again.status,
        StatusCode::NOT_FOUND,
        "a claimed export is gone"
    );
}

// ── Client review, through the sandbox ───────────────────────────────────────
//
// The server serves the host's own routes behind the token (Contract 4 §8.1
// item 6, §8.2): which parts a client's words were about is the host's own
// word match — the middleware is never asked — and every decision is the
// tenant's: its person as the recorder, its workspace as the scope.

const SMP: &str = "single_minded_proposition";
const SAID: &str =
    "Honestly this isn't the brief we talked about. The proposition doesn't feel like us.";

/// A middleware that counts what it is asked, and answers nothing useful.
/// What it was asked is kept in memory for the test to read, and nowhere
/// else.
async fn ellis() -> (String, Arc<std::sync::Mutex<Vec<Value>>>) {
    let asked = Arc::new(std::sync::Mutex::new(Vec::new()));
    let seen = asked.clone();
    let app = Router::new().route(
        "/v1/tasks",
        axum::routing::post(move |axum::Json(body): axum::Json<Value>| {
            let seen = seen.clone();
            async move {
                seen.lock().unwrap().push(body);
                axum::Json(
                    serde_json::json!({ "error": { "type": "unknown_task", "message": "no" } }),
                )
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/v1/tasks", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, asked)
}

/// A workspace whose `middleware` proxy is `endpoint`.
struct WithMiddleware(String);

impl napkin_host::HostConfig for WithMiddleware {
    fn workspace(&self) -> Option<napkin_host::WorkspaceConfig> {
        let mut ws = napkin_host::WorkspaceConfig::default();
        ws.proxies.insert(
            "middleware".into(),
            napkin_host::config::ProxyConfig {
                endpoint: self.0.clone(),
                auth_kind: None,
                secret_ref: None,
            },
        );
        Some(ws)
    }
    fn secret(&self, _: &str) -> Option<String> {
        None
    }
}

fn server_with(config: Arc<dyn napkin_host::HostConfig>) -> Server {
    let dir = tempfile::tempdir().unwrap();
    let ctx = Arc::new(AppCtx::new(dir.path().to_path_buf(), config, None, 40));
    let app = napkin_web::router(ctx.clone(), None, false);
    Server {
        _dir: dir,
        ctx,
        app,
    }
}

/// POST a sandbox route and insist on a 200.
async fn clan_ok(s: &Server, token: &str, route: &str, body: Value) -> Value {
    let r = post(s, &format!("/s/{token}{route}"), "", body.to_string()).await;
    assert_eq!(
        r.status,
        StatusCode::OK,
        "{route}: {}",
        String::from_utf8_lossy(&r.body)
    );
    r.json()
}

/// A brief with three parts, locked through the sandbox.
async fn a_locked_brief(s: &Server, b: &Browser) -> (String, String) {
    let (doc, token) = upload(s, b, "Brief").await;
    clan_ok(
        s,
        &token,
        "/patch-data",
        serde_json::json!({ "agent": "human", "rationale": "the brief", "patch": {
            SMP: "Summer tastes better without the hangover.",
            "audience": { "primary": "Adults 25-40" },
            "tone": "Warm, dry, a little wry",
        } }),
    )
    .await;
    clan_ok(s, &token, "/approve", serde_json::json!({})).await;
    (doc, token)
}

fn client_parts() -> Value {
    serde_json::json!([
        { "address": SMP, "label": "Single-minded proposition" },
        { "address": "audience", "label": "Audience" },
        { "address": "tone", "label": "Tone" },
    ])
}

#[tokio::test]
async fn a_clients_rejection_is_matched_by_the_host_and_made_good_through_the_sandbox() {
    let (url, asked) = ellis().await;
    let s = server_with(Arc::new(WithMiddleware(url)));
    let b = browser(&s).await;
    let (_doc, token) = a_locked_brief(&s, &b).await;
    let tenant = b.tenant.clone();

    let r = clan_ok(
        &s,
        &token,
        "/client-review",
        serde_json::json!({ "answer": "rejected", "client": { "name": "Jane Murphy" },
                            "channel": "pasted_email", "said": SAID, "parts": client_parts() }),
    )
    .await;
    assert_eq!(r["suggestions"]["status"], "found", "{r}");
    assert_eq!(
        r["clan"].is_object(),
        true,
        "the reply carries the document now"
    );
    assert_eq!(
        asked.lock().unwrap().len(),
        0,
        "the middleware is never asked"
    );

    // Every decision is the tenant's: its person records, its workspace scopes.
    let chain = get(&s, &format!("/s/{token}/chain"), None).await.json();
    let decisions = chain["decisions"].as_array().unwrap();
    let (suggestion, answer) = (&decisions[0], &decisions[1]);
    assert_eq!(answer["action"], "client_answer");
    assert_eq!(answer["actor"], format!("human:{tenant}"));
    assert_eq!(answer["scope"]["org"], tenant.as_str());
    assert_eq!(answer["said"], SAID, "verbatim");
    assert_eq!(suggestion["action"], "suggest_part");
    assert_eq!(suggestion["actor"], "process:host");
    assert_eq!(suggestion["handler"], "client_parts_match@1");
    assert_eq!(suggestion["quote"], "The proposition doesn't feel like us.");
    assert_eq!(suggestion["scope"]["org"], tenant.as_str());

    let view = get(&s, &format!("/s/{token}/decisions"), None).await.json();
    assert_eq!(
        view["client"]["suggestions"][0]["decision"],
        r["suggestions"]["decisions"][0]
    );
    assert_eq!(view["lock"]["locked"], true);
    assert_eq!(
        view["lock"]["can_lock"], false,
        "which parts is not known yet"
    );

    let c = clan_ok(
        &s,
        &token,
        "/client-review/confirm",
        serde_json::json!({ "suggestion": r["suggestions"]["decisions"][0], "confirm": true }),
    )
    .await;
    let part = c["decision"].as_str().unwrap().to_string();
    let u = clan_ok(
        &s,
        &token,
        "/client-review/reopen",
        serde_json::json!({ "answer": part }),
    )
    .await;
    // No words typed under the part: the document's words, not the quote.
    assert_eq!(
        u["reason"],
        "Jane Murphy asked: Honestly this isn't the brief we talked about. The proposition doesn't feel like us."
    );
    let path = u["address"]
        .as_str()
        .unwrap()
        .split_once('#')
        .unwrap()
        .1
        .to_string();
    assert_eq!(path, SMP);
    clan_ok(
        &s,
        &token,
        "/edit",
        serde_json::json!({ "path": path, "value": "Summer, but ours.", "rationale": u["reason"], "answers": part }),
    )
    .await;
    clan_ok(&s, &token, "/approve", serde_json::json!({})).await;
    let view = get(&s, &format!("/s/{token}/decisions"), None).await.json();
    assert_eq!(view["client"]["parts"][0]["answered"], true);
    assert_eq!(view["lock"]["reopened"], serde_json::json!([]));
    assert_eq!(
        view["client"]["available"], true,
        "locked again, a client can answer"
    );
}

#[tokio::test]
async fn without_a_middleware_the_answer_is_recorded_with_its_suggestions_and_parts_are_marked_by_hand(
) {
    let s = server(40);
    let b = browser(&s).await;
    let (_doc, token) = a_locked_brief(&s, &b).await;
    let r = clan_ok(
        &s,
        &token,
        "/client-review",
        serde_json::json!({ "answer": "rejected", "client": { "name": "Jane Murphy" },
                            "channel": "pasted_email", "said": SAID, "parts": client_parts() }),
    )
    .await;
    assert_eq!(
        r["suggestions"]["status"], "found",
        "the match needs no middleware"
    );
    assert_eq!(r["suggestions"]["decisions"].as_array().unwrap().len(), 1);
    let m = clan_ok(
        &s,
        &token,
        "/client-review/confirm",
        serde_json::json!({ "review": r["decision"], "address": "tone", "answer": "accepted_with_changes" }),
    )
    .await;
    let view = get(&s, &format!("/s/{token}/decisions"), None).await.json();
    assert_eq!(view["client"]["parts"][0]["decision"], m["decision"]);
    assert_eq!(
        view["lock"]["can_lock"], true,
        "a change asked never blocks"
    );

    // Refused as the host refuses: a client answers a locked document only.
    let (_open, fresh) = upload(&s, &b, "Unlocked").await;
    let refused = post(
        &s,
        &format!("/s/{fresh}/client-review"),
        "",
        serde_json::json!({ "answer": "accepted", "client": { "name": "Jane" },
                            "channel": "none", "parts": [] })
        .to_string(),
    )
    .await;
    assert_eq!(refused.status, StatusCode::CONFLICT);
}

#[tokio::test]
async fn upstream_answers_on_the_server_as_on_the_device() {
    let s = server(40);
    let b = browser(&s).await;
    let (doc, token) = a_locked_brief(&s, &b).await;
    let web = get(&s, &format!("/s/{token}/upstream"), None).await;
    assert_eq!(web.status, StatusCode::OK);
    let web = web.json();
    assert_eq!(web["carried"], Value::Null, "not spun off");
    assert_eq!(web["upstream"], serde_json::json!([]));

    let bytes = get(
        &s,
        &format!("/api/t/{}/d/{doc}/download", b.tenant),
        Some(&b.cookie),
    )
    .await
    .body;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("brief.clan");
    std::fs::write(&path, &bytes).unwrap();
    let device = napkin_host::Session::with_ctx(
        Arc::new(napkin_host::FsStore::new(dir.path().to_path_buf())),
        napkin_host::Ctx::local(),
    );
    device.open(path.into()).unwrap();
    let dev = napkin_host::handle(
        &device,
        &NoConfig,
        napkin_host::HostRequest::new("/upstream", "", Vec::new()),
    );
    assert_eq!(dev.status, 200);
    assert_eq!(web, serde_json::from_slice::<Value>(&dev.body).unwrap());
}

#[tokio::test]
async fn upstream_names_the_tenants_parent_and_what_changed_in_it() {
    let s = server(40);
    let b = browser(&s).await;
    let t = |p: &str| format!("/api/t/{}{p}", b.tenant);
    let spec = clan_sdk::SpinoffSpec {
        upstream: true,
        ..Default::default()
    };
    let up = post(
        &s,
        &t("/documents/upload"),
        &b.cookie,
        a_template_with("ie.napkin.child", "Child", Some(spec)),
    )
    .await;
    let template = up.json()["path"].as_str().unwrap().to_string();
    let installed = post(
        &s,
        &t(&format!("/apps/from/{template}")),
        &b.cookie,
        Body::empty(),
    )
    .await;
    assert_eq!(
        installed.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&installed.body)
    );

    let (parent, parent_token) = upload(&s, &b, "Parent").await;
    clan_ok(
        &s,
        &parent_token,
        "/patch-data",
        serde_json::json!({ "agent": "human", "rationale": "first", "patch": { "tone": "Warm" } }),
    )
    .await;
    let child = post_json(
        &s,
        &t(&format!("/d/{parent}/spinoff")),
        &b.cookie,
        serde_json::json!({ "app_id": "ie.napkin.child" }),
    )
    .await;
    assert_eq!(
        child.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&child.body)
    );
    let child_token = child.json()["token"].as_str().unwrap().to_string();

    let v = get(&s, &format!("/s/{child_token}/upstream"), None)
        .await
        .json();
    let parent_id = v["carried"]["document_id"].as_str().unwrap().to_string();
    assert_eq!(v["upstream"][0]["document_id"], parent_id.as_str());
    assert_eq!(
        v["upstream"][0]["in_store"], true,
        "the tenant's own store holds it"
    );
    assert_eq!(v["upstream"][0]["status"], "current");

    clan_ok(&s, &parent_token, "/patch-data",
            serde_json::json!({ "agent": "human", "rationale": "later", "patch": { "tone": "Bright" } })).await;
    let v = get(&s, &format!("/s/{child_token}/upstream"), None)
        .await
        .json();
    assert_eq!(v["upstream"][0]["status"], "changed");
    assert_eq!(v["upstream"][0]["changed"]["data"], true);
    assert_eq!(v["upstream"][0]["decisions_since"], 1);
}

/// UAT round 4 F24: a brief locked twice is v2 in `/data`, and a project spun off from it carries both locks in its
/// chain as the host writes them, with the brief's bare document id as the target (not `<id>#…`). Production's
/// clan-store counts these for the Brief node's version (`approvalsCarried`), so this pins the shape it must read.
#[tokio::test]
async fn a_brief_locked_twice_is_v2_and_its_spinoff_carries_both_locks_on_the_bare_id() {
    let s = server(40);
    let b = browser(&s).await;
    let t = |p: &str| format!("/api/t/{}{p}", b.tenant);
    let spec = clan_sdk::SpinoffSpec {
        upstream: true,
        ..Default::default()
    };
    let up = post(
        &s,
        &t("/documents/upload"),
        &b.cookie,
        a_template_with("ie.napkin.child", "Child", Some(spec)),
    )
    .await;
    let template = up.json()["path"].as_str().unwrap().to_string();
    let installed = post(
        &s,
        &t(&format!("/apps/from/{template}")),
        &b.cookie,
        Body::empty(),
    )
    .await;
    assert_eq!(installed.status, StatusCode::OK);

    let (brief, token) = a_locked_brief(&s, &b).await;
    clan_ok(
        &s,
        &token,
        "/unapprove",
        serde_json::json!({ "rationale": "One more change." }),
    )
    .await;
    clan_ok(&s, &token, "/approve", serde_json::json!({})).await;

    let v = get(&s, &t(&format!("/d/{brief}/data")), Some(&b.cookie))
        .await
        .json();
    assert_eq!(v["approvals"], 2, "{v}");
    assert_eq!(v["version"], 2, "{v}");
    let brief_id = v["document_id"].as_str().unwrap().to_string();

    let child = post_json(
        &s,
        &t(&format!("/d/{brief}/spinoff")),
        &b.cookie,
        serde_json::json!({ "app_id": "ie.napkin.child" }),
    )
    .await;
    assert_eq!(
        child.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&child.body)
    );
    let child_token = child.json()["token"].as_str().unwrap().to_string();
    let chain = get(&s, &format!("/s/{child_token}/chain"), None)
        .await
        .json();
    let approves: Vec<&Value> = chain["decisions"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|d| d["kind"] == "approve")
        .collect();
    assert_eq!(approves.len(), 2, "{chain}");
    for d in approves {
        assert_eq!(
            d["targets"],
            serde_json::json!([brief_id.clone()]),
            "the lock targets the bare id"
        );
    }
}

// ── Accounts (NAPKIN_AUTH=local) ─────────────────────────────────────────────

fn accounts_server() -> (Server, napkin_web::auth::Local) {
    let dir = tempfile::tempdir().unwrap();
    let ctx = Arc::new(AppCtx::new(
        dir.path().to_path_buf(),
        Arc::new(NoConfig),
        None,
        40,
    ));
    let users = dir.path().join("accounts.json");
    let identity = napkin_web::tenant::Identity {
        mode: napkin_web::tenant::Mode::Accounts {
            provider: napkin_web::auth::Provider::Local(napkin_web::auth::Local::new(
                users.clone(),
            )),
            sessions: napkin_web::auth::Sessions::new(&[9u8; 32]).unwrap(),
        },
        secure: false,
    };
    let app = napkin_web::router_with(ctx.clone(), None, Arc::new(identity));
    (
        Server {
            _dir: dir,
            ctx,
            app,
        },
        napkin_web::auth::Local::new(users),
    )
}

fn json_body(v: Value) -> Body {
    Body::from(v.to_string())
}

fn json_req(uri: &str, cookie: Option<&str>, v: Value) -> Request<Body> {
    let mut b = Request::builder()
        .method("POST")
        .uri(uri)
        .header(header::CONTENT_TYPE, "application/json");
    if let Some(c) = cookie {
        b = b.header(header::COOKIE, c);
    }
    b.body(json_body(v)).unwrap()
}

fn session_cookie(r: &Reply) -> String {
    r.headers
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .find(|v| v.starts_with("napkin_session="))
        .map(|v| v.split(';').next().unwrap().to_string())
        .expect("a session cookie")
}

#[tokio::test]
async fn a_person_signs_in_as_user_at_agency_and_chooses_their_password_first() {
    let (s, local) = accounts_server();
    local
        .add("engineer@napkin", "Temporary-1234", Some("Shrey"))
        .unwrap();
    local
        .add("visionary@napkin", "Temporary-5678", Some("Laurance"))
        .unwrap();

    // without a session, the API asks for one; sign-in itself is answered
    let r = send(&s, request("GET", "/api/session", None, Body::empty())).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    assert_eq!(r.json()["signin"], true);

    let r = send(
        &s,
        json_req(
            "/api/auth/sign-in",
            None,
            serde_json::json!({"username": "engineer@napkin", "password": "nope"}),
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);

    // the temporary password leads to choosing one's own
    let r = send(
        &s,
        json_req(
            "/api/auth/sign-in",
            None,
            serde_json::json!({"username": "Engineer@Napkin", "password": "Temporary-1234"}),
        ),
    )
    .await;
    assert_eq!(r.json()["step"], "new_password");
    let challenge = r.json()["session"].as_str().unwrap().to_string();
    let r = send(&s, json_req("/api/auth/new-password", None,
        serde_json::json!({"username": "engineer@napkin", "session": challenge, "password": "short"}))).await;
    assert_eq!(
        r.status,
        StatusCode::UNAUTHORIZED,
        "a weak password is refused"
    );
    let r = send(&s, json_req("/api/auth/new-password", None,
        serde_json::json!({"username": "engineer@napkin", "session": challenge, "password": "MyOwnPassword9"}))).await;
    assert_eq!(r.status, StatusCode::OK);
    let mine = session_cookie(&r);

    // signed in: the agency's workspace, the person named
    let r = send(
        &s,
        request("GET", "/api/session", Some(&mine), Body::empty()),
    )
    .await;
    let me = r.json();
    assert_eq!(me["user"]["username"], "engineer@napkin");
    assert_eq!(me["user"]["name"], "Shrey");
    let workspace = me["tenant"].as_str().unwrap().to_string();
    assert_eq!(
        workspace,
        napkin_web::tenant::TenantId::of_agency("napkin").to_string()
    );

    // a colleague in the same agency works in the same workspace
    let r = send(
        &s,
        json_req(
            "/api/auth/sign-in",
            None,
            serde_json::json!({"username": "visionary@napkin", "password": "Temporary-5678"}),
        ),
    )
    .await;
    let c = r.json()["session"].as_str().unwrap().to_string();
    let r = send(&s, json_req("/api/auth/new-password", None,
        serde_json::json!({"username": "visionary@napkin", "session": c, "password": "Laurances-own-1"}))).await;
    let theirs = session_cookie(&r);
    let r = send(
        &s,
        request("GET", "/api/session", Some(&theirs), Body::empty()),
    )
    .await;
    assert_eq!(r.json()["tenant"], workspace.as_str());
    assert_eq!(r.json()["user"]["username"], "visionary@napkin");

    // a workspace that is not yours is refused, and a forged cookie is no session
    let other = napkin_web::tenant::TenantId::of_agency("javelin");
    let r = send(
        &s,
        request(
            "GET",
            &format!("/api/t/{other}/apps"),
            Some(&mine),
            Body::empty(),
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let r = send(
        &s,
        request(
            "GET",
            "/api/session",
            Some("napkin_session=e30.forged"),
            Body::empty(),
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);

    // signing out clears the cookie
    let r = send(
        &s,
        json_req("/api/auth/sign-out", Some(&mine), serde_json::json!({})),
    )
    .await;
    assert!(r
        .headers
        .get_all(header::SET_COOKIE)
        .iter()
        .any(|v| v.to_str().unwrap().contains("Max-Age=0")));
    let _ = &s.ctx;
}

// ── The roster (NAPKIN_AUTH=roster): a name and an agency, no password ───────

fn roster_server(roster: &str) -> Server {
    let dir = tempfile::tempdir().unwrap();
    let ctx = Arc::new(AppCtx::new(
        dir.path().to_path_buf(),
        Arc::new(NoConfig),
        None,
        40,
    ));
    let path = dir.path().join("accounts.tsv");
    std::fs::write(&path, roster).unwrap();
    let identity = napkin_web::tenant::Identity {
        mode: napkin_web::tenant::Mode::Accounts {
            provider: napkin_web::auth::Provider::Roster(
                napkin_web::auth::Roster::open(dir.path().join("_people"), &path).unwrap(),
            ),
            // the same key as accounts_server(): one deployment, switched
            sessions: napkin_web::auth::Sessions::new(&[9u8; 32]).unwrap(),
        },
        secure: false,
    };
    let app = napkin_web::router_with(ctx.clone(), None, Arc::new(identity));
    Server {
        _dir: dir,
        ctx,
        app,
    }
}

#[tokio::test]
async fn a_person_on_the_roster_signs_in_with_their_name_and_agency_alone() {
    let s = roster_server("engineer@napkin\tShrey\nvisionary@napkin\tLaurance\n");

    // the sign-in screen is told there is no password to ask for
    let r = send(&s, request("GET", "/api/session", None, Body::empty())).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    assert_eq!(r.json()["signin"], true);
    assert_eq!(r.json()["password"], false);

    let r = send(
        &s,
        json_req(
            "/api/auth/sign-in",
            None,
            serde_json::json!({"user": " Engineer ", "agency": "Napkin"}),
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    let mine = session_cookie(&r);
    let me = send(
        &s,
        request("GET", "/api/session", Some(&mine), Body::empty()),
    )
    .await
    .json();
    assert_eq!(me["user"]["username"], "engineer@napkin");
    assert_eq!(me["user"]["name"], "Shrey");
    assert_eq!(
        me["tenant"],
        napkin_web::tenant::TenantId::of_agency("napkin").to_string()
    );

    // the old body shape still works
    let r = send(
        &s,
        json_req(
            "/api/auth/sign-in",
            None,
            serde_json::json!({"username": "visionary@napkin"}),
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);

    // names off the roster, and a known user in another agency, are refused
    for body in [
        serde_json::json!({"user": "intruder", "agency": "napkin"}),
        serde_json::json!({"user": "engineer", "agency": "javelin"}),
        serde_json::json!({"user": "engineer", "agency": ""}),
    ] {
        let r = send(&s, json_req("/api/auth/sign-in", None, body.clone())).await;
        assert_eq!(r.status, StatusCode::UNAUTHORIZED, "{body}");
        assert!(r.json()["error"].as_str().unwrap().len() > 0);
    }

    // there is no password step to reach
    let r = send(
        &s,
        json_req(
            "/api/auth/new-password",
            None,
            serde_json::json!({"username": "engineer@napkin", "session": "x", "password": "Anything-123"}),
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_session_from_before_the_switch_to_the_roster_still_signs_in() {
    // signed in on the password server...
    let (before, local) = accounts_server();
    local
        .add("engineer@napkin", "Temporary-1234", Some("Shrey"))
        .unwrap();
    let r = send(
        &before,
        json_req(
            "/api/auth/sign-in",
            None,
            serde_json::json!({"username": "engineer@napkin", "password": "Temporary-1234"}),
        ),
    )
    .await;
    let c = r.json()["session"].as_str().unwrap().to_string();
    let r = send(&before, json_req("/api/auth/new-password", None,
        serde_json::json!({"username": "engineer@napkin", "session": c, "password": "MyOwnPassword9"}))).await;
    let cookie = session_cookie(&r);

    // ...the same cookie is a session on the roster server with the same key
    let after = roster_server("engineer@napkin\tShrey\n");
    let r = send(
        &after,
        request("GET", "/api/session", Some(&cookie), Body::empty()),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.json()["user"]["username"], "engineer@napkin");
}

#[tokio::test]
async fn a_roster_session_is_no_session_on_a_password_server_with_the_same_key() {
    // signed in on the roster server, with no password...
    let before = roster_server("engineer@napkin\tShrey\n");
    let r = send(
        &before,
        json_req(
            "/api/auth/sign-in",
            None,
            serde_json::json!({"username": "engineer@napkin"}),
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    let cookie = session_cookie(&r);

    // ...is asked for a password on the password server with the same key
    let (after, local) = accounts_server();
    local
        .add("engineer@napkin", "Temporary-1234", Some("Shrey"))
        .unwrap();
    let r = send(
        &after,
        request("GET", "/api/session", Some(&cookie), Body::empty()),
    )
    .await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    assert_eq!(r.json()["signin"], true);
    assert_eq!(r.json()["password"], true);
}

// ── The dogfood build (NAPKIN_DOGFOOD=1) ─────────────────────────────────────

/// A roster server that records everything, as staging runs it.
fn dogfood_server(on: bool) -> (Server, Option<Arc<napkin_web::dogfood::Dogfood>>) {
    dogfood_server_with(on, Arc::new(NoConfig))
}

fn dogfood_server_with(
    on: bool,
    config: Arc<dyn napkin_host::HostConfig>,
) -> (Server, Option<Arc<napkin_web::dogfood::Dogfood>>) {
    let dir = tempfile::tempdir().unwrap();
    let roster = dir.path().join("accounts.tsv");
    std::fs::write(&roster, "engineer@napkin\tShrey\nlead@javelin\tJo\n").unwrap();
    let dog = on.then(|| {
        napkin_web::dogfood::Dogfood::start(
            dir.path().join("_dogfood"),
            Some(dir.path().join("_runlog")),
            16,
        )
    });
    let ctx =
        Arc::new(AppCtx::new(dir.path().to_path_buf(), config, None, 40).with_dogfood(dog.clone()));
    let identity = napkin_web::tenant::Identity {
        mode: napkin_web::tenant::Mode::Accounts {
            provider: napkin_web::auth::Provider::Roster(
                napkin_web::auth::Roster::open(dir.path().join("_people"), &roster).unwrap(),
            ),
            sessions: napkin_web::auth::Sessions::new(&[9u8; 32]).unwrap(),
        },
        secure: false,
    };
    let app = napkin_web::router_with(ctx.clone(), None, Arc::new(identity));
    (
        Server {
            _dir: dir,
            ctx,
            app,
        },
        dog,
    )
}

async fn sign_in_as(s: &Server, user: &str, agency: &str) -> String {
    let r = send(
        s,
        json_req(
            "/api/auth/sign-in",
            None,
            serde_json::json!({"user": user, "agency": agency}),
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    session_cookie(&r)
}

#[tokio::test]
async fn without_the_flag_nothing_is_recorded_and_the_routes_do_not_exist() {
    let (s, _) = dogfood_server(false);
    let me = sign_in_as(&s, "engineer", "napkin").await;
    let v = send(&s, request("GET", "/api/session", Some(&me), Body::empty()))
        .await
        .json();
    assert_eq!(v["dogfood"], false);
    for (method, uri) in [
        ("POST", "/api/dogfood/events"),
        ("POST", "/api/dogfood/consent"),
        ("GET", "/api/dogfood/export"),
        ("POST", "/api/dogfood/purge"),
    ] {
        let r = send(
            &s,
            Request::builder()
                .method(method)
                .uri(uri)
                .header(header::COOKIE, &me)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(r#"{"events":[]}"#))
                .unwrap(),
        )
        .await;
        assert_eq!(r.status, StatusCode::NOT_FOUND, "{method} {uri}");
    }
    let _ = &s.ctx;
}

#[tokio::test]
async fn a_dogfood_build_records_everything_an_account_does_after_it_agrees() {
    let (s, dog) = dogfood_server(true);
    let dog = dog.unwrap();
    let me = sign_in_as(&s, "engineer", "napkin").await;

    // the shell is told to show the notice; nothing is taken before consent
    let v = send(&s, request("GET", "/api/session", Some(&me), Body::empty()))
        .await
        .json();
    assert_eq!(v["dogfood"], true);
    assert_eq!(v["consented"], false);
    let tenant = v["tenant"].as_str().unwrap().to_string();
    let batch = serde_json::json!({"events": [{"kind": "click", "name": "Generate", "doc": "d1", "at": "t0"}]});
    let r = send(
        &s,
        json_req("/api/dogfood/events", Some(&me), batch.clone()),
    )
    .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    dog.flush();
    assert_eq!(dog.export(None, None, None), "");

    let r = send(
        &s,
        json_req("/api/dogfood/consent", Some(&me), serde_json::json!({})),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    let v = send(&s, request("GET", "/api/session", Some(&me), Body::empty()))
        .await
        .json();
    assert_eq!(v["consented"], true);

    // shell events, an /api request and an app frame's clan:// call, bodies capped
    let r = send(&s, json_req("/api/dogfood/events", Some(&me), batch)).await;
    assert_eq!(r.json()["recorded"], 1);
    let r = post(
        &s,
        &format!("/api/t/{tenant}/documents/upload"),
        &me,
        a_clan("Dogfood"),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    let token = r.json()["token"].as_str().unwrap().to_string();
    post(
        &s,
        &format!("/s/{token}/patch-data"),
        "",
        r#"{"patch":{"verdict":"a long answer to keep"},"agent":"human"}"#,
    )
    .await;

    let r = send(
        &s,
        request("GET", "/api/dogfood/export", Some(&me), Body::empty()),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    let lines: Vec<Value> = String::from_utf8_lossy(&r.body)
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    let find = |kind: &str, name: &str| {
        lines
            .iter()
            .find(|e| e["kind"] == kind && e["name"].as_str().unwrap().contains(name))
            .unwrap_or_else(|| panic!("no {kind} {name} in {lines:#?}"))
            .clone()
    };
    assert!(lines
        .iter()
        .all(|e| e["account"] == "engineer@napkin" && e["agency"] == "napkin"));
    find("consent", "acknowledged");
    let click = find("click", "Generate");
    assert_eq!(click["doc"], "d1");
    assert_eq!(click["data"]["at"], "t0");
    let upload = find("request", "/documents/upload");
    assert_eq!(upload["data"]["status"], 200);
    assert_eq!(
        upload["data"]["body"]["truncated"], true,
        "a 16-byte cap cuts the upload"
    );
    let patch = find("request", "clan://patch-data");
    assert_eq!(patch["data"]["body"]["text"], r#"{"patch":{"verdi"#);
    assert!(patch["doc"].is_string());
}

#[tokio::test]
async fn only_napkins_own_accounts_read_or_purge_the_record() {
    let (s, dog) = dogfood_server(true);
    let dog = dog.unwrap();
    let them = sign_in_as(&s, "lead", "javelin").await;
    send(
        &s,
        json_req("/api/dogfood/consent", Some(&them), serde_json::json!({})),
    )
    .await;
    send(
        &s,
        json_req(
            "/api/dogfood/events",
            Some(&them),
            serde_json::json!({"events": [{"kind": "feedback", "name": "brief", "data": {"thumb": "down", "note": "slow"}}]}),
        ),
    )
    .await;
    for (method, uri) in [
        ("GET", "/api/dogfood/export"),
        ("POST", "/api/dogfood/purge"),
    ] {
        let r = send(
            &s,
            Request::builder()
                .method(method)
                .uri(uri)
                .header(header::COOKIE, &them)
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(r.status, StatusCode::FORBIDDEN, "{method} {uri}");
    }

    let me = sign_in_as(&s, "engineer", "napkin").await;
    let r = send(
        &s,
        request(
            "GET",
            "/api/dogfood/export?agency=javelin",
            Some(&me),
            Body::empty(),
        ),
    )
    .await;
    // their feedback is there (its data over the 16-byte test cap, so kept capped)
    let theirs = String::from_utf8_lossy(&r.body).to_string();
    assert!(theirs.contains("\"kind\":\"feedback\""), "{theirs}");
    let r = send(
        &s,
        json_req("/api/dogfood/purge", Some(&me), serde_json::json!({})),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    assert!(r.json()["removed_files"].as_u64().unwrap() >= 2);
    assert_eq!(dog.export(None, None, None), "");
    // the purge took the acknowledgements too: the notice shows again
    let v = send(
        &s,
        request("GET", "/api/session", Some(&them), Body::empty()),
    )
    .await
    .json();
    assert_eq!(v["consented"], false);
}

/// A middleware that answers every task as a queued job `job_0123abcd`.
struct StubMiddleware(String);

impl napkin_host::HostConfig for StubMiddleware {
    fn workspace(&self) -> Option<napkin_host::WorkspaceConfig> {
        serde_json::from_value(serde_json::json!({
            "proxies": {"middleware": {"endpoint": self.0}},
        }))
        .ok()
    }
    fn secret(&self, _: &str) -> Option<String> {
        None
    }
}

async fn stub_middleware() -> String {
    let app = Router::new().route(
        "/v1/tasks",
        axum::routing::post(|| async {
            axum::Json(serde_json::json!({
                "api": "napkin.middleware/1", "task": "draft_brief", "handler": "draft_brief@1",
                "job": {"id": "job_0123abcd", "state": "queued"},
                "result": {"summary": "queued"}, "change": null, "trace": {},
            }))
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("http://{addr}/v1/tasks")
}

#[tokio::test]
async fn an_app_call_that_starts_a_job_records_the_job_and_polls_fold() {
    let (s, dog) = dogfood_server_with(true, Arc::new(StubMiddleware(stub_middleware().await)));
    let dog = dog.unwrap();
    let me = sign_in_as(&s, "engineer", "napkin").await;
    send(
        &s,
        json_req("/api/dogfood/consent", Some(&me), serde_json::json!({})),
    )
    .await;
    let v = send(&s, request("GET", "/api/session", Some(&me), Body::empty()))
        .await
        .json();
    let tenant = v["tenant"].as_str().unwrap().to_string();
    let r = post(
        &s,
        &format!("/api/t/{tenant}/documents/upload"),
        &me,
        a_clan("Jobs"),
    )
    .await;
    let token = r.json()["token"].as_str().unwrap().to_string();
    let r = post(
        &s,
        &format!("/s/{token}/api-proxy"),
        "",
        middleware_task("draft_brief"),
    )
    .await;
    assert_eq!(
        r.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&r.body)
    );
    for _ in 0..4 {
        post(&s, &format!("/s/{token}/edit-mode"), "", "").await;
    }
    let all = dog.export(None, None, None);
    let lines: Vec<Value> = all
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    let call = lines
        .iter()
        .find(|e| e["name"] == "clan://api-proxy")
        .unwrap_or_else(|| panic!("{all}"));
    assert_eq!(call["data"]["job"], "job_0123abcd");
    let edit: Vec<&Value> = lines
        .iter()
        .filter(|e| e["name"] == "clan://edit-mode")
        .collect();
    assert_eq!(edit.len(), 2, "first call and one repeat line: {all}");
    assert_eq!(edit[1]["kind"], "repeat");
    assert_eq!(edit[1]["data"]["count"], 3);
}

#[tokio::test]
async fn a_jobs_run_log_is_napkins_to_read_and_goes_with_the_purge() {
    let (s, _) = dogfood_server(false);
    let me = sign_in_as(&s, "engineer", "napkin").await;
    let r = send(
        &s,
        request(
            "GET",
            "/api/dogfood/runlog?job=job_1",
            Some(&me),
            Body::empty(),
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::NOT_FOUND, "not a dogfood build");

    let (s, dog) = dogfood_server(true);
    let dog = dog.unwrap();
    let day = s._dir.path().join("_runlog").join("2026-10-06");
    std::fs::create_dir_all(&day).unwrap();
    std::fs::write(
        day.join("draft_brief-job_0a1b.jsonl"),
        "{\"ev\":\"job_end\"}\n",
    )
    .unwrap();
    let them = sign_in_as(&s, "lead", "javelin").await;
    let r = send(
        &s,
        request(
            "GET",
            "/api/dogfood/runlog?job=job_0a1b",
            Some(&them),
            Body::empty(),
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let me = sign_in_as(&s, "engineer", "napkin").await;
    for (job, want) in [
        ("job_0a1b", StatusCode::OK),
        ("job_ffff", StatusCode::NOT_FOUND),
        ("..%2F..%2Faccounts.tsv", StatusCode::NOT_FOUND),
    ] {
        let r = send(
            &s,
            request(
                "GET",
                &format!("/api/dogfood/runlog?job={job}"),
                Some(&me),
                Body::empty(),
            ),
        )
        .await;
        assert_eq!(r.status, want, "{job}");
    }
    let r = send(
        &s,
        request(
            "GET",
            "/api/dogfood/runlog?job=job_0a1b",
            Some(&me),
            Body::empty(),
        ),
    )
    .await;
    assert_eq!(String::from_utf8_lossy(&r.body), "{\"ev\":\"job_end\"}\n");
    send(
        &s,
        json_req("/api/dogfood/purge", Some(&me), serde_json::json!({})),
    )
    .await;
    assert_eq!(dog.runlog("job_0a1b"), None);
    assert!(s._dir.path().join("_runlog").is_dir());
}

// ── Exports reach only the tab that asked (features/pdf-export.clan) ─────────
//
// Events go to every tab of a tenant, and in accounts mode the tenant is the
// whole agency. A single-use export handle on that stream was claimed by
// whichever tab got there first: a bystander got the PDF, and the person who
// clicked got the 404 as a JSON file.

async fn signed_in(s: &Server, local: &napkin_web::auth::Local, user: &str) -> String {
    local.add(user, "Temporary-1234", None).unwrap();
    let r = send(
        s,
        json_req(
            "/api/auth/sign-in",
            None,
            serde_json::json!({"username": user, "password": "Temporary-1234"}),
        ),
    )
    .await;
    let c = r.json()["session"].as_str().unwrap().to_string();
    let r = send(
        s,
        json_req(
            "/api/auth/new-password",
            None,
            serde_json::json!({"username": user, "session": c, "password": "Their-own-pass9"}),
        ),
    )
    .await;
    session_cookie(&r)
}

#[tokio::test]
async fn two_tabs_of_one_agency_do_not_take_each_others_export() {
    let (s, local) = accounts_server();
    let a = signed_in(&s, &local, "engineer@napkin").await;
    let b = signed_in(&s, &local, "visionary@napkin").await;
    let tenant = napkin_web::tenant::TenantId::of_agency("napkin");
    let t = tenant.to_string();

    // A uploads a document; B opens the same one in their own tab
    let up = post(
        &s,
        &format!("/api/t/{t}/documents/upload"),
        &a,
        a_clan("Shared"),
    )
    .await;
    assert_eq!(up.status, StatusCode::OK);
    let doc = up.json()["path"].as_str().unwrap().to_string();
    let a_token = up.json()["token"].as_str().unwrap().to_string();
    let a_frame = up.json()["frame"].as_str().map(String::from);
    let opened = get(&s, &format!("/api/t/{t}/d/{doc}"), Some(&b)).await;
    let b_token = opened.json()["token"].as_str().unwrap().to_string();
    assert_ne!(a_token, b_token, "each person's tab has its own frame");

    let mut every_tab = s.ctx.events.subscribe(&tenant);

    // The OS export: the handle goes back to A alone, not onto everyone's stream.
    let started = post_json(
        &s,
        &format!("/api/t/{t}/d/{doc}/export"),
        &a,
        serde_json::json!({ "kind": "html" }),
    )
    .await;
    assert_eq!(started.status, StatusCode::OK);
    assert!(
        every_tab.try_recv().is_err(),
        "an OS export must not be broadcast to the agency's other tabs"
    );
    let handle = started.json()["handle"].as_str().unwrap().to_string();
    assert_eq!(started.json()["filename"], "Shared");
    let mine = get(
        &s,
        &format!("/api/t/{t}/export/{handle}?kind=html"),
        Some(&a),
    )
    .await;
    assert_eq!(mine.status, StatusCode::OK);

    // An app's own export: every tab hears of it, tagged with the asking frame,
    // and only that frame's token claims it.
    let r = post(
        &s,
        &format!("/s/{a_token}/export"),
        &a,
        r#"{"kind":"html","filename":"brief","html":"<!DOCTYPE html><html><body><h1>Probe</h1></body></html>"}"#,
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    let event = every_tab
        .try_recv()
        .expect("the asking tab must hear of it");
    assert_eq!(event.name, "clan-export-request");
    assert!(a_frame.is_some(), "an open tells the tab its frame id");
    assert_eq!(
        event.data["frame"].as_str(),
        a_frame.as_deref(),
        "tagged with the asking frame"
    );
    assert!(
        !event.data.to_string().contains(&a_token),
        "the event never carries a frame's token"
    );
    let handle = event.data["tmpHtml"].as_str().unwrap().to_string();
    let theirs = get(
        &s,
        &format!("/api/t/{t}/export/{handle}?kind=html&token={b_token}"),
        Some(&b),
    )
    .await;
    assert_eq!(
        theirs.status,
        StatusCode::NOT_FOUND,
        "a bystander tab cannot claim it"
    );
    let no_token = get(
        &s,
        &format!("/api/t/{t}/export/{handle}?kind=html"),
        Some(&b),
    )
    .await;
    assert_eq!(no_token.status, StatusCode::NOT_FOUND);
    let mine = get(
        &s,
        &format!("/api/t/{t}/export/{handle}?kind=html&token={a_token}"),
        Some(&a),
    )
    .await;
    assert_eq!(mine.status, StatusCode::OK, "the asking tab still gets it");
    assert!(String::from_utf8_lossy(&mine.body).contains("Probe"));
}

// ── Clients and the library listing (feature landing-circles) ────────────────

async fn send_json(s: &Server, method: &str, uri: &str, cookie: &str, body: Value) -> Reply {
    let req = Request::builder()
        .method(method)
        .uri(uri)
        .header(header::COOKIE, cookie)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    send(s, req).await
}

/// Install a template app for `b`'s tenant, as the launcher's loop does.
async fn install_app(s: &Server, b: &Browser, app_id: &str, name: &str) {
    let up = post(
        s,
        &format!("/api/t/{}/documents/upload", b.tenant),
        &b.cookie,
        a_template(app_id, name),
    )
    .await;
    let doc = up.json()["path"].as_str().unwrap().to_string();
    let r = post(
        s,
        &format!("/api/t/{}/apps/from/{}", b.tenant, doc),
        &b.cookie,
        Body::empty(),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
}

async fn add_client(s: &Server, b: &Browser, name: &str) -> Value {
    let r = post_json(
        s,
        &format!("/api/t/{}/clients", b.tenant),
        &b.cookie,
        serde_json::json!({ "name": name }),
    )
    .await;
    assert_eq!(
        r.status,
        StatusCode::CREATED,
        "{}",
        String::from_utf8_lossy(&r.body)
    );
    r.json()
}

/// A worked document (it has its own title, so it is not blank).
async fn new_doc(s: &Server, b: &Browser, app: &str, title: &str, client: Option<&str>) -> Reply {
    let mut body = serde_json::json!({ "app_id": app, "title": title });
    if let Some(c) = client {
        body["client_id"] = c.into();
    }
    post_json(
        s,
        &format!("/api/t/{}/documents", b.tenant),
        &b.cookie,
        body,
    )
    .await
}

async fn library(s: &Server, b: &Browser, query: &str) -> Value {
    let r = get(
        s,
        &format!("/api/t/{}/library{query}", b.tenant),
        Some(&b.cookie),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    r.json()
}

#[tokio::test]
async fn a_tenant_with_no_clients_has_an_empty_list_not_an_error() {
    let s = server(40);
    let b = browser(&s).await;
    let r = get(&s, &format!("/api/t/{}/clients", b.tenant), Some(&b.cookie)).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.json(), serde_json::json!([]));
    let lib = library(&s, &b, "").await;
    assert_eq!(lib["items"], serde_json::json!([]));
    assert_eq!(lib["clients_unassigned"], 0);
}

#[tokio::test]
async fn an_empty_client_id_is_no_client_as_on_the_other_hosts() {
    let s = server(40);
    let b = browser(&s).await;
    install_app(&s, &b, "ie.napkin.test", "Test App").await;
    let r = new_doc(&s, &b, "ie.napkin.test", "Plain brief", Some("")).await;
    assert_eq!(
        r.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&r.body)
    );
    let r = new_doc(
        &s,
        &b,
        "ie.napkin.brief-maker",
        "Odd brief",
        Some("cli_00000000"),
    )
    .await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_client_is_made_listed_renamed_archived_and_restored() {
    let s = server(40);
    let b = browser(&s).await;
    let t = &b.tenant;

    let a = add_client(&s, &b, "  Client   A ").await;
    assert_eq!(a["name"], "Client A", "spacing is collapsed");
    let id = a["id"].as_str().unwrap().to_string();
    assert!(clan_sdk::is_client_id(&id), "{id}");
    assert_eq!(a["initials"], "CA");
    assert!(a["owner"].as_str().unwrap().starts_with("human:"));
    assert!(a.get("archived_at").is_none());
    let bb = add_client(&s, &b, "Client B").await;
    assert_ne!(
        a["material"], bb["material"],
        "neighbours take different materials"
    );

    // It is there on the next read, in the order made.
    let list = get(&s, &format!("/api/t/{t}/clients"), Some(&b.cookie)).await;
    let names: Vec<Value> = list
        .json()
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["name"].clone())
        .collect();
    assert_eq!(names, ["Client A", "Client B"]);

    // The same name again, whatever its case, is a 409 and no second record.
    let dup = post_json(
        &s,
        &format!("/api/t/{t}/clients"),
        &b.cookie,
        serde_json::json!({ "name": "client a" }),
    )
    .await;
    assert_eq!(dup.status, StatusCode::CONFLICT);
    assert!(dup.json()["error"].as_str().unwrap().contains("already"));
    for bad in ["", "   ", &"x".repeat(61)] {
        let r = post_json(
            &s,
            &format!("/api/t/{t}/clients"),
            &b.cookie,
            serde_json::json!({ "name": bad }),
        )
        .await;
        assert_eq!(r.status, StatusCode::BAD_REQUEST, "{bad:?}");
    }
    let m = post_json(
        &s,
        &format!("/api/t/{t}/clients"),
        &b.cookie,
        serde_json::json!({ "name": "Client C", "material": "wood" }),
    )
    .await;
    assert_eq!(m.status, StatusCode::BAD_REQUEST, "an unknown material");

    // Rename: the initials follow, and a rename onto another client is a 409.
    let r = send_json(
        &s,
        "PATCH",
        &format!("/api/t/{t}/clients/{id}"),
        &b.cookie,
        serde_json::json!({ "name": "Jordan Works" }),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.json()["name"], "Jordan Works");
    assert_eq!(r.json()["initials"], "JW");
    assert_eq!(r.json()["id"], id.as_str(), "a rename never changes the id");
    let clash = send_json(
        &s,
        "PATCH",
        &format!("/api/t/{t}/clients/{id}"),
        &b.cookie,
        serde_json::json!({ "name": "client b" }),
    )
    .await;
    assert_eq!(clash.status, StatusCode::CONFLICT);
    let missing = send_json(
        &s,
        "PATCH",
        &format!("/api/t/{t}/clients/cli_00000000"),
        &b.cookie,
        serde_json::json!({ "name": "Nobody" }),
    )
    .await;
    assert_eq!(missing.status, StatusCode::NOT_FOUND);

    // Archive hides it from the circles; ?archived=1 still shows it; twice is fine.
    for _ in 0..2 {
        let r = post(
            &s,
            &format!("/api/t/{t}/clients/{id}/archive"),
            &b.cookie,
            Body::empty(),
        )
        .await;
        assert_eq!(r.status, StatusCode::OK);
        assert!(r.json()["archived_at"].is_string());
    }
    let live = get(&s, &format!("/api/t/{t}/clients"), Some(&b.cookie)).await;
    assert_eq!(live.json().as_array().unwrap().len(), 1);
    let all = get(
        &s,
        &format!("/api/t/{t}/clients?archived=1"),
        Some(&b.cookie),
    )
    .await;
    assert_eq!(all.json().as_array().unwrap().len(), 2);
    let back = post(
        &s,
        &format!("/api/t/{t}/clients/{id}/restore"),
        &b.cookie,
        Body::empty(),
    )
    .await;
    assert!(back.json().get("archived_at").is_none());
    let live = get(&s, &format!("/api/t/{t}/clients"), Some(&b.cookie)).await;
    assert_eq!(live.json().as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn the_registry_is_a_document_that_is_not_work() {
    let s = server(40);
    let b = browser(&s).await;
    add_client(&s, &b, "Client A").await;
    // It is not a recent document, and not in the library.
    let recent = get(&s, &format!("/api/t/{}/recent", b.tenant), Some(&b.cookie)).await;
    assert_eq!(recent.json(), serde_json::json!([]));
    assert_eq!(library(&s, &b, "").await["items"], serde_json::json!([]));
}

#[tokio::test]
async fn clients_and_the_library_are_one_tenants_own() {
    let s = server(40);
    let a = browser(&s).await;
    let m = browser(&s).await;
    install_app(&s, &a, "ie.napkin.test", "Test App").await;
    install_app(&s, &m, "ie.napkin.test", "Test App").await;
    let client = add_client(&s, &a, "Client A").await;
    let id = client["id"].as_str().unwrap();
    assert_eq!(
        new_doc(&s, &a, "ie.napkin.test", "A's work", Some(id))
            .await
            .status,
        StatusCode::OK
    );

    // The other tenant sees no client and no document.
    let theirs = get(&s, &format!("/api/t/{}/clients", m.tenant), Some(&m.cookie)).await;
    assert_eq!(theirs.json(), serde_json::json!([]));
    assert_eq!(library(&s, &m, "").await["items"], serde_json::json!([]));
    // And cannot attach work to a client that is not in its registry.
    let r = new_doc(&s, &m, "ie.napkin.test", "Stolen", Some(id)).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    // Nor reach into the first tenant's registry through the path.
    let r = get(&s, &format!("/api/t/{}/clients", a.tenant), Some(&m.cookie)).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let r = get(&s, &format!("/api/t/{}/library", a.tenant), Some(&m.cookie)).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn a_new_document_is_born_for_its_client_and_the_library_says_so() {
    let s = server(40);
    let b = browser(&s).await;
    install_app(&s, &b, "ie.napkin.test", "Test App").await;
    install_app(&s, &b, "ie.napkin.other", "Other App").await;
    let ca = add_client(&s, &b, "Client A").await;
    let cb = add_client(&s, &b, "Client B").await;
    let (ida, idb) = (ca["id"].as_str().unwrap(), cb["id"].as_str().unwrap());

    let r = new_doc(&s, &b, "ie.napkin.test", "Brief for A", Some(ida)).await;
    assert_eq!(
        r.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&r.body)
    );
    assert_eq!(r.json()["manifest"]["client"]["id"], ida);
    assert_eq!(r.json()["manifest"]["client"]["name"], "Client A");
    new_doc(&s, &b, "ie.napkin.other", "Other for A", Some(ida)).await;
    new_doc(&s, &b, "ie.napkin.test", "Brief for B", Some(idb)).await;
    new_doc(&s, &b, "ie.napkin.test", "Brief for nobody", None).await;

    let all = library(&s, &b, "").await;
    assert_eq!(all["items"].as_array().unwrap().len(), 4);
    assert_eq!(all["clients_unassigned"], 1);
    let only_a = library(&s, &b, &format!("?client={ida}")).await;
    let titles: Vec<&str> = only_a["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["title"].as_str().unwrap())
        .collect();
    assert_eq!(titles.len(), 2);
    assert!(titles.contains(&"Brief for A") && titles.contains(&"Other for A"));
    assert_eq!(
        only_a["clients_unassigned"], 1,
        "the unassigned count ignores the filter"
    );
    let a_brief = library(&s, &b, &format!("?client={ida}&app=ie.napkin.test")).await;
    assert_eq!(a_brief["items"].as_array().unwrap().len(), 1);
    assert_eq!(a_brief["items"][0]["client"]["name"], "Client A");
    assert_eq!(a_brief["items"][0]["app_id"], "ie.napkin.test");
    let none = library(&s, &b, "?client=cli_00000000").await;
    assert_eq!(none["items"], serde_json::json!([]));

    // A rename reaches the library at once; the id is the link.
    send_json(
        &s,
        "PATCH",
        &format!("/api/t/{}/clients/{ida}", b.tenant),
        &b.cookie,
        serde_json::json!({ "name": "Client Alpha" }),
    )
    .await;
    let again = library(&s, &b, &format!("?client={ida}&app=ie.napkin.test")).await;
    assert_eq!(again["items"][0]["client"]["name"], "Client Alpha");
    // Archiving hides the circle but not its documents.
    post(
        &s,
        &format!("/api/t/{}/clients/{ida}/archive", b.tenant),
        &b.cookie,
        Body::empty(),
    )
    .await;
    let still = library(&s, &b, &format!("?client={ida}")).await;
    assert_eq!(still["items"].as_array().unwrap().len(), 2);
    // But an archived client takes no new work.
    let r = new_doc(&s, &b, "ie.napkin.test", "More for A", Some(ida)).await;
    assert_eq!(r.status, StatusCode::CONFLICT);
}

#[tokio::test]
async fn a_blank_document_is_not_work_and_is_never_reused_across_clients() {
    let s = server(40);
    let b = browser(&s).await;
    install_app(&s, &b, "ie.napkin.test", "Test App").await;
    let ca = add_client(&s, &b, "Client A").await;
    let cb = add_client(&s, &b, "Client B").await;
    let (ida, idb) = (ca["id"].as_str().unwrap(), cb["id"].as_str().unwrap());
    let t = &b.tenant;
    let blank = |client: Option<&str>| {
        let mut body = serde_json::json!({ "app_id": "ie.napkin.test" });
        if let Some(c) = client {
            body["client_id"] = c.into();
        }
        body
    };
    let path = |r: &Reply| r.json()["path"].as_str().unwrap().to_string();

    let for_a = post_json(
        &s,
        &format!("/api/t/{t}/documents"),
        &b.cookie,
        blank(Some(ida)),
    )
    .await;
    let again = post_json(
        &s,
        &format!("/api/t/{t}/documents"),
        &b.cookie,
        blank(Some(ida)),
    )
    .await;
    assert_eq!(path(&for_a), path(&again), "A's blank is opened again");
    let for_b = post_json(
        &s,
        &format!("/api/t/{t}/documents"),
        &b.cookie,
        blank(Some(idb)),
    )
    .await;
    assert_ne!(path(&for_a), path(&for_b), "A's blank is not handed to B");
    let plain = post_json(&s, &format!("/api/t/{t}/documents"), &b.cookie, blank(None)).await;
    assert_ne!(path(&plain), path(&for_a), "nor to nobody");
    assert_eq!(library(&s, &b, "").await["items"], serde_json::json!([]));
}

#[tokio::test]
async fn recent_is_unchanged_and_still_capped_at_twelve() {
    let s = server(40);
    let b = browser(&s).await;
    install_app(&s, &b, "ie.napkin.test", "Test App").await;
    let c = add_client(&s, &b, "Client A").await;
    for i in 0..15 {
        let r = new_doc(
            &s,
            &b,
            "ie.napkin.test",
            &format!("Doc {i:02}"),
            c["id"].as_str(),
        )
        .await;
        assert_eq!(r.status, StatusCode::OK);
    }
    let recent = get(&s, &format!("/api/t/{}/recent", b.tenant), Some(&b.cookie)).await;
    let recent = recent.json();
    assert_eq!(recent.as_array().unwrap().len(), 12);
    let keys: std::collections::BTreeSet<&str> = recent[0]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(
        keys,
        ["app_id", "path", "state", "title", "updated_at"]
            .into_iter()
            .collect(),
        "/recent keeps exactly the fields it had"
    );
    assert_eq!(
        library(&s, &b, "").await["items"].as_array().unwrap().len(),
        15
    );
}

#[tokio::test]
async fn a_big_library_is_listed_whole_and_the_second_read_is_cached() {
    let s = server(40);
    let b = browser(&s).await;
    install_app(&s, &b, "ie.napkin.test", "Test App").await;
    let c = add_client(&s, &b, "Client A").await;
    let n = 200;
    for i in 0..n {
        let client = (i % 2 == 0).then(|| c["id"].as_str().unwrap());
        let r = new_doc(&s, &b, "ie.napkin.test", &format!("Doc {i:03}"), client).await;
        assert_eq!(r.status, StatusCode::OK);
    }
    let tenant = napkin_web::tenant::TenantId::parse(&b.tenant).unwrap();
    let ws = s.ctx.workspace(&tenant);

    let first = std::time::Instant::now();
    let a = library(&s, &b, "").await;
    let first = first.elapsed();
    assert_eq!(a["items"].as_array().unwrap().len(), n);
    assert_eq!(a["clients_unassigned"], n / 2);
    let (hits0, misses0) = ws.library.stats();
    // Every document on disk, the uploaded template included (it is not work,
    // and remembering that is part of the cache).
    let on_disk = n + 1;
    assert_eq!(
        misses0, on_disk,
        "the first read works every document out once"
    );
    assert_eq!(hits0, 0);

    let second = std::time::Instant::now();
    let again = library(&s, &b, "").await;
    let second = second.elapsed();
    assert_eq!(again, a, "the cache changes nothing about the answer");
    let (hits1, misses1) = ws.library.stats();
    assert_eq!(misses1, on_disk, "no document was worked out twice");
    assert_eq!(hits1, on_disk);
    eprintln!("library of {n}: first {first:?}, cached {second:?}");

    // A write makes that one document a miss, and only that one.
    new_doc(&s, &b, "ie.napkin.test", "Doc 999", None).await;
    library(&s, &b, "").await;
    let (_, misses2) = ws.library.stats();
    assert_eq!(misses2, on_disk + 1);
}

#[tokio::test]
async fn adopting_names_makes_clients_and_links_only_what_was_chosen() {
    let s = server(40);
    let b = browser(&s).await;
    install_app(&s, &b, "ie.napkin.test", "Test App").await;
    let t = &b.tenant;
    // A document whose own data names its client as free text.
    let r = new_doc(&s, &b, "ie.napkin.test", "Legacy brief", None).await;
    let doc = r.json()["path"].as_str().unwrap().to_string();
    let _ = (doc, t);
    // Adopting a name nothing carries still makes the client, and links nothing.
    let out = post_json(
        &s,
        &format!("/api/t/{t}/clients/adopt"),
        &b.cookie,
        serde_json::json!({ "names": ["Client A", "client  a", "", "Client B"] }),
    )
    .await;
    assert_eq!(
        out.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&out.body)
    );
    let v = out.json();
    assert_eq!(v["created"].as_array().unwrap().len(), 2, "A once, and B");
    assert_eq!(v["linked"], 0);
    // Again: nothing new is made.
    let out = post_json(
        &s,
        &format!("/api/t/{t}/clients/adopt"),
        &b.cookie,
        serde_json::json!({ "names": ["CLIENT A"] }),
    )
    .await;
    assert_eq!(out.json()["created"].as_array().unwrap().len(), 0);
}

// "Adopt clients" asks for the free-text names on offer. A studio with none
// (documents that carry no name, or only names it already has as clients) is
// offered an empty list, and the route is the tenant's own and needs a session.
#[tokio::test]
async fn the_adopt_offer_is_a_list_and_is_empty_when_nothing_names_a_client() {
    let s = server(40);
    let b = browser(&s).await;
    install_app(&s, &b, "ie.napkin.test", "Test App").await;
    new_doc(&s, &b, "ie.napkin.test", "No name here", None).await;
    let t = &b.tenant;
    let out = get(&s, &format!("/api/t/{t}/clients/legacy"), Some(&b.cookie)).await;
    assert_eq!(out.status, StatusCode::OK);
    assert_eq!(out.json(), serde_json::json!([]));
    let anon = get(&s, &format!("/api/t/{t}/clients/legacy"), None).await;
    assert_ne!(anon.status, StatusCode::OK, "needs a session");
}

// A client's document, branched into another tool, is still that client's: the
// tool's list for the client (`/library?client=&app=`) shows the child, and the
// client's other tools do not change. The shell reads this to keep the trail.
#[tokio::test]
async fn a_spinoff_of_a_clients_document_is_that_clients_in_the_library() {
    let s = server(40);
    let b = browser(&s).await;
    let t = |p: &str| format!("/api/t/{}{p}", b.tenant);
    install_app(&s, &b, "ie.napkin.test", "Test App").await;
    let up = post(
        &s,
        &t("/documents/upload"),
        &b.cookie,
        a_template_with(
            "ie.napkin.child",
            "Child",
            Some(clan_sdk::SpinoffSpec {
                upstream: true,
                ..Default::default()
            }),
        ),
    )
    .await;
    let template = up.json()["path"].as_str().unwrap().to_string();
    let installed = post(
        &s,
        &t(&format!("/apps/from/{template}")),
        &b.cookie,
        Body::empty(),
    )
    .await;
    assert_eq!(installed.status, StatusCode::OK);

    let ca = add_client(&s, &b, "Client A").await;
    let cb = add_client(&s, &b, "Client B").await;
    let (ida, idb) = (ca["id"].as_str().unwrap(), cb["id"].as_str().unwrap());
    let parent = new_doc(&s, &b, "ie.napkin.test", "Brief for A", Some(ida)).await;
    new_doc(&s, &b, "ie.napkin.test", "Brief for B", Some(idb)).await;
    let parent_path = parent.json()["path"].as_str().unwrap().to_string();

    let child = post_json(
        &s,
        &t(&format!("/d/{parent_path}/spinoff")),
        &b.cookie,
        serde_json::json!({ "app_id": "ie.napkin.child" }),
    )
    .await;
    assert_eq!(
        child.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&child.body)
    );
    assert_eq!(child.json()["manifest"]["client"]["id"], ida);
    assert_eq!(child.json()["manifest"]["client"]["name"], "Client A");

    // Spin-off documents are blank until worked on; give the child a title of its own
    // so the library counts it, then ask for A's list per tool.
    let child_token = child.json()["token"].as_str().unwrap().to_string();
    clan_ok(
        &s,
        &child_token,
        "/patch-data",
        serde_json::json!({ "agent": "human", "rationale": "work", "patch": { "tone": "Warm" } }),
    )
    .await;
    let child_list = library(&s, &b, &format!("?client={ida}&app=ie.napkin.child")).await;
    assert_eq!(child_list["items"].as_array().unwrap().len(), 1);
    assert_eq!(child_list["items"][0]["client"]["id"], ida);
    let parent_list = library(&s, &b, &format!("?client={ida}&app=ie.napkin.test")).await;
    assert_eq!(parent_list["items"].as_array().unwrap().len(), 1);
    let b_child = library(&s, &b, &format!("?client={idb}&app=ie.napkin.child")).await;
    assert_eq!(b_child["items"], serde_json::json!([]));
}

// ── What is running (feature landing-circles, phase 3) ───────────────────────

/// A middleware whose one job says whatever the test last set: `(state, stage)`.
async fn jobbed_middleware() -> (String, Arc<std::sync::Mutex<(String, String)>>) {
    let now = Arc::new(std::sync::Mutex::new((
        "queued".to_string(),
        "extract".to_string(),
    )));
    let seen = now.clone();
    let app = Router::new().route(
        "/v1/tasks",
        axum::routing::post(move || {
            let seen = seen.clone();
            async move {
                let (state, stage) = seen.lock().unwrap().clone();
                axum::Json(serde_json::json!({
                    "api": "napkin.middleware/1", "task": "start_campaign",
                    "handler": "start_campaign@1.0",
                    "job": {"id": "job_0123abcd", "state": state, "stage": stage,
                            "progress": {"done": 1, "total": 6},
                            "started_at": "2026-11-04T09:00:00Z"},
                    "result": {"summary": "x"}, "change": null, "trace": {},
                }))
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/v1/tasks", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, now)
}

#[tokio::test]
async fn a_job_the_middleware_reports_is_the_documents_run_in_the_library() {
    let (url, now) = jobbed_middleware().await;
    let s = server_with(Arc::new(WithMiddleware(url)));
    let b = browser(&s).await;
    install_app(&s, &b, "ie.napkin.test", "Test App").await;
    let ca = add_client(&s, &b, "Client A").await;
    let ida = ca["id"].as_str().unwrap();
    let working = new_doc(&s, &b, "ie.napkin.test", "Working brief", Some(ida))
        .await
        .json();
    let idle = new_doc(&s, &b, "ie.napkin.test", "Idle brief", Some(ida))
        .await
        .json();
    assert!(idle["token"].is_string(), "{idle}");
    let run_of = |lib: &Value, title: &str| {
        lib["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|i| i["title"] == title)
            .unwrap_or_else(|| panic!("{title} in {lib}"))["run"]
            .clone()
    };
    let proxy = format!("/s/{}/api-proxy", working["token"].as_str().unwrap());
    let ask = || middleware_task("start_campaign");

    // Nothing has been asked: no run anywhere.
    let lib = library(&s, &b, "").await;
    assert_eq!(run_of(&lib, "Working brief"), Value::Null);

    // queued -> running: working, with the stage and progress the reply carried.
    for (state, stage) in [("queued", "extract"), ("running", "research")] {
        *now.lock().unwrap() = (state.into(), stage.into());
        let r = post(&s, &proxy, &b.cookie, ask()).await;
        assert_eq!(
            r.status,
            StatusCode::OK,
            "{}",
            String::from_utf8_lossy(&r.body)
        );
        let lib = library(&s, &b, "").await;
        let run = run_of(&lib, "Working brief");
        assert_eq!(run["state"], "working", "{state}: {run}");
        assert_eq!(run["stage"], stage);
        assert_eq!(run["label"], format!("Working: {stage} (1 of 6)"));
        assert_eq!(run_of(&lib, "Idle brief"), Value::Null);
    }
    // A client filter keeps the run on the item.
    let lib = library(&s, &b, &format!("?client={ida}")).await;
    assert_eq!(run_of(&lib, "Working brief")["state"], "working");

    // needs_input is waiting on a person.
    *now.lock().unwrap() = ("needs_input".into(), "select".into());
    post(&s, &proxy, &b.cookie, ask()).await;
    assert_eq!(
        run_of(&library(&s, &b, "").await, "Working brief")["state"],
        "waiting"
    );

    // failed, then done on a new job: the listing follows.
    *now.lock().unwrap() = ("failed".into(), "research".into());
    post(&s, &proxy, &b.cookie, ask()).await;
    assert_eq!(
        run_of(&library(&s, &b, "").await, "Working brief")["state"],
        "failed"
    );
    *now.lock().unwrap() = ("done".into(), "report".into());
    post(&s, &proxy, &b.cookie, ask()).await;
    assert_eq!(
        run_of(&library(&s, &b, "").await, "Working brief"),
        Value::Null
    );
}

#[tokio::test]
async fn one_tenants_job_is_never_another_tenants_run() {
    let (url, _) = jobbed_middleware().await;
    let s = server_with(Arc::new(WithMiddleware(url)));
    let a = browser(&s).await;
    let m = browser(&s).await;
    install_app(&s, &a, "ie.napkin.test", "Test App").await;
    install_app(&s, &m, "ie.napkin.test", "Test App").await;
    let da = new_doc(&s, &a, "ie.napkin.test", "Same title", None)
        .await
        .json();
    new_doc(&s, &m, "ie.napkin.test", "Same title", None).await;
    post(
        &s,
        &format!("/s/{}/api-proxy", da["token"].as_str().unwrap()),
        &a.cookie,
        middleware_task("start_campaign"),
    )
    .await;
    assert_eq!(
        library(&s, &a, "").await["items"][0]["run"]["state"],
        "working"
    );
    assert_eq!(library(&s, &m, "").await["items"][0]["run"], Value::Null);
}

// ── A job that ends after its page closed still lands (features/new-ui-shell) ──

/// A middleware with one job, `job_0abc`: `running`, or `done` with a change
/// that writes `answer` (echoing the document and version it was sent), or
/// unknown (404) — whatever the test last set.
async fn settling_middleware() -> (String, Arc<std::sync::Mutex<&'static str>>) {
    let now = Arc::new(std::sync::Mutex::new("running"));
    let seen = now.clone();
    let app = Router::new().route(
        "/v1/tasks",
        axum::routing::post(move |axum::Json(req): axum::Json<Value>| {
            let seen = seen.clone();
            async move {
                let state = *seen.lock().unwrap();
                if state == "lost" {
                    return (
                        StatusCode::NOT_FOUND,
                        axum::Json(serde_json::json!({
                            "api": "napkin.middleware/1", "task": "job_status",
                            "error": {"type": "unknown_job", "message": "no such job for this document"},
                        })),
                    );
                }
                let doc = req["clan"]["id"].as_str().unwrap_or_default().to_string();
                let change = (state == "done").then(|| serde_json::json!({
                    "doc": doc, "base_version": req["clan"]["version"],
                    "data_patch": {"answer": "Gen Z own the late pint"},
                    "decisions": [{"id": "d_01JB0SETTLE01", "kind": "edit", "agent": "ask_research@1.0",
                                   "action": "ask_answer", "rationale": "answered",
                                   "targets": [format!("{doc}#answer")]}],
                }));
                (
                    StatusCode::OK,
                    axum::Json(serde_json::json!({
                        "api": "napkin.middleware/1", "task": "ask_research", "handler": "ask_research@1.0",
                        "job": {"id": "job_0abc", "state": state, "started_at": "2026-11-09T06:00:00Z"},
                        "result": {}, "change": change, "trace": {},
                    })),
                )
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/v1/tasks", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, now)
}

async fn settle_count(s: &Server, b: &Browser, path: &str) -> usize {
    let uri = format!("/api/t/{}/d/{}/entry/chain", b.tenant, path);
    String::from_utf8_lossy(&get(s, &uri, Some(&b.cookie)).await.body)
        .matches("d_01JB0SETTLE01")
        .count()
}

#[tokio::test]
async fn the_shell_lands_a_job_that_finished_after_its_page_closed_once() {
    let (url, now) = settling_middleware().await;
    let s = server_with(Arc::new(WithMiddleware(url)));
    let b = browser(&s).await;
    install_app(&s, &b, "ie.napkin.test", "Test App").await;
    let d = new_doc(&s, &b, "ie.napkin.test", "Research", None)
        .await
        .json();
    let path = d["path"].as_str().unwrap().to_string();
    let jobs_of = |lib: &Value| lib["items"][0]["jobs"].clone();

    // The page asks, sees it running, and closes.
    let proxy = format!("/s/{}/api-proxy", d["token"].as_str().unwrap());
    post(&s, &proxy, &b.cookie, middleware_task("ask_research")).await;
    assert_eq!(
        jobs_of(&library(&s, &b, "").await),
        serde_json::json!(["job_0abc"])
    );

    // Still running: settling changes nothing and keeps it listed.
    let settle = format!("/api/t/{}/d/{}/jobs/job_0abc/settle", b.tenant, path);
    let r = post(&s, &settle, &b.cookie, Body::empty()).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.json()["data"]["job"]["state"], "running");
    assert_eq!(
        jobs_of(&library(&s, &b, "").await),
        serde_json::json!(["job_0abc"])
    );

    // Done: the shell's poll lands the change, as the page's would have.
    *now.lock().unwrap() = "done";
    let r = post(&s, &settle, &b.cookie, Body::empty()).await.json();
    assert_eq!(r["data"]["change"]["applied"], true, "{r}");
    let data = get(
        &s,
        &format!("/api/t/{}/d/{}/entry/data", b.tenant, path),
        Some(&b.cookie),
    )
    .await;
    assert!(String::from_utf8_lossy(&data.body).contains("Gen Z own the late pint"));
    let once = settle_count(&s, &b, &path).await;
    assert!(once >= 1);
    assert_eq!(
        jobs_of(&library(&s, &b, "").await),
        Value::Null,
        "a done job is settled"
    );

    // The page polls the same job afterwards: nothing is applied twice.
    let r = post(&s, &proxy, &b.cookie, middleware_task("job_status"))
        .await
        .json();
    assert_ne!(r["data"]["change"]["applied"], true, "{r}");
    let r = post(&s, &settle, &b.cookie, Body::empty()).await.json();
    assert_ne!(r["data"]["change"]["applied"], true, "{r}");
    assert_eq!(settle_count(&s, &b, &path).await, once);
}

#[tokio::test]
async fn a_job_the_middleware_lost_is_no_longer_offered_to_settle() {
    let (url, now) = settling_middleware().await;
    let s = server_with(Arc::new(WithMiddleware(url)));
    let b = browser(&s).await;
    install_app(&s, &b, "ie.napkin.test", "Test App").await;
    let d = new_doc(&s, &b, "ie.napkin.test", "Research", None)
        .await
        .json();
    let path = d["path"].as_str().unwrap();
    let proxy = format!("/s/{}/api-proxy", d["token"].as_str().unwrap());
    post(&s, &proxy, &b.cookie, middleware_task("ask_research")).await;
    *now.lock().unwrap() = "lost";
    let settle = format!("/api/t/{}/d/{}/jobs/job_0abc/settle", b.tenant, path);
    post(&s, &settle, &b.cookie, Body::empty()).await;
    assert_eq!(library(&s, &b, "").await["items"][0]["jobs"], Value::Null);
    // Not a job id: refused before anything is asked.
    let bad = format!("/api/t/{}/d/{}/jobs/..%2Fx/settle", b.tenant, path);
    assert_eq!(
        post(&s, &bad, &b.cookie, Body::empty()).await.status,
        StatusCode::BAD_REQUEST
    );
}

async fn doc_text(s: &Server, b: &Browser, path: &str) -> String {
    let uri = format!("/api/t/{}/d/{}/entry/data", b.tenant, path);
    String::from_utf8_lossy(&get(s, &uri, Some(&b.cookie)).await.body).to_string()
}

/// UAT 2026-12-01: one person, two clients' documents open at once, and a settle that named one
/// document's job under the other. A job the host heard on document A is refused on document B
/// with a plain 409, nothing is asked of the middleware, B is not written, and A keeps its job.
#[tokio::test]
async fn a_job_settled_under_another_document_is_refused_and_changes_nothing() {
    let (url, now) = settling_middleware().await;
    let s = server_with(Arc::new(WithMiddleware(url)));
    let b = browser(&s).await;
    install_app(&s, &b, "ie.napkin.test", "Test App").await;
    let halden = new_doc(&s, &b, "ie.napkin.test", "Halden", None)
        .await
        .json();
    let tidewell = new_doc(&s, &b, "ie.napkin.test", "Tidewell", None)
        .await
        .json();
    let (hp, tp) = (
        halden["path"].as_str().unwrap().to_string(),
        tidewell["path"].as_str().unwrap().to_string(),
    );
    // Halden's page starts the job; it is heard on Halden.
    let proxy = format!("/s/{}/api-proxy", halden["token"].as_str().unwrap());
    post(&s, &proxy, &b.cookie, middleware_task("ask_research")).await;
    *now.lock().unwrap() = "done";

    let wrong = format!("/api/t/{}/d/{}/jobs/job_0abc/settle", b.tenant, tp);
    let r = post(&s, &wrong, &b.cookie, Body::empty()).await;
    assert_eq!(r.status, StatusCode::CONFLICT);
    assert!(
        r.json()["error"]
            .as_str()
            .unwrap_or_default()
            .contains("belongs to another document; nothing was changed"),
        "{}",
        r.json()
    );
    assert!(
        !doc_text(&s, &b, &tp)
            .await
            .contains("Gen Z own the late pint"),
        "Tidewell is not written"
    );
    assert_eq!(settle_count(&s, &b, &tp).await, 0);
    let lib = library(&s, &b, "").await;
    let halden_jobs = lib["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["path"] == hp.as_str())
        .map(|i| i["jobs"].clone());
    assert_eq!(
        halden_jobs,
        Some(serde_json::json!(["job_0abc"])),
        "Halden keeps its job"
    );

    // On its own document the same job still lands.
    let right = format!("/api/t/{}/d/{}/jobs/job_0abc/settle", b.tenant, hp);
    let r = post(&s, &right, &b.cookie, Body::empty()).await.json();
    assert_eq!(r["data"]["change"]["applied"], true, "{r}");
    assert!(doc_text(&s, &b, &hp)
        .await
        .contains("Gen Z own the late pint"));
}

// ── Opening a document quickly (features/doc-open-speed.clan) ───────────────

fn gunzip(bytes: &[u8]) -> Vec<u8> {
    use std::io::Read;
    let mut out = Vec::new();
    flate2::read::GzDecoder::new(bytes)
        .read_to_end(&mut out)
        .unwrap();
    out
}

/// The frame's GET for its page, as a browser on `https://uat.example` sends it.
fn frame_get(token: &str, query: &str, extra: &[(header::HeaderName, &str)]) -> Request<Body> {
    let mut req = Request::builder()
        .uri(format!("/s/{token}/document{query}"))
        .header(header::HOST, "uat.example")
        .header("x-forwarded-proto", "https");
    for (k, v) in extra {
        req = req.header(k, *v);
    }
    req.body(Body::empty()).unwrap()
}

// features/doc-open-direct.clan: the shell no longer composes and posts the
// page; the frame's one GET is composed here from the session's view.
#[tokio::test]
async fn the_frame_page_is_composed_from_the_view_for_the_query() {
    let s = server(5);
    let b = browser(&s).await;
    let (_doc, token) = upload(&s, &b, "Composed").await;

    let r = send(
        &s,
        frame_get(&token, "?model=legacy&capture=1&theme=dark&v=1", &[]),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(
        r.headers.get(header::CONTENT_TYPE).unwrap(),
        "text/html; charset=utf-8"
    );
    let page = String::from_utf8(r.body.to_vec()).unwrap();
    let base = format!("https://uat.example/s/{token}");
    assert!(
        page.contains(&format!("var BASE=\"{base}\";")),
        "the fetch shim names the frame's own URL"
    );
    assert!(!page.contains("clan://localhost") && !page.contains("http://clan.localhost"));
    assert!(
        page.contains("__clan_bridge_listening"),
        "the legacy bridge, as asked"
    );
    assert!(page.contains("data-dogfood-capture"));
    assert!(page.contains("data-color-scheme=\"dark\""));

    // Nothing asked: the document's own model, no listener, light.
    let r = send(&s, frame_get(&token, "", &[])).await;
    let page = String::from_utf8(r.body.to_vec()).unwrap();
    assert!(!page.contains("data-dogfood-capture"));
    assert!(page.contains("data-color-scheme=\"light\""));

    // With the frame cache on (features/slim-raw-copy.clan), the same page is
    // composed relative: no token and no host in it, the shim reading its base
    // from the frame's own address, the query's bridge, listener and theme kept.
    s.ctx.flags.write().frame_cache = true;
    let r = send(
        &s,
        frame_get(&token, "?model=legacy&capture=1&theme=dark&v=1", &[]),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    let page = String::from_utf8(r.body.to_vec()).unwrap();
    assert!(
        page.contains("var BASE=\"\";"),
        "the shim takes its base from location.href"
    );
    for gone in [
        token.as_str(),
        "uat.example",
        "clan://localhost",
        "http://clan.localhost",
    ] {
        assert!(!page.contains(gone), "the relative page holds {gone}");
    }
    assert!(page.contains("__clan_bridge_listening"));
    assert!(page.contains("data-dogfood-capture"));
    assert!(page.contains("data-color-scheme=\"dark\""));
}

#[tokio::test]
async fn the_frame_page_goes_out_compressed_when_the_browser_takes_it() {
    let s = server(5);
    let b = browser(&s).await;
    let (_doc, token) = upload(&s, &b, "Compressed").await;
    let plain = send(&s, frame_get(&token, "?model=authored", &[])).await;
    assert!(plain.headers.get(header::CONTENT_ENCODING).is_none());

    let packed = send(
        &s,
        frame_get(
            &token,
            "?model=authored",
            &[(header::ACCEPT_ENCODING, "gzip")],
        ),
    )
    .await;
    assert_eq!(packed.status, StatusCode::OK);
    assert_eq!(
        packed.headers.get(header::CONTENT_ENCODING).unwrap(),
        "gzip"
    );
    assert!(packed.body.len() < plain.body.len());
    assert_eq!(gunzip(&packed.body), plain.body);
}

#[tokio::test]
async fn an_unchanged_frame_page_answers_304_and_a_changed_one_does_not() {
    let s = server(5);
    let b = browser(&s).await;
    let (_doc, token) = upload(&s, &b, "Revalidated").await;
    let first = send(&s, frame_get(&token, "?model=legacy&theme=light&v=1", &[])).await;
    let tag = first
        .headers
        .get(header::ETAG)
        .unwrap()
        .to_str()
        .unwrap()
        .to_string();
    assert!(tag.starts_with("W/\""));
    assert_eq!(
        first.headers.get(header::CACHE_CONTROL).unwrap(),
        "private, no-cache"
    );

    let again = send(
        &s,
        frame_get(
            &token,
            "?model=legacy&theme=light&v=1",
            &[(header::IF_NONE_MATCH, &tag)],
        ),
    )
    .await;
    assert_eq!(again.status, StatusCode::NOT_MODIFIED);
    assert!(again.body.is_empty());

    // Another option is another page.
    let dark = send(
        &s,
        frame_get(
            &token,
            "?model=legacy&theme=dark&v=1",
            &[(header::IF_NONE_MATCH, &tag)],
        ),
    )
    .await;
    assert_eq!(dark.status, StatusCode::OK);

    // A write changes the page, so the browser's copy is not served again.
    let patched = post(
        &s,
        &format!("/s/{token}/patch-data"),
        &b.cookie,
        r#"{"patch":{"verdict":"yes"},"agent":"human"}"#,
    )
    .await;
    assert_eq!(patched.status, StatusCode::OK);
    let after = send(
        &s,
        frame_get(
            &token,
            "?model=legacy&theme=light&v=2",
            &[(header::IF_NONE_MATCH, &tag)],
        ),
    )
    .await;
    assert_eq!(after.status, StatusCode::OK);
    assert_ne!(
        after.headers.get(header::ETAG).unwrap().to_str().unwrap(),
        tag
    );
}

#[tokio::test]
async fn a_bad_token_gets_no_frame_page() {
    let s = server(5);
    let r = send(&s, frame_get("not-a-token", "", &[])).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn posting_a_preview_page_is_gone_and_says_why() {
    let s = server(5);
    let b = browser(&s).await;
    let (doc, _token) = upload(&s, &b, "Gone").await;
    let r = post(
        &s,
        &format!("/api/t/{}/d/{doc}/preview-html", b.tenant),
        &b.cookie,
        "<p>a page</p>",
    )
    .await;
    assert_eq!(r.status, StatusCode::GONE);
    assert!(r.json()["error"]
        .as_str()
        .unwrap()
        .contains("/s/{token}/document"));
}

#[tokio::test]
async fn the_event_stream_is_never_compressed() {
    let s = server(5);
    let b = browser(&s).await;
    let req = Request::builder()
        .uri(format!("/api/t/{}/events", b.tenant))
        .header(header::COOKIE, &b.cookie)
        .header(header::ACCEPT_ENCODING, "gzip, br")
        .body(Body::empty())
        .unwrap();
    let resp = s.app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert!(resp.headers().get(header::CONTENT_ENCODING).is_none());
}

#[tokio::test]
async fn a_polled_list_that_has_not_changed_answers_304() {
    let s = server(5);
    let b = browser(&s).await;
    upload(&s, &b, "Listed").await;
    for path in ["library", "clients", "apps"] {
        let uri = format!("/api/t/{}/{path}", b.tenant);
        let first = get(&s, &uri, Some(&b.cookie)).await;
        assert_eq!(first.status, StatusCode::OK, "{path}");
        let tag = first
            .headers
            .get(header::ETAG)
            .unwrap_or_else(|| panic!("{path} carries no ETag"))
            .to_str()
            .unwrap()
            .to_string();
        assert_eq!(
            first.headers.get(header::CACHE_CONTROL).unwrap(),
            "private, no-cache",
            "{path}: the browser must ask again every time"
        );

        let again = Request::builder()
            .uri(&uri)
            .header(header::COOKIE, &b.cookie)
            .header(header::IF_NONE_MATCH, &tag)
            .body(Body::empty())
            .unwrap();
        let r = send(&s, again).await;
        assert_eq!(r.status, StatusCode::NOT_MODIFIED, "{path}");
        assert!(r.body.is_empty());
    }

    // A change is a new tag and a full answer.
    let uri = format!("/api/t/{}/library", b.tenant);
    let tag = get(&s, &uri, Some(&b.cookie)).await.headers[header::ETAG].clone();
    upload(&s, &b, "Another").await;
    let after = Request::builder()
        .uri(&uri)
        .header(header::COOKIE, &b.cookie)
        .header(header::IF_NONE_MATCH, tag)
        .body(Body::empty())
        .unwrap();
    let r = send(&s, after).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.json()["items"].as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn the_shell_page_is_revalidated_and_hashed_assets_are_kept() {
    // UAT round 3: index.html had no Cache-Control, so a browser kept the old shell after a deploy.
    let (s, _shell) = server_with_shell();
    for path in ["/", "/view", "/some/shell/route"] {
        let r = get(&s, path, None).await;
        // An unknown shell route is index.html with 404, as before; it is still revalidated.
        assert!(
            String::from_utf8_lossy(&r.body).contains("<title>shell</title>"),
            "{path}"
        );
        assert_eq!(
            r.headers.get(header::CACHE_CONTROL).unwrap(),
            "no-cache",
            "{path}"
        );
    }
    let a = get(&s, "/assets/index-abc123.js", None).await;
    assert_eq!(a.status, StatusCode::OK);
    assert_eq!(
        a.headers.get(header::CACHE_CONTROL).unwrap(),
        "public, max-age=31536000, immutable"
    );
}

/// A password server keeping the list (NAPKIN_AUTH=local with
/// NAPKIN_AUTH_ROSTER) that records everything; its accounts file.
fn listed_dogfood() -> (
    Server,
    napkin_web::auth::Local,
    Arc<napkin_web::dogfood::Dogfood>,
) {
    let dir = tempfile::tempdir().unwrap();
    let roster = dir.path().join("accounts.tsv");
    std::fs::write(&roster, "engineer@napkin\tShrey\n").unwrap();
    let dog = napkin_web::dogfood::Dogfood::start(
        dir.path().join("_dogfood"),
        Some(dir.path().join("_runlog")),
        64 * 1024,
    );
    let ctx = AppCtx::new(dir.path().to_path_buf(), Arc::new(NoConfig), None, 40)
        .with_dogfood(Some(dog.clone()));
    let ctx = Arc::new(ctx);
    let store = dir.path().join("_people");
    let people = napkin_web::people::People::open(store, &roster).unwrap();
    people.open_claims().unwrap();
    let users = dir.path().join("accounts.json");
    let local = napkin_web::auth::Local::new(users.clone())
        .listed(napkin_web::auth::Gate::new(Arc::new(people)));
    let identity = napkin_web::tenant::Identity {
        mode: napkin_web::tenant::Mode::Accounts {
            provider: napkin_web::auth::Provider::Local(local),
            sessions: napkin_web::auth::Sessions::new(&[9u8; 32]).unwrap(),
        },
        secure: false,
    };
    let app = napkin_web::router_with(ctx.clone(), None, Arc::new(identity));
    (
        Server {
            _dir: dir,
            ctx,
            app,
        },
        napkin_web::auth::Local::new(users),
        dog,
    )
}

#[tokio::test]
async fn passwords_and_the_people_list_stay_out_of_the_dogfood_record() {
    let (s, local, dog) = listed_dogfood();
    let pw = "MyOwnPassword9";
    local
        .add("engineer@napkin", "Temporary-1234", Some("Shrey"))
        .unwrap();
    let r = send(
        &s,
        json_req(
            "/api/auth/sign-in",
            None,
            serde_json::json!({"username": "engineer@napkin", "password": "Temporary-1234"}),
        ),
    )
    .await;
    let c = r.json()["session"].as_str().unwrap().to_string();
    let r = send(
        &s,
        json_req(
            "/api/auth/new-password",
            None,
            serde_json::json!({"username": "engineer@napkin", "session": c, "password": pw}),
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    let me = session_cookie(&r);
    let r = send(
        &s,
        json_req("/api/dogfood/consent", Some(&me), serde_json::json!({})),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);

    // consenting, and signed in: a sign-in with a password, and the People page
    let r = send(
        &s,
        json_req(
            "/api/auth/sign-in",
            Some(&me),
            serde_json::json!({"username": "engineer@napkin", "password": pw}),
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    let r = send(
        &s,
        request("GET", "/api/admin/people", Some(&me), Body::empty()),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.json()["passwords"], true);

    dog.flush();
    let record = dog.export(None, None, None);
    assert!(record.contains("/api/admin/people"), "{record}");
    for kept_out in [pw, "Temporary-1234", "/auth/", "claimable"] {
        assert!(!record.contains(kept_out), "{kept_out} in {record}");
    }
}
