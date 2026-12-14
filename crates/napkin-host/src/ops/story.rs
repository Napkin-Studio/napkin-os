// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The Decisions panel's story (features/decisions-panel-plain.clan): a
//! document's own decisions, oldest first, grouped into the rows a person
//! reads, with the parts each row changed, and on request each row's steps,
//! its before → after, its questions and answers and its prompt, and each
//! part's history.
//!
//! The server sends structure and facts, never sentences: who (kind, id,
//! name), the raw agent and action, the parts, counts by step kind and the
//! recorded texts. The app writes the words (app/src/shell/decisions/story,
//! with roles.js for agent names), so there is one home for wording.
//!
//! Built from the cached [`DecisionsView`] and the document's data, once per
//! version (session.rs). Order is the chain's order, never the stamps: the
//! chain is written newest first, so the story reads it backwards. Carried
//! history (decisions from the parent the document was spun off from) stays
//! out of the rows; the Linked list names where it came from.

use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;
use serde_json::Value;

use clan_sdk::decision::Decision;

use super::client_review::extra_json;
use super::decisions::{upstream_titles, Attention, DecisionBlock, DecisionsView, LockState, Who};
use super::edit::UPSTREAM_KEY;
use super::read;
use crate::document::Document;

/// An agent run is one row while its steps come within this many seconds of
/// each other and no person acts in between.
const AGENT_GAP: i64 = 300;
/// A person's repeated action on one part (answering questions one by one)
/// is one row within this many seconds.
const PERSON_GAP: i64 = 120;
/// A prompt longer than this is cut, and says so.
const PROMPT_MAX: usize = 20_000;
/// A part's history keeps at most this many events (newest kept).
const HISTORY_MAX: usize = 200;

#[derive(Debug, Clone, Serialize)]
pub struct StoryView {
    pub document_id: String,
    pub version: String,
    pub lock: LockState,
    /// What needs a person, as the decisions view says it.
    pub todo: Vec<Attention>,
    /// Oldest first.
    pub rows: Vec<Row>,
    /// Every part the document's own decisions changed, in the order first changed.
    pub parts: Vec<PartSummary>,
    pub parts_total: usize,
    pub linked: Linked,
    /// Only when the document's own data records spend.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cost: Option<Cost>,
    /// Actions the story has no step kind for (the app words them plainly).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub unknown: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Row {
    /// The first decision's id: the key for `/story/row`.
    pub id: String,
    pub at: String,
    pub until: String,
    pub who: Who,
    /// The raw agent, kind and action of the decision that did the row's main
    /// step, for the app's role and verb lookup.
    pub agent: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    pub action: String,
    /// What the row is mostly: its step kind (see [`step_kind`]).
    pub step: &'static str,
    /// How many decisions the row holds.
    pub n: usize,
    /// Decisions by step kind.
    pub tally: BTreeMap<&'static str, usize>,
    /// Parts written (drafted or rewritten) in the row, distinct.
    pub written: usize,
    pub parts: Vec<PartRef>,
    /// Agent rows: how many earlier agent rows wrote a draft (0 = the first draft).
    pub run: usize,
    /// A single decision's own words (an answer, a lock's reason), clipped.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub text: String,
    /// The row holds a prompt (`/story/row` returns its text).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub prompt: bool,
    /// `same_words`: a rewrite came back word for word the same.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub flags: Vec<&'static str>,
    /// A `used` decision: the document that used this one, by title.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub used_in: Option<String>,
    /// Questions answered in the row that were asked before in it.
    #[serde(skip_serializing_if = "is_zero")]
    pub repeats: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct PartRef {
    pub path: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PartSummary {
    pub path: String,
    pub label: String,
    pub you: usize,
    pub agents: usize,
    /// Times a reviewer sent it back.
    pub flags: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last: Option<Who>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_at: Option<String>,
    /// Its words now, as the last kept draft says them, or the client's quote it was taken from.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub now: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub confirm: bool,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct Linked {
    pub from: Vec<LinkDoc>,
    pub used: Vec<LinkDoc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LinkDoc {
    pub document_id: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct Cost {
    pub total: f64,
    pub calls: u64,
    /// Some entries are estimates, not billed amounts.
    pub estimated: bool,
    pub by_model: Vec<CostLine>,
    pub by_step: Vec<CostLine>,
    /// Spend recorded in a carried parent, by its title: what making it cost.
    pub carried: Vec<CostLine>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CostLine {
    pub name: String,
    pub calls: u64,
    pub usd: f64,
}

/// `/story/row`: what a row holds, on request.
#[derive(Debug, Clone, Serialize, Default)]
pub struct RowDetail {
    pub steps: Vec<Step>,
    pub changes: Vec<Change>,
    pub qa: Vec<Qa>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt: Option<Prompt>,
}

/// One kind of step in a row, with every part it touched.
#[derive(Debug, Clone, Serialize)]
pub struct Step {
    pub at: String,
    pub step: &'static str,
    pub agent: String,
    pub who: Who,
    pub n: usize,
    pub parts: Vec<String>,
    /// The decision's own words, when the step is one decision.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Change {
    pub path: String,
    pub label: String,
    pub was: String,
    pub now: String,
    /// The reviewer's note it answered.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub why: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub same: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Qa {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub q: Option<String>,
    pub a: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Prompt {
    /// `brief_input`, `chat` or `deck`.
    pub source: &'static str,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub cut: bool,
}

/// `/story/part`: why a part reads as it does, and every event on it.
#[derive(Debug, Clone, Serialize, Default)]
pub struct PartDetail {
    pub path: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub now: Option<PartEvent>,
    pub events: Vec<PartEvent>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PartEvent {
    pub at: String,
    /// The row the event belongs to.
    pub row: String,
    pub who: Who,
    pub agent: String,
    pub step: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub because: Vec<String>,
    /// A reviewer's verdict: what it asked for.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ask: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub basis: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub certainty: Option<(String, String)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub would_change_if: Option<String>,
    /// Other parts the same decision was about (a review of several at once).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub together: Vec<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub confirm: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub same: bool,
}

/// The story with the row groups behind it, cached per version.
#[derive(Debug, Clone)]
pub struct Built {
    pub view: StoryView,
    /// Each row's decisions, as indexes into the decisions view (oldest first).
    groups: Vec<Vec<usize>>,
    /// Own decisions, oldest first, as indexes into the decisions view.
    own: Vec<usize>,
}

fn is_zero(n: &usize) -> bool {
    *n == 0
}

/// Build the story of `doc` from its decisions view.
pub fn build(doc: &Document, dv: &DecisionsView) -> Built {
    let clan = doc.clan();
    let data = read::data_raw(doc);
    let titles = upstream_titles(clan);
    let blocks = &dv.decisions;

    // Newest first in the view; everything from the parent's last decision on is carried.
    let carried_at = clan
        .manifest()
        .carried()
        .and_then(|c| c.last_decision.clone())
        .and_then(|last| {
            blocks
                .iter()
                .position(|b| b.decision.id.as_deref() == Some(last.as_str()))
        });
    let own: Vec<usize> = (0..blocks.len())
        .rev()
        .filter(|&i| carried_at.map_or(true, |at| i < at))
        .filter(|&i| own_decision(&blocks[i]))
        .collect();

    let groups = group(blocks, &own);
    let mut unknown = BTreeSet::new();
    let mut rows = Vec::with_capacity(groups.len());
    let mut drafts_before = 0;
    for g in &groups {
        let mut row = row_of(blocks, g, drafts_before, &titles, &mut unknown);
        if row.tally.contains_key("rewrite") && changes_of(blocks, &own, g).iter().any(|c| c.same) {
            row.flags.push("same_words");
        }
        if row.who.kind == "agent" && row.tally.contains_key("draft") {
            drafts_before += 1;
        }
        rows.push(row);
    }

    let parts = parts_of(blocks, &own);
    let parts_total = parts.len();
    let linked = linked_of(clan, blocks, &own, &titles);
    let cost = cost_of(&data, &titles);

    Built {
        view: StoryView {
            document_id: dv.document_id.clone(),
            version: dv.version.clone(),
            lock: dv.lock.clone(),
            todo: dv.attention.clone(),
            rows,
            parts,
            parts_total,
            linked,
            cost,
            unknown: unknown.into_iter().collect(),
            problem: dv.problem.clone(),
        },
        groups,
        own,
    }
}

impl Built {
    /// The story as `viewer` (an actor, `human:<id>`) reads it: their rows say "You".
    pub fn for_viewer(&self, viewer: Option<&str>) -> StoryView {
        let mut v = self.view.clone();
        for r in &mut v.rows {
            mark(&mut r.who, viewer);
        }
        for p in &mut v.parts {
            if let Some(w) = p.last.as_mut() {
                mark(w, viewer);
            }
        }
        v
    }

    /// [`Self::for_viewer`], with only the rows after the decision `since` when given (Portals'
    /// What changed, features/portals-update-feedback.clan): a row is kept when every decision in
    /// it is newer. A `since` the chain does not hold keeps every row.
    pub fn for_viewer_since(
        &self,
        dv: &DecisionsView,
        viewer: Option<&str>,
        since: Option<&str>,
    ) -> StoryView {
        let mut v = self.for_viewer(viewer);
        let at = since.and_then(|s| {
            dv.decisions
                .iter()
                .position(|b| b.decision.id.as_deref() == Some(s))
        });
        if let Some(at) = at {
            let keep: Vec<bool> = self
                .groups
                .iter()
                .map(|g| g.iter().all(|&i| i < at))
                .collect();
            v.rows = v
                .rows
                .into_iter()
                .zip(keep)
                .filter_map(|(r, k)| k.then_some(r))
                .collect();
        }
        v
    }

    /// `/story/row?id=`: a row's steps, before → after, questions and answers and prompt.
    pub fn row(
        &self,
        doc: &Document,
        dv: &DecisionsView,
        id: &str,
        viewer: Option<&str>,
    ) -> Option<RowDetail> {
        let at = self.view.rows.iter().position(|r| r.id == id)?;
        let g = &self.groups[at];
        let blocks = &dv.decisions;
        let data = read::data_raw(doc);
        let mut d = RowDetail {
            steps: steps_of(blocks, g),
            changes: changes_of(blocks, &self.own, g),
            qa: qa_of(blocks, &self.own, g),
            prompt: g
                .iter()
                .find_map(|&i| prompt_of(&blocks[i].decision, &data)),
        };
        for s in &mut d.steps {
            mark(&mut s.who, viewer);
        }
        Some(d)
    }

    /// `/story/part?path=`: a part's history and why it reads as it does.
    pub fn part(&self, dv: &DecisionsView, path: &str, viewer: Option<&str>) -> Option<PartDetail> {
        let label = self
            .view
            .parts
            .iter()
            .find(|p| p.path == path)?
            .label
            .clone();
        let blocks = &dv.decisions;
        let row_of_index: BTreeMap<usize, &str> = self
            .groups
            .iter()
            .zip(&self.view.rows)
            .flat_map(|(g, r)| g.iter().map(move |&i| (i, r.id.as_str())))
            .collect();
        let mut events = Vec::new();
        let mut last_text: Option<String> = None;
        for &i in &self.own {
            let b = &blocks[i];
            if !b.targets.iter().any(|t| t.here && t.path == path) {
                continue;
            }
            let d = &b.decision;
            let step = step_kind(d, &b.who);
            if step == "research" || step == "capture" || step == "score" || step == "review" {
                continue;
            }
            let (text, confirm) = match step {
                "draft" | "rewrite" => claims_text(d),
                "flag" | "pass" => (decided(d), false),
                _ => (
                    non_empty(d.rationale.trim_start_matches("Answered: ").to_string()),
                    false,
                ),
            };
            let same = matches!(step, "rewrite") && text.is_some() && text == last_text;
            if matches!(step, "draft" | "rewrite") && text.is_some() {
                last_text = text.clone();
            }
            let r = d.reasoning.as_ref();
            let mut who = b.who.clone();
            mark(&mut who, viewer);
            events.push(PartEvent {
                at: d.timestamp.clone(),
                row: row_of_index
                    .get(&i)
                    .map(|s| s.to_string())
                    .unwrap_or_default(),
                who,
                agent: d.agent.clone(),
                step,
                text,
                because: if matches!(step, "flag" | "pass") {
                    Vec::new()
                } else {
                    r.map(|r| {
                        r.because
                            .iter()
                            .map(|p| p.point.clone())
                            .filter(|p| !p.trim().is_empty())
                            .collect()
                    })
                    .unwrap_or_default()
                },
                ask: if step == "flag" {
                    r.and_then(|r| r.because.first()).map(|p| p.point.clone())
                } else {
                    None
                },
                basis: crate::ops::client_review::extra_str(d, "basis").map(String::from),
                certainty: r
                    .filter(|r| !r.certainty.level.is_empty())
                    .map(|r| (r.certainty.level.clone(), r.certainty.why.clone())),
                would_change_if: r
                    .map(|r| r.would_change_if.clone())
                    .filter(|w| !w.trim().is_empty()),
                together: b
                    .targets
                    .iter()
                    .filter(|t| t.here && t.path != path && t.kind == "field")
                    .map(|t| t.label.clone())
                    .collect(),
                confirm,
                same,
            });
        }
        let now = events
            .iter()
            .rev()
            .find(|e| matches!(e.step, "draft" | "rewrite") && e.text.is_some())
            .or_else(|| events.iter().rev().find(|e| e.step == "extract"))
            .or_else(|| events.iter().rev().find(|e| e.who.kind == "person"))
            .cloned();
        if events.len() > HISTORY_MAX {
            events.drain(..events.len() - HISTORY_MAX);
        }
        Some(PartDetail {
            path: path.to_string(),
            label,
            now,
            events,
        })
    }
}

fn mark(w: &mut Who, viewer: Option<&str>) {
    if let Some(v) = viewer {
        if w.kind == "person" && v.strip_prefix("human:") == Some(w.id.as_str()) {
            w.you = true;
            w.name = "You".into();
        }
    }
}

/// A decision of this document: it aims at something here, or at nothing.
fn own_decision(b: &DecisionBlock) -> bool {
    b.targets.is_empty() || b.targets.iter().any(|t| t.here)
}

/// What a decision is, as a step: the vocabulary the app words.
pub fn step_kind(d: &Decision, who: &Who) -> &'static str {
    let a = d.action.to_ascii_lowercase();
    let kind = d.kind.as_deref().unwrap_or("");
    if who.kind == "person" {
        return if a.contains("answer") {
            "answer"
        } else if kind == "unlock" || a.starts_with("unlock") {
            "unlock"
        } else if a == "lock" || kind == "approve" {
            "lock"
        } else if a == "used" || kind == "backref" {
            "used"
        } else if a.starts_with("start") || d.fields_changed.iter().any(|f| f == "brief_input") {
            "start"
        } else if d.is_verdict() {
            if d.polarity.as_deref() == Some("good") {
                "agree"
            } else {
                "disagree"
            }
        } else if a.starts_with("attach") {
            "attach"
        } else if a.starts_with("detach") {
            "detach"
        } else if a.starts_with("spin") {
            "spinoff"
        } else {
            "edit"
        };
    }
    if d.is_verdict() {
        return if d.polarity.as_deref() == Some("good") {
            "pass"
        } else {
            "flag"
        };
    }
    match a.as_str() {
        "extract" => "extract",
        "capture" => "capture",
        "score" => "score",
        "review" => "review",
        "questions" | "propose" => "questions",
        "draft" => {
            let decided = d
                .reasoning
                .as_ref()
                .map(|r| r.decided.as_str())
                .unwrap_or(d.rationale.as_str());
            if decided.starts_with("Rewrote") || decided.starts_with("Rewritten") {
                "rewrite"
            } else {
                "draft"
            }
        }
        _ if a.starts_with("research") || kind == "pin" => "research",
        _ if a.starts_with("start") => "start",
        _ if a.starts_with("build") || a.starts_with("render") => "build",
        _ if a.starts_with("spin") => "spinoff",
        _ if a.starts_with("attach") => "attach",
        _ if kind == "finding" => "finding",
        _ => "other",
    }
}

/// Seconds since an arbitrary epoch from an RFC 3339 stamp; `None` if it does not read.
fn secs(ts: &str) -> Option<i64> {
    let b = ts.as_bytes();
    if b.len() < 19 {
        return None;
    }
    let n = |r: std::ops::Range<usize>| ts.get(r)?.parse::<i64>().ok();
    let (y, m, d) = (n(0..4)?, n(5..7)?, n(8..10)?);
    let (h, mi, s) = (n(11..13)?, n(14..16)?, n(17..19)?);
    // Days from civil (Howard Hinnant).
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(((era * 146_097 + doe) * 86_400) + h * 3600 + mi * 60 + s)
}

fn close(a: &str, b: &str, gap: i64) -> bool {
    match (secs(a), secs(b)) {
        (Some(x), Some(y)) => (y - x).abs() <= gap,
        _ => true,
    }
}

fn first_part(b: &DecisionBlock) -> Option<&str> {
    b.targets
        .iter()
        .find(|t| t.here && t.kind != "document")
        .map(|t| t.path.as_str())
}

/// Group own decisions (oldest first) into rows.
fn group(blocks: &[DecisionBlock], own: &[usize]) -> Vec<Vec<usize>> {
    let mut out: Vec<Vec<usize>> = Vec::new();
    for &i in own {
        let b = &blocks[i];
        let joins = out.last().is_some_and(|g| {
            let last = &blocks[*g.last().unwrap()];
            let first = &blocks[g[0]];
            if b.who.kind == "agent" && last.who.kind == "agent" {
                return close(&last.decision.timestamp, &b.decision.timestamp, AGENT_GAP);
            }
            if b.who.kind == "person" && first.who.kind == "person" {
                let k = step_kind(&b.decision, &b.who);
                return b.who.id == first.who.id
                    && matches!(k, "answer" | "edit")
                    && k == step_kind(&first.decision, &first.who)
                    && first_part(b) == first_part(first)
                    && close(&last.decision.timestamp, &b.decision.timestamp, PERSON_GAP);
            }
            false
        });
        match out.last_mut() {
            Some(g) if joins => g.push(i),
            _ => out.push(vec![i]),
        }
    }
    out
}

fn row_of(
    blocks: &[DecisionBlock],
    g: &[usize],
    run: usize,
    titles: &BTreeMap<String, String>,
    unknown: &mut BTreeSet<String>,
) -> Row {
    let first = &blocks[g[0]];
    let last = &blocks[*g.last().unwrap()];
    let mut tally: BTreeMap<&'static str, usize> = BTreeMap::new();
    let mut parts: Vec<PartRef> = Vec::new();
    let mut written = BTreeSet::new();
    let mut answers = BTreeSet::new();
    let mut repeats = 0;
    let flags = Vec::new();
    for &i in g {
        let b = &blocks[i];
        let k = step_kind(&b.decision, &b.who);
        if k == "other" {
            unknown.insert(b.decision.action.clone());
        }
        *tally.entry(k).or_default() += 1;
        if k == "answer" && !answers.insert(b.decision.rationale.trim().to_string()) {
            repeats += 1;
        }
        for t in b.targets.iter().filter(|t| t.here && t.kind == "field") {
            if matches!(k, "research" | "capture" | "score" | "review") {
                continue;
            }
            if !parts.iter().any(|p| p.path == t.path) {
                parts.push(PartRef {
                    path: t.path.clone(),
                    label: t.label.clone(),
                });
            }
            if matches!(k, "draft" | "rewrite") {
                written.insert(t.path.clone());
            }
        }
    }
    let step = if first.who.kind == "person" {
        step_kind(&first.decision, &first.who)
    } else {
        [
            "draft",
            "rewrite",
            "build",
            "research",
            "extract",
            "questions",
            "flag",
            "pass",
            "finding",
            "start",
            "attach",
            "spinoff",
        ]
        .into_iter()
        .find(|k| tally.contains_key(k))
        .unwrap_or_else(|| step_kind(&first.decision, &first.who))
    };
    // The agent the row is named for: the one that did its main step (the Brief agent for a draft).
    let lead = g
        .iter()
        .map(|&i| &blocks[i])
        .find(|b| step_kind(&b.decision, &b.who) == step)
        .unwrap_or(first);
    let used_in = (step == "used")
        .then(|| {
            let from = extra_json(&first.decision, "from");
            from.get("document_id")
                .and_then(Value::as_str)
                .and_then(|id| titles.get(id).cloned())
                .or_else(|| quoted(&first.decision.rationale))
        })
        .flatten();
    Row {
        id: first
            .decision
            .id
            .clone()
            .unwrap_or_else(|| format!("row{}", g[0])),
        at: first.decision.timestamp.clone(),
        until: last.decision.timestamp.clone(),
        who: lead.who.clone(),
        agent: lead.decision.agent.clone(),
        kind: lead.decision.kind.clone(),
        action: lead.decision.action.clone(),
        step,
        n: g.len(),
        tally,
        written: written.len(),
        parts,
        run: if first.who.kind == "agent" { run } else { 0 },
        text: if g.len() == 1 || step == "answer" {
            clip(
                first.decision.rationale.trim_start_matches("Answered: "),
                400,
            )
        } else {
            String::new()
        },
        prompt: g.iter().any(|&i| has_prompt(&blocks[i].decision)),
        flags,
        used_in,
        repeats,
    }
}

fn parts_of(blocks: &[DecisionBlock], own: &[usize]) -> Vec<PartSummary> {
    let mut out: Vec<PartSummary> = Vec::new();
    for &i in own {
        let b = &blocks[i];
        let k = step_kind(&b.decision, &b.who);
        if matches!(k, "research" | "capture" | "score" | "review") {
            continue;
        }
        for t in b.targets.iter().filter(|t| t.here && t.kind == "field") {
            let at = match out.iter().position(|p| p.path == t.path) {
                Some(at) => at,
                None => {
                    out.push(PartSummary {
                        path: t.path.clone(),
                        label: t.label.clone(),
                        you: 0,
                        agents: 0,
                        flags: 0,
                        last: None,
                        last_at: None,
                        now: None,
                        confirm: false,
                    });
                    out.len() - 1
                }
            };
            let p = &mut out[at];
            match k {
                "flag" => p.flags += 1,
                "pass" => {}
                "extract" => {
                    if p.now.is_none() {
                        p.now = b
                            .decision
                            .reasoning
                            .as_ref()
                            .and_then(|r| r.because.first())
                            .map(|x| x.point.clone());
                    }
                }
                _ => {
                    if b.who.kind == "person" {
                        p.you += 1;
                    } else {
                        p.agents += 1;
                    }
                    p.last = Some(b.who.clone());
                    p.last_at = Some(b.decision.timestamp.clone());
                    if matches!(k, "draft" | "rewrite") {
                        if let (Some(txt), confirm) = claims_text(&b.decision) {
                            p.now = Some(txt);
                            p.confirm = confirm;
                        }
                    }
                }
            }
        }
    }
    out
}

fn linked_of(
    clan: &clan_sdk::ClanFile,
    blocks: &[DecisionBlock],
    own: &[usize],
    titles: &BTreeMap<String, String>,
) -> Linked {
    let mut l = Linked::default();
    if let Some(c) = clan.manifest().carried() {
        l.from.push(LinkDoc {
            document_id: c.document_id.clone(),
            title: titles
                .get(&c.document_id)
                .cloned()
                .unwrap_or_else(|| "The document it was made from".into()),
            at: None,
        });
    }
    for a in clan.manifest().attached() {
        if !l
            .from
            .iter()
            .any(|x| x.document_id == a.carried.document_id)
        {
            l.from.push(LinkDoc {
                document_id: a.carried.document_id.clone(),
                title: a
                    .title
                    .clone()
                    .unwrap_or_else(|| "An attached document".into()),
                at: None,
            });
        }
    }
    for &i in own {
        let d = &blocks[i].decision;
        if step_kind(d, &blocks[i].who) != "used" {
            continue;
        }
        let from = extra_json(d, "from");
        let id = from
            .get("document_id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let title = titles
            .get(&id)
            .cloned()
            .or_else(|| quoted(&d.rationale))
            .unwrap_or_else(|| "Another document".into());
        if !l
            .used
            .iter()
            .any(|x| x.document_id == id && x.title == title)
        {
            l.used.push(LinkDoc {
                document_id: id,
                title,
                at: Some(d.timestamp.clone()),
            });
        }
    }
    l
}

/// Spend recorded in the data: every leaf object with a numeric `usd`.
fn cost_of(data: &Value, titles: &BTreeMap<String, String>) -> Option<Cost> {
    let mut c = Cost::default();
    let mut models: BTreeMap<String, (u64, f64)> = BTreeMap::new();
    let mut steps: BTreeMap<String, (u64, f64)> = BTreeMap::new();
    if let Some(o) = data.as_object() {
        for (k, v) in o {
            if k == UPSTREAM_KEY {
                continue;
            }
            walk_usage(v, k, &mut |step, u| {
                let usd = u.get("usd").and_then(Value::as_f64).unwrap_or(0.0);
                if usd <= 0.0 {
                    return;
                }
                let calls = u.get("calls").and_then(Value::as_u64).unwrap_or(1);
                c.total += usd;
                c.calls += calls;
                c.estimated |= u
                    .get("usd_estimated")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let model = u
                    .get("model")
                    .and_then(Value::as_str)
                    .unwrap_or("unknown model")
                    .to_string();
                let e = models.entry(model).or_default();
                e.0 += calls;
                e.1 += usd;
                let e = steps.entry(step.to_string()).or_default();
                e.0 += calls;
                e.1 += usd;
            });
        }
        if let Some(up) = o.get(UPSTREAM_KEY).and_then(Value::as_object) {
            for (id, v) in up {
                let mut line = CostLine {
                    name: titles
                        .get(id)
                        .cloned()
                        .unwrap_or_else(|| "The document it was made from".into()),
                    calls: 0,
                    usd: 0.0,
                };
                walk_usage(v, id, &mut |_, u| {
                    let usd = u.get("usd").and_then(Value::as_f64).unwrap_or(0.0);
                    if usd > 0.0 {
                        line.usd += usd;
                        line.calls += u.get("calls").and_then(Value::as_u64).unwrap_or(1);
                    }
                });
                if line.usd > 0.0 {
                    c.carried.push(line);
                }
            }
        }
    }
    if c.total <= 0.0 && c.carried.is_empty() {
        return None;
    }
    let lines = |m: BTreeMap<String, (u64, f64)>| {
        let mut v: Vec<CostLine> = m
            .into_iter()
            .map(|(name, (calls, usd))| CostLine {
                name,
                calls,
                usd: round4(usd),
            })
            .collect();
        v.sort_by(|a, b| {
            b.usd
                .partial_cmp(&a.usd)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        v
    };
    c.by_model = lines(models);
    c.by_step = lines(steps);
    c.total = round4(c.total);
    for l in &mut c.carried {
        l.usd = round4(l.usd);
    }
    Some(c)
}

fn round4(x: f64) -> f64 {
    (x * 10_000.0).round() / 10_000.0
}

fn has_usd_below(v: &Value) -> bool {
    match v {
        Value::Object(o) => o
            .values()
            .any(|c| c.get("usd").is_some_and(Value::is_number) || has_usd_below(c)),
        Value::Array(a) => a
            .iter()
            .any(|c| c.get("usd").is_some_and(Value::is_number) || has_usd_below(c)),
        _ => false,
    }
}

/// Call `f(step, usage)` for each leaf usage object: one with a numeric
/// `usd` and no usage below it (a total over its children is not counted twice).
fn walk_usage(v: &Value, step: &str, f: &mut impl FnMut(&str, &Value)) {
    match v {
        Value::Object(o) => {
            if o.get("usd").is_some_and(Value::is_number) && !has_usd_below(v) {
                f(step, v);
                return;
            }
            for (k, c) in o {
                let name = if k == "usage" || k == "cost" || k.starts_with("msg_") || k.len() > 40 {
                    step
                } else {
                    k.as_str()
                };
                walk_usage(c, name, f);
            }
        }
        Value::Array(a) => {
            for c in a {
                walk_usage(c, step, f);
            }
        }
        _ => {}
    }
}

/// Steps of a row: one per step kind, in the order first seen, with every part.
fn steps_of(blocks: &[DecisionBlock], g: &[usize]) -> Vec<Step> {
    let mut out: Vec<Step> = Vec::new();
    for &i in g {
        let b = &blocks[i];
        let k = step_kind(&b.decision, &b.who);
        let labels = b
            .targets
            .iter()
            .filter(|t| t.here && t.kind == "field")
            .map(|t| t.label.clone());
        match out.iter_mut().find(|s| s.step == k && s.who.id == b.who.id) {
            Some(s) => {
                s.n += 1;
                s.text = None;
                for l in labels {
                    if !s.parts.contains(&l) {
                        s.parts.push(l);
                    }
                }
            }
            None => out.push(Step {
                at: b.decision.timestamp.clone(),
                step: k,
                agent: b.decision.agent.clone(),
                who: b.who.clone(),
                n: 1,
                parts: labels.collect(),
                text: Some(clip(&decided(&b.decision).unwrap_or_default(), 400))
                    .filter(|s| !s.is_empty()),
            }),
        }
    }
    out
}

/// Each rewrite in the row, against the part's words just before it.
fn changes_of(blocks: &[DecisionBlock], own: &[usize], g: &[usize]) -> Vec<Change> {
    let in_row: BTreeSet<usize> = g.iter().copied().collect();
    let mut last: BTreeMap<&str, String> = BTreeMap::new();
    let mut note: BTreeMap<&str, String> = BTreeMap::new();
    let mut out = Vec::new();
    for &i in own {
        let b = &blocks[i];
        let k = step_kind(&b.decision, &b.who);
        for t in b.targets.iter().filter(|t| t.here && t.kind == "field") {
            let p = t.path.as_str();
            match k {
                "flag" => {
                    if let Some(n) = decided(&b.decision) {
                        note.insert(p, n);
                    }
                }
                "draft" | "rewrite" => {
                    let Some(now) = claims_text(&b.decision).0 else {
                        continue;
                    };
                    if k == "rewrite" && in_row.contains(&i) {
                        if let Some(was) = last.get(p) {
                            out.push(Change {
                                path: t.path.clone(),
                                label: t.label.clone(),
                                was: was.clone(),
                                now: now.clone(),
                                why: note.get(p).cloned(),
                                same: *was == now,
                            });
                        }
                    }
                    last.insert(p, now);
                    note.remove(p);
                }
                _ => {}
            }
        }
    }
    out
}

/// A row's answers, each with the question it answered when the chain says it.
fn qa_of(blocks: &[DecisionBlock], own: &[usize], g: &[usize]) -> Vec<Qa> {
    // Questions as a propose decision lists them: "<question> — Answer: <answer>".
    let mut asked: Vec<(String, String)> = Vec::new();
    for &i in own {
        if let Value::Array(items) = extra_json(&blocks[i].decision, "proposed_value") {
            for it in items.iter().filter_map(Value::as_str) {
                if let Some((q, a)) = it.split_once(" — Answer: ") {
                    asked.push((q.trim().to_string(), a.trim().to_string()));
                }
            }
        }
    }
    let mut used = vec![false; asked.len()];
    g.iter()
        .filter(|&&i| step_kind(&blocks[i].decision, &blocks[i].who) == "answer")
        .map(|&i| {
            let a = blocks[i]
                .decision
                .rationale
                .trim_start_matches("Answered: ")
                .trim()
                .to_string();
            let q = asked
                .iter()
                .enumerate()
                .find(|(j, (_, ans))| !used[*j] && *ans == a)
                .map(|(j, (q, _))| {
                    used[j] = true;
                    q.clone()
                });
            Qa { q, a }
        })
        .collect()
}

fn has_prompt(d: &Decision) -> bool {
    d.fields_changed.iter().any(|f| f == "brief_input")
        || chat_message(d).is_some()
        || d.action.to_ascii_lowercase().starts_with("start deck")
}

/// The chat message a decision that started the work names: in its rationale (a person's start), or in its
/// targets (a start job's).
fn chat_message(d: &Decision) -> Option<&str> {
    let pick = |s: &'_ str| -> Option<(usize, usize)> {
        let at = s.find("intake.messages[")? + "intake.messages[".len();
        let len = s[at..].find(']')?;
        Some((at, at + len))
    };
    if let Some((a, b)) = pick(&d.rationale) {
        return Some(&d.rationale[a..b]);
    }
    if !d.action.to_ascii_lowercase().starts_with("start") {
        return None;
    }
    d.targets
        .iter()
        .find_map(|t| pick(t).map(|(a, b)| &t[a..b]))
}

/// The prompt a decision recorded, from where the document keeps it.
pub fn prompt_of(d: &Decision, data: &Value) -> Option<Prompt> {
    let cut = |s: &str| {
        if s.chars().count() > PROMPT_MAX {
            (s.chars().take(PROMPT_MAX).collect::<String>(), true)
        } else {
            (s.to_string(), false)
        }
    };
    if d.fields_changed.iter().any(|f| f == "brief_input") {
        let t = data.get("brief_input")?.as_str()?;
        let (text, cut) = cut(t);
        return Some(Prompt {
            source: "brief_input",
            text,
            at: Some(d.timestamp.clone()),
            cut,
        });
    }
    if let Some(id) = chat_message(d) {
        let m = data.get("intake")?.get("messages")?.get(id)?;
        // A person's message, never an agent's report line.
        if m.get("role")
            .and_then(Value::as_str)
            .is_some_and(|r| r != "user")
        {
            return None;
        }
        let (text, cut) = cut(m.get("text")?.as_str()?);
        return Some(Prompt {
            source: "chat",
            text,
            at: m.get("at").and_then(Value::as_str).map(String::from),
            cut,
        });
    }
    if d.action.to_ascii_lowercase().starts_with("start deck") {
        let t = find_deck_prompt(data, 0)?;
        let (text, cut) = cut(t);
        return Some(Prompt {
            source: "deck",
            text,
            at: Some(d.timestamp.clone()),
            cut,
        });
    }
    None
}

/// The deck's own prompt: the first `inputs.prompt.text` in the data, not in a carried parent.
fn find_deck_prompt(v: &Value, depth: usize) -> Option<&str> {
    if depth > 6 {
        return None;
    }
    let o = v.as_object()?;
    if let Some(t) = o
        .get("inputs")
        .and_then(|i| i.get("prompt"))
        .and_then(|p| p.get("text"))
        .and_then(Value::as_str)
    {
        return Some(t);
    }
    o.iter()
        .filter(|(k, _)| k.as_str() != UPSTREAM_KEY)
        .find_map(|(_, c)| find_deck_prompt(c, depth + 1))
}

/// A draft's words, from its claims; and whether any is still to confirm.
fn claims_text(d: &Decision) -> (Option<String>, bool) {
    let Value::Array(cs) = extra_json(d, "claims") else {
        return (None, false);
    };
    let mut confirm = false;
    let parts: Vec<String> = cs
        .iter()
        .filter_map(|c| {
            if c.get("kind").and_then(Value::as_str) == Some("to_confirm") {
                confirm = true;
            }
            let t = c.get("text")?.as_str()?.trim();
            let t = match t.strip_prefix("To confirm: ") {
                Some(r) => {
                    confirm = true;
                    r
                }
                None => t,
            };
            (!t.is_empty()).then(|| t.to_string())
        })
        .collect();
    (non_empty(parts.join(" ")), confirm)
}

fn decided(d: &Decision) -> Option<String> {
    let s = d
        .reasoning
        .as_ref()
        .map(|r| r.decided.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| d.rationale.split(" Because: ").next().unwrap_or("").trim());
    non_empty(s.to_string())
}

fn non_empty(s: String) -> Option<String> {
    (!s.trim().is_empty()).then_some(s)
}

/// The first "quoted" title in a sentence.
fn quoted(s: &str) -> Option<String> {
    let r = s.split_once('"')?.1;
    Some(r.split_once('"')?.0.to_string()).filter(|t| !t.is_empty())
}

fn clip(s: &str, max: usize) -> String {
    let s = s.trim();
    if s.chars().count() <= max {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max).collect();
    if let Some(sp) = out.rfind(' ') {
        out.truncate(sp);
    }
    out.push('…');
    out
}

#[cfg(test)]
#[path = "story/tests.rs"]
mod tests;
