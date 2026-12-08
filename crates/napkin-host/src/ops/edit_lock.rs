// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! One person at a time on a field: the host's part of the edit locks
//! (features/multi-user-sync.clan; docs/analysis/multi-user-sync/
//! 03-fix-options.md §3; owner decision 2, 2026-12-07).
//!
//! The locks themselves are live state, not the document's: napkin-web keeps
//! them in memory per agency and document (`napkin_web::edit_locks`), takes
//! and releases them through `clan://edit-lock/*` (an app frame cannot open a
//! socket, `frame.rs` CSP), and tells every tab over its SSE. Only a
//! **take-over** is a recorded decision, here: a pinned `lease` decision with
//! action [`LOCK_TAKEOVER`], naming who took the field from whom, and why it
//! was allowed. (Person handoff writes `lease` decisions too, with its own
//! actions: assign, reassign, recall, opened, done, complete.)
//!
//! A host with nobody else in it (the desktop, the browser build) keeps no
//! locks: [`solo`] answers the routes as "yours", so the same page works.

use clan_sdk::Decision;
use serde_json::Value;

use crate::ctx::Ctx;
use crate::document::Document;
use crate::error::{HostError, HostResult};
use crate::event::HostEvent;

use super::assemble::{assemble, data_of, Members};
use super::edit::attributed;
use super::field_contest::name_for;
use super::Outcome;

/// The decision kind a take-over is recorded as (os-layer.md §2: `lease`).
pub const LEASE: &str = "lease";
/// The action of a take-over. Distinct from the handoff's `lease` actions.
pub const LOCK_TAKEOVER: &str = "lock_takeover";

/// Why a take-over was allowed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    /// The holder had not typed for the idle time (2 minutes by default).
    Idle,
    /// The holder's page stopped answering (no heartbeat for 30 seconds).
    Stale,
    /// The same person, from another tab.
    OtherTab,
}

impl Why {
    pub fn as_str(self) -> &'static str {
        match self {
            Why::Idle => "idle",
            Why::Stale => "stale",
            Why::OtherTab => "other_tab",
        }
    }

    fn words(self, from: &str) -> String {
        match self {
            Why::Idle => format!("{from} had not typed for a while"),
            Why::Stale => format!("{from}'s page had stopped answering"),
            Why::OtherTab => "it was their own other tab".to_string(),
        }
    }
}

/// A take-over, as the lock table allowed it.
#[derive(Clone, Debug)]
pub struct Takeover {
    /// The field's dotted data path (`insight`).
    pub field: String,
    /// Who held it: the person's sign-in id (`creative1@wk`).
    pub from: String,
    pub why: Why,
}

/// Record a take-over as a pinned `lease` decision, the taker (`ctx`) its
/// actor. The data is not touched: the previous holder's unsaved words reach
/// the picker from their own page (`hold` on /patch-data).
pub fn record_takeover(ctx: &Ctx, doc: &Document, t: &Takeover) -> HostResult<Outcome> {
    if !ctx.actor.is_human() {
        return Err(HostError::bad_request("only a person takes over a field"));
    }
    let field = t.field.trim();
    if field.is_empty() || field.split('.').any(|s| s.is_empty()) {
        return Err(HostError::bad_request("a take-over names a field"));
    }
    let clan = doc.clan();
    let doc_id = clan.document_id().to_string();
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let to_name = name_for(&ctx.names, ctx.actor.as_str());
    let from_actor = format!("human:{}", t.from);
    let from_name = name_for(&ctx.names, &from_actor);
    let mut d: Decision = attributed(ctx, "", LEASE);
    d.id = Some(clan_sdk::decision::new_decision_id());
    d.agent = ctx.actor.to_string();
    d.action = LOCK_TAKEOVER.into();
    d.targets = vec![format!("{doc_id}#{field}")];
    d.rationale = format!(
        "{to_name} took over editing {field} from {from_name}: {}.",
        t.why.words(&from_name)
    );
    d.timestamp = now.clone();
    d.pinned = true;
    for (k, v) in [
        ("field", field.to_string()),
        ("from", from_actor),
        ("to", ctx.actor.to_string()),
        ("why", t.why.as_str().to_string()),
    ] {
        d.extra.insert(k.into(), serde_yaml::Value::String(v));
    }
    let id = d.id.clone().unwrap_or_default();
    let bytes = assemble(
        clan,
        data_of(clan)?,
        Members::of(clan)?,
        vec![d],
        "a field taken over",
        &now,
        false,
    )?;
    let notice =
        serde_json::json!({ "ok": true, "source": "edit-lock", "kind": LEASE, "decision": id });
    let change = doc
        .change(bytes)?
        .with_event(HostEvent::DataChanged(notice));
    Ok(Outcome::changed(
        serde_json::json!({ "ok": true, "decision": id, "kind": LEASE, "action": LOCK_TAKEOVER }),
        change,
    ))
}

/// The answer a host with no lock table gives `/edit-lock/<op>`: nobody else
/// is here, so the field is always the asker's. `None` for an unknown op.
pub fn solo(op: &str, body: &[u8]) -> Option<Value> {
    let field = serde_json::from_slice::<Value>(body)
        .ok()
        .and_then(|b| b.get("field").and_then(Value::as_str).map(String::from));
    Some(match op {
        "take" | "take-over" => {
            serde_json::json!({ "ok": true, "held": true, "solo": true, "field": field })
        }
        "beat" => serde_json::json!({ "ok": true, "solo": true, "lost": [], "gone": [] }),
        "release" => serde_json::json!({ "ok": true, "solo": true, "released": [] }),
        "ask" => serde_json::json!({ "ok": true, "solo": true, "asked": false }),
        "list" => serde_json::json!({ "ok": true, "solo": true, "locks": [] }),
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_host_alone_answers_every_lock_route_as_yours() {
        let take = solo("take", br#"{"field":"insight","tab":"t1"}"#).unwrap();
        assert_eq!(take["held"], true);
        assert_eq!(take["field"], "insight");
        assert_eq!(solo("take-over", b"{}").unwrap()["held"], true);
        assert_eq!(solo("beat", b"{}").unwrap()["lost"], serde_json::json!([]));
        assert_eq!(solo("list", b"").unwrap()["locks"], serde_json::json!([]));
        assert!(solo("nonsense", b"{}").is_none());
    }

    #[test]
    fn why_reads_as_words() {
        assert_eq!(Why::Idle.as_str(), "idle");
        assert!(Why::Stale.words("Ann").contains("Ann's page"));
        assert!(Why::OtherTab.words("Ann").contains("own other tab"));
    }
}
