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
//!   * with the `frame_cache` flag on and a session secret set
//!     (`NAPKIN_SESSION_SECRET`, through `AppCtx::with_token_secret`), a
//!     sealed token, `v1.<payload>.<mac>`: the grant and its expiry,
//!     encrypted and authenticated with ChaCha20-Poly1305 under a key drawn
//!     from the secret, HMAC-SHA256(secret, "napkin:frame-token:v1"). Every
//!     server with the secret reads it, so it outlives a deploy, and the same
//!     grant gives the same token within the hour, so a reopened page has the
//!     same URL and the browser can revalidate the cached frame page.
//!
//! The payload is encrypted because load-balancer access logs record URL
//! paths, and a readable payload would put people's emails in them. The nonce
//! is synthetic, HMAC-SHA256 of the payload under a second key drawn from the
//! secret ("napkin:frame-token:v1:nonce"), cut to 96 bits: the same grant in
//! the same hour seals to the same bytes, and two grants never share a nonce.
//! `<mac>` is that nonce followed by the AEAD tag.
//!
//! A sealed token is read whatever the flag says: turning the flag off leaves
//! the open pages working. Changing the secret revokes every sealed token at
//! once (and every session cookie with it).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use base64::Engine;
use napkin_host::DocId;
use ring::{aead, hmac};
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
    /// Keys drawn from the session secret. None (no secret set, or a test's
    /// store): memory tokens only.
    sealer: Option<Sealer>,
    /// The switches; sealed tokens are minted only while `frame_cache` is on.
    /// None (a test's store): never.
    flags: Option<Arc<parking_lot::RwLock<Flags>>>,
}

impl TokenStore {
    /// A store that reads `flags`. It mints memory tokens until it is given a
    /// secret ([`Self::with_secret`]).
    pub fn new(flags: Arc<parking_lot::RwLock<Flags>>) -> Self {
        Self {
            entries: Mutex::default(),
            sealer: None,
            flags: Some(flags),
        }
    }

    /// Seal tokens with keys drawn from `secret` while `frame_cache` is on,
    /// and read sealed tokens whatever the flag says. A secret shorter than
    /// 32 bytes is refused, with a warning: memory tokens only.
    pub fn with_secret(mut self, secret: Option<&[u8]>) -> Self {
        self.sealer = match secret {
            Some(s) if s.len() >= MIN_SECRET => Some(Sealer::new(s)),
            Some(_) => {
                tracing::warn!(
                    "NAPKIN_SESSION_SECRET is shorter than 32 bytes; frame tokens stay in memory"
                );
                None
            }
            None => None,
        };
        self
    }

    /// Mint (or re-use) the token for one tenant's view of one document.
    ///
    /// Re-use keeps a reload from stranding the previous token, and means the
    /// set never grows with page views — only with documents.
    pub fn mint(&self, tenant: &TenantId, person: &str, doc: &DocId) -> String {
        let sealing = self.flags.as_ref().is_some_and(|f| f.read().frame_cache);
        if let Some(sealer) = self.sealer.as_ref().filter(|_| sealing) {
            if let Some(token) = sealer.seal(tenant, person, doc, unix_now()) {
                return token;
            }
            tracing::warn!("a frame token did not seal; a memory token instead");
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

    /// The grant `token` carries: a memory token this server minted, else a
    /// sealed one under this server's secret. Expired, forged or foreign
    /// tokens carry none.
    pub fn resolve(&self, token: &str) -> Option<Grant> {
        let remembered = {
            let entries = self.entries.lock().unwrap();
            entries
                .get(token)
                .filter(|e| e.expires > Instant::now())
                .map(|e| e.grant.clone())
        };
        if remembered.is_some() {
            return remembered;
        }
        if token.starts_with(SEALED) {
            return self.sealer.as_ref()?.open(token, unix_now());
        }
        None
    }
}

/// A sealed token's prefix: its format's version. Also the AEAD's associated
/// data, so a later format cannot be read as this one.
const SEALED: &str = "v1.";

/// The fewest bytes of secret a sealing key is drawn from (the session
/// cookies ask the same).
const MIN_SECRET: usize = 32;

const NONCE: usize = aead::NONCE_LEN;

/// The two keys drawn from the session secret, each domain-separated from the
/// cookies' use of it.
struct Sealer {
    key: aead::LessSafeKey,
    nonce: hmac::Key,
}

impl Sealer {
    fn new(secret: &[u8]) -> Self {
        let root = hmac::Key::new(hmac::HMAC_SHA256, secret);
        let draw = |label: &str| hmac::sign(&root, label.as_bytes());
        let key = aead::UnboundKey::new(
            &aead::CHACHA20_POLY1305,
            draw("napkin:frame-token:v1").as_ref(),
        )
        .expect("HMAC-SHA256 gives a 32-byte key");
        Self {
            key: aead::LessSafeKey::new(key),
            nonce: hmac::Key::new(
                hmac::HMAC_SHA256,
                draw("napkin:frame-token:v1:nonce").as_ref(),
            ),
        }
    }

    fn seal(&self, tenant: &TenantId, person: &str, doc: &DocId, now: u64) -> Option<String> {
        let claims = Claims {
            t: tenant.as_str().to_string(),
            p: person.to_string(),
            d: doc.as_str().to_string(),
            e: ((now + TTL.as_secs()) / 3600 + 1) * 3600,
        };
        let mut payload = serde_json::to_vec(&claims).ok()?;
        let mut mac = hmac::sign(&self.nonce, &payload).as_ref()[..NONCE].to_vec();
        let nonce = aead::Nonce::try_assume_unique_for_key(&mac).ok()?;
        let tag = self
            .key
            .seal_in_place_separate_tag(nonce, aead::Aad::from(SEALED), &mut payload)
            .ok()?;
        mac.extend_from_slice(tag.as_ref());
        Some(format!(
            "{SEALED}{}.{}",
            B64.encode(payload),
            B64.encode(mac)
        ))
    }

    fn open(&self, token: &str, now: u64) -> Option<Grant> {
        let (payload, mac) = token.strip_prefix(SEALED)?.split_once('.')?;
        let mac = B64.decode(mac).ok()?;
        if mac.len() != NONCE + aead::CHACHA20_POLY1305.tag_len() {
            return None;
        }
        let (nonce, tag) = mac.split_at(NONCE);
        let mut sealed = B64.decode(payload).ok()?;
        sealed.extend_from_slice(tag);
        let nonce = aead::Nonce::try_assume_unique_for_key(nonce).ok()?;
        let plain = self
            .key
            .open_in_place(nonce, aead::Aad::from(SEALED), &mut sealed)
            .ok()?;
        let claims: Claims = serde_json::from_slice(plain).ok()?;
        (claims.e > now).then_some(())?;
        Some(Grant {
            tenant: TenantId::parse(&claims.t)?,
            person: claims.p,
            doc: DocId::new(claims.d),
        })
    }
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
    fn a_sealed_token_runs_out_on_the_hour_after_its_twelve() {
        let sealer = Sealer::new(&[7u8; 32]);
        let t = TenantId::mint();
        let doc = DocId::new("doc-x");
        let now = 1_800_000_123;
        let token = sealer.seal(&t, "p", &doc, now).unwrap();
        assert_eq!(
            Some(token.clone()),
            sealer.seal(&t, "p", &doc, now + 60),
            "same hour, same token"
        );

        let until = ((now + TTL.as_secs()) / 3600 + 1) * 3600;
        assert!(until - now > TTL.as_secs() && until - now <= TTL.as_secs() + 3600);
        let g = sealer.open(&token, until - 1).unwrap();
        assert_eq!((g.tenant, g.person.as_str(), g.doc), (t, "p", doc));
        assert!(sealer.open(&token, until).is_none(), "run out");
    }

    #[test]
    fn the_next_hour_seals_anew_under_its_own_nonce() {
        let sealer = Sealer::new(&[7u8; 32]);
        let (t, doc) = (TenantId::mint(), DocId::new("doc-x"));
        let now = 1_800_000_123;
        let a = sealer.seal(&t, "p", &doc, now).unwrap();
        let b = sealer.seal(&t, "p", &doc, now + 3600).unwrap();
        assert_ne!(a, b);
        let nonce =
            |tok: &str| B64.decode(tok.rsplit_once('.').unwrap().1).unwrap()[..NONCE].to_vec();
        assert_ne!(nonce(&a), nonce(&b));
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
