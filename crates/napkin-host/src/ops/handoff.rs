// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Person handoff, the floor (`04-handoff-design.md` §2): assign, reassign,
//! recall, opened, done, and a copy made, as operations over a snapshot.
//!
//! No permission checks: anyone the shell lets act in the workspace may take
//! any step. Who took it is `ctx.actor`, never anything the request says, and
//! it is recorded twice: as the entry's `by` (for the handoff-level steps) and
//! as the `actor` of the step's `lease` decision. Each step is ONE change: the
//! entry, its decision and, when the step finished the last assignee, the
//! automatic `complete` (owner, Q-H5).
//!
//! The note never goes into a decision: the chain travels into every
//! spin-off, and the note stays inside the document (§4, confidentiality).

use clan_sdk::handoff::{self, action, Handoff, StepError};
use clan_sdk::Decision;
use serde_json::{json, Value};

use crate::ctx::Ctx;
use crate::document::Document;
use crate::error::{HostError, HostResult};

use super::{attributed, Outcome};

/// Now, as the host writes every other stamp.
pub fn now() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

fn refused(e: StepError) -> HostError {
    match e {
        StepError::State(m) => HostError::conflict(m),
        StepError::Invalid(m) => HostError::new(422, m),
    }
}

/// `keith@wk` or `human:keith@wk`, as the actor id a person is recorded under.
pub fn person(who: &str) -> String {
    let w = who.trim();
    if w.starts_with("human:") {
        w.to_string()
    } else {
        format!("human:{w}")
    }
}

fn people(who: &[String]) -> Vec<String> {
    who.iter()
        .filter(|w| !w.trim().is_empty())
        .map(|w| person(w))
        .collect()
}

/// `human:keith@wk` → `keith@wk`, for a rationale a person reads.
fn short(who: &str) -> &str {
    who.strip_prefix("human:").unwrap_or(who)
}

fn names(to: &[String]) -> String {
    to.iter().map(|w| short(w)).collect::<Vec<_>>().join(", ")
}

/// The handoff entry of `doc`, if it has one.
pub fn read(doc: &Document) -> HostResult<Option<Handoff>> {
    Ok(handoff::read(doc.clan())?)
}

/// One `lease` decision, attributed to `ctx`.
fn lease(
    ctx: &Ctx,
    doc: &Document,
    step: &str,
    rationale: String,
    at: &str,
    to: &[String],
) -> Decision {
    let mut d = handoff::lease_decision(step, rationale, at, doc.clan().document_id(), to);
    let who = attributed(ctx, "", handoff::LEASE_KIND);
    d.actor = who.actor;
    d.scope = who.scope;
    d.handler = who.handler;
    d.backend = who.backend;
    d
}

/// The reply every step gives: whether it wrote, the entry after it, and the
/// version it was based on (`base`; the session reports the one it made).
pub fn reply(doc: &Document, entry: Option<&Handoff>, changed: bool) -> Value {
    json!({
        "ok": true,
        "changed": changed,
        "doc": doc.id().as_str(),
        "base": doc.version().as_str(),
        "handoff": entry,
    })
}

/// When the step left every current assignee finished, the `complete` that
/// goes into the same change, with the actor whose step finished it.
fn completing(ctx: &Ctx, doc: &Document, entry: &mut Handoff, at: &str, out: &mut Vec<Decision>) {
    if !entry.all_finished() {
        return;
    }
    let d = lease(
        ctx,
        doc,
        action::COMPLETE,
        "Every assignee finished.".into(),
        at,
        &entry.to(),
    );
    entry.complete(ctx.actor.as_str(), at, d.id.as_deref().unwrap_or_default());
    out.push(d);
}

fn written(
    doc: &Document,
    entry: Handoff,
    decisions: Vec<Decision>,
    step: &str,
) -> HostResult<Outcome> {
    let bytes = handoff::write(doc.clan(), &entry, decisions, step)?;
    let change = doc.change(bytes)?;
    Ok(Outcome::changed(reply(doc, Some(&entry), true), change))
}

/// Hand the document to `who` (one or several people), with a short note.
/// From no handoff, a recalled one or a completed one; an assigned document
/// is a 409 (reassign it instead).
pub fn assign(
    ctx: &Ctx,
    doc: &Document,
    who: &[String],
    note: Option<&str>,
) -> HostResult<Outcome> {
    let prev = read(doc)?;
    let to = people(who);
    let at = now();
    let mut d = lease(
        ctx,
        doc,
        action::ASSIGN,
        format!("Assigned to {}.", names(&to)),
        &at,
        &to,
    );
    // The version handed over (§4, exports and snapshots).
    d.extra
        .insert("at_version".into(), doc.version().as_str().into());
    let id = d.id.clone().unwrap_or_default();
    let entry =
        Handoff::assign(prev.as_ref(), ctx.actor.as_str(), &at, note, &to, &id).map_err(refused)?;
    written(doc, entry, vec![d], action::ASSIGN)
}

/// Change who the document is handed to. `note`, when given, replaces it.
pub fn reassign(
    ctx: &Ctx,
    doc: &Document,
    who: &[String],
    note: Option<&str>,
) -> HostResult<Outcome> {
    let mut entry = read(doc)?
        .ok_or_else(|| HostError::conflict("this document is not assigned: assign it instead"))?;
    let to = people(who);
    let at = now();
    let d = lease(
        ctx,
        doc,
        action::REASSIGN,
        format!("Reassigned to {}.", names(&to)),
        &at,
        &to,
    );
    let id = d.id.clone().unwrap_or_default();
    entry
        .reassign(ctx.actor.as_str(), &at, note, &to, &id)
        .map_err(refused)?;
    let mut decisions = vec![d];
    completing(ctx, doc, &mut entry, &at, &mut decisions);
    written(doc, entry, decisions, action::REASSIGN)
}

/// Take the handoff back. It then reads as no handoff; copies stay.
pub fn recall(ctx: &Ctx, doc: &Document) -> HostResult<Outcome> {
    let mut entry = read(doc)?.ok_or_else(|| {
        HostError::conflict("this document is not assigned: there is nothing to recall")
    })?;
    let at = now();
    let to = entry.to();
    let d = lease(ctx, doc, action::RECALL, "Recalled.".into(), &at, &to);
    let id = d.id.clone().unwrap_or_default();
    entry
        .recall(ctx.actor.as_str(), &at, &id)
        .map_err(refused)?;
    written(doc, entry, vec![d], action::RECALL)
}

/// The person acting opened the document. Written once per assignee per
/// handoff (owner, Q-H3), as a `lease` `opened` that is not pinned. A later
/// open, a non-assignee, or no live handoff writes nothing: the reply says
/// `changed: false`. Serialised per document by `Session::perform`, so two
/// tabs opening at once write it once.
pub fn mark_opened(ctx: &Ctx, doc: &Document) -> HostResult<Outcome> {
    let Some(mut entry) = read(doc)? else {
        return Ok(Outcome::unchanged(reply(doc, None, false)));
    };
    let at = now();
    if !entry.mark_opened(ctx.actor.as_str(), &at) {
        return Ok(Outcome::unchanged(reply(doc, Some(&entry), false)));
    }
    let to = entry.to();
    let d = lease(ctx, doc, action::OPENED, "Opened.".into(), &at, &to);
    written(doc, entry, vec![d], action::OPENED)
}

/// `who` (by default the person acting) finished without making a copy.
/// When that finishes the last assignee, `complete` goes in the same change.
pub fn done(ctx: &Ctx, doc: &Document, who: Option<&str>) -> HostResult<Outcome> {
    let mut entry = read(doc)?.ok_or_else(|| {
        HostError::conflict("this document is not assigned: there is nothing to finish")
    })?;
    let who = who.map(person).unwrap_or_else(|| ctx.actor.to_string());
    let at = now();
    if !entry.mark_done(&who, &at).map_err(refused)? {
        return Ok(Outcome::unchanged(reply(doc, Some(&entry), false)));
    }
    let rationale = if who == ctx.actor.as_str() {
        "Done.".to_string()
    } else {
        format!("Marked done for {}.", short(&who))
    };
    let mut decisions = vec![lease(ctx, doc, action::DONE, rationale, &at, &[who])];
    completing(ctx, doc, &mut entry, &at, &mut decisions);
    written(doc, entry, decisions, action::DONE)
}

/// The person acting made `copy` (a spin-off) of this assigned document. The
/// entry lists it, a `lease` `copy_made` records it (the source's backref),
/// and, when it was the last assignee to finish, `complete` lands in the same
/// change (Q-H5: a crash between them must not leave a finished handoff open).
/// A document that is not assigned changes nothing.
pub fn note_copy(ctx: &Ctx, doc: &Document, copy: &str) -> HostResult<Outcome> {
    let Some(mut entry) = read(doc)? else {
        return Ok(Outcome::unchanged(reply(doc, None, false)));
    };
    let at = now();
    let who = ctx.actor.to_string();
    if !entry.note_copy(&who, copy, &at) {
        return Ok(Outcome::unchanged(reply(doc, Some(&entry), false)));
    }
    let counted = entry.to().contains(&who);
    let rationale = if counted {
        "Copy made.".to_string()
    } else {
        format!("Also copied by {}.", short(&who))
    };
    let mut d = lease(ctx, doc, action::COPY_MADE, rationale, &at, &entry.to());
    d.extra.insert("copy".into(), copy.into());
    let mut decisions = vec![d];
    completing(ctx, doc, &mut entry, &at, &mut decisions);
    let step = if entry.state == handoff::HandoffState::Completed {
        action::COMPLETE
    } else {
        action::COPY_MADE
    };
    written(doc, entry, decisions, step)
}
