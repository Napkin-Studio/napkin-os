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
use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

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
/// field; only its file registry follows the swapped entries. A document
/// whose summary is computed on read gets it back in `shared/data.yaml`
/// ([`computed_projection`]), serialised as a save writes it. Nothing is
/// written.
pub fn served_archive(doc: &Document) -> HostResult<Cow<'_, [u8]>> {
    let clan = doc.clan();
    // A summary computed on read leaves with the file (slim step 2): only
    // one that is absent is put back, so a file that came in with its own
    // goes out byte for byte as it came.
    let summarised = summarised_data(clan)?;
    let Some(view) = doc.library_view() else {
        let Some(data) = summarised else {
            return Ok(Cow::Borrowed(doc.bytes()));
        };
        let mut b = ClanBuilder::new(clan.manifest().clone());
        b.carry(clan, |path| path != DATA)?;
        b.add_entry(DATA, data);
        return Ok(Cow::Owned(b.build()?));
    };
    let tpl = view.template();
    let tm = tpl.manifest();

    // The document's own members and the template's view and assets, all
    // carried unchanged (still compressed when raw copy is on).
    let resummarised = summarised.is_some();
    let mut b = ClanBuilder::new(clan.manifest().clone());
    b.carry(clan, |path| {
        !VIEW_ENTRIES.contains(&path) && !(resummarised && path == DATA)
    })?;
    if let Some(data) = summarised {
        b.add_entry(DATA, data);
    }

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
// the workspace's file store. Its projection can be left out altogether
// (`slim_summary`), because the members it is built from are in the same
// archive: it is computed as it is read ([`computed_projection`]). Both are
// restored here as they are read, and [`full_form`] turns the stored form back
// into the complete file that leaves the workspace. A document never slimmed
// reads exactly as before.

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

/// Whether `clan` is kept slim: its page a link into the file store. A
/// document never slimmed is not, whatever else it links. A summary left out
/// is not counted: [`served_archive`] puts it back for every handoff.
pub fn kept_slim(clan: &ClanFile) -> bool {
    page_link(clan).is_some()
}

/// What leaves the workspace: `doc` as served ([`served_archive`], which also
/// puts back a summary left out) with every linked file embedded again — the
/// complete file a download or an export hands out. Borrowed when that is the
/// stored bytes themselves, which is every document never slimmed and shown
/// with its own view. A link whose file is missing refuses, naming it.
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
    if !clan.manifest().files.iter().any(|f| f.linked) {
        return Ok(served);
    }
    Ok(Cow::Owned(crate::blobs::materialise(clan, blobs)?))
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

/// `bytes` with its page kept as a link (slim step 1), or `None` when it
/// stays as it is (not [`slim_eligible`], or its page is a link already). The
/// page moves into `blobs` and its row names it; everything else is carried
/// unchanged. The store calls this on its write path with `slim_page` on;
/// [`full_form`] and the readers undo it. The summary is not this function's:
/// a save leaves it out where it is written ([`stores_summary`]).
pub fn slim_form(bytes: &[u8], blobs: &dyn BlobStore) -> HostResult<Option<Vec<u8>>> {
    let clan = ClanFile::from_bytes(bytes.to_vec())?;
    if !slim_eligible(&clan) || !clan.has_entry(ENTRY) {
        return Ok(None);
    }
    let mut manifest = clan.manifest().clone();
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
    let mut b = ClanBuilder::new(manifest);
    b.carry(&clan, |p| p != ENTRY)?;
    Ok(Some(b.build()?))
}

/// `bytes` in its slim stored form, for the one-time migration of documents
/// saved before slimming (napkin-web `slim_admin::migrate`; the owner,
/// 2026-12-10): the page kept as a link ([`slim_form`]) and, for a
/// [`summary_eligible`] document whose summary the readers can compute
/// ([`computed_projection`]), the summary left out of `shared/data.yaml`,
/// as a save leaves it out. `None` when it is slim already or never slims.
pub fn migrated_form(bytes: &[u8], blobs: &dyn BlobStore) -> HostResult<Option<Vec<u8>>> {
    let unsummarised = summary_dropped(bytes)?;
    let current: &[u8] = unsummarised.as_deref().unwrap_or(bytes);
    Ok(slim_form(current, blobs)?.or(unsummarised))
}

/// `bytes` with its stored summary left out, or `None` when it keeps it: not
/// [`summary_eligible`], no summary stored, or none the readers could compute
/// in its place (so nothing is ever lost).
fn summary_dropped(bytes: &[u8]) -> HostResult<Option<Vec<u8>>> {
    let clan = ClanFile::from_bytes(bytes.to_vec())?;
    if !summary_eligible(&clan) || computed_projection(&clan).is_none() {
        return Ok(None);
    }
    let Ok(raw) = clan.read_entry(DATA) else {
        return Ok(None);
    };
    let Ok(mut data) = serde_yaml::from_slice::<Value>(&raw) else {
        return Ok(None);
    };
    let Some(obj) = data.as_object_mut() else {
        return Ok(None);
    };
    if obj.remove(PROJECTION_KEY).is_none() {
        return Ok(None);
    }
    let out = serde_yaml::to_string(&data).map_err(|e| HostError::internal(e.to_string()))?;
    let mut b = ClanBuilder::new(clan.manifest().clone());
    b.carry(&clan, |p| p != DATA)?;
    b.add_entry(DATA, out.into_bytes());
    Ok(Some(b.build()?))
}

/// The undo of [`slim_form`]: `bytes` with the page embedded again from
/// `blobs` (checked against its hash) and the projection whole, or `None`
/// when `bytes` is not kept slim. Any other linked file stays a link: it was
/// one before any slimming (features/spinoff-asset-links). A page whose file
/// is missing refuses, naming it.
pub fn whole_form(bytes: &[u8], blobs: &dyn BlobStore) -> HostResult<Option<Vec<u8>>> {
    let clan = ClanFile::from_bytes(bytes.to_vec())?;
    let data = summarised_data(&clan)?;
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

// ── The summary, computed on read (slim step 2) ─────────────────────────────
//
// A document's `projection` (Contract 3 §5) is derived from its members, so a
// workspace need not store it: with `slim_summary` on, a save of a
// [`summary_eligible`] document leaves it out of `shared/data.yaml`
// ([`stores_summary`]), and every reader that feeds a view or an agent builds
// it from the members as it reads ([`with_summary`]). Whatever leaves the
// workspace carries it again ([`served_archive`]). Production and the Brand
// Clan keep storing theirs.

static SLIM_SUMMARY: AtomicBool = AtomicBool::new(false);

/// Turn the `slim_summary` switch on or off for this process. Read on every
/// save; the web host sets it from its flags file.
pub fn set_slim_summary(on: bool) {
    SLIM_SUMMARY.store(on, Ordering::Relaxed);
}

/// Whether saves leave the summary out ([`set_slim_summary`]).
pub fn slim_summary() -> bool {
    SLIM_SUMMARY.load(Ordering::Relaxed)
}

/// Whether a save of `clan` may leave its summary out: an instance (not a
/// template) of one of [`SLIM_APPS`], whichever view it shows. Never
/// Production or the Brand Clan.
pub fn summary_eligible(clan: &ClanFile) -> bool {
    let m = clan.manifest();
    m.document_type.as_deref() != Some("template")
        && m.app
            .as_ref()
            .is_some_and(|a| SLIM_APPS.contains(&a.app_id.as_str()))
}

/// Whether a save of `clan` writes its summary into `shared/data.yaml`: every
/// document, unless `slim_summary` is on and it is [`summary_eligible`].
pub fn stores_summary(clan: &ClanFile) -> bool {
    !(slim_summary() && summary_eligible(clan))
}

const CHAIN: &str = "agent/decision-chain.yaml";

/// The keys under which a member entry records when it was changed.
const CHANGED_AT: &[&str] = &["retrieved_at", "pinned_at", "at"];

/// The summaries already computed, by document and member hashes. Bounded:
/// emptied when it fills.
static MEMO: Mutex<BTreeMap<String, Value>> = Mutex::new(BTreeMap::new());
const MEMO_MAX: usize = 64;

/// The projection of `clan` as a save would have written it, built from the
/// members it holds now; `None` when it carries no members, or is not one of
/// the documents a save may leave it out of ([`summary_eligible`]): the
/// Production and Brand Clan files keep exactly the bytes they hold.
///
/// - `built_from` holds each member's sha256. A member the archive does not
///   hold is hashed as the empty member a save writes, as `assemble` does.
/// - `sources` are projected when the document's schema has room for them
///   ([`members::projects_sources`]).
/// - `built_at` is when the members last changed, so the result depends on
///   the archive alone and reads the same every time: the newest decision a
///   member entry names, or the newest time an entry records
///   (`retrieved_at`, `pinned_at`, `at`); the document's creation time when
///   they name none.
///
/// Memoised per document and member hashes, so a save that leaves the
/// members alone (a title, a note) never builds it again.
pub fn computed_projection(clan: &ClanFile) -> Option<Value> {
    if !summary_eligible(clan) || !members::carries_members(clan) {
        return None;
    }
    // A member's bytes as a save hashes them: the stored entry, or the empty
    // member a save would write.
    let bytes_of = |m: members::Member| -> Option<Vec<u8>> {
        if clan.has_entry(m.path) {
            clan.read_entry(m.path).ok()
        } else {
            members::write_doc(Default::default(), m, Vec::new()).ok()
        }
    };
    let facts_bytes = bytes_of(FACTS)?;
    let findings_bytes = bytes_of(FINDINGS)?;
    let sources_bytes = if members::projects_sources(clan) {
        Some(bytes_of(SOURCES)?)
    } else {
        None
    };
    let sha = clan_sdk::hash::sha256_prefixed;
    let m = clan.manifest();
    let key = format!(
        "{}|{}|{}|{}|{}",
        m.id,
        m.created_at,
        sha(&facts_bytes),
        sha(&findings_bytes),
        sources_bytes.as_deref().map_or_else(String::new, sha),
    );
    if let Some(p) = MEMO.lock().ok().and_then(|memo| memo.get(&key).cloned()) {
        return Some(p);
    }
    let list = |m| members::read_list(clan, m).ok();
    let facts = list(FACTS)?;
    let findings = list(FINDINGS)?;
    let sources = match &sources_bytes {
        Some(_) => Some(list(SOURCES)?),
        None => None,
    };
    let built_at = members_changed_at(
        clan,
        [&facts, &findings, sources.as_deref().unwrap_or_default()],
    );
    let p = members::projection(
        &facts,
        &facts_bytes,
        &findings,
        &findings_bytes,
        sources.as_deref().zip(sources_bytes.as_deref()),
        &built_at,
    );
    if let Ok(mut memo) = MEMO.lock() {
        if memo.len() >= MEMO_MAX {
            memo.clear();
        }
        memo.insert(key, p.clone());
    }
    Some(p)
}

/// When `lists`, the members of `clan`, last changed ([`computed_projection`]),
/// as `…T…Z` in whole seconds, the form the data schemas take.
fn members_changed_at(clan: &ClanFile, lists: [&[serde_yaml::Value]; 3]) -> String {
    let chain: Vec<(String, String)> = clan
        .read_entry(CHAIN)
        .ok()
        .and_then(|b| serde_yaml::from_slice::<serde_yaml::Value>(&b).ok())
        .and_then(|y| y.get("decisions")?.as_sequence().cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(|d| {
            let text = |k: &str| d.get(k).and_then(|v| v.as_str()).map(str::to_string);
            Some((text("id")?, text("timestamp")?))
        })
        .collect();
    let known: BTreeSet<&str> = chain.iter().map(|(id, _)| id.as_str()).collect();
    let mut named = BTreeSet::new();
    let mut times = Vec::new();
    for entry in lists.iter().flat_map(|l| l.iter()) {
        walk_entry(entry, None, &known, &mut named, &mut times);
    }
    times.extend(
        chain
            .iter()
            .filter(|(id, _)| named.contains(id.as_str()))
            .map(|(_, at)| at.clone()),
    );
    let utc = |s: &str| {
        chrono::DateTime::parse_from_rfc3339(s)
            .ok()
            .map(|t| t.with_timezone(&chrono::Utc))
    };
    times
        .iter()
        .filter_map(|s| utc(s))
        .max()
        .or_else(|| utc(&clan.manifest().created_at))
        .map(|t| t.format("%Y-%m-%dT%H:%M:%SZ").to_string())
        .unwrap_or_default()
}

/// Collect from `v`, under `key`, the decisions it names and the times it
/// records it was changed.
fn walk_entry(
    v: &serde_yaml::Value,
    key: Option<&str>,
    known: &BTreeSet<&str>,
    named: &mut BTreeSet<String>,
    times: &mut Vec<String>,
) {
    match v {
        serde_yaml::Value::String(s) => {
            if let Some(id) = clan_sdk::decision::referenced_decision(s, known) {
                named.insert(id.to_string());
            }
            if key.is_some_and(|k| CHANGED_AT.contains(&k)) {
                times.push(s.clone());
            }
        }
        serde_yaml::Value::Sequence(items) => {
            for item in items {
                walk_entry(item, key, known, named, times);
            }
        }
        serde_yaml::Value::Mapping(map) => {
            for (k, item) in map {
                walk_entry(item, k.as_str(), known, named, times);
            }
        }
        serde_yaml::Value::Tagged(t) => walk_entry(&t.value, key, known, named, times),
        _ => {}
    }
}

/// `data` (`shared/data.yaml` as JSON) with its summary whole: a summary left
/// out computed ([`computed_projection`]). Every reader that feeds a view or
/// an agent reads through this. Returns whether `data` changed.
pub fn with_summary(clan: &ClanFile, data: &mut Value) -> bool {
    let Some(obj) = data.as_object_mut() else {
        return false;
    };
    if obj.contains_key(PROJECTION_KEY) {
        return false;
    }
    let Some(p) = computed_projection(clan) else {
        return false;
    };
    obj.insert(PROJECTION_KEY.into(), p);
    true
}

/// `shared/data.yaml` with the computed summary put back, or `None` when it
/// has one already (or carries no members). Serialised as a save serialises
/// it, so the file reads as if the summary had been stored.
fn summarised_data(clan: &ClanFile) -> HostResult<Option<Vec<u8>>> {
    if !members::carries_members(clan) {
        return Ok(None);
    }
    let Ok(bytes) = clan.read_entry(DATA) else {
        return Ok(None);
    };
    let Ok(mut data) = serde_yaml::from_slice::<Value>(&bytes) else {
        return Ok(None);
    };
    let Some(obj) = data.as_object_mut() else {
        return Ok(None);
    };
    if obj.contains_key(PROJECTION_KEY) {
        return Ok(None);
    }
    let Some(p) = computed_projection(clan) else {
        return Ok(None);
    };
    obj.insert(PROJECTION_KEY.into(), p);
    let out = serde_yaml::to_string(&data).map_err(|e| HostError::internal(e.to_string()))?;
    Ok(Some(out.into_bytes()))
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
