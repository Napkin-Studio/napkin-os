// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What a brief was written from, for a tool the brief is linked into: every
//! file attached to it, each with its words (features/producer-reads-all.clan).
//! Read-only, and nothing new is worked out: the words are the ones the host
//! already caches for the agents (`human/assets/.extracted/`), with a PDF's
//! told apart by page and a sheet's by sheet and row.
//!
//! Nothing attached is left out in silence. A file with no words says so
//! (`text` absent), one longer than the cap says `truncated`. The one thing
//! held back is what a person marked Internal only (`internal_fields`): it is
//! not listed at all, as the Production tool never sees it.

use std::collections::BTreeSet;

use clan_sdk::hash::sha256_prefixed;
use serde_json::{json, Value};

use super::{content_type_for, read, MAX_EXTRACT_CHARS};
use crate::document::Document;
use crate::error::{HostError, HostResult};
use crate::store::BlobStore;

const SIDECARS: &str = "human/assets/.extracted/";
/// The files another tool may read as themselves: a drawing or a photograph.
const VIEWED: [&str; 5] = [
    "application/pdf",
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
];
/// What a cut text ends with (`ops::clamp_chars`).
const CUT: &str = "[… truncated for length …]";

/// One attached file, by the name its bytes are stored under.
struct Attached {
    name: String,
    label: String,
    caption: Option<String>,
    role: Option<String>,
    /// The hash of its bytes as the document stored it (Brief Maker keeps one for each
    /// upload), `sha256:<hex>`: what another tool matches and checks a picture by.
    sha256: Option<String>,
    media_type: String,
}

/// The id a file is asked for by: from its name, but never the name itself, since
/// an address is written in access logs and a client's file name is the client's.
fn id_of(name: &str) -> String {
    let hash = sha256_prefixed(name.as_bytes());
    hash.trim_start_matches("sha256:")
        .chars()
        .take(24)
        .collect()
}

/// An entry's `sha256` as `sha256:<64 lowercase hex>` (stored bare or prefixed), or None.
fn hash_of(v: &Value) -> Option<String> {
    let s = said(v, "sha256")?;
    let hex = s.strip_prefix("sha256:").unwrap_or(&s);
    (hex.len() == 64
        && hex
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
    .then(|| format!("sha256:{hex}"))
}

fn said(v: &Value, key: &str) -> Option<String> {
    let s = v.get(key)?.as_str()?.trim();
    (!s.is_empty()).then(|| s.to_string())
}

/// The stored name of an entry's `path` ("human/assets/a.pdf", "assets/a.pdf"),
/// or None for one that points anywhere else.
fn stored(path: &str) -> Option<String> {
    let p = path.strip_prefix("human/").unwrap_or(path);
    let name = p.strip_prefix("assets/").unwrap_or(p);
    let safe = !name.is_empty()
        && !name.starts_with('.')
        && !name.starts_with('/')
        && !name.contains('\\')
        && !name.split('/').any(|part| part == ".." || part.is_empty());
    safe.then(|| name.to_string())
}

/// Whether a person marked `path` Internal only, or a part of the brief it is in.
fn internal(data: &Value, paths: &[String]) -> bool {
    let marked = data.get("internal_fields").and_then(Value::as_array);
    marked.is_some_and(|m| {
        m.iter()
            .filter_map(Value::as_str)
            .any(|x| paths.iter().any(|p| p == x))
    })
}

fn attached(doc: &Document, data: &Value) -> Vec<Attached> {
    let mut out: Vec<Attached> = Vec::new();
    let mut seen: BTreeSet<String> = BTreeSet::new();
    let mut hidden: BTreeSet<String> = BTreeSet::new();
    let mut take = |m: &Value, path: Option<String>, marks: &[String], out: &mut Vec<Attached>| {
        let Some(name) = path.or_else(|| said(m, "name")).and_then(|p| stored(&p)) else {
            return;
        };
        if internal(data, marks) {
            hidden.insert(name.clone());
            return;
        }
        if hidden.contains(&name) || !seen.insert(name.clone()) {
            return;
        }
        out.push(Attached {
            label: said(m, "label")
                .or_else(|| said(m, "name"))
                .unwrap_or_else(|| name.clone()),
            caption: said(m, "caption"),
            role: said(m, "role"),
            sha256: hash_of(m),
            // by the name first: what a document says of its own file decides nothing
            media_type: match content_type_for(&name) {
                "application/octet-stream" => said(m, "media_type").unwrap_or_default(),
                known => known.to_string(),
            },
            name,
        });
    };
    // Brief Maker lists every upload here, whatever it is.
    if let Some(list) = data.get("reference_assets").and_then(Value::as_array) {
        for (i, m) in list.iter().enumerate() {
            let marks = [
                "reference_assets".to_string(),
                format!("reference_assets[{i}]"),
            ];
            take(m, said(m, "path"), &marks, &mut out);
        }
    }
    // What the middleware recorded, and a research's own list.
    if let Some(map) = data.get("materials").and_then(Value::as_object) {
        for (id, m) in map {
            if m.get("kind").and_then(Value::as_str) == Some("prompt") {
                continue;
            }
            let marks = ["materials".to_string(), format!("materials.{id}")];
            take(m, said(m, "asset"), &marks, &mut out);
        }
    }
    // A file read on upload that no list names: still attached.
    if !internal(
        data,
        &["reference_assets".to_string(), "materials".to_string()],
    ) {
        for path in doc.clan().entry_paths().unwrap_or_default() {
            let Some(name) = path
                .strip_prefix(SIDECARS)
                .and_then(|n| n.strip_suffix(".txt"))
            else {
                continue;
            };
            // (an old upload's name was stored percent-encoded: read::asset_bytes)
            let name = if name.is_ascii() {
                crate::routes::uri_decode(name)
            } else {
                name.to_string()
            };
            take(&json!({ "name": name }), Some(name.clone()), &[], &mut out);
        }
    }
    // (a file whose bytes are gone is still listed, unread: it was attached)
    out
}

/// The words of a file, and its pages when it is a PDF.
fn words(
    doc: &Document,
    blobs: Option<&dyn BlobStore>,
    a: &Attached,
) -> (Option<String>, Option<usize>) {
    if a.media_type == "application/pdf" {
        if let Some((text, pages)) =
            read::asset_bytes(doc, blobs, "human/assets/", &a.name, "").and_then(|b| paged(&b))
        {
            return ((!text.is_empty()).then_some(text), Some(pages));
        }
    }
    let cached = read::asset_bytes(doc, blobs, SIDECARS, &a.name, ".txt")
        .and_then(|b| String::from_utf8(b).ok());
    let text = cached.or_else(|| {
        let bytes = read::asset_bytes(doc, blobs, "human/assets/", &a.name, "")?;
        super::extract_text(&a.name, &bytes)
    });
    (text.filter(|t| !t.trim().is_empty()), None)
}

/// A PDF's words with `[page n]` before each page, and how many pages it has;
/// None when it does not read as a PDF. A page with no words is counted and
/// not marked, so a drawing's thin text is seen for what it is.
#[cfg(feature = "native")]
fn paged(bytes: &[u8]) -> Option<(String, usize)> {
    let owned = bytes.to_vec();
    let pages =
        std::panic::catch_unwind(move || pdf_extract::extract_text_from_mem_by_pages(&owned).ok())
            .ok()
            .flatten()?;
    let text = pages
        .iter()
        .enumerate()
        .filter(|(_, t)| !t.trim().is_empty())
        .map(|(i, t)| format!("[page {}]\n{}", i + 1, t.trim()))
        .collect::<Vec<_>>()
        .join("\n\n");
    Some((super::clamp_chars(&text, MAX_EXTRACT_CHARS), pages.len()))
}

#[cfg(not(feature = "native"))]
fn paged(_bytes: &[u8]) -> Option<(String, usize)> {
    None
}

/// `{asked, materials: [{id, name, caption?, role?, sha256?, media_type, text?, truncated?, pages?, viewed}]}`:
/// what the person asked for in their own words, and every attached file.
/// `viewed` says [`file`] serves the file itself.
pub fn list(doc: &Document, blobs: Option<&dyn BlobStore>) -> Value {
    let data = read::data_json(doc);
    let asked: Vec<String> = data
        .get("materials")
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
        .filter(|(id, m)| {
            m.get("kind").and_then(Value::as_str) == Some("prompt")
                && !internal(&data, &["materials".into(), format!("materials.{id}")])
        })
        .filter_map(|(_, m)| said(m, "text"))
        .collect();
    let materials: Vec<Value> = attached(doc, &data)
        .iter()
        .map(|a| {
            let (text, pages) = words(doc, blobs, a);
            let mut row = json!({
                "id": id_of(&a.name),
                "name": a.label,
                "media_type": a.media_type,
                "viewed": VIEWED.contains(&a.media_type.as_str()),
            });
            let o = row.as_object_mut().expect("an object");
            if let Some(c) = &a.caption {
                o.insert("caption".into(), json!(c));
            }
            if let Some(r) = &a.role {
                o.insert("role".into(), json!(r));
            }
            if let Some(h) = &a.sha256 {
                o.insert("sha256".into(), json!(h));
            }
            if let Some(n) = pages {
                o.insert("pages".into(), json!(n));
            }
            if let Some(t) = text {
                if t.ends_with(CUT) || t.chars().count() >= MAX_EXTRACT_CHARS {
                    o.insert("truncated".into(), json!(true));
                }
                o.insert("text".into(), json!(t));
            }
            row
        })
        .collect();
    json!({ "asked": asked, "materials": materials })
}

/// An attached PDF or picture as itself, by the id [`list`] gave it: only a
/// file that list names, so nothing else in the archive can be asked for.
pub fn file(
    doc: &Document,
    blobs: Option<&dyn BlobStore>,
    id: &str,
) -> HostResult<(String, Vec<u8>)> {
    let missing = || HostError::not_found("no such file on this document");
    let data = read::data_json(doc);
    let a = attached(doc, &data)
        .into_iter()
        .find(|a| id_of(&a.name) == id && VIEWED.contains(&a.media_type.as_str()))
        .ok_or_else(missing)?;
    let bytes = read::asset_bytes(doc, blobs, "human/assets/", &a.name, "").ok_or_else(missing)?;
    Ok((a.media_type, bytes))
}
