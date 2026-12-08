// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Agents wait (features/multi-user-sync.clan; docs/analysis/multi-user-sync/
//! 03-fix-options.md §3 "Agents"; owner decision 2, 2026-12-07).
//!
//! A job's result that would land on a field someone is editing now does not
//! land there yet. The host keeps no locks (they are the shell's live state,
//! napkin-web's edit-lock table); it is told, in [`crate::FieldWaits`], which
//! fields are held now and which waited and are free again:
//!
//! - a leaf at, under or above a **held** field waits: it is neither written
//!   nor contested, and the job decisions about nothing but waiting fields are
//!   not recorded yet (they come back with the value). The rest of the result
//!   applies as before (the host splits per field, `middleware::split_patch`).
//!   The reply names the fields in `waiting_fields`, and the session keeps the
//!   reply ([`Waiting`], `Session::drain_waiting`) for the shell to land later.
//! - a leaf at a **settle** field (it waited, and the person has let go) lands
//!   as a second version for a person to pick: the job-contest path, a
//!   `selection.contested` entry by the agent's handler on an app with the
//!   picker, a chain `contest` on any other (Research keeps its shape). Never
//!   written over what the person saved meanwhile, even when they saved
//!   nothing.
//!
//! The shell decides when: it polls its lock table and lands what waited once
//! the person lets go, or after its cap (10 minutes), when it lands in the
//! picker anyway. No job waits for ever, and nothing is asked of a model again.

use serde_json::Value;

/// A middleware result that could not land whole: someone was editing
/// `fields`. The reply is kept as the middleware sent it, to land the rest
/// once they let go (the landing is idempotent: what already landed is not
/// added again).
#[derive(Clone, Debug, PartialEq)]
pub struct Waiting {
    /// The job's id, or its handler and base when the reply names no job.
    pub job: String,
    /// The handler that computed it (`draft_brief@1.0`): who the second
    /// version is labelled with.
    pub handler: String,
    /// The fields it waits on, as `FieldWaits::held` named them (or the
    /// result's own wider field, when it writes over a held one whole).
    pub fields: Vec<String>,
    /// The middleware's `napkin.middleware/1` body.
    pub reply: Value,
}

/// True when dotted `path` is `field` or lies under it.
pub fn under(path: &str, field: &str) -> bool {
    path == field || path.starts_with(&format!("{field}."))
}

/// The field a leaf at dotted `leaf` waits or settles under, out of `keys`:
/// the longest key at or above the leaf; else, when the leaf would write over
/// a key whole (it lies above one), the leaf itself. `None` when it touches
/// none of them.
pub fn key_for(leaf: &str, keys: &[String]) -> Option<String> {
    if let Some(k) = keys
        .iter()
        .filter(|k| under(leaf, k))
        .max_by_key(|k| k.len())
    {
        return Some(k.clone());
    }
    keys.iter()
        .any(|k| under(k, leaf))
        .then(|| leaf.to_string())
}

/// A path a merge patch sets, and the value it sets there.
pub type Leaf = (Vec<String>, Value);

/// Take the leaves that touch `keys` out of `leaves`, grouped by the field
/// they wait or settle under ([`key_for`]), in patch order.
pub fn take_out(leaves: &mut Vec<Leaf>, keys: &[String]) -> Vec<(String, Vec<Leaf>)> {
    let mut out: Vec<(String, Vec<Leaf>)> = Vec::new();
    if keys.is_empty() {
        return out;
    }
    let mut kept = Vec::with_capacity(leaves.len());
    for leaf in leaves.drain(..) {
        match key_for(&leaf.0.join("."), keys) {
            Some(k) => match out.iter_mut().find(|(g, _)| *g == k) {
                Some((_, g)) => g.push(leaf),
                None => out.push((k, vec![leaf])),
            },
            None => kept.push(leaf),
        }
    }
    *leaves = kept;
    out
}

/// What a group of leaves would leave at `key` over `current`: the value the
/// document holds there now, and the value after the leaves.
pub fn proposed(current: &Value, key: &str, group: &[Leaf]) -> (Value, Value) {
    let at = |v: &Value| {
        key.split('.')
            .try_fold(v, |v, k| v.get(k))
            .cloned()
            .unwrap_or(Value::Null)
    };
    let now = at(current);
    let mut after = current.clone();
    for (path, value) in group {
        super::json_merge(&mut after, &nest(path, value.clone()));
    }
    (now, at(&after))
}

fn nest(path: &[String], leaf: Value) -> Value {
    path.iter()
        .rev()
        .fold(leaf, |v, k| serde_json::json!({ k.clone(): v }))
}

/// The job a reply speaks for: its `job.id`, or its handler and base.
pub fn job_of(reply: &Value) -> String {
    if let Some(id) = reply
        .get("job")
        .and_then(|j| j.get("id"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        return id.to_string();
    }
    let handler = reply.get("handler").and_then(Value::as_str).unwrap_or("");
    let base = reply
        .pointer("/change/base_version")
        .and_then(Value::as_str)
        .unwrap_or("");
    format!("{handler}@{base}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn leaf(p: &str, v: Value) -> Leaf {
        (p.split('.').map(String::from).collect(), v)
    }

    #[test]
    fn a_leaf_waits_under_the_field_it_writes_or_the_whole_it_writes_over() {
        let keys = vec!["insight".to_string(), "campaign.problem".to_string()];
        assert_eq!(key_for("insight", &keys).as_deref(), Some("insight"));
        assert_eq!(key_for("insight.text", &keys).as_deref(), Some("insight"));
        assert_eq!(
            key_for("campaign", &keys).as_deref(),
            Some("campaign"),
            "a write of the whole parent would write over the held part"
        );
        assert_eq!(key_for("campaign.audience", &keys), None);
        assert_eq!(key_for("insights", &keys), None, "not a prefix match");
    }

    #[test]
    fn taking_out_leaves_the_rest_in_patch_order() {
        let mut leaves = vec![
            leaf("audience", json!("A")),
            leaf("insight", json!("I")),
            leaf("job", json!("J")),
        ];
        let out = take_out(&mut leaves, &["insight".to_string()]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].0, "insight");
        let rest: Vec<String> = leaves.iter().map(|l| l.0.join(".")).collect();
        assert_eq!(rest, vec!["audience", "job"]);
        assert!(take_out(&mut leaves, &[]).is_empty());
    }

    #[test]
    fn what_a_group_would_leave() {
        let cur = json!({ "insight": "Person's", "campaign": { "problem": "P", "goal": "G" } });
        let (now, after) = proposed(&cur, "insight", &[leaf("insight", json!("Agent's"))]);
        assert_eq!(now, "Person's");
        assert_eq!(after, "Agent's");
        let (now, after) = proposed(&cur, "campaign", &[leaf("campaign.problem", json!("Q"))]);
        assert_eq!(now, json!({ "problem": "P", "goal": "G" }));
        assert_eq!(after, json!({ "problem": "Q", "goal": "G" }));
    }

    #[test]
    fn a_job_is_named_by_its_id_or_its_handler_and_base() {
        assert_eq!(job_of(&json!({ "job": { "id": "job_1" } })), "job_1");
        assert_eq!(
            job_of(&json!({ "handler": "h@1", "change": { "base_version": "v_2" } })),
            "h@1@v_2"
        );
    }
}
