// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Signed frame tokens (features/slim-raw-copy.clan, flag `frame_cache`):
//! minted only with the flag on, read by any server with the key, still read
//! after the flag goes off, and refused when forged or under another key.

use std::sync::Arc;

use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use base64::Engine;

use napkin_host::DocId;
use napkin_web::flags::Flags;
use napkin_web::tenant::TenantId;
use napkin_web::tokens::{key_path, TokenStore};
use parking_lot::RwLock;

fn flags(frame_cache: bool) -> Arc<RwLock<Flags>> {
    Arc::new(RwLock::new(Flags {
        frame_cache,
        ..Flags::default()
    }))
}

#[test]
fn with_the_flag_off_a_token_is_a_memory_token_and_no_key_is_made() {
    let root = tempfile::tempdir().unwrap();
    let store = TokenStore::signing(root.path(), flags(false));
    let (t, doc) = (TenantId::mint(), DocId::new("doc-x"));
    let token = store.mint(&t, "p", &doc);
    assert!(!token.starts_with("v1."), "develop's token: {token}");
    assert_eq!(store.resolve(&token).unwrap().doc, doc);
    assert!(!key_path(root.path()).exists());
    // A signed-looking token with no key on the volume is nobody's.
    assert!(store.resolve("v1.e30.AAAA").is_none());
    assert!(!key_path(root.path()).exists(), "reading never makes a key");
}

#[test]
fn a_signed_token_outlives_the_server_that_minted_it() {
    let root = tempfile::tempdir().unwrap();
    let on = flags(true);
    let (t, doc) = (TenantId::mint(), DocId::new("doc-x"));
    let token = TokenStore::signing(root.path(), on.clone()).mint(&t, "ann@napkin", &doc);
    assert!(token.starts_with("v1."), "{token}");
    assert!(
        token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b)),
        "a path segment as it is: {token}"
    );

    // A new process on the same volume: same key, same grant.
    let next = TokenStore::signing(root.path(), on);
    let g = next.resolve(&token).unwrap();
    assert_eq!(
        (g.tenant, g.person.as_str(), g.doc),
        (t.clone(), "ann@napkin", doc.clone())
    );
    assert_eq!(
        next.mint(&t, "ann@napkin", &doc),
        token,
        "reopened: the same URL"
    );
    assert_ne!(next.mint(&t, "bob@napkin", &doc), token);
    assert_ne!(next.mint(&t, "ann@napkin", &DocId::new("doc-y")), token);
}

#[test]
fn turning_the_flag_off_leaves_open_pages_working() {
    let root = tempfile::tempdir().unwrap();
    let f = flags(true);
    let store = TokenStore::signing(root.path(), f.clone());
    let (t, doc) = (TenantId::mint(), DocId::new("doc-x"));
    let signed = store.mint(&t, "p", &doc);
    f.write().frame_cache = false;
    assert!(store.resolve(&signed).is_some());
    assert!(TokenStore::signing(root.path(), f)
        .resolve(&signed)
        .is_some());
    assert!(!store.mint(&t, "p", &doc).starts_with("v1."));
}

#[test]
fn a_forged_or_foreign_token_is_refused() {
    let root = tempfile::tempdir().unwrap();
    let store = TokenStore::signing(root.path(), flags(true));
    let (t, doc) = (TenantId::mint(), DocId::new("doc-x"));
    let token = store.mint(&t, "p", &doc);

    // Another tenant's claims under this token's signature.
    let (body, tag) = token.rsplit_once('.').unwrap();
    let mut claims: serde_json::Value =
        serde_json::from_slice(&B64.decode(body.strip_prefix("v1.").unwrap()).unwrap()).unwrap();
    assert_eq!(claims["t"], t.as_str());
    claims["t"] = TenantId::mint().as_str().into();
    let forged = format!(
        "v1.{}.{tag}",
        B64.encode(serde_json::to_vec(&claims).unwrap())
    );
    assert!(store.resolve(&forged).is_none());
    assert!(store
        .resolve(&format!("{body}.{}", "A".repeat(tag.len())))
        .is_none());
    assert!(store.resolve(&format!("{token}x")).is_none());
    assert!(store.resolve("v1.").is_none());

    // A server with another key (the file deleted: every token revoked).
    let elsewhere = tempfile::tempdir().unwrap();
    let theirs = TokenStore::signing(elsewhere.path(), flags(true));
    let foreign = theirs.mint(&t, "p", &doc);
    assert!(store.resolve(&foreign).is_none());
}

#[cfg(unix)]
#[test]
fn the_key_is_private_and_two_servers_making_it_at_once_share_one() {
    use std::os::unix::fs::PermissionsExt;

    let root = tempfile::tempdir().unwrap();
    let (t, doc) = (TenantId::mint(), DocId::new("doc-x"));
    let tokens: Vec<String> = std::thread::scope(|s| {
        let hands: Vec<_> = (0..8)
            .map(|_| {
                let root = root.path().to_path_buf();
                let (t, doc) = (t.clone(), doc.clone());
                s.spawn(move || TokenStore::signing(&root, flags(true)).mint(&t, "p", &doc))
            })
            .collect();
        hands.into_iter().map(|h| h.join().unwrap()).collect()
    });
    assert!(
        tokens.windows(2).all(|w| w[0] == w[1]),
        "one key: {tokens:?}"
    );
    let meta = std::fs::metadata(key_path(root.path())).unwrap();
    assert_eq!(meta.len(), 32);
    assert_eq!(meta.permissions().mode() & 0o777, 0o600);
    let left: Vec<_> = std::fs::read_dir(root.path().join(".napkin"))
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert_eq!(
        left,
        vec![std::ffi::OsString::from("frame-token.key")],
        "no temporary left"
    );
}
