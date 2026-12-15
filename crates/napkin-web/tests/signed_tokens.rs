// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Sealed frame tokens (features/slim-raw-copy.clan, flag `frame_cache`):
//! minted only with the flag on and a session secret set, read by any server
//! with the same secret, still read after the flag goes off, unreadable to
//! anyone holding only the URL, and refused when forged or under another
//! secret.

use std::sync::Arc;

use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use base64::Engine;

use napkin_host::{DocId, NoConfig};
use napkin_web::flags::Flags;
use napkin_web::state::AppCtx;
use napkin_web::tenant::TenantId;
use napkin_web::tokens::TokenStore;
use parking_lot::RwLock;

const SECRET: &[u8] = b"a session secret of at least 32 bytes, as staging has";

fn flags(frame_cache: bool) -> Arc<RwLock<Flags>> {
    Arc::new(RwLock::new(Flags {
        frame_cache,
        ..Flags::default()
    }))
}

fn sealing(secret: &[u8]) -> TokenStore {
    TokenStore::new(flags(true)).with_secret(Some(secret))
}

fn ctx(root: &std::path::Path, secret: Option<&[u8]>) -> AppCtx {
    let ctx = AppCtx::new(root.to_path_buf(), Arc::new(NoConfig), None, 1)
        .with_token_secret(secret.map(<[u8]>::to_vec));
    ctx.flags.write().frame_cache = true;
    ctx
}

#[test]
fn with_the_flag_off_a_token_is_a_memory_token() {
    let store = TokenStore::new(flags(false)).with_secret(Some(SECRET));
    let (t, doc) = (TenantId::mint(), DocId::new("doc-x"));
    let token = store.mint(&t, "p", &doc);
    assert!(!token.starts_with("v1."), "develop's token: {token}");
    assert_eq!(store.resolve(&token).unwrap().doc, doc);
    assert!(store.resolve("v1.e30.AAAA").is_none());
}

#[test]
fn without_a_secret_the_flag_still_mints_memory_tokens() {
    let dir = tempfile::tempdir().unwrap();
    let (t, doc) = (TenantId::mint(), DocId::new("doc-x"));
    for store in [
        TokenStore::new(flags(true)),
        TokenStore::new(flags(true)).with_secret(None),
        TokenStore::new(flags(true)).with_secret(Some(b"too short")),
    ] {
        let token = store.mint(&t, "p", &doc);
        assert!(!token.starts_with("v1."), "{token}");
        assert!(store.resolve(&token).is_some());
    }
    // An AppCtx built without a secret (every other test's) is develop's.
    let token = ctx(dir.path(), None).tokens.mint(&t, "p", &doc);
    assert!(!token.starts_with("v1."), "{token}");
    assert!(
        !dir.path().join(".napkin").exists(),
        "nothing is written to the volume"
    );
}

#[test]
fn a_sealed_token_survives_a_new_app_ctx_with_the_same_secret() {
    let (one, two) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (t, doc) = (TenantId::mint(), DocId::new("doc-x"));
    let token = ctx(one.path(), Some(SECRET))
        .tokens
        .mint(&t, "ann@napkin", &doc);
    assert!(token.starts_with("v1."), "{token}");
    assert_eq!(token.split('.').count(), 3, "v1.<payload>.<mac>: {token}");
    assert!(
        token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b)),
        "a path segment as it is: {token}"
    );

    // A new process (another task, even another volume) with the same secret.
    let next = ctx(two.path(), Some(SECRET));
    let g = next.tokens.resolve(&token).unwrap();
    assert_eq!(
        (g.tenant, g.person.as_str(), g.doc),
        (t.clone(), "ann@napkin", doc.clone())
    );
    assert_eq!(
        next.tokens.mint(&t, "ann@napkin", &doc),
        token,
        "reopened within the hour: the same URL"
    );
    assert_ne!(next.tokens.mint(&t, "bob@napkin", &doc), token);
    assert_ne!(
        next.tokens.mint(&t, "ann@napkin", &DocId::new("doc-y")),
        token
    );
}

#[test]
fn the_payload_keeps_who_and_what_out_of_the_url() {
    let t = TenantId::mint();
    let doc = DocId::new("doc-secret-plan");
    let token = sealing(SECRET).mint(&t, "ann.person@napkin.ie", &doc);
    for plain in ["ann.person", "napkin.ie", t.as_str(), doc.as_str()] {
        assert!(!token.contains(plain), "{plain} in {token}");
    }
    let payload = B64.decode(token.split('.').nth(1).unwrap()).unwrap();
    assert!(serde_json::from_slice::<serde_json::Value>(&payload).is_err());
    let text = String::from_utf8_lossy(&payload);
    for plain in ["ann.person", "napkin.ie", t.as_str(), doc.as_str()] {
        assert!(!text.contains(plain), "{plain} readable in the payload");
    }
}

#[test]
fn turning_the_flag_off_leaves_open_pages_working() {
    let f = flags(true);
    let store = TokenStore::new(f.clone()).with_secret(Some(SECRET));
    let (t, doc) = (TenantId::mint(), DocId::new("doc-x"));
    let sealed = store.mint(&t, "p", &doc);
    assert!(sealed.starts_with("v1."));
    f.write().frame_cache = false;
    assert!(store.resolve(&sealed).is_some());
    assert!(TokenStore::new(f)
        .with_secret(Some(SECRET))
        .resolve(&sealed)
        .is_some());
    assert!(!store.mint(&t, "p", &doc).starts_with("v1."));
}

#[test]
fn a_forged_or_foreign_token_is_refused() {
    let store = sealing(SECRET);
    let (t, doc) = (TenantId::mint(), DocId::new("doc-x"));
    let token = store.mint(&t, "p", &doc);
    let (_, payload, mac) = {
        let mut parts = token.split('.');
        (
            parts.next().unwrap(),
            parts.next().unwrap(),
            parts.next().unwrap(),
        )
    };

    // One bit of the payload flipped.
    let mut bytes = B64.decode(payload).unwrap();
    bytes[0] ^= 1;
    let flipped = format!("v1.{}.{mac}", B64.encode(&bytes));
    assert!(store.resolve(&flipped).is_none());
    // Another grant's payload under this token's mac.
    let other = store.mint(&TenantId::mint(), "p", &doc);
    let other_payload = other.split('.').nth(1).unwrap();
    assert!(store
        .resolve(&format!("v1.{other_payload}.{mac}"))
        .is_none());
    assert!(store
        .resolve(&format!("v1.{payload}.{}", "A".repeat(mac.len())))
        .is_none());
    assert!(store.resolve(&format!("{token}x")).is_none());
    assert!(store.resolve(&format!("v2.{payload}.{mac}")).is_none());
    assert!(store.resolve("v1.").is_none());
    assert!(store.resolve("v1..").is_none());

    // A server with another secret (the secret rotated: every token revoked).
    let theirs = sealing(b"another session secret, also 32 bytes or more");
    assert!(theirs.resolve(&token).is_none());
    assert!(store.resolve(&theirs.mint(&t, "p", &doc)).is_none());
}
