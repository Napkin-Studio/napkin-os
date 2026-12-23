// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `/library`, `/apps` and `/clients` answered from write generations, before any work
//! (features/phase-0b-gens.clan; flag `gen_etag`).
//!
//! Every tab polls these every 5 s, and nine polls in ten find nothing changed. Before, each poll ran the
//! whole scan and only then compared the body's hash with `If-None-Match`. Now each answer is cached per
//! workspace under a *base*: the generations that can change it (documents, templates, client registry,
//! runs) plus the request's filter. While the base is the same and the time-based expiry has not passed,
//! a poll is answered from the cache: `304` when the browser holds the tag, else the cached body. The tag is
//! the body's hash, so it is exactly what the old middleware would have said.

use std::collections::HashMap;
use std::sync::Arc;

use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use chrono::{DateTime, Utc};

use crate::timing::{blocking, single_flight, Lane};

/// One cached answer.
#[derive(Clone)]
pub struct Cached {
    base: String,
    tag: String,
    body: Arc<Vec<u8>>,
    gz: Option<Arc<Vec<u8>>>,
    valid_until: Option<DateTime<Utc>>,
}

/// A workspace's cached answers, by slot (route and filter).
#[derive(Default)]
pub struct Cache {
    slots: parking_lot::Mutex<HashMap<String, Cached>>,
}

impl Cache {
    fn get(&self, slot: &str, base: &str, now: DateTime<Utc>) -> Option<Cached> {
        let slots = self.slots.lock();
        let c = slots.get(slot)?;
        let fresh = c.base == base && c.valid_until.is_none_or(|t| now < t);
        fresh.then(|| c.clone())
    }

    fn put(&self, slot: String, c: Cached) {
        let mut slots = self.slots.lock();
        // Bounded: filters are few, but a client could send many.
        if slots.len() >= 256 && !slots.contains_key(&slot) {
            slots.clear();
        }
        slots.insert(slot, c);
    }
}

/// Answer from the cache when it is fresh, else run `compute` (once for every caller with the same base,
/// in `lane`) and cache its body. `compute` returns the JSON body and when it stops being true by time
/// alone, if ever.
pub async fn serve<F>(
    cache: Arc<Cache>,
    slot: String,
    base: String,
    headers: &HeaderMap,
    lane: Lane,
    compute: F,
) -> Response
where
    F: FnOnce() -> (Vec<u8>, Option<DateTime<Utc>>) + Send + 'static,
{
    let held = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let gzip = crate::precompress::accepts_gzip(headers);
    let now = Utc::now();
    let cached = match cache.get(&slot, &base, now) {
        Some(c) => {
            crate::timing::phase("gen_hit", || ());
            c
        }
        None => {
            // The workspace is part of the key: two tenants whose generations happen to read the same must
            // never share a computation (and so never each other's answer).
            let key = format!("gen:{:p}:{slot}:{base}", Arc::as_ptr(&cache));
            let built = single_flight(lane, key, {
                let base = base.clone();
                move || {
                    let (body, valid_until) = compute();
                    let tag = crate::etag::tag_of(&body);
                    let gz = (body.len() >= 8 * 1024)
                        .then(|| crate::precompress::gzip(&body))
                        .flatten()
                        .map(Arc::new);
                    Cached {
                        base,
                        tag,
                        body: Arc::new(body),
                        gz,
                        valid_until,
                    }
                }
            })
            .await;
            cache.put(slot, built.clone());
            built
        }
    };
    let tag = HeaderValue::from_str(&cached.tag).expect("base64 and quotes are a valid header");
    let no_cache = HeaderValue::from_static("private, no-cache");
    if held
        .as_deref()
        .is_some_and(|h| crate::etag::matches(h, &cached.tag))
    {
        return (
            StatusCode::NOT_MODIFIED,
            [(header::ETAG, tag), (header::CACHE_CONTROL, no_cache)],
        )
            .into_response();
    }
    let mut resp = match (gzip, &cached.gz) {
        (true, Some(z)) => {
            let z = z.clone();
            let mut r = blocking(Lane::Free, move || z.as_ref().clone())
                .await
                .into_response();
            r.headers_mut()
                .insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
            r
        }
        _ => {
            let b = cached.body.clone();
            blocking(Lane::Free, move || b.as_ref().clone())
                .await
                .into_response()
        }
    };
    let h = resp.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    h.insert(header::VARY, HeaderValue::from_static("accept-encoding"));
    h.insert(header::ETAG, tag);
    h.insert(header::CACHE_CONTROL, no_cache);
    resp
}

/// When a library listing stops being true by time alone: a tracked job goes stale or ages out, or a run
/// a document records as working passes its 30 minutes and is said as stopped.
pub fn library_valid_until(
    listing: &napkin_host::LibraryListing,
    runs: &napkin_host::runs::RunTracker,
) -> Option<DateTime<Utc>> {
    let recorded = listing
        .items
        .iter()
        .filter(|i| i.run.as_ref().is_some_and(|r| r.state == "working"))
        .filter_map(|i| DateTime::parse_from_rfc3339(&i.updated_at).ok())
        .map(|t| {
            t.with_timezone(&Utc)
                + chrono::Duration::seconds(napkin_host::listing::RECORDED_RUN_STALE_SECS)
        });
    recorded.chain(runs.next_change_at()).min()
}
