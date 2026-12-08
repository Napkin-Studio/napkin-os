// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Field contests: two or more writers on one field, held for a person to
//! pick (features/multi-user-sync.clan, docs/analysis/multi-user-sync/
//! 03-fix-options.md §1; owner decision 1, 2026-12-07).
//!
//! A write that says what it read (`read: {<path>: <value the page showed
//! when editing began>}`, the read-set shape jobs already send,
//! docs/contracts/middleware-api.md "read") is judged leaf group by leaf
//! group against what the document holds now:
//!
//! - unchanged since it was read: it applies, as every write did before;
//! - changed since: it is **not written**; the host opens a contest entry
//!   holding both values, each labelled with who wrote it and when, and the
//!   reply says `{applied: false, contested: [<path>]}`;
//! - the field already has an open entry: the value joins that entry (three
//!   writers hold three values; a late or offline write never lands silently
//!   over an open contest).
//!
//! A write with no read-set (old pages, scripts) applies as before. On an app
//! that turned the picker on, a write like that to a field with an open
//! entry also joins its value to the entry, so the entry never goes stale
//! (baseline H5), and the reply names the field in `contested`.
//!
//! The picker is the Research Tool's ("two values, which is true?"), reused:
//! entries live in the same `selection.contested[]` list, so `/resolve`, the
//! "A or B" card in `shared/clan-fields.html`, the Decisions panel and the
//! lock list all see them. Only an app whose schema says
//! `"x-clan-field-picker": true` gets entries written into its data (Brief
//! Maker today); another app's schema may not allow them.
//!
//! ## The entry, as written (Package 3, locks, builds on this shape)
//!
//! ```yaml
//! selection:
//!   contested:
//!     - id: ct_01JF…            # `ct_` + a decision-id body; ClanFields reads `ct_` as a contest
//!       kind: field             # a person- or agent-written field, not a research fact
//!       key: insight            # the dotted data path both values are for
//!       status: open            # open | resolved
//!       opened_by: d_01JF…      # the decision that opened it
//!       opened_at: 2026-12-08T10:00:00Z
//!       values:                 # in arrival order; never deleted
//!         - id: v1              # what /resolve's `chosen` names
//!           value: "…"          # the whole value at `key`
//!           by: human:strat1@wk # human:<id> as the host stamped it, or an agent's handler (draft_brief@1.0)
//!           name: Siobhan Kerr  # the account's name (Ctx.names), else read from `by` ("Strat1")
//!           at: 2026-12-08T09:59:40Z
//!           version: v_…        # the document version the value was read at or written in
//!           decision: d_01JF…   # the decision that wrote or brought it (optional)
//!           base_version: v_…   # an agent's: the version its job read (optional)
//!       # once resolved:
//!       chosen: v2
//!       reason: "…"
//!       decided_by: d_01JF…     # the `resolve` decision
//!       resolved_at: 2026-12-08T10:05:00Z
//! ```
//!
//! The value the document holds stays where it was until a person picks: the
//! first writer's value applied, the later ones wait in the entry.

use clan_sdk::{ClanFile, Decision, DecisionChain};
use serde_json::{Map, Value};

use crate::ctx::{Ctx, Names};
use crate::document::Document;
use crate::error::{HostError, HostResult};

/// `selection.contested[].kind` for a field contest.
pub const KIND_FIELD: &str = "field";

/// The schema flag (top level of an app's output schema) that turns field
/// contests on for the app's documents.
pub const PICKER_FLAG: &str = "x-clan-field-picker";

/// The most paths one read-set may name, and the longest path.
const MAX_READ: usize = 256;
const MAX_PATH: usize = 256;

/// A recorded `before` value larger than this (serialised) is left out: the
/// decision says it was there, not what it said.
const MAX_BEFORE_BYTES: usize = 16 * 1024;

const CHAIN: &str = "agent/decision-chain.yaml";

/// True when the document's app turned the picker on: its own schema, or the
/// installed app's (a document made before the app turned it on).
pub fn picker_enabled(doc: &Document) -> bool {
    clan_picker(doc.clan())
        || doc
            .library_view()
            .is_some_and(|v| clan_picker(v.template()))
}

/// [`picker_enabled`], from one archive's own schema.
pub fn clan_picker(clan: &ClanFile) -> bool {
    let path = clan
        .manifest()
        .app
        .as_ref()
        .and_then(|a| a.schema.clone())
        .unwrap_or_else(|| "agent/output-schema.json".into());
    clan.read_entry(&path)
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .and_then(|s| s.get(PICKER_FLAG).and_then(Value::as_bool))
        == Some(true)
}

/// A `/patch-data` body's `read`: absent is `None`; otherwise an object of
/// dotted paths to the values the page showed, or a 400.
pub fn parse_read(json: &Value) -> HostResult<Option<Map<String, Value>>> {
    let read = match json.get("read") {
        None | Some(Value::Null) => return Ok(None),
        Some(Value::Object(r)) => r,
        Some(_) => return Err(HostError::bad_request("`read` is not an object")),
    };
    if read.len() > MAX_READ {
        return Err(HostError::bad_request(format!(
            "`read` names {} paths; at most {MAX_READ}",
            read.len()
        )));
    }
    for k in read.keys() {
        let ok = !k.is_empty()
            && k.len() <= MAX_PATH
            && k.split('.')
                .all(|s| !s.is_empty() && !s.contains(['[', ']', '#']));
        if !ok {
            return Err(HostError::bad_request(format!(
                "`read` path {k:?} is not a dotted data path"
            )));
        }
    }
    Ok(Some(read.clone()))
}

// ── who wrote a value ───────────────────────────────────────────────────────

/// One writer's side of a contest.
#[derive(Debug, Clone, Default)]
pub struct Side {
    /// `human:<id>`, or an agent's handler (`draft_brief@1.0`).
    pub by: String,
    pub name: String,
    pub at: String,
    pub version: Option<String>,
    pub decision: Option<String>,
    pub base_version: Option<String>,
}

/// A person or an agent as a picker labels them when no account name is
/// known ([`name_for`] prefers the one on [`Ctx::names`]): `strat1@wk` reads
/// "Strat1", `sam.jones@wk` "Sam Jones" (the shell's own rule,
/// `app/src/shell/decisions/words.ts` personName). An agent reads by its
/// handler's name ("Draft brief agent").
pub fn person_name(by: &str) -> String {
    let title = |s: &str| {
        s.split(['.', '_', '-'])
            .filter(|w| !w.is_empty())
            .map(|w| {
                let mut c = w.chars();
                c.next()
                    .map(|f| f.to_uppercase().collect::<String>() + c.as_str())
                    .unwrap_or_default()
            })
            .collect::<Vec<_>>()
            .join(" ")
    };
    if let Some(id) = by.strip_prefix("human:") {
        let user = id.split('@').next().unwrap_or(id);
        // An opaque session id (a UUID) is nobody's name.
        let opaque = user.len() >= 32 && user.chars().all(|c| c.is_ascii_hexdigit() || c == '-');
        return if user.is_empty() || opaque {
            "Someone".into()
        } else {
            title(user)
        };
    }
    if by.is_empty() || by == "document" {
        return "An earlier version".into();
    }
    let name = by.split('@').next().unwrap_or(by);
    format!("{} agent", title(name))
}

/// A person by the name on their account when the shell gave the host one
/// ([`Ctx::names`]), else [`person_name`] from the id; an agent by its handler.
pub fn name_for(names: &Names, by: &str) -> String {
    by.strip_prefix("human:")
        .and_then(|id| names.get(id))
        .map(String::from)
        .unwrap_or_else(|| person_name(by))
}

/// The side a person or job writing now is on.
pub fn writer(ctx: &Ctx, now: &str, version: &str) -> Side {
    let by = if ctx.actor.is_human() {
        ctx.actor.to_string()
    } else {
        ctx.handler.clone().unwrap_or_else(|| ctx.actor.to_string())
    };
    Side {
        name: name_for(&ctx.names, &by),
        by,
        at: now.to_string(),
        version: Some(version.to_string()),
        ..Default::default()
    }
}

/// Who wrote what the document holds at `path` now: the newest decision whose
/// `fields_changed` covers it (the field, its top-level key, or a parent), or
/// whose targets name it. A person by their actor, an agent by its handler.
/// Nobody on record reads as "An earlier version".
pub fn current_side(
    chain: &DecisionChain,
    doc_id: &str,
    path: &str,
    version: &str,
    names: &Names,
) -> Side {
    let top = path.split('.').next().unwrap_or(path);
    let target = format!("{doc_id}#{path}");
    let covers = |d: &Decision| {
        d.kind.as_deref() != Some("contest")
            && (d
                .fields_changed
                .iter()
                .any(|f| f == path || f == top || path.starts_with(&format!("{f}.")))
                || d.targets.contains(&target))
    };
    match chain.decisions.iter().find(|d| covers(d)) {
        Some(d) => {
            let human = d.actor.as_deref().filter(|a| a.starts_with("human:"));
            let by = match human {
                Some(a) => a.to_string(),
                None => d
                    .handler
                    .clone()
                    .filter(|h| !h.is_empty())
                    .or_else(|| (!d.agent.is_empty()).then(|| d.agent.clone()))
                    .unwrap_or_else(|| "document".into()),
            };
            Side {
                name: name_for(names, &by),
                by,
                at: d.timestamp.clone(),
                version: Some(version.to_string()),
                decision: d.id.clone(),
                base_version: None,
            }
        }
        None => Side {
            by: "document".into(),
            name: person_name("document"),
            version: Some(version.to_string()),
            ..Default::default()
        },
    }
}

/// [`current_side`], reading the chain from the document.
pub fn current_side_of(doc: &Document, path: &str, names: &Names) -> Side {
    let chain = doc
        .clan()
        .read_entry(CHAIN)
        .ok()
        .and_then(|b| DecisionChain::from_yaml(&b).ok())
        .unwrap_or_default();
    current_side(
        &chain,
        doc.clan().document_id(),
        path,
        doc.version().as_str(),
        names,
    )
}

fn side_json(id: &str, value: &Value, s: &Side) -> Value {
    let mut v = serde_json::json!({
        "id": id, "value": value, "by": s.by, "name": s.name, "at": s.at,
    });
    if let Some(x) = &s.version {
        v["version"] = x.clone().into();
    }
    if let Some(x) = &s.decision {
        v["decision"] = x.clone().into();
    }
    if let Some(x) = &s.base_version {
        v["base_version"] = x.clone().into();
    }
    v
}

// ── the entries ─────────────────────────────────────────────────────────────

/// A new contest id: `ct_` and a decision id's body (time-ordered, random).
pub fn new_contest_id() -> String {
    let d = clan_sdk::decision::new_decision_id();
    format!(
        "ct_{}",
        d.strip_prefix(clan_sdk::decision::DECISION_ID_PREFIX)
            .unwrap_or(&d)
    )
}

fn entries(data: &Value) -> &[Value] {
    data.pointer("/selection/contested")
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

/// The open field entry for `key`, by its index in `selection.contested`.
pub fn open_entry_index(data: &Value, key: &str) -> Option<usize> {
    entries(data).iter().position(|c| {
        c.get("kind").and_then(Value::as_str) == Some(KIND_FIELD)
            && c.get("status").and_then(Value::as_str) == Some("open")
            && c.get("key").and_then(Value::as_str) == Some(key)
    })
}

/// True when some field entry is open.
pub fn any_open(data: &Value) -> bool {
    entries(data).iter().any(|c| {
        c.get("kind").and_then(Value::as_str) == Some(KIND_FIELD)
            && c.get("status").and_then(Value::as_str) == Some("open")
    })
}

/// Every decision id a field entry speaks for: the one that opened it and
/// each value's. A chain `contest` decision among them is shown through the
/// entry, not again on its own (`ops::decisions`, the lock list).
pub fn decisions_held(data: &Value) -> std::collections::BTreeSet<String> {
    let mut out = std::collections::BTreeSet::new();
    for c in entries(data) {
        if c.get("kind").and_then(Value::as_str) != Some(KIND_FIELD) {
            continue;
        }
        if let Some(o) = c.get("opened_by").and_then(Value::as_str) {
            out.insert(o.to_string());
        }
        for v in c
            .get("values")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            if let Some(d) = v.get("decision").and_then(Value::as_str) {
                out.insert(d.to_string());
            }
        }
    }
    out
}

/// The contested list in `data`, made if it is missing. `None` when
/// `selection` is there but is not an object (nothing is overwritten).
fn list_mut(data: &mut Value) -> Option<&mut Vec<Value>> {
    let obj = data.as_object_mut()?;
    let sel = obj
        .entry("selection")
        .or_insert_with(|| Value::Object(Default::default()));
    let sel = sel.as_object_mut()?;
    let list = sel
        .entry("contested")
        .or_insert_with(|| Value::Array(Vec::new()));
    if !list.is_array() {
        return None;
    }
    list.as_array_mut()
}

/// What happened to a value given to [`open_or_join`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Held {
    /// The entry's id.
    pub contest: String,
    /// A new entry was opened for it.
    pub opened: bool,
}

/// Hold `incoming` in the open field entry for `key`, or open one holding
/// `current` (what the document has now, by whoever wrote it) and
/// `incoming`. A value the entry already holds is not added twice; a second
/// value from the same writer replaces their first (their newer words), and
/// is never someone else's.
pub fn open_or_join(
    data: &mut Value,
    key: &str,
    current: Option<(&Value, &Side)>,
    incoming: (&Value, &Side),
    opened_by: &str,
    now: &str,
) -> HostResult<Held> {
    let at = open_entry_index(data, key);
    let list = list_mut(data).ok_or_else(|| {
        HostError::conflict(format!(
            "{key} changed since it was read, and this document's `selection` cannot hold the second version"
        ))
    })?;
    if let Some(i) = at {
        let entry = &mut list[i];
        let contest = entry
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let values = entry
            .get_mut("values")
            .and_then(Value::as_array_mut)
            .ok_or_else(|| HostError::internal(format!("contest {contest} has no values")))?;
        let (value, side) = incoming;
        if values.iter().any(|v| v.get("value") == Some(value)) {
            return Ok(Held {
                contest,
                opened: false,
            });
        }
        // The current side (v1) is what the document held; a writer's own
        // second try replaces only their own waiting value.
        let mine = values
            .iter()
            .skip(1)
            .position(|v| v.get("by").and_then(Value::as_str) == Some(side.by.as_str()))
            .map(|p| p + 1);
        match mine {
            Some(p) => {
                let id = values[p]
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or("v")
                    .to_string();
                values[p] = side_json(&id, value, side);
            }
            None => {
                let id = format!("v{}", values.len() + 1);
                values.push(side_json(&id, value, side));
            }
        }
        return Ok(Held {
            contest,
            opened: false,
        });
    }
    let contest = new_contest_id();
    let mut values = Vec::new();
    if let Some((v, s)) = current {
        values.push(side_json("v1", v, s));
    }
    let (v, s) = incoming;
    values.push(side_json(&format!("v{}", values.len() + 1), v, s));
    list.push(serde_json::json!({
        "id": contest, "kind": KIND_FIELD, "key": key, "status": "open",
        "opened_by": opened_by, "opened_at": now, "values": values,
    }));
    Ok(Held {
        contest,
        opened: true,
    })
}

// ── judging a person's write ────────────────────────────────────────────────

/// A path a merge patch sets, and the value it sets there.
type Leaf = (Vec<String>, Value);

fn leaves(patch: &Value) -> Vec<Leaf> {
    fn walk(v: &Value, at: &mut Vec<String>, out: &mut Vec<Leaf>) {
        match v {
            Value::Object(o) if !o.is_empty() => {
                for (k, child) in o {
                    at.push(k.clone());
                    walk(child, at, out);
                    at.pop();
                }
            }
            _ if !at.is_empty() => out.push((at.clone(), v.clone())),
            _ => {}
        }
    }
    let mut out = Vec::new();
    walk(patch, &mut Vec::new(), &mut out);
    out
}

fn under(path: &str, field: &str) -> bool {
    path == field || path.starts_with(&format!("{field}."))
}

pub fn get_path<'a>(v: &'a Value, path: &str) -> Option<&'a Value> {
    path.split('.').try_fold(v, |v, k| v.get(k))
}

fn set_leaf(v: &mut Value, path: &[String], leaf: Value) {
    let mut at = v;
    for k in &path[..path.len() - 1] {
        if !at.is_object() {
            *at = Value::Object(Default::default());
        }
        at = at
            .as_object_mut()
            .unwrap()
            .entry(k.clone())
            .or_insert_with(|| Value::Object(Default::default()));
    }
    if !at.is_object() {
        *at = Value::Object(Default::default());
    }
    at.as_object_mut()
        .unwrap()
        .insert(path[path.len() - 1].clone(), leaf);
}

/// Set `value` at dotted `path` in `data` (a picked value written back);
/// `null` removes the key, as a merge patch would.
pub fn set_path(data: &mut Value, path: &str, value: Value) {
    let segs: Vec<String> = path.split('.').map(String::from).collect();
    if value.is_null() {
        let (last, parents) = segs.split_last().expect("a path has a segment");
        let mut at = &mut *data;
        for k in parents {
            match at.get_mut(k) {
                Some(next) => at = next,
                None => return,
            }
        }
        if let Some(o) = at.as_object_mut() {
            o.remove(last);
        }
        return;
    }
    set_leaf(data, &segs, value);
}

/// The leaf groups of a write, judged.
#[derive(Debug, Default)]
pub struct Judged {
    /// The merge patch of what applies.
    pub patch: Value,
    /// The field paths that applied.
    pub applied: Vec<String>,
    /// The field paths held in a contest entry instead of written.
    pub held: Vec<String>,
    /// The field paths that applied over an open entry (a write with no
    /// read-set): their value joined the entry too.
    pub joined: Vec<String>,
    /// Each entry opened or joined, once, in order.
    pub contests: Vec<Held>,
    /// The data's `selection.contested` as it is to be written, when this
    /// write changed it.
    pub selection: Option<Value>,
}

/// Judge a write's leaves against what the document holds (see the module).
///
/// `append_keys` (dotted or not) apply untouched: they add, never replace.
/// A leaf no read-set path covers is judged as a write with no read-set. On a
/// document whose app has no picker (`picker` false), a changed field cannot
/// be held, so the whole write is refused with 409 and the page keeps its
/// words.
#[allow(clippy::too_many_arguments)]
pub fn judge(
    data: &Value,
    patch: &Value,
    append_keys: &[String],
    read: Option<&Map<String, Value>>,
    picker: bool,
    current: &dyn Fn(&str) -> Side,
    incoming: &Side,
    decision: &str,
    now: &str,
) -> HostResult<Judged> {
    judge_with(
        data,
        patch,
        append_keys,
        read,
        picker,
        current,
        incoming,
        decision,
        now,
        false,
    )
}

/// [`judge`], with `hold`: every field the write read and would change is
/// held as a second version, even when nobody changed it since it was read.
/// The write of someone whose edit lock was taken over (multi-user-sync,
/// edit locks): their unsaved words go to the picker beside what the field
/// holds, never written over the new holder's (L3, L5, L10).
#[allow(clippy::too_many_arguments)]
pub fn judge_with(
    data: &Value,
    patch: &Value,
    append_keys: &[String],
    read: Option<&Map<String, Value>>,
    picker: bool,
    current: &dyn Fn(&str) -> Side,
    incoming: &Side,
    decision: &str,
    now: &str,
    hold: bool,
) -> HostResult<Judged> {
    let mut out = Judged {
        patch: Value::Object(Default::default()),
        ..Default::default()
    };
    let mut sel = data.clone();
    let mut changed_sel = false;

    // Leaves grouped by the field they are judged as, in patch order: the
    // longest read-set path at or above the leaf, else the leaf to two
    // levels (as the job path names an unread field).
    let mut groups: Vec<(String, bool, Vec<Leaf>)> = Vec::new();
    for leaf in leaves(patch) {
        let dotted = leaf.0.join(".");
        if append_keys.iter().any(|k| under(&dotted, k)) {
            set_leaf(&mut out.patch, &leaf.0, leaf.1);
            continue;
        }
        let covered = read.and_then(|r| {
            r.keys()
                .filter(|k| under(&dotted, k))
                .max_by_key(|k| k.len())
                .cloned()
        });
        let (key, read_it) = match covered {
            Some(k) => (k, true),
            None => (
                leaf.0.iter().take(2).cloned().collect::<Vec<_>>().join("."),
                false,
            ),
        };
        match groups.iter_mut().find(|(k, _, _)| *k == key) {
            Some((_, _, g)) => g.push(leaf),
            None => groups.push((key, read_it, vec![leaf])),
        }
    }

    for (key, read_it, group) in groups {
        let now_v = get_path(data, &key).cloned().unwrap_or(Value::Null);
        // What the write would leave at `key`: its leaves over what is there
        // (over what it read, when it read it).
        let base = if read_it {
            read.and_then(|r| r.get(&key))
                .cloned()
                .unwrap_or(Value::Null)
        } else {
            now_v.clone()
        };
        let depth = key.split('.').count();
        let mut proposed = base.clone();
        for (path, value) in &group {
            let rest = &path[depth.min(path.len())..];
            if rest.is_empty() {
                super::json_merge(&mut proposed, value);
            } else {
                let mut sub = Value::Object(Default::default());
                set_leaf(&mut sub, rest, value.clone());
                super::json_merge(&mut proposed, &sub);
            }
        }
        let apply = |out: &mut Judged| {
            for (path, value) in &group {
                set_leaf(&mut out.patch, path, value.clone());
            }
        };
        let open = picker.then(|| open_entry_index(&sel, &key)).flatten();

        if !read_it {
            // As before: it applies. An open entry on the field takes the
            // value too, so it never goes stale.
            apply(&mut out);
            out.applied.push(key.clone());
            if open.is_some() && now_v != proposed {
                let held =
                    open_or_join(&mut sel, &key, None, (&proposed, incoming), decision, now)?;
                changed_sel = true;
                out.joined.push(key.clone());
                push_once(&mut out.contests, held);
            }
            continue;
        }
        if now_v == proposed {
            // The document already holds it: nothing to write or hold.
            continue;
        }
        if !hold && open.is_none() && now_v == base {
            apply(&mut out);
            out.applied.push(key);
            continue;
        }
        if !picker {
            return Err(HostError::conflict(format!(
                "{key} changed since you read it; read it again before saving"
            )));
        }
        let cur = current(&key);
        let held = open_or_join(
            &mut sel,
            &key,
            Some((&now_v, &cur)),
            (&proposed, incoming),
            decision,
            now,
        )?;
        changed_sel = true;
        out.held.push(key);
        push_once(&mut out.contests, held);
    }
    if changed_sel {
        out.selection = sel.pointer("/selection/contested").cloned();
    }
    Ok(out)
}

fn push_once(list: &mut Vec<Held>, h: Held) {
    match list.iter_mut().find(|x| x.contest == h.contest) {
        Some(x) => x.opened |= h.opened,
        None => list.push(h),
    }
}

/// What the document held, before a write, at each field it sets (to two
/// levels, as the write's leaves are grouped): the structured `before` a
/// person's patch decision records, so the overwritten words are kept as
/// data and not only in a rationale's free text (baseline B1, A1). A value
/// too large to repeat is recorded as `{omitted: <bytes>}`.
pub fn before_of(data: &Value, patch: &Value, append_keys: &[String]) -> Value {
    let mut out = Map::new();
    for (path, _) in leaves(patch) {
        let dotted = path.join(".");
        if append_keys.iter().any(|k| under(&dotted, k)) {
            continue;
        }
        let key = path.iter().take(2).cloned().collect::<Vec<_>>().join(".");
        if out.contains_key(&key) {
            continue;
        }
        let was = get_path(data, &key).cloned().unwrap_or(Value::Null);
        let size = serde_json::to_string(&was).map_or(0, |s| s.len());
        out.insert(
            key,
            if size > MAX_BEFORE_BYTES {
                serde_json::json!({ "omitted": size })
            } else {
                was
            },
        );
    }
    Value::Object(out)
}

// ── picking one ─────────────────────────────────────────────────────────────

/// What [`choose`] did: the field written, what it held before, and the
/// value picked.
#[derive(Debug, Clone)]
pub struct Chosen {
    pub key: String,
    pub before: Value,
    pub value: Value,
    /// Who wrote the value that was picked.
    pub by: String,
}

/// Pick value `chosen` (its `id`) of the open field entry at index `i`:
/// write it to the entry's `key` and mark the entry resolved with `chosen`,
/// `reason` and `decided_by`. Every value stays in `values` (superseded,
/// never deleted).
pub fn choose(
    data: &mut Value,
    i: usize,
    chosen: &str,
    reason: &str,
    decided_by: &str,
    now: &str,
) -> HostResult<Chosen> {
    let entry = data
        .pointer("/selection/contested")
        .and_then(Value::as_array)
        .and_then(|l| l.get(i))
        .cloned()
        .ok_or_else(|| HostError::internal("the contest moved"))?;
    let ct = entry.get("id").and_then(Value::as_str).unwrap_or_default();
    let key = entry
        .get("key")
        .and_then(Value::as_str)
        .filter(|k| !k.is_empty() && k.split('.').all(|s| !s.is_empty()))
        .ok_or_else(|| HostError::internal(format!("contest {ct} names no field")))?
        .to_string();
    let picked = entry
        .get("values")
        .and_then(Value::as_array)
        .and_then(|vs| {
            vs.iter()
                .find(|v| v.get("id").and_then(Value::as_str) == Some(chosen))
        })
        .cloned()
        .ok_or_else(|| {
            HostError::bad_request(format!("{chosen} is not one of contest {ct}'s values"))
        })?;
    let value = picked.get("value").cloned().unwrap_or(Value::Null);
    let before = get_path(data, &key).cloned().unwrap_or(Value::Null);
    set_path(data, &key, value.clone());
    let e = &mut data["selection"]["contested"][i];
    e["status"] = "resolved".into();
    e["chosen"] = chosen.into();
    e["reason"] = reason.into();
    e["decided_by"] = decided_by.into();
    e["resolved_at"] = now.into();
    Ok(Chosen {
        key,
        before,
        value,
        by: picked
            .get("by")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn side(by: &str) -> Side {
        Side {
            by: by.into(),
            name: person_name(by),
            at: "2026-12-08T10:00:00Z".into(),
            version: Some("v_1".into()),
            ..Default::default()
        }
    }

    fn judge_as(
        data: &Value,
        patch: Value,
        read: Option<Value>,
        picker: bool,
        by: &str,
    ) -> HostResult<Judged> {
        let read = read.map(|r| r.as_object().unwrap().clone());
        let cur = |_: &str| side("human:strat1@wk");
        judge(
            data,
            &patch,
            &[],
            read.as_ref(),
            picker,
            &cur,
            &side(by),
            "d_TEST",
            "2026-12-08T10:01:00Z",
        )
    }

    #[test]
    fn an_account_name_the_shell_gave_wins_over_the_id() {
        let mut names = Names::default();
        names.insert("strat1@wk", "Siobhan Kerr");
        assert_eq!(name_for(&names, "human:strat1@wk"), "Siobhan Kerr");
        assert_eq!(name_for(&names, "human:creative1@wk"), "Creative1");
        assert_eq!(name_for(&names, "draft_brief@1.0"), "Draft Brief agent");
        let ctx = Ctx::new(crate::ctx::Actor::human("strat1@wk").unwrap()).with_names(names);
        assert_eq!(writer(&ctx, "t", "v").name, "Siobhan Kerr");
    }

    #[test]
    fn names_read_as_a_person_says_them() {
        assert_eq!(person_name("human:strat1@wk"), "Strat1");
        assert_eq!(person_name("human:sam.jones@wk"), "Sam Jones");
        assert_eq!(
            person_name("human:0f8fad5b-d9cb-469f-a165-70867728950e"),
            "Someone"
        );
        assert_eq!(person_name("draft_brief@1.0"), "Draft Brief agent");
        assert_eq!(person_name("document"), "An earlier version");
    }

    #[test]
    fn an_unchanged_field_applies_as_before() {
        let data = json!({ "insight": "One" });
        let j = judge_as(
            &data,
            json!({ "insight": "Two" }),
            Some(json!({ "insight": "One" })),
            true,
            "human:creative1@wk",
        )
        .unwrap();
        assert_eq!(j.patch, json!({ "insight": "Two" }));
        assert_eq!(j.applied, vec!["insight"]);
        assert!(j.held.is_empty() && j.selection.is_none());
    }

    #[test]
    fn a_changed_field_is_held_with_both_names() {
        let data = json!({ "insight": "Strat's" });
        let j = judge_as(
            &data,
            json!({ "insight": "Creative's" }),
            Some(json!({ "insight": "Base" })),
            true,
            "human:creative1@wk",
        )
        .unwrap();
        assert_eq!(
            j.patch,
            json!({}),
            "nothing is written over the newer value"
        );
        assert_eq!(j.held, vec!["insight"]);
        let sel = j.selection.unwrap();
        let e = &sel[0];
        assert_eq!(e["kind"], "field");
        assert_eq!(e["key"], "insight");
        assert_eq!(e["status"], "open");
        assert!(e["id"].as_str().unwrap().starts_with("ct_"));
        assert_eq!(e["values"][0]["value"], "Strat's");
        assert_eq!(e["values"][0]["by"], "human:strat1@wk");
        assert_eq!(e["values"][0]["name"], "Strat1");
        assert_eq!(e["values"][1]["value"], "Creative's");
        assert_eq!(e["values"][1]["by"], "human:creative1@wk");
        assert_eq!(e["values"][1]["name"], "Creative1");
        assert_eq!(e["values"][1]["id"], "v2");
    }

    #[test]
    fn a_third_writer_joins_the_same_entry_and_a_repeat_is_not_doubled() {
        let mut data = json!({ "insight": "A" });
        let j = judge_as(
            &data,
            json!({ "insight": "B" }),
            Some(json!({ "insight": "base" })),
            true,
            "human:b@wk",
        )
        .unwrap();
        data["selection"] = json!({ "contested": j.selection.unwrap() });
        let j = judge_as(
            &data,
            json!({ "insight": "C" }),
            Some(json!({ "insight": "base" })),
            true,
            "human:c@wk",
        )
        .unwrap();
        let sel = j.selection.unwrap();
        assert_eq!(sel.as_array().unwrap().len(), 1, "one entry per field");
        let vals: Vec<&str> = sel[0]["values"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v["value"].as_str().unwrap())
            .collect();
        assert_eq!(vals, vec!["A", "B", "C"]);
        data["selection"] = json!({ "contested": sel });
        // The same words again add nothing; a writer's newer words replace their own.
        let j = judge_as(
            &data,
            json!({ "insight": "C" }),
            Some(json!({ "insight": "A" })),
            true,
            "human:c@wk",
        )
        .unwrap();
        assert!(
            j.selection.is_none()
                || j.selection.as_ref().unwrap()[0]["values"]
                    .as_array()
                    .unwrap()
                    .len()
                    == 3
        );
        let j = judge_as(
            &data,
            json!({ "insight": "C2" }),
            Some(json!({ "insight": "A" })),
            true,
            "human:c@wk",
        )
        .unwrap();
        let sel = j.selection.unwrap();
        let vals: Vec<&str> = sel[0]["values"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v["value"].as_str().unwrap())
            .collect();
        assert_eq!(vals, vec!["A", "B", "C2"]);
    }

    #[test]
    fn a_write_matching_the_document_on_an_open_field_joins_rather_than_lands() {
        // H5 with a read-set: the third person read what the document holds now.
        let mut data = json!({ "insight": "A" });
        let j = judge_as(
            &data,
            json!({ "insight": "B" }),
            Some(json!({ "insight": "x" })),
            true,
            "human:b@wk",
        )
        .unwrap();
        data["selection"] = json!({ "contested": j.selection.unwrap() });
        let j = judge_as(
            &data,
            json!({ "insight": "D" }),
            Some(json!({ "insight": "A" })),
            true,
            "human:d@wk",
        )
        .unwrap();
        assert_eq!(j.patch, json!({}));
        assert_eq!(j.held, vec!["insight"]);
        assert_eq!(
            j.selection.unwrap()[0]["values"].as_array().unwrap().len(),
            3
        );
    }

    #[test]
    fn a_write_without_a_read_set_applies_and_keeps_an_open_entry_whole() {
        let mut data = json!({ "insight": "A" });
        let j = judge_as(
            &data,
            json!({ "insight": "B" }),
            Some(json!({ "insight": "x" })),
            true,
            "human:b@wk",
        )
        .unwrap();
        data["selection"] = json!({ "contested": j.selection.unwrap() });
        let j = judge_as(
            &data,
            json!({ "insight": "Old page" }),
            None,
            true,
            "human:d@wk",
        )
        .unwrap();
        assert_eq!(
            j.patch,
            json!({ "insight": "Old page" }),
            "an old page still writes"
        );
        assert_eq!(j.joined, vec!["insight"]);
        let vals = j.selection.unwrap()[0]["values"].clone();
        assert_eq!(vals[2]["value"], "Old page");
        assert_eq!(vals[2]["by"], "human:d@wk");
        // And with no open entry, nothing about it changes.
        let plain = judge_as(
            &json!({ "insight": "A" }),
            json!({ "insight": "B" }),
            None,
            true,
            "human:d@wk",
        )
        .unwrap();
        assert!(plain.selection.is_none() && plain.joined.is_empty());
    }

    #[test]
    fn an_app_without_the_picker_refuses_a_stale_write_whole() {
        let data = json!({ "insight": "A" });
        let e = judge_as(
            &data,
            json!({ "insight": "B" }),
            Some(json!({ "insight": "x" })),
            false,
            "human:b@wk",
        )
        .unwrap_err();
        assert_eq!(e.status, 409);
    }

    #[test]
    fn a_held_write_is_a_second_version_even_over_an_unchanged_field() {
        // The previous holder's unsaved words after a take-over: the field still
        // holds what they read, and still nothing is written over it.
        let data = json!({ "insight": "Base" });
        let read = json!({ "insight": "Base" }).as_object().unwrap().clone();
        let cur = |_: &str| side("human:strat1@wk");
        let j = judge_with(
            &data,
            &json!({ "insight": "Creative's unsaved" }),
            &[],
            Some(&read),
            true,
            &cur,
            &side("human:creative1@wk"),
            "d_T",
            "t",
            true,
        )
        .unwrap();
        assert_eq!(j.patch, json!({}), "nothing written");
        assert_eq!(j.held, vec!["insight"]);
        let e = &j.selection.unwrap()[0];
        assert_eq!(e["values"][0]["value"], "Base");
        assert_eq!(e["values"][1]["value"], "Creative's unsaved");
        assert_eq!(e["values"][1]["by"], "human:creative1@wk");
        // Words that are what the field holds add nothing (L6: nothing to keep).
        let same = judge_with(
            &data,
            &json!({ "insight": "Base" }),
            &[],
            Some(&read),
            true,
            &cur,
            &side("human:creative1@wk"),
            "d_T",
            "t",
            true,
        )
        .unwrap();
        assert!(same.held.is_empty() && same.selection.is_none());
    }

    #[test]
    fn appends_are_not_judged() {
        let data = json!({ "dismissed_proposals": ["d_1"] });
        let read = json!({ "dismissed_proposals": [] })
            .as_object()
            .unwrap()
            .clone();
        let cur = |_: &str| side("document");
        let j = judge(
            &data,
            &json!({ "dismissed_proposals": ["d_2"] }),
            &["dismissed_proposals".into()],
            Some(&read),
            true,
            &cur,
            &side("human:a@wk"),
            "d_T",
            "t",
        )
        .unwrap();
        assert_eq!(j.patch, json!({ "dismissed_proposals": ["d_2"] }));
        assert!(j.held.is_empty());
    }

    #[test]
    fn picking_writes_the_value_and_keeps_the_other() {
        let mut data = json!({ "insight": "A" });
        let j = judge_as(
            &data,
            json!({ "insight": "B" }),
            Some(json!({ "insight": "x" })),
            true,
            "human:b@wk",
        )
        .unwrap();
        data["selection"] = json!({ "contested": j.selection.unwrap() });
        let c = choose(&mut data, 0, "v2", "B says it better", "d_R", "now").unwrap();
        assert_eq!(c.key, "insight");
        assert_eq!(c.before, "A");
        assert_eq!(data["insight"], "B");
        let e = &data["selection"]["contested"][0];
        assert_eq!(e["status"], "resolved");
        assert_eq!(e["chosen"], "v2");
        assert_eq!(e["decided_by"], "d_R");
        assert_eq!(e["values"][0]["value"], "A", "the other stays on record");
        assert!(choose(&mut data, 0, "v9", "x", "d_S", "now").is_err());
    }

    #[test]
    fn before_names_each_field_a_write_sets() {
        let data = json!({ "insight": "was", "field_styles": { "insight": { "font": "a" } } });
        let b = before_of(
            &data,
            &json!({ "insight": "now", "field_styles": { "insight": { "font": "b" } }, "new": 1 }),
            &[],
        );
        assert_eq!(
            b,
            json!({ "insight": "was", "field_styles.insight": { "font": "a" }, "new": null })
        );
    }
}
