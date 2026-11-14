// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Everything that leaves for Napkin's middleware is built here, by name, from what the document allows.
//!
//! The rule (owner): Confidential means Napkin's own systems never take the part in; the agency and the client see
//! everything. Subtracting from a copy of the document leaks whenever the host makes a new copy of a value under a new
//! address (an edit's old words, a projection, a quote, a fact under a new id). So nothing is copied and scrubbed:
//! each outgoing key is read by name from a [`SafeDoc`], and a thing nobody named is not sent.
//!
//! * [`SafeDoc`] holds the document's marks ([`Marks`]) and what they close ([`Closed`]: facts, findings, sources,
//!   materials and files, to a fixed point, so a copy, a quote or a finding built on a closed fact is closed too).
//! * [`context`] is the one allow-listed context an agent reads: [`CONTEXT_KEYS`], [`AGENT_SPECS`] for the data,
//!   [`DECISION_ALLOW`] for the chain.
//! * [`Outgoing`] is the only value `proxy_call` accepts, and only this module can make one. What an app adds to its
//!   request goes through [`TASK_SLOTS`]: a key not listed is dropped and counted.
//!
//! No cost or budget key is ever sent (`run_cost`, `set_budget` and any decision kind not on [`DECISION_ALLOW`] are out
//! by default).
//!
//! ```compile_fail
//! // An `Outgoing` cannot be built outside this module: its field is private.
//! let _ = napkin_host::outgoing::Outgoing { body: serde_json::json!({}) };
//! ```

use std::collections::BTreeSet;

use clan_sdk::{ClanBuilder, ClanFile};
use serde_json::{json, Map, Value};
use unicode_normalization::UnicodeNormalization;

use crate::confidential::Marks;
use crate::document::Document;
use crate::error::{HostError, HostResult};
use crate::ops::members::{self, FACTS, FINDINGS, SOURCES};
use crate::ops::read;

/// The keys of the context an agent is sent. Anything not named is not sent.
pub const CONTEXT_KEYS: &[&str] = &[
    "document_type",
    "app",
    "schema",
    "data",
    "decision_chain",
    "context",
    "lineage",
    "id",
    "revision",
    "version",
    "facts",
    "findings",
    "sources",
    "edits",
    "pipeline",
    "upstream_ask",
    "workspace_client",
    "upstream_payload",
    "upstream_skipped",
    "withheld",
];

/// Data keys that are never copied, whatever an app's schema says: the host's own copies of members and ancestors,
/// the lock, the signers, the hand-offs, the budget, and the list of what is marked.
pub const NEVER_DATA: &[&str] = &[
    "projection",
    "upstream",
    "locked",
    "locked_fields",
    "signers",
    "handoffs",
    "budget_hours",
    "confidential_fields",
];

/// The data keys an app's agents may be sent, by app id (the top-level properties of each template's schema). An
/// app with no row falls back to its own schema's top-level properties, minus [`NEVER_DATA`].
pub const AGENT_SPECS: &[(&str, &[&str])] = &[
    (
        "ie.napkin.brief-maker",
        &[
            "audience",
            "background",
            "barrier",
            "brief_input",
            "brief_style",
            "budget_and_scope",
            "capture",
            "client",
            "competitor_context",
            "desired_response",
            "insight",
            "job",
            "mandatories",
            "materials",
            "measurement",
            "media_roles",
            "objection",
            "objectives",
            "open_questions",
            "passages",
            "project_name",
            "reasons_to_believe",
            "reference_assets",
            "review",
            "single_minded_proposition",
            "tone_and_world",
            "famous",
        ],
    ),
    (
        "ie.napkin.campaign-research",
        &[
            "asks",
            "campaign",
            "intake",
            "materials",
            "report",
            "selection",
        ],
    ),
    (
        "ie.napkin.deck-maker",
        &[
            "change_requests",
            "deck",
            "evidence",
            "exports",
            "inputs",
            "intake",
            "report",
            "research_request",
            "run",
            "validation",
        ],
    ),
    (
        "ie.napkin.film",
        &[
            "approvals",
            "assets",
            "audio",
            "blocking",
            "brand",
            "brief",
            "concepts",
            "containers",
            "delivery_profiles",
            "exports",
            "formats",
            "jobs",
            "project",
            "reviews",
            "script",
            "selected_concept",
            "shots",
            "stage",
            "stale",
            "takes",
            "timeline",
        ],
    ),
    (
        "ie.napkin.idea-room",
        &["ai_open", "cards", "chosen", "routes", "routes_out"],
    ),
    (
        "ie.napkin.script-editor",
        &[
            "cast",
            "checks",
            "film",
            "format",
            "proposition",
            "script",
            "slot_s",
        ],
    ),
    (
        "ie.napkin.visual-brief",
        &[
            "must_show",
            "never_show",
            "proposition",
            "reference_frames",
            "territory",
            "tone",
        ],
    ),
];

/// What an agent reads of a fact, a finding and a source. Default deny: a key not here is not sent.
const FACT_FIELDS: &[&str] = &[
    "id",
    "layer",
    "entity",
    "key",
    "market",
    "value",
    "unit",
    "as_of",
    "confidence",
    "licence",
    "method",
    "retrieved_at",
    "sources",
    "version",
    "status",
    "pin_reason",
    "replaced_by",
    "review",
    "superseded_by",
    "supersedes",
    "excluded",
    "stale",
    "origin",
    "decision",
    "pinned_at",
    "scope",
    "quotes",
];
const FINDING_FIELDS: &[&str] = &[
    "id",
    "statement",
    "status",
    "confidence",
    "cites",
    "lens",
    "review",
    "superseded_by",
    "recheck",
    "reason",
    "derived_by",
    "scope",
];

const DECISION_COMMON: &[&str] = &[
    "id",
    "kind",
    "agent",
    "actor",
    "handler",
    "backend",
    "version",
    "action",
    "targets",
    "cites",
    "superseded_by",
    "timestamp",
    "rationale",
    "fields_changed",
];

/// The decision kinds an agent is sent, and the fields each adds to [`DECISION_COMMON`]. A kind not listed (a cost, a
/// budget, a kind added tomorrow) is not sent at all. `before`, `reasoning` and every other key are never sent.
pub const DECISION_ALLOW: &[(&str, &[&str])] = &[
    ("edit", &[]),
    ("contest", &[]),
    ("resolve", &[]),
    (
        "verdict",
        &[
            "polarity",
            "reason_code",
            "taxonomy_version",
            "reviewer_role",
        ],
    ),
    ("classify", &["licence"]),
    ("pin", &[]),
    ("finding", &[]),
    ("verify", &[]),
    ("approve", &[]),
    ("lease", &[]),
    ("backref", &[]),
    ("client_review", &["channel"]),
    ("unlock", &[]),
    ("sign", &[]),
];

/// A closed entry keeps its ids and none of its words.
const DECISION_CLOSED: &[&str] = &[
    "id",
    "kind",
    "agent",
    "actor",
    "targets",
    "superseded_by",
    "timestamp",
    "licence",
];

// ── what the marks close ────────────────────────────────────────────────────────────────────────────────────────────

/// One file's key: percent-decoded to a fixed point (three passes), NFC, slashes forward, `./` and `human/assets/` off,
/// the base name, lower case. Every comparison of a file name goes through this.
pub fn asset_key(name: &str) -> String {
    let mut s: String = name.chars().filter(|c| *c != '\0').collect();
    for _ in 0..8 {
        let d = percent_decode(&s);
        if d == s {
            break;
        }
        s = d;
    }
    let s: String = s.nfc().collect::<String>().replace('\\', "/");
    // a query or a fragment is not part of a name; the base name drops `./`, `..` and `human/assets/` (and `.extracted/`)
    let s = s.split(['?', '#']).next().unwrap_or("");
    let base = s.rsplit('/').next().unwrap_or(s);
    // a plus is a space in a URL, and every kind of space is one space
    let base: String = base
        .replace('+', " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    base.to_lowercase()
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() + 0 {
            if let Some(v) = s
                .get(i + 1..i + 3)
                .and_then(|h| u8::from_str_radix(h, 16).ok())
            {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn norm_value(v: &Value) -> String {
    let t = match v {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    };
    t.nfc()
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// Everything the marks close, computed once per request to a fixed point.
#[derive(Debug, Default, Clone)]
pub struct Closed {
    pub facts: BTreeSet<String>,
    pub findings: BTreeSet<String>,
    pub sources: BTreeSet<String>,
    pub materials: BTreeSet<String>,
    /// File keys ([`asset_key`]) and sha256 of the files of closed materials.
    pub assets: BTreeSet<String>,
}

fn rows(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or(&[])
}
fn id_of(v: &Value) -> Option<&str> {
    v.get("id").and_then(Value::as_str)
}
/// A source cited by a fact: a bare id or `{id}`.
fn cited(v: &Value) -> Option<&str> {
    v.as_str().or_else(|| id_of(v))
}

impl Closed {
    fn of(
        clan: &ClanFile,
        marks: &Marks,
        facts: &Value,
        findings: &Value,
        sources: &Value,
    ) -> Closed {
        let mut c = Closed::default();
        for (set, list, base) in [
            (&mut c.facts, facts, "facts"),
            (&mut c.findings, findings, "findings"),
            (&mut c.sources, sources, "sources"),
        ] {
            for r in rows(list) {
                if let Some(id) = id_of(r) {
                    if marks.covers(&format!("{base}[{id}]")) {
                        set.insert(id.to_string());
                    }
                }
            }
        }
        for (id, names) in marks.closed_materials() {
            c.materials.insert(id);
            for n in names {
                c.assets.insert(asset_key(&n));
                c.assets.insert(format!("{}.txt", asset_key(&n)));
                if let Ok(bytes) = clan.read_entry(&format!("human/assets/{n}")) {
                    c.assets.insert(clan_sdk::hash::sha256_prefixed(&bytes));
                }
            }
        }
        loop {
            let before = (c.facts.len(), c.findings.len(), c.sources.len());
            // a copy of a closed fact under a new id
            let closed_keys: BTreeSet<(String, String, String, String, String)> = rows(facts)
                .iter()
                .filter(|f| id_of(f).is_some_and(|i| c.facts.contains(i)))
                .map(identity)
                .collect();
            for f in rows(facts) {
                if let Some(id) = id_of(f) {
                    if closed_keys.contains(&identity(f)) {
                        c.facts.insert(id.to_string());
                    }
                }
            }
            // the other end of a `replaced_by`: the fact that replaced a closed one, and the one a closed one replaced
            let replaced: Vec<(String, String)> = rows(facts)
                .iter()
                .filter_map(|f| {
                    Some((
                        id_of(f)?.to_string(),
                        cited(f.get("replaced_by")?)?.to_string(),
                    ))
                })
                .collect();
            for (old, new) in &replaced {
                if c.facts.contains(old) {
                    c.facts.insert(new.clone());
                }
                if c.facts.contains(new) {
                    c.facts.insert(old.clone());
                }
            }
            // a fact left with no open source is closed
            for f in rows(facts) {
                let cites: Vec<&str> = f
                    .get("sources")
                    .map(|s| rows(s).iter().filter_map(cited).collect())
                    .unwrap_or_default();
                if !cites.is_empty() && cites.iter().all(|s| c.sources.contains(*s)) {
                    if let Some(id) = id_of(f) {
                        c.facts.insert(id.to_string());
                    }
                }
            }
            // a finding that cites a closed fact is closed (a data field is not closed by citation)
            for f in rows(findings) {
                let cites = f
                    .get("cites")
                    .map(|s| rows(s).iter().filter_map(cited).collect::<Vec<_>>())
                    .unwrap_or_default();
                if cites
                    .iter()
                    .any(|x| c.facts.contains(*x) || c.findings.contains(*x))
                {
                    if let Some(id) = id_of(f) {
                        c.findings.insert(id.to_string());
                    }
                }
            }
            if before == (c.facts.len(), c.findings.len(), c.sources.len()) {
                break;
            }
        }
        c
    }

    /// Whether an address or a bare id names something closed (`facts[f1]`, `f1`, `<doc>#findings[fi_1]`).
    pub fn names(&self, address: &str) -> bool {
        let mut ids: Vec<&str> = Vec::new();
        let mut rest = address;
        while let Some(i) = rest.find('[') {
            let tail = &rest[i + 1..];
            let end = tail.find(']').unwrap_or(tail.len());
            ids.push(&tail[..end]);
            rest = &tail[end..];
        }
        if ids.is_empty() {
            ids.push(address.rsplit('#').next().unwrap_or(address));
        }
        ids.iter().any(|i| {
            self.facts.contains(*i)
                || self.findings.contains(*i)
                || self.sources.contains(*i)
                || self.materials.contains(*i)
        })
    }
}

fn identity(f: &Value) -> (String, String, String, String, String) {
    let s = |k: &str| f.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    (
        s("layer"),
        s("entity"),
        s("key"),
        s("market"),
        f.get("value").map(norm_value).unwrap_or_default(),
    )
}

// ── the safe document ───────────────────────────────────────────────────────────────────────────────────────────────

/// A document as an outgoing request may read it: the marks, and what they close.
pub struct SafeDoc<'a> {
    clan: &'a ClanFile,
    doc: Option<&'a Document>,
    marks: Marks,
    closed: Closed,
    facts: Value,
    findings: Value,
    sources: Value,
}

impl<'a> SafeDoc<'a> {
    pub fn of(doc: &'a Document) -> SafeDoc<'a> {
        Self::build(doc.clan(), Some(doc))
    }

    /// For a reader that holds only the archive (the search index).
    pub fn of_clan(clan: &'a ClanFile) -> SafeDoc<'a> {
        Self::build(clan, None)
    }

    fn build(clan: &'a ClanFile, doc: Option<&'a Document>) -> SafeDoc<'a> {
        let marks = Marks::of_clan(clan);
        let facts = members::list_for_agent(clan, FACTS);
        let findings = members::list_for_agent(clan, FINDINGS);
        let sources = members::list_for_agent(clan, SOURCES);
        let closed = Closed::of(clan, &marks, &facts, &findings, &sources);
        SafeDoc {
            clan,
            doc,
            marks,
            closed,
            facts,
            findings,
            sources,
        }
    }

    /// The one test, on an address.
    pub fn is_confidential(&self, address: &str) -> bool {
        if let Some(name) = address.strip_prefix("human/assets/") {
            return self.closed.assets.contains(&asset_key(name));
        }
        self.marks.covers(address) || self.closed.names(address)
    }

    /// A value of this document with its confidential parts left out, by address (`base` is its address in the data).
    pub fn scrub(&self, value: &Value, base: &str) -> (Value, usize) {
        self.marks.scrub(value, base)
    }

    /// The same for a carried ancestor's frozen copy (`data.upstream.<id>`), by that ancestor's own marks.
    pub fn scrub_carried(&self, id: &str, copy: &Value, value: &Value) -> (Value, usize) {
        Marks::carried(self.clan, id, copy).scrub(value, "")
    }

    pub fn closed(&self) -> &Closed {
        &self.closed
    }

    pub fn marks(&self) -> &Marks {
        &self.marks
    }

    fn json(&self, path: &str) -> Value {
        self.clan
            .read_entry(path)
            .ok()
            .and_then(|b| serde_yaml::from_slice::<Value>(&b).ok())
            .unwrap_or(Value::Null)
    }

    fn allowed_data_keys(&self) -> Vec<String> {
        let app = self
            .clan
            .manifest()
            .app
            .as_ref()
            .map(|a| a.app_id.as_str())
            .unwrap_or("");
        if let Some((_, keys)) = AGENT_SPECS.iter().find(|(a, _)| *a == app) {
            return keys.iter().map(|k| k.to_string()).collect();
        }
        self.clan
            .read_entry("agent/output-schema.json")
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .and_then(|s| {
                s.get("properties")
                    .and_then(Value::as_object)
                    .map(|o| o.keys().cloned().collect())
            })
            .unwrap_or_default()
    }

    /// `data`: the keys the app's agents may read, each walked by address, with the three host-built blocks.
    fn data(&self) -> Value {
        let raw = self.json("shared/data.yaml");
        let mut out = Map::new();
        for k in self.allowed_data_keys() {
            if NEVER_DATA.contains(&k.as_str()) {
                continue;
            }
            let Some(v) = raw.get(&k) else { continue };
            if k == "materials" {
                out.insert(k, self.materials(v));
                continue;
            }
            if self.marks.covers(&k) {
                continue;
            }
            out.insert(k.clone(), self.strip_closed(self.marks.scrub(v, &k).0));
        }
        // the projection is rebuilt from the safe member lists, never copied
        if let Some(p) = raw.get("projection").filter(|p| p.is_object()) {
            out.insert("projection".into(), self.projection(p));
        }
        if let Some(up) = raw.get("upstream").filter(|u| u.is_object()) {
            out.insert("upstream".into(), read::upstream_index(self.clan, up));
        }
        Value::Object(out)
    }

    /// A record that names a closed thing is dropped from the data wherever it sits (a contested value by its `fact_id`,
    /// a capture item by its `material_id`), and a closed source is not cited or quoted anywhere.
    fn strip_closed(&self, v: Value) -> Value {
        match v {
            Value::Array(a) => Value::Array(
                a.into_iter()
                    .filter(|x| !self.names_closed(x))
                    .map(|x| self.strip_closed(x))
                    .collect(),
            ),
            Value::Object(o) => Value::Object(
                o.into_iter()
                    .filter(|(_, x)| !self.names_closed(x))
                    .map(|(k, x)| {
                        let x = match (k.as_str(), x) {
                            ("quotes", Value::Object(q)) => Value::Object(
                                q.into_iter()
                                    .filter(|(s, _)| !self.closed.sources.contains(s))
                                    .collect(),
                            ),
                            ("sources", Value::Array(a)) => Value::Array(
                                a.into_iter()
                                    .filter(|x| {
                                        cited(x).is_none_or(|i| !self.closed.sources.contains(i))
                                    })
                                    .collect(),
                            ),
                            (_, x) => x,
                        };
                        (k, self.strip_closed(x))
                    })
                    .collect(),
            ),
            other => other,
        }
    }

    fn names_closed(&self, v: &Value) -> bool {
        let Some(o) = v.as_object() else { return false };
        let named = |k: &str, set: &BTreeSet<String>| {
            o.get(k)
                .and_then(Value::as_str)
                .is_some_and(|i| set.contains(i))
        };
        named("material_id", &self.closed.materials)
            || named("fact_id", &self.closed.facts)
            || named("finding_id", &self.closed.findings)
            || named("source_id", &self.closed.sources)
    }

    /// A material is sent by id with its kind, hash and media type; its name, file and text only when it is open.
    fn materials(&self, v: &Value) -> Value {
        let mut out = Map::new();
        for (id, m) in v.as_object().into_iter().flatten() {
            let closed = self.closed.materials.contains(id);
            let mut row = Map::new();
            for k in ["kind", "sha256", "media_type", "licence"] {
                if let Some(x) = m.get(k) {
                    row.insert(k.into(), x.clone());
                }
            }
            if !closed {
                for k in [
                    "name", "file", "text", "asset", "filename", "tier", "added_at", "status", "id",
                ] {
                    if let Some(x) = m.get(k) {
                        row.insert(k.into(), x.clone());
                    }
                }
            }
            out.insert(id.clone(), Value::Object(row));
        }
        Value::Object(out)
    }

    fn projection(&self, stored: &Value) -> Value {
        let to_y = |v: &Value| -> Vec<serde_yaml::Value> {
            rows(v)
                .iter()
                .filter_map(|r| serde_yaml::to_value(r).ok())
                .collect()
        };
        let (f, fi, s) = (self.facts_out(), self.findings_out(), self.sources_out());
        let (fy, fiy, sy) = (to_y(&f), to_y(&fi), to_y(&s));
        let mut p = members::projection(
            &fy,
            &[],
            &fiy,
            &[],
            members::projects_sources(self.clan).then_some((sy.as_slice(), &[][..])),
            "",
        );
        // the middleware reads the stored hashes (middleware-api 8.5)
        if let Some(b) = stored.get("built_from") {
            p["built_from"] = b.clone();
        }
        p
    }

    fn open_fact_text(&self, f: &Value) -> Option<Value> {
        let id = id_of(f)?;
        if self.closed.facts.contains(id) || self.marks.covers(&format!("facts[{id}]")) {
            return None;
        }
        let mut o = Map::new();
        for k in FACT_FIELDS {
            if let Some(v) = f.get(*k).filter(|v| !v.is_null()) {
                o.insert((*k).into(), v.clone());
            }
        }
        // a closed source is not cited and not quoted; the value stays (one open source is enough to keep it)
        if let Some(s) = o.get_mut("sources").and_then(Value::as_array_mut) {
            s.retain(|x| cited(x).is_none_or(|i| !self.closed.sources.contains(i)));
        }
        if let Some(q) = o.get_mut("quotes").and_then(Value::as_object_mut) {
            q.retain(|k, _| !self.closed.sources.contains(k));
        }
        Some(Value::Object(o))
    }

    fn facts_out(&self) -> Value {
        Value::Array(
            rows(&self.facts)
                .iter()
                .filter_map(|f| self.open_fact_text(f))
                .collect(),
        )
    }

    fn findings_out(&self) -> Value {
        Value::Array(
            rows(&self.findings)
                .iter()
                .filter(|f| {
                    id_of(f).is_some_and(|i| {
                        !self.closed.findings.contains(i)
                            && !self.marks.covers(&format!("findings[{i}]"))
                    })
                })
                .map(|f| {
                    let mut o = Map::new();
                    for k in FINDING_FIELDS {
                        if let Some(v) = f.get(*k).filter(|v| !v.is_null()) {
                            o.insert((*k).into(), v.clone());
                        }
                    }
                    Value::Object(o)
                })
                .collect(),
        )
    }

    fn sources_out(&self) -> Value {
        Value::Array(
            rows(&self.sources)
                .iter()
                .filter(|s| {
                    id_of(s).is_some_and(|i| {
                        !self.closed.sources.contains(i)
                            && !self.marks.covers(&format!("sources[{i}]"))
                    })
                })
                .map(|s| {
                    let mut o = Map::new();
                    for k in members::SOURCE_FIELDS.iter().chain(&["id"]) {
                        if let Some(v) = s.get(*k).filter(|v| !v.is_null()) {
                            o.insert((*k).into(), v.clone());
                        }
                    }
                    Value::Object(o)
                })
                .collect(),
        )
    }

    fn edits(&self) -> Value {
        let mut out = Map::new();
        for e in members::read_list(self.clan, members::EDITS).unwrap_or_default() {
            if let (Some(k), Some(h)) = (
                members::entry_key(&e),
                e.get("html").and_then(|v| v.as_str()),
            ) {
                if !self.marks.touches(k) {
                    out.insert(k.to_string(), Value::String(h.to_string()));
                }
            }
        }
        Value::Object(out)
    }

    fn touched(&self, d: &Value) -> Vec<String> {
        let mut t: Vec<String> = Vec::new();
        for k in ["targets", "fields_changed", "cites"] {
            t.extend(
                d.get(k)
                    .map(|a| {
                        rows(a)
                            .iter()
                            .filter_map(Value::as_str)
                            .map(String::from)
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default(),
            );
        }
        if let Some(b) = d.get("before").and_then(Value::as_object) {
            t.extend(b.keys().cloned());
        }
        t
    }

    /// The chain as an agent reads it: only allow-listed kinds, only the fields each lists; an entry that touches a
    /// mark, a closed id or a closed copy keeps its ids and none of its words.
    fn chain(&self) -> Value {
        let chain = self.json("agent/decision-chain.yaml");
        let mut out = Vec::new();
        for d in chain.get("decisions").map(rows).unwrap_or_default() {
            let kind = d.get("kind").and_then(Value::as_str).unwrap_or("edit");
            let Some((_, extra)) = DECISION_ALLOW.iter().find(|(k, _)| *k == kind) else {
                continue;
            };
            let closed = self
                .touched(d)
                .iter()
                .any(|a| self.marks.touches(a) || self.closed.names(a));
            let fields: Vec<&str> = if closed {
                DECISION_CLOSED.to_vec()
            } else {
                DECISION_COMMON
                    .iter()
                    .chain(extra.iter())
                    .copied()
                    .collect()
            };
            let mut o = Map::new();
            for f in fields {
                if let Some(v) = d.get(f).filter(|v| !v.is_null()) {
                    o.insert(f.into(), v.clone());
                }
            }
            // the chain is read back by the extract printers, which need these three
            for k in ["rationale", "agent", "action"] {
                o.entry(k).or_insert_with(|| Value::String(String::new()));
            }
            if closed {
                o.insert("rationale".into(), Value::String(String::new()));
            }
            out.push(Value::Object(o));
        }
        json!({ "decisions": out })
    }

    /// A `ClanFile` assembled from the safe rows only, for the extract printers and `upstream_ask`.
    fn as_clan(&self) -> Option<ClanFile> {
        let (data, _, _) =
            crate::confidential::scrubbed_data(self.clan, &self.json("shared/data.yaml"));
        let y = |v: &Value| serde_yaml::to_string(v).ok().map(String::into_bytes);
        let mut b = ClanBuilder::new(self.clan.manifest().clone());
        for (path, bytes) in self.clan.read_all_entries().ok()? {
            let ours = [
                "shared/data.yaml",
                members::FACTS_PATH,
                members::FINDINGS_PATH,
                members::SOURCES_PATH,
                "agent/decision-chain.yaml",
                "agent/context.md",
                members::EDITS_PATH,
            ];
            let by_role = self.clan.manifest().files.iter().any(|f| {
                f.path == path
                    && [
                        members::FACTS_ROLE,
                        members::FINDINGS_ROLE,
                        members::SOURCES_ROLE,
                    ]
                    .contains(&f.role.as_str())
            });
            if path == clan_sdk::MANIFEST_PATH
                || ours.contains(&path.as_str())
                || by_role
                || path.starts_with("human/")
            {
                continue;
            }
            b.add_entry(path, bytes);
        }
        b.add_entry("shared/data.yaml", y(&data)?);
        for (m, v) in [
            (FACTS, self.facts_out()),
            (FINDINGS, self.findings_out()),
            (SOURCES, self.sources_out()),
        ] {
            if self.clan.has_entry(m.path) {
                let mut doc = members::read_doc(self.clan, m).ok()?;
                doc.insert(m.key.into(), serde_yaml::to_value(&v).ok()?);
                b.add_entry(m.path, serde_yaml::to_string(&doc).ok()?.into_bytes());
            }
        }
        // the chain, as read by `DecisionChain`: the safe form with the required `rationale`
        let chain = self.chain();
        b.add_entry(
            "agent/decision-chain.yaml",
            serde_yaml::to_string(&chain).ok()?.into_bytes(),
        );
        ClanFile::from_bytes(b.build().ok()?).ok()
    }

    /// What was left out, as addresses and ids and never as words.
    fn withheld(&self) -> Value {
        let mut a = self.marks.marked_addresses();
        for (set, base) in [
            (&self.closed.facts, "facts"),
            (&self.closed.findings, "findings"),
            (&self.closed.sources, "sources"),
            (&self.closed.materials, "materials"),
        ] {
            a.extend(set.iter().map(|i| format!("{base}[{i}]")));
        }
        a.sort();
        a.dedup();
        json!({ "count": a.len(), "addresses": a })
    }

    fn any_mark(&self) -> bool {
        !self.marks.marked_addresses().is_empty()
            || !(self.closed.facts.is_empty()
                && self.closed.findings.is_empty()
                && self.closed.sources.is_empty()
                && self.closed.materials.is_empty())
    }
}

/// The context an agent is sent for `doc`: read by name from a [`SafeDoc`], nothing else.
pub fn context(doc: &Document) -> Value {
    context_of(&SafeDoc::of(doc))
}

pub fn context_of(s: &SafeDoc) -> Value {
    let clan = s.clan;
    let m = clan.manifest();
    let schema: Value = clan
        .read_entry("agent/output-schema.json")
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or(Value::Null);
    let pipeline = s.json("app/pipeline.yaml");
    let version = s
        .doc
        .map(|d| d.version().as_str().to_string())
        .unwrap_or_default();
    let mut c = json!({
        "document_type": m.document_type,
        "app": m.app.as_ref().map(|a| json!({ "name": a.name, "app_id": a.app_id, "version": a.version })),
        "schema": schema,
        "data": s.data(),
        "decision_chain": s.chain(),
        // free text written beside the document cannot be decided by address: with any mark it stays home
        "context": if s.any_mark() { String::new() } else { clan.read_entry_string("agent/context.md").unwrap_or_default() },
        "lineage": m.lineage.as_ref().map(|l| json!({ "parent_id": l.parent_id, "delta": l.delta })),
        "id": clan.document_id(),
        "revision": m.id,
        "version": version,
        "facts": s.facts_out(),
        "findings": s.findings_out(),
        "sources": s.sources_out(),
        "edits": s.edits(),
        "pipeline": pipeline,
        "withheld": s.withheld(),
    });
    if let Some(cl) = m.client.as_ref() {
        c["workspace_client"] = json!({ "id": cl.id, "name": cl.name });
    }
    if let Some(safe) = s.as_clan() {
        if let Some(ask) = read::upstream_ask(&safe, &c["pipeline"]) {
            c["upstream_ask"] = ask;
        }
        if s.doc
            .is_some_and(|d| read::runs_brief_tasks(d, &c["pipeline"]))
        {
            if let Some(up) = clan_sdk::extract::upstream(&safe, &read::account_people()) {
                c["upstream_payload"] = up.payload;
                if !up.skipped.is_empty() {
                    c["upstream_skipped"] = up
                        .skipped
                        .iter()
                        .map(|x| json!({ "what": x.what, "why": x.why }))
                        .collect();
                }
            }
        }
    } else {
        // the safe copy could not be made: nothing of the carried parts is sent
        c["upstream_skipped"] =
            json!([{ "what": "the carried parts", "why": "they could not be read safely" }]);
    }
    debug_assert!(c
        .as_object()
        .is_some_and(|o| o.keys().all(|k| CONTEXT_KEYS.contains(&k.as_str()))));
    c
}

// ── what an app may add ─────────────────────────────────────────────────────────────────────────────────────────────

/// A typed slot in an app's request. A key with no slot is dropped.
#[derive(Clone, Copy, Debug)]
pub enum Slot {
    /// An id (job, question, option, verdict, fact, finding): a pattern; refused with 422 when it names a closed part.
    Id,
    Bool,
    /// A short word or a list of them (a lens, a market, `redo`).
    Words,
    /// A schema field key; refused (422) when it touches a mark.
    FieldKey,
    /// Words a person typed in this request, capped in characters; the net runs over them.
    PersonText(usize),
    /// `{ question id: text | null }`, each text a `PersonText`.
    Answers,
    /// Files by name and hash; text, images and documents are filled by the host from the asset.
    Attachments,
}

use Slot::*;

/// One row per task of middleware-api section 1, and the tasks the host itself gates.
pub const TASK_SLOTS: &[(&str, &[(&str, Slot)])] = &[
    (
        "extract_ask",
        &[("prompt", PersonText(8000)), ("attachments", Attachments)],
    ),
    ("research_lens", &[("lenses", Words), ("markets", Words)]),
    ("synthesise_findings", &[("lenses", Words), ("redo", Words)]),
    (
        "start_campaign",
        &[("prompt", PersonText(8000)), ("attachments", Attachments)],
    ),
    (
        "answer_question",
        &[
            ("job_id", Id),
            ("question_id", Id),
            ("questions_id", Id),
            ("option_id", Id),
            ("text", PersonText(4000)),
            ("skip", Bool),
            ("answers", Answers),
        ],
    ),
    ("compose_report", &[]),
    (
        "draft_brief",
        &[
            ("prompt", PersonText(8000)),
            ("attachments", Attachments),
            ("intake", Bool),
            ("redraft", Bool),
        ],
    ),
    (
        "regenerate_field",
        &[("field", FieldKey), ("guidance", PersonText(2000))],
    ),
    (
        "fix_parts",
        &[("verdict", Id), ("guidance", PersonText(2000))],
    ),
    (
        "ask_research",
        &[
            ("question", PersonText(1000)),
            ("lens", Words),
            ("about", Id),
            ("attachments", Attachments),
        ],
    ),
    ("job_status", &[("job_id", Id)]),
    ("cancel_job", &[("job_id", Id)]),
    // the idea room's and the script editor's model tasks (features/idea-room.clan, features/script-editor.clan)
    (
        "ban_default",
        &[("text", PersonText(4000)), ("card", Id), ("route", Id)],
    ),
    (
        "swap_test",
        &[("text", PersonText(4000)), ("card", Id), ("route", Id)],
    ),
    (
        "fame_test",
        &[("text", PersonText(4000)), ("card", Id), ("route", Id)],
    ),
    ("rewrite_line", &[("text", PersonText(4000)), ("beat", Id)]),
    (
        "headline_options",
        &[("text", PersonText(4000)), ("card", Id)],
    ),
];

fn id_ok(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 96
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "_.:-".contains(c))
}

fn fold(s: &str) -> String {
    s.nfc()
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

impl<'a> SafeDoc<'a> {
    /// The net on a typed text: a string that holds a confidential part of 12 or more characters (whitespace and case
    /// folded) or a closed file's name is emptied. The control is the slot; this is the net.
    fn net(&self, text: &str) -> String {
        const W: usize = 12;
        let folded: Vec<char> = fold(text).chars().collect();
        let (_, _, gone) =
            crate::confidential::scrubbed_data(self.clan, &self.json("shared/data.yaml"));
        let mut leaf: Vec<String> = gone;
        for r in rows(&self.facts).iter().chain(rows(&self.findings)) {
            if id_of(r)
                .is_some_and(|i| self.closed.facts.contains(i) || self.closed.findings.contains(i))
            {
                leaves(r, &mut leaf);
            }
        }
        // any 12 characters of a confidential part, whitespace and case folded, anywhere in the text
        let mut windows: BTreeSet<String> = BTreeSet::new();
        let mut numbers: BTreeSet<String> = BTreeSet::new();
        for l in &leaf {
            let f: Vec<char> = fold(l).chars().collect();
            for w in f.windows(W) {
                windows.insert(w.iter().collect());
            }
            if l.chars().all(|c| c.is_ascii_digit() || ",.".contains(c)) {
                numbers.insert(l.chars().filter(char::is_ascii_digit).collect());
            }
        }
        let hit = folded
            .windows(W)
            .any(|w| windows.contains(&w.iter().collect::<String>()));
        let digits_in_text: Vec<String> = folded
            .iter()
            .collect::<String>()
            .split(|c: char| !c.is_ascii_digit() && c != ',' && c != '.')
            .map(|t| t.chars().filter(char::is_ascii_digit).collect::<String>())
            .filter(|t| t.len() >= 4)
            .collect();
        let number_hit = digits_in_text.iter().any(|t| numbers.contains(t));
        // a closed file's name
        let file_hit = self
            .closed
            .assets
            .iter()
            .filter(|a| !a.starts_with("sha256") && a.len() >= 4)
            .any(|a| fold(text).contains(a.as_str()));
        if hit || number_hit || file_hit {
            String::new()
        } else {
            text.to_string()
        }
    }

    fn slot(&self, slot: Slot, v: &Value) -> HostResult<Option<Value>> {
        Ok(match slot {
            Id => {
                let Some(s) = v.as_str().filter(|s| id_ok(s)) else {
                    return Ok(None);
                };
                if self.closed.names(s) {
                    return Err(HostError::new(422, "confidential_target: that part is confidential, so an agent is not asked about it"));
                }
                Some(v.clone())
            }
            Bool => v.is_boolean().then(|| v.clone()),
            Words => match v {
                Value::String(s)
                    if s.len() <= 24
                        && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') =>
                {
                    Some(v.clone())
                }
                Value::Array(a) => Some(Value::Array(
                    a.iter()
                        .filter(|x| {
                            x.as_str().is_some_and(|s| {
                                s.len() <= 24
                                    && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
                            })
                        })
                        .cloned()
                        .collect(),
                )),
                _ => None,
            },
            FieldKey => {
                let Some(s) = v.as_str().filter(|s| {
                    s.len() <= 80
                        && s.chars()
                            .all(|c| c.is_ascii_alphanumeric() || "_.".contains(c))
                }) else {
                    return Ok(None);
                };
                if self.marks.touches(s) {
                    return Err(HostError::new(422, "confidential_target: that part is confidential, so an agent will not rewrite it"));
                }
                Some(v.clone())
            }
            PersonText(cap) => v
                .as_str()
                .map(|s| Value::String(self.net(&s.chars().take(cap).collect::<String>()))),
            Answers => v.as_object().map(|o| {
                Value::Object(
                    o.iter()
                        .filter(|(k, _)| id_ok(k))
                        .map(|(k, x)| {
                            (
                                k.clone(),
                                x.as_str().map_or(Value::Null, |t| {
                                    Value::String(
                                        self.net(&t.chars().take(4000).collect::<String>()),
                                    )
                                }),
                            )
                        })
                        .collect(),
                )
            }),
            Attachments => {
                let mut out = Vec::new();
                for a in rows(v) {
                    let key = a.get("name").and_then(Value::as_str).map(asset_key);
                    let sha = a.get("sha256").and_then(Value::as_str).unwrap_or("");
                    if key.as_ref().is_some_and(|k| self.closed.assets.contains(k))
                        || (!sha.is_empty() && self.closed.assets.contains(sha))
                    {
                        continue;
                    }
                    if a.get("material_id")
                        .and_then(Value::as_str)
                        .is_some_and(|m| self.closed.materials.contains(m))
                    {
                        continue;
                    }
                    let mut o = Map::new();
                    for k in ["name", "sha256", "media_type", "asset", "material_id"] {
                        if let Some(x) = a.get(k).filter(|x| x.is_string()) {
                            o.insert(k.into(), x.clone());
                        }
                    }
                    out.push(Value::Object(o));
                }
                Some(Value::Array(out))
            }
        })
    }

    fn drop_closed_files(&self, doc: &Document, p: &mut Value) {
        let keep = |a: &Value| -> bool {
            let name = a.get("name").and_then(Value::as_str).unwrap_or("");
            if let Some(asset) = a.get("asset").and_then(Value::as_str) {
                if self.closed.assets.contains(&asset_key(asset)) {
                    return false;
                }
            }
            match read::asset_bytes(doc, "human/assets/", name, "") {
                Some(bytes) => !self
                    .closed
                    .assets
                    .contains(&clan_sdk::hash::sha256_prefixed(&bytes)),
                None => true,
            }
        };
        if let Some(l) = p.get_mut("attachments").and_then(Value::as_array_mut) {
            l.retain(keep);
        }
        if let Some(l) = p
            .get_mut("input")
            .and_then(|i| i.get_mut("attachments"))
            .and_then(Value::as_array_mut)
        {
            l.retain(keep);
        }
    }

    /// An app's request, reduced to the slots its task lists. Also how many keys were dropped.
    fn slots(&self, kind: &str, payload: &Value) -> HostResult<(Value, usize)> {
        let mut dropped = 0;
        let row = |task: &str| TASK_SLOTS.iter().find(|(t, _)| *t == task).map(|(_, r)| *r);
        let mut out = Map::new();
        if kind == "middleware" {
            let Some(task) = payload.get("task").and_then(Value::as_str) else {
                return Err(HostError::bad_request(
                    "a middleware request names its task",
                ));
            };
            let Some(spec) = row(task) else {
                return Err(HostError::bad_request(format!(
                    "`{task}` is not a task this host sends"
                )));
            };
            out.insert("task".into(), Value::String(task.into()));
            let mut input = Map::new();
            for (k, v) in payload
                .get("input")
                .and_then(Value::as_object)
                .into_iter()
                .flatten()
            {
                match spec.iter().find(|(n, _)| n == k) {
                    Some((_, slot)) => {
                        if let Some(x) = self.slot(*slot, v)? {
                            input.insert(k.clone(), x);
                        }
                    }
                    None => dropped += 1,
                }
            }
            out.insert("input".into(), Value::Object(input));
        } else {
            // any other kind: words a person typed, and files
            let mut input = Map::new();
            if let Some(t) = payload.get("input") {
                if let Some(x) = self.slot(PersonText(8000), t)? {
                    input.insert("input".into(), x);
                }
            }
            if let Some(a) = payload.get("attachments") {
                if let Some(x) = self.slot(Attachments, a)? {
                    out.insert("attachments".into(), x);
                }
            }
            for (k, v) in payload.as_object().into_iter().flatten() {
                if k == "task" && v.is_string() {
                    out.insert(k.clone(), v.clone());
                } else if !["input", "attachments"].contains(&k.as_str()) {
                    dropped += 1;
                }
            }
            out.extend(input);
        }
        Ok((Value::Object(out), dropped))
    }
}

fn leaves(v: &Value, out: &mut Vec<String>) {
    match v {
        Value::String(s) => out.push(s.clone()),
        Value::Array(a) => a.iter().for_each(|x| leaves(x, out)),
        Value::Object(o) => o.values().for_each(|x| leaves(x, out)),
        _ => {}
    }
}

// ── the sealed request ──────────────────────────────────────────────────────────────────────────────────────────────

/// A request that may leave for the middleware. Only this module can make one.
#[derive(Debug, Clone)]
pub struct Outgoing {
    body: Value,
}

impl Outgoing {
    /// An app's request, for the open document: its payload reduced to the task's slots, the host filling files, and the
    /// allow-listed context beside it.
    pub fn task(doc: &SafeDoc, kind: &str, payload: &Value) -> HostResult<Outgoing> {
        let (mut p, dropped) = doc.slots(kind, payload)?;
        if let Some(d) = doc.doc {
            // the host hashes the bytes it is about to attach and compares them with the closed files: a renamed
            // copy is caught, and an app-supplied hash is never trusted
            doc.drop_closed_files(d, &mut p);
            // the host reads each file itself; a `text`, `image` or `document` an app sent was never copied
            read::attach_extracted_text(d, &mut p);
        }
        let mut clan = context_of(doc);
        if dropped > 0 {
            clan["withheld"]["dropped_keys"] = json!(dropped);
        }
        Ok(Outgoing {
            body: json!({ "request_kind": kind, "payload": p, "clan": clan }),
        })
    }

    /// Judge's request, built by `ops::judge` from its own allow list.
    pub(crate) fn judge(prepared: &crate::ops::judge::Prepared, doc_version: &str) -> Outgoing {
        Outgoing {
            body: prepared.request(doc_version),
        }
    }

    /// A home prompt: the person's words and no document.
    pub(crate) fn prompt(text: &str) -> Outgoing {
        Outgoing {
            body: json!({ "input": text }),
        }
    }

    /// What would be sent: tests read it and cannot build one.
    pub fn inspect(&self) -> &Value {
        &self.body
    }

    pub(crate) fn into_body(self) -> Value {
        self.body
    }
}
