// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Compress a large dynamic body where it is made, on the blocking pool (features/phase-0a.clan).
//!
//! The response compression layer runs on a runtime worker, so a 1 MB frame page or a large `/library`
//! body compressed there takes a worker every other request needs. A body compressed here carries its
//! `Content-Encoding`, and the layer leaves it alone.

use axum::body::Body;
use axum::http::{header, HeaderMap, HeaderValue};
use axum::response::Response;
use std::io::Write as _;

/// Bodies smaller than this are not worth compressing here: the layer handles them.
const MIN: usize = 8 * 1024;

/// Whether the request takes gzip.
pub fn accepts_gzip(headers: &HeaderMap) -> bool {
    headers
        .get(header::ACCEPT_ENCODING)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| {
            v.split(',').any(|part| {
                let mut it = part.trim().split(';');
                let name = it.next().unwrap_or("").trim();
                let refused = it.any(|p| p.trim().replace(' ', "") == "q=0");
                (name.eq_ignore_ascii_case("gzip") || name == "*") && !refused
            })
        })
}

/// `bytes` gzipped at the level [`body`] uses.
pub fn gzip(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut enc = flate2::write::GzEncoder::new(
        Vec::with_capacity(bytes.len() / 4),
        flate2::Compression::new(5),
    );
    enc.write_all(bytes).and_then(|_| enc.finish()).ok()
}

/// A response whose body is `bytes`, gzip-compressed when `gzip` and the body is large enough. It always
/// says `Vary: Accept-Encoding`.
pub fn body(bytes: Vec<u8>, gzip: bool) -> Response {
    let mut resp = if gzip && bytes.len() >= MIN {
        let mut enc = flate2::write::GzEncoder::new(
            Vec::with_capacity(bytes.len() / 4),
            flate2::Compression::new(5),
        );
        match enc.write_all(&bytes).and_then(|_| enc.finish()) {
            Ok(z) => {
                let mut r = Response::new(Body::from(z));
                r.headers_mut()
                    .insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
                r
            }
            Err(_) => Response::new(Body::from(bytes)),
        }
    } else {
        Response::new(Body::from(bytes))
    };
    resp.headers_mut()
        .insert(header::VARY, HeaderValue::from_static("accept-encoding"));
    resp
}

#[cfg(test)]
mod tests {
    use super::*;

    fn h(v: &str) -> HeaderMap {
        let mut m = HeaderMap::new();
        m.insert(header::ACCEPT_ENCODING, HeaderValue::from_str(v).unwrap());
        m
    }

    #[test]
    fn gzip_is_taken_only_when_offered() {
        assert!(accepts_gzip(&h("gzip, deflate, br")));
        assert!(accepts_gzip(&h("br;q=1.0, gzip;q=0.8")));
        assert!(!accepts_gzip(&h("br")));
        assert!(!accepts_gzip(&h("gzip;q=0")));
        assert!(!accepts_gzip(&HeaderMap::new()));
    }

    #[test]
    fn a_large_body_goes_out_compressed_and_a_small_one_as_is() {
        let big = body(vec![b'a'; 64 * 1024], true);
        assert_eq!(big.headers()[header::CONTENT_ENCODING], "gzip");
        let small = body(b"hi".to_vec(), true);
        assert!(small.headers().get(header::CONTENT_ENCODING).is_none());
        let refused = body(vec![b'a'; 64 * 1024], false);
        assert!(refused.headers().get(header::CONTENT_ENCODING).is_none());
    }
}
