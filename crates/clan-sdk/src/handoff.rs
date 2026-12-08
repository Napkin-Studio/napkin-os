// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `shared/handoff.yaml`: who a document has been handed to (person handoff,
//! the floor; `docs/analysis/multi-user-sync/04-handoff-design.md`).
//!
//! The entry is a visible, recorded convention. It enforces nothing
//! (`enforce: none`): anyone in the workspace may assign, reassign, recall or
//! mark done, and anyone may still edit an assigned document. Every change is
//! the entry plus one `lease` decision in the chain, pinned except `opened`.
//!
//! Rules this module keeps:
//! - The entry is registered in the manifest with role [`HANDOFF_ROLE`], so its
//!   hash is checked by `clan validate`.
//! - A spin-off does not carry it ("the lease does not travel"); see
//!   [`strip`], called by `instantiate::spinoff` and `make_template`.
//! - `by` is whoever the writer says made the change. A host stamps it from
//!   its authenticated context, never from a request body.
//! - A handoff write is not work in the document: it mints a new revision but
//!   keeps `updated_at`, so "pick up where you left off" does not reorder.
//!
//! The state machine is pure ([`Handoff::assign`], [`Handoff::reassign`],
//! [`Handoff::recall`], [`Handoff::mark_opened`], [`Handoff::mark_done`],
//! [`Handoff::note_copy`], [`Handoff::complete`]); [`write`] puts an entry and
//! its decisions into the next revision in one change.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::container::{ClanBuilder, ClanFile, MANIFEST_PATH};
use crate::decision::{Decision, DecisionChain};
use crate::error::{Error, Result};
use crate::manifest::{FileEntry, Lineage};

/// Where the entry lives.
pub const HANDOFF_PATH: &str = "shared/handoff.yaml";
/// Its role in the manifest's file registry.
pub const HANDOFF_ROLE: &str = "handoff";
/// The entry's own format version (`v`).
pub const HANDOFF_VERSION: u32 = 1;
/// `enforce: none`: the only value this floor writes. A later version may say
/// `assignee_only` without a migration.
pub const ENFORCE_NONE: &str = "none";
/// Every handoff change is one decision of this kind (`lease` is known to both
/// the released and the repo-built `clan validate`; a new kind is not).
pub const LEASE_KIND: &str = "lease";
/// The `agent` every handoff decision is written under. Who acted is `actor`.
pub const HANDOFF_AGENT: &str = "napkin-handoff";
/// `lineage.delta` of a revision whose only change is a handoff write. A
/// whole-project save (Production) uses it to tell such a revision apart.
pub const HANDOFF_DELTA_PREFIX: &str = "handoff: ";

/// The `lease` actions, as written in `action`.
pub mod action {
    pub const ASSIGN: &str = "assign";
    pub const REASSIGN: &str = "reassign";
    pub const RECALL: &str = "recall";
    pub const OPENED: &str = "opened";
    pub const DONE: &str = "done";
    pub const COMPLETE: &str = "complete";
    /// A copy of the document was made (a spin-off) while it was assigned.
    /// Written beside the entry update, in the same change.
    pub const COPY_MADE: &str = "copy_made";

    /// Every handoff step's action. `lease` is not the handoff's alone: an
    /// edit-lock take-over is a `lease` too (`lock_takeover`), and it is an
    /// edit, not a handoff step.
    pub const ALL: [&str; 7] = [ASSIGN, REASSIGN, RECALL, OPENED, DONE, COMPLETE, COPY_MADE];
}

/// Whether `d` is a handoff step: a `lease` decision whose action is one of
/// [`action::ALL`]. Another `lease` (a take-over, `lock_takeover`) is an
/// ordinary edit: it names its actor as the last editor, and a whole-project
/// save never carries it as a handoff write.
pub fn is_handoff_step(d: &Decision) -> bool {
    d.kind.as_deref() == Some(LEASE_KIND) && action::ALL.contains(&d.action.as_str())
}

/// Whether a `lease` decision with this action is pinned. Only `opened` is
/// not (owner, Q-H3): the entry holds the state, so that line may compress.
pub fn pinned(action: &str) -> bool {
    action != action::OPENED
}

/// The handoff as a whole.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum HandoffState {
    Assigned,
    /// Reads as "no handoff": the banner is gone, copies stay.
    Recalled,
    /// Every current assignee finished (worked out, never timed).
    Completed,
}

impl HandoffState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Assigned => "assigned",
            Self::Recalled => "recalled",
            Self::Completed => "completed",
        }
    }
}

/// One assignee's progress.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AssigneeState {
    Pending,
    Opened,
    CopyMade,
    Done,
}

impl AssigneeState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Opened => "opened",
            Self::CopyMade => "copy_made",
            Self::Done => "done",
        }
    }

    /// Finished, for automatic completion.
    pub fn finished(self) -> bool {
        matches!(self, Self::CopyMade | Self::Done)
    }
}

/// A copy of the document someone made (a spin-off), by its document id.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct CopyRef {
    /// The copy's store id (what the shell opens).
    pub doc: String,
    pub at: String,
    /// Who made it; set on [`Handoff::also_copied`] entries.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub who: Option<String>,
}

/// One person the document is handed to.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Assignee {
    /// `human:<id>`.
    pub who: String,
    pub state: AssigneeState,
    #[serde(default)]
    pub opened_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub done_at: Option<String>,
    #[serde(default)]
    pub copies: Vec<CopyRef>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_yaml::Value>,
}

impl Assignee {
    fn pending(who: &str) -> Self {
        Self {
            who: who.to_string(),
            state: AssigneeState::Pending,
            opened_at: None,
            done_at: None,
            copies: Vec::new(),
            extra: BTreeMap::new(),
        }
    }
}

/// `shared/handoff.yaml`.
///
/// `by`, `at` and `decision` describe the last change to the handoff as a
/// whole (assign, reassign, recall, complete): what the banner reads as
/// "Assigned to Keith · by Sam". An assignee's own steps (opened, a copy,
/// done) are recorded on that assignee and in the chain.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Handoff {
    pub v: u32,
    pub enforce: String,
    pub state: HandoffState,
    pub by: String,
    pub at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default)]
    pub assignees: Vec<Assignee>,
    /// Copies made by someone who is not a current assignee: a non-assignee's
    /// spin-off ("also copied by Sam"), or a copy whose maker a reassign took
    /// off the list. Listed, never counted.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub also_copied: Vec<CopyRef>,
    /// The `lease` decision behind this state.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decision: Option<String>,
    /// Fields a newer writer added, kept on a read-modify-write.
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_yaml::Value>,
}

/// Why a handoff step was refused. A host maps these to 409 (the state moved
/// on) or 422 (the request makes no sense).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StepError {
    /// The step does not apply in the current state.
    State(String),
    /// The request itself is wrong (nobody named, someone not an assignee).
    Invalid(String),
}

impl std::fmt::Display for StepError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::State(m) | Self::Invalid(m) => f.write_str(m),
        }
    }
}

/// The longest note the entry keeps; the long note belongs in
/// `agent/next-agent-brief.md`.
pub const NOTE_MAX: usize = 500;

fn clean_people(who: &[String]) -> std::result::Result<Vec<String>, StepError> {
    let mut out: Vec<String> = Vec::new();
    for w in who {
        let w = w.trim();
        if w.is_empty() {
            continue;
        }
        if !w.starts_with("human:") || w.len() <= "human:".len() || w.contains(char::is_whitespace)
        {
            return Err(StepError::Invalid(format!(
                "{w:?} is not a person (expected human:<id>)"
            )));
        }
        if !out.iter().any(|o| o == w) {
            out.push(w.to_string());
        }
    }
    if out.is_empty() {
        return Err(StepError::Invalid("name at least one person".into()));
    }
    Ok(out)
}

fn clean_note(note: Option<&str>) -> Option<String> {
    let n = note?.trim();
    if n.is_empty() {
        return None;
    }
    Some(n.chars().take(NOTE_MAX).collect())
}

impl Handoff {
    /// A new handoff to `who`: from no entry, or from one that was recalled or
    /// completed. An assigned document is reassigned instead.
    pub fn assign(
        prev: Option<&Handoff>,
        by: &str,
        at: &str,
        note: Option<&str>,
        who: &[String],
        decision: &str,
    ) -> std::result::Result<Handoff, StepError> {
        if let Some(p) = prev {
            if p.state == HandoffState::Assigned {
                return Err(StepError::State(
                    "this document is already assigned: reassign or recall it".into(),
                ));
            }
        }
        let who = clean_people(who)?;
        Ok(Handoff {
            v: HANDOFF_VERSION,
            enforce: prev
                .map(|p| p.enforce.clone())
                .unwrap_or_else(|| ENFORCE_NONE.to_string()),
            state: HandoffState::Assigned,
            by: by.to_string(),
            at: at.to_string(),
            note: clean_note(note),
            assignees: who.iter().map(|w| Assignee::pending(w)).collect(),
            also_copied: Vec::new(),
            decision: Some(decision.to_string()),
            extra: prev.map(|p| p.extra.clone()).unwrap_or_default(),
        })
    }

    /// Change who. A new handoff starts for everyone on the new list, so
    /// `opened` is cleared and may be written again. Someone kept on the list
    /// keeps the copies they made and a `done`: those count, because their
    /// maker is still assigned. Someone taken off the list keeps their copies
    /// listed under [`Self::also_copied`]. `note`, when given, replaces it.
    pub fn reassign(
        &mut self,
        by: &str,
        at: &str,
        note: Option<&str>,
        who: &[String],
        decision: &str,
    ) -> std::result::Result<(), StepError> {
        if self.state != HandoffState::Assigned {
            return Err(StepError::State(
                "this document is not assigned now: assign it instead".into(),
            ));
        }
        let who = clean_people(who)?;
        let old = std::mem::take(&mut self.assignees);
        for a in &old {
            if !who.contains(&a.who) {
                for c in &a.copies {
                    self.also_copied.push(CopyRef {
                        who: Some(a.who.clone()),
                        ..c.clone()
                    });
                }
            }
        }
        self.assignees = who
            .iter()
            .map(|w| match old.iter().find(|a| &a.who == w) {
                Some(kept) => {
                    let mut k = kept.clone();
                    k.opened_at = None;
                    k.state = if !k.copies.is_empty() {
                        AssigneeState::CopyMade
                    } else if k.state == AssigneeState::Done {
                        AssigneeState::Done
                    } else {
                        AssigneeState::Pending
                    };
                    k
                }
                None => Assignee::pending(w),
            })
            .collect();
        // A copy listed as someone else's whose maker is now assigned counts again.
        let mut rest = Vec::new();
        for c in std::mem::take(&mut self.also_copied) {
            match c
                .who
                .as_deref()
                .and_then(|w| self.assignees.iter_mut().find(|a| a.who == w))
            {
                Some(a) => {
                    a.copies.push(CopyRef { who: None, ..c });
                    a.state = AssigneeState::CopyMade;
                }
                None => rest.push(c),
            }
        }
        self.also_copied = rest;
        if let Some(n) = note {
            self.note = clean_note(Some(n));
        }
        self.by = by.to_string();
        self.at = at.to_string();
        self.decision = Some(decision.to_string());
        Ok(())
    }

    /// Take the handoff back. Copies stay listed ("made before recall").
    pub fn recall(
        &mut self,
        by: &str,
        at: &str,
        decision: &str,
    ) -> std::result::Result<(), StepError> {
        if self.state != HandoffState::Assigned {
            return Err(StepError::State(
                "this document is not assigned now: there is nothing to recall".into(),
            ));
        }
        self.state = HandoffState::Recalled;
        self.by = by.to_string();
        self.at = at.to_string();
        self.decision = Some(decision.to_string());
        Ok(())
    }

    /// `who` opened the document. True only on that assignee's first open in
    /// this handoff; a later open, a non-assignee's open, or an open of a
    /// handoff that is not live changes nothing.
    pub fn mark_opened(&mut self, who: &str, at: &str) -> bool {
        if self.state != HandoffState::Assigned {
            return false;
        }
        match self.assignees.iter_mut().find(|a| a.who == who) {
            Some(a) if a.state == AssigneeState::Pending && a.opened_at.is_none() => {
                a.state = AssigneeState::Opened;
                a.opened_at = Some(at.to_string());
                true
            }
            Some(a) if a.opened_at.is_none() => {
                // finished before opening here (a copy made from the library)
                a.opened_at = Some(at.to_string());
                true
            }
            _ => false,
        }
    }

    /// `who` finished without making a copy. True when that changed anything.
    pub fn mark_done(&mut self, who: &str, at: &str) -> std::result::Result<bool, StepError> {
        if self.state != HandoffState::Assigned {
            return Err(StepError::State(
                "this document is not assigned now: there is nothing to finish".into(),
            ));
        }
        let Some(a) = self.assignees.iter_mut().find(|a| a.who == who) else {
            return Err(StepError::Invalid(format!(
                "{who} is not one of the people this document is assigned to"
            )));
        };
        if a.state.finished() {
            return Ok(false);
        }
        a.state = AssigneeState::Done;
        a.done_at = Some(at.to_string());
        Ok(true)
    }

    /// `who` made the copy `doc`. An assignee's copy counts (`copy_made`);
    /// anyone else's is listed under [`Self::also_copied`]. Nothing changes
    /// when the handoff is not live.
    pub fn note_copy(&mut self, who: &str, doc: &str, at: &str) -> bool {
        if self.state != HandoffState::Assigned {
            return false;
        }
        let copy = CopyRef {
            doc: doc.to_string(),
            at: at.to_string(),
            who: None,
        };
        match self.assignees.iter_mut().find(|a| a.who == who) {
            Some(a) => {
                if a.copies.iter().any(|c| c.doc == doc) {
                    return false;
                }
                a.copies.push(copy);
                a.state = AssigneeState::CopyMade;
            }
            None => {
                if self.also_copied.iter().any(|c| c.doc == doc) {
                    return false;
                }
                self.also_copied.push(CopyRef {
                    who: Some(who.to_string()),
                    ..copy
                });
            }
        }
        true
    }

    /// Every current assignee has finished (a copy made, or done).
    pub fn all_finished(&self) -> bool {
        self.state == HandoffState::Assigned
            && !self.assignees.is_empty()
            && self.assignees.iter().all(|a| a.state.finished())
    }

    /// Mark the handoff completed: `by` is the person whose step finished it.
    pub fn complete(&mut self, by: &str, at: &str, decision: &str) {
        self.state = HandoffState::Completed;
        self.by = by.to_string();
        self.at = at.to_string();
        self.decision = Some(decision.to_string());
    }

    /// The people it is handed to, in order.
    pub fn to(&self) -> Vec<String> {
        self.assignees.iter().map(|a| a.who.clone()).collect()
    }

    pub fn from_yaml(bytes: &[u8]) -> Result<Self> {
        serde_yaml::from_slice(bytes)
            .map_err(|e| Error::OutputRejected(format!("{HANDOFF_PATH} does not parse: {e}")))
    }

    pub fn to_yaml(&self) -> Result<Vec<u8>> {
        Ok(serde_yaml::to_string(self)?.into_bytes())
    }
}

/// The document's handoff entry, or `None` when it was never assigned.
pub fn read(clan: &ClanFile) -> Result<Option<Handoff>> {
    if !clan.has_entry(HANDOFF_PATH) {
        return Ok(None);
    }
    Handoff::from_yaml(&clan.read_entry(HANDOFF_PATH)?).map(Some)
}

/// One `lease` decision for a handoff step, unattributed: the caller sets
/// `actor` (and `scope`) from its context. `to` is who the handoff names after
/// the step; `document_id` addresses it (`<document_id>#handoff`).
pub fn lease_decision(
    step: &str,
    rationale: impl Into<String>,
    at: &str,
    document_id: &str,
    to: &[String],
) -> Decision {
    let mut d = Decision::new(HANDOFF_AGENT, step, rationale, at);
    d.kind = Some(LEASE_KIND.to_string());
    d.pinned = pinned(step);
    d.targets = vec![format!("{document_id}#handoff")];
    if !to.is_empty() {
        d.extra.insert(
            "to".into(),
            serde_yaml::Value::Sequence(to.iter().map(|w| w.clone().into()).collect()),
        );
    }
    d
}

/// The registry line for the entry.
pub fn file_entry() -> FileEntry {
    FileEntry {
        id: "handoff".into(),
        path: HANDOFF_PATH.into(),
        role: HANDOFF_ROLE.into(),
        content_type: "application/yaml".into(),
        priority: None,
        sha256: None,
        linked: false,
    }
}

/// The next revision of `parent` with `entry` as its handoff and `decisions`
/// prepended to its chain in the order given (the last is the newest), in one
/// change. Everything else is carried byte for byte. `updated_at` is kept: a
/// handoff is not work in the document. `lineage.delta` says
/// `handoff: <step>`.
pub fn write(
    parent: &ClanFile,
    entry: &Handoff,
    decisions: Vec<Decision>,
    step: &str,
) -> Result<Vec<u8>> {
    const CHAIN: &str = "agent/decision-chain.yaml";
    let pm = parent.manifest();
    let mut manifest = pm.clone();
    manifest.next_revision();
    manifest.lineage = Some(Lineage {
        parent_id: pm.id.clone(),
        parent_uri: format!("file:///unknown/{}.clan", pm.id),
        parent_sha256: Some(parent.sha256()),
        delta: format!("{HANDOFF_DELTA_PREFIX}{step}"),
        parents: Vec::new(),
        merge: false,
        carried: pm.carried().cloned(),
        attached: pm.attached().to_vec(),
    });
    if !manifest.files.iter().any(|f| f.path == HANDOFF_PATH) {
        manifest.files.push(file_entry());
    }
    let mut chain = if parent.has_entry(CHAIN) {
        DecisionChain::from_yaml(&parent.read_entry(CHAIN)?)?
    } else {
        DecisionChain::default()
    };
    for d in decisions {
        chain.prepend(d);
    }
    let mut b = ClanBuilder::new(manifest);
    for (path, bytes) in parent.read_all_entries()? {
        if path == MANIFEST_PATH || path == HANDOFF_PATH || path == CHAIN {
            continue;
        }
        b.add_entry(path, bytes);
    }
    b.add_entry(HANDOFF_PATH, entry.to_yaml()?);
    b.add_entry(CHAIN, chain.to_yaml()?);
    b.build()
}

/// Leave the entry behind: what a spin-off and a template do, because the
/// lease does not travel (`os-layer.md` §5). Removes it from the registry and
/// from the entries about to be written.
pub fn strip(files: &mut Vec<FileEntry>, entries: &mut Vec<(String, Vec<u8>)>) {
    files.retain(|f| f.path != HANDOFF_PATH);
    entries.retain(|(p, _)| p != HANDOFF_PATH);
}

/// Whether `clan` is a revision a handoff write produced (its last change was
/// a handoff and nothing else).
pub fn is_handoff_revision(clan: &ClanFile) -> bool {
    clan.manifest()
        .lineage
        .as_ref()
        .is_some_and(|l| l.delta.starts_with(HANDOFF_DELTA_PREFIX))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAM: &str = "human:sam@wk";
    const KEITH: &str = "human:keith@wk";
    const AOIFE: &str = "human:aoife@wk";

    fn people(p: &[&str]) -> Vec<String> {
        p.iter().map(|s| s.to_string()).collect()
    }

    fn assigned(to: &[&str]) -> Handoff {
        Handoff::assign(
            None,
            SAM,
            "t0",
            Some("Deck for Friday."),
            &people(to),
            "d_1",
        )
        .unwrap()
    }

    #[test]
    fn an_assign_names_everyone_pending_with_enforce_none() {
        let h = assigned(&[KEITH, AOIFE, KEITH]);
        assert_eq!(h.v, 1);
        assert_eq!(h.enforce, "none");
        assert_eq!(h.state, HandoffState::Assigned);
        assert_eq!(h.by, SAM);
        assert_eq!(h.to(), people(&[KEITH, AOIFE]), "deduplicated, in order");
        assert!(h
            .assignees
            .iter()
            .all(|a| a.state == AssigneeState::Pending));
        assert_eq!(h.decision.as_deref(), Some("d_1"));
    }

    #[test]
    fn an_assign_needs_a_person_and_refuses_an_assigned_document() {
        assert!(matches!(
            Handoff::assign(None, SAM, "t", None, &[], "d"),
            Err(StepError::Invalid(_))
        ));
        assert!(matches!(
            Handoff::assign(None, SAM, "t", None, &people(&["keith"]), "d"),
            Err(StepError::Invalid(_))
        ));
        let h = assigned(&[KEITH]);
        assert!(matches!(
            Handoff::assign(Some(&h), SAM, "t", None, &people(&[AOIFE]), "d"),
            Err(StepError::State(_))
        ));
    }

    #[test]
    fn assigning_yourself_is_allowed() {
        let h = Handoff::assign(None, SAM, "t", None, &people(&[SAM]), "d").unwrap();
        assert_eq!(h.to(), people(&[SAM]));
    }

    #[test]
    fn opened_is_written_once_per_assignee_and_never_for_anyone_else() {
        let mut h = assigned(&[KEITH]);
        assert!(h.mark_opened(KEITH, "t1"));
        assert!(!h.mark_opened(KEITH, "t2"), "a later open changes nothing");
        assert!(
            !h.mark_opened(AOIFE, "t3"),
            "a non-assignee changes nothing"
        );
        assert_eq!(h.assignees[0].state, AssigneeState::Opened);
        assert_eq!(h.assignees[0].opened_at.as_deref(), Some("t1"));
    }

    #[test]
    fn the_last_assignee_finishing_makes_it_complete() {
        let mut h = assigned(&[KEITH, AOIFE]);
        assert!(h.note_copy(KEITH, "doc-k", "t1"));
        assert!(!h.all_finished());
        assert!(h.note_copy(AOIFE, "doc-a", "t2"));
        assert!(h.all_finished());
        h.complete(AOIFE, "t2", "d_9");
        assert_eq!(h.state, HandoffState::Completed);
        assert_eq!(h.by, AOIFE);
    }

    #[test]
    fn done_without_a_copy_counts_and_a_non_assignee_copy_does_not() {
        let mut h = assigned(&[KEITH, AOIFE]);
        assert!(h.mark_done(KEITH, "t1").unwrap());
        assert!(h.note_copy(SAM, "doc-s", "t2"), "listed");
        assert!(!h.all_finished(), "a non-assignee's copy does not count");
        assert_eq!(h.also_copied[0].who.as_deref(), Some(SAM));
        assert!(h.note_copy(AOIFE, "doc-a", "t3"));
        assert!(h.all_finished());
        assert!(matches!(h.mark_done(SAM, "t"), Err(StepError::Invalid(_))));
    }

    #[test]
    fn a_reassign_restarts_opened_and_keeps_only_current_makers_copies_counting() {
        let mut h = assigned(&[KEITH, AOIFE]);
        h.mark_opened(KEITH, "t1");
        h.note_copy(AOIFE, "doc-a", "t2");
        h.reassign(AOIFE, "t3", None, &people(&[KEITH, SAM]), "d_2")
            .unwrap();
        assert_eq!(h.to(), people(&[KEITH, SAM]));
        let k = &h.assignees[0];
        assert_eq!(k.state, AssigneeState::Pending, "a new handoff");
        assert!(k.opened_at.is_none(), "keith may be opened again");
        assert_eq!(h.also_copied.len(), 1, "aoife's copy is still listed");
        assert_eq!(h.by, AOIFE);
        assert!(h.mark_opened(KEITH, "t4"));
    }

    #[test]
    fn a_recall_keeps_copies_and_stops_further_steps() {
        let mut h = assigned(&[KEITH]);
        h.note_copy(KEITH, "doc-k", "t1");
        h.recall(KEITH, "t2", "d_3").unwrap();
        assert_eq!(h.state, HandoffState::Recalled);
        assert_eq!(h.assignees[0].copies.len(), 1, "made before recall");
        assert!(!h.mark_opened(KEITH, "t3"));
        assert!(!h.note_copy(KEITH, "doc-2", "t3"));
        assert!(h.recall(SAM, "t", "d").is_err());
        assert!(h.reassign(SAM, "t", None, &people(&[SAM]), "d").is_err());
        let again = Handoff::assign(Some(&h), SAM, "t4", None, &people(&[AOIFE]), "d_4");
        assert!(again.is_ok(), "a recalled document may be assigned again");
    }

    #[test]
    fn lease_decisions_are_pinned_except_opened() {
        for step in [
            action::ASSIGN,
            action::REASSIGN,
            action::RECALL,
            action::DONE,
            action::COMPLETE,
            action::COPY_MADE,
        ] {
            let d = lease_decision(step, "why", "t", "doc", &people(&[KEITH]));
            assert!(d.pinned, "{step} is pinned");
            assert_eq!(d.kind.as_deref(), Some("lease"));
            assert!(d.kind_is_known());
        }
        assert!(!lease_decision(action::OPENED, "why", "t", "doc", &[]).pinned);
    }

    #[test]
    fn only_the_handoff_actions_of_a_lease_are_handoff_steps() {
        for step in action::ALL {
            let d = lease_decision(step, "why", "t", "doc", &people(&[KEITH]));
            assert!(is_handoff_step(&d), "{step} is a handoff step");
        }
        // an edit-lock take-over is a lease too, and an edit
        let mut takeover = Decision::new(KEITH, "lock_takeover", "took over insight", "t");
        takeover.kind = Some(LEASE_KIND.to_string());
        assert!(!is_handoff_step(&takeover));
        // a handoff word on another kind is not a handoff step either
        let mut other = Decision::new(KEITH, action::ASSIGN, "why", "t");
        other.kind = Some("patch".to_string());
        assert!(!is_handoff_step(&other));
    }

    #[test]
    fn an_entry_round_trips_and_keeps_unknown_fields() {
        let mut h = assigned(&[KEITH]);
        h.extra.insert("later".into(), "kept".into());
        let back = Handoff::from_yaml(&h.to_yaml().unwrap()).unwrap();
        assert_eq!(back, h);
        let text = String::from_utf8(h.to_yaml().unwrap()).unwrap();
        assert!(text.contains("enforce: none"), "{text}");
        assert!(text.contains("opened_at: null"), "{text}");
    }
}
