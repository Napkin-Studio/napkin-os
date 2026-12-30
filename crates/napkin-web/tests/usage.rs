// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Spend caps (features/spend-caps.clan) through the real router: the
//! middleware's report, the admin's view and caps, and the refusal at the cap
//! on both paths AI work starts from.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use napkin_host::{DocId, NoConfig};
use napkin_web::auth::Local;
use napkin_web::state::AppCtx;
use napkin_web::tenant::TenantId;
use napkin_web::usage::{scope_token, Usage};
use serde_json::{json, Value};
use tower::ServiceExt;

const ROSTER: &str = "engineer@napkin\tShrey\nann@acme\tAnn Murphy\nkit@napkin\tKit\n";
const KEY: &[u8] = b"test-usage-key-not-real-0123456789abcdef";
const PW: &str = "MyOwnPassword9";

struct Server {
    _dir: tempfile::TempDir,
    app: Router,
    ctx: Arc<AppCtx>,
    accounts: Local,
}

fn server() -> Server {
    server_with(None)
}

fn server_with(stripe: Option<napkin_web::stripe::Stripe>) -> Server {
    let dir = tempfile::tempdir().unwrap();
    let usage = Usage::open(dir.path().join("_usage"), KEY.to_vec()).unwrap();
    let ctx = Arc::new(
        AppCtx::new(dir.path().to_path_buf(), Arc::new(NoConfig), None, 40)
            .with_usage(Some(usage))
            .with_stripe(stripe.map(Arc::new)),
    );
    let users = dir.path().join("accounts.json");
    let roster = dir.path().join("accounts.tsv");
    std::fs::write(&roster, ROSTER).unwrap();
    let people = napkin_web::people::People::open(dir.path().join("_people"), &roster).unwrap();
    let gate = napkin_web::auth::Gate::new(Arc::new(people));
    let identity = napkin_web::tenant::Identity {
        mode: napkin_web::tenant::Mode::Accounts {
            provider: napkin_web::auth::Provider::Local(Local::new(users.clone()).listed(gate)),
            sessions: napkin_web::auth::Sessions::new(&[9u8; 32]).unwrap(),
        },
        secure: false,
    };
    let app = napkin_web::router_with(ctx.clone(), None, Arc::new(identity));
    Server {
        _dir: dir,
        app,
        ctx,
        accounts: Local::new(users),
    }
}

async fn call(
    s: &Server,
    method: &str,
    uri: &str,
    headers: &[(&str, &str)],
    body: Option<Value>,
) -> (StatusCode, Value, Option<String>) {
    let mut b = Request::builder().method(method).uri(uri);
    for (k, v) in headers {
        b = b.header(*k, *v);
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

/// Signed in as `who`, through a first sign-in that chooses a password.
async fn session(s: &Server, who: &str) -> String {
    s.accounts.add(who, "Temporary-1234", None).unwrap();
    let body = json!({ "username": who, "password": "Temporary-1234" });
    let (st, v, _) = call(s, "POST", "/api/auth/sign-in", &[], Some(body)).await;
    assert_eq!(st, StatusCode::OK, "{who}: {v}");
    let body = json!({ "username": who, "session": v["session"], "password": PW });
    let (st, v, c) = call(s, "POST", "/api/auth/new-password", &[], Some(body)).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    c.expect("a session cookie")
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

async fn report(s: &Server, key: &str, jobs: Value) -> (StatusCode, Value) {
    let auth = format!("Bearer {key}");
    let (st, v, _) = call(
        s,
        "POST",
        "/api/internal/usage",
        &[("authorization", &auth)],
        Some(json!({ "jobs": jobs })),
    )
    .await;
    (st, v)
}

fn job(person: &str, id: &str, usd: f64) -> Value {
    json!({ "scope": scope_token(KEY, person, now()), "job": id, "task": "build_deck", "usd": usd, "started": now() })
}

#[tokio::test]
async fn the_report_counts_only_signed_scopes_and_needs_the_key() {
    let s = server();
    let key = std::str::from_utf8(KEY).unwrap();
    let (st, _) = report(&s, "wrong", json!([job("ann@acme", "j1", 1.0)])).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    let forged = json!({ "scope": scope_token(b"another key, not the shared one!!", "ann@acme", now()),
                         "job": "j2", "task": "x", "usd": 50.0, "started": now() });
    let (st, v) = report(&s, key, json!([job("ann@acme", "j1", 3.0), forged])).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(
        (v["counted"].as_u64(), v["refused"].as_u64()),
        (Some(1), Some(1))
    );

    // the same job again, lower: still counts once at its highest
    let (_, v) = report(&s, key, json!([job("ann@acme", "j1", 2.0)])).await;
    assert_eq!(v["counted"], 0);

    let admin = session(&s, "engineer@napkin").await;
    let (st, v, _) = call(&s, "GET", "/api/admin/usage", &[("cookie", &admin)], None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let acme = v["agencies"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["agency"] == "acme")
        .unwrap();
    assert_eq!(acme["spent_usd"], 3.0);
    assert_eq!(acme["people"][0][0], "ann@acme");
}

#[tokio::test]
async fn only_an_admin_sees_money_or_changes_caps() {
    let s = server();
    let ann = session(&s, "ann@acme").await;
    for (m, uri, body) in [
        ("GET", "/api/admin/usage", None),
        (
            "PUT",
            "/api/admin/usage/default-cap",
            Some(json!({ "cap_usd": 1.0 })),
        ),
        (
            "PUT",
            "/api/admin/usage/acme/cap",
            Some(json!({ "cap_usd": 1.0 })),
        ),
        (
            "POST",
            "/api/admin/usage/acme/top-up",
            Some(json!({ "usd": 1.0 })),
        ),
    ] {
        let (st, _, _) = call(&s, m, uri, &[("cookie", &ann)], body).await;
        assert_eq!(st, StatusCode::FORBIDDEN, "{m} {uri}");
    }
    let (st, v, _) = call(&s, "GET", "/api/allowance", &[("cookie", &ann)], None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["allowance"], "none");
    assert!(
        v.get("spent_usd").is_none() && v.get("limit_usd").is_none(),
        "no money: {v}"
    );
}

#[tokio::test]
async fn at_the_cap_nothing_new_starts_but_napkin_and_a_top_up_go_on() {
    let s = server();
    let key = std::str::from_utf8(KEY).unwrap();
    let admin = session(&s, "engineer@napkin").await;
    let ann = session(&s, "ann@acme").await;
    report(
        &s,
        key,
        json!([job("ann@acme", "j1", 4.0), job("kit@napkin", "j2", 400.0)]),
    )
    .await;

    let (st, _, _) = call(
        &s,
        "PUT",
        "/api/admin/usage/default-cap",
        &[("cookie", &admin)],
        Some(json!({ "cap_usd": 5.0 })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let (_, v, _) = call(&s, "GET", "/api/allowance", &[("cookie", &ann)], None).await;
    assert_eq!(v["allowance"], "near", "4 of 5");

    report(&s, key, json!([job("ann@acme", "j3", 1.0)])).await;
    let (_, v, _) = call(&s, "GET", "/api/allowance", &[("cookie", &ann)], None).await;
    assert_eq!(v["allowance"], "reached");

    // an app frame's submit is refused before anything is sent
    let acme = TenantId::of_agency("acme");
    let token = s.ctx.tokens.mint(&acme, "ann@acme", &DocId::new("d1"));
    let submit =
        json!({ "request_kind": "middleware", "payload": { "task": "build_deck", "input": {} } });
    let (st, v, _) = call(
        &s,
        "POST",
        &format!("/s/{token}/api-proxy"),
        &[],
        Some(submit.clone()),
    )
    .await;
    assert_eq!(st, StatusCode::TOO_MANY_REQUESTS, "{v}");
    assert_eq!(v["cap"], true);
    assert!(
        v["error"].as_str().unwrap().contains("sai@napkin.ie"),
        "{v}"
    );

    // a poll of running work is never refused at the cap
    let poll = json!({ "request_kind": "middleware", "payload": { "task": "job_status", "input": { "job_id": "j3" } } });
    let (st, v, _) = call(
        &s,
        "POST",
        &format!("/s/{token}/api-proxy"),
        &[],
        Some(poll),
    )
    .await;
    assert_ne!(v["cap"], true, "{st} {v}");

    // the shell's own agent prompt is refused too
    let (st, v, _) = call(
        &s,
        "POST",
        &format!(
            "/api/t/{}/agent/prompt",
            TenantId::of_agency("acme").as_str()
        ),
        &[("cookie", &ann)],
        Some(json!({ "text": "hello" })),
    )
    .await;
    assert_eq!(st, StatusCode::TOO_MANY_REQUESTS, "{v}");

    // Napkin is never capped, even far past anyone's cap
    let napkin = TenantId::of_agency("napkin");
    let token = s.ctx.tokens.mint(&napkin, "kit@napkin", &DocId::new("d2"));
    let (_, v, _) = call(
        &s,
        "POST",
        &format!("/s/{token}/api-proxy"),
        &[],
        Some(submit.clone()),
    )
    .await;
    assert_ne!(v["cap"], true, "{v}");

    // a top-up for this month lets acme start again
    let (st, v, _) = call(
        &s,
        "POST",
        "/api/admin/usage/acme/top-up",
        &[("cookie", &admin)],
        Some(json!({ "usd": 10.0 })),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let (_, v, _) = call(&s, "GET", "/api/allowance", &[("cookie", &ann)], None).await;
    assert_eq!(v["allowance"], "ok");

    let (_, v, _) = call(&s, "GET", "/api/admin/usage", &[("cookie", &admin)], None).await;
    assert_eq!(v["default_cap_usd"], 5.0);
    assert_eq!(v["changes"].as_array().unwrap().len(), 2, "{v}");
    let napkin = v["agencies"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["agency"] == "napkin")
        .unwrap();
    assert_eq!(napkin["exempt"], true);
    assert_eq!(napkin["spent_usd"], 400.0);
}

#[tokio::test]
async fn napkin_cannot_be_given_a_cap() {
    let s = server();
    let admin = session(&s, "engineer@napkin").await;
    let (st, v, _) = call(
        &s,
        "PUT",
        "/api/admin/usage/napkin/cap",
        &[("cookie", &admin)],
        Some(json!({ "cap_usd": 1.0 })),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{v}");
}

// ── Nap Credits (features/nap-credits.clan) ─────────────────────────────────

#[tokio::test]
async fn credits_are_per_person_and_only_an_admin_sees_money_or_changes_them() {
    let s = server();
    let key = std::str::from_utf8(KEY).unwrap();
    let ann = session(&s, "ann@acme").await;
    let admin = session(&s, "engineer@napkin").await;

    // Nothing added yet: no wallet, and the allowance is as before.
    let (st, v, _) = call(&s, "GET", "/api/credits", &[("cookie", &ann)], None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert!(v["wallet"].is_null());

    for (m, uri, body) in [
        ("GET", "/api/admin/credits", None),
        (
            "PUT",
            "/api/admin/credits/rates",
            Some(json!({ "usd_per_credit": 0.05, "eur_per_credit": 0.15 })),
        ),
        (
            "PUT",
            "/api/admin/credits/packs",
            Some(json!({ "packs": [{ "id": "a", "credits": 10 }], "vat_percent": 23 })),
        ),
        ("GET", "/api/admin/credits/person/ann@acme", None),
        (
            "POST",
            "/api/admin/credits/person/ann@acme/add",
            Some(json!({ "credits": 1000 })),
        ),
    ] {
        let (st, _, _) = call(&s, m, uri, &[("cookie", &ann)], body).await;
        assert_eq!(st, StatusCode::FORBIDDEN, "{m} {uri}");
    }

    let (st, v, _) = call(
        &s,
        "POST",
        "/api/admin/credits/person/ann@acme/add",
        &[("cookie", &admin)],
        Some(json!({ "credits": 750, "eur": 99, "note": "pilot" })),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["wallet"]["balance"], 750.0);

    // A $1.20 job at $0.10 a credit takes 12.
    let (st, _) = report(&s, key, json!([job("ann@acme", "j1", 1.20)])).await;
    assert_eq!(st, StatusCode::OK);
    let (_, v, _) = call(&s, "GET", "/api/credits", &[("cookie", &ann)], None).await;
    assert_eq!(v["wallet"]["balance"], 738.0, "{v}");
    assert_eq!(v["jobs"][0]["credits"], 12.0);
    let text = v.to_string();
    assert!(
        !text.contains("usd") && !text.contains("eur"),
        "a person sees credits only: {text}"
    );
    let (_, v, _) = call(&s, "GET", "/api/allowance", &[("cookie", &ann)], None).await;
    assert_eq!(v["credits"]["balance"], 738.0);

    // The admin sees the money.
    let (st, v, _) = call(&s, "GET", "/api/admin/credits", &[("cookie", &admin)], None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let row = v["people"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["person"] == "ann@acme")
        .unwrap()
        .clone();
    assert_eq!(row["eur_charged"], 99.0);
    assert_eq!(row["usd_month"], 1.2);
    assert_eq!(v["rate"]["usd_per_credit"], 0.1);
    assert_eq!(v["cards"], false);
}

#[tokio::test]
async fn at_zero_credits_that_person_starts_nothing_new() {
    let s = server();
    let key = std::str::from_utf8(KEY).unwrap();
    let ann = session(&s, "ann@acme").await;
    let admin = session(&s, "engineer@napkin").await;
    call(
        &s,
        "POST",
        "/api/admin/credits/person/ann@acme/add",
        &[("cookie", &admin)],
        Some(json!({ "credits": 5 })),
    )
    .await;
    report(&s, key, json!([job("ann@acme", "j1", 1.0)])).await;
    let (_, v, _) = call(&s, "GET", "/api/credits", &[("cookie", &ann)], None).await;
    assert_eq!(v["wallet"]["out"], true, "{v}");
    assert!(!s.ctx.usage.as_ref().unwrap().may_start("ann@acme"));
    assert!(s
        .ctx
        .usage
        .as_ref()
        .unwrap()
        .refusal_message("ann@acme")
        .contains("out of credits"));
    // An admin adds more and work starts again.
    call(
        &s,
        "POST",
        "/api/admin/credits/person/ann@acme/add",
        &[("cookie", &admin)],
        Some(json!({ "credits": 100 })),
    )
    .await;
    assert!(s.ctx.usage.as_ref().unwrap().may_start("ann@acme"));
}

#[tokio::test]
async fn without_stripe_recharge_says_cards_are_not_set_up() {
    let s = server();
    let ann = session(&s, "ann@acme").await;
    let (st, v, _) = call(&s, "GET", "/api/credits/packs", &[("cookie", &ann)], None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["cards"], false);
    assert_eq!(v["packs"][1]["total_eur"], 121.77, "€99 + 23% VAT: {v}");
    let (st, v, _) = call(
        &s,
        "POST",
        "/api/credits/checkout",
        &[("cookie", &ann)],
        Some(json!({ "pack": "pilot" })),
    )
    .await;
    assert_eq!(st, StatusCode::SERVICE_UNAVAILABLE, "{v}");
    assert!(v["error"].as_str().unwrap().contains("not set up"));
    let (st, _, _) = call(
        &s,
        "POST",
        "/api/stripe/webhook",
        &[("stripe-signature", "t=1,v1=x")],
        Some(json!({})),
    )
    .await;
    assert_eq!(st, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_signed_stripe_payment_adds_the_pack_once() {
    use hmac::{Hmac, Mac};
    let stripe = napkin_web::stripe::Stripe::new(
        "sk_test_x".into(),
        "whsec_test".into(),
        "https://studio.example".into(),
    )
    .unwrap();
    let s = server_with(Some(stripe));
    let ann = session(&s, "ann@acme").await;
    let body = json!({ "id": "evt_1", "type": "checkout.session.completed", "data": { "object": {
        "id": "cs_test_9", "payment_status": "paid", "currency": "eur", "payment_intent": "pi_9",
        "metadata": { "napkin_person": "ann@acme", "napkin_credits": "750", "napkin_net_eur": "99.00", "napkin_vat_eur": "22.77" } } } }).to_string();
    let t = now().to_string();
    let mut mac = Hmac::<sha2::Sha256>::new_from_slice(b"whsec_test").unwrap();
    mac.update(format!("{t}.{body}").as_bytes());
    let sig: String = mac
        .finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let header_value = format!("t={t},v1={sig}");
    for _ in 0..2 {
        let req = Request::builder()
            .method("POST")
            .uri("/api/stripe/webhook")
            .header("stripe-signature", &header_value)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.clone()))
            .unwrap();
        let resp = s.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
    }
    let (_, v, _) = call(&s, "GET", "/api/credits", &[("cookie", &ann)], None).await;
    assert_eq!(v["wallet"]["balance"], 750.0, "added once: {v}");
    // A forged one adds nothing.
    let req = Request::builder()
        .method("POST")
        .uri("/api/stripe/webhook")
        .header("stripe-signature", format!("t={t},v1=00"))
        .body(Body::from(body))
        .unwrap();
    assert_eq!(
        s.app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::BAD_REQUEST
    );
    let (st, v, _) = call(&s, "GET", "/api/credits/packs", &[("cookie", &ann)], None).await;
    assert_eq!((st, v["cards"].clone()), (StatusCode::OK, json!(true)));
}
