// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `GET` and `PUT /api/admin/flags` (features/catalog-push §9): admins only,
//! validated, written durably and taken at once.

mod support;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use serde_json::{json, Value};
use support::server::*;

async fn flags(s: &Server, p: &Person, method: &str, body: Option<Value>) -> Reply {
    let mut b = Request::builder()
        .method(method)
        .uri("/api/admin/flags")
        .header(header::COOKIE, &p.cookie);
    if body.is_some() {
        b = b.header(header::CONTENT_TYPE, "application/json");
    }
    let body = body.map_or_else(Body::empty, |v| Body::from(v.to_string()));
    send(s, b.body(body).unwrap()).await
}

#[tokio::test]
async fn only_an_admin_reads_or_sets_the_flags() {
    let s = server();
    let laurance = sign_in(&s, "visionary", "napkin").await;
    let pia = sign_in(&s, "planner", "javelin").await;
    for p in [&laurance, &pia] {
        assert_eq!(
            flags(&s, p, "GET", None).await.status,
            StatusCode::FORBIDDEN
        );
        let r = flags(&s, p, "PUT", Some(json!({ "catalog": true }))).await;
        assert_eq!(r.status, StatusCode::FORBIDDEN);
    }
    assert!(!s.ctx.flags.read().catalog);
    assert!(!s.dir.path().join("data/.napkin/flags.json").exists());
    // No session at all: the identity layer refuses before the route.
    let r = send(
        &s,
        Request::get("/api/admin/flags")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert!(r.status.is_client_error(), "{}", r.status);
}

#[tokio::test]
async fn an_admin_sets_the_flags_durably_and_they_take_at_once() {
    let s = server();
    let admin = sign_in(&s, "engineer", "napkin").await;
    let r = flags(&s, &admin, "GET", None).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(
        r.json(),
        json!({ "gen_etag": false, "catalog": false, "frame_cache": false,
                "raw_copy": false, "slim_page": false, "slim_summary": false, "tours": false,
                "decisions_story": false })
    );

    let r = flags(
        &s,
        &admin,
        "PUT",
        Some(json!({ "catalog": true, "gen_etag": true })),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.json()["catalog"], true);
    assert_eq!(r.json()["raw_copy"], false, "a flag left out is off");
    assert!(
        s.ctx.flags.read().catalog,
        "taken at once, not at the next reload"
    );
    assert!(s.ctx.flags.read().gen_etag);
    let on_disk = napkin_web::flags::load(&s.dir.path().join("data"));
    assert!(on_disk.catalog && on_disk.gen_etag && !on_disk.raw_copy);
    assert_eq!(flags(&s, &admin, "GET", None).await.json()["catalog"], true);

    // Off again.
    let r = flags(&s, &admin, "PUT", Some(json!({}))).await;
    assert_eq!(r.status, StatusCode::OK);
    assert!(!s.ctx.flags.read().catalog);
    assert!(!napkin_web::flags::load(&s.dir.path().join("data")).catalog);
}

#[tokio::test]
async fn a_flag_that_does_not_exist_or_is_not_a_switch_is_refused() {
    let s = server();
    let admin = sign_in(&s, "engineer", "napkin").await;
    for bad in [
        json!({ "catalgo": true }),
        json!({ "catalog": "yes" }),
        json!({ "catalog": 1 }),
        json!([true]),
        json!(true),
    ] {
        let r = flags(&s, &admin, "PUT", Some(bad.clone())).await;
        assert_eq!(r.status, StatusCode::BAD_REQUEST, "{bad}");
    }
    assert!(!s.ctx.flags.read().catalog);
    assert!(!s.dir.path().join("data/.napkin/flags.json").exists());
}
