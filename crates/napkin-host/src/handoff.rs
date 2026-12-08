// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Person handoff (the floor) for the shells: the session methods that run
//! [`crate::ops::handoff`] through [`Session::perform`] (serialised per
//! document, version-checked by the store), the listing's summary, and the
//! note a spin-off leaves in an assigned source.
//!
//! There is no guard anywhere here: the floor enforces nothing (§5). The hook
//! points a later `enforce: assignee_only` would use are `Session::perform`
//! and the bypass routes, unchanged.

use clan_sdk::handoff::{Handoff, HandoffState};
use clan_sdk::ClanFile;
use serde::Serialize;

use crate::ctx::Ctx;
use crate::document::{Document, Version};
use crate::error::HostResult;
use crate::log::log;
use crate::ops::handoff as op;
use crate::session::{Applied, Session};
use crate::store::{DocId, DocStore};

pub use clan_sdk::handoff::{AssigneeState, HANDOFF_PATH};

impl Session {
    /// The open document's handoff entry, if it has one.
    pub fn handoff(&self) -> HostResult<Option<Handoff>> {
        self.read(op::read)
    }

    pub fn handoff_assign_as(
        &self,
        ctx: &Ctx,
        who: &[String],
        note: Option<&str>,
    ) -> HostResult<Applied> {
        self.perform(ctx, |c, d| op::assign(c, d, who, note))
    }

    pub fn handoff_reassign_as(
        &self,
        ctx: &Ctx,
        who: &[String],
        note: Option<&str>,
    ) -> HostResult<Applied> {
        self.perform(ctx, |c, d| op::reassign(c, d, who, note))
    }

    pub fn handoff_recall_as(&self, ctx: &Ctx) -> HostResult<Applied> {
        self.perform(ctx, op::recall)
    }

    /// Called by the shell with a separate POST once the document is open,
    /// never by the open itself (a GET writes nothing).
    pub fn handoff_opened_as(&self, ctx: &Ctx) -> HostResult<Applied> {
        self.perform(ctx, op::mark_opened)
    }

    pub fn handoff_done_as(&self, ctx: &Ctx, who: Option<&str>) -> HostResult<Applied> {
        self.perform(ctx, |c, d| op::done(c, d, who))
    }
}

/// What the library listing says about a document's handoff
/// (`LibraryItem.handoff`): ids only, never the note.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct HandoffSummary {
    /// `assigned`, `recalled` or `completed`.
    pub state: String,
    /// Who it is handed to, as `human:<id>`.
    pub to: Vec<String>,
    /// Each of them, with where they are: `pending`, `opened`, `copy_made`, `done`.
    pub assignees: Vec<AssigneeSummary>,
    pub by: String,
    pub at: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct AssigneeSummary {
    pub who: String,
    pub state: String,
}

impl HandoffSummary {
    pub fn of(entry: &Handoff) -> Self {
        Self {
            state: entry.state.as_str().to_string(),
            to: entry.to(),
            assignees: entry
                .assignees
                .iter()
                .map(|a| AssigneeSummary {
                    who: a.who.clone(),
                    state: a.state.as_str().to_string(),
                })
                .collect(),
            by: entry.by.clone(),
            at: entry.at.clone(),
        }
    }
}

/// The summary of `clan`'s handoff, or `None` when it has none or it does not
/// parse. Read on every listing (the entry is small, and reading it fresh
/// means the listing cache, keyed on `updated_at`, which a handoff write
/// keeps, never shows a stale handoff).
pub fn summary(clan: &ClanFile) -> Option<HandoffSummary> {
    clan_sdk::handoff::read(clan)
        .ok()
        .flatten()
        .map(|e| HandoffSummary::of(&e))
}

/// A decision the listing must not count as someone editing the document:
/// a handoff step (Q-H3: "opened" must not move the pick-up row's
/// `last_editor`). Only the handoff's own `lease` actions: an edit-lock
/// take-over (`lease`, `lock_takeover`) is an edit like any other.
pub fn is_handoff_decision(d: &clan_sdk::Decision) -> bool {
    clan_sdk::handoff::is_handoff_step(d)
}

/// A spin-off from an assigned source: the copy noted in the source's entry,
/// with its `lease` `copy_made` and, when it finished the last assignee, the
/// automatic `complete`, in ONE change to the source. Best effort: the copy
/// already exists, so a source that cannot take the note is logged, not an
/// error. Read again and retried on a version conflict (another writer got
/// there between the read and the write). The `(before, after)` versions of
/// the source when it wrote.
pub fn note_copy(
    store: &dyn DocStore,
    ctx: &Ctx,
    source: &DocId,
    copy: &DocId,
) -> Option<(Version, Version)> {
    for _ in 0..3 {
        let doc = match Document::load(store.parts(), source.clone()) {
            Ok(d) => d,
            Err(e) => {
                log(&format!("handoff: copy of {source} not noted: {e}"));
                return None;
            }
        };
        if !doc.clan().has_entry(HANDOFF_PATH) {
            return None;
        }
        let outcome = match op::note_copy(ctx, &doc, copy.as_str()) {
            Ok(o) => o,
            Err(e) => {
                log(&format!("handoff: copy of {source} not noted: {e}"));
                return None;
            }
        };
        // nothing to note (not assigned now, or this copy is listed already)
        let change = outcome.changes.into_iter().next()?;
        match store.apply(&change) {
            Ok(v) => return Some((doc.version().clone(), v)),
            Err(e) if e.status == 409 => continue,
            Err(e) => {
                log(&format!("handoff: copy of {source} not noted: {e}"));
                return None;
            }
        }
    }
    log(&format!(
        "handoff: copy of {source} not noted: it kept changing"
    ));
    None
}

/// Whether the handoff reads as live (the banner shows): assigned.
pub fn is_live(entry: &Handoff) -> bool {
    entry.state == HandoffState::Assigned
}
