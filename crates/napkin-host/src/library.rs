// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The Napkin Studio OS app library: installed template apps, the documents
//! instantiated from them, and the home page (which is itself a CLAN app).
//!
//! Each thing that makes a document comes twice: a `*_change` that says what
//! would be written and writes nothing, and a helper of the old name that
//! applies it through the store for a shell that just wants it done. Home and
//! installed templates are library documents rather than instances, but they
//! go through the same funnel.

use clan_sdk::decision::new_decision_id;
use clan_sdk::{
    create, instantiate, make_template, spinoff, AppHome, AppInfo, ClanBuilder, ClanFile,
    CreateOptions, Decision, DecisionChain, InstantiateOptions, MakeTemplateOptions,
    SpinoffOptions,
};
use std::sync::Arc;

use serde::Serialize;
use serde_json::Value;

use crate::catalog::{AttachKey, Card, Catalog, Registry, RegistryKey, UpstreamMemo};
use crate::ctx::Ctx;
use crate::document::Document;
use crate::error::{HostError, HostResult};
use crate::log::log;
use crate::ops::edit::{attributed, clan_appearance_keys, UPSTREAM_KEY};
use crate::ops::members::{self, FACTS, FINDINGS, PROJECTION_KEY, SOURCES};
use crate::store::{Change, DocId, DocStore};

const CHAIN: &str = "agent/decision-chain.yaml";
const DATA: &str = "shared/data.yaml";

// ── The catalog (features/catalog-push.clan) ────────────────────────────────
//
// Each library-wide reader below answers from the store's catalog when it has
// one that is ready, and scans exactly as before when it has not. The scan
// stays the oracle: tests compare every catalog answer with it.

/// The store's catalog, when it may answer: kept, and ready.
pub(crate) fn ready_catalog(store: &dyn DocStore) -> Option<&Catalog> {
    store.catalog().filter(|c| c.ready())
}

/// The client registry, by id, as the library reads it: from the catalog's
/// memo while the registry file is unchanged, else read now.
pub(crate) fn registry_of(store: &dyn DocStore) -> Arc<Registry> {
    let read = || {
        Arc::new(
            crate::clients::list(store, true)
                .map(|l| l.into_iter().map(|c| (c.id.clone(), c)).collect())
                .map_err(|e| e.to_string()),
        )
    };
    let Some(cat) = ready_catalog(store) else {
        return read();
    };
    let key = registry_key(store, cat);
    if let Some(r) = cat.registry_memo(&key) {
        return r;
    }
    let r = read();
    cat.set_registry_memo(key, r.clone());
    r
}

/// What the client registry is at now, as a memo key.
/// The catalog's own registry generation: the host cannot see the server's `Gens`, and the same write
/// listener bumps both.
pub(crate) fn registry_key(store: &dyn DocStore, cat: &Catalog) -> RegistryKey {
    RegistryKey {
        stamp: crate::clients::registry_id(store)
            .ok()
            .and_then(|id| store.stamp(&id)),
        gen: cat.registry_gen(),
    }
}

/// The look keys the installed template of `app_id` marks, from the catalog.
fn catalog_template_looks(
    store: &dyn DocStore,
    cat: &Catalog,
    app_id: Option<&str>,
) -> Vec<String> {
    app_id
        .map(|a| cat.template_looks(store.app_template(a).as_str()))
        .unwrap_or_default()
}

/// [`is_blank_in`] for a card.
pub(crate) fn card_is_blank(store: &dyn DocStore, cat: &Catalog, card: &Card) -> bool {
    card.is_blank_with(&catalog_template_looks(store, cat, card.app_id.as_deref()))
}

#[derive(Serialize)]
pub struct InstalledApp {
    pub app_id: String,
    pub name: String,
    pub version: String,
    pub path: String,
    pub icon: Option<String>,
    /// The app's card on the OS home (`app.home`), when it declares one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub home: Option<AppHome>,
    /// Which apps' documents it lets be linked (`app.attach.accepts`), when it
    /// declares any: what the shell's side reads listen for.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attach: Option<AppAttach>,
}

/// What an installed app lets be linked, as `/apps` carries it.
#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct AppAttach {
    pub accepts: Vec<String>,
}

impl AppAttach {
    fn of(app: &AppInfo) -> Option<Self> {
        app.attach
            .as_ref()
            .filter(|a| !a.accepts.is_empty())
            .map(|a| Self {
                accepts: a.accepts.clone(),
            })
    }
}

/// An installed app that will accept the open document as a spin-off source —
/// what "Continue in…" lists. Carries the declared graft so the shell can show
/// where the document's data will land without opening the template itself.
#[derive(Serialize)]
pub struct SpinoffTarget {
    pub app_id: String,
    pub name: String,
    pub version: String,
    pub icon: Option<String>,
    /// The dotted key the source's data is grafted under, when the app declares
    /// one. `None` means it folds in at the root — or, with `upstream`, that
    /// nothing is folded in at all.
    pub map: Option<String>,
    /// The app carries the source whole, frozen under `data.upstream.<id>`
    /// (Contract 4 §5.1), rather than grafting its data.
    pub upstream: bool,
}

#[derive(Serialize)]
pub struct RecentDoc {
    pub title: String,
    pub path: String,
    pub app_id: Option<String>,
    pub updated_at: String,
    /// What the home can say about it, worked out from its decisions. Absent
    /// when the chain could not be read: the home then says nothing rather
    /// than guess.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<RecentState>,
}

/// A recent document's state, as its decisions have it.
#[derive(Serialize, serde::Deserialize, Clone, Debug, PartialEq)]
pub struct RecentState {
    /// Things a person must check before the lock, one per place: the same
    /// count as the document's "Needs you".
    pub needs_you: usize,
    /// Locked (Contract 4 §7.1).
    pub locked: bool,
}

/// A document's [`RecentState`], or `None` when its decisions can't be read.
pub(crate) fn recent_state(id: DocId, bytes: Vec<u8>) -> Option<RecentState> {
    let doc = Document::from_bytes(id, bytes).ok()?;
    let view = crate::ops::decisions::decisions(&doc).ok()?;
    recent_state_of(&view)
}

/// [`recent_state`] from a decision view already worked out.
pub(crate) fn recent_state_of(view: &crate::ops::decisions::DecisionsView) -> Option<RecentState> {
    if view.problem.is_some() {
        return None;
    }
    // Counted as the document's own "Needs you" counts them: what holds the
    // lock, one item per place. A draft that is not finished is left out: from
    // here it cannot be told from one the agents are still writing.
    let places: std::collections::BTreeSet<(&str, &str)> = view
        .attention
        .iter()
        .filter(|a| a.blocks_lock && a.code != crate::ops::decisions::UNFINISHED_DRAFT)
        .map(|a| (a.code, a.address.as_deref().unwrap_or(&a.text)))
        .collect();
    Some(RecentState {
        needs_you: places.len(),
        locked: view.lock.locked,
    })
}

/// Scan the app library for installed template apps. Shared by the shell's
/// `list_apps` command and the `clan://apps` route (a home CLAN app).
pub fn scan_apps(store: &dyn DocStore) -> Vec<InstalledApp> {
    let mut out = Vec::new();
    for id in store.app_candidates() {
        let Ok(bytes) = store.read(&id) else { continue };
        let Ok(clan) = ClanFile::from_bytes(bytes) else {
            continue;
        };
        let m = clan.manifest();
        if m.document_type.as_deref() != Some("template") {
            continue;
        }
        if let Some(a) = &m.app {
            out.push(InstalledApp {
                app_id: a.app_id.clone(),
                name: a.name.clone(),
                version: a.version.clone(),
                path: id.to_string(),
                icon: displayable_icon(&clan, a.icon.as_deref()),
                home: a.home.clone(),
                attach: AppAttach::of(a),
            });
        }
    }
    out
}

/// What a page can show for an app's icon. The manifest names an archive
/// member (spec §28), which no page can fetch into, so an image member is
/// handed over inline as a `data:` URI; a `data:` or http(s) value passes
/// through; anything else is dropped (the home screen falls back to the
/// app's initial). Capped, so a listing never carries a large picture.
pub fn displayable_icon(clan: &ClanFile, icon: Option<&str>) -> Option<String> {
    use base64::Engine as _;
    const MAX_ICON_BYTES: usize = 64 * 1024;
    let icon = icon?.trim();
    if icon.starts_with("data:image/")
        || icon.starts_with("https://")
        || icon.starts_with("http://")
    {
        return Some(icon.to_string());
    }
    let ext = icon.rsplit('.').next()?.to_ascii_lowercase();
    let media = match ext.as_str() {
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        _ => return None,
    };
    clan.manifest().file_by_path(icon)?;
    let bytes = clan.read_entry(icon).ok()?;
    if bytes.len() > MAX_ICON_BYTES {
        return None;
    }
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    Some(format!("data:{media};base64,{b64}"))
}

/// Recent document instances, newest first.
pub fn scan_recent(store: &dyn DocStore) -> Vec<RecentDoc> {
    let mut out = Vec::new();
    for id in store.documents() {
        let Ok(bytes) = store.read(&id) else { continue };
        let Ok(clan) = ClanFile::from_bytes(bytes) else {
            continue;
        };
        // Opening a tool makes its document at once; until someone works in
        // it, it is not work to pick up.
        if is_blank_in(store, &clan) {
            continue;
        }
        let m = clan.manifest();
        out.push(RecentDoc {
            title: m.title.clone(),
            path: id.to_string(),
            app_id: m.app.as_ref().map(|a| a.app_id.clone()),
            updated_at: m.updated_at.clone(),
            state: None,
        });
    }
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    out.truncate(12);
    // Only the dozen the home shows are read for their decisions.
    for d in &mut out {
        let id = DocId::new(d.path.clone());
        if let Ok(bytes) = store.read(&id) {
            d.state = recent_state(id, bytes);
        }
    }
    out
}

/// Install a template app from its packed bytes into the library.
pub fn install_app(store: &dyn DocStore, bytes: Vec<u8>) -> HostResult<InstalledApp> {
    let (app, change) = install_change(store, bytes)?;
    store.apply(&change)?;
    Ok(app)
}

/// What installing `bytes` would write, without writing it. Reinstalling
/// replaces the copy that is there, and says which version it expected.
pub fn install_change(store: &dyn DocStore, bytes: Vec<u8>) -> HostResult<(InstalledApp, Change)> {
    let clan = ClanFile::from_bytes(bytes.clone())?;
    let m = clan.manifest();
    if m.document_type.as_deref() != Some("template") {
        return Err(HostError::bad_request(
            "not a template app (document_type must be 'template')",
        ));
    }
    let a = m
        .app
        .clone()
        .ok_or_else(|| HostError::bad_request("template has no app block"))?;
    let dest = store.app_template(&a.app_id);
    let change = if store.exists(&dest) {
        Change::replace(dest.clone(), store.version(&dest)?, bytes)
    } else {
        Change::create(dest.clone(), bytes)
    };
    let attach = AppAttach::of(&a);
    Ok((
        InstalledApp {
            app_id: a.app_id,
            name: a.name,
            version: a.version,
            path: dest.to_string(),
            icon: displayable_icon(&clan, a.icon.as_deref()),
            home: a.home,
            attach,
        },
        change,
    ))
}

/// The installed template for `app_id`, or a "not installed" error carrying
/// the store's status.
fn load_template(store: &dyn DocStore, app_id: &str) -> HostResult<ClanFile> {
    let tpl_id = store.app_template(app_id);
    store
        .read(&tpl_id)
        .and_then(|b| Ok(ClanFile::from_bytes(b)?))
        .map_err(|e| HostError::new(e.status, format!("app not installed: {app_id} ({e})")))
}

/// A new document's id: the library's name for it, from the first characters
/// of its manifest id so the name is stable and readable.
fn allocate(store: &dyn DocStore, app_id: &str, bytes: &[u8]) -> HostResult<DocId> {
    let id_short = ClanFile::from_bytes(bytes.to_vec())?
        .manifest()
        .id
        .chars()
        .take(8)
        .collect::<String>();
    store.new_document(app_id, &id_short)
}

/// A document nobody has worked in: no name of its own, nothing added, and
/// nothing decided or written but how it looks. A new document takes its
/// app's name as its title (instantiate); a look change (the rolling `look`
/// entry, OS-layer contract §4) is not work. Anything else a person did — a
/// field, an attachment, an answer, a name — makes it work.
pub fn is_blank(clan: &ClanFile) -> bool {
    is_blank_with(clan, &clan_appearance_keys(clan))
}

/// [`is_blank`], with the look keys the installed app marks as well: a
/// document made before its app marked them has none in its own schema.
pub fn is_blank_in(store: &dyn DocStore, clan: &ClanFile) -> bool {
    let mut looks = clan_appearance_keys(clan);
    if let Some(cat) = ready_catalog(store) {
        let app = clan.manifest().app.as_ref().map(|a| a.app_id.as_str());
        looks.extend(catalog_template_looks(store, cat, app));
        return is_blank_with(clan, &looks);
    }
    if let Some(app) = clan.manifest().app.as_ref() {
        if let Ok(t) = store
            .read(&store.app_template(&app.app_id))
            .and_then(|b| Ok(ClanFile::from_bytes(b)?))
        {
            looks.extend(clan_appearance_keys(&t));
        }
    }
    is_blank_with(clan, &looks)
}

fn is_blank_with(clan: &ClanFile, looks: &std::collections::BTreeSet<String>) -> bool {
    let m = clan.manifest();
    if m.document_type.as_deref() == Some("template") {
        return false;
    }
    let title = m.title.trim();
    if !title.is_empty() && m.app.as_ref().is_none_or(|a| a.name != title) {
        return false;
    }
    let chain = chain_of(clan);
    if chain
        .decisions
        .iter()
        .any(|d| !clan_sdk::decision::is_look_action(&d.action))
    {
        return false;
    }
    // Written with nothing decided: something no decision records, such as
    // an attachment, may have been added.
    if chain.decisions.is_empty() && m.updated_at != m.created_at {
        return false;
    }
    // Templates ship no attachments; one here was added by a person.
    let added = clan
        .entry_paths()
        .map(|ps| ps.iter().any(|p| p.starts_with("human/assets/")))
        .unwrap_or(true);
    if added {
        return false;
    }
    match clan.read_entry(DATA) {
        Err(_) => true,
        Ok(b) => match serde_yaml::from_slice::<serde_yaml::Value>(&b) {
            Ok(serde_yaml::Value::Null) => true,
            Ok(serde_yaml::Value::Mapping(m)) => m
                .keys()
                .all(|k| k.as_str().is_some_and(|k| looks.contains(k))),
            _ => false,
        },
    }
}

/// The newest blank document of `app_id` that belongs to no client, to open
/// again instead of making another each time the tool is opened and left.
pub fn blank_instance(store: &dyn DocStore, app_id: &str) -> Option<DocId> {
    blank_instance_for(store, app_id, None)
}

/// [`blank_instance`] for the blank documents of `client_id` (or of no client
/// at all): a blank made for one client is never handed to another.
pub fn blank_instance_for(
    store: &dyn DocStore,
    app_id: &str,
    client_id: Option<&str>,
) -> Option<DocId> {
    if let Some(cat) = ready_catalog(store) {
        let mut best: Option<(String, DocId)> = None;
        for card in cat.by_app(app_id) {
            if card.client.as_ref().map(|c| c.id.as_str()) != client_id
                || !card_is_blank(store, cat, &card)
            {
                continue;
            }
            if best.as_ref().map_or(true, |(at, _)| card.created_at > *at) {
                best = Some((card.created_at.clone(), card.id()));
            }
        }
        return best.map(|(_, id)| id);
    }
    let mut best: Option<(String, DocId)> = None;
    for id in store.documents() {
        let Ok(bytes) = store.read(&id) else { continue };
        let Ok(clan) = ClanFile::from_bytes(bytes) else {
            continue;
        };
        let m = clan.manifest();
        if m.app.as_ref().map(|a| a.app_id.as_str()) != Some(app_id)
            || m.client.as_ref().map(|c| c.id.as_str()) != client_id
            || !is_blank_in(store, &clan)
        {
            continue;
        }
        if best.as_ref().is_none_or(|(at, _)| m.created_at > *at) {
            best = Some((m.created_at.clone(), id));
        }
    }
    best.map(|(_, id)| id)
}

/// Instantiate a working document from an installed app and return its id.
/// Shared by the shell's `new_document_from_app` and the `clan://launch` route.
/// Without a title, a blank document of the app is opened again rather than
/// another made.
pub fn create_instance(
    store: &dyn DocStore,
    app_id: &str,
    title: Option<String>,
) -> HostResult<DocId> {
    create_instance_for(store, app_id, title, None)
}

/// [`create_instance`] for a client: the new document is born with
/// `manifest.client`, and only a blank document of that same client is reused.
/// An archived client takes no new work (`409`).
pub fn create_instance_for(
    store: &dyn DocStore,
    app_id: &str,
    title: Option<String>,
    client: Option<&crate::clients::ClientRecord>,
) -> HostResult<DocId> {
    if let Some(c) = client {
        if c.is_archived() {
            return Err(HostError::conflict(format!(
                "\"{}\" is archived; restore it to start new work",
                c.name
            )));
        }
    }
    if title.as_deref().is_none_or(|t| t.trim().is_empty()) {
        if let Some(id) = blank_instance_for(store, app_id, client.map(|c| c.id.as_str())) {
            return Ok(id);
        }
    }
    let change = instance_change_for(store, app_id, title, client)?;
    store.apply(&change)?;
    Ok(change.doc)
}

/// The new document [`create_instance`] would write, without writing it.
pub fn instance_change(
    store: &dyn DocStore,
    app_id: &str,
    title: Option<String>,
) -> HostResult<Change> {
    instance_change_for(store, app_id, title, None)
}

/// [`instance_change`] for a client.
pub fn instance_change_for(
    store: &dyn DocStore,
    app_id: &str,
    title: Option<String>,
    client: Option<&crate::clients::ClientRecord>,
) -> HostResult<Change> {
    let template = load_template(store, app_id)?;
    let mut bytes = instantiate(
        &template,
        InstantiateOptions {
            title: title.unwrap_or_default(),
            document_type: None,
            fresh_data: true,
            instance_id: None,
        },
    )?;
    if let Some(c) = client {
        bytes = clan_sdk::with_client(&ClanFile::from_bytes(bytes)?, Some(c.as_ref()))?;
    }
    let out = allocate(store, app_id, &bytes)?;
    Ok(Change::create(out, bytes))
}

/// Which installed apps will take `source_app_id` as a spin-off source.
///
/// An app has to *declare* `app.spinoff` to be offered — an app with no such
/// block is not refusing, it simply has not said what a foreign document's data
/// would mean inside it, and guessing is how data lands in the wrong shape. Of
/// the apps that do declare one, an empty `accepts` takes anything.
pub fn spinoff_targets(store: &dyn DocStore, source_app_id: Option<&str>) -> Vec<SpinoffTarget> {
    let mut out = Vec::new();
    for id in store.app_candidates() {
        let Ok(bytes) = store.read(&id) else { continue };
        let Ok(clan) = ClanFile::from_bytes(bytes) else {
            continue;
        };
        let m = clan.manifest();
        if m.document_type.as_deref() != Some("template") {
            continue;
        }
        let Some(app) = &m.app else { continue };
        let Some(declared) = &app.spinoff else {
            continue;
        };
        if !declared.accepts_source(source_app_id) {
            continue;
        }
        // A source app with its own carry (`by_source`) is offered by it.
        let spec = &declared.for_source(source_app_id);
        out.push(SpinoffTarget {
            app_id: app.app_id.clone(),
            name: app.name.clone(),
            version: app.version.clone(),
            icon: displayable_icon(&clan, app.icon.as_deref()),
            map: spec.map.clone(),
            upstream: spec.upstream,
        });
    }
    out
}

/// Branch `source` into a new document of `target_app_id`, carrying its data
/// and its decisions across, and return the new document's id.
///
/// The counterpart to [`create_instance`]: that one starts a document empty,
/// this one starts it from work already done somewhere else. As the local
/// user; see [`spinoff_document_as`].
pub fn spinoff_document(
    store: &dyn DocStore,
    source: &DocId,
    target_app_id: &str,
    title: Option<String>,
    map: Option<String>,
) -> HostResult<DocId> {
    spinoff_document_as(store, &Ctx::local(), source, target_app_id, title, map)
}

/// [`spinoff_document`] under the context the shell resolved for the request.
/// A source that belongs to another tenant than `ctx` is refused (`403`,
/// Contract 4 §5.1): a spin-off stays in the workspace it starts in.
pub fn spinoff_document_as(
    store: &dyn DocStore,
    ctx: &Ctx,
    source: &DocId,
    target_app_id: &str,
    title: Option<String>,
    map: Option<String>,
) -> HostResult<DocId> {
    // The target first: "that app is not installed" is the better answer
    // when both are wrong.
    let template = load_template(store, target_app_id)?;
    let source_clan = store
        .read(source)
        .and_then(|b| Ok(ClanFile::from_bytes(b)?))
        .map_err(|e| HostError::new(e.status, format!("source document: {e}")))?;
    let change = spinoff_from(
        store,
        ctx,
        &template,
        &source_clan,
        source_uri(source, source_clan.raw_bytes()),
        target_app_id,
        title,
        map,
    )?;
    store.apply(&change)?;
    Ok(change.doc)
}

/// The new document [`spinoff_document`] would write from the snapshot
/// `source`, without writing it. As the local user; see
/// [`spinoff_change_as`].
pub fn spinoff_change(
    store: &dyn DocStore,
    source: &Document,
    target_app_id: &str,
    title: Option<String>,
    map: Option<String>,
) -> HostResult<Change> {
    spinoff_change_as(store, &Ctx::local(), source, target_app_id, title, map)
}

/// [`spinoff_change`] under an explicit context. The new document records
/// the source as `doc:<doc id>@<version>` ([`source_uri`]): it is a document of this store.
pub fn spinoff_change_as(
    store: &dyn DocStore,
    ctx: &Ctx,
    source: &Document,
    target_app_id: &str,
    title: Option<String>,
    map: Option<String>,
) -> HostResult<Change> {
    let uri = source_uri(source.id(), source.clan().raw_bytes());
    let template = load_template(store, target_app_id)?;
    spinoff_from(
        store,
        ctx,
        &template,
        source.clan(),
        uri,
        target_app_id,
        title,
        map,
    )
}

/// How a spin-off names its source: `doc:<doc id>@<version>`, the version being
/// the document's `sha256:<hex>` over its archive bytes, the same string the
/// save route's `ETag` carries (docs/contracts/production-clan-app.md §2.6).
pub fn source_uri(source: &DocId, bytes: &[u8]) -> String {
    format!("doc:{source}@{}", clan_sdk::hash::sha256_prefixed(bytes))
}

/// The Production Tool's canvas checkpoint: the scene of one project, 4 to 12 MB
/// and read by nothing downstream, so a spin-off never carries it.
const CHECKPOINT: &str = "human/assets/canvas.ybin.zst";

/// `source` less the canvas checkpoint, or `None` when it has none.
fn without_checkpoint(source: &ClanFile) -> HostResult<Option<ClanFile>> {
    if !source.has_entry(CHECKPOINT) {
        return Ok(None);
    }
    let mut manifest = source.manifest().clone();
    manifest.files.retain(|f| f.path != CHECKPOINT);
    let mut b = ClanBuilder::new(manifest);
    for (path, bytes) in source.read_all_entries()? {
        if path != clan_sdk::MANIFEST_PATH && path != CHECKPOINT {
            b.add_entry(path, bytes);
        }
    }
    Ok(Some(ClanFile::from_bytes(b.build()?)?))
}

#[allow(clippy::too_many_arguments)]
fn spinoff_from(
    store: &dyn DocStore,
    ctx: &Ctx,
    template: &ClanFile,
    source: &ClanFile,
    source_uri: String,
    target_app_id: &str,
    title: Option<String>,
    map: Option<String>,
) -> HostResult<Change> {
    if foreign(ctx, source) {
        return Err(HostError::new(
            403,
            format!(
                "\"{}\" belongs to another workspace; a spin-off stays in the workspace it starts in",
                source.manifest().title
            ),
        ));
    }
    let trimmed = without_checkpoint(source)?;
    let source = trimmed.as_ref().unwrap_or(source);
    // A workspace with a file store carries the source's files as links:
    // the bytes go into the store first (written once, whatever the chain
    // length), the copy names them by hash. A store without one embeds.
    let link_assets = match store.blobs() {
        Some(blobs) => {
            crate::blobs::ingest_assets(blobs, source)?;
            true
        }
        None => false,
    };
    // With `upstream` declared the SDK refuses a `map` (422, Contract 4
    // §5.1) and carries the source whole.
    let bytes = spinoff(
        template,
        source,
        SpinoffOptions {
            title: title.unwrap_or_default(),
            map,
            instance_id: None,
            // `clan-store:<DocId>` is the store's own address for the file;
            // recording it is what lets a restore find the parent again.
            source_uri: Some(source_uri),
            link_assets,
        },
    )?;
    let bytes = with_projection(bytes)?;
    let bytes = with_brand_logos_embedded(store, bytes)?;
    let out = allocate(store, target_app_id, &bytes)?;
    Ok(Change::create(out, bytes))
}

/// A spin-off carries the Brand Clan the source holds (`lineage.attached`) and the picture files its attach copied
/// ([`brand_logo_entry`]); a workspace with a file store carries those files as links, which the deck's carrier
/// (`ops::read::brand_upstream`, a read of the archive alone) cannot follow, so a deck made by Continue in wore the
/// Brand Clan's colours with no logo (UAT 5-tool run, 2026-11-26). They are put back inside, as attach puts them.
fn with_brand_logos_embedded(store: &dyn DocStore, bytes: Vec<u8>) -> HostResult<Vec<u8>> {
    let Some(blobs) = store.blobs() else {
        return Ok(bytes);
    };
    let clan = ClanFile::from_bytes(bytes.clone())?;
    let linked: Vec<(String, String)> = clan
        .manifest()
        .files
        .iter()
        .filter(|f| f.linked && f.path.starts_with("human/assets/brand/") && !f.path.contains(".."))
        .map(|f| (f.path.clone(), f.sha256.clone().unwrap_or_default()))
        .collect();
    let mut out = bytes;
    for (path, sha) in linked {
        let Ok(file) = crate::blobs::linked_bytes(blobs, &path, &sha) else {
            continue;
        };
        let now = ClanFile::from_bytes(out.clone())?;
        out = clan_sdk::patch_asset(&now, &path, file)?;
    }
    Ok(out)
}

/// A document spun off with `upstream` arrives with the source's pins and
/// findings merged into its own members, and the host owns the projection of
/// those (Contract 3 §5): it is built here, from the member bytes the new
/// document holds, so the first view of it can show what a cite names
/// without waiting for a write. Any other spin-off is returned as it came.
fn with_projection(bytes: Vec<u8>) -> HostResult<Vec<u8>> {
    let clan = ClanFile::from_bytes(bytes)?;
    if clan.manifest().carried().is_none() && clan.manifest().attached().is_empty() {
        return Ok(clan.raw_bytes().to_vec());
    }
    if !crate::view::stores_summary(&clan) {
        return without_projection(clan);
    }
    let member = |m: members::Member| -> HostResult<(Vec<serde_yaml::Value>, Vec<u8>)> {
        let bytes = clan.read_entry(m.path).unwrap_or_default();
        Ok((members::read_list(&clan, m)?, bytes))
    };
    let (facts, facts_bytes) = member(FACTS)?;
    let (findings, findings_bytes) = member(FINDINGS)?;
    let (sources, sources_bytes) = member(SOURCES)?;
    let projection = members::projection(
        &facts,
        &facts_bytes,
        &findings,
        &findings_bytes,
        members::projects_sources(&clan).then_some((sources.as_slice(), sources_bytes.as_slice())),
        &utc_seconds(&clan.manifest().updated_at),
    );
    let mut data: serde_yaml::Mapping = match clan.read_entry(DATA) {
        Ok(b) => {
            serde_yaml::from_slice(&b).map_err(|e| HostError::internal(format!("{DATA}: {e}")))?
        }
        Err(_) => serde_yaml::Mapping::new(),
    };
    data.insert(
        PROJECTION_KEY.into(),
        serde_yaml::to_value(&projection).map_err(|e| HostError::internal(e.to_string()))?,
    );
    let data = serde_yaml::to_string(&data).map_err(|e| HostError::internal(e.to_string()))?;
    let mut b = ClanBuilder::new(clan.manifest().clone());
    b.carry(&clan, |path| path != DATA)?;
    b.add_entry(DATA, data.into_bytes());
    Ok(b.build()?)
}

/// [`with_projection`] with `slim_summary` on: the summary is computed as it
/// is read, so any the document arrived with (the source's, now stale) is
/// dropped and none is built. A document with none is returned as it came.
fn without_projection(clan: ClanFile) -> HostResult<Vec<u8>> {
    let Ok(bytes) = clan.read_entry(DATA) else {
        return Ok(clan.raw_bytes().to_vec());
    };
    let mut data: serde_yaml::Mapping =
        serde_yaml::from_slice(&bytes).map_err(|e| HostError::internal(format!("{DATA}: {e}")))?;
    if data.remove(PROJECTION_KEY).is_none() {
        return Ok(clan.raw_bytes().to_vec());
    }
    let data = serde_yaml::to_string(&data).map_err(|e| HostError::internal(e.to_string()))?;
    let mut b = ClanBuilder::new(clan.manifest().clone());
    b.carry(&clan, |path| path != DATA)?;
    b.add_entry(DATA, data.into_bytes());
    Ok(b.build()?)
}

/// A stamp in the form the data schemas take (`…T…Z`, whole seconds, as the
/// host writes every other one); the manifest's own may carry nanoseconds and
/// an offset, which a brief's schema refuses at its next write.
fn utc_seconds(stamp: &str) -> String {
    chrono::DateTime::parse_from_rfc3339(stamp)
        .map(|t| t.with_timezone(&chrono::Utc))
        .unwrap_or_else(|_| chrono::Utc::now())
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string()
}

// ── Tenancy ─────────────────────────────────────────────────────────────────

/// The tenant a document says it belongs to: the org of the newest decision
/// in its chain that records one. `None` when no decision does — a document
/// made on the desktop, or never written under a scoped context.
///
/// The store a shell hands the host is already its tenant's; this is what
/// the document itself says, which is what a store that holds many tenants
/// (or a document carried in from elsewhere) has to be checked against.
fn tenant_of(clan: &ClanFile) -> Option<String> {
    chain_of(clan)
        .decisions
        .into_iter()
        .find_map(|d| d.scope.and_then(|s| s.org))
}

/// `clan` belongs to another tenant than the one `ctx` acts for. A context
/// with no tenant (the desktop, the browser) and a document that names none
/// are never foreign.
pub(crate) fn foreign(ctx: &Ctx, clan: &ClanFile) -> bool {
    match (&ctx.scope.org, tenant_of(clan)) {
        (Some(ours), Some(theirs)) => *ours != theirs,
        _ => false,
    }
}

pub(crate) fn chain_of(clan: &ClanFile) -> DecisionChain {
    clan.read_entry(CHAIN)
        .ok()
        .and_then(|b| DecisionChain::from_yaml(&b).ok())
        .unwrap_or_default()
}

// ── Parents, and what a child tells them (Contract 4 §7.4) ──────────────────

/// The document `document_id` names, as the store holds it for `ctx`, when
/// `child` carries it in `data.upstream`.
///
/// The direct parent is looked for first where the spin-off recorded it
/// (`lineage.parent_uri`, `doc:<DocId>@<version>`); a write to the child moves
/// its lineage on, so after that, and for a hoisted ancestor, the library is
/// searched by `document_id`. A fork branch of the parent shares its id and is
/// not the parent; a document of another tenant is skipped.
pub fn find_upstream(
    store: &dyn DocStore,
    ctx: &Ctx,
    child: &Document,
    document_id: &str,
) -> Option<Document> {
    if let Some(cat) = ready_catalog(store) {
        let card = find_upstream_card(store, cat, ctx, child, document_id, true)?;
        let doc = Document::load(store.parts(), card.id()).ok()?;
        let dm = doc.clan().manifest();
        let still = doc.clan().document_id() == document_id
            && dm.fork.is_none()
            && dm.document_type.as_deref() != Some("template")
            && !foreign(ctx, doc.clan());
        if still {
            return Some(doc);
        }
        // The card had fallen behind its file: put it right, then look as
        // the scan does.
        cat.refresh(store.parts(), &card.path);
    }
    find_upstream_scan(store, ctx, child, document_id)
}

/// The card of the document [`find_upstream`] finds, from the catalog alone:
/// the recorded parent first, then the documents with that id by path. On a
/// miss the documents directory is read again (`rescan`) and the lookup
/// retried once; a miss after that is logged `backref_miss`.
pub(crate) fn find_upstream_card(
    store: &dyn DocStore,
    cat: &Catalog,
    ctx: &Ctx,
    child: &Document,
    document_id: &str,
    rescan: bool,
) -> Option<Arc<Card>> {
    let m = child.clan().manifest();
    let recorded = m
        .carried()
        .filter(|c| c.document_id == document_id)
        .and(m.lineage.as_ref())
        .and_then(|l| parse_source_uri(&l.parent_uri).ok())
        .map(|(id, _)| id);
    let look = || {
        recorded
            .as_ref()
            .and_then(|r| cat.card(r.as_str()))
            .into_iter()
            .chain(cat.by_document_id(document_id))
            .filter(|c| c.path != child.id().as_str())
            .find(|c| c.document_id == document_id && !c.fork && !c.template && !c.foreign_to(ctx))
    };
    if let Some(c) = look() {
        return Some(c);
    }
    if !rescan {
        return None;
    }
    if store.catalog_rescan() > 0 {
        if let Some(c) = look() {
            return Some(c);
        }
    }
    log(&format!(
        "backref_miss: {document_id} (from {})",
        child.id()
    ));
    None
}

fn find_upstream_scan(
    store: &dyn DocStore,
    ctx: &Ctx,
    child: &Document,
    document_id: &str,
) -> Option<Document> {
    let m = child.clan().manifest();
    let recorded = m
        .carried()
        .filter(|c| c.document_id == document_id)
        .and(m.lineage.as_ref())
        .and_then(|l| parse_source_uri(&l.parent_uri).ok())
        .map(|(id, _)| id);
    recorded
        .into_iter()
        .chain(store.documents())
        .filter(|id| id != child.id())
        .find_map(|id| {
            let doc = Document::load(store.parts(), id).ok()?;
            let dm = doc.clan().manifest();
            let is_it = doc.clan().document_id() == document_id
                && dm.fork.is_none()
                && dm.document_type.as_deref() != Some("template")
                && !foreign(ctx, doc.clan());
            is_it.then_some(doc)
        })
}

/// The document and version a `lineage.parent_uri` names: only `doc:<id>@<version>`.
/// A document spun off before the library held every project (`clan-store:<id>`,
/// the relay-project form, `file:///...`) is refused, in words a person can use.
pub fn parse_source_uri(uri: &str) -> HostResult<(DocId, String)> {
    uri.strip_prefix("doc:")
        .and_then(|rest| rest.rsplit_once('@'))
        .filter(|(id, v)| !id.is_empty() && v.starts_with("sha256:"))
        .map(|(id, v)| (DocId::new(id), v.to_string()))
        .ok_or_else(|| {
            HostError::new(
                422,
                format!(
                    "This document was made before projects lived in the library (it names its source as \"{uri}\"), so its source cannot be followed. Start again from the original."
                ),
            )
        })
}

/// What a child decided about something it carried, as its parents are told
/// (Contract 4 §7.4).
#[derive(Debug, Clone)]
pub enum Backref {
    /// `/approve`: the child is locked, with every ancestor it carries in it.
    Used,
    /// `/resolve` of the contest `contest` carried from `upstream`, picking
    /// `chosen`.
    Resolved {
        upstream: String,
        contest: String,
        chosen: String,
    },
    /// `/verify` of `finding`, which the direct parent holds too.
    Verified { finding: String },
    /// `/attach` or `/attach/update`: `source` was linked into the child
    /// (`os-layer.md` §5.7), so it says where it is used.
    Linked { source: String },
    /// `/attach/detach`: the child let go of `source`.
    Unlinked { source: String },
}

/// One back-reference written: the parent, and the decision it now holds.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BackrefWritten {
    pub document_id: String,
    pub decision: String,
}

/// The backrefs `child`'s decision `decision` owes its parents, as changes to
/// them, without writing anything. `child` is the snapshot that holds the
/// decision. A parent the store does not hold for `ctx` gets none.
///
/// A backref changes the parent's chain and nothing else — not its data, its
/// members, its revision or its lock — so it is written to a locked parent
/// too, and needs no lease (§7.4, item 3).
pub fn backref_changes(
    store: &dyn DocStore,
    ctx: &Ctx,
    child: &Document,
    decision: &str,
    backref: &Backref,
) -> HostResult<Vec<(BackrefWritten, Change)>> {
    let clan = child.clan();
    let child_id = clan.document_id().to_string();
    let title = clan.manifest().title.clone();
    // The version the decision names: an approve records the one it
    // accepted; a resolve or a verify names none, so the version the child
    // is at with it.
    let version = chain_of(clan)
        .decisions
        .iter()
        .find(|d| d.id.as_deref() == Some(decision))
        .and_then(|d| d.version.clone())
        // A link's decision names the source's version it took; the backref
        // names the child's.
        .filter(|_| !matches!(backref, Backref::Linked { .. } | Backref::Unlinked { .. }))
        .unwrap_or_else(|| child.version().as_str().to_string());

    // (parent, action, target, rationale)
    let owed: Vec<(String, &str, String, String)> = match backref {
        Backref::Used => upstream_ids(child)
            .into_iter()
            .map(|up| {
                let rationale = format!("Used in locked \"{title}\" at {version}.");
                (up.clone(), "used", up, rationale)
            })
            .collect(),
        Backref::Resolved {
            upstream,
            contest,
            chosen,
        } => vec![(
            upstream.clone(),
            "resolved",
            format!("{upstream}#selection.contested[{contest}]"),
            format!("Resolved in \"{title}\": {chosen}."),
        )],
        Backref::Verified { finding } => clan
            .manifest()
            .carried()
            .map(|c| {
                (
                    c.document_id.clone(),
                    "verified",
                    format!("{}#findings[{finding}]", c.document_id),
                    format!("Verified in \"{title}\"."),
                )
            })
            .into_iter()
            .collect(),
        Backref::Linked { source } => vec![(
            source.clone(),
            "linked",
            source.clone(),
            format!("Linked into \"{title}\" at {version}."),
        )],
        Backref::Unlinked { source } => vec![(
            source.clone(),
            "unlinked",
            source.clone(),
            format!("Unlinked from \"{title}\"."),
        )],
    };

    let mut out = Vec::new();
    for (up, action, target, rationale) in owed {
        let Some(parent) = find_upstream(store, ctx, child, &up) else {
            continue;
        };
        if let Backref::Verified { finding } = backref {
            let holds = members::read_list(parent.clan(), FINDINGS)
                .unwrap_or_default()
                .iter()
                .any(|e| members::entry_id(e) == Some(finding.as_str()));
            if !holds {
                continue;
            }
        }
        let mut d = attributed(ctx, "", "backref");
        let id = new_decision_id();
        d.id = Some(id.clone());
        d.agent = "napkin-host".into();
        d.action = action.into();
        d.targets = vec![target];
        d.rationale = rationale;
        d.timestamp = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
        let mut from = serde_yaml::Mapping::new();
        from.insert("document_id".into(), child_id.clone().into());
        from.insert("decision".into(), decision.into());
        from.insert("version".into(), version.clone().into());
        d.extra
            .insert("from".into(), serde_yaml::Value::Mapping(from));
        let change = with_decision(&parent, d)?;
        out.push((
            BackrefWritten {
                document_id: up,
                decision: id,
            },
            change,
        ));
    }
    Ok(out)
}

/// [`backref_changes`], applied. Best effort: the child's decision has
/// already been written, and a parent that cannot take its backref does not
/// undo it — the failure is logged and that parent is left out of the list.
pub fn write_backrefs(
    store: &dyn DocStore,
    ctx: &Ctx,
    child: &Document,
    decision: &str,
    backref: &Backref,
) -> Vec<BackrefWritten> {
    let changes = match backref_changes(store, ctx, child, decision, backref) {
        Ok(c) => c,
        Err(e) => {
            log(&format!("backref: none written for {decision}: {e}"));
            return Vec::new();
        }
    };
    changes
        .into_iter()
        .filter_map(|(written, change)| match store.apply(&change) {
            Ok(_) => Some(written),
            Err(e) => {
                log(&format!(
                    "backref: {} not written: {e}",
                    written.document_id
                ));
                None
            }
        })
        .collect()
}

/// The keys of `child`'s `data.upstream`: every ancestor it carries.
fn upstream_ids(child: &Document) -> Vec<String> {
    crate::ops::read::data_raw(child)
        .get(UPSTREAM_KEY)
        .and_then(Value::as_object)
        .map(|o| o.keys().cloned().collect())
        .unwrap_or_default()
}

/// `doc` with `d` prepended to its chain and every other entry, the manifest
/// included, as it was.
fn with_decision(doc: &Document, d: Decision) -> HostResult<Change> {
    let clan = doc.clan();
    let mut chain = if clan.has_entry(CHAIN) {
        DecisionChain::from_yaml(&clan.read_entry(CHAIN)?)?
    } else {
        DecisionChain::default()
    };
    chain.prepend(d);
    let mut b = ClanBuilder::new(clan.manifest().clone());
    b.carry(clan, |path| path != CHAIN)?;
    b.add_entry(CHAIN, chain.to_yaml()?);
    doc.change(b.build()?)
}

/// `GET /upstream` for `doc`: what changed in each ancestor it carries since
/// it was spun off (Contract 4 §8.1, item 6), the ancestors as the store
/// holds them for `ctx`. A read: nothing is written.
pub fn upstream_status(store: &dyn DocStore, ctx: &Ctx, doc: &Document) -> Value {
    if let Some(cat) = ready_catalog(store) {
        return upstream_from_catalog(store, cat, ctx, doc);
    }
    crate::ops::read::upstream_status(doc, |id| find_upstream(store, ctx, doc, id))
}

/// [`upstream_status`] from the catalog's memo, keyed on the document's
/// version and the version each ancestor is at: a hit reads no bytes; a miss
/// reads only the ancestors it names. A parent written since makes its
/// children miss, so a child reads `changed` as soon as its parent moves.
fn upstream_from_catalog(store: &dyn DocStore, cat: &Catalog, ctx: &Ctx, doc: &Document) -> Value {
    let m = doc.clan().manifest();
    if m.carried().is_none() && m.attached().is_empty() {
        return crate::ops::read::upstream_status(doc, |_| None);
    }
    let path = doc.id().as_str();
    let version = doc.version().as_str();
    let org = ctx.scope.org.clone();
    let memo = cat
        .upstream_memo(path)
        .filter(|memo| memo.version == version && memo.org == org);
    if let Some(memo) = &memo {
        let at: Vec<Option<(String, String)>> = memo
            .ids
            .iter()
            .map(|id| {
                find_upstream_card(store, cat, ctx, doc, id, false)
                    .map(|c| (c.path.clone(), c.version.clone()))
            })
            .collect();
        if at == memo.parents {
            return (*memo.value).clone();
        }
    }
    let ids = match &memo {
        Some(memo) => memo.ids.clone(),
        None => crate::ops::read::upstream_ids_of(doc),
    };
    let mut parents = Vec::with_capacity(ids.len());
    let mut loaded: std::collections::HashMap<String, Document> = Default::default();
    for id in &ids {
        let found = find_upstream(store, ctx, doc, id);
        parents.push(
            found
                .as_ref()
                .map(|p| (p.id().to_string(), p.version().as_str().to_string())),
        );
        if let Some(p) = found {
            loaded.insert(id.clone(), p);
        }
    }
    let loaded = std::cell::RefCell::new(loaded);
    let value = crate::ops::read::upstream_status(doc, |id| loaded.borrow_mut().remove(id));
    cat.set_upstream_memo(
        path,
        UpstreamMemo {
            version: version.to_string(),
            org,
            ids,
            parents,
            value: Arc::new(value.clone()),
        },
    );
    value
}

/// `POST /upstream/update` for `doc`: take the direct parent's newer version
/// into this spin-off (Contract 4 §5.5, reversed for spin-offs 2026-11-09;
/// §8.1 item 8). One decision, `update_from_<parent noun>`, as the person in
/// `ctx`, targets the frozen copy and cites the parent at the version taken.
///
/// Refused `409` when `doc` was not spun off with `upstream`, when it is
/// locked (a locked version never changes; a new version takes the update),
/// or when the parent has not moved on; `404` when the store does not hold
/// the parent for `ctx`.
pub fn update_from_upstream(
    store: &dyn DocStore,
    ctx: &Ctx,
    doc: &Document,
) -> HostResult<crate::ops::Outcome> {
    update_from_upstream_of(store, ctx, doc, None)
}

/// `document_id` is what `doc` was made from (`lineage.carried`, a Continue in
/// or spin-off) and is not also linked to it: an Update on it takes the
/// parent's newer version (owner 2026-11-26, "Update refreshes the parent").
pub fn made_from_only(doc: &Document, document_id: &str) -> bool {
    let m = doc.clan().manifest();
    m.carried().is_some_and(|c| c.document_id == document_id)
        && !m
            .attached()
            .iter()
            .any(|a| a.carried.document_id == document_id)
}

/// [`update_from_upstream`], or, when `document_id` names a document linked
/// to this one (`lineage.attached`), take that one's newer version: the same
/// carry as `POST /attach/update`, one `update_from_<noun>` decision.
pub fn update_from_upstream_of(
    store: &dyn DocStore,
    ctx: &Ctx,
    doc: &Document,
    document_id: Option<&str>,
) -> HostResult<crate::ops::Outcome> {
    let clan = doc.clan();
    if let Some(id) = document_id {
        let made_from = clan
            .manifest()
            .carried()
            .is_some_and(|c| c.document_id == id);
        let linked = clan
            .manifest()
            .attached()
            .iter()
            .any(|a| a.carried.document_id == id);
        if linked && !made_from {
            return attach_update(store, ctx, doc, id);
        }
        if !made_from {
            return Err(HostError::conflict(format!(
                "{id} is neither what this was made from nor linked to it"
            )));
        }
    }
    let here = clan.document_id().to_string();
    let Some(carried) = clan.manifest().carried().cloned() else {
        return Err(HostError::conflict(
            "this document was not made from another one, so there is nothing to update from",
        ));
    };
    if let Some(lock) = crate::ops::review::lock_of(&chain_of(clan), &here) {
        return Err(HostError::conflict(format!(
            "the document was locked by {} at {}; a locked version keeps what it was made from",
            lock.actor.as_deref().unwrap_or(&lock.agent),
            lock.timestamp
        )));
    }
    let Some(parent) = find_upstream(store, ctx, doc, &carried.document_id) else {
        return Err(HostError::not_found(
            "the document this was made from is not in this workspace",
        ));
    };
    let status = upstream_status(store, ctx, doc);
    let direct = status["upstream"]
        .as_array()
        .and_then(|a| a.iter().find(|u| u["direct"] == true))
        .cloned()
        .unwrap_or(Value::Null);
    let taken_before = made_from_taken(doc, &carried.document_id);
    if direct["status"] != "changed" {
        // A repeat Update (a second click, another tab) is no error: it says it is current
        // (features/portals-update-feedback.clan).
        return Ok(crate::ops::Outcome::unchanged(serde_json::json!({
            "ok": true, "already": true,
            "document_id": carried.document_id,
            "title": parent.clan().manifest().title,
            "version": parent.version().as_str(),
            "taken": taken_before,
        })));
    }
    let since = decisions_after(parent.clan(), carried.last_decision.as_deref());

    let pm = parent.clan().manifest();
    let noun = pm
        .app
        .as_ref()
        .and_then(|a| a.home.as_ref())
        .and_then(|h| h.noun.first().cloned())
        // An app with no card on the home is named by its name.
        .or_else(|| pm.app.as_ref().map(|a| a.name.clone()))
        .unwrap_or_else(|| "document".into());
    let action = format!(
        "update_from_{}",
        noun.trim()
            .to_lowercase()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
            .collect::<String>()
    );
    let version = parent.version().as_str().to_string();
    let mut d = attributed(ctx, "", "edit");
    let id = new_decision_id();
    d.id = Some(id.clone());
    d.agent = "napkin-host".into();
    d.action = action.clone();
    d.version = Some(version.clone());
    d.targets = vec![format!("{here}#{UPSTREAM_KEY}.{}", carried.document_id)];
    // What it rests on: the parent's newest decision, the state taken.
    d.cites = chain_of(parent.clan())
        .decisions
        .iter()
        .find_map(|x| x.id.clone())
        .into_iter()
        .collect();
    d.rationale = format!(
        "Took the newer {noun} \"{}\" ({version}): {} decision(s) since this was made from it.",
        pm.title,
        direct["decisions_since"]
            .as_u64()
            .map_or("some".into(), |n| n.to_string())
    );
    d.timestamp = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let mut was = serde_yaml::Mapping::new();
    was.insert("data_sha256".into(), carried.data_sha256.clone().into());
    if let Some(last) = &carried.last_decision {
        was.insert("last_decision".into(), last.clone().into());
    }
    d.extra
        .insert("was".into(), serde_yaml::Value::Mapping(was));
    let undo = keep_for_undo(store, doc);
    if let Some(sha) = &undo {
        d.extra.insert(UNDO_BLOB.into(), sha.clone().into());
    }

    let taken = clan_sdk::take_upstream(clan, parent.clan(), d)?;
    let bytes = with_projection(taken.bytes)?;
    let change = doc.change(bytes)?;
    let reply = serde_json::json!({
        "ok": true,
        "decision": id,
        "action": action,
        "document_id": carried.document_id,
        "title": pm.title,
        "version": version,
        "decisions_taken": taken.decisions_taken,
        "from": taken_before,
        "to": taken_before + 1,
        "decisions_since": since.len(),
        "since": since,
        "last": carried.last_decision,
        "undo": undo.is_some(),
    });
    Ok(crate::ops::Outcome::changed(reply, change))
}

/// The decision field an Update writes naming the copy of the document as it was just before
/// (`sha256:<hex>` in the store's blobs), for `POST /upstream/undo`.
pub const UNDO_BLOB: &str = "undo_blob";

/// What Undo says when the document moved on after the update (features/portals-update-feedback.clan).
pub const UNDO_GONE: &str = "You've worked on it since; Undo is gone";

/// The ids of `source`'s decisions newer than `last` (the newest one a document took from it),
/// newest first, leaving out backrefs (another document saying it used or linked this one, no
/// news about it). Every id when `last` is absent or no longer in the chain.
pub fn decisions_after(source: &ClanFile, last: Option<&str>) -> Vec<String> {
    let mut out = Vec::new();
    for d in chain_of(source).decisions {
        let Some(id) = d.id else { continue };
        if Some(id.as_str()) == last {
            break;
        }
        if d.kind.as_deref() != Some("backref") {
            out.push(id);
        }
    }
    out
}

/// Which version of what `doc` was made from it holds, as a person counts them: 1 when made,
/// one more for each Update taken since.
fn made_from_taken(doc: &Document, carried_id: &str) -> u64 {
    let target = format!("{}#{UPSTREAM_KEY}.{carried_id}", doc.clan().document_id());
    1 + chain_of(doc.clan())
        .decisions
        .iter()
        .filter(|d| {
            d.agent == "napkin-host"
                && d.action.starts_with("update_from_")
                && d.targets.iter().any(|t| t == &target)
        })
        .count() as u64
}

/// Keep `doc`'s bytes as they are now in the store's blobs, pinned, before an Update writes over
/// them, so Undo can put them back. `None` on a store with no blobs (desktop, browser), or when
/// the copy could not be kept: the Update still goes ahead, without Undo.
// TODO(features/portals-update-feedback.clan): nothing unpins a copy whose Undo was never
// pressed; a sweep should let go of them after 24 h (an open question in the record).
fn keep_for_undo(store: &dyn DocStore, doc: &Document) -> Option<String> {
    let blobs = store.blobs()?;
    let kept = blobs.put(doc.bytes()).and_then(|sha| {
        blobs.pin(&sha)?;
        Ok(sha)
    });
    match kept {
        Ok(sha) => Some(sha),
        Err(e) => {
            log(&format!("undo: no copy kept for {}: {e}", doc.id()));
            None
        }
    }
}

/// `bytes` with `key: value` added to the extra fields of the newest decision `pick` chooses.
fn with_decision_extra(
    bytes: Vec<u8>,
    pick: impl Fn(&Decision) -> bool,
    key: &str,
    value: serde_yaml::Value,
) -> HostResult<Vec<u8>> {
    let clan = ClanFile::from_bytes(bytes.clone())?;
    let mut chain = chain_of(&clan);
    let Some(d) = chain.decisions.iter_mut().find(|d| pick(d)) else {
        return Ok(bytes);
    };
    d.extra.insert(key.into(), value);
    let mut b = ClanBuilder::new(clan.manifest().clone());
    b.carry(&clan, |path| path != CHAIN)?;
    b.add_entry(CHAIN, chain.to_yaml()?);
    Ok(b.build()?)
}

/// `POST /attach/update` (and `/upstream/update {document_id}` on a linked document): take the
/// linked document's newer version, or say it is current already (`200 {already: true}`), never
/// `409` for a repeat click (features/portals-update-feedback.clan). Not linked, a locked
/// document and a process are still refused, as [`attach_change`] refuses them.
pub fn attach_update(
    store: &dyn DocStore,
    ctx: &Ctx,
    doc: &Document,
    source_document_id: &str,
) -> HostResult<crate::ops::Outcome> {
    let held = doc
        .clan()
        .manifest()
        .attached()
        .iter()
        .find(|a| a.carried.document_id == source_document_id)
        .cloned();
    if let Some(a) = held.filter(|_| ctx.actor.is_human() && locked_error(doc.clan()).is_none()) {
        let source = find_source(store, ctx, doc, source_document_id)?;
        if linked_status(&a, &source) != "changed" {
            return Ok(crate::ops::Outcome::unchanged(serde_json::json!({
                "ok": true, "already": true,
                "document_id": source_document_id,
                "title": source.clan().manifest().title,
                "version": source.version().as_str(),
                "taken": a.taken.unwrap_or(1),
                "kit_version": a.version,
            })));
        }
    }
    let (change, reply) = attach_change(store, ctx, doc, source_document_id, AttachMode::Update)?;
    Ok(crate::ops::Outcome::changed(reply, change))
}

/// `POST /upstream/undo {decision}`: put back what `doc` held before the Update `decision`, as a
/// new change with one `undo_<action>` decision, while nothing was done to it since. Refused
/// `409` ([`UNDO_GONE`]) once anything newer is in its chain, when the Update kept no copy, or the
/// copy is gone; `404` for a decision it does not hold. The reply's `blob` is the copy, for the
/// caller to unpin once the change is written.
pub fn undo_update(
    store: &dyn DocStore,
    ctx: &Ctx,
    doc: &Document,
    decision_id: &str,
) -> HostResult<crate::ops::Outcome> {
    if !ctx.actor.is_human() {
        return Err(HostError::new(
            403,
            format!("only a person can undo an update; {} is not one", ctx.actor),
        ));
    }
    if let Some(e) = locked_error(doc.clan()) {
        return Err(e);
    }
    let chain = chain_of(doc.clan());
    let Some(at) = chain
        .decisions
        .iter()
        .position(|d| d.id.as_deref() == Some(decision_id))
    else {
        return Err(HostError::not_found("no such update in this document"));
    };
    let update = &chain.decisions[at];
    let Some(sha) = update
        .extra
        .get(UNDO_BLOB)
        .and_then(|v| v.as_str())
        .map(String::from)
    else {
        return Err(HostError::conflict(
            "That update kept no copy to go back to, so it cannot be undone",
        ));
    };
    // The seeds an attach writes sit above its marker; anything else newer is work done since.
    let since = chain.decisions[..at]
        .iter()
        .any(|d| !(d.agent == clan_sdk::ATTACH_AGENT && d.action == "seed"));
    if since {
        return Err(HostError::conflict(UNDO_GONE));
    }
    let blobs = store
        .blobs()
        .ok_or_else(|| HostError::conflict(UNDO_GONE))?;
    let old = blobs
        .get(&sha)
        .map_err(|_| HostError::conflict(UNDO_GONE))?;
    let before = ClanFile::from_bytes(old)?;
    if before.document_id() != doc.clan().document_id() {
        return Err(HostError::conflict(UNDO_GONE));
    }
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let mut u = attributed(ctx, "", "edit");
    let id = new_decision_id();
    u.id = Some(id.clone());
    u.agent = "napkin-host".into();
    u.action = format!("undo_{}", update.action);
    u.targets = update.targets.clone();
    u.cites = vec![decision_id.to_string()];
    u.rationale = "Undid the update: back to what it held before.".into();
    u.timestamp = now.clone();
    let mut back = chain_of(&before);
    back.prepend(u.clone());
    let mut m = before.manifest().clone();
    m.next_revision();
    m.updated_at = now;
    let mut b = ClanBuilder::new(m);
    b.carry(&before, |path| path != CHAIN)?;
    b.add_entry(CHAIN, back.to_yaml()?);
    let mut change = doc.change(b.build()?)?;
    change.decisions = vec![u];
    change.events.push(crate::event::HostEvent::DataChanged(
        serde_json::json!({ "ok": true, "source": "undo", "decision": id }),
    ));
    let document_id = update
        .targets
        .first()
        .and_then(|t| t.split_once(&format!("#{UPSTREAM_KEY}.")))
        .map(|(_, id)| id.to_string());
    let reply = serde_json::json!({
        "ok": true, "decision": id, "action": format!("undo_{}", update.action),
        "undid": decision_id, "document_id": document_id, "blob": sha,
    });
    Ok(crate::ops::Outcome::changed(reply, change))
}

/// `GET /upstream/story?document_id=&since=`: the Decisions story of a document `doc` was made
/// from or links, only its rows after `since` when given (Portals' What changed). `404` when the
/// store does not hold it for `ctx`.
pub fn source_story(
    store: &dyn DocStore,
    ctx: &Ctx,
    doc: &Document,
    document_id: &str,
    since: Option<&str>,
) -> HostResult<Value> {
    let ids = crate::ops::read::upstream_ids_of(doc);
    if !ids.iter().any(|i| i == document_id) {
        return Err(HostError::not_found(format!(
            "{document_id} is neither what this was made from nor linked to it"
        )));
    }
    let Some(src) = find_upstream(store, ctx, doc, document_id) else {
        return Err(HostError::not_found(
            "that document is not in this workspace",
        ));
    };
    let dv = crate::ops::decisions::decisions_for(&src, None)?;
    let built = crate::ops::story::build(&src, &dv);
    Ok(serde_json::json!(built.for_viewer_since(
        &dv,
        Some(ctx.actor.as_str()),
        since
    )))
}

/// `/cite` for `doc`: the source card for each of `refs` (OS-layer contract
/// §8.3), an upstream document's title and app as the store holds it for
/// `ctx`. A read: nothing is written.
pub fn source_cards(
    store: &dyn DocStore,
    ctx: &Ctx,
    doc: &Document,
    refs: &[String],
) -> HostResult<std::collections::BTreeMap<String, crate::ops::decisions::SourceCard>> {
    crate::ops::decisions::source_cards(doc, refs, |id| find_upstream(store, ctx, doc, id))
}

// ── Links: attach (os-layer §5.7) ───────────────────────────────────────────
//
// A document takes another existing one in beside its own work: a research
// in a brief, a brief in a research, either in a deck or a production. The
// SDK's `attach` does the carry; this is what the host adds: who may, which
// documents are on offer, the attribution, the projection the host owns, and
// what links point at a document (`GET /related`).

/// A document the open one could link, offered by `GET /attach-targets`.
#[derive(Debug, Clone, Serialize)]
pub struct AttachTarget {
    pub app_id: String,
    pub app_name: String,
    pub document_id: String,
    pub title: String,
    /// The source's `kit.version`, when it declares one.
    pub version: Option<u64>,
    /// Where the shell opens it.
    pub path: String,
    pub updated_at: String,
    /// The open document has it linked now.
    pub attached: bool,
    /// The app lets a document hold more than one of this app at once.
    pub many: bool,
    /// The open document is locked: a link would be refused, and the shell
    /// says why rather than offer it.
    pub locked: bool,
    /// The version the open document holds of it (`lineage.attached[].version`)
    /// when it is linked; a newer `version` than this is what Update takes.
    pub held_version: Option<u64>,
    /// It is its client's default Brand Clan (`default_brand_clan` on the
    /// client record): what new work of that client starts on.
    pub default: bool,
    /// For a Brand Clan: its first colours (`visual.colours[].hex`, at most
    /// three, in its own order), so a picker can show each look (mock e2).
    /// Empty for anything else.
    pub swatches: Vec<String>,
    /// Who the target is for, as the library names it: the registry's id and
    /// name, else the name its own manifest carries. `null` when it has none.
    pub client: Option<clan_sdk::ClientRef>,
}

/// A Brand Clan's first colours, at most three, as `#RRGGBB`.
pub(crate) fn brand_swatches(clan: &ClanFile) -> Vec<String> {
    let Some(data) = clan
        .read_entry(DATA)
        .ok()
        .and_then(|b| serde_yaml::from_slice::<serde_yaml::Value>(&b).ok())
    else {
        return Vec::new();
    };
    data.get("visual")
        .and_then(|v| v.get("colours"))
        .and_then(|c| c.as_sequence())
        .map(|cs| {
            cs.iter()
                .filter_map(|c| c.get("hex").and_then(|h| h.as_str()))
                .filter(|h| h.len() == 7 && h.starts_with('#'))
                .take(3)
                .map(|h| h.to_uppercase())
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) fn kit_version(clan: &ClanFile) -> Option<u64> {
    let data: serde_yaml::Value = serde_yaml::from_slice(&clan.read_entry(DATA).ok()?).ok()?;
    data.get("kit")?.get("version")?.as_u64()
}

/// The documents of this tenant that the open document's app lets be linked
/// (`app.attach.accepts`), by title. Empty when the app declares none. A fork
/// branch, a template, another tenant's document, the document itself and
/// what it was made from are never offered.
/// The Brand Clan app (`ie.napkin.brand`).
pub const BRAND_APP_ID: &str = "ie.napkin.brand";

pub fn attach_targets(store: &dyn DocStore, ctx: &Ctx, doc: &Document) -> Vec<AttachTarget> {
    let manifest = doc.clan().manifest();
    let spec = manifest
        .app
        .as_ref()
        .and_then(|a| a.attach.clone())
        .unwrap_or_default();
    if spec.accepts.is_empty() {
        return Vec::new();
    }
    if let Some(cat) = ready_catalog(store) {
        let key = AttachKey {
            version: doc.version().as_str().to_string(),
            org: ctx.scope.org.clone(),
            apps: spec
                .accepts
                .iter()
                .map(|a| (a.clone(), cat.app_gen(a)))
                .collect(),
            registry: registry_key(store, cat),
        };
        let path = doc.id().as_str();
        if let Some(hit) = cat.attach_memo(path, &key) {
            return (*hit).clone();
        }
        let out = attach_targets_from_cards(store, cat, ctx, doc, &spec);
        cat.set_attach_memo(path, key, Arc::new(out.clone()));
        return out;
    }
    let here = manifest.document_id().to_string();
    let here_client = manifest.client.as_ref().map(|c| c.id.clone());
    let made_from = manifest.carried().map(|c| c.document_id.clone());
    let attached: Vec<String> = manifest
        .attached()
        .iter()
        .map(|a| a.carried.document_id.clone())
        .collect();
    let held: std::collections::HashMap<String, Option<u64>> = manifest
        .attached()
        .iter()
        .map(|a| (a.carried.document_id.clone(), a.version))
        .collect();
    let locked = locked_error(doc.clan()).is_some();
    // Client names are resolved from the registry, as the library does, so a
    // renamed client reads the same here as on the desk.
    let registry: std::collections::HashMap<String, crate::clients::ClientRecord> =
        crate::clients::list(store, true)
            .map(|l| l.into_iter().map(|c| (c.id.clone(), c)).collect())
            .unwrap_or_default();
    let mut out: Vec<AttachTarget> = store
        .documents()
        .into_iter()
        .filter(|id| id != doc.id())
        .filter_map(|id| {
            let d = Document::load(store.parts(), id).ok()?;
            let m = d.clan().manifest();
            let app = m.app.as_ref()?;
            let document_id = m.document_id().to_string();
            if m.fork.is_some()
                || m.document_type.as_deref() == Some("template")
                || !spec.accepts.contains(&app.app_id)
                || document_id == here
                || Some(&document_id) == made_from.as_ref()
                || foreign(ctx, d.clan())
                // A Brand Clan belongs to one client: a document of a client
                // is offered only that client's Brand Clans.
                || (app.app_id == BRAND_APP_ID
                    && here_client.is_some()
                    && m.client.as_ref().map(|c| &c.id) != here_client.as_ref())
            {
                return None;
            }
            let d_path = d.id().to_string();
            let default = m
                .client
                .as_ref()
                .and_then(|r| registry.get(&r.id))
                .and_then(|rec| rec.default_brand_clan.as_deref())
                .is_some_and(|d| d == document_id || d == d_path.as_str());
            Some(AttachTarget {
                app_id: app.app_id.clone(),
                app_name: app.name.clone(),
                held_version: held.get(&document_id).copied().flatten(),
                default,
                swatches: if app.app_id == BRAND_APP_ID {
                    brand_swatches(d.clan())
                } else {
                    Vec::new()
                },
                attached: attached.contains(&document_id),
                many: spec.many.contains(&app.app_id),
                locked,
                document_id,
                title: m.title.clone(),
                version: kit_version(d.clan()),
                path: d.id().to_string(),
                updated_at: m.updated_at.clone(),
                client: m.client.clone().map(|r| match registry.get(&r.id) {
                    Some(rec) => rec.as_ref(),
                    None => r,
                }),
            })
        })
        .collect();
    out.sort_by_key(|a| a.title.to_lowercase());
    out
}

/// [`attach_targets`] from cards: the accepted apps' documents, filtered by
/// the same rules on card fields. No document is opened, no hash or
/// signature checked, no data parsed.
fn attach_targets_from_cards(
    store: &dyn DocStore,
    cat: &Catalog,
    ctx: &Ctx,
    doc: &Document,
    spec: &clan_sdk::AttachSpec,
) -> Vec<AttachTarget> {
    let manifest = doc.clan().manifest();
    let here = manifest.document_id().to_string();
    let here_client = manifest.client.as_ref().map(|c| c.id.clone());
    let made_from = manifest.carried().map(|c| c.document_id.clone());
    let held: std::collections::HashMap<String, Option<u64>> = manifest
        .attached()
        .iter()
        .map(|a| (a.carried.document_id.clone(), a.version))
        .collect();
    let locked = locked_error(doc.clan()).is_some();
    let registry = registry_of(store);
    let empty = std::collections::HashMap::new();
    let registry = registry.as_ref().as_ref().unwrap_or(&empty);
    let mut seen = std::collections::BTreeSet::new();
    let mut out = Vec::new();
    for app in &spec.accepts {
        if !seen.insert(app.as_str()) {
            continue;
        }
        for c in cat.by_app(app) {
            if c.path == doc.id().as_str()
                || c.fork
                || c.template
                || c.document_id == here
                || Some(&c.document_id) == made_from.as_ref()
                || c.foreign_to(ctx)
                || (app == BRAND_APP_ID
                    && here_client.is_some()
                    && c.client.as_ref().map(|r| &r.id) != here_client.as_ref())
            {
                continue;
            }
            let default = c
                .client
                .as_ref()
                .and_then(|r| registry.get(&r.id))
                .and_then(|rec| rec.default_brand_clan.as_deref())
                .is_some_and(|d| d == c.document_id || d == c.path.as_str());
            out.push(AttachTarget {
                app_id: app.clone(),
                app_name: c.app_name.clone().unwrap_or_default(),
                held_version: held.get(&c.document_id).copied().flatten(),
                default,
                swatches: if app == BRAND_APP_ID {
                    c.swatches.clone()
                } else {
                    Vec::new()
                },
                attached: held.contains_key(&c.document_id),
                many: spec.many.contains(app),
                locked,
                document_id: c.document_id.clone(),
                title: c.title.clone(),
                version: c.kit_version,
                path: c.path.clone(),
                updated_at: c.updated_at.clone(),
                client: c.client.clone().map(|r| match registry.get(&r.id) {
                    Some(rec) => rec.as_ref(),
                    None => r,
                }),
            });
        }
    }
    out.sort_by(|a, b| {
        a.title
            .to_lowercase()
            .cmp(&b.title.to_lowercase())
            .then_with(|| a.path.cmp(&b.path))
    });
    out
}

/// Which of the two the caller means. `/attach` never silently updates and
/// `/attach/update` never silently attaches: each says `409` when the
/// document is not in the state the verb is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AttachMode {
    Attach,
    Update,
}

pub(crate) fn locked_error(clan: &ClanFile) -> Option<HostError> {
    crate::ops::review::lock_of(&chain_of(clan), clan.document_id()).map(|d| {
        HostError::conflict(format!(
            "\"{}\" was locked by {} at {}; a locked version keeps what it holds. \
             Reopen it, or make a new version, to link to it",
            clan.manifest().title,
            d.actor.as_deref().unwrap_or(&d.agent),
            d.timestamp
        ))
    })
}

/// A person's decision, as the chain says: the attach's own entries carry the
/// actor and the org the shell resolved, as every attributed write does, and
/// the seeds keep the process that made them.
fn attribute_attach(bytes: Vec<u8>, before: &ClanFile, ctx: &Ctx) -> HostResult<Vec<u8>> {
    let clan = ClanFile::from_bytes(bytes)?;
    let old: std::collections::BTreeSet<String> = chain_of(before)
        .decisions
        .into_iter()
        .filter_map(|d| d.id)
        .collect();
    let mut chain = chain_of(&clan);
    let who = attributed(ctx, "", "edit");
    for d in &mut chain.decisions {
        let is_new = d.id.as_ref().is_some_and(|id| !old.contains(id));
        let is_ours = d.agent == clan_sdk::ATTACH_AGENT && d.action != "seed";
        if is_new && is_ours {
            d.kind = who.kind.clone();
            d.actor = who.actor.clone();
            d.handler = who.handler.clone();
            d.backend = who.backend.clone();
            d.scope = who.scope.clone();
        } else if is_new && d.agent == clan_sdk::ATTACH_AGENT {
            // A seed: the process made it, for the person; the org is theirs.
            d.scope = who.scope.clone();
        }
    }
    let mut b = ClanBuilder::new(clan.manifest().clone());
    b.carry(&clan, |path| path != CHAIN)?;
    b.add_entry(CHAIN, chain.to_yaml()?);
    Ok(b.build()?)
}

/// The decisions `after` holds that `before` did not, by id, newest first.
/// An attach carries the source's decisions behind the document's own, so the
/// leading entries are not the new ones.
fn new_decisions(before: &ClanFile, after: &ClanFile) -> Vec<Decision> {
    let old: std::collections::BTreeSet<String> = chain_of(before)
        .decisions
        .into_iter()
        .filter_map(|d| d.id)
        .collect();
    chain_of(after)
        .decisions
        .into_iter()
        .filter(|d| d.id.as_ref().is_some_and(|id| !old.contains(id)))
        .collect()
}

/// The document `document_id` as the store holds it for `ctx`, to link.
pub(crate) fn find_source(
    store: &dyn DocStore,
    ctx: &Ctx,
    doc: &Document,
    document_id: &str,
) -> HostResult<Document> {
    if let Some(cat) = ready_catalog(store) {
        let look = || {
            cat.by_document_id(document_id)
                .into_iter()
                .find(|c| c.path != doc.id().as_str() && !c.fork && !c.template)
        };
        let card = look().or_else(|| (store.catalog_rescan() > 0).then(look).flatten());
        let Some(card) = card else {
            log(&format!("backref_miss: {document_id} (from {})", doc.id()));
            return Err(HostError::not_found(format!(
                "no document {document_id} in this workspace to link"
            )));
        };
        if card.foreign_to(ctx) {
            return Err(HostError::new(
                403,
                format!(
                    "\"{}\" belongs to another workspace; a link stays in the workspace it starts in",
                    card.title
                ),
            ));
        }
        if let Ok(d) = Document::load(store.parts(), card.id()) {
            let m = d.clan().manifest();
            if m.document_id() == document_id
                && m.fork.is_none()
                && m.document_type.as_deref() != Some("template")
                && !foreign(ctx, d.clan())
            {
                return Ok(d);
            }
        }
        // The card had fallen behind its file: put it right, then look as
        // the scan does.
        cat.refresh(store.parts(), &card.path);
    }
    for id in store.documents() {
        if &id == doc.id() {
            continue;
        }
        let Ok(d) = Document::load(store.parts(), id) else {
            continue;
        };
        let m = d.clan().manifest();
        if m.document_id() != document_id
            || m.fork.is_some()
            || m.document_type.as_deref() == Some("template")
        {
            continue;
        }
        if foreign(ctx, d.clan()) {
            return Err(HostError::new(
                403,
                format!(
                    "\"{}\" belongs to another workspace; a link stays in the workspace it starts in",
                    m.title
                ),
            ));
        }
        return Ok(d);
    }
    Err(HostError::not_found(format!(
        "no document {document_id} in this workspace to link"
    )))
}

/// The change that links (or updates, or replaces) `source_document_id` into
/// `doc`, and the reply that says what it did. Refused: a context that is not
/// a person (`403`), a locked document (`409`), another workspace's source
/// (`403`), a source the document's app does not accept (`422`), and the verb
/// not matching the state (`409`: attach of what is linked, update of what is
/// not linked or has not moved).
pub fn attach_change(
    store: &dyn DocStore,
    ctx: &Ctx,
    doc: &Document,
    source_document_id: &str,
    mode: AttachMode,
) -> HostResult<(Change, Value)> {
    if !ctx.actor.is_human() {
        return Err(HostError::new(
            403,
            format!(
                "only a person can link a document; {} is not one",
                ctx.actor
            ),
        ));
    }
    if let Some(e) = locked_error(doc.clan()) {
        return Err(e);
    }
    let source = find_source(store, ctx, doc, source_document_id)?;
    let held = doc
        .clan()
        .manifest()
        .attached()
        .iter()
        .find(|a| a.carried.document_id == source_document_id);
    match (mode, held) {
        (AttachMode::Attach, Some(_)) => {
            return Err(HostError::conflict(
                "that document is linked already; update it to take its newer version",
            ))
        }
        (AttachMode::Update, None) => {
            return Err(HostError::conflict(
                "that document is not linked; link it first",
            ))
        }
        (AttachMode::Update, Some(a)) if linked_status(a, &source) != "changed" => {
            return Err(HostError::conflict(format!(
                "\"{}\" has not changed since it was linked",
                source.clan().manifest().title
            )));
        }
        _ => {}
    }
    let held = held.cloned();
    let undo = match (mode, &held) {
        (AttachMode::Update, Some(_)) => keep_for_undo(store, doc),
        _ => None,
    };
    let since = held
        .as_ref()
        .map(|a| decisions_after(source.clan(), a.carried.last_decision.as_deref()));
    let out = clan_sdk::attach(doc.clan(), source.clan())?;
    let bytes = with_projection(out.bytes)?;
    // A Brand Clan's logo and example files travel with its frozen copy: attach takes shared/data.yaml only, so the
    // files its pictures name are copied too, for the deck to place.
    let bytes = with_brand_logos(store, source.clan(), source_document_id, bytes)?;
    let bytes = attribute_attach(bytes, doc.clan(), ctx)?;
    let bytes = match &undo {
        Some(sha) => with_decision_extra(
            bytes,
            |d| d.agent == clan_sdk::ATTACH_AGENT && d.action != "seed",
            UNDO_BLOB,
            sha.clone().into(),
        )?,
        None => bytes,
    };
    let after = ClanFile::from_bytes(bytes.clone())?;
    let mut change = doc.change(bytes)?;
    change.decisions = new_decisions(doc.clan(), &after);
    let marker = chain_of(&after)
        .decisions
        .into_iter()
        .find(|d| d.agent == clan_sdk::ATTACH_AGENT && d.action != "seed");
    let decision = marker.as_ref().and_then(|d| d.id.clone());
    let action = marker.map(|d| d.action);
    change.events.push(crate::event::HostEvent::DataChanged(
        serde_json::json!({ "ok": true, "source": "attach", "decision": decision }),
    ));
    let verb = match out.verb {
        clan_sdk::AttachVerb::Attached => "attached",
        clan_sdk::AttachVerb::Updated => "updated",
        clan_sdk::AttachVerb::Replaced => "replaced",
    };
    let mut reply = serde_json::json!({
        "ok": true, "verb": verb, "decision": decision, "action": action,
        "document_id": source_document_id,
        "title": source.clan().manifest().title,
        "attached": out.record, "seeded": out.seeded, "kept": out.kept,
        "carried_decisions": out.carried_decisions,
    });
    if let (Some(a), Some(since)) = (&held, since) {
        reply["from"] = serde_json::json!(a.taken.unwrap_or(1));
        reply["to"] = serde_json::json!(out.record.taken);
        // A kit (Brand Clan, Style Pack) is counted by its own published version everywhere else in
        // Portals ("v2 · changed since"), so the Update says the same numbers (UAT, 2026-12-12).
        if out.record.version.is_some() {
            reply["kit_from"] = serde_json::json!(a.version);
            reply["kit_version"] = serde_json::json!(out.record.version);
        }
        reply["version"] = serde_json::json!(source.version().as_str());
        reply["decisions_since"] = serde_json::json!(since.len());
        reply["since"] = serde_json::json!(since);
        reply["last"] = serde_json::json!(a.carried.last_decision);
        reply["undo"] = serde_json::json!(undo.is_some());
    }
    Ok((change, reply))
}

/// Where a Brand Clan picture file sits in a work document that holds it: `human/assets/brand/<brand document id>/<file name>`.
/// The deck reads logos and example pictures from here (contract brand-clan.md section 8).
pub fn brand_logo_entry(brand_document_id: &str, asset: &str) -> String {
    let name = asset.rsplit('/').next().unwrap_or(asset);
    format!("human/assets/brand/{brand_document_id}/{name}")
}

/// Copy the files a Brand Clan's published logos and imagery examples name into `bytes` (the work document after
/// attach), under [`brand_logo_entry`]. Anything that is not a Brand Clan, or a picture whose file cannot be read, is left
/// as it is: the copy never blocks a link. A linked file is read from the store's blobs.
fn with_brand_logos(
    store: &dyn DocStore,
    source: &ClanFile,
    source_id: &str,
    bytes: Vec<u8>,
) -> HostResult<Vec<u8>> {
    let is_brand = source
        .manifest()
        .app
        .as_ref()
        .is_some_and(|a| a.app_id == BRAND_APP_ID);
    if !is_brand {
        return Ok(bytes);
    }
    let Some(data) = source
        .read_entry(DATA)
        .ok()
        .and_then(|b| serde_yaml::from_slice::<serde_yaml::Value>(&b).ok())
    else {
        return Ok(bytes);
    };
    let mut assets: Vec<String> = data
        .get("visual")
        .and_then(|v| v.get("logos"))
        .and_then(|l| l.as_sequence())
        .map(|ls| {
            ls.iter()
                .filter_map(|l| l.get("asset").and_then(|a| a.as_str()).map(String::from))
                .filter(|a| a.starts_with("human/assets/") && !a.contains(".."))
                .collect()
        })
        .unwrap_or_default();
    assets.extend(
        data.get("imagery")
            .and_then(|v| v.get("examples"))
            .and_then(|l| l.as_sequence())
            .into_iter()
            .flatten()
            .filter_map(|item| item.get("asset").and_then(|a| a.as_str()).map(String::from))
            .filter(|a| a.starts_with("human/assets/") && !a.contains("..")),
    );
    let mut out = bytes;
    for asset in assets {
        let file = match source.manifest().file_by_path(&asset) {
            Some(f) if f.linked => store.blobs().and_then(|b| {
                crate::blobs::linked_bytes(b, &asset, f.sha256.as_deref().unwrap_or("")).ok()
            }),
            _ => source.read_entry(&asset).ok(),
        };
        let Some(file) = file else { continue };
        let now = ClanFile::from_bytes(out.clone())?;
        out = clan_sdk::patch_asset(&now, &brand_logo_entry(source_id, &asset), file)?;
    }
    Ok(out)
}

/// The change that unlinks `which` (a source's `document_id`, or the
/// `app_id` of the one source of that app) from `doc`.
pub fn detach_change(ctx: &Ctx, doc: &Document, which: &str) -> HostResult<(Change, Value)> {
    if !ctx.actor.is_human() {
        return Err(HostError::new(
            403,
            format!(
                "only a person can unlink a document; {} is not one",
                ctx.actor
            ),
        ));
    }
    if let Some(e) = locked_error(doc.clan()) {
        return Err(e);
    }
    let out =
        clan_sdk::detach(doc.clan(), which).map_err(|e| HostError::conflict(e.to_string()))?;
    let bytes = with_projection(out.bytes)?;
    let bytes = attribute_attach(bytes, doc.clan(), ctx)?;
    let after = ClanFile::from_bytes(bytes.clone())?;
    let mut change = doc.change(bytes)?;
    change.decisions = new_decisions(doc.clan(), &after);
    let decision = change.decisions.first().and_then(|d| d.id.clone());
    change.events.push(crate::event::HostEvent::DataChanged(
        serde_json::json!({ "ok": true, "source": "detach", "decision": decision }),
    ));
    let reply = serde_json::json!({
        "ok": true, "decision": decision, "action": "detach",
        "document_id": out.record.carried.document_id,
        "detached": out.record, "unseeded": out.unseeded,
    });
    Ok((change, reply))
}

/// `current` when each hash `a` took is the hash of `source`'s entry now
/// (absent on both sides is equal), else `changed`. A backref written to the
/// source changes only its chain, so it never makes it `changed`.
pub fn linked_status(a: &clan_sdk::Attached, source: &Document) -> &'static str {
    let c = source.clan();
    let now = |p: &str| {
        c.read_entry(p)
            .ok()
            .map(|b| clan_sdk::hash::sha256_prefixed(&b))
    };
    let same = now(DATA).as_deref() == Some(a.carried.data_sha256.as_str())
        && now(FACTS.path) == a.carried.facts_sha256
        && now(FINDINGS.path) == a.carried.findings_sha256
        && now(SOURCES.path) == a.carried.sources_sha256;
    if same {
        "current"
    } else {
        "changed"
    }
}

/// `GET /related` for `doc`: what it was made from and what is linked into it
/// (`upstream`), and what was made from it or links it (`downstream`), each
/// `{document_id, title, app_id, path, how, version?, taken?, kit_version?, status?, lock_number?}`
/// (`kit_version`: a linked kit's own `kit.version` held; `lock_number`: the "v2" a locked one is at, null when not locked). `how` is
/// `made_from`, `linked` (upstream) or `made_into`, `linked_in` (downstream).
/// A read of manifests only: nothing is written, no data is parsed past the
/// manifest for the downstream half.
pub fn related(store: &dyn DocStore, ctx: &Ctx, doc: &Document) -> Value {
    let here = doc.clan().document_id().to_string();
    let status = upstream_status(store, ctx, doc);
    let upstream: Vec<Value> = status["upstream"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|u| u["how"] == "made_from" || u["how"] == "linked")
        .map(|u| {
            serde_json::json!({
                "document_id": u["document_id"], "title": u["title"], "app_id": u["app_id"],
                "path": u["path"], "how": u["how"], "version": u["version"], "noun": u["noun"],
                "taken": u["taken"], "kit_version": u["kit_version"], "status": u["status"],
                "lock_number": u["lock_number"],
                "decisions_since": u["decisions_since"],
            })
        })
        .collect();
    let mut downstream = Vec::new();
    if let Some(cat) = ready_catalog(store) {
        for c in cat.children_of(&here) {
            if c.path == doc.id().as_str() || c.fork || c.template || c.foreign_to(ctx) {
                continue;
            }
            let how = if c.carried.as_ref().is_some_and(|p| p.document_id == here) {
                "made_into"
            } else if c.attached.iter().any(|a| a.document_id == here) {
                "linked_in"
            } else {
                continue;
            };
            downstream.push(serde_json::json!({
                "document_id": c.document_id, "title": c.title,
                "app_id": c.app_id,
                "noun": c.noun,
                "path": c.path, "how": how, "updated_at": c.updated_at,
            }));
        }
        downstream.sort_by(|a, b| b["updated_at"].as_str().cmp(&a["updated_at"].as_str()));
        return serde_json::json!({ "document_id": here, "upstream": upstream, "downstream": downstream });
    }
    for id in store.documents() {
        if &id == doc.id() {
            continue;
        }
        let Ok(bytes) = store.read(&id) else { continue };
        let Ok(clan) = ClanFile::from_bytes(bytes) else {
            continue;
        };
        let m = clan.manifest();
        if m.fork.is_some() || m.document_type.as_deref() == Some("template") || foreign(ctx, &clan)
        {
            continue;
        }
        let how = if m.carried().is_some_and(|c| c.document_id == here) {
            "made_into"
        } else if m.attached().iter().any(|a| a.carried.document_id == here) {
            "linked_in"
        } else {
            continue;
        };
        let app = m.app.as_ref();
        downstream.push(serde_json::json!({
            "document_id": m.document_id(), "title": m.title,
            "app_id": app.map(|a| a.app_id.clone()),
            "noun": app.and_then(|a| a.home.as_ref()).and_then(|h| h.noun.first().cloned()),
            "path": id.to_string(), "how": how, "updated_at": m.updated_at,
        }));
    }
    downstream.sort_by(|a, b| b["updated_at"].as_str().cmp(&a["updated_at"].as_str()));
    serde_json::json!({ "document_id": here, "upstream": upstream, "downstream": downstream })
}

// ── The home page, as a CLAN file ───────────────────────────────────────────
//
// The launcher itself is an authored CLAN app rendered by the host like any
// other. Its content drives the host purely through the clan:// API: it lists
// installed apps (GET clan://apps) and launches one (POST clan://launch), which
// instantiates another .clan and tells the shell to open it. This proves a
// click inside one CLAN file can reliably launch another.

pub const HOME_APP_HTML: &str = include_str!("../assets/home_app.html");

/// Bumped whenever `HOME_APP_HTML` changes, so a new build rebuilds the home
/// app rather than reusing the stale one already in the library.
pub const HOME_VERSION: &str = "v8";

/// Build the home CLAN template (idempotent) and return its id.
pub fn ensure_home(store: &dyn DocStore) -> HostResult<DocId> {
    let (id, change) = home_change(store)?;
    if let Some(change) = change {
        store.apply(&change)?;
    }
    Ok(id)
}

/// Where the home app lives, and the change that builds it when this version
/// of it has not been built yet.
pub fn home_change(store: &dyn DocStore) -> HostResult<(DocId, Option<Change>)> {
    let id = store.home(HOME_VERSION)?;
    if store.exists(&id) {
        return Ok((id, None));
    }
    let base = create(CreateOptions {
        title: "Napkin Studio".into(),
        brief: "Napkin Studio home".into(),
        document_type: None,
        no_render: false,
        schema: None,
    })?;
    let clan = ClanFile::from_bytes(base)?;
    // Swap in the authored home HTML.
    let mut b = ClanBuilder::new(clan.manifest().clone());
    for (p, by) in clan.read_all_entries()? {
        if p == "manifest.yaml" || p == "human/index.html" {
            continue;
        }
        b.add_entry(p, by);
    }
    b.add_entry("human/index.html", HOME_APP_HTML.as_bytes().to_vec());
    let with_html = ClanFile::from_bytes(b.build()?)?;
    let tpl = make_template(
        &with_html,
        AppInfo {
            home: None,
            name: "Napkin Studio".into(),
            app_id: "ie.napkin.home".into(),
            version: "1.0.0".into(),
            icon: None,
            entry: "human/index.html".into(),
            schema: Some("agent/output-schema.json".into()),
            prompt_templates: vec![],
            data_seed: None,
            spinoff: None,
            attach: None,
        },
        MakeTemplateOptions::default(),
    )?;
    let change = Change::create(id.clone(), tpl);
    Ok((id, Some(change)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::Session;
    use crate::store::{Library, PartStore, Version};
    use clan_sdk::{MakeTemplateOptions as MtOpts, SpinoffSpec};
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    /// An in-memory library.
    ///
    /// Deliberately not `FsStore`: that reads `NAPKIN_APPS_DIR` at construction,
    /// so a developer who has it set would have these tests install fixture apps
    /// into their real library. Nothing here needs a filesystem anyway.
    #[derive(Default)]
    struct MemStore {
        files: Mutex<HashMap<String, Vec<u8>>>,
    }

    impl PartStore for MemStore {
        fn read(&self, id: &DocId) -> HostResult<Vec<u8>> {
            self.files
                .lock()
                .unwrap()
                .get(id.as_str())
                .cloned()
                .ok_or_else(|| HostError::not_found(format!("no such document: {id}")))
        }
        fn exists(&self, id: &DocId) -> bool {
            self.files.lock().unwrap().contains_key(id.as_str())
        }
        fn apply(&self, change: &Change) -> HostResult<Version> {
            self.files
                .lock()
                .unwrap()
                .insert(change.doc.to_string(), change.bytes.clone());
            Ok(change.archive_version())
        }
    }

    impl Library for MemStore {
        fn app_candidates(&self) -> Vec<DocId> {
            let mut v: Vec<DocId> = self
                .files
                .lock()
                .unwrap()
                .keys()
                .filter(|k| k.starts_with("apps/"))
                .map(DocId::new)
                .collect();
            // Deterministic order, so assertions on the list are stable.
            v.sort();
            v
        }
        fn app_template(&self, app_id: &str) -> DocId {
            DocId::new(format!("apps/{app_id}/app.clan"))
        }
        fn documents(&self) -> Vec<DocId> {
            self.files
                .lock()
                .unwrap()
                .keys()
                .filter(|k| k.starts_with("docs/"))
                .map(DocId::new)
                .collect()
        }
        fn new_document(&self, app_id: &str, id_short: &str) -> HostResult<DocId> {
            Ok(DocId::new(format!("docs/{app_id}-{id_short}.clan")))
        }
        fn home(&self, version_tag: &str) -> HostResult<DocId> {
            Ok(DocId::new(format!("home-{version_tag}.clan")))
        }
        fn fork_branch(&self, parent: &DocId, agent: &str) -> DocId {
            DocId::new(format!("{parent}.{agent}.clan"))
        }
    }

    fn app_info(name: &str, app_id: &str, spinoff: Option<SpinoffSpec>) -> AppInfo {
        AppInfo {
            home: None,
            name: name.into(),
            app_id: app_id.into(),
            version: "0.1.0".into(),
            icon: None,
            entry: "human/index.html".into(),
            schema: Some("agent/output-schema.json".into()),
            prompt_templates: vec![],
            data_seed: None,
            spinoff,
            attach: None,
        }
    }

    fn blank(title: &str) -> ClanFile {
        let bytes = create(CreateOptions {
            title: title.into(),
            brief: "fixture".into(),
            document_type: None,
            no_render: false,
            schema: None,
        })
        .unwrap();
        ClanFile::from_bytes(bytes).unwrap()
    }

    fn install_template_app(
        store: &dyn DocStore,
        name: &str,
        app_id: &str,
        spinoff: Option<SpinoffSpec>,
    ) {
        let tpl = make_template(
            &blank(name),
            app_info(name, app_id, spinoff),
            MtOpts::default(),
        )
        .unwrap();
        install_app(store, tpl).unwrap();
    }

    /// A filled source document: an instance of `app_id` carrying real data.
    fn source_document(store: &dyn DocStore, app_id: &str) -> DocId {
        install_template_app(store, "Source App", app_id, None);
        let id = create_instance(store, app_id, Some("Acme Brief".into())).unwrap();
        let clan = ClanFile::from_bytes(store.read(&id).unwrap()).unwrap();
        let mut b = ClanBuilder::new(clan.manifest().clone());
        for (path, bytes) in clan.read_all_entries().unwrap() {
            if path == "manifest.yaml" || path == "shared/data.yaml" {
                continue;
            }
            b.add_entry(path, bytes);
        }
        b.add_entry(
            "shared/data.yaml",
            b"project_name: Acme\ninsight: people forget\n".to_vec(),
        );
        let base = store.version(&id).unwrap();
        store
            .apply(&Change::replace(id.clone(), base, b.build().unwrap()))
            .unwrap();
        id
    }

    fn film_spec() -> SpinoffSpec {
        SpinoffSpec {
            accepts: vec!["ie.napkin.brief".into()],
            map: Some("brief".into()),
            lift: [("project_name".to_string(), "project.name".to_string())]
                .into_iter()
                .collect(),
            pin_source_decisions: true,
            upstream: false,
            by_source: Default::default(),
        }
    }

    /// An app whose manifest names an icon member, the way the packers write one.
    fn template_with_icon(icon_path: &str, bytes: &[u8]) -> Vec<u8> {
        let base = blank("Iconic");
        let mut b = ClanBuilder::new(base.manifest().clone());
        for (path, data) in base.read_all_entries().unwrap() {
            b.add_entry(path, data);
        }
        b.add_entry(icon_path, bytes.to_vec());
        b.manifest_mut().files.push(clan_sdk::FileEntry {
            id: "app-icon".into(),
            path: icon_path.into(),
            role: "app-icon".into(),
            content_type: "image/svg+xml".into(),
            priority: None,
            sha256: None,
            linked: false,
        });
        let clan = ClanFile::from_bytes(b.build().unwrap()).unwrap();
        let mut info = app_info("Iconic", "ie.napkin.iconic", None);
        info.icon = Some(icon_path.into());
        make_template(&clan, info, MtOpts::default()).unwrap()
    }

    #[test]
    fn opening_a_tool_and_leaving_it_is_not_recent_work_and_makes_no_second_document() {
        let store = MemStore::default();
        install_template_app(&store, "Brief Maker", "ie.napkin.brief", None);
        let first = create_instance(&store, "ie.napkin.brief", None).unwrap();
        assert!(
            scan_recent(&store).is_empty(),
            "a blank document is not listed"
        );
        // Opened again: the same blank document, not another.
        assert_eq!(
            create_instance(&store, "ie.napkin.brief", None).unwrap(),
            first
        );
        assert_eq!(store.documents().len(), 1);

        // Once someone works in it, it is listed, and the tool makes a new one.
        let worked = source_document(&store, "ie.napkin.brief");
        let listed: Vec<_> = scan_recent(&store).into_iter().map(|d| d.path).collect();
        assert_eq!(listed, vec![worked.to_string()]);
        let next = create_instance(&store, "ie.napkin.brief", None).unwrap();
        assert_ne!(next, worked);
        // A title asked for is always a new document.
        let titled = create_instance(&store, "ie.napkin.brief", Some("Acme".into())).unwrap();
        assert_ne!(titled, next);
    }

    #[test]
    fn an_apps_home_block_is_listed_for_the_home_screen() {
        let store = MemStore::default();
        let mut info = app_info("Brief Maker", "ie.napkin.brief", None);
        info.home = Some(AppHome {
            colour: Some("#C98A1B".into()),
            job: Some("Write a brief".into()),
            crew: vec!["extract".into(), "drafter".into()],
            ..Default::default()
        });
        let tpl = make_template(&blank("Brief Maker"), info.clone(), MtOpts::default()).unwrap();
        let installed = install_app(&store, tpl).unwrap();
        assert_eq!(installed.home, info.home);
        assert_eq!(scan_apps(&store)[0].home, info.home);
    }

    #[test]
    fn an_icon_member_is_listed_inline_for_the_home_screen() {
        use base64::Engine as _;
        let store = MemStore::default();
        let svg = b"<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 44 44'><circle cx='22' cy='22' r='9'/></svg>";
        let installed = install_app(&store, template_with_icon("app/icon.svg", svg)).unwrap();
        let listed = scan_apps(&store);
        let icon = listed[0].icon.as_deref().expect("the icon is listed");
        let b64 = icon
            .strip_prefix("data:image/svg+xml;base64,")
            .expect("as a data: URI");
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(b64)
                .unwrap(),
            svg
        );
        // Install says the same as the listing.
        assert_eq!(installed.icon.as_deref(), Some(icon));
    }

    #[test]
    fn an_icon_that_is_not_an_image_member_is_not_listed() {
        let clan = ClanFile::from_bytes(template_with_icon("app/icon.svg", b"<svg/>")).unwrap();
        // Missing member, wrong kind, passthrough.
        assert_eq!(displayable_icon(&clan, Some("app/missing.svg")), None);
        assert_eq!(displayable_icon(&clan, Some("human/index.html")), None);
        assert_eq!(displayable_icon(&clan, None), None);
        assert_eq!(
            displayable_icon(&clan, Some("https://example.com/i.png")).as_deref(),
            Some("https://example.com/i.png")
        );
    }

    #[test]
    fn spinoff_document_carries_data_and_decisions_through_the_store() {
        let store = MemStore::default();
        let source = source_document(&store, "ie.napkin.brief");
        install_template_app(
            &store,
            "Advertising Studio",
            "ie.napkin.film",
            Some(film_spec()),
        );

        let out = spinoff_document(&store, &source, "ie.napkin.film", Some("FORM".into()), None)
            .expect("spin-off should succeed");

        let clan = ClanFile::from_bytes(store.read(&out).unwrap()).unwrap();
        let data: serde_yaml::Value =
            serde_yaml::from_slice(&clan.read_entry("shared/data.yaml").unwrap()).unwrap();
        // Grafted where the TARGET app said, not where the source kept it.
        assert_eq!(data["brief"]["insight"].as_str(), Some("people forget"));
        assert_eq!(data["project"]["name"].as_str(), Some("Acme"));

        let m = clan.manifest();
        assert_eq!(m.title, "FORM");
        assert_eq!(m.app.as_ref().unwrap().app_id, "ie.napkin.film");
        // Two parents: which app this is, and what authorised it.
        assert_eq!(m.lineage.as_ref().unwrap().parents.len(), 2);
        // A new document, not a rewrite of the source.
        assert_ne!(out, source);
        assert!(store.exists(&source));
    }

    use crate::store::BlobStore as _;

    /// A workspace store: the in-memory documents plus a file store.
    #[derive(Default)]
    struct LinkStore {
        docs: MemStore,
        blobs: crate::blobs::testing::MemBlobs,
    }

    impl PartStore for LinkStore {
        fn read(&self, id: &DocId) -> HostResult<Vec<u8>> {
            self.docs.read(id)
        }
        fn exists(&self, id: &DocId) -> bool {
            self.docs.exists(id)
        }
        fn apply(&self, change: &Change) -> HostResult<Version> {
            self.docs.apply(change)
        }
        fn blobs(&self) -> Option<&dyn crate::store::BlobStore> {
            Some(&self.blobs)
        }
    }

    impl Library for LinkStore {
        fn app_candidates(&self) -> Vec<DocId> {
            self.docs.app_candidates()
        }
        fn app_template(&self, app_id: &str) -> DocId {
            self.docs.app_template(app_id)
        }
        fn documents(&self) -> Vec<DocId> {
            self.docs.documents()
        }
        fn new_document(&self, app_id: &str, id_short: &str) -> HostResult<DocId> {
            self.docs.new_document(app_id, id_short)
        }
        fn home(&self, version_tag: &str) -> HostResult<DocId> {
            self.docs.home(version_tag)
        }
        fn fork_branch(&self, parent: &DocId, agent: &str) -> DocId {
            self.docs.fork_branch(parent, agent)
        }
    }

    const PDF: &[u8] = b"%PDF-1.4 a client brief that must be stored once";

    fn chain_spec(accepts: &[&str]) -> SpinoffSpec {
        SpinoffSpec {
            accepts: accepts.iter().map(|s| s.to_string()).collect(),
            upstream: true,
            ..Default::default()
        }
    }

    /// A brief that still holds its file inside (the way documents made
    /// before links do).
    fn brief_with_embedded_pdf(store: &LinkStore) -> DocId {
        let id = source_document(store, "ie.napkin.brief");
        let clan = ClanFile::from_bytes(store.read(&id).unwrap()).unwrap();
        let bytes = clan_sdk::patch_asset_with(&clan, "client.pdf", PDF.to_vec(), None).unwrap();
        let base = store.version(&id).unwrap();
        store
            .apply(&Change::replace(id.clone(), base, bytes))
            .unwrap();
        id
    }

    fn links(store: &dyn DocStore, id: &DocId) -> (ClanFile, Option<String>) {
        let clan = ClanFile::from_bytes(store.read(id).unwrap()).unwrap();
        let sha = clan
            .manifest()
            .file_by_path("human/assets/client.pdf")
            .filter(|f| f.linked)
            .and_then(|f| f.sha256.clone());
        (clan, sha)
    }

    #[test]
    fn a_spinoff_chain_shares_one_stored_file_and_survives_the_source_going() {
        let store = LinkStore::default();
        let brief = brief_with_embedded_pdf(&store);
        install_template_app(
            &store,
            "Production",
            "ie.napkin.prod",
            Some(chain_spec(&["ie.napkin.brief"])),
        );
        install_template_app(
            &store,
            "Deck",
            "ie.napkin.deck",
            Some(chain_spec(&["ie.napkin.brief", "ie.napkin.prod"])),
        );

        let prod = spinoff_document(&store, &brief, "ie.napkin.prod", None, None).unwrap();
        let deck = spinoff_document(&store, &prod, "ie.napkin.deck", None, None).unwrap();

        let want = clan_sdk::hash::sha256_prefixed(PDF);
        for id in [&prod, &deck] {
            let (clan, sha) = links(&store, id);
            assert_eq!(sha.as_deref(), Some(want.as_str()), "{id}");
            assert!(
                !clan.has_entry("human/assets/client.pdf"),
                "no bytes in {id}"
            );
        }
        assert_eq!(store.blobs.len(), 1, "one stored file for the whole chain");

        // The source goes; the copies still open and still serve the file.
        store.docs.files.lock().unwrap().remove(brief.as_str());
        store.docs.files.lock().unwrap().remove(prod.as_str());
        let doc = crate::Document::load(&store, deck.clone()).unwrap();
        let (ct, bytes) = crate::ops::read::serve_asset(&doc, "client.pdf", store.blobs()).unwrap();
        assert_eq!(bytes, PDF);
        assert_eq!(ct, "application/pdf");

        // What leaves the workspace carries the bytes.
        let (clan, _) = links(&store, &deck);
        let whole =
            ClanFile::from_bytes(crate::blobs::materialise(&clan, store.blobs()).unwrap()).unwrap();
        assert_eq!(whole.read_entry("human/assets/client.pdf").unwrap(), PDF);
        assert!(clan_sdk::validate(&whole).is_valid());
    }

    #[test]
    fn an_upload_is_stored_once_and_the_document_holds_a_link() {
        let store = LinkStore::default();
        let id = source_document(&store, "ie.napkin.brief");
        let doc = crate::Document::load(&store, id.clone()).unwrap();
        let out = crate::ops::edit::upload_asset(
            &Ctx::local(),
            &doc,
            store.blobs(),
            "client.pdf",
            None,
            PDF.to_vec(),
        )
        .unwrap();
        let change = &out.changes[0];
        let clan = ClanFile::from_bytes(change.bytes.clone()).unwrap();
        let f = clan
            .manifest()
            .file_by_path("human/assets/client.pdf")
            .unwrap();
        assert!(f.linked);
        assert!(!clan.has_entry("human/assets/client.pdf"));
        assert_eq!(
            f.sha256.as_deref(),
            Some(clan_sdk::hash::sha256_prefixed(PDF).as_str())
        );
        assert!(clan_sdk::validate(&clan).is_valid());
        // The same file again is the same stored file.
        crate::ops::edit::upload_asset(
            &Ctx::local(),
            &doc,
            store.blobs(),
            "again.pdf",
            None,
            PDF.to_vec(),
        )
        .unwrap();
        assert_eq!(store.blobs.len(), 1);
    }

    #[test]
    fn a_missing_file_does_not_stop_the_document_but_names_itself() {
        let store = LinkStore::default();
        let brief = brief_with_embedded_pdf(&store);
        install_template_app(
            &store,
            "Deck",
            "ie.napkin.deck",
            Some(chain_spec(&["ie.napkin.brief"])),
        );
        let deck = spinoff_document(&store, &brief, "ie.napkin.deck", None, None).unwrap();
        let sha = clan_sdk::hash::sha256_prefixed(PDF);
        store.blobs.remove(&sha).unwrap();

        let doc = crate::Document::load(&store, deck.clone()).unwrap();
        let err = crate::ops::read::serve_asset(&doc, "client.pdf", store.blobs()).unwrap_err();
        assert_eq!(err.status, 404);
        assert!(err.message.contains("client.pdf"), "{}", err.message);
        let (clan, _) = links(&store, &deck);
        let err = crate::blobs::materialise(&clan, store.blobs()).unwrap_err();
        assert!(err.message.contains("client.pdf"), "{}", err.message);
        let err = crate::blobs::materialise(&clan, None).unwrap_err();
        assert_eq!(err.status, 409);
    }

    #[test]
    fn a_store_without_files_still_embeds() {
        let store = MemStore::default();
        let source = source_document(&store, "ie.napkin.brief");
        let clan = ClanFile::from_bytes(store.read(&source).unwrap()).unwrap();
        let bytes = clan_sdk::patch_asset_with(&clan, "client.pdf", PDF.to_vec(), None).unwrap();
        let base = store.version(&source).unwrap();
        store
            .apply(&Change::replace(source.clone(), base, bytes))
            .unwrap();
        install_template_app(
            &store,
            "Deck",
            "ie.napkin.deck",
            Some(chain_spec(&["ie.napkin.brief"])),
        );
        let deck = spinoff_document(&store, &source, "ie.napkin.deck", None, None).unwrap();
        let deck = ClanFile::from_bytes(store.read(&deck).unwrap()).unwrap();
        assert_eq!(deck.read_entry("human/assets/client.pdf").unwrap(), PDF);
        assert!(
            !deck
                .manifest()
                .file_by_path("human/assets/client.pdf")
                .unwrap()
                .linked
        );
    }

    #[test]
    fn the_sweep_keeps_what_is_linked_or_young_and_removes_the_rest() {
        let store = LinkStore::default();
        let brief = brief_with_embedded_pdf(&store);
        install_template_app(
            &store,
            "Deck",
            "ie.napkin.deck",
            Some(chain_spec(&["ie.napkin.brief"])),
        );
        let _deck = spinoff_document(&store, &brief, "ie.napkin.deck", None, None).unwrap();
        // The brief still embeds its copy, so only the deck links the PDF.
        *store.blobs.clock.lock().unwrap() = 100;
        let orphan = store.blobs.put(b"nobody links this").unwrap();
        let held = store.blobs.put(b"a relay project links this").unwrap();
        store.blobs.pin(&held).unwrap();
        *store.blobs.clock.lock().unwrap() = 200;
        let young = store.blobs.put(b"just written").unwrap();

        let week = 7 * 24 * 3600;
        let dry = crate::blobs::sweep(&store, 100 + week + 1, week, true).unwrap();
        assert_eq!(dry.removed, vec![orphan.clone()]);
        assert!(store.blobs.has(&orphan), "a dry run removes nothing");
        // The PDF (written at clock 0, linked) and the pinned one stay.
        assert_eq!(dry.referenced, 2);
        assert_eq!(dry.young, 1);

        let done = crate::blobs::sweep(&store, 100 + week + 1, week, false).unwrap();
        assert_eq!(done.removed, vec![orphan.clone()]);
        assert!(!store.blobs.has(&orphan));
        assert!(store.blobs.has(&held) && store.blobs.has(&young));
        assert!(store.blobs.has(&clan_sdk::hash::sha256_prefixed(PDF)));
    }

    #[test]
    fn spinoff_documents_across_workspaces_stay_refused_with_links() {
        // The store is the workspace: a hash another workspace holds does not
        // resolve in this one.
        let a = crate::blobs::testing::MemBlobs::default();
        let b = crate::blobs::testing::MemBlobs::default();
        let sha = crate::store::BlobStore::put(&a, PDF).unwrap();
        assert!(!crate::store::BlobStore::has(&b, &sha));
    }

    #[test]
    fn spinoff_document_refuses_a_source_the_target_does_not_accept() {
        let store = MemStore::default();
        let source = source_document(&store, "ie.napkin.ooh");
        install_template_app(
            &store,
            "Advertising Studio",
            "ie.napkin.film",
            Some(film_spec()),
        );

        let err = spinoff_document(&store, &source, "ie.napkin.film", None, None)
            .expect_err("a source outside `accepts` must be refused");
        // A clean status the shell can report — not a panic, not a 500.
        assert_eq!(err.status, 422);
        assert!(err.message.contains("ie.napkin.ooh"), "{}", err.message);
    }

    #[test]
    fn spinoff_document_reports_an_uninstalled_target() {
        let store = MemStore::default();
        let source = source_document(&store, "ie.napkin.brief");
        let err = spinoff_document(&store, &source, "ie.napkin.absent", None, None)
            .expect_err("an uninstalled target must be an error");
        assert!(err.message.contains("app not installed"), "{}", err.message);
        assert!(
            err.message.contains("ie.napkin.absent"),
            "the refusal names the tool that is missing: {}",
            err.message
        );
    }

    #[test]
    fn spinoff_targets_lists_only_apps_that_accept_this_source() {
        let store = MemStore::default();
        install_template_app(
            &store,
            "Advertising Studio",
            "ie.napkin.film",
            Some(film_spec()),
        );
        install_template_app(
            &store,
            "OOH Studio",
            "ie.napkin.ooh",
            Some(SpinoffSpec {
                accepts: vec!["ie.napkin.something-else".into()],
                ..Default::default()
            }),
        );
        // Declares a spin-off but names no sources — takes anything.
        install_template_app(
            &store,
            "Case Study",
            "ie.napkin.case",
            Some(SpinoffSpec::default()),
        );
        // Declares nothing: not offered, because it has never said what a
        // foreign document's data would mean inside it.
        install_template_app(&store, "Brief Maker", "ie.napkin.brief", None);

        let ids: Vec<String> = spinoff_targets(&store, Some("ie.napkin.brief"))
            .into_iter()
            .map(|t| t.app_id)
            .collect();
        assert!(ids.contains(&"ie.napkin.film".to_string()), "{ids:?}");
        assert!(ids.contains(&"ie.napkin.case".to_string()), "{ids:?}");
        assert!(!ids.contains(&"ie.napkin.ooh".to_string()), "{ids:?}");
        assert!(!ids.contains(&"ie.napkin.brief".to_string()), "{ids:?}");
    }

    #[test]
    fn a_brief_offers_research_and_research_offers_a_brief() {
        // Both directions, as the packers declare them (features/spinoff-and-links).
        let store = MemStore::default();
        let carries = |from: &str| SpinoffSpec {
            accepts: vec![from.into()],
            upstream: true,
            ..Default::default()
        };
        install_template_app(
            &store,
            "Research Tool",
            "ie.napkin.campaign-research",
            Some(carries("ie.napkin.brief-maker")),
        );
        install_template_app(
            &store,
            "Brief Maker",
            "ie.napkin.brief-maker",
            Some(carries("ie.napkin.campaign-research")),
        );
        let ids = |source: &str| -> Vec<String> {
            spinoff_targets(&store, Some(source))
                .into_iter()
                .map(|t| t.app_id)
                .collect()
        };
        assert_eq!(
            ids("ie.napkin.brief-maker"),
            ["ie.napkin.campaign-research"]
        );
        assert_eq!(
            ids("ie.napkin.campaign-research"),
            ["ie.napkin.brief-maker"]
        );
        let research = spinoff_targets(&store, Some("ie.napkin.brief-maker"));
        assert!(research[0].upstream && research[0].map.is_none());
    }

    #[test]
    fn spinoff_targets_lists_a_deck_for_brief_and_research_sources() {
        let store = MemStore::default();
        install_template_app(
            &store,
            "Deck Maker",
            "ie.napkin.deck-maker",
            Some(SpinoffSpec {
                accepts: vec![
                    "ie.napkin.brief-maker".into(),
                    "ie.napkin.campaign-research".into(),
                ],
                upstream: true,
                ..Default::default()
            }),
        );
        for source in ["ie.napkin.brief-maker", "ie.napkin.campaign-research"] {
            let ids: Vec<String> = spinoff_targets(&store, Some(source))
                .into_iter()
                .map(|t| t.app_id)
                .collect();
            assert!(
                ids.contains(&"ie.napkin.deck-maker".to_string()),
                "{source}: {ids:?}"
            );
        }
        let ids: Vec<String> = spinoff_targets(&store, Some("ie.napkin.film"))
            .into_iter()
            .map(|t| t.app_id)
            .collect();
        assert!(
            !ids.contains(&"ie.napkin.deck-maker".to_string()),
            "{ids:?}"
        );
    }

    #[test]
    fn spinoff_targets_surfaces_the_declared_graft() {
        let store = MemStore::default();
        install_template_app(
            &store,
            "Advertising Studio",
            "ie.napkin.film",
            Some(film_spec()),
        );
        let targets = spinoff_targets(&store, Some("ie.napkin.brief"));
        let film = targets
            .iter()
            .find(|t| t.app_id == "ie.napkin.film")
            .unwrap();
        assert_eq!(film.map.as_deref(), Some("brief"));
        assert_eq!(film.name, "Advertising Studio");
    }

    #[test]
    fn an_app_less_document_matches_only_the_permissive_targets() {
        let store = MemStore::default();
        install_template_app(
            &store,
            "Advertising Studio",
            "ie.napkin.film",
            Some(film_spec()),
        );
        install_template_app(
            &store,
            "Case Study",
            "ie.napkin.case",
            Some(SpinoffSpec::default()),
        );
        let ids: Vec<String> = spinoff_targets(&store, None)
            .into_iter()
            .map(|t| t.app_id)
            .collect();
        assert_eq!(ids, vec!["ie.napkin.case".to_string()]);
    }

    #[test]
    fn the_open_documents_app_id_drives_the_target_list() {
        let store = Arc::new(MemStore::default());
        let source = source_document(&*store, "ie.napkin.brief");
        install_template_app(
            &*store,
            "Advertising Studio",
            "ie.napkin.film",
            Some(film_spec()),
        );

        let session = Session::new(store.clone());
        session.open(source).unwrap();
        assert_eq!(session.app_id().as_deref(), Some("ie.napkin.brief"));
        let ids: Vec<String> = spinoff_targets(&**session.store(), session.app_id().as_deref())
            .into_iter()
            .map(|t| t.app_id)
            .collect();
        assert_eq!(ids, vec!["ie.napkin.film".to_string()]);
    }

    const BRIEF_APP: &str = "ie.napkin.brief-maker";
    const RESEARCH_APP: &str = "ie.napkin.campaign-research";
    const IDEATION_APP: &str = "ie.napkin.ideation";
    const PROD_APP: &str = "ie.napkin.production";
    const DECK_APP: &str = "ie.napkin.deck-maker";

    /// Production takes a brief, research or an Ideation board; the Deck takes Production.
    fn install_chain(store: &dyn DocStore) {
        install_template_app(
            store,
            "Production",
            PROD_APP,
            Some(chain_spec(&[BRIEF_APP, RESEARCH_APP, IDEATION_APP])),
        );
        install_template_app(store, "Deck Maker", DECK_APP, Some(chain_spec(&[PROD_APP])));
    }

    #[test]
    fn production_is_a_target_for_brief_research_ideation_and_a_source_for_the_deck() {
        let store = MemStore::default();
        install_chain(&store);
        for from in [BRIEF_APP, RESEARCH_APP, IDEATION_APP] {
            let ids: Vec<_> = spinoff_targets(&store, Some(from))
                .into_iter()
                .map(|t| t.app_id)
                .collect();
            assert!(ids.contains(&PROD_APP.to_string()), "{from}: {ids:?}");
            assert!(!ids.contains(&DECK_APP.to_string()));
        }
        let ids: Vec<_> = spinoff_targets(&store, Some(PROD_APP))
            .into_iter()
            .map(|t| t.app_id)
            .collect();
        assert_eq!(ids, vec![DECK_APP.to_string()], "never itself");
    }

    /// Ideation (`make_ideation`) is offered from a brief or research, never from itself or a deck, and an
    /// Ideation board spins off into Production and the Deck.
    #[test]
    fn ideation_is_a_target_for_brief_and_research_and_a_source_for_production_and_the_deck() {
        let store = MemStore::default();
        install_chain(&store);
        install_template_app(
            &store,
            "Ideation",
            IDEATION_APP,
            Some(chain_spec(&[BRIEF_APP, RESEARCH_APP])),
        );
        install_template_app(
            &store,
            "Deck Maker",
            DECK_APP,
            Some(chain_spec(&[PROD_APP, IDEATION_APP])),
        );
        for from in [BRIEF_APP, RESEARCH_APP] {
            let ids: Vec<_> = spinoff_targets(&store, Some(from))
                .into_iter()
                .map(|t| t.app_id)
                .collect();
            assert!(ids.contains(&IDEATION_APP.to_string()), "{from}: {ids:?}");
        }
        let ids: Vec<_> = spinoff_targets(&store, Some(IDEATION_APP))
            .into_iter()
            .map(|t| t.app_id)
            .collect();
        assert!(ids.contains(&PROD_APP.to_string()), "{ids:?}");
        assert!(ids.contains(&DECK_APP.to_string()), "{ids:?}");
        assert!(!ids.contains(&IDEATION_APP.to_string()), "never itself");
        let ids: Vec<_> = spinoff_targets(&store, Some(DECK_APP))
            .into_iter()
            .map(|t| t.app_id)
            .collect();
        assert!(!ids.contains(&IDEATION_APP.to_string()), "{ids:?}");
    }

    #[test]
    fn a_spinoff_to_production_carries_the_whole_source_and_names_it_by_version() {
        let store = MemStore::default();
        install_chain(&store);
        let brief = source_document(&store, BRIEF_APP);
        let source_bytes = store.read(&brief).unwrap();
        let source = ClanFile::from_bytes(source_bytes.clone()).unwrap();
        let source_data: serde_yaml::Value =
            serde_yaml::from_slice(&source.read_entry("shared/data.yaml").unwrap()).unwrap();

        let out = spinoff_document(&store, &brief, PROD_APP, None, None).unwrap();
        let clan = ClanFile::from_bytes(store.read(&out).unwrap()).unwrap();
        let data: serde_yaml::Value =
            serde_yaml::from_slice(&clan.read_entry("shared/data.yaml").unwrap()).unwrap();
        // Every key of the brief, nothing summarised.
        assert_eq!(data["upstream"][source.document_id()], source_data);
        assert_eq!(
            clan.manifest().lineage.as_ref().unwrap().parent_uri,
            format!(
                "doc:{brief}@{}",
                clan_sdk::hash::sha256_prefixed(&source_bytes)
            )
        );
        // The parent is found again by that address.
        let child = Document::load(store.parts(), out).unwrap();
        let found = find_upstream(&store, &Ctx::local(), &child, source.document_id());
        assert_eq!(found.map(|d| d.id().clone()), Some(brief));
    }

    #[test]
    fn production_to_deck_drops_the_canvas_checkpoint_and_keeps_the_rest() {
        let store = MemStore::default();
        install_chain(&store);
        let brief = source_document(&store, BRIEF_APP);
        let prod = spinoff_document(&store, &brief, PROD_APP, None, None).unwrap();
        // The tool's save adds the canvas checkpoint.
        let clan = ClanFile::from_bytes(store.read(&prod).unwrap()).unwrap();
        let mut b = ClanBuilder::new(clan.manifest().clone());
        for (path, bytes) in clan.read_all_entries().unwrap() {
            if path != "manifest.yaml" {
                b.add_entry(path, bytes);
            }
        }
        b.add_entry(CHECKPOINT, vec![7u8; 2048]);
        let base = store.version(&prod).unwrap();
        store
            .apply(&Change::replace(prod.clone(), base, b.build().unwrap()))
            .unwrap();

        let deck = spinoff_document(&store, &prod, DECK_APP, None, None).unwrap();
        let out = ClanFile::from_bytes(store.read(&deck).unwrap()).unwrap();
        assert!(!out.has_entry(CHECKPOINT));
        assert!(out.manifest().files.iter().all(|f| f.path != CHECKPOINT));
        let data: serde_yaml::Value =
            serde_yaml::from_slice(&out.read_entry("shared/data.yaml").unwrap()).unwrap();
        // The brief the project carried is still whole in the deck.
        let brief_doc = ClanFile::from_bytes(store.read(&brief).unwrap())
            .unwrap()
            .document_id()
            .to_string();
        assert_eq!(
            data["upstream"][&brief_doc]["insight"].as_str(),
            Some("people forget")
        );
        assert!(clan_sdk::validate(&out).is_valid());
    }

    #[test]
    fn only_the_doc_form_of_a_source_is_read() {
        let (id, v) = parse_source_uri("doc:doc-1a2b@sha256:abc123").unwrap();
        assert_eq!(
            (id.to_string().as_str(), v.as_str()),
            ("doc-1a2b", "sha256:abc123")
        );
        for old in [
            "clan-store:doc-1a2b",
            "production:prj_X@abc",
            "file:///unknown/x.clan",
            "doc:doc-1a2b",
            "doc:doc-1a2b@abc",
        ] {
            let e = parse_source_uri(old).unwrap_err();
            assert_eq!(e.status, 422, "{old}");
            assert!(
                e.message
                    .contains("made before projects lived in the library")
                    && e.message.contains("Start again from the original"),
                "{old}: {}",
                e.message
            );
        }
    }

    #[test]
    fn a_target_that_is_not_installed_is_named() {
        let store = MemStore::default();
        let brief = source_document(&store, BRIEF_APP);
        let e = spinoff_document(&store, &brief, DECK_APP, None, None).unwrap_err();
        assert_eq!(e.status, 404);
        assert!(e.message.contains("app not installed"), "{}", e.message);
    }
}
