// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `GET` and `POST /api/me/tours` (features/guided-tours.clan; os-layer.md
//! section 14): what each person has seen of the tours, kept per person
//! outside every workspace, and `404` while the flag `tours` is off.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use napkin_host::NoConfig;
use napkin_web::state::AppCtx;
use napkin_web::tenant::{Identity, Mode};
use serde_json::{json, Value};
use tower::ServiceExt;

const PEOPLE: &str = r#"{"people":[
 {"id":"old@napkin","agency":"napkin","admin":false,"added_by":"engineer@napkin","added_at":"2026-01-01T00:00:00Z"},
 {"id":"late@napkin","agency":"napkin","admin":false,"added_by":"engineer@napkin","added_at":"2999-01-01T00:00:00Z"},
 {"id":"claim@napkin","agency":"napkin","admin":false,"added_by":"engineer@napkin","added_at":"2026-01-01T00:00:00Z","claimable":true},
 {"id":"a@napkin","agency":"napkin","admin":false,"added_by":"engineer@napkin","added_at":"2026-01-01T00:00:00Z"},
 {"id":"b@napkin","agency":"napkin","admin":false,"added_by":"engineer@napkin","added_at":"2026-01-01T00:00:00Z"}
],"agencies":[],"names":{}}"#;

struct Srv {
    dir: tempfile::TempDir,
    ctx: Arc<AppCtx>,
    app: Router,
}

impl Srv {
    fn data(&self) -> std::path::PathBuf {
        self.dir.path().join("data")
    }
    fn prefs(&self) -> std::path::PathBuf {
        self.data().join("_prefs")
    }
    fn on(&self) {
        self.ctx.flags.write().tours = true;
    }
    async fn call(
        &self,
        method: &str,
        cookie: Option<&str>,
        body: Option<Value>,
    ) -> (StatusCode, Value, Option<String>) {
        self.raw(method, cookie, body.map(|v| v.to_string())).await
    }
    async fn raw(
        &self,
        method: &str,
        cookie: Option<&str>,
        body: Option<String>,
    ) -> (StatusCode, Value, Option<String>) {
        let mut b = Request::builder().method(method).uri("/api/me/tours");
        if let Some(c) = cookie {
            b = b.header(header::COOKIE, c);
        }
        let req = match body {
            Some(s) => b
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(s))
                .unwrap(),
            None => b.body(Body::empty()).unwrap(),
        };
        let resp = self.app.clone().oneshot(req).await.unwrap();
        let status = resp.status();
        let set = resp
            .headers()
            .get_all(header::SET_COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .map(|v| v.split(';').next().unwrap().to_string())
            .next();
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
            set,
        )
    }
    async fn sign_in(&self, who: &str) -> String {
        let req = Request::builder()
            .method("POST")
            .uri("/api/auth/sign-in")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({ "username": who }).to_string()))
            .unwrap();
        let resp = self.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK, "{who}");
        resp.headers()
            .get_all(header::SET_COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .find(|v| v.starts_with("napkin_session="))
            .map(|v| v.split(';').next().unwrap().to_string())
            .unwrap()
    }
    async fn mark(
        &self,
        cookie: &str,
        key: &str,
        state: &str,
    ) -> (StatusCode, Value, Option<String>) {
        self.call(
            "POST",
            Some(cookie),
            Some(json!({ "key": key, "state": state })),
        )
        .await
    }
}

fn ctx(dir: &tempfile::TempDir) -> Arc<AppCtx> {
    Arc::new(AppCtx::new(
        dir.path().join("data"),
        Arc::new(NoConfig),
        None,
        40,
    ))
}

/// Accounts mode on a roster server whose people list is `PEOPLE`.
fn accounts() -> Srv {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join("_people")).unwrap();
    std::fs::write(dir.path().join("_people/people.json"), PEOPLE).unwrap();
    let roster = dir.path().join("accounts.tsv");
    std::fs::write(&roster, "old@napkin\tOld\n").unwrap();
    let ctx = ctx(&dir);
    let identity = Identity {
        mode: Mode::Accounts {
            provider: napkin_web::auth::Provider::Roster(
                napkin_web::auth::Roster::open(dir.path().join("_people"), &roster).unwrap(),
            ),
            sessions: napkin_web::auth::Sessions::new(&[9u8; 32]).unwrap(),
        },
        secure: false,
    };
    let app = napkin_web::router_with(ctx.clone(), None, Arc::new(identity));
    Srv { dir, ctx, app }
}

fn anonymous() -> Srv {
    let dir = tempfile::tempdir().unwrap();
    let ctx = ctx(&dir);
    let app = napkin_web::router_with(ctx.clone(), None, Arc::new(Identity::anonymous(false)));
    Srv { dir, ctx, app }
}

#[tokio::test]
async fn flag_off_is_404_and_writes_nothing() {
    let s = accounts();
    let c = s.sign_in("old@napkin").await;
    let (st, v, _) = s.call("GET", Some(&c), None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    assert_eq!(
        v,
        json!({ "ok": false, "error": "Tours are off on this server." })
    );
    let (st, _, _) = s.mark(&c, "welcome", "done").await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    assert!(!s.prefs().exists(), "nothing is written while off");
}

#[tokio::test]
async fn no_session_in_accounts_mode_is_401() {
    let s = accounts();
    s.on();
    let (st, _, _) = s.call("GET", None, None).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn an_anonymous_person_is_new() {
    let s = anonymous();
    s.on();
    let (st, v, cookie) = s.call("GET", None, None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v, json!({ "on": true, "existing": false, "seen": {} }));
    let cookie = cookie.expect("the first visit mints the tenant cookie");
    let (_, v, _) = s.mark(&cookie, "quick:deck", "offered").await;
    assert_eq!(v["seen"], json!({ "quick:deck": "offered" }));
}

#[tokio::test]
async fn existing_follows_the_people_list() {
    let s = accounts();
    s.on();
    let expect = [
        ("old@napkin", true),    // on the list before the marker
        ("late@napkin", false),  // added after it
        ("claim@napkin", false), // claimable
    ];
    for (who, existing) in expect {
        let c = s.sign_in(who).await;
        let (st, v, _) = s.call("GET", Some(&c), None).await;
        assert_eq!(st, StatusCode::OK, "{who}");
        assert_eq!(v["existing"], existing, "{who}");
        assert_eq!(v["on"], true);
        assert_eq!(v["seen"], json!({}));
    }
}

#[tokio::test]
async fn existing_is_decided_once() {
    let s = accounts();
    s.on();
    let c = s.sign_in("late@napkin").await;
    assert_eq!(s.call("GET", Some(&c), None).await.1["existing"], false);
    // Marking something, or asking again, never turns them into an old hand.
    let (_, v, _) = s.mark(&c, "welcome", "skipped").await;
    assert_eq!(v["existing"], false);
    assert_eq!(s.call("GET", Some(&c), None).await.1["existing"], false);
}

#[tokio::test]
async fn post_then_get_and_a_state_never_goes_down() {
    let s = accounts();
    s.on();
    let c = s.sign_in("a@napkin").await;
    let (st, v, _) = s.mark(&c, "welcome", "offered").await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["seen"], json!({ "welcome": "offered" }));
    assert_eq!(
        s.mark(&c, "welcome", "done").await.1["seen"]["welcome"],
        "done"
    );
    assert_eq!(
        s.mark(&c, "welcome", "skipped").await.1["seen"]["welcome"],
        "done"
    );
    assert_eq!(
        s.mark(&c, "welcome", "offered").await.1["seen"]["welcome"],
        "done"
    );
    s.mark(&c, "pro:deck:x-1", "skipped").await;
    let (_, v, _) = s.call("GET", Some(&c), None).await;
    assert_eq!(
        v["seen"],
        json!({ "welcome": "done", "pro:deck:x-1": "skipped" })
    );
    // another person sees none of it
    let b = s.sign_in("b@napkin").await;
    assert_eq!(s.call("GET", Some(&b), None).await.1["seen"], json!({}));
}

#[tokio::test]
async fn bad_keys_states_and_bodies_are_400() {
    let s = accounts();
    s.on();
    let c = s.sign_in("a@napkin").await;
    let long = format!("pro:deck:{}", "a".repeat(41));
    for key in [
        "",
        "Welcome",
        "welcome ",
        "quick:",
        "quick:other",
        "quick:brief:x",
        "pro:brief",
        "pro:brief:",
        "pro:brief:UP",
        "pro:other:x",
        "pro:brief:a_b",
        "../x",
        "pro:deck:a:b",
        &long,
    ] {
        assert_eq!(
            s.mark(&c, key, "done").await.0,
            StatusCode::BAD_REQUEST,
            "{key:?}"
        );
    }
    assert_eq!(
        s.mark(&c, "welcome", "finished").await.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        s.call("POST", Some(&c), Some(json!({ "key": "welcome" })))
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        s.raw("POST", Some(&c), Some("not json".into())).await.0,
        StatusCode::BAD_REQUEST
    );
    let big = json!({ "key": "welcome", "state": "done", "pad": "x".repeat(3000) }).to_string();
    assert_eq!(
        s.raw("POST", Some(&c), Some(big)).await.0,
        StatusCode::BAD_REQUEST
    );
    // the good ones still work
    for key in ["welcome", "quick:prod", "pro:research:a-b-9"] {
        assert_eq!(s.mark(&c, key, "done").await.0, StatusCode::OK, "{key}");
    }
}

#[tokio::test]
async fn the_201st_key_is_400_but_an_old_key_still_updates() {
    let s = accounts();
    s.on();
    let c = s.sign_in("a@napkin").await;
    for i in 0..200 {
        let (st, _, _) = s.mark(&c, &format!("pro:deck:c{i}"), "offered").await;
        assert_eq!(st, StatusCode::OK, "key {i}");
    }
    assert_eq!(
        s.mark(&c, "welcome", "done").await.0,
        StatusCode::BAD_REQUEST
    );
    let (st, v, _) = s.mark(&c, "pro:deck:c0", "done").await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["seen"]["pro:deck:c0"], "done");
    assert_eq!(v["seen"].as_object().unwrap().len(), 200);
}

#[tokio::test]
async fn hostile_person_ids_hash_to_safe_names_and_nothing_enters_people() {
    let s = anonymous();
    s.on();
    // The anonymous person is the tenant cookie's value; any string a cookie can carry is hashed.
    let before = std::fs::read_to_string(s.dir.path().join("_people/people.json")).ok();
    for who in [
        "../../etc/passwd",
        "a/b\\c",
        "..",
        "x\0y",
        "é ü",
        &"z".repeat(500),
    ] {
        let cookie = format!("napkin_tenant={}", who.replace([';', '\0'], "_"));
        let (st, _, _) = s.call("GET", Some(&cookie), None).await;
        assert!(st == StatusCode::OK || st.is_client_error(), "{who:?} {st}");
    }
    s.call("GET", None, None).await;
    let mut names = Vec::new();
    for e in std::fs::read_dir(s.prefs()).unwrap() {
        let n = e.unwrap().file_name().to_string_lossy().to_string();
        names.push(n);
    }
    assert!(!names.is_empty());
    for n in names {
        let ok = n == "tours-since"
            || n.strip_suffix(".json")
                .is_some_and(|h| h.len() == 32 && h.bytes().all(|b| b.is_ascii_hexdigit()));
        assert!(ok, "unexpected file name {n:?}");
    }
    assert!(!s.data().join("_people").exists());
    assert_eq!(
        std::fs::read_to_string(s.dir.path().join("_people/people.json")).ok(),
        before
    );
}

#[tokio::test]
async fn the_file_is_the_documented_shape_outside_the_workspace() {
    let s = accounts();
    s.on();
    let c = s.sign_in("late@napkin").await;
    s.mark(&c, "quick:brief", "done").await;
    let files: Vec<_> = std::fs::read_dir(s.prefs())
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|e| e == "json"))
        .collect();
    assert_eq!(files.len(), 1);
    let f: Value = serde_json::from_slice(&std::fs::read(&files[0]).unwrap()).unwrap();
    assert_eq!(f["v"], 1);
    assert_eq!(f["person"], "late@napkin");
    assert_eq!(f["existing"], false);
    assert!(f["created_at"].is_string());
    assert_eq!(f["tours"]["quick:brief"]["state"], "done");
    assert!(f["tours"]["quick:brief"]["at"].is_string());
    // the people store is the fixture, untouched
    let people = std::fs::read_to_string(s.dir.path().join("_people/people.json")).unwrap();
    assert_eq!(people, PEOPLE);
}

#[tokio::test]
async fn tours_since_is_written_once() {
    let s = accounts();
    s.on();
    let marker = s.prefs().join("tours-since");
    assert!(
        !marker.exists(),
        "not before the first request with the flag on"
    );
    let c = s.sign_in("old@napkin").await;
    s.call("GET", Some(&c), None).await;
    let first = std::fs::read_to_string(&marker).unwrap();
    assert!(
        chrono::DateTime::parse_from_rfc3339(first.trim()).is_ok(),
        "{first:?}"
    );
    std::fs::write(&marker, "2001-02-03T04:05:06Z").unwrap();
    let b = s.sign_in("b@napkin").await;
    s.call("GET", Some(&b), None).await;
    s.mark(&b, "welcome", "done").await;
    assert_eq!(
        std::fs::read_to_string(&marker).unwrap(),
        "2001-02-03T04:05:06Z"
    );
    // and with the marker in the past, a person added "2026-01-01" is no longer before it
    let a = s.sign_in("a@napkin").await;
    assert_eq!(s.call("GET", Some(&a), None).await.1["existing"], false);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_posts_keep_both_keys() {
    let s = Arc::new(accounts());
    s.on();
    let c = s.sign_in("a@napkin").await;
    let keys: Vec<String> = (0..24).map(|i| format!("pro:brief:k{i}")).collect();
    let mut tasks = Vec::new();
    for k in keys.clone() {
        let (s, c) = (s.clone(), c.clone());
        tasks.push(tokio::spawn(async move { s.mark(&c, &k, "done").await.0 }));
    }
    for t in tasks {
        assert_eq!(t.await.unwrap(), StatusCode::OK);
    }
    let (_, v, _) = s.call("GET", Some(&c), None).await;
    let seen = v["seen"].as_object().unwrap();
    for k in keys {
        assert!(seen.contains_key(&k), "{k} lost");
    }
}
