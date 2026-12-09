// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Capability tokens for the app sandbox.
//!
//! App HTML is third-party code. It runs in a frame with no ambient authority —
//! no cookie reaches it, and (once it is on its own origin) no same-origin
//! access to the shell either. What it gets instead is a token in its own URL,
//! good for exactly one document of one tenant, for a while. The app's JS can
//! read that token, and that is fine: it *is* precisely the authority the app
//! is supposed to have.
//!
//! Two kinds (features/slim-raw-copy.clan, the frame cache):
//!
//!   * a memory token, a random id this server remembers for 12 h. A deploy
//!     forgets it, and the open page asks the shell for a new one;
//!   * with the `frame_cache` flag on, a signed token,
//!     `v1.<claims>.<HMAC-SHA256>`: the grant and its expiry, signed with a
//!     key kept at `<root>/.napkin/frame-token.key` (made on first use, 32
//!     random bytes, mode 0600). Any server sharing the volume reads it, so
//!     it outlives a deploy, and the same grant gives the same token within
//!     the hour, so a reopened page has the same URL and the browser can
//!     revalidate the cached frame page.
//!
//! A signed token is read whatever the flag says, as long as the key file is
//! there: turning the flag off leaves the open pages working. The claims are
//! not secret (base64 JSON: tenant, person, document); the app could read
//! them, and the document and the person writing to it are already its to
//! see. Deleting the key file revokes every signed token at once.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use base64::Engine;
use napkin_host::DocId;
use ring::hmac;
use serde::{Deserialize, Serialize};

use crate::flags::Flags;
use crate::tenant::TenantId;

/// A frame's public name: the tab that holds `token` knows it, and an event
/// meant for that tab carries it, while the token itself (the authority over
/// the document) never goes on the tenant's shared event stream.
pub fn frame_id(token: &str) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(format!("napkin:frame:{token}").as_bytes());
    digest[..16].iter().map(|b| format!("{b:02x}")).collect()
}

/// Long enough to survive a working session on one document, short enough that
/// a token pasted somewhere it should not be goes stale.
const TTL: Duration = Duration::from_secs(12 * 60 * 60);

#[derive(Clone)]
pub struct Grant {
    pub tenant: TenantId,
    /// Who opened it: the app frame writes as this person.
    pub person: String,
    pub doc: DocId,
}

struct Entry {
    grant: Grant,
    expires: Instant,
}

#[derive(Default)]
pub struct TokenStore {
    entries: Mutex<HashMap<String, Entry>>,
    /// None (a test's store): memory tokens only.
    signer: Option<Signer>,
}

impl TokenStore {
    /// A store that mints signed tokens while `flags.frame_cache` is on, with
    /// the key at `<root>/.napkin/frame-token.key`.
    pub fn signing(root: &Path, flags: Arc<parking_lot::RwLock<Flags>>) -> Self {
        Self {
            entries: Mutex::default(),
            signer: Some(Signer {
                path: key_path(root),
                key: Mutex::new(None),
                flags,
            }),
        }
    }

    /// Mint (or re-use) the token for one tenant's view of one document.
    ///
    /// Re-use keeps a reload from stranding the previous token, and means the
    /// set never grows with page views — only with documents.
    pub fn mint(&self, tenant: &TenantId, person: &str, doc: &DocId) -> String {
        if let Some(signer) = self.signer.as_ref().filter(|s| s.flags.read().frame_cache) {
            match signer.key(true) {
                Ok(key) => return sign(&key, tenant, person, doc, unix_now()),
                Err(e) => tracing::warn!(
                    error = %e,
                    "the frame token key is not readable; a memory token instead"
                ),
            }
        }
        self.mint_in_memory(tenant, person, doc)
    }

    fn mint_in_memory(&self, tenant: &TenantId, person: &str, doc: &DocId) -> String {
        let mut entries = self.entries.lock().unwrap();
        let now = Instant::now();
        entries.retain(|_, e| e.expires > now);

        if let Some((token, entry)) = entries.iter_mut().find(|(_, e)| {
            &e.grant.tenant == tenant && e.grant.person == person && &e.grant.doc == doc
        }) {
            entry.expires = now + TTL;
            return token.clone();
        }

        let token = uuid::Uuid::new_v4().simple().to_string();
        entries.insert(
            token.clone(),
            Entry {
                grant: Grant {
                    tenant: tenant.clone(),
                    person: person.to_string(),
                    doc: doc.clone(),
                },
                expires: now + TTL,
            },
        );
        token
    }

    pub fn resolve(&self, token: &str) -> Option<Grant> {
        if token.starts_with(SIGNED) {
            let key = self.signer.as_ref()?.key(false).ok()?;
            return verify(&key, token, unix_now());
        }
        let entries = self.entries.lock().unwrap();
        entries
            .get(token)
            .filter(|e| e.expires > Instant::now())
            .map(|e| e.grant.clone())
    }
}

/// A signed token's prefix: its format's version.
const SIGNED: &str = "v1.";

/// Where the signing key lives: beside the flags, on the shared volume.
pub fn key_path(root: &Path) -> PathBuf {
    root.join(".napkin").join("frame-token.key")
}

struct Signer {
    path: PathBuf,
    /// Loaded once; not loaded while there is no file and nothing to mint.
    key: Mutex<Option<hmac::Key>>,
    flags: Arc<parking_lot::RwLock<Flags>>,
}

impl Signer {
    /// The key, read from its file; made first when `make` and there is none.
    fn key(&self, make: bool) -> std::io::Result<hmac::Key> {
        let mut held = self.key.lock().unwrap();
        if let Some(key) = held.as_ref() {
            return Ok(key.clone());
        }
        let bytes = match std::fs::read(&self.path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && make => make_key(&self.path)?,
            other => other?,
        };
        if bytes.len() < 32 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "frame-token.key holds fewer than 32 bytes",
            ));
        }
        let key = hmac::Key::new(hmac::HMAC_SHA256, &bytes);
        *held = Some(key.clone());
        Ok(key)
    }
}

/// Make the key file, or read the one another server made first: written
/// whole under a private name, then linked into place, which fails rather
/// than replaces when the name is taken.
fn make_key(path: &Path) -> std::io::Result<Vec<u8>> {
    use ring::rand::SecureRandom;
    use std::io::Write;

    let dir = path.parent().unwrap_or(Path::new("."));
    std::fs::create_dir_all(dir)?;
    let mut bytes = [0u8; 32];
    ring::rand::SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| std::io::Error::other("no system randomness"))?;
    let tmp = dir.join(format!(
        ".frame-token.key.{}",
        uuid::Uuid::new_v4().simple()
    ));
    let mut open = std::fs::OpenOptions::new();
    open.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut open, 0o600);
    let written = open.open(&tmp).and_then(|mut f| {
        f.write_all(&bytes)?;
        f.sync_all()
    });
    let linked = written.and_then(|()| match std::fs::hard_link(&tmp, path) {
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        other => other,
    });
    let _ = std::fs::remove_file(&tmp);
    linked?;
    std::fs::read(path)
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[derive(Serialize, Deserialize)]
struct Claims {
    /// Tenant.
    t: String,
    /// Person.
    p: String,
    /// Document.
    d: String,
    /// Good until, in Unix seconds: on the hour, 12 to 13 hours on.
    e: u64,
}

fn sign(key: &hmac::Key, tenant: &TenantId, person: &str, doc: &DocId, now: u64) -> String {
    let claims = Claims {
        t: tenant.as_str().to_string(),
        p: person.to_string(),
        d: doc.as_str().to_string(),
        e: ((now + TTL.as_secs()) / 3600 + 1) * 3600,
    };
    let body = format!(
        "{SIGNED}{}",
        B64.encode(serde_json::to_vec(&claims).unwrap_or_default())
    );
    let tag = hmac::sign(key, body.as_bytes());
    format!("{body}.{}", B64.encode(tag.as_ref()))
}

fn verify(key: &hmac::Key, token: &str, now: u64) -> Option<Grant> {
    let (body, tag) = token.rsplit_once('.')?;
    hmac::verify(key, body.as_bytes(), &B64.decode(tag).ok()?).ok()?;
    let claims: Claims =
        serde_json::from_slice(&B64.decode(body.strip_prefix(SIGNED)?).ok()?).ok()?;
    (claims.e > now).then_some(())?;
    Some(Grant {
        tenant: TenantId::parse(&claims.t)?,
        person: claims.p,
        doc: DocId::new(claims.d),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_token_names_one_document_of_one_tenant() {
        let store = TokenStore::default();
        let a = TenantId::mint();
        let b = TenantId::mint();
        let doc = DocId::new("doc-x");

        let ta = store.mint(&a, a.as_str(), &doc);
        let tb = store.mint(&b, b.as_str(), &doc);
        assert_ne!(ta, tb, "the same document for two tenants is two grants");

        let g = store.resolve(&ta).unwrap();
        assert_eq!(g.tenant, a);
        assert_eq!(g.doc, doc);
        assert_eq!(store.resolve(&tb).unwrap().tenant, b);
        assert!(store.resolve("not-a-token").is_none());
    }

    #[test]
    fn a_signed_token_runs_out_on_the_hour_after_its_twelve() {
        let key = hmac::Key::new(hmac::HMAC_SHA256, &[7u8; 32]);
        let t = TenantId::mint();
        let doc = DocId::new("doc-x");
        let now = 1_800_000_123;
        let token = sign(&key, &t, "p", &doc, now);
        assert_eq!(
            token,
            sign(&key, &t, "p", &doc, now + 60),
            "same hour, same token"
        );

        let until = ((now + TTL.as_secs()) / 3600 + 1) * 3600;
        assert!(until - now > TTL.as_secs() && until - now <= TTL.as_secs() + 3600);
        let g = verify(&key, &token, until - 1).unwrap();
        assert_eq!((g.tenant, g.person.as_str(), g.doc), (t, "p", doc));
        assert!(verify(&key, &token, until).is_none(), "run out");
    }

    #[test]
    fn reopening_a_document_reuses_its_token() {
        let store = TokenStore::default();
        let t = TenantId::mint();
        let doc = DocId::new("doc-x");
        assert_eq!(store.mint(&t, "p", &doc), store.mint(&t, "p", &doc));
        assert_ne!(
            store.mint(&t, "p", &doc),
            store.mint(&t, "p", &DocId::new("doc-y"))
        );
    }
}
