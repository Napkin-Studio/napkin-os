// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Keeping a workspace's stored documents slim, or whole again
//! (features/slim-raw-copy, decided 2026-12-08).
//!
//! `POST /api/t/{tenant}/slim?dry_run=true`: puts every document a save would
//! slim now (`slim_page`, `slim_summary`) into its slim stored form. A save
//! slims only the document it writes; this is the backfill for the rest.
//! Refused (409) while both flags are off.
//!
//! `POST /api/t/{tenant}/slim?undo=true&dry_run=true`: puts every slim
//! document back whole: its page embedded again and its projection whole.
//! Refused (409) while either flag is on, since the next save would slim the
//! document again. The rollback: turn both flags off, wait for the reload
//! (10 s), then undo.
//!
//! A dry run (the default) only reports. Napkin admins only. A document a
//! person saved in the meantime is left as it is and reported as failed (the
//! version check refuses the write); run again to take it. Downloads and
//! exports are whole either way; only the stored form changes.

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
    Router::new().route("/t/{tenant}/slim", axum::routing::post(slim))
}

#[derive(Deserialize)]
struct SlimQuery {
    #[serde(default = "yes")]
    dry_run: bool,
    #[serde(default)]
    undo: bool,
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
    pub undo: bool,
    pub changed: Vec<Changed>,
    /// Documents already in the form asked for, or never slimmed (not one of
    /// `view::SLIM_APPS`, not shown with its app's view, a template).
    pub unchanged: usize,
    pub failed: Vec<Failed>,
}

/// Which way a pass goes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pass {
    /// Into the slim form, with these parts slimmed.
    Slim { page: bool, summary: bool },
    /// Back to the whole form.
    Undo,
}

/// A file store that only names what it is given, so a dry run's slim form
/// writes nothing.
struct Naming;

impl BlobStore for Naming {
    fn put(&self, bytes: &[u8]) -> HostResult<String> {
        Ok(clan_sdk::hash::sha256_prefixed(bytes))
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

/// Take every document of `ws` the way `pass` says. Each write is checked
/// against the version read, through the store's one write, so it never
/// overwrites a save made meanwhile; the document's cached session is then
/// dropped, so the next request reads the new stored form.
pub fn run(ws: &Workspace, pass: Pass, dry_run: bool) -> Report {
    let mut report = Report::of(pass, dry_run);
    for id in documents(ws) {
        one(ws, &id, pass, dry_run, &mut report);
    }
    report
}

impl Report {
    fn of(pass: Pass, dry_run: bool) -> Report {
        Report {
            dry_run,
            undo: pass == Pass::Undo,
            ..Report::default()
        }
    }
}

/// The documents a pass visits, in id order: none in a store without a file
/// store, where nothing can be slim.
fn documents(ws: &Workspace) -> Vec<DocId> {
    if ws.store.blobs().is_none() {
        return Vec::new();
    }
    let mut docs = ws.store.documents();
    docs.sort_by(|a, b| a.as_str().cmp(b.as_str()));
    docs
}

/// One document of a pass, into `report`.
fn one(ws: &Workspace, id: &DocId, pass: Pass, dry_run: bool, report: &mut Report) {
    let Some(blobs) = ws.store.blobs() else {
        return;
    };
    let fail = |e: &HostError| Failed {
        doc: id.as_str().to_string(),
        error: e.to_string(),
    };
    let bytes = match ws.store.read(id) {
        Ok(b) => b,
        Err(e) => return report.failed.push(fail(&e)),
    };
    let next = match pass {
        Pass::Slim { page, summary } => {
            let into: &dyn BlobStore = if dry_run { &Naming } else { blobs };
            view::slim_form(&bytes, into, page, summary)
        }
        Pass::Undo => view::whole_form(&bytes, blobs),
    };
    let next = match next {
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

async fn slim(
    State(ctx): State<Arc<AppCtx>>,
    Tenant(tenant): Tenant,
    account: Option<Extension<Account>>,
    Query(q): Query<SlimQuery>,
) -> ApiResult<Json<Value>> {
    if let Some(Extension(a)) = &account {
        if !is_admin(&a.username) {
            return Err(ApiError::new(
                403,
                "Only a Napkin admin can change how documents are stored.",
            ));
        }
    }
    let (page, summary) = {
        let f = ctx.flags.read();
        (f.slim_page, f.slim_summary)
    };
    let pass = match (q.undo, page || summary) {
        (false, false) => {
            return Err(ApiError::new(
                409,
                "Turn slim_page or slim_summary on first: a save would keep these documents whole.",
            ))
        }
        (true, true) => return Err(ApiError::new(
            409,
            "Turn slim_page and slim_summary off first: with either on, the next save slims again.",
        )),
        (false, true) => Pass::Slim { page, summary },
        (true, false) => Pass::Undo,
    };
    let ws = ctx.workspace(&tenant);
    let dry_run = q.dry_run;
    // A backfill is background work: the lane is taken per document, so a
    // save or a deriver waits for one document at most, never the whole pass.
    let docs = {
        let ws = ws.clone();
        crate::timing::blocking(Lane::Background, move || documents(&ws)).await
    };
    let mut r = Report::of(pass, dry_run);
    for id in docs {
        let ws = ws.clone();
        let mut report = std::mem::take(&mut r);
        r = crate::timing::blocking(Lane::Background, move || {
            one(&ws, &id, pass, dry_run, &mut report);
            report
        })
        .await;
    }
    let total = |f: fn(&Changed) -> u64| r.changed.iter().map(f).sum::<u64>();
    Ok(Json(json!({
        "ok": true,
        "dry_run": r.dry_run,
        "undo": r.undo,
        "changed": r.changed,
        "unchanged": r.unchanged,
        "failed": r.failed,
        "bytes_before": total(|c| c.before),
        "bytes_after": total(|c| c.after),
    })))
}
