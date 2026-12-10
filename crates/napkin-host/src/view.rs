// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which copy of an app's view a document is shown with.
//!
//! "Latest app, same major" (owner decision, 2026-09-24): opening an instance
//! of an app serves the view of the app as it is installed in the library now,
//! matched on app id and major version — the M2 `handler: name@major` rule
//! applied to views. A fix or a restyle reaches every document of that app at
//! once; a breaking view change bumps the major, and documents of the old major
//! keep the copy they carry.
//!
//! The document still packs its own copy of the view. That copy is what the
//! host falls back to — silently for the user, logged for developers — when
//! the library has nothing it may use: the app is not installed, the installed
//! major differs, either version does not parse as `MAJOR[.MINOR[.PATCH]]`,
//! the document has no app block, it is a legacy agent-HTML document (its view
//! is its own, not an app's), or it is itself a template.
//!
//! What the library supplies is the view and nothing else: `human/index.html`,
//! `human/styles.css`, `human/export.html`, and any `human/assets/*` the
//! document does not hold itself. Data, schema, chain and the document's own
//! assets (uploads live in `human/assets/` too) are always the document's.
//!
//! **Trust.** A view served from the library is the library app's code, so the
//! trust the session grants it is the library template's — `verify_app` run on
//! the template — never the document's. A document carrying a valid signature
//! from an older version lends nothing to the code it is now shown with, and an
//! unsigned document gains trust only if the installed app is itself signed.
//! Apps are unsigned today; this is the rule for when they are not.
//!
//! **Handoff.** A packed copy handed out ("save as", the web download) and an
//! export carry the view the user saw: [`served_archive`] swaps the library
//! view into the outgoing bytes. That is a transform of what leaves, not a
//! write — the stored document never changes because of it, and no decision
//! is recorded.

use std::borrow::Cow;

use clan_sdk::{ClanBuilder, ClanFile, FileEntry};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::document::Document;
use crate::error::{HostError, HostResult};
use crate::log::log;
use crate::ops::members::{self, FACTS, FINDINGS, PROJECTION_KEY, SOURCES};
use crate::store::{BlobStore, DocId, DocStore};

/// The entries that are an app's view. Everything else in a document is the
/// document's, whichever view it is shown with.
const VIEW_ENTRIES: &[&str] = &["human/index.html", "human/styles.css", "human/export.html"];

const ENTRY: &str = "human/index.html";
const ASSETS: &str = "human/assets/";

/// Where the view a document is shown with came from.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ViewSource {
    /// The installed app's current view, same app id and major.
    Library,
    /// The copy the document carries.
    #[default]
    Document,
}

/// The installed template whose view a document is being shown with.
pub struct LibraryView {
    template: ClanFile,
    template_id: DocId,
    version: String,
    trusted: bool,
}

impl LibraryView {
    /// The installed template the view is read from.
    pub fn template(&self) -> &ClanFile {
        &self.template
    }

    /// Where the template lives in the library.
    pub fn template_id(&self) -> &DocId {
        &self.template_id
    }

    /// The installed app's version — the view's.
    pub fn version(&self) -> &str {
        &self.version
    }

    /// Whether the installed template verifies against the publisher key.
    pub fn trusted(&self) -> bool {
        self.trusted
    }
}

/// The major of a `MAJOR[.MINOR[.PATCH]]` version, every part plain digits.
/// Anything else — a pre-release tag, a `v` prefix, a fourth part — is `None`,
/// and a `None` on either side means the library view is not used.
pub fn major(version: &str) -> Option<u64> {
    let parts: Vec<&str> = version.trim().split('.').collect();
    if parts.is_empty() || parts.len() > 3 {
        return None;
    }
    if parts
        .iter()
        .any(|p| p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()))
    {
        return None;
    }
    parts[0].parse().ok()
}

/// `(MAJOR, MINOR, PATCH)` of a version [`major`] accepts, missing parts as 0.
fn triple(version: &str) -> Option<(u64, u64, u64)> {
    major(version)?;
    let mut it = version.trim().split('.').map(|p| p.parse::<u64>().ok());
    let mut next = || it.next().flatten().unwrap_or(0);
    Some((next(), next(), next()))
}

/// `doc`, shown with the library's view of its app when the library has one
/// it may use, else as it is. `public_key` is the publisher key the library
/// template's trust is verified against — [`crate::session::NAPKIN_PUBLIC_KEY`]
/// for every shell today.
pub fn resolve(store: &dyn DocStore, doc: Document, public_key: &str) -> Document {
    match find(store, &doc, public_key) {
        Ok(view) => {
            log(&format!(
                "view: {} shown with library view {}@{} (from {})",
                doc.id(),
                doc.app_id().unwrap_or_default(),
                view.version,
                view.template_id
            ));
            doc.with_library_view(view)
        }
        Err(why) => {
            log(&format!(
                "view: {} shown with its own view: {why}",
                doc.id()
            ));
            doc
        }
    }
}

/// The library view `doc` may be shown with, or why not.
fn find(store: &dyn DocStore, doc: &Document, public_key: &str) -> Result<LibraryView, String> {
    let clan = doc.clan();
    let m = clan.manifest();
    if m.document_type.as_deref() == Some("template") {
        return Err("it is a template".into());
    }
    if m.view.as_ref().and_then(|v| v.source.as_deref()) != Some("app") {
        return Err("not an app-authored view (legacy)".into());
    }
    let app = m.app.as_ref().ok_or("no app block")?;
    let want = major(&app.version)
        .ok_or_else(|| format!("document app version {:?} does not parse", app.version))?;

    let template_id = store.app_template(&app.app_id);
    let bytes = store
        .read(&template_id)
        .map_err(|_| format!("{} is not installed", app.app_id))?;
    let template = ClanFile::from_bytes(bytes)
        .map_err(|e| format!("installed {} does not open: {e}", app.app_id))?;
    let tm = template.manifest();
    if tm.document_type.as_deref() != Some("template") {
        return Err(format!("installed {} is not a template", app.app_id));
    }
    let installed = tm
        .app
        .as_ref()
        .ok_or_else(|| format!("installed {} has no app block", app.app_id))?;
    if installed.app_id != app.app_id {
        return Err(format!(
            "installed template at {template_id} is {}, not {}",
            installed.app_id, app.app_id
        ));
    }
    let have = major(&installed.version).ok_or_else(|| {
        format!(
            "installed {} version {:?} does not parse",
            app.app_id, installed.version
        )
    })?;
    if have != want {
        return Err(format!(
            "installed {}@{} is major {have}, the document is major {want}",
            app.app_id, installed.version
        ));
    }
    // "Latest" never means going backwards: an install older than the
    // version the document was made with keeps the document's own view.
    if triple(&installed.version) < triple(&app.version) {
        return Err(format!(
            "installed {}@{} is older than the document's {}",
            app.app_id, installed.version, app.version
        ));
    }
    if !template.has_entry(ENTRY) {
        return Err(format!("installed {} has no {ENTRY}", app.app_id));
    }
    let trusted = clan_sdk::verify_app(&template, public_key);
    Ok(LibraryView {
        version: installed.version.clone(),
        template,
        template_id,
        trusted,
    })
}

/// The archive to hand out for `doc`: its stored bytes when it is shown with
/// its own view, and otherwise those bytes with the library view swapped in —
/// the view entries replaced (or dropped, when the installed app has none) and
/// the template's assets added under any name the document does not already
/// hold. The manifest keeps the document's identity, app block and every other
/// field; only its file registry follows the swapped entries. Nothing is
/// written.
pub fn served_archive(doc: &Document) -> HostResult<Cow<'_, [u8]>> {
    let Some(view) = doc.library_view() else {
        return Ok(Cow::Borrowed(doc.bytes()));
    };
    let clan = doc.clan();
    let tpl = view.template();
    let tm = tpl.manifest();

    // The document's own members and the template's view and assets, all
    // carried unchanged (still compressed when raw copy is on).
    let mut b = ClanBuilder::new(clan.manifest().clone());
    b.carry(clan, |path| !VIEW_ENTRIES.contains(&path))?;

    for &path in VIEW_ENTRIES {
        if tpl.has_entry(path) {
            b.add_raw(path, tpl)?;
            register(&mut b.manifest_mut().files, tm.file_by_path(path), path);
        } else {
            b.manifest_mut().files.retain(|f| f.path != path);
        }
    }

    for path in tpl.entry_paths()? {
        let linked = clan
            .manifest()
            .file_by_path(&path)
            .is_some_and(|f| f.linked);
        if !path.starts_with(ASSETS) || clan.has_entry(&path) || linked {
            continue;
        }
        b.add_raw(path.as_str(), tpl)?;
        register(&mut b.manifest_mut().files, tm.file_by_path(&path), &path);
    }

    Ok(Cow::Owned(b.build()?))
}

/// Make sure `files` registers `path`, copying the template's entry when it has
/// one. An id already taken by another path gets a suffix, so the registry
/// never holds two entries under one id.
fn register(files: &mut Vec<FileEntry>, from: Option<&FileEntry>, path: &str) {
    if files.iter().any(|f| f.path == path) {
        return;
    }
    let Some(from) = from else { return };
    let mut entry = from.clone();
    entry.sha256 = None;
    let base = entry.id.clone();
    let mut n = 2;
    while files.iter().any(|f| f.id == entry.id) {
        entry.id = format!("{base}-{n}");
        n += 1;
    }
    files.push(entry);
}

// ── The stored form ─────────────────────────────────────────────────────────
//
// A workspace may keep a document slimmer than the file it hands out (slim
// steps 1 and 2, decided 2026-12-08). Its page can be a link: the manifest row
// for `human/index.html` names the page's sha256 and the bytes live once in
// the workspace's file store. Its projection can be kept as its stamp alone —
// `built_from` with empty `pins` and `findings` — because the members it is
// built from are in the same archive. Both are restored here as they are read,
// and [`full_form`] turns the stored form back into the complete file that
// leaves the workspace. A document never slimmed reads exactly as before.

const DATA: &str = "shared/data.yaml";

/// Whether `clan` has a page: the entry itself, or a row that links it.
pub fn has_page(clan: &ClanFile) -> bool {
    clan.has_entry(ENTRY) || page_link(clan).is_some()
}

/// The sha256 the page's row names, when the page is a link.
fn page_link(clan: &ClanFile) -> Option<&str> {
    clan.manifest()
        .file_by_path(ENTRY)
        .filter(|f| f.linked)
        .and_then(|f| f.sha256.as_deref())
}

/// The library view `d` is shown with, as the served cache and the frame
/// key name it: template, version, revision and its time. `None` when `d` is
/// shown with its own view.
pub fn served_label(d: &Document) -> Option<String> {
    d.library_view().map(|v| {
        let m = v.template().manifest();
        format!(
            "{}@{} {} {}",
            v.template_id(),
            v.version(),
            m.id,
            m.updated_at
        )
    })
}

/// The hash of the page `doc` is shown with: its row's `sha256` in the view's
/// registry, else the entry's own bytes hashed.
pub fn page_hash(doc: &Document) -> HostResult<String> {
    let view = doc.view_clan();
    if let Some(sha) = view
        .manifest()
        .file_by_path(ENTRY)
        .and_then(|f| f.sha256.clone())
    {
        return Ok(sha);
    }
    Ok(clan_sdk::hash::sha256_prefixed(&view.read_entry(ENTRY)?))
}

/// The page `doc` is shown with: the library view's, else the document's own
/// entry, else the file its linked row names, read from `blobs` and checked
/// against that hash.
pub fn page(doc: &Document, blobs: Option<&dyn BlobStore>) -> HostResult<String> {
    let view = doc.view_clan();
    if view.has_entry(ENTRY) {
        return Ok(view.read_entry_string(ENTRY)?);
    }
    let Some(sha) = page_link(view) else {
        return Ok(view.read_entry_string(ENTRY)?);
    };
    let Some(blobs) = blobs else {
        return Err(HostError::conflict(format!(
            "{ENTRY} is a link and this host holds no file store"
        )));
    };
    String::from_utf8(crate::blobs::linked_bytes(blobs, ENTRY, sha)?)
        .map_err(|_| HostError::internal(format!("{ENTRY} is not UTF-8")))
}

/// Whether `p` has the shape of a projection kept as its stamp: `built_from`
/// with no pin, no finding and no sources. A projection built from empty
/// members has it too, and builds back to itself, so the two never differ.
fn is_stamp(p: &Value) -> bool {
    let empty = |k: &str| {
        p.get(k)
            .and_then(Value::as_object)
            .is_some_and(|m| m.is_empty())
    };
    p.get("built_from").is_some_and(Value::is_object)
        && empty("pins")
        && empty("findings")
        && p.get("sources").is_none()
}

/// The projection `built_from` describes, built again from the members `clan`
/// holds, with its build time: exactly what [`members::projection`] gave when
/// it was stored. `None` when a member's hash no longer matches, since the
/// members it was built from are then gone (Contract 3 §5: a view whose hashes
/// do not match says so).
fn rebuilt(clan: &ClanFile, built_from: &Value) -> Option<Value> {
    let named = |k: &str| built_from.get(k).and_then(Value::as_str);
    // The bytes a member was hashed as. A member the document does not hold
    // was hashed as nothing (`library::with_projection`) or as the empty
    // member a save would write (`assemble`); either matches.
    let bytes = |m: members::Member, want: &str| -> Option<Vec<u8>> {
        let held = match clan.read_entry(m.path) {
            Ok(b) => vec![b],
            Err(_) => vec![
                Vec::new(),
                members::write_doc(Default::default(), m, Vec::new()).ok()?,
            ],
        };
        held.into_iter()
            .find(|b| clan_sdk::hash::sha256_prefixed(b) == want)
    };
    let facts_bytes = bytes(FACTS, named("facts_sha256")?)?;
    let findings_bytes = bytes(FINDINGS, named("findings_sha256")?)?;
    let sources = match named("sources_sha256") {
        None => None,
        Some(want) => Some((
            members::read_list(clan, SOURCES).ok()?,
            bytes(SOURCES, want)?,
        )),
    };
    Some(members::projection(
        &members::read_list(clan, FACTS).ok()?,
        &facts_bytes,
        &members::read_list(clan, FINDINGS).ok()?,
        &findings_bytes,
        sources.as_ref().map(|(l, b)| (l.as_slice(), b.as_slice())),
        named("built_at")?,
    ))
}

/// `data` (`shared/data.yaml` as JSON) with its projection whole: a stamp
/// whose members still match is built out again. Anything else is left as it
/// is. Returns whether `data` changed.
pub fn full_projection(clan: &ClanFile, data: &mut Value) -> bool {
    let Some(p) = data.get(PROJECTION_KEY).filter(|p| is_stamp(p)) else {
        return false;
    };
    let Some(full) = p.get("built_from").and_then(|b| rebuilt(clan, b)) else {
        return false;
    };
    if &full == p {
        return false;
    }
    data[PROJECTION_KEY] = full;
    true
}

/// The stamp of `p`, a whole projection, when [`full_projection`] would give
/// `p` back exactly from `clan`'s members; `None` to keep it whole.
fn stamp_of(clan: &ClanFile, p: &Value) -> Option<Value> {
    if is_stamp(p) {
        return None;
    }
    let built_from = p.get("built_from")?;
    if rebuilt(clan, built_from).as_ref() != Some(p) {
        return None;
    }
    Some(serde_json::json!({ "built_from": built_from, "pins": {}, "findings": {} }))
}

/// `shared/data.yaml` with the projection swapped by `swap`, as bytes, or
/// `None` when it has no projection or `swap` leaves it alone. Read and
/// written as YAML, so every other key keeps its place.
fn data_swapped(
    clan: &ClanFile,
    swap: impl FnOnce(&Value) -> Option<Value>,
) -> HostResult<Option<Vec<u8>>> {
    let Ok(bytes) = clan.read_entry(DATA) else {
        return Ok(None);
    };
    let Ok(mut data) = serde_yaml::from_slice::<serde_yaml::Mapping>(&bytes) else {
        return Ok(None);
    };
    let key = serde_yaml::Value::from(PROJECTION_KEY);
    let Some(p) = data.get(&key).and_then(|y| serde_json::to_value(y).ok()) else {
        return Ok(None);
    };
    let Some(next) = swap(&p) else {
        return Ok(None);
    };
    let next = serde_yaml::to_value(next).map_err(|e| HostError::internal(e.to_string()))?;
    data.insert(key, next);
    let out = serde_yaml::to_string(&data).map_err(|e| HostError::internal(e.to_string()))?;
    Ok(Some(out.into_bytes()))
}

/// `shared/data.yaml` with its projection kept as its stamp (slim step 2), or
/// `None` when it stays as it is: no projection, already a stamp, or one the
/// members would not build back to the byte.
pub fn stamped_data(clan: &ClanFile) -> HostResult<Option<Vec<u8>>> {
    data_swapped(clan, |p| stamp_of(clan, p))
}

/// `shared/data.yaml` with its projection whole, or `None` when it already is.
fn whole_data(clan: &ClanFile) -> HostResult<Option<Vec<u8>>> {
    data_swapped(clan, |p| {
        let mut data = Value::Null;
        data[PROJECTION_KEY] = p.clone();
        full_projection(clan, &mut data).then(|| data[PROJECTION_KEY].take())
    })
}

/// Whether `clan` is kept slim: its page a link into the file store, or its
/// projection kept as a stamp that builds out to more. A document never
/// slimmed is not, whatever else it links.
pub fn kept_slim(clan: &ClanFile) -> HostResult<bool> {
    Ok(page_link(clan).is_some() || whole_data(clan)?.is_some())
}

/// What leaves the workspace: `doc` as served ([`served_archive`]) with every
/// linked file embedded again and the projection whole — the complete file a
/// download or an export hands out. Borrowed when that is the stored bytes
/// themselves, which is every document never slimmed and shown with its own
/// view. A link whose file is missing refuses, naming it.
pub fn full_form<'a>(
    doc: &'a Document,
    blobs: Option<&dyn BlobStore>,
) -> HostResult<Cow<'a, [u8]>> {
    let served = served_archive(doc)?;
    let swapped;
    let clan = match &served {
        Cow::Borrowed(_) => doc.clan(),
        Cow::Owned(bytes) => {
            swapped = ClanFile::from_bytes(bytes.clone())?;
            &swapped
        }
    };
    let linked = clan.manifest().files.iter().any(|f| f.linked);
    let data = whole_data(clan)?;
    if !linked && data.is_none() {
        return Ok(served);
    }
    let materialised;
    let whole = if linked {
        materialised = ClanFile::from_bytes(crate::blobs::materialise(clan, blobs)?)?;
        &materialised
    } else {
        clan
    };
    let Some(data) = data else {
        return Ok(Cow::Owned(whole.raw_bytes().to_vec()));
    };
    let mut b = ClanBuilder::new(whole.manifest().clone());
    b.carry(whole, |p| p != DATA)?;
    b.add_entry(DATA, data);
    Ok(Cow::Owned(b.build()?))
}

/// The apps whose documents a workspace may keep slim (decided 2026-12-08):
/// Brief, Research, Ideation and Deck.
pub const SLIM_APPS: &[&str] = &[
    "ie.napkin.brief-maker",
    "ie.napkin.campaign-research",
    "ie.napkin.ideation",
    "ie.napkin.deck-maker",
];

/// Whether `clan` may be kept slim: an instance of one of [`SLIM_APPS`]
/// showing its app's view (`manifest.view.source` is `"app"`). Never a
/// template, a Production document or the Brand Clan (not in the list), a
/// feature record or a page an agent drew.
pub fn slim_eligible(clan: &ClanFile) -> bool {
    let m = clan.manifest();
    m.document_type.as_deref() != Some("template")
        && m.app
            .as_ref()
            .is_some_and(|a| SLIM_APPS.contains(&a.app_id.as_str()))
        && m.view
            .as_ref()
            .is_some_and(|v| v.source.as_deref() == Some("app"))
}

/// `bytes` in the slim stored form, or `None` when it stays as it is (not
/// [`slim_eligible`], or nothing left to slim). With `page`, the page moves
/// into `blobs` and its row names it (slim step 1); with `summary`, the
/// projection is kept as its stamp when the members build it back to the byte
/// (slim step 2). Everything else is carried unchanged. The store calls this
/// on its write path; [`full_form`] and the readers undo it.
pub fn slim_form(
    bytes: &[u8],
    blobs: &dyn BlobStore,
    page: bool,
    summary: bool,
) -> HostResult<Option<Vec<u8>>> {
    if !page && !summary {
        return Ok(None);
    }
    let clan = ClanFile::from_bytes(bytes.to_vec())?;
    if !slim_eligible(&clan) {
        return Ok(None);
    }
    let data = if summary { stamped_data(&clan)? } else { None };
    let link = page && clan.has_entry(ENTRY);
    if data.is_none() && !link {
        return Ok(None);
    }
    let mut manifest = clan.manifest().clone();
    if link {
        let sha = blobs.put(&clan.read_entry(ENTRY)?)?;
        match manifest.files.iter_mut().find(|f| f.path == ENTRY) {
            Some(f) => {
                f.sha256 = Some(sha);
                f.linked = true;
            }
            None => manifest.files.push(FileEntry {
                id: "human-view".into(),
                path: ENTRY.into(),
                role: "human-view".into(),
                content_type: "text/html".into(),
                priority: Some(1),
                sha256: Some(sha),
                linked: true,
            }),
        }
    }
    let restamp = data.is_some();
    let mut b = ClanBuilder::new(manifest);
    b.carry(&clan, |p| !(link && p == ENTRY) && !(restamp && p == DATA))?;
    if let Some(d) = data {
        b.add_entry(DATA, d);
    }
    Ok(Some(b.build()?))
}

/// The undo of [`slim_form`]: `bytes` with the page embedded again from
/// `blobs` (checked against its hash) and the projection whole, or `None`
/// when `bytes` is not kept slim. Any other linked file stays a link: it was
/// one before any slimming (features/spinoff-asset-links). A page whose file
/// is missing refuses, naming it.
pub fn whole_form(bytes: &[u8], blobs: &dyn BlobStore) -> HostResult<Option<Vec<u8>>> {
    let clan = ClanFile::from_bytes(bytes.to_vec())?;
    let data = whole_data(&clan)?;
    let page = match page_link(&clan) {
        Some(sha) => Some(crate::blobs::linked_bytes(blobs, ENTRY, sha)?),
        None => None,
    };
    if data.is_none() && page.is_none() {
        return Ok(None);
    }
    let rewrite = data.is_some();
    let mut b = ClanBuilder::new(clan.manifest().clone());
    b.carry(&clan, |p| !(rewrite && p == DATA))?;
    if let Some(p) = page {
        b.add_entry(ENTRY, p);
    }
    if let Some(d) = data {
        b.add_entry(DATA, d);
    }
    Ok(Some(b.build()?))
}

#[cfg(test)]
mod tests {
    use super::major;

    #[test]
    fn majors_parse_only_plain_semver_shapes() {
        assert_eq!(major("1"), Some(1));
        assert_eq!(major("1.4"), Some(1));
        assert_eq!(major("2.0.3"), Some(2));
        assert_eq!(major(" 0.1.0 "), Some(0));
        for bad in ["", "v1.2.0", "1.2.3-beta", "1.2.3.4", "1..2", "x", "1.2.x"] {
            assert_eq!(major(bad), None, "{bad:?}");
        }
    }
}
