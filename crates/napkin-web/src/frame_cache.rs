// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The frame cache (features/slim-raw-copy.clan; flag `frame_cache`, off by
//! default).
//!
//! With the flag on, `/s/{token}/document` serves the page composed for
//! [`Reach::Relative`](napkin_host::frame::Reach::Relative): it holds no
//! token, so one page serves every token for its document, and it is a
//! function of its [`FrameKey`] and this build. It is composed once per key,
//! kept here brotli-packed (quality 3), and handed out as kept to a browser
//! that takes `br` (`Content-Encoding: br`, which the compression layer leaves
//! alone), and unpacked (gzipped when taken) for one that does not. The ETag
//! is the key's, not the
//! page's, so a revalidation is answered `304` from the key alone: nothing is
//! composed and nothing is read from here. With signed tokens (tokens.rs) the
//! page's URL and its tag both outlive a restart of the same build, so the
//! browser's copy does too.
//!
//! One slot per document and options (tenant, document, model, capture,
//! theme): a new version replaces the page in place. Past [`MAX_BYTES`] or
//! [`MAX_SLOTS`] the least recently used slots go first.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use axum::body::Bytes;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use napkin_host::frame::FrameKey;
use napkin_host::{DocId, HostError, HostResult, Session};
use sha2::{Digest, Sha256};

use crate::tenant::TenantId;

/// What the cache may hold, packed. Brief Maker's page packs to about a tenth
/// of its megabyte, so this is some hundreds of open documents.
pub const MAX_BYTES: usize = 64 << 20;
/// How many pages it may hold, whatever their size.
pub const MAX_SLOTS: usize = 4096;
/// A page that packs larger than this is served but not kept.
const MAX_PAGE: usize = MAX_BYTES / 8;
/// Brotli's quality 3: most of the saving at a few milliseconds a megabyte.
const QUALITY: i32 = 3;

#[derive(Default)]
pub struct FrameCache {
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    slots: HashMap<String, Slot>,
    bytes: usize,
    tick: u64,
}

struct Slot {
    made_from: String,
    br: Bytes,
    used: u64,
}

/// One page's place in the cache, what it must have been made from, and its
/// ETag.
#[derive(Clone, Debug)]
pub struct Keyed {
    slot: String,
    made_from: String,
    etag: String,
}

impl Keyed {
    pub fn new(tenant: &TenantId, doc: &DocId, key: &FrameKey) -> Self {
        let slot = format!("{} {} {}", tenant.as_str(), doc.as_str(), key.options);
        let made_from = format!("{} {}", build(), key.made_from);
        let etag = crate::etag::tag_of(format!("frame {slot} {made_from}").as_bytes());
        Self {
            slot,
            made_from,
            etag,
        }
    }

    pub fn etag(&self) -> &str {
        &self.etag
    }
}

impl FrameCache {
    /// The packed page kept under `k`, if it was made from what `k` names.
    pub fn get(&self, k: &Keyed) -> Option<Bytes> {
        let mut inner = self.inner.lock().unwrap();
        inner.tick += 1;
        let tick = inner.tick;
        let slot = inner
            .slots
            .get_mut(&k.slot)
            .filter(|s| s.made_from == k.made_from)?;
        slot.used = tick;
        Some(slot.br.clone())
    }

    /// Keep `br`, the packed page, under `k`, in place of the slot's last page.
    pub fn put(&self, k: &Keyed, br: Bytes) {
        if br.len() > MAX_PAGE {
            return;
        }
        let mut inner = self.inner.lock().unwrap();
        inner.tick += 1;
        let used = inner.tick;
        inner.bytes += br.len();
        let slot = Slot {
            made_from: k.made_from.clone(),
            br,
            used,
        };
        if let Some(old) = inner.slots.insert(k.slot.clone(), slot) {
            inner.bytes -= old.br.len();
        }
        while inner.bytes > MAX_BYTES || inner.slots.len() > MAX_SLOTS {
            let Some(oldest) = inner
                .slots
                .iter()
                .min_by_key(|(_, s)| s.used)
                .map(|(name, _)| name.clone())
            else {
                break;
            };
            if let Some(gone) = inner.slots.remove(&oldest) {
                inner.bytes -= gone.br.len();
            }
        }
    }

    /// How many pages are kept, and their packed bytes.
    pub fn size(&self) -> (usize, usize) {
        let inner = self.inner.lock().unwrap();
        (inner.slots.len(), inner.bytes)
    }
}

/// This build: the running executable's sha256, read once. A page kept or
/// tagged by one build is never taken for another's, and the same build after
/// a restart, or on another server, names the same pages. A process of its
/// own when the executable cannot be read: correct, only not shared.
pub fn build() -> &'static str {
    static BUILD: OnceLock<String> = OnceLock::new();
    BUILD.get_or_init(|| {
        let hashed = std::env::current_exe()
            .and_then(std::fs::File::open)
            .and_then(|mut exe| {
                let mut h = Sha256::new();
                std::io::copy(&mut exe, &mut h)?;
                Ok(h.finalize())
            });
        match hashed {
            Ok(d) => d[..12].iter().map(|b| format!("{b:02x}")).collect(),
            Err(e) => {
                tracing::warn!(error = %e, "this build's executable is not readable; frame pages are this process's own");
                format!("process-{}", uuid::Uuid::new_v4().simple())
            }
        }
    })
}

/// `page`, brotli-packed at quality 3.
pub fn pack(page: &[u8]) -> Bytes {
    let params = brotli::enc::BrotliEncoderParams {
        quality: QUALITY,
        size_hint: page.len(),
        ..Default::default()
    };
    let mut out = Vec::with_capacity(page.len() / 4 + 64);
    brotli::BrotliCompress(&mut &page[..], &mut out, &params)
        .expect("packing from memory to memory");
    out.into()
}

/// A packed page, unpacked.
pub fn unpack(br: &[u8]) -> std::io::Result<Vec<u8>> {
    let mut out = Vec::with_capacity(br.len() * 6);
    brotli::BrotliDecompress(&mut &br[..], &mut out)?;
    Ok(out)
}

/// Whether `Accept-Encoding` takes brotli: `br` named, with no `q=0`.
pub fn takes_br(accept_encoding: Option<&str>) -> bool {
    accept_encoding.is_some_and(|h| {
        h.split(',').any(|coding| {
            let mut parts = coding.split(';');
            let named = parts
                .next()
                .is_some_and(|n| n.trim().eq_ignore_ascii_case("br"));
            named
                && parts.all(|p| {
                    let p = p.trim();
                    let q = p.strip_prefix("q=").or_else(|| p.strip_prefix("Q="));
                    match q {
                        None => true,
                        Some(q) => q.trim().parse::<f32>().is_ok_and(|q| q > 0.0),
                    }
                })
        })
    })
}

/// What a `/document` request asks of the frame page: the tag the browser
/// holds, and the codings it takes.
#[derive(Clone, Debug, Default)]
pub struct Asked {
    held: Option<String>,
    br: bool,
    gzip: bool,
}

impl Asked {
    pub fn of(headers: &HeaderMap) -> Self {
        let text = |name| {
            headers
                .get(name)
                .and_then(|v: &HeaderValue| v.to_str().ok())
        };
        Self {
            held: text(header::IF_NONE_MATCH).map(str::to_string),
            br: takes_br(text(header::ACCEPT_ENCODING)),
            gzip: crate::precompress::accepts_gzip(headers),
        }
    }
}

enum Found {
    Held,
    Kept(Bytes),
    Compose,
}

/// `/s/{token}/document` with the cache on: `304` when the browser holds the
/// key's page, the kept page when there is one, else the page composed, kept
/// and served. Blocking work: the caller runs it on the document's lane
/// ([`crate::timing::blocking`]), and the phases it records (`key`,
/// `compose`, `pack`, `unpack`, `compress`) go on the request's timing line.
pub fn serve(
    cache: &FrameCache,
    tenant: &TenantId,
    doc: &DocId,
    session: &Session,
    query: &str,
    asked: &Asked,
) -> HostResult<Response> {
    let started = Instant::now();
    let mut keyed = None;
    let mut found = Found::Compose;
    let (_, page) = session.frame_page_keyed(query, &mut |key| {
        let k = Keyed::new(tenant, doc, key);
        let held = asked.held.as_deref();
        found = if held.is_some_and(|h| crate::etag::matches(h, k.etag())) {
            Found::Held
        } else {
            cache.get(&k).map_or(Found::Compose, Found::Kept)
        };
        keyed = Some(k);
        !matches!(found, Found::Compose)
    })?;
    let k = keyed.expect("the key is asked for before anything is composed");
    let tag = HeaderValue::from_str(k.etag()).expect("base64 and quotes are a valid header");

    match (found, page) {
        (Found::Held, _) => {
            crate::timing::add_ms("key", started);
            Ok(not_modified(tag))
        }
        (Found::Kept(kept), _) => {
            crate::timing::add_ms("key", started);
            crate::timing::note_bytes(kept.len());
            if asked.br {
                return Ok(packed(tag, kept));
            }
            let plain = crate::timing::phase("unpack", || unpack(&kept)).map_err(|e| {
                HostError::internal(format!("a kept frame page did not unpack: {e}"))
            })?;
            Ok(plain_or_gzip(tag, plain, asked.gzip))
        }
        (Found::Compose, Some(page)) => {
            crate::timing::add_ms("compose", started);
            crate::timing::note_bytes(page.len());
            let kept = crate::timing::phase("pack", || pack(page.as_bytes()));
            cache.put(&k, kept.clone());
            if asked.br {
                return Ok(packed(tag, kept));
            }
            Ok(plain_or_gzip(tag, page.into_bytes(), asked.gzip))
        }
        (Found::Compose, None) => Err(HostError::internal("the frame page was not composed")),
    }
}

const HTML: HeaderValue = HeaderValue::from_static("text/html; charset=utf-8");
const NO_CACHE: HeaderValue = HeaderValue::from_static("private, no-cache");
const VARY: HeaderValue = HeaderValue::from_static("accept-encoding");

fn not_modified(tag: HeaderValue) -> Response {
    (
        StatusCode::NOT_MODIFIED,
        [
            (header::ETAG, tag),
            (header::CACHE_CONTROL, NO_CACHE),
            (header::VARY, VARY),
        ],
    )
        .into_response()
}

/// The kept page as kept, `Content-Encoding: br`: the compression layer
/// leaves a response that already carries an encoding alone.
fn packed(tag: HeaderValue, br: Bytes) -> Response {
    (
        [
            (header::CONTENT_TYPE, HTML),
            (header::ETAG, tag),
            (header::CACHE_CONTROL, NO_CACHE),
            (header::VARY, VARY),
            (header::CONTENT_ENCODING, HeaderValue::from_static("br")),
        ],
        br,
    )
        .into_response()
}

/// The page for a browser that does not take `br`: gzipped here when it
/// takes that, as develop's frame page is ([`crate::precompress::body`]).
fn plain_or_gzip(tag: HeaderValue, page: Vec<u8>, gzip: bool) -> Response {
    let mut resp = crate::timing::phase("compress", || crate::precompress::body(page, gzip));
    let h = resp.headers_mut();
    h.insert(header::CONTENT_TYPE, HTML);
    h.insert(header::ETAG, tag);
    h.insert(header::CACHE_CONTROL, NO_CACHE);
    resp
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(version: &str, options: &str) -> FrameKey {
        FrameKey {
            made_from: format!("sha256:{version} - sha256:page"),
            options: options.into(),
        }
    }

    #[test]
    fn br_is_taken_when_named_without_q_zero() {
        assert!(takes_br(Some("gzip, deflate, br, zstd")));
        assert!(takes_br(Some("BR;q=0.5")));
        assert!(!takes_br(Some("gzip, deflate")));
        assert!(!takes_br(Some("br;q=0, gzip")));
        assert!(!takes_br(Some("brotli")));
        assert!(!takes_br(None));
    }

    #[test]
    fn a_page_packs_and_unpacks() {
        let page = "<p>frame</p>".repeat(1000);
        let br = pack(page.as_bytes());
        assert!(br.len() < page.len() / 10, "{}", br.len());
        assert_eq!(unpack(&br).unwrap(), page.as_bytes());
    }

    #[test]
    fn a_new_version_replaces_its_slot_and_the_tag_follows_the_key() {
        let cache = FrameCache::default();
        let (t, doc) = (TenantId::mint(), DocId::new("doc-x"));
        let one = Keyed::new(&t, &doc, &key("1", "authored 0 light"));
        cache.put(&one, Bytes::from_static(b"one"));
        assert_eq!(cache.get(&one).unwrap(), "one");

        let two = Keyed::new(&t, &doc, &key("2", "authored 0 light"));
        assert!(cache.get(&two).is_none(), "kept for another version");
        assert_ne!(one.etag(), two.etag());
        cache.put(&two, Bytes::from_static(b"two"));
        assert!(cache.get(&one).is_none(), "replaced");
        assert_eq!(cache.size(), (1, 3));

        let dark = Keyed::new(&t, &doc, &key("2", "authored 0 dark"));
        cache.put(&dark, Bytes::from_static(b"dark"));
        assert_eq!(cache.size(), (2, 7));
        assert_ne!(dark.etag(), two.etag());

        let other = Keyed::new(&TenantId::mint(), &doc, &key("2", "authored 0 light"));
        assert!(cache.get(&other).is_none(), "another tenant's slot");
        assert_ne!(other.etag(), two.etag());
        assert_eq!(
            Keyed::new(&t, &doc, &key("2", "authored 0 light")).etag(),
            two.etag()
        );
    }

    #[test]
    fn the_least_recently_used_go_first() {
        let cache = FrameCache::default();
        let t = TenantId::mint();
        let page = Bytes::from(vec![0u8; MAX_PAGE]);
        let keyed: Vec<Keyed> = (0..9)
            .map(|i| Keyed::new(&t, &DocId::new(format!("doc-{i}")), &key("1", "o")))
            .collect();
        for k in &keyed[..8] {
            cache.put(k, page.clone());
        }
        assert_eq!(cache.size(), (8, MAX_BYTES));
        assert!(cache.get(&keyed[0]).is_some());
        cache.put(&keyed[8], page.clone());
        assert_eq!(cache.size(), (8, MAX_BYTES));
        assert!(cache.get(&keyed[0]).is_some(), "used last, kept");
        assert!(cache.get(&keyed[1]).is_none(), "used least, gone");

        cache.put(&keyed[1], Bytes::from(vec![0u8; MAX_PAGE + 1]));
        assert!(cache.get(&keyed[1]).is_none(), "too large to keep");
    }
}
