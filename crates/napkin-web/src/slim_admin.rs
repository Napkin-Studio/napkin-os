// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A tenant's stored documents in their slim form, once, and the way back
//! (features/slim-raw-copy; the owner, 2026-12-10: "the slimming step also
//! should be a one time thing").
//!
//! [`migrate`]: the first time a tenant's workspace opens in a process, every
//! library document saved before slimming is put into its slim stored form
//! ([`view::migrated_form`]: its page kept as a link, its summary computed as
//! it is read). When every document has moved, `migrated/slim-v1` records it
//! and later opens leave the library alone. A document that cannot be read or
//! rewritten stays as it is, is logged, and the next process tries again. It
//! runs before the workspace serves anything, so no open session can hold a
//! version it rewrites. Saves keep documents slim from then on.
//!
//! [`re_embed`]: the undo, kept only for the rollback week of the production
//! cutover (features/production-environment): `napkin-web re-embed [--apply]`,
//! run while web is stopped, puts every slim document back whole, so staging's
//! older build can read a copy. Delete it with the copy script's reverse
//! direction once that week is over. Downloads and exports are whole either
//! way; only the stored form changes.

use napkin_host::{view, BlobStore, Change, DocId, HostError, HostResult, Library as _, Version};
use serde::Serialize;

use crate::store::TenantStore;

/// The marker [`migrate`] leaves under a tenant's directory when it is done.
pub const SLIM_MARKER: &str = "migrated/slim-v1";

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

/// What a pass did.
#[derive(Serialize, Debug, Clone, Default, PartialEq, Eq)]
pub struct Report {
    pub dry_run: bool,
    pub changed: Vec<Changed>,
    /// Documents already in the wanted form.
    pub unchanged: usize,
    pub failed: Vec<Failed>,
}

impl Report {
    pub fn bytes_before(&self) -> u64 {
        self.changed.iter().map(|c| c.before).sum()
    }
    pub fn bytes_after(&self) -> u64 {
        self.changed.iter().map(|c| c.after).sum()
    }
}

/// Put every library document of `store` into its slim stored form, once per
/// tenant. `None` when the tenant has done it already, or has no directory
/// yet (a new tenant has nothing saved before slimming).
pub fn migrate(store: &TenantStore) -> Option<Report> {
    let marker = store.root().join(SLIM_MARKER);
    if !store.root().is_dir() || marker.exists() {
        return None;
    }
    let report = pass(store, false, view::migrated_form);
    if report.failed.is_empty() {
        let written = marker
            .parent()
            .map_or(Ok(()), std::fs::create_dir_all)
            .and_then(|_| std::fs::write(&marker, b""));
        if let Err(e) = written {
            tracing::warn!(target: "napkin_web::slim", error = %e, "slim migration done; marker not written, it runs again");
        }
    }
    Some(report)
}

/// Put every slim document of `store` back whole. With `dry_run`, only report.
/// Applied, it also removes the migration's marker, so a later start slims
/// the tenant again.
pub fn re_embed(store: &TenantStore, dry_run: bool) -> Report {
    let report = pass(store, dry_run, view::whole_form);
    if !dry_run {
        let _ = std::fs::remove_file(store.root().join(SLIM_MARKER));
    }
    report
}

/// One pass over the library documents of `store` (ids `doc-…`, never an app
/// template or the home page), each rewritten to `form` of its bytes. Every
/// write is checked against the version read and stored exactly as given.
fn pass(
    store: &TenantStore,
    dry_run: bool,
    form: fn(&[u8], &dyn BlobStore) -> HostResult<Option<Vec<u8>>>,
) -> Report {
    let mut report = Report {
        dry_run,
        ..Report::default()
    };
    let mut docs: Vec<DocId> = store
        .documents()
        .into_iter()
        .filter(|d| d.as_str().starts_with("doc-"))
        .collect();
    docs.sort_by(|a, b| a.as_str().cmp(b.as_str()));
    for id in docs {
        let fail = |e: &HostError| Failed {
            doc: id.as_str().to_string(),
            error: e.to_string(),
        };
        let bytes = match napkin_host::PartStore::read(store, &id) {
            Ok(b) => b,
            Err(e) => {
                report.failed.push(fail(&e));
                continue;
            }
        };
        let next = match form(&bytes, store) {
            Ok(Some(n)) if n != bytes => n,
            Ok(_) => {
                report.unchanged += 1;
                continue;
            }
            Err(e) => {
                report.failed.push(fail(&e));
                continue;
            }
        };
        if !dry_run {
            let change = Change::replace(id.clone(), Version::of_archive(&bytes), next.clone());
            if let Err(e) = store.apply_as_given(&change) {
                report.failed.push(fail(&e));
                continue;
            }
        }
        report.changed.push(Changed {
            doc: id.as_str().to_string(),
            before: bytes.len() as u64,
            after: next.len() as u64,
        });
    }
    report
}
