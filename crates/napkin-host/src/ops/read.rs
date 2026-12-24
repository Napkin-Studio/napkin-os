// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Operations that only read a document: what the view renders, what the
//! agent is shown, what an export composes. Each is a function of one
//! snapshot, so any shell holding a [`Document`] can answer them.

use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet};

use clan_sdk::extract;
use clan_sdk::hash::sha256_prefixed;
use clan_sdk::{export_html, validate, ClanFile, DecisionChain, ExportOptions};
use serde_json::{json, Value};

use crate::document::Document;
use crate::error::{HostError, HostResult};
use crate::html::{
    apply_patches, auto_inject_adf_ids, inject_clan_data, inject_styles, resolve_bindings,
};
use crate::log::log;
use crate::session::{AppMeta, LineageInfo, ManifestInfo, OpenResult};
use crate::store::BlobStore;
use crate::view;

use super::edit::UPSTREAM_KEY;
use super::members::{FACTS, FINDINGS, SOURCES};
use super::{content_type_for, decisions, members, review};

/// What a shell is told about a document it has just opened.
pub fn describe(doc: &Document) -> OpenResult {
    describe_with(doc, None)
}

/// [`describe`], with `clan_sdk::validate`'s display string for this version
/// when the catalog has it already (`cached_validation`); `None` validates now.
pub fn describe_with(doc: &Document, cached_validation: Option<String>) -> OpenResult {
    let clan = doc.clan();
    let manifest = clan.manifest();
    let is_authored = manifest.view.as_ref().and_then(|v| v.source.as_deref()) == Some("app");
    let is_template = manifest.document_type.as_deref() == Some("template");

    let info = ManifestInfo {
        title: manifest.title.clone(),
        id: manifest.id.clone(),
        version: format!("{}.{}", manifest.clan_version, manifest.clan_version_minor),
        created_at: manifest.created_at.clone(),
        updated_at: manifest.updated_at.clone(),
        document_type: manifest.document_type.clone(),
        // The version the open already computed (Version::of_archive): the same string, without hashing a
        // second time (features/phase-0b-gens.clan).
        sha256: doc.version().as_str().into(),
        file_count: manifest.files.len(),
        lineage: manifest.lineage.as_ref().map(|l| LineageInfo {
            parent_id: l.parent_id.clone(),
            parent_uri: l.parent_uri.clone(),
            parent_sha256: l.parent_sha256.clone(),
            delta: l.delta.clone(),
        }),
        app: manifest.app.as_ref().map(|a| AppMeta {
            name: a.name.clone(),
            app_id: a.app_id.clone(),
            version: a.version.clone(),
            icon: a.icon.clone(),
        }),
        client: manifest.client.clone(),
    };

    OpenResult {
        path: doc.id().to_string(),
        manifest: info,
        validation: cached_validation.unwrap_or_else(|| validate(clan).display()),
        has_human_view: crate::view::has_page(doc.view_clan()),
        render_model: if is_authored {
            "authored".into()
        } else {
            "legacy".into()
        },
        is_template,
        trusted: doc.trusted(),
        view_source: doc.view_source(),
        view_version: doc.view_version().map(String::from),
    }
}

/// One entry of the archive, as text.
pub fn entry_string(doc: &Document, path: &str) -> HostResult<String> {
    Ok(doc.clan().read_entry_string(path)?)
}

/// The view, ready to render: bindings resolved (legacy views), styles and
/// `window.__CLAN__` injected.
///
/// The markup and stylesheet come from the view the document is shown with —
/// the installed app's when [`crate::view`] chose it, else the document's own.
/// Data, manifest and assets are always the document's.
pub fn human_html(doc: &Document) -> HostResult<String> {
    human_html_with(doc, None)
}

/// [`human_html`], reading a page the workspace keeps as a link from `blobs`
/// ([`view::page`]).
pub fn human_html_with(doc: &Document, blobs: Option<&dyn BlobStore>) -> HostResult<String> {
    log(&format!(
        "get_human_html: called ({:?} view)",
        doc.view_source()
    ));
    let clan = doc.clan();
    let view = doc.view_clan();
    let html = crate::view::page(doc, blobs)?;

    // Authored template apps (view.source == "app") render client-side
    // from window.__CLAN__.data. Legacy AI-generated views keep the
    // server-side {{binding}} + auto-id + patch pipeline.
    let authored = clan
        .manifest()
        .view
        .as_ref()
        .and_then(|v| v.source.as_deref())
        == Some("app");

    let data_value: serde_yaml::Value =
        serde_yaml::to_value(view_data(clan)).unwrap_or(serde_yaml::Value::Null);

    let body = if authored {
        // Don't munge the authored markup — the app owns its rendering.
        html
    } else {
        let resolved = resolve_bindings(&html, &data_value);
        let with_ids = auto_inject_adf_ids(&resolved);
        if clan.has_entry("human/patches.yaml") {
            match clan.read_entry_string("human/patches.yaml") {
                Ok(yaml) => apply_patches(&with_ids, &yaml),
                Err(_) => with_ids,
            }
        } else {
            with_ids
        }
    };

    let css = view
        .read_entry_string("human/styles.css")
        .unwrap_or_default();
    let styled_html = inject_styles(&body, &css);

    let context = build_clan_context(doc, &data_value);
    let context_json = serde_json::to_string(&context).unwrap_or_else(|_| "{}".to_string());
    Ok(inject_clan_data(&styled_html, &context_json))
}

/// The page the app frame loads: the view ([`human_html`]) composed for
/// `query`'s options (`model`, `capture`, `theme`; [`crate::frame`]), with the
/// document's own render model when the query names none.
pub fn frame_page(doc: &Document, query: &str, reach: crate::frame::Reach) -> HostResult<String> {
    frame_page_with(doc, query, reach, None)
}

/// [`frame_page`], reading a page the workspace keeps as a link from `blobs`.
pub fn frame_page_with(
    doc: &Document,
    query: &str,
    reach: crate::frame::Reach,
    blobs: Option<&dyn BlobStore>,
) -> HostResult<String> {
    let opts = crate::frame::FrameOptions::from_query(query, render_model(doc), reach);
    Ok(crate::frame::compose(&human_html_with(doc, blobs)?, &opts))
}

/// The key of the page [`frame_page_with`] composes for `query` with
/// [`crate::frame::Reach::Relative`] ([`crate::frame::FrameKey`]): read from
/// the manifest and the view, without composing. Everything else the page is
/// made from (the data, the patches, a linked page's bytes) is the document's
/// and named by its version, or the view's and named by its label.
pub fn frame_key(doc: &Document, query: &str) -> HostResult<crate::frame::FrameKey> {
    let opts = crate::frame::FrameOptions::from_query(
        query,
        render_model(doc),
        crate::frame::Reach::Relative,
    );
    Ok(crate::frame::FrameKey {
        made_from: format!(
            "{} {} {}",
            doc.version().as_str(),
            view::served_label(doc).as_deref().unwrap_or("-"),
            view::page_hash(doc)?
        ),
        options: format!(
            "{} {} {}",
            opts.model.as_str(),
            u8::from(opts.capture),
            opts.theme.as_str()
        ),
    })
}

/// The document's own render model: authored when its view is an app's.
fn render_model(doc: &Document) -> crate::frame::RenderModel {
    let authored = doc
        .clan()
        .manifest()
        .view
        .as_ref()
        .and_then(|v| v.source.as_deref())
        == Some("app");
    if authored {
        crate::frame::RenderModel::Authored
    } else {
        crate::frame::RenderModel::Legacy
    }
}

/// `shared/data.yaml` as JSON — what a view holds as `window.__CLAN__.data`.
/// `null` when the document has none or it does not parse.
pub fn data_json(doc: &Document) -> Value {
    view_data(doc.clan())
}

/// `shared/data.yaml` as JSON, exactly as stored: never a computed summary
/// or a rebuilt projection. `null` when the document has none or it does
/// not parse. Every reader that does not feed a view reads this; only
/// [`data_json`] (the view's) adds what is computed.
pub fn data_raw(doc: &Document) -> Value {
    data_raw_of(doc.clan())
}

/// [`data_raw`] of an archive.
pub fn data_raw_of(clan: &ClanFile) -> Value {
    clan.read_entry("shared/data.yaml")
        .ok()
        .and_then(|b| serde_yaml::from_slice::<serde_yaml::Value>(&b).ok())
        .and_then(|y| serde_json::to_value(y).ok())
        .unwrap_or(Value::Null)
}

/// The document's data as a view is given it, its projection whole: computed
/// from the members when the workspace stores none ([`crate::view::with_summary`]).
/// A projection built before its schema's room for sources was seen (2026-10-03: Brief Maker's `$ref` was
/// not followed, so every brief was projected without its sources and
/// quotes) is rebuilt from the members as it is read, with its build time
/// kept; nothing is written. Every other document is served as it is stored.
fn view_data(clan: &ClanFile) -> Value {
    let mut data = clan
        .read_entry("shared/data.yaml")
        .ok()
        .and_then(|b| serde_yaml::from_slice::<serde_yaml::Value>(&b).ok())
        .and_then(|y| serde_json::to_value(y).ok())
        .unwrap_or(Value::Null);
    // A projection the workspace leaves out (slim step 2) is computed from
    // the members.
    crate::view::with_summary(clan, &mut data);
    let stale = data
        .get(members::PROJECTION_KEY)
        .is_some_and(|p| p.get("sources").is_none());
    if stale && clan.has_entry(SOURCES.path) && members::projects_sources(clan) {
        if let Some(p) = reprojected(clan, &data) {
            if let Some(obj) = data.as_object_mut() {
                obj.insert(members::PROJECTION_KEY.into(), p);
            }
        }
    }
    data
}

fn reprojected(clan: &ClanFile, data: &Value) -> Option<Value> {
    let raw = |path: &str| clan.read_entry(path).unwrap_or_default();
    let facts = members::read_list(clan, FACTS).ok()?;
    let findings = members::read_list(clan, FINDINGS).ok()?;
    let sources = members::read_list(clan, SOURCES).ok()?;
    let (fb, gb, sb) = (raw(FACTS.path), raw(FINDINGS.path), raw(SOURCES.path));
    let built_at = data
        .pointer("/projection/built_from/built_at")
        .or_else(|| data.pointer("/projection/built_at"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    Some(members::projection(
        &facts,
        &fb,
        &findings,
        &gb,
        Some((&sources, &sb)),
        &built_at,
    ))
}

/// `GET /assets/<rel>` — a binary asset from inside the archive.
///
/// The document's own asset first: uploads share `human/assets/` with the
/// view's, and a document's upload must never be shadowed by an app's file of
/// the same name. With a library view, a name the document does not hold is
/// then looked up in the installed template, so an asset a newer view added
/// resolves.
///
/// A link (`FileEntry::linked`) is read from the workspace's file store by
/// its hash; with that file missing the asset answers 404 naming it and the
/// document still opens.
pub fn serve_asset(
    doc: &Document,
    rel: &str,
    blobs: Option<&dyn BlobStore>,
) -> HostResult<(String, Vec<u8>)> {
    let full = format!("human/assets/{rel}");
    if let Some(bytes) = linked_asset(doc.clan(), &full, blobs)? {
        return Ok((content_type_for(rel).to_string(), bytes));
    }
    let bytes = doc
        .clan()
        .read_entry(&full)
        .or_else(|e| match doc.library_view() {
            Some(v) => v.template().read_entry(&full),
            None => Err(e),
        })
        .map_err(|_| HostError::not_found(format!("asset not found: {rel}")))?;
    Ok((content_type_for(rel).to_string(), bytes))
}

/// The bytes of `path` when the manifest lists it as a link; `None` when it
/// is not one.
fn linked_asset(
    clan: &clan_sdk::ClanFile,
    path: &str,
    blobs: Option<&dyn BlobStore>,
) -> HostResult<Option<Vec<u8>>> {
    let Some(f) = clan.manifest().file_by_path(path).filter(|f| f.linked) else {
        return Ok(None);
    };
    let sha = f.sha256.as_deref().unwrap_or_default();
    match blobs {
        Some(b) => crate::blobs::linked_bytes(b, path, sha).map(Some),
        None => Err(HostError::not_found(format!(
            "{path} is a link and this host holds no file store"
        ))),
    }
}

/// Refuse an asset path that could escape `human/assets/`. Checked before a
/// document is even looked at, so a hostile path is a 400 whatever is open.
pub fn check_asset_path(rel: &str) -> HostResult<()> {
    if rel.is_empty() || rel.contains("..") || rel.contains('\\') || rel.starts_with('/') {
        return Err(HostError::bad_request("invalid asset path"));
    }
    Ok(())
}

/// `GET /chain` — the decision chain as JSON (lazy fetch for the view).
pub fn chain_json(doc: &Document) -> HostResult<Value> {
    let yaml = doc
        .clan()
        .read_entry("agent/decision-chain.yaml")
        .map_err(|e| HostError::not_found(e.to_string()))?;
    let v: serde_yaml::Value =
        serde_yaml::from_slice(&yaml).map_err(|e| HostError::internal(e.to_string()))?;
    serde_json::to_value(&v).map_err(|e| HostError::internal(e.to_string()))
}

/// Compose a standalone document via the SDK (bindings resolved, assets
/// inlined, scripts stripped, brand chrome + optional provenance). Returns
/// `(html, filename_stem)`.
///
/// Composed from [`crate::view::served_archive`], so an export shows the view
/// the user saw — the installed app's when that is what the document is shown
/// with. Nothing is written.
pub fn compose_export(
    doc: &Document,
    provenance: bool,
    no_brand: bool,
) -> HostResult<(String, String)> {
    let title = doc.title().trim().to_string();
    let base: String = (if title.is_empty() { "document" } else { &title })
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '.' || c == '-' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let swapped;
    let served = match view::served_archive(doc)? {
        Cow::Borrowed(_) => doc.clan(),
        Cow::Owned(bytes) => {
            swapped = ClanFile::from_bytes(bytes)?;
            &swapped
        }
    };
    let html = export_html(
        served,
        &ExportOptions {
            brand: !no_brand,
            provenance,
        },
    )?;
    Ok((html, base))
}

/// An uploaded asset's bytes by the name a task gives it. Before 2026-10-01 an upload's name
/// was stored as the browser sent it, percent-encoded (`a%20b.pdf`, `query_param` did not
/// decode it), while a task names it as written (`a b.pdf`): the lookup missed and the agent
/// read nothing. Both spellings are tried, so files uploaded then are found without rewriting
/// their documents.
fn asset_bytes(
    doc: &Document,
    blobs: Option<&dyn BlobStore>,
    dir: &str,
    name: &str,
    suffix: &str,
) -> Option<Vec<u8>> {
    let clan = doc.clan();
    let read = |path: String| match linked_asset(clan, &path, blobs) {
        Ok(Some(bytes)) => Some(bytes),
        Ok(None) => clan.read_entry(&path).ok(),
        Err(_) => None,
    };
    read(format!("{dir}{name}{suffix}"))
        .or_else(|| read(format!("{dir}{}{suffix}", crate::routes::uri_encode(name))))
}

/// The words written down from a recording in this document, as the agents read them:
/// `{ok, name, text, about}` (features/brief-audio.clan). `text` is null while nothing is written
/// down. `about` is what was kept beside it: `{seconds, speakers, language, check}` from the
/// listener, and `by: "person"` once a person has written or checked the words. A name that is not a
/// recording is a `400`; one that is not in this document a `404`.
pub fn asset_text(doc: &Document, blobs: Option<&dyn BlobStore>, name: &str) -> HostResult<Value> {
    let name = super::edit::parse_asset_name(name)?;
    if !super::is_recording(&name) {
        return Err(HostError::bad_request(
            "not a recording: only .mp3, .wav and .m4a files are written down",
        ));
    }
    if recording_sha(doc, &name).is_none() {
        return Err(HostError::not_found(format!(
            "{name} is not in this document"
        )));
    }
    let side = |suffix: &str| asset_bytes(doc, blobs, "human/assets/.extracted/", &name, suffix);
    let text = side(".txt")
        .and_then(|b| String::from_utf8(b).ok())
        .filter(|t| !t.trim().is_empty());
    let about: Value = side(".about.json")
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or(Value::Null);
    Ok(serde_json::json!({ "ok": true, "name": name, "text": text, "about": about }))
}

/// The sha256 the manifest keeps for a file under `human/assets/`, whether its bytes are in the
/// archive or in the workspace's file store. `None`: the document has no such file.
pub fn recording_sha(doc: &Document, name: &str) -> Option<String> {
    let path = format!("human/assets/{name}");
    doc.clan()
        .manifest()
        .files
        .iter()
        .find(|f| f.path == path)
        .map(|f| f.sha256.clone().unwrap_or_default())
}

/// For each attachment carrying a `name`, read its cached extracted-text
/// sidecar and splice it in. Read at call time so the text never has to live
/// in the data layer or be re-extracted.
///
/// Two payload shapes carry attachments. An agent payload lists them at the
/// top level and reads the text as `extracted_text`. A `napkin.middleware/1`
/// task lists them under `input` and reads it as `text` (middleware-api §1);
/// an attachment there without it is recorded as unread and grounds nothing.
pub fn attach_extracted_text(doc: &Document, blobs: Option<&dyn BlobStore>, payload: &mut Value) {
    splice_text(doc, blobs, payload.get_mut("attachments"), "extracted_text");
    let under_input = payload
        .get_mut("input")
        .and_then(|i| i.get_mut("attachments"));
    splice_text(doc, blobs, under_input, "text");
    let under_input = payload
        .get_mut("input")
        .and_then(|i| i.get_mut("attachments"));
    splice_images(doc, blobs, under_input);
    let under_input = payload
        .get_mut("input")
        .and_then(|i| i.get_mut("attachments"));
    splice_documents(doc, blobs, under_input);
}

/// The most bytes one PDF `document` may carry, decoded: the model API's own limit.
pub const DOCUMENT_MAX_BYTES: usize = 32 * 1024 * 1024;

/// For each middleware attachment that is a PDF, send the file itself as `document:
/// {media_type, data}` beside its extracted text; for a `.docx` or `.pptx`, the pictures
/// inside it as `images: [...]` (at most 20). The middleware decides which to send on to
/// the model (reading.py): a deck, an image-heavy or scanned PDF is read page by page as a
/// person sees it; a text-heavy report keeps to its text. This replaces the page rendering
/// the TODO above asked of the host: the model reads the PDF's pages itself.
fn splice_documents(
    doc: &Document,
    blobs: Option<&dyn BlobStore>,
    attachments: Option<&mut Value>,
) {
    use base64::Engine as _;
    let b64 = |b: &[u8]| base64::engine::general_purpose::STANDARD.encode(b);
    let Some(atts) = attachments.and_then(|v| v.as_array_mut()) else {
        return;
    };
    for a in atts.iter_mut() {
        if a.get("document").is_some() || a.get("images").is_some() {
            continue;
        }
        let Some(name) = a.get("name").and_then(Value::as_str).map(str::to_string) else {
            continue;
        };
        let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
        if !matches!(ext.as_str(), "pdf" | "docx" | "pptx") {
            continue;
        }
        let Some(bytes) = asset_bytes(doc, blobs, "human/assets/", &name, "") else {
            continue;
        };
        let Some(obj) = a.as_object_mut() else {
            continue;
        };
        if ext == "pdf" {
            if bytes.len() <= DOCUMENT_MAX_BYTES {
                obj.insert(
                    "document".into(),
                    serde_json::json!({"media_type": "application/pdf", "data": b64(&bytes)}),
                );
            }
        } else {
            let pics = super::office::pictures(&ext, &bytes, 20, IMAGE_MAX_BYTES);
            if !pics.is_empty() {
                obj.insert(
                    "images".into(),
                    Value::Array(
                        pics.iter()
                            .map(|(mt, b)| serde_json::json!({"media_type": mt, "data": b64(b)}))
                            .collect(),
                    ),
                );
            }
        }
    }
}

/// The picture types a middleware task takes as `image` (middleware-api §10.1,
/// Contract 5 §1.6): the set both model wires accept.
pub const IMAGE_TYPES: &[&str] = &["image/png", "image/jpeg", "image/gif", "image/webp"];

/// The most bytes one `image` may carry, decoded (middleware-api §10.1).
pub const IMAGE_MAX_BYTES: usize = 5 * 1024 * 1024;

/// For each middleware attachment that is a picture and carries no text, send
/// its bytes as `image: {media_type, data}` (base64) — the middleware
/// transcribes it (Contract 5 §1.6). The type is the attachment's
/// `media_type`, else its extension's. A picture of another type, or over
/// [`IMAGE_MAX_BYTES`], is not sent: the attachment goes without text or image
/// and the middleware records it unread, rather than the whole task being
/// refused for one oversized file.
///
/// TODO(O6, Contract 5 §9): an image-only PDF — a scanned deck, no text layer —
/// arrives here with no `text` and is recorded unread. The contract gives its
/// page rendering to the host's extraction (`extract_text` on upload): render
/// each page to PNG there, cache the pages beside the `.extracted/` sidecar,
/// and send them here as `images: [...]` (at most 20 per call). It needs a PDF
/// rasteriser in the host (pdfium or mupdf bindings, native only), which this
/// build does not carry yet.
fn splice_images(doc: &Document, blobs: Option<&dyn BlobStore>, attachments: Option<&mut Value>) {
    use base64::Engine as _;
    let Some(atts) = attachments.and_then(|v| v.as_array_mut()) else {
        return;
    };
    for a in atts.iter_mut() {
        if a.get("text").and_then(Value::as_str).is_some() || a.get("image").is_some() {
            continue;
        }
        let Some(name) = a.get("name").and_then(Value::as_str).map(str::to_string) else {
            continue;
        };
        let media_type = a
            .get("media_type")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| content_type_for(&name).to_string());
        if !IMAGE_TYPES.contains(&media_type.as_str()) {
            continue;
        }
        let Some(bytes) = asset_bytes(doc, blobs, "human/assets/", &name, "") else {
            continue;
        };
        if bytes.len() > IMAGE_MAX_BYTES {
            continue;
        }
        if let Some(obj) = a.as_object_mut() {
            obj.insert(
                "image".into(),
                serde_json::json!({
                    "media_type": media_type,
                    "data": base64::engine::general_purpose::STANDARD.encode(&bytes),
                }),
            );
        }
    }
}

fn splice_text(
    doc: &Document,
    blobs: Option<&dyn BlobStore>,
    attachments: Option<&mut Value>,
    key: &str,
) {
    let Some(atts) = attachments.and_then(|v| v.as_array_mut()) else {
        return;
    };
    for a in atts.iter_mut() {
        let Some(name) = a.get("name").and_then(|v| v.as_str()).map(str::to_string) else {
            continue;
        };
        if let Some(text) = asset_bytes(doc, blobs, "human/assets/.extracted/", &name, ".txt")
            .and_then(|b| String::from_utf8(b).ok())
        {
            if let Some(obj) = a.as_object_mut() {
                obj.insert(key.into(), Value::String(text));
            }
        }
    }
}

/// The provenance bundle an agent needs to fill the boxes coherently: the
/// schema (what boxes exist), current data (the brief so far), the decision
/// chain (what's been decided + by whom), the agent context, and lineage.
///
/// It also says which document and which version it was read from — `id`, the
/// document's identity (`document_id`, stable across revisions), `revision`,
/// the manifest id of this revision, and `version`, the snapshot's — which is
/// what a middleware change must name to be applied, and carries the facts and findings members (empty
/// lists when the document has none) and the parsed `app/pipeline.yaml` (null
/// when it has none), which the middleware resolves tasks against. Every key
/// an existing agent reads is unchanged.
///
/// A spun-off document's `data.upstream` — its ancestors' data, frozen, often
/// larger than the document itself — is sent as a small index instead
/// ([`upstream_index`], `napkin.middleware/1` §1). The carried pins and
/// findings arrive in `facts` and `findings`, where they were merged.
///
/// A document the brief tasks run on that carries research also gets
/// `upstream_payload`: the research as the brief engine takes it
/// ([`upstream_payload`], `napkin.middleware/1` §1, §10.13).
pub fn clan_context_for_agent(doc: &Document) -> Value {
    let clan = doc.clan();
    let yaml_to_json = |p: &str| -> Value {
        clan.read_entry(p)
            .ok()
            .and_then(|b| serde_yaml::from_slice::<serde_yaml::Value>(&b).ok())
            .and_then(|y| serde_json::to_value(y).ok())
            .unwrap_or(Value::Null)
    };
    let schema: Value = clan
        .read_entry("agent/output-schema.json")
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or(Value::Null);
    let m = clan.manifest();
    let pipeline = yaml_to_json("app/pipeline.yaml");
    let mut raw_data = yaml_to_json("shared/data.yaml");
    crate::view::with_summary(clan, &mut raw_data);
    let production = production_upstream(&raw_data);
    let territories = territories_upstream(&raw_data);
    let carries = carries_upstream(doc.app_id());
    let carried = carries.then(|| carried_upstream(&raw_data)).flatten();
    let deck = m.app.as_ref().is_some_and(|a| a.app_id == DECK_MAKER_APP);
    let brief = if deck {
        brief_upstream(&raw_data)
    } else {
        None
    };
    let brand = if deck {
        brand_upstream(clan, &raw_data)
    } else {
        None
    };
    let research = if deck {
        research_upstream(&raw_data)
    } else {
        None
    };
    let brand_clan_ctx = carries.then(|| brand_clan(clan, &raw_data)).flatten();
    let mut context = serde_json::json!({
        "document_type": m.document_type,
        "app": m.app.as_ref().map(|a| serde_json::json!({ "name": a.name, "app_id": a.app_id, "version": a.version })),
        "schema": schema,
        "data": with_upstream_index(clan, raw_data),
        "decision_chain": yaml_to_json("agent/decision-chain.yaml"),
        "context": clan.read_entry_string("agent/context.md").unwrap_or_default(),
        "lineage": m.lineage.as_ref().map(|l| serde_json::json!({ "parent_id": l.parent_id, "delta": l.delta })),
        "id": clan.document_id(),
        "revision": m.id,
        "version": doc.version().as_str(),
        "facts": members::list_for_agent(clan, members::FACTS),
        "findings": members::list_for_agent(clan, members::FINDINGS),
        // What each fact was read from (publisher, title, link): an agent that
        // writes from the facts names where they came from.
        "sources": members::list_for_agent(clan, members::SOURCES),
        "edits": members::edits_map(clan),
        "pipeline": pipeline,
    });
    // A deck spun off from a Production project is sent that project whole
    // (its finals, assets and briefs; no picture bytes), beside the index:
    // the build reads it and cannot from the index (production-spinoff).
    if let Some(p) = production {
        context["production_upstream"] = p;
    }
    // A deck spun off from an Ideation board (or a Territories document made
    // before that tool was removed) is sent that document whole (its routes,
    // worlds, lines, checks, pictures by link), beside the index: its sent
    // routes are the deck's territories and the build cannot read them from
    // the index (territories-spinoff-out-deck).
    if let Some(t) = territories {
        context["territories_upstream"] = t;
    }
    // An Ideation document reads the brief and research it was
    // made from (the engine's input, and the exports): they travel whole
    // beside the index, or its run finds no brief (territories-live-walk).
    if let Some(c) = carried {
        context["carried_upstream"] = c;
    }
    // A Deck spun off a brief is sent that brief whole beside the index, as a
    // Production project is: the build reads the brief's fields and cannot
    // from the index (UAT round 4 L2: a deck from a locked brief built from an
    // empty brief, because the middleware only ever saw the index).
    if let Some(b) = brief {
        context["brief_upstream"] = b;
    }
    // A Deck wearing a Brand Clan is sent it whole beside the index, with its
    // logo files, as the brief is: the engine dresses the deck from it and
    // cannot from the index (acceptance A60: Start said the deck wore
    // Copperell Original, and the build wore the default look).
    if let Some(b) = brand {
        context["brand_upstream"] = b;
    }
    // A Deck carrying a Research document is sent its report and the
    // person's questions, cut from it, beside the index (deck-carry G3): the
    // answered questions become evidence and the report's confirm and
    // not-researched lists open questions. Its facts and findings arrive as
    // the members, as before.
    if let Some(r) = research {
        context["research_upstream"] = r;
    }
    // ... and the client's Brand Clan it holds, the look of its frames (Brand
    // Clan phase 2 (d), docs/contracts/brand-clan.md section 8). A kit stays
    // out of `carried_upstream`; this is the one it is attached to.
    if let Some(b) = brand_clan_ctx {
        context["brand_clan"] = b;
    }
    // A research started from a brief is told the brief's ask, and only
    // that: extract_ask proposes from it (features/spinoff-and-links.clan).
    if let Some(ask) = upstream_ask(clan, &context["pipeline"]) {
        context["upstream_ask"] = ask;
    }
    // The client the document belongs to (its manifest's), so a research
    // started from the client page knows whose it is (`napkin.middleware/1`
    // §1, `workspace_client`).
    if let Some(c) = m.client.as_ref() {
        context["workspace_client"] = json!({ "id": c.id, "name": c.name });
    }
    if runs_brief_tasks(doc, &context["pipeline"]) {
        if let Some(up) = upstream_payload(doc) {
            context["upstream_payload"] = up.payload;
            if !up.skipped.is_empty() {
                context["upstream_skipped"] = up
                    .skipped
                    .iter()
                    .map(|s| json!({ "what": s.what, "why": s.why }))
                    .collect();
            }
        }
    }
    context
}

/// The app id of Ideation documents (`make_ideation`, `docs/contracts/ideation.md`), which carry the brief and
/// research they were made from, and wear the client's Brand Clan.
pub const IDEATION_APP: &str = "ie.napkin.ideation";

/// The apps whose documents are sent the brief and research they carry whole (`carried_upstream`) and the Brand
/// Clan they hold (`brand_clan`): Ideation (Territories was one too until it was removed, features/territories-removal.clan).
pub const CARRIES_UPSTREAM_APPS: &[&str] = &[IDEATION_APP];

/// Whether a document of `app_id` is one of [`CARRIES_UPSTREAM_APPS`].
fn carries_upstream(app_id: Option<&str>) -> bool {
    app_id.is_some_and(|id| CARRIES_UPSTREAM_APPS.contains(&id))
}

/// `{<id>: frozen copy}` of every entry of `data.upstream` that is a brief or
/// research (not a kit, not a Production project): what an Ideation
/// document's engine reads. `None` when the document carries none.
fn carried_upstream(data: &Value) -> Option<Value> {
    let up = data.get(UPSTREAM_KEY)?.as_object()?;
    let carried: serde_json::Map<String, Value> = up
        .iter()
        .filter(|(_, v)| v.is_object() && !is_kit(v) && !is_production(v))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    (!carried.is_empty()).then(|| Value::Object(carried))
}

/// Deck Maker's app id: its documents are sent the brief they carry ([`brief_upstream`]).
pub const DECK_MAKER_APP: &str = "ie.napkin.deck-maker";

/// The fields a Brief Maker's data holds (the deck engine's `inputs.CLAN_FIELDS`
/// values): an upstream copy with any of them is a brief.
const BRIEF_KEYS: &[&str] = &[
    "objectives",
    "audience",
    "single_minded_proposition",
    "reasons_to_believe",
    "desired_response",
    "tone_and_world",
    "mandatories",
    "background",
    "insight",
    "competitor_context",
    "budget_and_scope",
];

/// `{id, data}` of the first entry of `data.upstream` that is a brief (a
/// Brief Maker's data: never a Production project or a kit), whole, for a
/// Deck's build. `None` when the document carries none.
///
/// What the brief had carried itself (its research, and any other document
/// the spin-off hoisted beside it; never a Production project, which travels
/// as `production_upstream`, nor a kit) goes back under the brief's own
/// `upstream`, as [`production_upstream`] does for a project: a Confidential
/// mark the brief's chain holds on its research names that document, and the
/// deck's marks check must find it there (5-tool run, 2026-11-26: every deck
/// from a brief with marked research was refused, "names a document this deck
/// does not hold").
fn brief_upstream(data: &Value) -> Option<Value> {
    let up = data.get(UPSTREAM_KEY)?.as_object()?;
    let (id, copy) = up.iter().find(|(_, copy)| {
        copy.as_object()
            .is_some_and(|o| BRIEF_KEYS.iter().any(|k| o.contains_key(*k)))
            && !is_production(copy)
            && !is_kit(copy)
    })?;
    let mut whole = copy.clone();
    let carried: serde_json::Map<String, Value> = up
        .iter()
        .filter(|(k, v)| *k != id && v.is_object() && !is_production(v) && !is_kit(v))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    if !carried.is_empty() {
        whole[UPSTREAM_KEY] = Value::Object(carried);
    }
    Some(json!({ "id": id, "data": whole }))
}

/// The most logo bytes a Brand Clan carries to the deck engine in one
/// context (base64 adds a third): its logos are small pictures.
const BRAND_LOGOS_MAX: usize = 4 * 1024 * 1024;
const BRAND_EXAMPLES_MAX: usize = 24 * 1024 * 1024;

/// `{id, version, data, logos, examples}` of the Brand Clan the document wears (its
/// `lineage.attached[]` entry of app `ie.napkin.brand`, and the frozen copy
/// at `data.upstream.<id>`), for a Deck's build. `logos` maps each logo
/// file the host copied in on attach or Update
/// (`human/assets/brand/<id>/<file>`, [`crate::library::brand_logo_entry`])
/// to its bytes in base64. `None` when the document wears no Brand Clan.
fn brand_upstream(clan: &ClanFile, data: &Value) -> Option<Value> {
    use base64::Engine as _;
    let att = clan
        .manifest()
        .attached()
        .iter()
        .find(|a| a.app_id == crate::library::BRAND_APP_ID)?;
    let id = att.carried.document_id.as_str();
    let copy = data.get(UPSTREAM_KEY)?.get(id)?;
    if !copy.is_object() {
        return None;
    }
    let mut logos = serde_json::Map::new();
    let mut examples = serde_json::Map::new();
    let logos_assets = copy
        .get("visual")
        .and_then(|v| v.get("logos"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut logo_total = 0usize;
    for l in logos_assets {
        let Some(asset) = l.get("asset").and_then(Value::as_str) else {
            continue;
        };
        let entry = crate::library::brand_logo_entry(id, asset);
        let Ok(bytes) = clan.read_entry(&entry) else {
            continue;
        };
        logo_total += bytes.len();
        if logo_total > BRAND_LOGOS_MAX {
            break;
        }
        logos.insert(
            entry,
            Value::from(base64::engine::general_purpose::STANDARD.encode(&bytes)),
        );
    }
    let example_assets = copy
        .get("imagery")
        .and_then(|v| v.get("examples"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut example_total = 0usize;
    for item in example_assets {
        let Some(asset) = item.get("asset").and_then(Value::as_str) else {
            continue;
        };
        let entry = crate::library::brand_logo_entry(id, asset);
        let Ok(bytes) = clan.read_entry(&entry) else {
            continue;
        };
        example_total += bytes.len();
        if example_total > BRAND_EXAMPLES_MAX {
            break;
        }
        examples.insert(
            entry,
            Value::from(base64::engine::general_purpose::STANDARD.encode(&bytes)),
        );
    }
    Some(
        json!({ "id": id, "version": att.version, "data": copy, "logos": logos, "examples": examples }),
    )
}

/// The task a Deck's attached files travel with ([`attach_deck_documents`]):
/// the one that reads `inputs.documents` (middleware-api §12).
pub const DECK_BUILD_TASK: &str = "build_deck";
/// The most bytes one attached file sends to a Deck's build, and all of them
/// together (base64 adds a third). With a Brand Clan's 4 + 24 MB of logos and
/// examples, the worst case stays under the middleware's 64 MiB body.
pub const DECK_DOC_MAX_BYTES: usize = 10 * 1024 * 1024;
pub const DECK_DOCS_MAX_BYTES: usize = 16 * 1024 * 1024;
/// The most attached files one build reads (the engine takes no more).
pub const DECK_DOCS_MAX: usize = 20;
/// The most characters of a file's host-extracted text sent in place of an
/// oversized file (the deck engine's own cap on a document's text).
const DECK_DOC_TEXT_MAX: usize = 120_000;

/// For a Deck Maker document's `build_deck` request, put the files the person
/// attached (`inputs.documents`) beside the context as `attached_documents`,
/// so the engine reads a PDF, Word, PowerPoint, spreadsheet, email or picture
/// as a source. Each entry is one of:
///
/// - `{name, data}`: the file's bytes in base64, as uploaded (`human/assets/<name>`);
/// - `{name, text, why}`: a file over the size caps whose text the host
///   extracted on upload (`human/assets/.extracted/<name>.txt`): its words only;
/// - `{name, skipped}`: not sent, with the reason a person reads.
///
/// An entry whose words the page kept (`text`, package 58) goes as the page
/// sent it and is not listed. Only this task gets the bytes: a poll
/// (`job_status`) or any other task does not, nor any other app.
pub fn attach_deck_documents(
    doc: &Document,
    blobs: Option<&dyn BlobStore>,
    payload: &Value,
    context: &mut Value,
) {
    let deck = doc.app_id() == Some(DECK_MAKER_APP);
    if !deck || payload.get("task").and_then(Value::as_str) != Some(DECK_BUILD_TASK) {
        return;
    }
    if let Some(list) = deck_documents(doc, blobs) {
        context["attached_documents"] = list;
    }
}

/// The `attached_documents` list of [`attach_deck_documents`]; `None` when no
/// attached file needs its bytes sent.
fn deck_documents(doc: &Document, blobs: Option<&dyn BlobStore>) -> Option<Value> {
    use base64::Engine as _;
    let data = data_json(doc);
    let entries = data
        .get("inputs")
        .and_then(|i| i.get("documents"))
        .and_then(Value::as_array)?;
    let mut out = Vec::new();
    let mut seen = BTreeSet::new();
    let mut total = 0usize;
    for e in entries {
        let (name, kept) = match e {
            Value::String(s) => (s.trim().to_string(), false),
            Value::Object(o) => (
                o.get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string(),
                o.get("text")
                    .and_then(Value::as_str)
                    .is_some_and(|t| !t.trim().is_empty()),
            ),
            _ => continue,
        };
        if name.is_empty() || kept || !seen.insert(name.clone()) {
            continue;
        }
        if out.len() >= DECK_DOCS_MAX {
            out.push(json!({ "name": name, "skipped": format!("a deck reads at most {DECK_DOCS_MAX} attached files") }));
            continue;
        }
        let Some(bytes) = asset_bytes(doc, blobs, "human/assets/", &name, "") else {
            out.push(json!({ "name": name, "skipped": "the file is not in this document any more: attach it again" }));
            continue;
        };
        let mb = |n: usize| n / (1024 * 1024);
        let over = if bytes.len() > DECK_DOC_MAX_BYTES {
            Some(format!("it is over {} MB", mb(DECK_DOC_MAX_BYTES)))
        } else if total + bytes.len() > DECK_DOCS_MAX_BYTES {
            Some(format!(
                "the attached files together are over {} MB",
                mb(DECK_DOCS_MAX_BYTES)
            ))
        } else {
            None
        };
        match over {
            None => {
                total += bytes.len();
                out.push(json!({
                    "name": name,
                    "data": base64::engine::general_purpose::STANDARD.encode(&bytes),
                }));
            }
            Some(why) => {
                let text = asset_bytes(doc, blobs, "human/assets/.extracted/", &name, ".txt")
                    .map(|b| String::from_utf8_lossy(&b).into_owned())
                    .filter(|t| !t.trim().is_empty() && t.chars().count() <= DECK_DOC_TEXT_MAX);
                out.push(match text {
                    Some(t) => json!({ "name": name, "text": t, "why": format!("{why}, so only its words are read") }),
                    None => json!({ "name": name, "skipped": format!("{why}: attach a smaller copy, or paste what matters into the prompt") }),
                });
            }
        }
    }
    (!out.is_empty()).then_some(Value::Array(out))
}

/// `{document_id, version, title, data}` of the Brand Clan a document holds:
/// its first `lineage.attached` record of [`crate::library::BRAND_APP_ID`] (attached here, or
/// carried down by a spin-off) whose frozen copy is in `data.upstream`.
/// `None` when it holds none.
fn brand_clan(clan: &ClanFile, data: &Value) -> Option<Value> {
    let up = data.get(UPSTREAM_KEY)?.as_object()?;
    clan.manifest()
        .attached()
        .iter()
        .filter(|a| a.app_id == crate::library::BRAND_APP_ID)
        .find_map(|a| {
            let copy = up.get(&a.carried.document_id).filter(|v| v.is_object())?;
            Some(serde_json::json!({
                "document_id": a.carried.document_id,
                "version": a.version,
                "title": a.title,
                "data": copy,
            }))
        })
}

/// The app id a Production project's data carries (`app`, production-tool/contracts/document.schema.json).
pub const PRODUCTION_TOOL_APP: &str = "production-tool";

/// `{id, data}` of the first entry of `data.upstream` that is a Production
/// project (its `app` is [`PRODUCTION_TOOL_APP`]): the project whole, for the
/// Deck's build. `None` when the document carries no such project.
///
/// The project is sent as the document it was (owner, 2026-11-23: a spin-off
/// carries everything but the heavy media): what it had carried itself, its
/// brief and its research whole, which the spin-off hoisted beside it, goes
/// back under its own `upstream`, so the Deck reads the full brief there and
/// not the spine the Brief node keeps. A kit (a Brand Clan, a Style Pack) is
/// the Deck's own attachment, never the project's, and stays out.
fn production_upstream(data: &Value) -> Option<Value> {
    let up = data.get(UPSTREAM_KEY)?.as_object()?;
    let (id, copy) = up.iter().find(|(_, copy)| is_production(copy))?;
    let mut whole = copy.clone();
    let carried: serde_json::Map<String, Value> = up
        .iter()
        .filter(|(k, v)| *k != id && v.is_object() && !is_production(v) && !is_kit(v))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    if !carried.is_empty() {
        whole[UPSTREAM_KEY] = Value::Object(carried);
    }
    Some(json!({ "id": id, "data": whole }))
}

/// `{id, data}` of the first entry of `data.upstream` that is a document of
/// Territories' shape (routes, the greenlit list and the crew: an Ideation
/// board, `docs/contracts/ideation.md`, or a Territories document made before
/// that tool was removed): the document whole, for the
/// Deck's build. The brief and research it was made from sit beside it in
/// `data.upstream` (the spin-off hoisted them), where the index lists them; they
/// are not repeated here. `None` when the document carries no such entry.
fn territories_upstream(data: &Value) -> Option<Value> {
    let up = data.get(UPSTREAM_KEY)?.as_object()?;
    let (id, copy) = up.iter().find(|(_, copy)| is_territories(copy))?;
    Some(json!({ "id": id, "data": copy }))
}

/// `{id, data: {report?, asks?}}` of the first entry of `data.upstream` that
/// is a Research document (it holds `campaign`; never a brief, a kit, a
/// Production project or a Territories document), cut to its report and the
/// person's questions, for a Deck's build (deck-carry G3). `None` when the
/// document carries none, or one with neither.
fn research_upstream(data: &Value) -> Option<Value> {
    let up = data.get(UPSTREAM_KEY)?.as_object()?;
    up.iter().find_map(|(id, copy)| {
        if !copy.get("campaign").is_some_and(Value::is_object)
            || is_kit(copy)
            || is_production(copy)
            || is_territories(copy)
        {
            return None;
        }
        let mut cut = serde_json::Map::new();
        for k in ["report", "asks"] {
            if let Some(v) = copy.get(k).filter(|v| v.is_object()) {
                cut.insert(k.to_string(), v.clone());
            }
        }
        (!cut.is_empty()).then(|| json!({ "id": id, "data": Value::Object(cut) }))
    })
}

fn is_territories(copy: &Value) -> bool {
    ["territories", "greenlit", "crew"]
        .iter()
        .all(|k| copy.get(k).is_some_and(Value::is_array))
}

fn is_production(copy: &Value) -> bool {
    copy.get("app").and_then(Value::as_str) == Some(PRODUCTION_TOOL_APP)
}

/// A frozen kit holds `kit.version` (the engine tells it the same way).
fn is_kit(copy: &Value) -> bool {
    copy.get("kit")
        .is_some_and(|k| k.is_object() && k.get("version").is_some())
}

/// The middleware tasks that read `clan.upstream_payload`.
pub const BRIEF_TASKS: &[&str] = &["draft_brief", "regenerate_field"];

/// Brief Maker's app id: its documents run the brief tasks whether or not
/// they carry a pipeline (the middleware's built-in map, §1).
pub const BRIEF_APP: &str = "ie.napkin.brief-maker";

/// The paths of a brief's ask that a research may be told: the client, who
/// it is for, the background and the objectives. Nothing the brief's agents
/// drafted (insight, proposition, reasons to believe) — research must not
/// echo the brief's guesses back as findings.
pub const BRIEF_ASK_PATHS: &[&str] = &[
    "project_name",
    "client",
    "audience",
    "background",
    "objectives.commercial",
    "objectives.behavioural",
    "objectives.attitudinal",
];

/// For a document whose pipeline declares `extract_ask`, the ask of the brief
/// it carries (`napkin.middleware/1` §1, `upstream_ask`): the direct parent
/// when it is a brief, else the first carried brief in key order. A frozen
/// copy is a brief when it holds no `campaign` and at least one ask path. Each
/// value is the field's text, or its `value` when the brief holds it as an
/// envelope; an empty one is left out. `None` when nothing is carried.
pub fn upstream_ask(clan: &ClanFile, pipeline: &Value) -> Option<Value> {
    let reads_ask = pipeline
        .get("tasks")
        .and_then(Value::as_object)
        .is_some_and(|t| t.contains_key("extract_ask"));
    if !reads_ask {
        return None;
    }
    let data: Value = clan
        .read_entry("shared/data.yaml")
        .ok()
        .and_then(|b| serde_yaml::from_slice::<serde_yaml::Value>(&b).ok())
        .and_then(|y| serde_json::to_value(y).ok())?;
    let up = data.get(UPSTREAM_KEY)?.as_object()?;
    let text = |v: &Value| -> Option<String> {
        let s = v
            .as_str()
            .or_else(|| v.get("value").and_then(Value::as_str))?;
        let s = s.trim();
        (!s.is_empty()).then(|| s.to_string())
    };
    let fields_of = |copy: &Value| -> serde_json::Map<String, Value> {
        let mut out = serde_json::Map::new();
        if copy.get("campaign").is_some() {
            return out;
        }
        for path in BRIEF_ASK_PATHS {
            let v = path.split('.').try_fold(copy, |v, k| v.get(k));
            if let Some(t) = v.and_then(text) {
                out.insert(path.to_string(), Value::String(t));
            }
        }
        out
    };
    let direct = clan.manifest().carried().map(|c| c.document_id.clone());
    let mut ids: Vec<&String> = up.keys().collect();
    ids.sort_by_key(|id| (Some(id.as_str()) != direct.as_deref(), id.as_str()));
    ids.into_iter().find_map(|id| {
        let fields = fields_of(&up[id]);
        (!fields.is_empty()).then(|| {
            json!({
                "document_id": id,
                "direct": Some(id.as_str()) == direct.as_deref(),
                "fields": fields,
            })
        })
    })
}

/// Whether the brief tasks run on `doc`: its pipeline declares one, or it is
/// a Brief Maker document.
fn runs_brief_tasks(doc: &Document, pipeline: &Value) -> bool {
    let declared = pipeline
        .get("tasks")
        .and_then(Value::as_object)
        .is_some_and(|t| BRIEF_TASKS.iter().any(|k| t.contains_key(*k)));
    declared || doc.app_id() == Some(BRIEF_APP)
}

/// The people the host can name until accounts exist (clan-extract.md
/// §3.1.2, OD9, P3): the local user, and the two people of the example
/// research. `(actor, name, role)`. An actor it does not name reads "a person
/// on the team"; a raw id is never printed.
pub const DUMMY_ACCOUNT: &[(&str, &str, &str)] = &[
    ("human:local", "Alex Doe", "planner"),
    ("human:u_aoife", "Aoife", "planner"),
    ("human:u_ciaran", "Ciarán", "planner"),
];

/// The names the extract is given: the dummy account's.
pub fn account_people() -> extract::Context {
    let mut ctx = extract::Context::default();
    for (actor, name, role) in DUMMY_ACCOUNT {
        ctx.people.insert(
            actor.to_string(),
            extract::Person {
                name: name.to_string(),
                role: Some(role.to_string()),
                erased: false,
            },
        );
    }
    ctx
}

/// The research `doc` carries, as the brief engine's `upstream` input: the
/// extract's `upstream` printer (clan-extract.md §1.1, §11.2) over the
/// document's own bytes, with the account's names. `None` when it carries no
/// research. Built at the call, sent and thrown away: never stored, logged or
/// cached (§1.2).
pub fn upstream_payload(doc: &Document) -> Option<extract::Upstream> {
    extract::upstream(doc.clan(), &account_people())
}

/// `data` with its `upstream` replaced by [`upstream_index`]; unchanged when
/// it carries none.
fn with_upstream_index(clan: &ClanFile, mut data: Value) -> Value {
    if let Some(up) = data.get(UPSTREAM_KEY).filter(|v| v.is_object()) {
        let index = upstream_index(clan, up);
        data[UPSTREAM_KEY] = index;
    }
    data
}

/// What a middleware task is told of each ancestor a document carries
/// (`napkin.middleware/1` §1): whether it is the direct parent, the frozen
/// copy's top-level keys, and its contests still open — `open` in the copy
/// and not resolved in this chain (Contract 4 §7.2, item 1) — each with the
/// fact id of every value.
pub fn upstream_index(clan: &ClanFile, upstream: &Value) -> Value {
    let chain = chain_of(clan);
    let direct = clan.manifest().carried().map(|c| c.document_id.as_str());
    let mut out = serde_json::Map::new();
    for (id, copy) in upstream.as_object().into_iter().flatten() {
        let keys: Vec<&String> = copy
            .as_object()
            .map(|o| o.keys().collect())
            .unwrap_or_default();
        let open: Vec<Value> = contests(copy)
            .filter(|c| c.get("status").and_then(Value::as_str) == Some("open"))
            .filter(|c| !resolved_in(&chain, id, str_of(c, "id").unwrap_or_default()))
            .map(|c| {
                let fact_ids: Vec<&str> = c
                    .get("values")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(|v| str_of(v, "fact_id"))
                    .collect();
                json!({ "id": c.get("id"), "key": c.get("key"), "fact_ids": fact_ids })
            })
            .collect();
        out.insert(
            id.clone(),
            json!({ "direct": direct == Some(id.as_str()), "keys": keys, "open_contests": open }),
        );
    }
    Value::Object(out)
}

/// `GET /upstream` — what changed in each ancestor since this document was
/// spun off (Contract 4 §8.1, item 6). `parent` finds an ancestor by
/// document id, as the store holds it for whoever asks, or `None`.
///
/// One entry per key of `data.upstream`, the direct parent first. Only the
/// direct parent is compared: `lineage.carried` records it, and a hoisted
/// ancestor's record is its own child's. The parent is `current` when each
/// carried hash is the hash of its entry now — absent on both sides is equal
/// — else `changed`, with its pins, findings and contests set against this
/// document's copies. A backref this document wrote changes only the
/// parent's chain, so it never makes it `changed`.
pub fn upstream_status(doc: &Document, parent: impl Fn(&str) -> Option<Document>) -> Value {
    let clan = doc.clan();
    let here = clan.document_id();
    let carried = clan.manifest().carried();
    let attached = clan.manifest().attached();
    if carried.is_none() && attached.is_empty() {
        return json!({ "document_id": here, "carried": null, "upstream": [] });
    }
    let data = data_raw(doc);
    let mut ids = upstream_ids_in(clan, &data);
    let direct_id = carried.map(|c| c.document_id.as_str());
    let linked = |id: &str| attached.iter().find(|a| a.carried.document_id == id);
    // Direct first, then what is linked; the rest keep key order.
    ids.sort_by_key(|id| {
        if Some(id.as_str()) == direct_id {
            0
        } else if linked(id).is_some() {
            1
        } else {
            2
        }
    });

    let upstream: Vec<Value> = ids
        .iter()
        .map(|id| {
            let direct = Some(id.as_str()) == direct_id;
            let link = (!direct).then(|| linked(id)).flatten();
            let how = if direct {
                "made_from"
            } else if link.is_some() {
                "linked"
            } else {
                "carried"
            };
            let Some(p) = parent(id) else {
                let mut out = json!({ "document_id": id, "direct": direct, "in_store": false, "status": "unknown", "how": how });
                if let Some(a) = link {
                    out["title"] = json!(a.title);
                    out["app_id"] = json!(a.app_id);
                    out["taken"] = json!(a.taken);
                }
                return out;
            };
            let pm = p.clan().manifest();
            let app_id = pm.app.as_ref().map(|a| a.app_id.clone());
            // where the shell opens it (`POST /open {path}`): the store's own id for it
            let path = p.id().to_string();
            let mut entry = match (direct, link) {
                (true, _) => compare(doc, &data, carried.expect("direct"), &p),
                (false, Some(a)) => {
                    let mut e = compare(doc, &data, &a.carried, &p);
                    e["direct"] = false.into();
                    e["taken"] = json!(a.taken);
                    e["kit_version"] = json!(a.version);
                    e["linked_at"] = json!(a.at);
                    e["holds"] = holds(doc, &p);
                    e
                }
                // An ancestor further up (the research behind a brief) is not compared, but its
                // own state is still told: locked by its own approve, and its version.
                (false, None) => json!({
                    "document_id": id, "direct": false, "in_store": true, "status": "not_compared",
                    "version": p.version().as_str(),
                    "locked": review::lock_of(&chain_of(p.clan()), p.clan().document_id()).is_some(),
                    "lock_number": lock_number(&chain_of(p.clan()), p.clan().document_id()),
                }),
            };
            entry["title"] = pm.title.clone().into();
            entry["app_id"] = json!(app_id);
            entry["path"] = path.into();
            entry["how"] = how.into();
            if let Some(noun) = pm
                .app
                .as_ref()
                .and_then(|a| a.home.as_ref())
                .and_then(|h| h.noun.first())
            {
                entry["noun"] = noun.clone().into();
            }
            entry
        })
        .collect();
    json!({ "document_id": here, "carried": carried, "upstream": upstream })
}

/// Every ancestor [`upstream_status`] reports on for `doc`, before it orders
/// them: the keys of `data.upstream`, then what it was made from and what is
/// linked into it.
pub fn upstream_ids_of(doc: &Document) -> Vec<String> {
    upstream_ids_in(doc.clan(), &data_raw(doc))
}

fn upstream_ids_in(clan: &ClanFile, data: &Value) -> Vec<String> {
    let m = clan.manifest();
    let mut ids: Vec<String> = data
        .get(UPSTREAM_KEY)
        .and_then(Value::as_object)
        .map(|o| o.keys().cloned().collect())
        .unwrap_or_default();
    for id in m
        .carried()
        .map(|c| c.document_id.clone())
        .into_iter()
        .chain(m.attached().iter().map(|a| a.carried.document_id.clone()))
    {
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    ids
}

/// How many of a linked document's facts and findings `doc` holds now: what
/// the link brought in (merged by id), for a view to say so
/// (features/brief-link-redraft.clan).
fn holds(doc: &Document, p: &Document) -> Value {
    let count = |m: members::Member| {
        let ours = by_id(doc.clan(), m);
        by_id(p.clan(), m)
            .keys()
            .filter(|id| ours.contains_key(*id))
            .count()
    };
    json!({ "facts": count(FACTS), "findings": count(FINDINGS) })
}

/// The direct parent `p` now, against what `doc` carried from it.
fn compare(doc: &Document, data: &Value, carried: &clan_sdk::Carried, p: &Document) -> Value {
    let pc = p.clan();
    let now = |path: &str| pc.read_entry(path).ok().map(|b| sha256_prefixed(&b));
    let differs = |was: Option<&String>, path: &str| was.cloned() != now(path);
    let changed = json!({
        "data": differs(Some(&carried.data_sha256), "shared/data.yaml"),
        "facts": differs(carried.facts_sha256.as_ref(), FACTS.path),
        "findings": differs(carried.findings_sha256.as_ref(), FINDINGS.path),
        "sources": differs(carried.sources_sha256.as_ref(), SOURCES.path),
    });
    let is_changed = changed.as_object().unwrap().values().any(|v| v == true);
    let parent_chain = chain_of(pc);
    // A backref (another document saying it used or linked this one) is not news about the parent
    // itself, so it is not counted (features/portals-update-feedback.clan).
    let decisions_since = carried.last_decision.as_deref().and_then(|last| {
        let at = parent_chain
            .decisions
            .iter()
            .position(|d| d.id.as_deref() == Some(last))?;
        Some(
            parent_chain.decisions[..at]
                .iter()
                .filter(|d| d.kind.as_deref() != Some("backref"))
                .count(),
        )
    });
    let (pins, findings, contests) = if is_changed {
        (
            pin_changes(doc, p),
            finding_changes(doc, p),
            contest_changes(doc, data, carried, p),
        )
    } else {
        (Vec::new(), Vec::new(), Vec::new())
    };
    json!({
        "document_id": carried.document_id, "direct": true, "in_store": true,
        "version": p.version().as_str(),
        "locked": review::lock_of(&parent_chain, pc.document_id()).is_some(),
        "lock_number": lock_number(&parent_chain, pc.document_id()),
        "status": if is_changed { "changed" } else { "current" },
        "changed": changed,
        "decisions_since": decisions_since,
        "pins": pins, "findings": findings, "contests": contests,
    })
}

/// The version a person would say for a locked document: how many times it has been approved (the Brief's own "v1"), at least 1 while it
/// is locked, `null` when it is not. `version` on an entry is the content hash, which is no number a person can read.
fn lock_number(chain: &DecisionChain, doc_id: &str) -> Value {
    if review::lock_of(chain, doc_id).is_none() {
        return Value::Null;
    }
    let n = chain
        .decisions
        .iter()
        .filter(|d| d.kind.as_deref() == Some("approve") && d.targets.iter().any(|t| t == doc_id))
        .count();
    json!(n.max(1))
}

/// A member's entries by id, sorted — the order every `/upstream` list keeps.
fn by_id(clan: &ClanFile, m: members::Member) -> BTreeMap<String, Value> {
    let Value::Array(items) = members::list_for_agent(clan, m) else {
        return BTreeMap::new();
    };
    items
        .into_iter()
        .filter_map(|v| Some((str_of(&v, "id")?.to_string(), v)))
        .collect()
}

/// The parent's pins against this document's: `added`, `replaced` or
/// `changed`. A pin only this document holds is its own, and not listed.
fn pin_changes(doc: &Document, p: &Document) -> Vec<Value> {
    let ours = by_id(doc.clan(), FACTS);
    let mut out = Vec::new();
    for (id, theirs) in by_id(p.clan(), FACTS) {
        let label = decisions::fact_label(&theirs);
        let set = |v: &Value, k: &str| v.get(k).filter(|x| !x.is_null()).cloned();
        let change = match ours.get(&id) {
            None => Some("added"),
            Some(o) if set(&theirs, "replaced_by").is_some() && set(o, "replaced_by").is_none() => {
                Some("replaced")
            }
            Some(o)
                if ["value", "unit", "as_of", "status"]
                    .iter()
                    .any(|k| set(&theirs, k) != set(o, k)) =>
            {
                Some("changed")
            }
            Some(_) => None,
        };
        let Some(change) = change else { continue };
        let mut entry = json!({ "id": id, "change": change, "label": label });
        if change == "replaced" {
            let by = &theirs["replaced_by"];
            entry["replaced_by"] = by.get("fact_id").unwrap_or(by).clone();
        }
        out.push(entry);
    }
    out
}

/// The parent's findings against this document's copies: `added`,
/// `verified` (there, and still proposed here) or `rejected` (there, and not
/// here), each with the fields here that cite it.
fn finding_changes(doc: &Document, p: &Document) -> Vec<Value> {
    let ours = by_id(doc.clan(), FINDINGS);
    let status = |f: &Value| str_of(f, "status").unwrap_or_default().to_string();
    let mut listed: Vec<(String, &str, Value)> = Vec::new();
    for (id, theirs) in by_id(p.clan(), FINDINGS) {
        let change = match ours.get(&id) {
            None => "added",
            Some(o) if status(&theirs) == "verified" && status(o) == "proposed" => "verified",
            Some(o) if status(&theirs) == "rejected" && status(o) != "rejected" => "rejected",
            Some(_) => continue,
        };
        listed.push((id, change, theirs));
    }
    let wanted: BTreeSet<String> = listed.iter().map(|(id, _, _)| id.clone()).collect();
    let citing = if wanted.is_empty() {
        BTreeMap::new()
    } else {
        decisions::fields_citing(doc, &wanted)
    };
    listed
        .into_iter()
        .map(|(id, change, theirs)| {
            let cited_by: Vec<&String> = citing.get(&id).into_iter().flatten().collect();
            let mut entry = json!({
                "id": id, "change": change,
                "statement": theirs.get("statement").cloned().unwrap_or(Value::Null),
                "cited_by": cited_by,
            });
            if change == "rejected" {
                entry["reason"] = theirs
                    .pointer("/rejection/reason")
                    .cloned()
                    .unwrap_or(Value::Null);
            }
            entry
        })
        .collect()
}

/// The parent's contests now against the ones frozen in this document's copy
/// of it: `opened` there since, or `resolved` there since it was carried open.
fn contest_changes(
    doc: &Document,
    data: &Value,
    carried: &clan_sdk::Carried,
    p: &Document,
) -> Vec<Value> {
    let up = &carried.document_id;
    let frozen = data
        .get(UPSTREAM_KEY)
        .and_then(|u| u.get(up))
        .cloned()
        .unwrap_or(Value::Null);
    let was: BTreeMap<&str, &Value> = contests(&frozen)
        .filter_map(|c| Some((str_of(c, "id")?, c)))
        .collect();
    let parent_data = data_raw(p);
    let now: BTreeMap<&str, &Value> = contests(&parent_data)
        .filter_map(|c| Some((str_of(c, "id")?, c)))
        .collect();
    let chain = chain_of(doc.clan());
    let mut out = Vec::new();
    for (id, c) in now {
        let status = str_of(c, "status");
        let before = was.get(id).and_then(|f| str_of(f, "status"));
        let entry = match (before, status) {
            (None, Some("open")) => json!({ "id": id, "change": "opened", "key": c.get("key") }),
            (Some("open"), Some("resolved")) => json!({
                "id": id, "change": "resolved", "key": c.get("key"), "chosen": c.get("chosen"),
                "resolved_here": resolved_in(&chain, up, id),
            }),
            _ => continue,
        };
        out.push(entry);
    }
    out
}

/// A `resolve` in `chain`, not superseded, names the contest `ct` of
/// ancestor `up`: how a carried contest is settled (Contract 4 §7.2).
fn resolved_in(chain: &DecisionChain, up: &str, ct: &str) -> bool {
    let address = format!("{up}#selection.contested[{ct}]");
    chain.decisions.iter().any(|d| {
        d.kind.as_deref() == Some("resolve")
            && d.superseded_by.is_none()
            && d.targets.contains(&address)
    })
}

fn contests(data: &Value) -> impl Iterator<Item = &Value> {
    data.pointer("/selection/contested")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
}

fn str_of<'v>(v: &'v Value, key: &str) -> Option<&'v str> {
    v.get(key).and_then(Value::as_str)
}

fn chain_of(clan: &ClanFile) -> DecisionChain {
    clan.read_entry("agent/decision-chain.yaml")
        .ok()
        .and_then(|b| DecisionChain::from_yaml(&b).ok())
        .unwrap_or_default()
}

/// Build the `window.__CLAN__` context object the template/view reads:
/// `{ data, manifest, assets }`. The decision chain is intentionally omitted
/// here (it can be large) — the view fetches it lazily via `clan://chain`.
fn build_clan_context(doc: &Document, data: &serde_yaml::Value) -> Value {
    let clan = doc.clan();
    let data_json: Value = serde_json::to_value(data).unwrap_or(Value::Null);
    let m = clan.manifest();

    // Map every human/assets/<rel> entry to a relative URL the iframe resolves
    // against its own clan:// origin — the document's, then any a library
    // view adds (the same order `serve_asset` resolves them in).
    let mut assets = serde_json::Map::new();
    let library_files = doc
        .library_view()
        .map(|v| v.template().manifest().files.as_slice())
        .unwrap_or_default();
    for f in m.files.iter().chain(library_files) {
        if let Some(rel) = f.path.strip_prefix("human/assets/") {
            assets
                .entry(rel.to_string())
                .or_insert_with(|| Value::String(format!("/assets/{rel}")));
        }
    }

    // `id` is this revision's, fresh on every write; `document_id` is the
    // document's, the same on every revision, and the prefix of every address
    // a view writes (`<document_id>#campaign.problem`).
    let manifest_json = serde_json::json!({
        "id": m.id,
        "document_id": clan.document_id(),
        "title": m.title,
        "document_type": m.document_type,
        "app": m.app.as_ref().map(|a| serde_json::json!({
            "name": a.name,
            "app_id": a.app_id,
            "version": a.version,
        })),
        // Who the document is for: a view names its client before its own data does
        // (Brief Maker's header, "McDonald's Ireland · New brief").
        "client": m.client.as_ref().map(|c| serde_json::json!({ "id": c.id, "name": c.name })),
    });

    serde_json::json!({
        "data": data_json,
        "manifest": manifest_json,
        "assets": Value::Object(assets),
        "edits": members::edits_map(clan),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::DocId;
    use clan_sdk::{
        create, make_template, spinoff, AppInfo, ClanBuilder, CreateOptions, FileEntry,
        MakeTemplateOptions, SpinoffOptions, SpinoffSpec, MANIFEST_PATH,
    };

    const R: &str = "7c1e9a42-5b3d-4f8e-9a6c-2d1f0e8b4a17";
    const EXAMPLE_DATA: &[u8] =
        include_bytes!("../../../../app/templates/campaign-research/example/shared/data.yaml");
    const EXAMPLE_CHAIN: &[u8] = include_bytes!(
        "../../../../app/templates/campaign-research/example/agent/decision-chain.yaml"
    );
    const EXAMPLE_FACTS: &[u8] =
        include_bytes!("../../../../app/templates/campaign-research/example/shared/facts.yaml");
    const EXAMPLE_FINDINGS: &[u8] =
        include_bytes!("../../../../app/templates/campaign-research/example/shared/findings.yaml");
    const BRIEF_PIPELINE: &[u8] =
        include_bytes!("../../../../app/templates/brief-maker/app/pipeline.yaml");
    const RESEARCH_PIPELINE: &[u8] =
        include_bytes!("../../../../app/templates/campaign-research/app/pipeline.yaml");

    fn app(name: &str, app_id: &str, spinoff: Option<SpinoffSpec>) -> AppInfo {
        AppInfo {
            home: None,
            name: name.into(),
            app_id: app_id.into(),
            version: "0.6.0".into(),
            icon: None,
            entry: "human/index.html".into(),
            schema: None,
            prompt_templates: vec![],
            data_seed: None,
            spinoff,
            attach: None,
        }
    }

    fn member(path: &str, role: &str) -> FileEntry {
        FileEntry {
            id: role.into(),
            path: path.into(),
            role: role.into(),
            content_type: "application/yaml".into(),
            priority: None,
            sha256: None,
            linked: false,
        }
    }

    /// A fresh document with `add` written, `app` set and, for the
    /// research, the example's document id.
    fn doc(
        title: &str,
        app: AppInfo,
        document_id: Option<&str>,
        add: &[(&str, &[u8], Option<FileEntry>)],
    ) -> ClanFile {
        let base = ClanFile::from_bytes(
            create(CreateOptions {
                title: title.into(),
                brief: title.into(),
                document_type: None,
                no_render: false,
                schema: None,
            })
            .unwrap(),
        )
        .unwrap();
        let mut manifest = base.manifest().clone();
        manifest.app = Some(app);
        if let Some(id) = document_id {
            manifest.document_id = Some(id.into());
        }
        for (_, _, reg) in add {
            if let Some(reg) = reg {
                manifest.files.retain(|f| f.path != reg.path);
                manifest.files.push(reg.clone());
            }
        }
        let mut b = ClanBuilder::new(manifest);
        for (p, v) in base.read_all_entries().unwrap() {
            if p != MANIFEST_PATH && !add.iter().any(|(a, _, _)| *a == p) {
                b.add_entry(p, v);
            }
        }
        for (p, v, _) in add {
            b.add_entry(*p, v.to_vec());
        }
        ClanFile::from_bytes(b.build().unwrap()).unwrap()
    }

    fn research() -> ClanFile {
        doc(
            "Lúnasa 0.0 launch",
            app("Campaign Research", "ie.napkin.campaign-research", None),
            Some(R),
            &[
                ("shared/data.yaml", EXAMPLE_DATA, None),
                ("agent/decision-chain.yaml", EXAMPLE_CHAIN, None),
                (
                    "shared/facts.yaml",
                    EXAMPLE_FACTS,
                    Some(member("shared/facts.yaml", "pinned-facts")),
                ),
                (
                    "shared/findings.yaml",
                    EXAMPLE_FINDINGS,
                    Some(member("shared/findings.yaml", "findings")),
                ),
                ("app/pipeline.yaml", RESEARCH_PIPELINE, None),
            ],
        )
    }

    fn brief_template() -> ClanFile {
        let spec = SpinoffSpec {
            accepts: vec!["ie.napkin.campaign-research".into()],
            upstream: true,
            ..Default::default()
        };
        let scaffold = doc(
            "Brief Maker",
            app("Brief Maker", BRIEF_APP, None),
            None,
            &[("app/pipeline.yaml", BRIEF_PIPELINE, None)],
        );
        ClanFile::from_bytes(
            make_template(
                &scaffold,
                app("Brief Maker", BRIEF_APP, Some(spec)),
                MakeTemplateOptions::default(),
            )
            .unwrap(),
        )
        .unwrap()
    }

    fn open(clan: &ClanFile) -> Document {
        Document::from_bytes(DocId::new("test.clan"), clan.raw_bytes().to_vec()).unwrap()
    }

    fn brief() -> Document {
        let bytes = spinoff(&brief_template(), &research(), SpinoffOptions::default()).unwrap();
        Document::from_bytes(DocId::new("brief.clan"), bytes).unwrap()
    }

    #[test]
    fn a_research_fed_brief_sends_the_engines_upstream() {
        let b = brief();
        let ctx = clan_context_for_agent(&b);
        let up = &ctx["upstream_payload"];
        assert_eq!(up["brand"], "Lúnasa");
        assert!(up["facts"].as_array().is_some_and(|f| !f.is_empty()));
        assert!(up["decisions"].as_array().is_some_and(|d| !d.is_empty()));
        // Only the example's categories (drinks.*, not taxonomy codes) map to
        // none of the engine's, and that is named; nothing else was left out.
        assert_eq!(
            ctx["upstream_skipped"],
            serde_json::json!([{ "what": "campaign.categories",
                "why": "no category maps to one of the engine's; the engine chooses its own" }])
        );
        // It is the printer's output, exactly.
        assert_eq!(*up, upstream_payload(&b).unwrap().payload);
        // The people are named by the dummy account, never by a raw id.
        let text = up.to_string();
        assert!(text.contains("\"who\":\"Aoife\"") && text.contains("\"who\":\"Ciarán\""));
        assert!(!text.contains("human:"));
        // The rest of the context is unchanged: the frozen data is still an index.
        assert_eq!(ctx["data"]["upstream"][R]["direct"], true);
    }

    #[test]
    fn the_payload_is_the_same_on_every_read() {
        let b = brief();
        let one = clan_context_for_agent(&b)["upstream_payload"].clone();
        assert_eq!(clan_context_for_agent(&b)["upstream_payload"], one);
        assert_eq!(
            clan_context_for_agent(&brief())["upstream_payload"],
            one,
            "a second spin-off of the same research"
        );
    }

    #[test]
    fn documents_the_brief_tasks_do_not_run_on_send_none() {
        // The research itself carries nothing upstream.
        assert!(clan_context_for_agent(&open(&research()))
            .get("upstream_payload")
            .is_none());
        // A brief template carries no research.
        assert!(clan_context_for_agent(&open(&brief_template()))
            .get("upstream_payload")
            .is_none());
        // A document that carries research but runs no brief task.
        let other = brief_template();
        let mut m = other.manifest().clone();
        m.app = Some(app("Deck", "ie.napkin.deck", None));
        let mut bld = ClanBuilder::new(m);
        for (p, v) in other.read_all_entries().unwrap() {
            if p != MANIFEST_PATH && p != "app/pipeline.yaml" {
                bld.add_entry(p, v);
            }
        }
        let deckish = ClanFile::from_bytes(bld.build().unwrap()).unwrap();
        let spec = SpinoffSpec {
            accepts: vec!["ie.napkin.campaign-research".into()],
            upstream: true,
            ..Default::default()
        };
        let tpl = ClanFile::from_bytes(
            make_template(
                &deckish,
                app("Deck", "ie.napkin.deck", Some(spec)),
                MakeTemplateOptions::default(),
            )
            .unwrap(),
        )
        .unwrap();
        let deck = spinoff(&tpl, &research(), SpinoffOptions::default()).unwrap();
        let deck = Document::from_bytes(DocId::new("deck.clan"), deck).unwrap();
        let ctx = clan_context_for_agent(&deck);
        assert!(
            ctx["data"]["upstream"].get(R).is_some(),
            "it does carry the research"
        );
        assert!(ctx.get("upstream_payload").is_none());
    }

    /// A brief as a person leaves it, then a research spun off from it.
    fn research_from_brief() -> Document {
        const B: &str = "3f2a6b1c-1d2e-4f3a-8b4c-5d6e7f8a9b0c";
        let brief = doc(
            "Lúnasa brief",
            app("Brief Maker", BRIEF_APP, None),
            Some(B),
            &[(
                "shared/data.yaml",
                "client: Orchard Hill Cider\naudience: { value: Irish adults who skip alcohol on weeknights }\n\
                 background: Sales of 0.0 grew, but Lúnasa is unknown.\nobjectives: { commercial: '', behavioural: Try it at a barbecue }\n\
                 single_minded_proposition: The drafted SMP\ninsight: A drafted insight\n"
                    .as_bytes(),
                None,
            )],
        );
        let scaffold = doc(
            "Research Tool",
            app("Research Tool", "ie.napkin.campaign-research", None),
            None,
            &[("app/pipeline.yaml", RESEARCH_PIPELINE, None)],
        );
        let spec = SpinoffSpec {
            accepts: vec![BRIEF_APP.into()],
            upstream: true,
            ..Default::default()
        };
        let tpl = ClanFile::from_bytes(
            make_template(
                &scaffold,
                app("Research Tool", "ie.napkin.campaign-research", Some(spec)),
                MakeTemplateOptions::default(),
            )
            .unwrap(),
        )
        .unwrap();
        let bytes = spinoff(&tpl, &brief, SpinoffOptions::default()).unwrap();
        Document::from_bytes(DocId::new("research.clan"), bytes).unwrap()
    }

    #[test]
    fn a_research_from_a_brief_is_told_the_briefs_ask_and_nothing_drafted() {
        let r = research_from_brief();
        let ask = &clan_context_for_agent(&r)["upstream_ask"];
        assert_eq!(ask["document_id"], "3f2a6b1c-1d2e-4f3a-8b4c-5d6e7f8a9b0c");
        assert_eq!(ask["direct"], true);
        assert_eq!(
            ask["fields"],
            serde_json::json!({
                "client": "Orchard Hill Cider",
                "audience": "Irish adults who skip alcohol on weeknights",
                "background": "Sales of 0.0 grew, but Lúnasa is unknown.",
                "objectives.behavioural": "Try it at a barbecue",
            }),
            "the ask only: no empty field, nothing the brief's agents drafted"
        );
        // The frozen copy itself still travels as the index only.
        assert!(clan_context_for_agent(&r)["data"]["upstream"]
            .as_object()
            .unwrap()
            .values()
            .all(|v| v.get("client").is_none()));
    }

    #[test]
    fn the_middleware_is_told_whose_client_the_document_is() {
        // research() has no client: nothing is sent.
        assert!(clan_context_for_agent(&open(&research()))
            .get("workspace_client")
            .is_none());
        // A document opened from a client's page carries the client.
        let base = research();
        let mut manifest = base.manifest().clone();
        manifest.client = Some(clan_sdk::manifest::ClientRef {
            id: "cli_0b19a78d".into(),
            name: "Guinness".into(),
        });
        let mut b = ClanBuilder::new(manifest);
        for (p, v) in base.read_all_entries().unwrap() {
            if p != MANIFEST_PATH {
                b.add_entry(p, v);
            }
        }
        let with = open(&ClanFile::from_bytes(b.build().unwrap()).unwrap());
        assert_eq!(
            clan_context_for_agent(&with)["workspace_client"],
            serde_json::json!({ "id": "cli_0b19a78d", "name": "Guinness" })
        );
        // The view is told too (window.__CLAN__.manifest.client), before its data names one.
        let view = build_clan_context(&with, &serde_yaml::Value::Null);
        assert_eq!(
            view["manifest"]["client"],
            serde_json::json!({ "id": "cli_0b19a78d", "name": "Guinness" })
        );
        assert!(
            build_clan_context(&open(&research()), &serde_yaml::Value::Null)["manifest"]["client"]
                .is_null()
        );
    }

    #[test]
    fn an_ideation_document_gets_its_carried_brief_and_research_whole_and_others_get_none() {
        let data = "upstream:\n  doc-brief:\n    background: Sales are flat.\n    insight: Real beats shiny.\n  doc-research:\n    question: Who travels by rail?\n  doc-kit:\n    kit: {version: 1}\n    colours: [red]\nterritories: []\nboard: {ideas: {}, themes: {}, people: {}}\n";
        let t = open(&doc(
            "Ideation",
            app("Ideation", IDEATION_APP, None),
            None,
            &[("shared/data.yaml", data.as_bytes(), None)],
        ));
        let ctx = clan_context_for_agent(&t);
        assert!(ctx["data"]["upstream"]["doc-brief"]
            .get("background")
            .is_none());
        assert_eq!(
            ctx["carried_upstream"]["doc-brief"]["background"],
            "Sales are flat."
        );
        assert_eq!(
            ctx["carried_upstream"]["doc-research"]["question"],
            "Who travels by rail?"
        );
        assert!(ctx["carried_upstream"].get("doc-kit").is_none());
        assert!(clan_context_for_agent(&brief())
            .get("carried_upstream")
            .is_none());
        assert_eq!(CARRIES_UPSTREAM_APPS, &[IDEATION_APP]);
        assert!(carries_upstream(Some(IDEATION_APP)));
        // Territories was removed (features/territories-removal.clan): its documents are in Trash, never sent anything
        assert!(!carries_upstream(Some("ie.napkin.territories")));
        assert!(!carries_upstream(Some(DECK_MAKER_APP)) && !carries_upstream(None));
    }

    #[test]
    fn a_brief_from_research_and_the_research_itself_get_no_ask() {
        // A brief runs no extract_ask; the research carries nothing.
        assert!(clan_context_for_agent(&brief())
            .get("upstream_ask")
            .is_none());
        assert!(clan_context_for_agent(&open(&research()))
            .get("upstream_ask")
            .is_none());
    }

    #[test]
    fn the_dummy_account_names_every_example_person() {
        let people = account_people().people;
        for (actor, name, _) in DUMMY_ACCOUNT {
            assert_eq!(people[*actor].name, *name);
        }
    }
    #[test]
    fn a_library_production_project_is_found_by_its_document_id_with_no_addresses_and_its_hoisted_ancestors(
    ) {
        // A Deck spun off from a library Production document: the spin-off hoisted the project's brief and
        // research beside it; the project carries no picture address (the tool writes none).
        let data = json!({ "upstream": {
            "doc-brief": { "client": "Lumen Water", "objectives": { "commercial": "Sell more" } },
            "doc-research": { "findings": [] },
            "doc-8f1c2a4e-library-production": {
                "app": "production-tool",
                "assets": { "sha256:ab": { "mime": "image/png", "kind": "image" } },
                "finals": { "f1": { "asset": "sha256:ab" }, "f2": { "asset": "sha256:ab" } },
            },
        } });
        let got = production_upstream(&data).expect("a project");
        assert_eq!(got["id"], "doc-8f1c2a4e-library-production");
        assert_eq!(got["data"]["finals"].as_object().unwrap().len(), 2);
        assert!(got["data"]["assets"]["sha256:ab"]
            .get("locations")
            .is_none());
        assert_eq!(
            got["data"]["upstream"]["doc-brief"],
            data["upstream"]["doc-brief"]
        );
        assert!(got["data"]["upstream"].get("doc-research").is_some());
    }

    #[test]
    fn a_carried_production_project_is_found_whole_with_what_it_carried_and_nothing_else_is() {
        let data = json!({ "upstream": {
            "doc-brief": { "client": "Lumen Water", "app": "ie.napkin.brief-maker", "objectives": "Sell more" },
            "doc-kit": { "kit": { "version": 1 }, "colours": ["red"] },
            "doc-prod": { "app": "production-tool", "finals": { "final_1": { "asset": "sha256:ab" } } },
        } });
        let got = production_upstream(&data).expect("a project");
        assert_eq!(got["id"], "doc-prod");
        assert_eq!(
            got["data"]["finals"],
            data["upstream"]["doc-prod"]["finals"]
        );
        // the brief goes back under the project's own upstream, whole; the kit does not
        assert_eq!(
            got["data"]["upstream"],
            json!({ "doc-brief": data["upstream"]["doc-brief"] })
        );
        assert_eq!(production_upstream(&json!({})), None);
        let both = json!({ "upstream": {
            "doc-research": { "campaign": { "name": "R" }, "report": {} },
            "doc-kit": { "kit": { "version": 1 }, "objectives": "a kit is never the brief" },
            "doc-brief": { "objectives": "Sell the starter bottle", "mandatories": ["End line: 'Refill. Not landfill.'"] },
        } });
        let b = brief_upstream(&both).expect("a brief");
        assert_eq!(b["id"], "doc-brief");
        assert_eq!(b["data"]["objectives"], "Sell the starter bottle");
        // the research the spin-off hoisted beside the brief goes back under the brief's own
        // upstream, whole (its Confidential marks name it); the kit does not
        assert_eq!(
            b["data"]["upstream"],
            json!({ "doc-research": both["upstream"]["doc-research"] })
        );
        assert_eq!(
            brief_upstream(
                &json!({ "upstream": { "p": { "app": "production-tool", "objectives": "x" } } })
            ),
            None
        );
        assert_eq!(brief_upstream(&json!({})), None);
        assert_eq!(
            production_upstream(&json!({ "upstream": { "doc-brief": { "client": "x" } } })),
            None
        );
    }

    #[test]
    fn a_carried_territories_document_is_found_whole_and_nothing_else_is() {
        let doc = json!({ "title": "Linea", "crew": [], "territories": [{ "id": "t_a" }], "greenlit": [{ "territory_id": "t_a" }], "sends": [] });
        let data = json!({ "upstream": {
            "doc-brief": { "client": "Linea", "objectives": "Sell more" },
            "doc-prod": { "app": "production-tool", "finals": {} },
            "doc-terr": doc,
        } });
        let got = territories_upstream(&data).expect("a document");
        assert_eq!(got["id"], "doc-terr");
        assert_eq!(got["data"], data["upstream"]["doc-terr"]);
        // a Production project or a brief is not one, and neither is a document with no routes
        assert_eq!(territories_upstream(&json!({})), None);
        assert_eq!(
            territories_upstream(
                &json!({ "upstream": { "doc-brief": { "client": "x" }, "p": { "app": "production-tool" },
                "half": { "territories": [], "crew": [] } } })
            ),
            None
        );
    }

    #[test]
    fn a_carried_research_is_cut_to_its_report_and_questions() {
        let data = json!({ "upstream": {
            "doc-brief": { "client": "Linea", "objectives": "Sell more" },
            "doc-res": { "campaign": { "id": "c1" }, "materials": { "m1": { "text": "long" } },
                         "report": { "confirm": [] }, "asks": { "a1": { "question": "q" } } },
        } });
        let got = research_upstream(&data).expect("a research");
        assert_eq!(got["id"], "doc-res");
        assert_eq!(
            got["data"],
            json!({ "report": { "confirm": [] }, "asks": { "a1": { "question": "q" } } })
        );
        // a research with neither, or no research at all, sends nothing
        assert_eq!(
            research_upstream(&json!({ "upstream": { "r": { "campaign": {}, "materials": {} } } })),
            None
        );
        assert_eq!(research_upstream(&json!({})), None);
    }

    /// A Deck with a PDF, a Word file, an oversized PowerPoint (its words were
    /// extracted on upload), a file no longer held, and a text file whose words
    /// the page kept (package 58).
    fn deck_with_files(big: usize) -> Document {
        let data = "inputs:\n  prompt: { text: Pitch for Zestcrate }\n  documents:\n    - { name: rate-card.pdf }\n    - name: brief.docx\n    - { name: board.pptx }\n    - { name: gone.pdf }\n    - { name: notes.txt, text: Kept words }\n    - { name: rate-card.pdf }\n";
        let pdf = b"%PDF-1.4 invented".to_vec();
        let docx = b"PK\x03\x04 invented".to_vec();
        let pptx = vec![b'x'; big];
        let clan = doc(
            "Zestcrate deck",
            app("Deck Maker", DECK_MAKER_APP, None),
            None,
            &[
                ("shared/data.yaml", data.as_bytes(), None),
                ("human/assets/rate-card.pdf", &pdf, None),
                ("human/assets/brief.docx", &docx, None),
                ("human/assets/board.pptx", &pptx, None),
                (
                    "human/assets/.extracted/board.pptx.txt",
                    b"Slide one words",
                    None,
                ),
                ("human/assets/notes.txt", b"Kept words", None),
            ],
        );
        open(&clan)
    }

    #[test]
    fn a_decks_build_carries_the_bytes_of_its_attached_files() {
        use base64::Engine as _;
        let b64 = |b: &[u8]| base64::engine::general_purpose::STANDARD.encode(b);
        let deck = deck_with_files(DECK_DOC_MAX_BYTES + 1);
        let mut ctx = clan_context_for_agent(&deck);
        assert!(
            ctx.get("attached_documents").is_none(),
            "not on the plain context"
        );
        attach_deck_documents(
            &deck,
            None,
            &json!({ "task": "build_deck", "input": {} }),
            &mut ctx,
        );
        let got = ctx["attached_documents"]
            .as_array()
            .expect("a list")
            .clone();
        let names: Vec<&str> = got.iter().map(|e| e["name"].as_str().unwrap()).collect();
        assert_eq!(
            names,
            ["rate-card.pdf", "brief.docx", "board.pptx", "gone.pdf"],
            "the kept text file and the repeat are not sent"
        );
        assert_eq!(got[0]["data"], b64(b"%PDF-1.4 invented"));
        assert_eq!(got[1]["data"], b64(b"PK\x03\x04 invented"));
        assert_eq!(
            got[2]["text"], "Slide one words",
            "over the cap: its extracted words only"
        );
        assert_eq!(
            got[2]["why"],
            "it is over 10 MB, so only its words are read"
        );
        assert!(got[2].get("data").is_none());
        assert_eq!(
            got[3]["skipped"],
            "the file is not in this document any more: attach it again"
        );
    }

    #[test]
    fn attached_files_go_only_with_a_decks_build() {
        let deck = deck_with_files(10);
        for task in ["job_status", "fetch_deck_file", "attach_production"] {
            let mut ctx = json!({});
            attach_deck_documents(&deck, None, &json!({ "task": task }), &mut ctx);
            assert_eq!(ctx, json!({}), "{task} carries no file bytes");
        }
        // Another app holding the same files sends none.
        let other = doc(
            "Brief",
            app("Brief Maker", BRIEF_APP, None),
            None,
            &[
                (
                    "shared/data.yaml",
                    b"inputs:\n  documents: [{ name: a.pdf }]\n",
                    None,
                ),
                ("human/assets/a.pdf", b"%PDF", None),
            ],
        );
        let mut ctx = json!({});
        attach_deck_documents(
            &open(&other),
            None,
            &json!({ "task": "build_deck" }),
            &mut ctx,
        );
        assert_eq!(ctx, json!({}));
    }

    #[test]
    fn a_file_past_the_total_cap_is_skipped_with_its_reason() {
        let big = vec![b'p'; DECK_DOC_MAX_BYTES];
        let clan = doc(
            "Deck",
            app("Deck Maker", DECK_MAKER_APP, None),
            None,
            &[
                (
                    "shared/data.yaml",
                    b"inputs:\n  documents: [{ name: a.pdf }, { name: b.pdf }]\n",
                    None,
                ),
                ("human/assets/a.pdf", &big, None),
                ("human/assets/b.pdf", &big, None),
            ],
        );
        let mut ctx = json!({});
        attach_deck_documents(
            &open(&clan),
            None,
            &json!({ "task": "build_deck" }),
            &mut ctx,
        );
        let got = ctx["attached_documents"].as_array().unwrap();
        assert!(got[0]["data"].is_string(), "the first fits");
        assert_eq!(
            got[1]["skipped"],
            "the attached files together are over 16 MB: attach a smaller copy, or paste what matters into the prompt"
        );
    }
}
