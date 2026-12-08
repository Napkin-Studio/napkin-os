// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Operations that change a document.
//!
//! Each is `(Ctx, Document@version, input) → Outcome`: it reads the snapshot,
//! runs the SDK over it and returns the [`Change`]s that would make the result
//! true. None of them can write — they are handed a snapshot, not a store — so
//! whether a change lands, and whether it is still based on the current
//! version, is decided by whoever applies it.

use clan_sdk::{
    apply_patch_and_repack, decision::DecisionScope, fork as sdk_fork, patch_asset_with,
    patch_context, patch_data_with, ClanBuilder, ClanFile, Decision, DecisionChain, DecisionEntry,
    PatchDataOptions, Reasoning,
};
use serde_json::Value;

use crate::ctx::Ctx;
use crate::document::{Change, Document};
use crate::error::{HostError, HostResult};
use crate::event::HostEvent;
use crate::html::strip_scripts;
use crate::log::log;
use crate::store::DocStore;

use super::field_contest;
use super::members::{self, PROJECTION_KEY};
use super::{extract_text, json_merge, sanitize_asset_name, Outcome};

/// The block in `shared/data.yaml` that holds each ancestor's data, frozen, by
/// its document id (Contract 4 §5.2). The spin-off writes it; nothing else does.
pub const UPSTREAM_KEY: &str = "upstream";

/// The refusal for a write that names `upstream`, or anything under it
/// (Contract 4 §8.1, item 4). `named` is the ancestor the write named, when it
/// named one; otherwise the document's own ancestors are named.
pub fn upstream_read_only(clan: &clan_sdk::ClanFile, named: Option<&str>) -> HostError {
    let held: Vec<String> = super::assemble::data_of(clan)
        .ok()
        .and_then(|d| {
            d.get(UPSTREAM_KEY)?
                .as_object()
                .map(|o| o.keys().cloned().collect())
        })
        .unwrap_or_default();
    let of = match named {
        Some(id) => id.to_string(),
        None if held.is_empty() => "its parent documents".to_string(),
        None => held.join(", "),
    };
    HostError::bad_request(format!(
        "upstream is the frozen copy of {of}; it is read-only"
    ))
}

/// The ancestor a patch writes under `upstream`, when it names one.
fn upstream_named(patch: &Value) -> Option<&str> {
    patch
        .get(UPSTREAM_KEY)?
        .as_object()?
        .keys()
        .next()
        .map(String::as_str)
}

/// The decision an attributed write records.
///
/// `agent` keeps what the caller *claimed* — `human`, `analysis-model` — because
/// that is what apps use to tell an AI draft from a person's edit, and what the
/// SDK and every existing chain reader match on. Who actually asked is the
/// typed part ([`attributed`]): `actor`, `handler`, `backend` and `scope` from
/// `ctx`, and `claimed_agent` when the claim is not the actor. The rationale is
/// the caller's, untouched.
pub fn attribute(
    ctx: &Ctx,
    claimed: &str,
    action: &str,
    rationale: &str,
    pinned: bool,
    fields_changed: Option<Vec<String>>,
) -> DecisionEntry {
    DecisionEntry {
        agent_name: claimed.to_string(),
        action: action.to_string(),
        rationale: rationale.to_string(),
        pinned,
        fields_changed,
        typed: Some(attributed(ctx, claimed, "edit")),
    }
}

/// The attribution every decision the layer records carries, as fields:
/// `kind`, `actor`, `handler`, `backend`, `scope` (when the shell resolved
/// one), and `claimed_agent` when what the body claimed differs from the
/// actor. Everything else is left for the caller to fill.
pub fn attributed(ctx: &Ctx, claimed: &str, kind: &str) -> Decision {
    let scope = (!ctx.scope.is_empty()).then(|| DecisionScope {
        org: ctx.scope.org.clone(),
        brand: ctx.scope.brand.clone(),
        ..Default::default()
    });
    Decision {
        kind: Some(kind.to_string()),
        actor: Some(ctx.actor.to_string()),
        claimed_agent: (!claimed.is_empty() && claimed != ctx.actor.as_str())
            .then(|| claimed.to_string()),
        handler: ctx.handler.clone(),
        backend: ctx.backend.clone(),
        scope,
        ..Default::default()
    }
}

/// Replace `human/index.html` with the rendered view, scripts stripped.
pub fn snapshot(_ctx: &Ctx, doc: &Document, rendered_html: &str) -> HostResult<Outcome> {
    let clean = strip_scripts(rendered_html);
    log(&format!("snapshot: stripped len={}", clean.len()));
    let clan = doc.clan();
    let mut builder = ClanBuilder::new(clan.manifest().clone());
    for (path, bytes) in clan.read_all_entries()? {
        if path == "manifest.yaml" || path == "human/index.html" {
            continue;
        }
        builder.add_entry(path, bytes);
    }
    builder.add_entry("human/index.html", clean.into_bytes());
    Ok(Outcome::changed(Value::Null, doc.change(builder.build()?)?))
}

/// A legacy HTML-fragment patch. The reply is the payload of the
/// informational `clan-patch-saved` event; the change carries that event too.
///
/// No-op guard (F4): a patch with this id that already holds identical content
/// is not rewritten. Backstops the client-side skip-if-unchanged so a blur
/// with no edit never churns the file.
pub fn save_patch(_ctx: &Ctx, doc: &Document, id: &str, content: &str) -> HostResult<Outcome> {
    log(&format!(
        "save_patch: id={id:?} content={:?}…",
        &content[..content.len().min(80)]
    ));
    let reply = serde_json::json!({ "id": id, "content": content });
    if let Ok(bytes) = doc.clan().read_entry("human/patches.yaml") {
        if let Ok(existing) = clan_sdk::Patches::from_yaml(&bytes) {
            if existing
                .patches
                .iter()
                .any(|p| p.id == id && p.content == content)
            {
                log(&format!("save_patch: no-op (id={id:?} unchanged), skipped"));
                return Ok(Outcome::unchanged(reply));
            }
        }
    }
    let bytes = apply_patch_and_repack(doc.clan(), id.to_string(), content.to_string())?;
    let change = doc
        .change(bytes)?
        .with_event(HostEvent::PatchSaved(reply.clone()));
    Ok(Outcome::changed(reply, change))
}

/// A `POST /patch-data` body, validated before any document is looked at.
pub struct PatchData {
    patch: Value,
    keys: Vec<String>,
    append_keys: Vec<String>,
    /// `(agent, action, rationale, pinned)` when the body names an agent.
    claim: Option<(String, String, String, bool)>,
    /// The body's structured `reasoning`, when it gives one (optional: a
    /// person's edit usually has none). Recorded only with a claim.
    reasoning: Option<Reasoning>,
    /// Addresses on this document the decision is about (Contract 3 §2.4),
    /// recorded on the decision as given. Optional; checked against the open
    /// document in [`patch_data`].
    targets: Vec<String>,
    /// What the decision rests on: addresses on any document, or decision
    /// ids (`d_…`). Optional.
    cites: Vec<String>,
    /// What the page showed at each field when editing began (`read`, the
    /// read-set shape jobs send): a field that changed since is held for a
    /// person to pick instead of being written over (ops::field_contest).
    /// Absent on old pages and scripts, which write as they always did.
    read: Option<serde_json::Map<String, Value>>,
    /// `hold: true`: the words of someone whose edit lock was taken over. Each
    /// field read and changed is held as a second version, even when nobody
    /// changed it since (ops::field_contest::judge_with). Needs `read`.
    hold: bool,
}

/// At most this many targets, and this many cites, on one write.
const MAX_TARGETS: usize = 512;
const MAX_CITES: usize = 64;
const MAX_ADDRESS_LEN: usize = 512;

/// An optional array of address strings in the body: absent is empty; any
/// other shape, a value that is not a string, or more than `max` is a 400.
fn addresses(json: &Value, key: &str, max: usize) -> HostResult<Vec<String>> {
    let Some(v) = json.get(key) else {
        return Ok(Vec::new());
    };
    if v.is_null() {
        return Ok(Vec::new());
    }
    let arr = v
        .as_array()
        .ok_or_else(|| HostError::bad_request(format!("'{key}' must be an array of strings")))?;
    if arr.len() > max {
        return Err(HostError::bad_request(format!(
            "'{key}' holds {} entries; at most {max}",
            arr.len()
        )));
    }
    arr.iter()
        .map(|x| {
            x.as_str()
                .filter(|s| !s.is_empty() && s.len() <= MAX_ADDRESS_LEN)
                .map(String::from)
                .ok_or_else(|| {
                    HostError::bad_request(format!(
                        "'{key}' must hold non-empty strings of at most {MAX_ADDRESS_LEN} characters"
                    ))
                })
        })
        .collect()
}

/// A decision id: `d_` and then the id's own characters.
fn is_decision_id(s: &str) -> bool {
    s.strip_prefix(clan_sdk::decision::DECISION_ID_PREFIX)
        .is_some_and(|rest| !rest.is_empty() && rest.chars().all(|c| c.is_ascii_alphanumeric()))
}

/// `<doc-id>#<path>` that `normalise_target` can read, on whatever document it
/// names, keyed by entity and never by position: `shots[shot_X]`, not `shots[0]`
/// (an index names whatever sits there now, not the thing the decision was about).
fn is_address(s: &str) -> bool {
    let positional = s.split('[').skip(1).any(|seg| {
        seg.split(']')
            .next()
            .is_some_and(|k| k.chars().all(|c| c.is_ascii_digit()))
    });
    !positional
        && s.split_once('#')
            .is_some_and(|(doc, _)| super::middleware::normalise_target(s, doc).is_some())
}

impl PatchData {
    pub fn parse(body: &str) -> HostResult<Self> {
        let json: Value = serde_json::from_str(body)
            .map_err(|e| HostError::bad_request(format!("invalid JSON: {e}")))?;
        let patch = json
            .get("patch")
            .cloned()
            .ok_or_else(|| HostError::bad_request("missing 'patch'"))?;
        if !patch.is_object() {
            return Err(HostError::bad_request("'patch' must be an object"));
        }
        let keys: Vec<String> = patch
            .as_object()
            .map(|o| o.keys().cloned().collect())
            .unwrap_or_default();
        let append_keys: Vec<String> = json
            .get("append_keys")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default();
        let str_of = |k: &str, default: &str| {
            json.get(k)
                .and_then(|v| v.as_str())
                .unwrap_or(default)
                .to_string()
        };
        let claim = json.get("agent").and_then(|v| v.as_str()).map(|agent| {
            (
                agent.to_string(),
                str_of("action", "edit"),
                str_of("rationale", ""),
                json.get("pinned")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false),
            )
        });
        let reasoning = match json.get("reasoning") {
            None | Some(Value::Null) => None,
            Some(r) => {
                let r: Reasoning = serde_json::from_value(r.clone())
                    .map_err(|e| HostError::bad_request(format!("reasoning is malformed: {e}")))?;
                let problems = r.problems();
                if !problems.is_empty() {
                    return Err(HostError::bad_request(problems.join("; ")));
                }
                Some(r)
            }
        };
        let targets = addresses(&json, "targets", MAX_TARGETS)?;
        if let Some(bad) = targets.iter().find(|t| !is_address(t)) {
            return Err(HostError::bad_request(format!(
                "target {bad:?} is not an address (<doc-id>#<entity-keyed path>)"
            )));
        }
        let cites = addresses(&json, "cites", MAX_CITES)?;
        let read = field_contest::parse_read(&json)?;
        let hold = match json.get("hold") {
            None | Some(Value::Null) | Some(Value::Bool(false)) => false,
            Some(Value::Bool(true)) => true,
            Some(_) => return Err(HostError::bad_request("`hold` is true or false")),
        };
        if hold && read.is_none() {
            return Err(HostError::bad_request(
                "`hold` keeps words beside what was read; send `read` with it",
            ));
        }
        if let Some(bad) = cites.iter().find(|c| !is_address(c) && !is_decision_id(c)) {
            return Err(HostError::bad_request(format!(
                "cite {bad:?} is neither an address nor a decision id"
            )));
        }
        if claim.is_none() && !(targets.is_empty() && cites.is_empty()) {
            return Err(HostError::bad_request(
                "targets and cites are recorded on the decision; name an agent",
            ));
        }
        Ok(Self {
            patch,
            keys,
            append_keys,
            claim,
            reasoning,
            targets,
            cites,
            read,
            hold,
        })
    }
}

/// The document's `shared/data.yaml` as JSON (an empty object when it has none).
fn data_of(doc: &Document) -> Value {
    doc.clan()
        .read_entry("shared/data.yaml")
        .ok()
        .and_then(|b| serde_yaml::from_slice::<serde_yaml::Value>(&b).ok())
        .and_then(|y| serde_json::to_value(y).ok())
        .unwrap_or(Value::Object(Default::default()))
}

/// Resolve the dotted keys of `append_keys` (`review.edits`) against `existing`:
/// the patch's value at that path becomes the array the document holds there
/// with the patch's items after it (one item, or each of an array's). Returns
/// the top-level keys, which the SDK appends itself. A dotted key the patch
/// does not reach is dropped; one that crosses a non-object is dropped too.
pub(crate) fn nested_appends(
    existing: &Value,
    patch: &mut Value,
    keys: Vec<String>,
) -> Vec<String> {
    let mut top = Vec::new();
    for key in keys {
        if !key.contains('.') {
            top.push(key);
            continue;
        }
        let path: Vec<&str> = key.split('.').collect();
        if path.iter().any(|seg| seg.is_empty()) {
            continue;
        }
        let Some(slot) = path
            .iter()
            .try_fold(&mut *patch, |v, seg| v.as_object_mut()?.get_mut(*seg))
        else {
            continue;
        };
        let mut have: Vec<Value> = path
            .iter()
            .try_fold(existing, |v, seg| v.get(*seg))
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        match std::mem::take(slot) {
            Value::Array(items) => have.extend(items),
            other => have.push(other),
        }
        *slot = Value::Array(have);
    }
    top
}

/// `POST /patch-data` — structured write to `shared/data.yaml`, recorded in the
/// decision chain when the body names an agent (the provenance-native human/AI
/// co-author write path).
///
/// With a read-set (`read`), each field is judged against what the page read
/// (ops::field_contest): a field someone changed meanwhile is not written but
/// held in a contest entry with both values, and the reply says so
/// (`applied: false`, `contested`). Without one, the write applies as it
/// always did.
pub fn patch_data(ctx: &Ctx, doc: &Document, mut input: PatchData) -> HostResult<Outcome> {
    // A document with facts or findings members has a host-owned projection
    // of them in its data (Contract 3 §5). No agent or human patch writes it —
    // it is rebuilt from the members, never edited.
    if members::carries_members(doc.clan()) && input.keys.iter().any(|k| k == PROJECTION_KEY) {
        return Err(HostError::bad_request(
            "`projection` is written by the host from the facts and findings members; patch those instead",
        ));
    }
    // A spun-off document holds its ancestors' data frozen under `upstream`
    // (Contract 4 §5.2): what it was spun off from, never edited in the child.
    if input.keys.iter().any(|k| k == UPSTREAM_KEY) {
        return Err(upstream_read_only(doc.clan(), upstream_named(&input.patch)));
    }
    let existing = data_of(doc);

    // Two writers on one field (ops::field_contest): judged only when the
    // write says what it read, or the app keeps field contests and one is
    // open. Anything else takes the path every write took before.
    let now = chrono::Utc::now().to_rfc3339();
    let decision_id = clan_sdk::decision::new_decision_id();
    let picker = field_contest::picker_enabled(doc);
    let judged = if input.read.is_some() || (picker && field_contest::any_open(&existing)) {
        let chain = doc
            .clan()
            .read_entry(CHAIN_PATH)
            .ok()
            .and_then(|b| DecisionChain::from_yaml(&b).ok())
            .unwrap_or_default();
        let doc_id = doc.clan().document_id().to_string();
        let version = doc.version().as_str().to_string();
        let current = |k: &str| field_contest::current_side(&chain, &doc_id, k, &version);
        let mut incoming = field_contest::writer(ctx, &now, &version);
        incoming.decision = Some(decision_id.clone());
        let mut j = field_contest::judge_with(
            &existing,
            &input.patch,
            &input.append_keys,
            input.read.as_ref(),
            picker,
            &current,
            &incoming,
            &decision_id,
            &now,
            input.hold,
        )?;
        // A value joined by a write that records no decision names none.
        if input.claim.is_none() && j.held.is_empty() {
            if let Some(Value::Array(list)) = j.selection.as_mut() {
                for v in list
                    .iter_mut()
                    .filter_map(|c| c.get_mut("values").and_then(Value::as_array_mut))
                    .flatten()
                {
                    if v.get("decision").and_then(Value::as_str) == Some(decision_id.as_str()) {
                        v.as_object_mut().map(|o| o.remove("decision"));
                    }
                }
            }
        }
        input.patch = j.patch.clone();
        if let Some(sel) = &j.selection {
            let obj = input
                .patch
                .as_object_mut()
                .expect("a merge patch is an object");
            let s = obj
                .entry("selection")
                .or_insert_with(|| Value::Object(Default::default()));
            if !s.is_object() {
                *s = Value::Object(Default::default());
            }
            s.as_object_mut()
                .unwrap()
                .insert("contested".into(), sel.clone());
        }
        input.keys = input
            .patch
            .as_object()
            .map(|o| o.keys().cloned().collect())
            .unwrap_or_default();
        Some(j)
    } else {
        None
    };
    let contested_reply = |j: &field_contest::Judged| {
        let mut contested: Vec<&String> = j.held.iter().collect();
        contested.extend(j.joined.iter());
        serde_json::json!({
            "applied": !j.applied.is_empty(),
            "applied_fields": j.applied,
            "contested": contested,
            "contests": j.contests.iter().map(|h| &h.contest).collect::<Vec<_>>(),
        })
    };
    if let Some(j) = &judged {
        if input.keys.is_empty() {
            // The document already holds what the page wrote.
            let mut reply = serde_json::json!({ "ok": true, "noop": true, "keys": [] });
            merge_reply(&mut reply, contested_reply(j));
            return Ok(Outcome::unchanged(reply));
        }
    }

    // A dotted append key (`review.edits`) names an array inside an object.
    // The SDK appends only at the top level, so the host lays the document's
    // array there now in front of the patch's items: a write that sends only
    // its new entry never replaces an entry another tab wrote meanwhile.
    let appends_given = input.append_keys.clone();
    if input.append_keys.iter().any(|k| k.contains('.')) {
        input.append_keys = nested_appends(&existing, &mut input.patch, input.append_keys);
    }
    // No-op guard: if applying the patch changes nothing, skip entirely — no
    // rewrite, no decision-chain entry. Stops redundant "edits" (e.g. opening
    // a field and saving without changing it) from polluting the provenance.
    if input.append_keys.is_empty() {
        let mut merged = existing.clone();
        json_merge(&mut merged, &input.patch);
        if merged == existing {
            return Ok(Outcome::unchanged(
                serde_json::json!({ "ok": true, "noop": true, "keys": [] }),
            ));
        }
    }

    // Targets name what this write changed, so they are on this document.
    let doc_id = doc.clan().document_id().to_string();
    if let Some(bad) = input
        .targets
        .iter()
        .find(|t| super::middleware::normalise_target(t, &doc_id).is_none())
    {
        return Err(HostError::bad_request(format!(
            "target {bad:?} is not on this document ({doc_id})"
        )));
    }

    // Attribution over exactly the patched keys (F15). The name is the app's
    // claim; who actually asked comes from `ctx`.
    let reasoning = input.reasoning;
    let (targets, cites) = (input.targets, input.cites);
    // What the write replaces, as data (`before`), so the overwritten words
    // are kept on the decision and not only in a rationale's free text.
    let mut written = input.patch.clone();
    if judged.as_ref().is_some_and(|j| j.selection.is_some()) {
        written.as_object_mut().map(|o| o.remove("selection"));
    }
    let before = field_contest::before_of(&existing, &written, &appends_given);
    let only_held = judged
        .as_ref()
        .is_some_and(|j| j.applied.is_empty() && !j.held.is_empty());
    let mut decision = input.claim.map(|(agent, action, rationale, pinned)| {
        let rationale = match (&reasoning, rationale.trim().is_empty()) {
            (Some(r), true) => r.summary(),
            _ => rationale,
        };
        let mut entry = attribute(
            ctx,
            &agent,
            &action,
            &rationale,
            pinned,
            Some(input.keys.clone()),
        );
        if let Some(typed) = entry.typed.as_mut() {
            typed.id = Some(decision_id.clone());
            typed.reasoning = reasoning;
            typed.targets = targets;
            typed.cites = cites;
            if before.as_object().is_some_and(|o| !o.is_empty()) {
                if let Ok(b) = serde_yaml::to_value(&before) {
                    typed.extra.insert("before".into(), b);
                }
            }
        }
        entry
    });
    // A write held whole in a contest wrote no field: it is recorded as the
    // contest it opened or joined, as the person (or job) it came from.
    if let Some(j) = judged.as_ref().filter(|_| only_held) {
        let claimed = decision
            .as_ref()
            .map(|e| e.agent_name.clone())
            .unwrap_or_else(|| ctx.actor.to_string());
        let mut typed = attributed(ctx, &claimed, "contest");
        typed.id = Some(decision_id.clone());
        typed.targets = j
            .contests
            .iter()
            .map(|h| format!("{doc_id}#selection.contested[{}]", h.contest))
            .collect();
        typed.cites = j.held.iter().map(|k| format!("{doc_id}#{k}")).collect();
        let who = field_contest::person_name(&field_contest::writer(ctx, &now, "").by);
        decision = Some(DecisionEntry {
            agent_name: claimed,
            action: "held a second version".into(),
            rationale: format!(
                "{who} saved {} after someone else changed it. Both versions are kept for a person to pick; neither was written over.",
                j.held.join(", ")
            ),
            pinned: false,
            fields_changed: Some(input.keys.clone()),
            typed: Some(typed),
        });
    } else if let (Some(j), Some(entry)) = (&judged, decision.as_mut()) {
        if !j.contests.is_empty() {
            if let Some(typed) = entry.typed.as_mut() {
                let ids: Vec<Value> = j
                    .contests
                    .iter()
                    .map(|h| h.contest.clone().into())
                    .collect();
                if let Ok(v) = serde_yaml::to_value(Value::Array(ids)) {
                    typed.extra.insert("contests".into(), v);
                }
            }
        }
    }
    let mut reply = serde_json::json!({ "ok": true, "keys": input.keys });
    if let Some(j) = &judged {
        merge_reply(&mut reply, contested_reply(j));
    }
    // A person changing only how the document looks (fields the app's schema
    // marks `x-clan-appearance`) asks for no reason and is not a decision
    // about the work: a run of such changes is one rolling entry.
    let plain = judged.as_ref().map_or(true, |j| j.selection.is_none());
    if let Some(entry) = decision
        .as_ref()
        .filter(|e| plain && is_human_claim(ctx, &e.agent_name))
    {
        let looks = appearance_keys(doc);
        if input.append_keys.is_empty() && input.keys.iter().all(|k| looks.contains(k)) {
            let bytes = roll_look(ctx, doc.clan(), &input.patch, &input.keys, entry)?;
            let change = doc
                .change(bytes)?
                .with_event(HostEvent::DataChanged(reply.clone()));
            return Ok(Outcome::changed(reply, change));
        }
    }
    let opts = PatchDataOptions {
        append_keys: input.append_keys,
        decision,
    };
    let bytes = patch_data_with(doc.clan(), &input.patch, opts, None)?;
    let change = doc
        .change(bytes)?
        .with_event(HostEvent::DataChanged(reply.clone()));
    Ok(Outcome::changed(reply, change))
}

/// Add `more`'s keys to the reply object.
fn merge_reply(reply: &mut Value, more: Value) {
    if let (Some(r), Value::Object(m)) = (reply.as_object_mut(), more) {
        r.extend(m);
    }
}

/// The action of the rolling entry a run of look changes is recorded as.
pub const LOOK_ACTION: &str = "look";

const CHAIN_PATH: &str = "agent/decision-chain.yaml";

/// A write made by a person, as the body claims it and the context confirms.
/// `POST /patch-schema` — replace the document's output schema (`agent/output-schema.json`) with
/// the body, a JSON Schema: an app moving its documents to a newer contract when it opens them
/// (the Production Tool, 2026-10-09: scripts grew from 600 to 1500 characters, and documents keep
/// the schema they were made with). The data already there must still fit the new schema; a
/// schema equal to the current one changes nothing.
pub fn patch_schema(_ctx: &Ctx, doc: &Document, schema_json: &str) -> HostResult<Outcome> {
    let new: Value = serde_json::from_str(schema_json)
        .map_err(|e| HostError::bad_request(format!("the schema is not JSON: {e}")))?;
    let current: Option<Value> = doc
        .clan()
        .read_entry_string("agent/output-schema.json")
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok());
    if current.as_ref() == Some(&new) {
        return Ok(Outcome::unchanged(
            serde_json::json!({ "ok": true, "changed": false }),
        ));
    }
    let bytes = clan_sdk::pack::patch_schema(doc.clan(), schema_json, None)?;
    let reply = serde_json::json!({ "ok": true, "changed": true });
    let change = doc
        .change(bytes)?
        .with_event(HostEvent::DataChanged(reply.clone()));
    Ok(Outcome::changed(reply, change))
}

fn is_human_claim(ctx: &Ctx, claimed: &str) -> bool {
    ctx.actor.is_human() || claimed == "human" || claimed.starts_with("human:")
}

/// The top-level data keys an app's schema marks `"x-clan-appearance": true`:
/// how the document looks, not what it says. Read from the document's own
/// schema and from the installed app's, so a document made before the app
/// marked them rolls too.
pub fn appearance_keys(doc: &Document) -> std::collections::BTreeSet<String> {
    let mut out = clan_appearance_keys(doc.clan());
    if let Some(view) = doc.library_view() {
        out.extend(clan_appearance_keys(view.template()));
    }
    out
}

/// [`appearance_keys`], from one archive's own schema.
pub fn clan_appearance_keys(clan: &ClanFile) -> std::collections::BTreeSet<String> {
    let mut out = std::collections::BTreeSet::new();
    let mut read = |clan: &ClanFile| {
        let path = clan
            .manifest()
            .app
            .as_ref()
            .and_then(|a| a.schema.clone())
            .unwrap_or_else(|| "agent/output-schema.json".into());
        let Ok(bytes) = clan.read_entry(&path) else {
            return;
        };
        let Ok(schema) = serde_json::from_slice::<Value>(&bytes) else {
            return;
        };
        if let Some(props) = schema.get("properties").and_then(Value::as_object) {
            for (k, v) in props {
                if v.get("x-clan-appearance").and_then(Value::as_bool) == Some(true) {
                    out.insert(k.clone());
                }
            }
        }
    };
    read(clan);
    out
}

/// Write a look change, and record it in the rolling entry: the newest
/// decision when it is already this person's look entry, else a new one.
/// The entry keeps each key's latest words (`looks`), and its rationale is
/// those words together.
fn roll_look(
    ctx: &Ctx,
    clan: &ClanFile,
    patch: &Value,
    keys: &[String],
    entry: &DecisionEntry,
) -> HostResult<Vec<u8>> {
    let chain = clan
        .read_entry(CHAIN_PATH)
        .ok()
        .and_then(|b| DecisionChain::from_yaml(&b).ok())
        .unwrap_or_default();
    let actor = ctx.actor.to_string();
    let rolling = chain
        .decisions
        .first()
        .is_some_and(|d| d.action == LOOK_ACTION && d.actor.as_deref() == Some(actor.as_str()));
    let said = |k: &str| {
        let r = entry.rationale.trim();
        if r.is_empty() {
            format!("changed {}", k.replace('_', " "))
        } else {
            r.to_string()
        }
    };

    if !rolling {
        let mut first = attribute(
            ctx,
            &entry.agent_name,
            LOOK_ACTION,
            "",
            false,
            Some(keys.to_vec()),
        );
        first.rationale = look_rationale(
            &keys
                .iter()
                .map(|k| (k.clone(), said(k)))
                .collect::<Vec<_>>(),
        );
        let bytes = patch_data_with(
            clan,
            patch,
            PatchDataOptions {
                append_keys: vec![],
                decision: Some(first),
            },
            None,
        )?;
        // Keep each key's words beside the entry, for the next change to roll into.
        return set_looks(bytes, |d| {
            for k in keys {
                d.push((k.clone(), said(k)));
            }
        });
    }

    let bytes = patch_data_with(
        clan,
        patch,
        PatchDataOptions {
            append_keys: vec![],
            decision: None,
        },
        None,
    )?;
    set_looks(bytes, |d| {
        for k in keys {
            // A key changed again keeps its place and takes its latest words.
            match d.iter_mut().find(|(have, _)| have == k) {
                Some(slot) => slot.1 = said(k),
                None => d.push((k.clone(), said(k))),
            }
        }
    })
}

/// A look entry's rationale: "Changed the look: Studio brief; Harbour palette".
fn look_rationale(looks: &[(String, String)]) -> String {
    let parts: Vec<&str> = looks.iter().map(|(_, said)| said.as_str()).collect();
    format!("Changed the look: {}", parts.join("; "))
}

/// Update the newest decision — a look entry — in `bytes`: its `looks`, its
/// rationale and fields, and its time, which is the latest change's.
fn set_looks(bytes: Vec<u8>, edit: impl FnOnce(&mut Vec<(String, String)>)) -> HostResult<Vec<u8>> {
    let clan = ClanFile::from_bytes(bytes)?;
    let mut chain = DecisionChain::from_yaml(&clan.read_entry(CHAIN_PATH)?)?;
    let Some(d) = chain.decisions.first_mut() else {
        return Ok(clan.raw_bytes().to_vec());
    };
    // `looks` is a mapping in the order the keys were first changed.
    let mut looks: Vec<(String, String)> = d
        .extra
        .get("looks")
        .and_then(|v| v.as_mapping())
        .map(|m| {
            m.iter()
                .filter_map(|(k, v)| Some((k.as_str()?.to_string(), v.as_str()?.to_string())))
                .collect()
        })
        .unwrap_or_default();
    edit(&mut looks);
    d.rationale = look_rationale(&looks);
    d.fields_changed = looks.iter().map(|(k, _)| k.clone()).collect();
    d.timestamp = chrono::Utc::now().to_rfc3339();
    let map: serde_yaml::Mapping = looks
        .into_iter()
        .map(|(k, v)| (serde_yaml::Value::String(k), serde_yaml::Value::String(v)))
        .collect();
    d.extra
        .insert("looks".into(), serde_yaml::Value::Mapping(map));
    let mut b = ClanBuilder::new(clan.manifest().clone());
    for (path, data) in clan.read_all_entries()? {
        if path != "manifest.yaml" && path != CHAIN_PATH {
            b.add_entry(path, data);
        }
    }
    b.add_entry(CHAIN_PATH, chain.to_yaml()?);
    Ok(b.build()?)
}

/// The agents a `POST /fork` body names, validated before any document is
/// looked at.
pub fn parse_fork(body: &str) -> HostResult<Vec<String>> {
    let json: Value = serde_json::from_str(body)
        .map_err(|e| HostError::bad_request(format!("invalid JSON: {e}")))?;
    let agents: Vec<String> = json
        .get("agents")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();
    if agents.len() < 2 {
        return Err(HostError::bad_request("fork needs at least 2 agents"));
    }
    Ok(agents)
}

/// `POST /fork` — one new branch document per agent, next to the parent. The
/// parent itself does not change.
///
/// Reads the store to refuse a branch that already exists, and asks the
/// library where branches go; it writes nothing. Every branch is checked
/// before any is proposed, so a refusal leaves no half-made fork behind.
pub fn fork(
    _ctx: &Ctx,
    doc: &Document,
    store: &dyn DocStore,
    agents: &[String],
) -> HostResult<Outcome> {
    let mut changes = Vec::new();
    let mut written = Vec::new();
    for (agent_id, bytes) in sdk_fork(doc.clan(), agents)? {
        let branch = store.fork_branch(doc.id(), &agent_id);
        if store.exists(&branch) {
            return Err(HostError::conflict(format!(
                "refusing to overwrite {branch}"
            )));
        }
        written.push(serde_json::json!({ "agent": agent_id, "path": branch.to_string() }));
        changes.push(Change::create(branch, bytes));
    }
    Ok(Outcome {
        reply: serde_json::json!({ "ok": true, "branches": written }),
        changes,
    })
}

/// The validated name an upload will be stored under.
pub fn parse_asset_name(name: &str) -> HostResult<String> {
    sanitize_asset_name(name).ok_or_else(|| HostError::bad_request("invalid asset name"))
}

/// `POST /upload-asset?name=&agent=` — store a binary asset inside the archive,
/// with its extracted text cached beside it.
///
/// With a workspace file store the bytes go there, once, and the document
/// holds a link to them (features/spinoff-asset-links); the extracted text
/// stays in the document.
pub fn upload_asset(
    ctx: &Ctx,
    doc: &Document,
    blobs: Option<&dyn crate::store::BlobStore>,
    name: &str,
    claimed: Option<&str>,
    body: Vec<u8>,
) -> HostResult<Outcome> {
    let decision = claimed.map(|agent| {
        attribute(
            ctx,
            agent,
            "upload-asset",
            &format!("added asset {name}"),
            false,
            None,
        )
    });
    // Extract text BEFORE the bytes are moved into the repack.
    let extracted = extract_text(name, &body);
    let mut bytes = patch_asset_with(doc.clan(), name, body, decision)?;
    // Cache the extracted text as a sidecar INSIDE the .clan so it travels
    // with the document and is never re-extracted. No decision entry (it's a
    // cache, not an authored decision), and it stays out of the data layer.
    // Folded into the same change as the asset: one write, not two.
    let mut extracted_chars = 0usize;
    if let Some(text) = extracted {
        extracted_chars = text.chars().count();
        let sidecar = format!("human/assets/.extracted/{name}.txt");
        let with_asset = clan_sdk::ClanFile::from_bytes(bytes.clone())?;
        if let Ok(nb) = patch_asset_with(&with_asset, &sidecar, text.into_bytes(), None) {
            bytes = nb;
        }
    }
    if let Some(blobs) = blobs {
        bytes = crate::blobs::link_embedded(
            blobs,
            &clan_sdk::ClanFile::from_bytes(bytes)?,
            Some(&format!("human/assets/{name}")),
        )?;
    }
    let reply = serde_json::json!({
        "ok": true,
        "internal_path": format!("human/assets/{name}"),
        "extracted_chars": extracted_chars
    });
    Ok(Outcome::changed(reply, doc.change(bytes)?))
}

/// Retitle the document (e.g. to the AI-set brief name). Title is not covered
/// by the app signature, so trust is preserved.
pub fn set_title(_ctx: &Ctx, doc: &Document, title: &str) -> HostResult<Outcome> {
    let clan = doc.clan();
    let mut manifest = clan.manifest().clone();
    manifest.title = title.to_string();
    let mut builder = ClanBuilder::new(manifest);
    for (p, b) in clan.read_all_entries()? {
        if p == "manifest.yaml" {
            continue;
        }
        builder.add_entry(p, b);
    }
    let change = doc
        .change(builder.build()?)?
        .with_event(HostEvent::TitleChanged(title.to_string()));
    Ok(Outcome::changed(
        serde_json::json!({ "ok": true, "title": title }),
        change,
    ))
}

/// Replace or append `agent/context.md` — the running brief context
/// downstream agents read. Used by the first generate (full context) and
/// human notes.
pub fn set_context(
    _ctx: &Ctx,
    doc: &Document,
    markdown: &str,
    append: bool,
) -> HostResult<Outcome> {
    let bytes = patch_context(doc.clan(), markdown, append)?;
    Ok(Outcome::changed(
        serde_json::json!({ "ok": true }),
        doc.change(bytes)?,
    ))
}
