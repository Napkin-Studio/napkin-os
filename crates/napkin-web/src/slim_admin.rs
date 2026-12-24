// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Putting a workspace's stored documents back whole, in case a rollback
//! below the slim release is ever needed (features/slim-raw-copy, P6).
//!
//! There is no bulk slim: every eligible document slims on its own next save
//! (brief, 2026-12-08). This module is only the way back.
//!
//! `POST /api/t/{tenant}/re-embed?dry_run=true`: puts every slim document
//! back whole, physically, through the store's one write: its page embedded
//! again and its summary stored again ([`view::whole_form`]). Refused (409)
//! while `slim_page` or `slim_summary` is on, since the next save would slim
//! the document again. The rollback: turn both flags off, wait for the reload
//! (10 s), then re-embed.
//!
//! A dry run (the default) only reports. The Napkin admins only, signed in. A
//! document a person saved in the meantime is left as it is and reported as
//! failed (the version check refuses the write); run again to take it.
//! Downloads and exports are whole either way; only the stored form changes.

use std::sync::Arc;

use axum::extract::{Query, State};
use axum::{Extension, Json, Router};
use napkin_host::{view, BlobInfo, BlobStore, Change, DocId, HostError, HostResult, Version};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::auth::Account;
use crate::error::{ApiError, ApiResult};
use crate::people::is_admin;
use crate::state::{AppCtx, Workspace};
use crate::tenant::Tenant;
use crate::timing::Lane;

pub fn router() -> Router<Arc<AppCtx>> {
    Router::new().route("/t/{tenant}/re-embed", axum::routing::post(re_embed))
}

#[derive(Deserialize)]
struct ReEmbedQuery {
    #[serde(default = "yes")]
    dry_run: bool,
}

fn yes() -> bool {
    true
}

/// What a pass would change, or changed, in one document.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct Changed {
    pub doc: String,
    /// The stored size before and after, in bytes.
    pub before: u64,
    pub after: u64,
}

/// A document the pass could not change, and why.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct Failed {
    pub doc: String,
    pub error: String,
}

/// What [`run`] did.
#[derive(Serialize, Debug, Clone, Default, PartialEq, Eq)]
pub struct Report {
    pub dry_run: bool,
    pub changed: Vec<Changed>,
    /// Documents already whole.
    pub unchanged: usize,
    pub failed: Vec<Failed>,
}

/// Put every document of `ws` back whole. Each write is checked against the
/// version read, through the store's one write, so it never overwrites a save
/// made meanwhile; the document's cached session is then dropped, so the next
/// request reads the new stored form.
pub fn run(ws: &Workspace, dry_run: bool) -> Report {
    let mut report = Report::of(dry_run);
    for id in documents(ws) {
        one(ws, &id, dry_run, &mut report);
    }
    report
}

impl Report {
    fn of(dry_run: bool) -> Report {
        Report {
            dry_run,
            ..Report::default()
        }
    }
}

/// The documents a pass visits, in id order. A store without a file store
/// links no page, but may still hold documents whose summary was left out.
fn documents(ws: &Workspace) -> Vec<DocId> {
    let mut docs = ws.store.documents();
    docs.sort_by(|a, b| a.as_str().cmp(b.as_str()));
    docs
}

/// One document of a pass, into `report`.
fn one(ws: &Workspace, id: &DocId, dry_run: bool, report: &mut Report) {
    let fail = |e: &HostError| Failed {
        doc: id.as_str().to_string(),
        error: e.to_string(),
    };
    let bytes = match ws.store.read(id) {
        Ok(b) => b,
        Err(e) => return report.failed.push(fail(&e)),
    };
    let next = match view::whole_form(&bytes, ws.store.blobs().unwrap_or(&NoFiles)) {
        Ok(Some(n)) => n,
        Ok(None) => {
            report.unchanged += 1;
            return;
        }
        Err(e) => return report.failed.push(fail(&e)),
    };
    if !dry_run {
        let change = Change::replace(id.clone(), Version::of_archive(&bytes), next.clone());
        if let Err(e) = ws.store.apply(&change) {
            return report.failed.push(fail(&e));
        }
        ws.forget(id);
    }
    report.changed.push(Changed {
        doc: id.as_str().to_string(),
        before: bytes.len() as u64,
        after: next.len() as u64,
    });
}

/// The file store of a workspace that keeps none: it holds no page, so a
/// document that links one fails rather than losing it.
struct NoFiles;

impl BlobStore for NoFiles {
    fn put(&self, _: &[u8]) -> HostResult<String> {
        Err(HostError::internal("this workspace keeps no file store"))
    }
    fn get(&self, sha256: &str) -> HostResult<Vec<u8>> {
        Err(HostError::not_found(format!("no stored file {sha256}")))
    }
    fn has(&self, _: &str) -> bool {
        false
    }
    fn list(&self) -> Vec<BlobInfo> {
        Vec::new()
    }
    fn remove(&self, _: &str) -> HostResult<()> {
        Ok(())
    }
    fn pin(&self, _: &str) -> HostResult<()> {
        Ok(())
    }
    fn pinned(&self) -> Vec<String> {
        Vec::new()
    }
}

async fn re_embed(
    State(ctx): State<Arc<AppCtx>>,
    Tenant(tenant): Tenant,
    account: Option<Extension<Account>>,
    Query(q): Query<ReEmbedQuery>,
) -> ApiResult<Json<Value>> {
    let who = account.map(|Extension(a)| a.username).unwrap_or_default();
    if !is_admin(&who) {
        tracing::warn!(target: "napkin_web::slim", account = %who, "refused re-embed: not an admin");
        return Err(ApiError::new(
            403,
            "Only a Napkin admin can change how documents are stored.",
        ));
    }
    let (page, summary) = {
        let f = ctx.flags.read();
        (f.slim_page, f.slim_summary)
    };
    if page || summary {
        return Err(ApiError::new(
            409,
            "Turn slim_page and slim_summary off first: with either on, the next save slims again.",
        ));
    }
    let ws = ctx.workspace(&tenant);
    let dry_run = q.dry_run;
    // Background work: the lane is taken per document, so a save or a
    // deriver waits for one document at most, never the whole pass.
    let docs = {
        let ws = ws.clone();
        crate::timing::blocking(Lane::Background, move || documents(&ws)).await
    };
    let mut r = Report::of(dry_run);
    for id in docs {
        let ws = ws.clone();
        let mut report = std::mem::take(&mut r);
        r = crate::timing::blocking(Lane::Background, move || {
            one(&ws, &id, dry_run, &mut report);
            report
        })
        .await;
    }
    tracing::info!(
        target: "napkin_web::slim",
        account = %who,
        dry_run,
        changed = r.changed.len(),
        failed = r.failed.len(),
        "re-embed"
    );
    let total = |f: fn(&Changed) -> u64| r.changed.iter().map(f).sum::<u64>();
    Ok(Json(json!({
        "ok": true,
        "dry_run": r.dry_run,
        "changed": r.changed,
        "unchanged": r.unchanged,
        "failed": r.failed,
        "bytes_before": total(|c| c.before),
        "bytes_after": total(|c| c.after),
    })))
}
