// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Welcome emails, password links and the admin's account controls
//! (features/welcome-invites.clan), through the real router on a password
//! server (`NAPKIN_AUTH=local` with the people store as its gate), with a fake
//! mailer that keeps what it was given.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use napkin_host::NoConfig;
use napkin_web::auth::Local;
use napkin_web::invites::{FakeMailer, Invites, LocalDirectory, Mail};
use napkin_web::state::AppCtx;
use serde_json::{json, Value};
use tower::ServiceExt;

const ROSTER: &str = "engineer@napkin\tShrey\nann@napkin\tAnn Murphy\nsai@napkin\tSai Eeshwar\n";
const SECRET: &str = "test-claim-secret-not-real-0123456789";
const NO_MATCH: &str = "That name and password do not match.";
const OWN: &str = "MyOwnPassword9";
const NEWER: &str = "AnotherPassword42";

struct Server {
    dir: tempfile::TempDir,
    app: Router,
    mail: Arc<FakeMailer>,
    accounts: Local,
}

fn server() -> Server {
    let dir = tempfile::tempdir().unwrap();
    let ctx = Arc::new(AppCtx::new(
        dir.path().to_path_buf(),
        Arc::new(NoConfig),
        None,
        40,
    ));
    let users = dir.path().join("accounts.json");
    let roster = dir.path().join("accounts.tsv");
    std::fs::write(&roster, ROSTER).unwrap();
    let people = napkin_web::people::People::open(dir.path().join("_people"), &roster).unwrap();
    let mail = Arc::new(FakeMailer::default());
    let invites = Invites::new(
        Arc::new(LocalDirectory(Arc::new(Local::new(users.clone())))),
        mail.clone(),
        "https://studio.example",
        SECRET.as_bytes(),
    );
    let gate = napkin_web::auth::Gate::new(Arc::new(people))
        .claims(SECRET.as_bytes())
        .invites(Arc::new(invites));
    let identity = napkin_web::tenant::Identity {
        mode: napkin_web::tenant::Mode::Accounts {
            provider: napkin_web::auth::Provider::Local(Local::new(users.clone()).listed(gate)),
            sessions: napkin_web::auth::Sessions::new(&[9u8; 32]).unwrap(),
        },
        secure: false,
    };
    let app = napkin_web::router_with(ctx, None, Arc::new(identity));
    Server {
        dir,
        app,
        mail,
        accounts: Local::new(users),
    }
}

async fn call(
    s: &Server,
    method: &str,
    uri: &str,
    cookie: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, Value, Option<String>) {
    let mut b = Request::builder()
        .method(method)
        .uri(uri)
        .header("x-forwarded-for", "198.51.100.7");
    if let Some(c) = cookie {
        b = b.header(header::COOKIE, c);
    }
    let req = match body {
        Some(v) => b
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(v.to_string()))
            .unwrap(),
        None => b.body(Body::empty()).unwrap(),
    };
    let resp = s.app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let cookie = resp
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .find(|v| v.starts_with("napkin_session="))
        .map(|v| v.split(';').next().unwrap().to_string());
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        cookie,
    )
}

async fn sign_in(
    s: &Server,
    username: &str,
    password: &str,
) -> (StatusCode, Value, Option<String>) {
    let body = json!({ "username": username, "password": password });
    call(s, "POST", "/api/auth/sign-in", None, Some(body)).await
}

/// Through a first sign-in with `temp` (blank for a claim), choosing `own`.
async fn first_sign_in(s: &Server, username: &str, temp: &str, own: &str) -> String {
    let (st, v, _) = sign_in(s, username, temp).await;
    assert_eq!(st, StatusCode::OK, "{username}: {v}");
    assert_eq!(v["step"], "new_password", "{v}");
    let body = json!({ "username": username, "session": v["session"], "password": own });
    let (st, v, c) = call(s, "POST", "/api/auth/new-password", None, Some(body)).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    c.expect("a session cookie")
}

async fn admin(s: &Server) -> String {
    s.accounts
        .add("engineer@napkin", "Temporary-1234", Some("Shrey"))
        .unwrap();
    first_sign_in(s, "engineer@napkin", "Temporary-1234", OWN).await
}

fn sent(s: &Server) -> Vec<Mail> {
    s.mail.sent.lock().unwrap().clone()
}

/// The token in the last password link mailed.
fn last_link_token(s: &Server) -> String {
    let m = sent(s).pop().expect("a mail");
    let at = m.text.find("/reset?t=").expect("a link") + "/reset?t=".len();
    m.text[at..].split_whitespace().next().unwrap().to_string()
}

async fn row(s: &Server, me: &str, id: &str) -> Value {
    let (_, v, _) = call(s, "GET", "/api/admin/people", Some(me), None).await;
    v["people"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == id)
        .cloned()
        .unwrap_or_else(|| panic!("{id} not in {v}"))
}

/// Forgot-password work runs after the answer: wait for its mail.
async fn wait_for_mail(s: &Server, n: usize) {
    for _ in 0..100 {
        if sent(s).len() >= n {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    panic!("no mail came ({} of {n})", sent(s).len());
}

#[tokio::test]
async fn adding_a_person_with_an_email_sends_the_welcome_and_their_first_sign_in_chooses_a_password(
) {
    let s = server();
    let me = admin(&s).await;
    std::fs::write(
        s.dir.path().join("_people/welcome-guide.pdf"),
        b"%PDF-1.7 guide",
    )
    .unwrap();
    let body = json!({ "name": "Brid Kelly", "agency": "napkin", "email": "Brid@Example.com ", "send": true });
    let (st, v, _) = call(&s, "POST", "/api/admin/people", Some(&me), Some(body)).await;
    assert_eq!(st, StatusCode::CREATED, "{v}");
    assert_eq!(v["mail"]["sent"], true, "{v}");
    assert_eq!(v["email"], "brid@example.com");
    assert_eq!(v["status"], "waiting for first sign-in");
    assert!(v.get("reset").is_none());
    let id = v["id"].as_str().unwrap().to_string();

    let mails = sent(&s);
    assert_eq!(mails.len(), 1);
    let m = &mails[0];
    assert_eq!(m.to, "brid@example.com");
    assert!(m.text.contains(&id), "the sign-in name: {}", m.text);
    assert!(m.text.contains("https://studio.example"));
    assert!(!m.text.contains("Napkin-"), "no password in the mail");
    assert_eq!(m.attachment.as_ref().unwrap().1, b"%PDF-1.7 guide");

    // the blank-password claim, then their own password
    let c = first_sign_in(&s, &id, "", OWN).await;
    let (st, _, _) = call(&s, "GET", "/api/session", Some(&c), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(row(&s, &me, &id).await["status"], "active");
}

#[tokio::test]
async fn a_person_without_an_email_gets_no_welcome_and_says_so() {
    let s = server();
    let me = admin(&s).await;
    let body = json!({ "name": "No Mail", "agency": "napkin", "send": true });
    let (st, v, _) = call(&s, "POST", "/api/admin/people", Some(&me), Some(body)).await;
    assert_eq!(st, StatusCode::CREATED);
    assert!(v.get("mail").is_none());
    assert_eq!(v["status"], "no email");
    let (st, v, _) = call(
        &s,
        "POST",
        "/api/admin/people/ann@napkin/welcome",
        Some(&me),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::BAD_GATEWAY);
    assert_eq!(v["mail"]["sent"], false);
    assert!(sent(&s).is_empty());

    // a bad email is refused
    let body = json!({ "name": "Bad Mail", "agency": "napkin", "email": "not an email" });
    let (st, _, _) = call(&s, "POST", "/api/admin/people", Some(&me), Some(body)).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn a_failed_email_shows_on_the_person() {
    let s = server();
    let me = admin(&s).await;
    let body = json!({ "email": "ann@example.com" });
    let (st, v, _) = call(
        &s,
        "PATCH",
        "/api/admin/people/ann@napkin",
        Some(&me),
        Some(body),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    *s.mail.fail.lock().unwrap() = Some("MessageRejected: Email address is not verified.".into());
    let (st, v, _) = call(
        &s,
        "POST",
        "/api/admin/people/ann@napkin/welcome",
        Some(&me),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::BAD_GATEWAY);
    assert!(v["mail"]["error"]
        .as_str()
        .unwrap()
        .contains("not verified"));
    assert_eq!(row(&s, &me, "ann@napkin").await["status"], "email failed");

    // the next one that goes out clears it, and the log has both
    *s.mail.fail.lock().unwrap() = None;
    let (st, _, _) = call(
        &s,
        "POST",
        "/api/admin/people/ann@napkin/welcome",
        Some(&me),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let r = row(&s, &me, "ann@napkin").await;
    assert_eq!(r["status"], "waiting for first sign-in");
    assert!(r["welcome_sent_at"].is_string());
    let (_, v, _) = call(
        &s,
        "GET",
        "/api/admin/people/ann@napkin/activity",
        Some(&me),
        None,
    )
    .await;
    let whats: Vec<&str> = v["activity"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["what"].as_str().unwrap())
        .collect();
    assert!(
        whats.contains(&"email failed") && whats.contains(&"email sent"),
        "{whats:?}"
    );
    assert!(whats.contains(&"email changed"));
}

#[tokio::test]
async fn forgot_password_mails_a_link_that_works_once() {
    let s = server();
    let me = admin(&s).await;
    call(
        &s,
        "PATCH",
        "/api/admin/people/ann@napkin",
        Some(&me),
        Some(json!({ "email": "ann@example.com" })),
    )
    .await;
    call(
        &s,
        "POST",
        "/api/admin/people/ann@napkin/welcome",
        Some(&me),
        None,
    )
    .await;
    first_sign_in(&s, "ann@napkin", "", OWN).await;

    // by email; the answer is the same as for a name nobody has
    let (st, known, _) = call(
        &s,
        "POST",
        "/api/auth/forgot",
        None,
        Some(json!({ "name": "ANN@example.com" })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let (st, unknown, _) = call(
        &s,
        "POST",
        "/api/auth/forgot",
        None,
        Some(json!({ "name": "nobody@nowhere" })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(known, unknown);
    wait_for_mail(&s, 2).await;
    let token = last_link_token(&s);

    let (st, v, _) = call(
        &s,
        "POST",
        "/api/auth/reset/check",
        None,
        Some(json!({ "token": token })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["username"], "ann@napkin");

    // too weak: refused, and the link still works
    let (st, _, _) = call(
        &s,
        "POST",
        "/api/auth/reset",
        None,
        Some(json!({ "token": token, "password": "short" })),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, v, c) = call(
        &s,
        "POST",
        "/api/auth/reset",
        None,
        Some(json!({ "token": token, "password": NEWER })),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert!(c.is_some(), "signed in");

    // once only; the new password works, the old does not
    let (st, _, _) = call(
        &s,
        "POST",
        "/api/auth/reset",
        None,
        Some(json!({ "token": token, "password": "ThirdPassword7" })),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _, _) = call(
        &s,
        "POST",
        "/api/auth/reset/check",
        None,
        Some(json!({ "token": token })),
    )
    .await;
    assert_eq!(st, StatusCode::GONE);
    assert_eq!(sign_in(&s, "ann@napkin", NEWER).await.0, StatusCode::OK);
    assert_eq!(sign_in(&s, "ann@napkin", OWN).await.1["error"], NO_MATCH);
}

#[tokio::test]
async fn a_newer_link_replaces_an_older_one_and_a_forged_one_does_nothing() {
    let s = server();
    let me = admin(&s).await;
    call(
        &s,
        "PATCH",
        "/api/admin/people/ann@napkin",
        Some(&me),
        Some(json!({ "email": "ann@example.com" })),
    )
    .await;
    s.accounts
        .add("ann@napkin", "Temporary-5678", None)
        .unwrap();
    let (st, _, _) = call(
        &s,
        "POST",
        "/api/admin/people/ann@napkin/reset",
        Some(&me),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let first = last_link_token(&s);
    call(
        &s,
        "POST",
        "/api/admin/people/ann@napkin/reset",
        Some(&me),
        None,
    )
    .await;
    let second = last_link_token(&s);
    assert_ne!(first, second);
    let (st, _, _) = call(
        &s,
        "POST",
        "/api/auth/reset",
        None,
        Some(json!({ "token": first, "password": NEWER })),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "the older link is spent");
    let forged = format!("{}x", second);
    let (st, _, _) = call(
        &s,
        "POST",
        "/api/auth/reset",
        None,
        Some(json!({ "token": forged, "password": NEWER })),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _, _) = call(
        &s,
        "POST",
        "/api/auth/reset",
        None,
        Some(json!({ "token": second, "password": NEWER })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
}

#[tokio::test]
async fn disabling_signs_a_person_out_and_keeps_them_out_until_enabled() {
    let s = server();
    let me = admin(&s).await;
    s.accounts
        .add("ann@napkin", "Temporary-5678", None)
        .unwrap();
    let ann = first_sign_in(&s, "ann@napkin", "Temporary-5678", OWN).await;
    let (st, v, _) = call(
        &s,
        "POST",
        "/api/admin/people/ann@napkin/disable",
        Some(&me),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["status"], "disabled");
    assert_eq!(
        call(&s, "GET", "/api/session", Some(&ann), None).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(sign_in(&s, "ann@napkin", OWN).await.1["error"], NO_MATCH);
    // no password link for someone turned off
    call(
        &s,
        "PATCH",
        "/api/admin/people/ann@napkin",
        Some(&me),
        Some(json!({ "email": "ann@example.com" })),
    )
    .await;
    call(
        &s,
        "POST",
        "/api/auth/forgot",
        None,
        Some(json!({ "name": "ann@napkin" })),
    )
    .await;
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    assert!(sent(&s).is_empty());

    // the admin cannot be turned off
    let (st, _, _) = call(
        &s,
        "POST",
        "/api/admin/people/engineer@napkin/disable",
        Some(&me),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::CONFLICT);

    let (st, _, _) = call(
        &s,
        "POST",
        "/api/admin/people/ann@napkin/enable",
        Some(&me),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(sign_in(&s, "ann@napkin", OWN).await.0, StatusCode::OK);
}

#[tokio::test]
async fn sign_out_everywhere_ends_every_session_but_not_the_next() {
    let s = server();
    let me = admin(&s).await;
    s.accounts
        .add("ann@napkin", "Temporary-5678", None)
        .unwrap();
    let laptop = first_sign_in(&s, "ann@napkin", "Temporary-5678", OWN).await;
    let phone = sign_in(&s, "ann@napkin", OWN).await.2.unwrap();
    let (st, _, _) = call(
        &s,
        "POST",
        "/api/admin/people/ann@napkin/sign-out",
        Some(&me),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    for c in [&laptop, &phone] {
        assert_eq!(
            call(&s, "GET", "/api/session", Some(c), None).await.0,
            StatusCode::UNAUTHORIZED
        );
    }
    // the admin's own session is untouched
    assert_eq!(
        call(&s, "GET", "/api/session", Some(&me), None).await.0,
        StatusCode::OK
    );
    // a sign-in after it works (sessions count in whole seconds)
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    let again = sign_in(&s, "ann@napkin", OWN).await.2.unwrap();
    assert_eq!(
        call(&s, "GET", "/api/session", Some(&again), None).await.0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn only_the_admin_uses_the_new_routes() {
    let s = server();
    let me = admin(&s).await;
    s.accounts
        .add("ann@napkin", "Temporary-5678", None)
        .unwrap();
    let ann = first_sign_in(&s, "ann@napkin", "Temporary-5678", OWN).await;
    for (m, uri) in [
        ("POST", "/api/admin/people/sai@napkin/welcome"),
        ("POST", "/api/admin/people/sai@napkin/reset"),
        ("POST", "/api/admin/people/sai@napkin/disable"),
        ("POST", "/api/admin/people/sai@napkin/enable"),
        ("POST", "/api/admin/people/sai@napkin/sign-out"),
        ("GET", "/api/admin/people/sai@napkin/activity"),
        ("GET", "/api/admin/welcome-guide"),
        ("PUT", "/api/admin/welcome-guide"),
    ] {
        let (st, _, _) = call(&s, m, uri, Some(&ann), None).await;
        assert_eq!(st, StatusCode::FORBIDDEN, "{m} {uri}");
        let (st, _, _) = call(&s, m, uri, None, None).await;
        assert_eq!(st, StatusCode::UNAUTHORIZED, "{m} {uri} without a session");
    }
    let _ = me;
}

#[tokio::test]
async fn the_admin_replaces_the_guide_with_a_pdf_only() {
    let s = server();
    let me = admin(&s).await;
    let put = |body: &'static [u8]| {
        Request::builder()
            .method("PUT")
            .uri("/api/admin/welcome-guide")
            .header(header::COOKIE, me.as_str())
            .body(Body::from(body))
            .unwrap()
    };
    let r = s
        .app
        .clone()
        .oneshot(put(b"<html>not a pdf"))
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::BAD_REQUEST);
    let r = s
        .app
        .clone()
        .oneshot(put(b"%PDF-1.7 the guide"))
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    let (_, v, _) = call(&s, "GET", "/api/admin/people", Some(&me), None).await;
    assert_eq!(v["guide"], true);
    assert_eq!(v["mail"], "email");
    let r = s
        .app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/admin/welcome-guide")
                .header(header::COOKIE, me.as_str())
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r.headers()[header::CONTENT_TYPE], "application/pdf");
    let b = r.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&b[..], b"%PDF-1.7 the guide");
}

#[tokio::test]
async fn the_sign_in_card_is_told_forgot_password_works_here() {
    let s = server();
    let (st, v, _) = call(&s, "GET", "/api/session", None, None).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    assert_eq!(v["forgot"], true);
}

#[tokio::test]
async fn people_from_before_load_with_no_email_and_no_change() {
    // a people.json written before this feature: no new fields
    let s = server();
    let before = std::fs::read_to_string(s.dir.path().join("_people/people.json")).unwrap();
    assert!(!before.contains("\"email\""), "{before}");
    let me = admin(&s).await;
    let r = row(&s, &me, "sai@napkin").await;
    assert!(r["email"].is_null());
    assert_eq!(r["status"], "no email");
}
