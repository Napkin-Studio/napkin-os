// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Person handoff, the floor, over HTTP (04-handoff-design.md §2, §3).
//!
//! ```text
//! GET  /api/t/{tenant}/people                     who can be picked: the agency's active people
//! GET  /api/t/{tenant}/d/{doc}/handoff            the entry, and the titles of its copies
//! POST /api/t/{tenant}/d/{doc}/handoff/assign     {to: [...], note?}
//! POST /api/t/{tenant}/d/{doc}/handoff/reassign   {to: [...], note?}
//! POST /api/t/{tenant}/d/{doc}/handoff/recall
//! POST /api/t/{tenant}/d/{doc}/handoff/done       {who?}
//! POST /api/t/{tenant}/d/{doc}/handoff/opened     the shell, once the document is open
//! POST /api/t/{tenant}/d/{doc}/spinoff-assign     {app_id, title?, map?, to: [...], note?}
//! ```
//!
//! Anyone signed in to the workspace may take any step: there are no
//! permission checks. Who took it is the session's person ([`Acting`]), never
//! the body. Another agency's document is not in this tenant's store, so it is
//! a 404 like any other. A step that changed something is published on the
//! agency's stream as `handoff-changed {doc, to, state}`: ids only, never the
//! title or the note. A handoff write to a Production project is noted in the
//! handoff-only list ([`crate::handoff_save::HandoffLog`]), so its open tabs'
//! next whole-project save goes through.

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use napkin_host::{library, Applied, DocId, Version};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::Account;
use crate::error::{ApiError, ApiResult};
use crate::handoff_save::HandoffLog;
use crate::state::{AppCtx, Workspace};
use crate::tenant::{Acting, Identity, Mode, Person, Tenant, TenantId};

/// The SSE event a changed handoff raises.
pub const EVENT: &str = "handoff-changed";

pub fn router() -> Router<Arc<AppCtx>> {
    Router::new()
        .route("/t/{tenant}/people", get(roster))
        .route("/t/{tenant}/d/{doc}/handoff", get(read))
        .route("/t/{tenant}/d/{doc}/handoff/assign", post(assign))
        .route("/t/{tenant}/d/{doc}/handoff/reassign", post(reassign))
        .route("/t/{tenant}/d/{doc}/handoff/recall", post(recall))
        .route("/t/{tenant}/d/{doc}/handoff/done", post(done))
        .route("/t/{tenant}/d/{doc}/handoff/opened", post(opened))
        .route("/t/{tenant}/d/{doc}/spinoff-assign", post(spinoff_assign))
}

#[derive(Deserialize)]
struct Assign {
    #[serde(default)]
    to: Vec<String>,
    #[serde(default)]
    note: Option<String>,
}

#[derive(Deserialize, Default)]
struct Done {
    #[serde(default)]
    who: Option<String>,
}

#[derive(Deserialize)]
struct SpinoffAssign {
    app_id: String,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    map: Option<String>,
    #[serde(default)]
    to: Vec<String>,
    #[serde(default)]
    note: Option<String>,
}

/// The version `doc` is stored at now, if it is stored.
pub fn stored_version(ws: &Workspace, doc: &DocId) -> Option<Version> {
    ws.store.version(doc).ok()
}

fn log_of(ws: &Workspace) -> Option<HandoffLog> {
    ws.tenant_store
        .as_ref()
        .map(|ts| HandoffLog::new(ts.snapshots_dir()))
}

/// `handoff-changed {doc, to, state}` on the agency's stream.
fn publish(ctx: &AppCtx, tenant: &TenantId, doc: &DocId, entry: &Value) {
    let to = entry
        .get("assignees")
        .and_then(Value::as_array)
        .map_or_else(Vec::new, |a| {
            a.iter()
                .filter_map(|x| x.get("who").cloned())
                .collect::<Vec<_>>()
        });
    let state = entry.get("state").cloned().unwrap_or(Value::Null);
    ctx.events.publish_named(
        tenant,
        EVENT,
        json!({ "doc": doc.as_str(), "to": to, "state": state }),
    );
}

/// What every step answers, once its write (if any) is in: the event and the
/// handoff-only note when it changed something.
fn answered(
    ctx: &AppCtx,
    tenant: &TenantId,
    ws: &Workspace,
    doc: &DocId,
    done: Applied,
) -> Json<Value> {
    let entry = done.reply.get("handoff").cloned().unwrap_or(Value::Null);
    if !done.noop {
        if let (Some(log), Some(base), Some(version)) = (
            log_of(ws),
            done.reply.get("base").and_then(Value::as_str),
            done.version.as_ref(),
        ) {
            if let Err(e) = log.record(doc.as_str(), base, version.as_str()) {
                tracing::warn!(doc = %doc, error = %e, "handoff-only version not noted");
            }
        }
        publish(ctx, tenant, doc, &entry);
    }
    Json(json!({
        "ok": true,
        "changed": !done.noop,
        "handoff": entry,
        "version": done.version.as_ref().map(Version::as_str),
    }))
}

/// After a spin-off of `source`: when it noted the copy in an assigned
/// source (napkin-host `handoff::note_copy`), that write is handoff-only and
/// the source's open tabs are told; the cached session is read again so its
/// next write is based on the new version.
pub fn after_spinoff(
    ctx: &AppCtx,
    tenant: &TenantId,
    ws: &Workspace,
    source: &DocId,
    before: Option<Version>,
) {
    let now = stored_version(ws, source);
    if now.is_none() || now == before {
        return;
    }
    let Ok(clan) = ws
        .store
        .read(source)
        .and_then(|b| Ok(clan_sdk::ClanFile::from_bytes(b)?))
    else {
        return;
    };
    if !clan_sdk::handoff::is_handoff_revision(&clan) {
        return;
    }
    if let (Some(log), Some(from), Some(to)) = (
        log_of(ws),
        clan.manifest()
            .lineage
            .as_ref()
            .and_then(|l| l.parent_sha256.clone()),
        now.as_ref(),
    ) {
        if let Err(e) = log.record(source.as_str(), &from, to.as_str()) {
            tracing::warn!(doc = %source, error = %e, "handoff-only version not noted");
        }
    }
    if let Ok(Some(entry)) = clan_sdk::handoff::read(&clan) {
        publish(
            ctx,
            tenant,
            source,
            &serde_json::to_value(&entry).unwrap_or(Value::Null),
        );
    }
    if let Err(e) = ws.open(source) {
        tracing::warn!(doc = %source, error = %e, "copy noted, but the source's session could not be refreshed");
        ws.forget(source);
    }
}

/// The entry as stored now (not the session's snapshot), with the titles of
/// the copies it lists, for the sender's status panel. `handoff: null` when
/// the document was never assigned.
async fn read(
    State(ctx): State<Arc<AppCtx>>,
    Tenant(tenant): Tenant,
    Path((_t, doc)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    let ws = ctx.workspace(&tenant);
    let id = DocId::new(doc);
    let bytes = ws.store.read(&id)?;
    let clan =
        clan_sdk::ClanFile::from_bytes(bytes).map_err(|e| ApiError::new(422, e.to_string()))?;
    let entry = clan_sdk::handoff::read(&clan).map_err(|e| ApiError::new(422, e.to_string()))?;
    let mut titles = serde_json::Map::new();
    if let Some(e) = &entry {
        let copies = e
            .assignees
            .iter()
            .flat_map(|a| a.copies.iter())
            .chain(e.also_copied.iter());
        for c in copies {
            let title = ws
                .store
                .read(&DocId::new(c.doc.clone()))
                .ok()
                .and_then(|b| clan_sdk::ClanFile::from_bytes(b).ok())
                .map(|f| f.manifest().title.clone());
            if let Some(t) = title {
                titles.insert(c.doc.clone(), Value::String(t));
            }
        }
    }
    Ok(Json(json!({ "handoff": entry, "copies": titles })))
}

async fn assign(
    State(ctx): State<Arc<AppCtx>>,
    Tenant(tenant): Tenant,
    Acting(acting): Acting,
    Path((_t, doc)): Path<(String, String)>,
    Json(b): Json<Assign>,
) -> ApiResult<Json<Value>> {
    let (ws, session, id) = crate::api::doc_session(&ctx, &tenant, &doc)?;
    let done = session.handoff_assign_as(&acting, &b.to, b.note.as_deref())?;
    Ok(answered(&ctx, &tenant, &ws, &id, done))
}

async fn reassign(
    State(ctx): State<Arc<AppCtx>>,
    Tenant(tenant): Tenant,
    Acting(acting): Acting,
    Path((_t, doc)): Path<(String, String)>,
    Json(b): Json<Assign>,
) -> ApiResult<Json<Value>> {
    let (ws, session, id) = crate::api::doc_session(&ctx, &tenant, &doc)?;
    let done = session.handoff_reassign_as(&acting, &b.to, b.note.as_deref())?;
    Ok(answered(&ctx, &tenant, &ws, &id, done))
}

async fn recall(
    State(ctx): State<Arc<AppCtx>>,
    Tenant(tenant): Tenant,
    Acting(acting): Acting,
    Path((_t, doc)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    let (ws, session, id) = crate::api::doc_session(&ctx, &tenant, &doc)?;
    let done = session.handoff_recall_as(&acting)?;
    Ok(answered(&ctx, &tenant, &ws, &id, done))
}

async fn done(
    State(ctx): State<Arc<AppCtx>>,
    Tenant(tenant): Tenant,
    Acting(acting): Acting,
    Path((_t, doc)): Path<(String, String)>,
    body: Option<Json<Done>>,
) -> ApiResult<Json<Value>> {
    let b = body.map(|Json(b)| b).unwrap_or_default();
    let (ws, session, id) = crate::api::doc_session(&ctx, &tenant, &doc)?;
    let done = session.handoff_done_as(&acting, b.who.as_deref())?;
    Ok(answered(&ctx, &tenant, &ws, &id, done))
}

/// The shell posts this after it has opened the document (the open itself,
/// a GET, writes nothing). Writes only on an assignee's first open in this
/// handoff; anything else answers `changed: false`.
async fn opened(
    State(ctx): State<Arc<AppCtx>>,
    Tenant(tenant): Tenant,
    Acting(acting): Acting,
    Path((_t, doc)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    let (ws, session, id) = crate::api::doc_session(&ctx, &tenant, &doc)?;
    let done = session.handoff_opened_as(&acting)?;
    Ok(answered(&ctx, &tenant, &ws, &id, done))
}

/// Spin off and assign (Portals): the copy is made, then assigned, as two
/// changes to two documents. The source changes only when it is itself
/// assigned (its copy is noted). When the assign fails after the copy was
/// made, the copy's `path` comes back with the reason in `error`.
async fn spinoff_assign(
    State(ctx): State<Arc<AppCtx>>,
    Tenant(tenant): Tenant,
    Acting(acting): Acting,
    Path((_t, doc)): Path<(String, String)>,
    Json(b): Json<SpinoffAssign>,
) -> ApiResult<Json<Value>> {
    if b.to.iter().all(|w| w.trim().is_empty()) {
        return Err(ApiError::new(422, "name at least one person"));
    }
    let ws = ctx.workspace(&tenant);
    let source = DocId::new(doc);
    let before = stored_version(&ws, &source);
    let child =
        library::spinoff_document_as(&*ws.store, &acting, &source, &b.app_id, b.title, b.map)?;
    after_spinoff(&ctx, &tenant, &ws, &source, before);
    let assigned = ws
        .session(&child)
        .and_then(|s| s.handoff_assign_as(&acting, &b.to, b.note.as_deref()));
    match assigned {
        Ok(done) => {
            let Json(v) = answered(&ctx, &tenant, &ws, &child, done);
            Ok(Json(
                json!({ "ok": true, "path": child.as_str(), "handoff": v["handoff"] }),
            ))
        }
        Err(e) => Ok(Json(json!({
            "ok": true,
            "path": child.as_str(),
            "handoff": Value::Null,
            "error": format!("The copy was made, but not assigned: {}", e.message),
        }))),
    }
}

/// Who can be picked in the Assign dialog: the signed-in person's agency's
/// active people, with their names and role labels (display only). Removed
/// people are never offered. `roster: false` when this server keeps no list
/// (anonymous, or a provider without one): then only the person themself.
async fn roster(
    Extension(identity): Extension<Arc<Identity>>,
    account: Option<Extension<Account>>,
    Extension(Person(me)): Extension<Person>,
) -> Json<Value> {
    let people = match &identity.mode {
        Mode::Accounts { provider, .. } => provider.people(),
        Mode::Anonymous => None,
    };
    let agency = account.as_ref().map(|Extension(a)| a.agency.clone());
    match (people, agency) {
        (Some(p), Some(agency)) => {
            let list: Vec<Value> = p
                .book()
                .people
                .into_iter()
                .filter(|r| r.active() && r.agency == agency)
                .map(|r| json!({ "id": r.id, "name": r.name, "role": r.role }))
                .collect();
            Json(json!({ "roster": true, "me": me, "people": list }))
        }
        _ => Json(json!({
            "roster": false,
            "me": me,
            "people": [{ "id": me, "name": Value::Null, "role": Value::Null }],
        })),
    }
}
