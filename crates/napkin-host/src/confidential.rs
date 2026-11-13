// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Confidential: the one test (docs/contracts/os-layer.md, section 4 C4).
//!
//! A part marked confidential is shown in full to the agency and to the client. Napkin's own systems
//! never take it in: Judge, the search index, the knowledge layers, harvest, evals and the run log's
//! bodies. This module is the only place that says whether an address is confidential, and every
//! reader that takes content out of a document for a Napkin-side store calls it.
//!
//! Three sources of the mark, and nothing else:
//! 1. a part listed in the document's `confidential_fields` (`audience`, `objectives.behavioural`);
//! 2. a part under a `classify` decision whose licence says `corpus: false` (the latest mark wins);
//! 3. a material (or any record) whose licence is `client-confidential`.
//!
//! Addresses are dotted keys; `a.b[id]` and `a.b.id` are the same address, and the part of an
//! address before `#` (the document id) is ignored. A mark on a part covers everything under it.
//!
//! The client's copy is not a reader: the allow list in `napkin-web/src/clean.rs` is the wall there,
//! and the mark hides nothing from the client.
//!
//! [`READERS`] lists the readers. The test at the foot runs each one on a document with a canary in a
//! confidential part, and fails when a source file that reads documents for a Napkin-side store is
//! neither on the list nor excused with a reason.

use clan_sdk::ClanFile;
use serde_json::Value;

use crate::document::Document;

/// The licence that makes a material confidential.
pub const CLIENT_CONFIDENTIAL: &str = "client-confidential";

/// Everything that marks a part confidential in one document, read once.
#[derive(Debug, Clone, Default)]
pub struct Marks {
    data: Value,
    listed: Vec<String>,
    /// `(address, corpus is false)`, oldest first: the latest mark on an address wins.
    classified: Vec<(String, bool)>,
}

fn is_member_path(p: &str) -> bool {
    ["facts[", "findings[", "sources[", "materials["]
        .iter()
        .any(|k| p.starts_with(k))
}

/// `%20` and friends decoded: a file name is spelled both ways (the document's own and the URI-encoded one).
fn decoded(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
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

/// `a.b[id]`, `<doc id>#a.b` and `a.b.id` as one list of keys.
fn segments(address: &str) -> Vec<String> {
    let path = address.split_once('#').map_or(address, |(_, p)| p);
    path.replace(['[', ']'], ".")
        .split('.')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect()
}

fn under(path: &[String], mark: &[String]) -> bool {
    !mark.is_empty() && path.len() >= mark.len() && path[..mark.len()] == *mark
}

impl Marks {
    /// The marks of one document: its data's `confidential_fields` and its chain's classify decisions.
    pub fn of_clan(clan: &ClanFile) -> Marks {
        let mut data = clan
            .read_entry("shared/data.yaml")
            .ok()
            .and_then(|b| serde_yaml::from_slice::<Value>(&b).ok())
            .unwrap_or(Value::Null);
        // The members (facts, findings, sources) are not in data.yaml but carry their own licence and are
        // addressed `facts[id]`: they are read in beside the data so one walk finds both.
        if let Some(o) = data.as_object_mut() {
            for m in [
                crate::ops::members::FACTS,
                crate::ops::members::FINDINGS,
                crate::ops::members::SOURCES,
            ] {
                if !o.contains_key(m.key) {
                    o.insert(m.key.into(), crate::ops::members::list_for_agent(clan, m));
                }
            }
        }
        let mut m = Marks::from_data(data);
        for d in crate::library::chain_of(clan).decisions.iter().rev() {
            if d.kind.as_deref() != Some("classify") || d.superseded_by.is_some() {
                continue;
            }
            let Some(l) = &d.licence else { continue };
            for t in &d.targets {
                // `<doc id>#path` names one document. A mark on a member entry (an id is unique everywhere) stays
                // wherever the entry lands, as a spin-off carries the chain and merges the facts; a mark on a
                // part of another document's data is read by `carried`.
                if t.split_once('#')
                    .is_some_and(|(id, p)| id != clan.document_id() && !is_member_path(p))
                {
                    continue;
                }
                m.classified.push((t.clone(), l.corpus == Some(false)));
            }
        }
        m
    }

    /// The marks of an ancestor's frozen copy (`data.upstream.<id>`) that `clan` carries: the copy's own list and
    /// licences, and the classify marks in the carrying document's chain that name that ancestor (`<id>#path`).
    pub fn carried(clan: &ClanFile, id: &str, copy: &Value) -> Marks {
        let mut m = Marks::from_data(copy.clone());
        for d in crate::library::chain_of(clan).decisions.iter().rev() {
            if d.kind.as_deref() != Some("classify") || d.superseded_by.is_some() {
                continue;
            }
            let Some(l) = &d.licence else { continue };
            for t in &d.targets {
                if t.split_once('#').is_some_and(|(on, _)| on == id) {
                    m.classified.push((t.clone(), l.corpus == Some(false)));
                }
            }
        }
        m
    }

    pub fn of(doc: &Document) -> Marks {
        Marks::of_clan(doc.clan())
    }

    /// The marks a data value holds by itself: a brief carried inside another document is read this way.
    pub fn from_data(data: Value) -> Marks {
        let listed = data
            .get("confidential_fields")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        Marks {
            data,
            listed,
            classified: Vec::new(),
        }
    }

    /// Whether the part at `address` is confidential.
    pub fn covers(&self, address: &str) -> bool {
        // `human/assets/<file name>`: a file name has dots in it, so it is not split into keys.
        if let Some(name) = address.strip_prefix("human/assets/") {
            return self.asset(name);
        }
        let path = segments(address);
        if path.is_empty() {
            return false;
        }
        // The projection holds a copy of each member by id (`projection.pins.<id>` is `facts[<id>]`): the mark on
        // the member is the mark on its copy, and a quote from a confidential source is confidential.
        if path.first().map(String::as_str) == Some("projection") && path.len() >= 3 {
            let member = match path[1].as_str() {
                "pins" => Some("facts"),
                "findings" => Some("findings"),
                "sources" => Some("sources"),
                _ => None,
            };
            if let Some(member) = member {
                let mut real = vec![member.to_string()];
                real.extend(path[2..].iter().cloned());
                if self.covers_path(&real) {
                    return true;
                }
                if path[1] == "pins" && path.len() >= 5 && path[3] == "quotes" {
                    return self.covers_path(&["sources".to_string(), path[4].clone()]);
                }
                return false;
            }
        }
        self.covers_path(&path)
    }

    fn covers_path(&self, path: &[String]) -> bool {
        let path = path.to_vec();
        if self.listed.iter().any(|l| under(&path, &segments(l))) {
            return true;
        }
        // The latest classify mark that covers the address says whether it may enter the corpus.
        if let Some((_, closed)) = self
            .classified
            .iter()
            .rev()
            .find(|(a, _)| under(&path, &segments(a)))
        {
            if *closed {
                return true;
            }
        }
        self.licensed(&path)
    }

    /// A record on the way down (or an asset that a material names) with the client-confidential licence.
    fn licensed(&self, path: &[String]) -> bool {
        let confidential =
            |n: &Value| n.get("licence").and_then(Value::as_str) == Some(CLIENT_CONFIDENTIAL);
        let mut node = &self.data;
        for seg in path {
            let next = match node {
                Value::Object(o) => o.get(seg),
                Value::Array(a) => a
                    .iter()
                    .find(|e| e.get("id").and_then(Value::as_str) == Some(seg))
                    .or_else(|| seg.parse::<usize>().ok().and_then(|i| a.get(i))),
                _ => None,
            };
            match next {
                Some(n) => {
                    if confidential(n) {
                        return true;
                    }
                    node = n;
                }
                None => break,
            }
        }
        false
    }

    /// The file of a material that is confidential.
    fn asset(&self, name: &str) -> bool {
        self.data
            .get("materials")
            .and_then(Value::as_object)
            .is_some_and(|ms| {
                ms.values().any(|m| {
                    m.get("licence").and_then(Value::as_str) == Some(CLIENT_CONFIDENTIAL)
                        && ["file", "name", "asset", "filename"].iter().any(|k| {
                            m.get(*k)
                                .and_then(Value::as_str)
                                .is_some_and(|f| decoded(f) == decoded(name))
                        })
                })
            })
    }

    /// `value` without its confidential parts, and how many were left out. `base` is the address of
    /// `value` in the document's data (empty for the whole of it). Object keys extend the address
    /// with a dot; an array element with an `id` with `[id]`.
    pub fn scrub(&self, value: &Value, base: &str) -> (Value, usize) {
        let (v, n, _) = self.scrub_collect(value, base);
        (v, n)
    }

    /// [`scrub`](Self::scrub), and the text of every leaf that was left out: what a request built by an
    /// app (which the host cannot read by address) is then cleaned of.
    pub fn scrub_collect(&self, value: &Value, base: &str) -> (Value, usize, Vec<String>) {
        let mut n = 0;
        let mut gone = Vec::new();
        let v = self.scrub_at(value, base, &mut n, &mut gone);
        (v, n, gone)
    }

    fn scrub_at(&self, value: &Value, at: &str, n: &mut usize, gone: &mut Vec<String>) -> Value {
        match value {
            Value::Object(o) => {
                let mut out = serde_json::Map::new();
                for (k, v) in o {
                    let here = if at.is_empty() {
                        k.clone()
                    } else {
                        format!("{at}.{k}")
                    };
                    if self.covers(&here) {
                        *n += 1;
                        leaves(v, gone);
                    } else {
                        out.insert(k.clone(), self.scrub_at(v, &here, n, gone));
                    }
                }
                Value::Object(out)
            }
            Value::Array(a) => Value::Array(
                a.iter()
                    .enumerate()
                    .filter_map(|(i, v)| {
                        let key = v
                            .get("id")
                            .and_then(Value::as_str)
                            .map_or(i.to_string(), str::to_string);
                        let here = format!("{at}[{key}]");
                        if self.covers(&here) {
                            *n += 1;
                            leaves(v, gone);
                            None
                        } else {
                            Some(self.scrub_at(v, &here, n, gone))
                        }
                    })
                    .collect(),
            ),
            other => other.clone(),
        }
    }
}

/// The strings under a value (at least 4 characters: a word of one letter is not a secret).
fn leaves(v: &Value, out: &mut Vec<String>) {
    match v {
        Value::String(s) if s.trim().chars().count() >= 4 => out.push(s.trim().to_string()),
        Value::Array(a) => a.iter().for_each(|x| leaves(x, out)),
        Value::Object(o) => o.values().for_each(|x| leaves(x, out)),
        _ => {}
    }
}

/// A last-resort net, never the control: a request an app built from its own data may hold a long sentence of a
/// confidential part. Only strings of 24 characters or more are looked for (a short one is a word, and "image/png" is
/// not a secret), and a key that holds bytes or a name is left alone. The real control is structural: what goes out is
/// built from [`scrubbed_clan`], decided by address before anything is put in the request.
pub fn redact(value: &mut Value, withheld: &[String]) {
    const SKIP: [&str; 6] = ["data", "media_type", "name", "uri", "id", "path"];
    match value {
        Value::String(s) => {
            for w in withheld.iter().filter(|w| w.chars().count() >= 24) {
                if s.contains(w.as_str()) {
                    *s = s.replace(w.as_str(), "");
                }
            }
        }
        Value::Array(a) => a.iter_mut().for_each(|x| redact(x, withheld)),
        Value::Object(o) => o
            .iter_mut()
            .filter(|(k, _)| !SKIP.contains(&k.as_str()))
            .for_each(|(_, x)| redact(x, withheld)),
        _ => {}
    }
}

/// A document's data as a Napkin-side reader may take it: its own confidential parts gone, and the
/// parts of each carried ancestor (`upstream.<id>`) gone by that ancestor's own marks. Also how many were
/// left out and the text of each.
pub fn scrubbed_data(clan: &ClanFile, data: &Value) -> (Value, usize, Vec<String>) {
    let mut data = data.clone();
    let (mut n, mut gone) = (0, Vec::new());
    if let Some(up) = data.get_mut("upstream").and_then(Value::as_object_mut) {
        for (id, copy) in up.iter_mut() {
            let (v, k, g) = Marks::carried(clan, id, copy).scrub_collect(copy, "");
            *copy = v;
            n += k;
            gone.extend(g);
        }
    }
    let (v, k, g) = Marks::of_clan(clan).scrub_collect(&data, "");
    gone.extend(g);
    (v, n + k, gone)
}

/// A copy of `clan` with every confidential part gone, decided by address on each node before anything is built from
/// it: the data (own and carried, projection included), the three members, the edits that name a confidential part,
/// and the chain (a decision about a confidential target keeps its ids and no words). Everything an agent or a
/// middleware is told of a document is read from this copy. Also how many parts were left out. `None` when the copy
/// cannot be made: the caller sends nothing.
pub fn scrubbed_clan(clan: &ClanFile) -> Option<(ClanFile, usize)> {
    use crate::ops::members as mem;
    let marks = Marks::of_clan(clan);
    let data = clan
        .read_entry("shared/data.yaml")
        .ok()
        .and_then(|b| serde_yaml::from_slice::<Value>(&b).ok())
        .unwrap_or(Value::Null);
    let (data, mut n, _) = scrubbed_data(clan, &data);
    let to_yaml = |v: &Value| serde_yaml::to_string(v).ok().map(String::into_bytes);
    let mut replaced: Vec<(String, Vec<u8>)> = Vec::new();
    if !data.is_null() {
        replaced.push(("shared/data.yaml".into(), to_yaml(&data)?));
    }
    for m in [mem::FACTS, mem::FINDINGS, mem::SOURCES] {
        if !clan.has_entry(m.path) {
            continue;
        }
        let mut doc = mem::read_doc(clan, m).ok()?;
        let list = mem::list_for_agent(clan, m);
        let (kept, k) = marks.scrub(&list, m.key);
        n += k;
        doc.insert(m.key.into(), serde_yaml::to_value(&kept).ok()?);
        replaced.push((
            m.path.into(),
            serde_yaml::to_string(&doc).ok()?.into_bytes(),
        ));
    }
    if clan.has_entry(mem::EDITS_PATH) {
        let mut doc = mem::read_doc(clan, mem::EDITS).ok()?;
        let edits: Vec<serde_yaml::Value> = mem::read_list(clan, mem::EDITS)
            .ok()?
            .into_iter()
            .filter(|e| mem::entry_key(e).is_none_or(|k| !marks.covers(k)))
            .collect();
        doc.insert(mem::EDITS.key.into(), serde_yaml::Value::Sequence(edits));
        replaced.push((
            mem::EDITS_PATH.into(),
            serde_yaml::to_string(&doc).ok()?.into_bytes(),
        ));
    }
    // the chain: a decision about a confidential target keeps its ids and none of its words
    const KEEP: [&str; 16] = [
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
        "polarity",
        "reason_code",
        "licence",
        "scope",
    ];
    if clan.has_entry("agent/decision-chain.yaml") {
        let mut chain: Value =
            serde_yaml::from_slice(&clan.read_entry("agent/decision-chain.yaml").ok()?).ok()?;
        if let Some(l) = chain.get_mut("decisions").and_then(Value::as_array_mut) {
            for d in l.iter_mut() {
                let about = d
                    .get("targets")
                    .and_then(Value::as_array)
                    .is_some_and(|t| t.iter().filter_map(Value::as_str).any(|a| marks.covers(a)));
                if about {
                    if let Some(o) = d.as_object() {
                        let mut slim: serde_json::Map<String, Value> = o
                            .iter()
                            .filter(|(k, _)| KEEP.contains(&k.as_str()))
                            .map(|(k, v)| (k.clone(), v.clone()))
                            .collect();
                        slim.insert("rationale".into(), Value::String(String::new()));
                        *d = Value::Object(slim);
                        n += 1;
                    }
                }
            }
        }
        replaced.push(("agent/decision-chain.yaml".into(), to_yaml(&chain)?));
    }
    // free text written beside the document cannot be cleaned by address: with a confidential part, it stays home
    if n > 0 && clan.has_entry("agent/context.md") {
        replaced.push(("agent/context.md".into(), Vec::new()));
    }
    let mut b = clan_sdk::ClanBuilder::new(clan.manifest().clone());
    for (path, bytes) in clan.read_all_entries().ok()? {
        if path == clan_sdk::MANIFEST_PATH || replaced.iter().any(|(p, _)| *p == path) {
            continue;
        }
        b.add_entry(path, bytes);
    }
    for (path, bytes) in replaced {
        b.add_entry(path, bytes);
    }
    ClanFile::from_bytes(b.build().ok()?).ok().map(|c| (c, n))
}

/// The one test. True for a part in `confidential_fields`, a part under a classify mark with
/// `corpus: false`, or a material with licence `client-confidential`.
pub fn is_confidential(doc: &Document, address: &str) -> bool {
    Marks::of(doc).covers(address)
}

/// [`is_confidential`] on a file that is not open as a document (the search index reads manifests).
pub fn is_confidential_in(clan: &ClanFile, address: &str) -> bool {
    Marks::of_clan(clan).covers(address)
}

/// The document's data as a Napkin-side store may take it: the parts the mark covers are gone. The
/// layer feed, harvest, evals and the run log's bodies read a document through this and nothing else.
pub fn feed_view(doc: &Document) -> (Value, usize) {
    let data = crate::ops::read::data_json(doc);
    let (v, n, _) = scrubbed_data(doc.clan(), &data);
    (v, n)
}

/// A reader: a place that takes content out of a document for a store that outlives it.
pub struct Reader {
    pub name: &'static str,
    /// The source file under `crates/napkin-host/src` that reads, or the one that hands the document
    /// to the reader that does.
    pub file: &'static str,
    /// What the file must contain: the call to this module.
    pub calls: &'static str,
}

pub const READERS: &[Reader] = &[
    Reader {
        name: "judge",
        file: "ops/judge.rs",
        calls: "Marks::of",
    },
    Reader {
        name: "search index",
        file: "searchindex.rs",
        calls: "confidential::Marks::of_clan",
    },
    Reader {
        name: "agent context",
        file: "ops/read.rs",
        calls: "confidential::scrubbed_data",
    },
    Reader {
        name: "agent payload",
        file: "ops/read.rs",
        calls: "confidential::redact(payload",
    },
    Reader {
        name: "proxy",
        file: "proxy.rs",
        calls: "redact_confidential",
    },
];

/// Napkin-side stores the contract names that have no reader on this branch. Nothing here takes a document's
/// content out today (checked: no module writes to a layer, harvests, or logs a body from a document), so there
/// is nothing to test. The reader that first does must call [`is_confidential`] (or [`feed_view`]) and be added to
/// [`READERS`] with a behavioural test; this list is not a test of anything.
pub const NO_READER_YET: &[(&str, &str)] = &[
    (
        "layer feed",
        "the layers learn only from accepted work, in the middleware, not built in the host",
    ),
    ("harvest", "the client-accepted harvest is not built"),
    (
        "run log bodies",
        "the run log is the middleware's (Python) and keeps bodies off by default; no host reader",
    ),
    ("napkin-brain ingest", "not built (record napkin-brain)"),
    ("ask-nap context", "not built (record ask-nap)"),
];

/// Source files that mention a Napkin-side store and are not readers, each with the reason.
pub const NOT_READERS: &[(&str, &str)] = &[
    (
        "judge_run.rs",
        "sends what ops/judge.rs prepared, and prepares nothing itself",
    ),
    ("confidential.rs", "is the test itself"),
    (
        "ops/review.rs",
        "writes a person's mark and verdict into the document and reads nothing out of it for a store",
    ),
];

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const CANARY: &str = "CANARY-the-launch-date-is-the-third-of-march";

    #[test]
    fn a_part_in_confidential_fields_and_everything_under_it_is_confidential() {
        let m = Marks::from_data(json!({
            "audience": "x", "objectives": { "behavioural": "y", "commercial": "z" },
            "confidential_fields": ["audience", "objectives.behavioural"],
        }));
        assert!(m.covers("audience"));
        assert!(m.covers("shared/data.yaml#audience"));
        assert!(m.covers("doc_1#objectives.behavioural"));
        assert!(m.covers("objectives[behavioural]"));
        assert!(m.covers("audience.segment"));
        assert!(!m.covers("objectives"));
        assert!(!m.covers("objectives.commercial"));
        assert!(!m.covers("insight"));
        assert!(!m.covers(""));
    }

    #[test]
    fn a_material_with_the_client_confidential_licence_is_confidential() {
        let m = Marks::from_data(json!({
            "materials": {
                "m1": { "licence": "client-confidential", "file": "deck.pdf" },
                "m2": { "licence": "open", "file": "logo.png" },
            }
        }));
        assert!(m.covers("materials[m1]"));
        assert!(m.covers("materials.m1.text"));
        assert!(!m.covers("materials[m2]"));
        assert!(m.covers("human/assets/deck.pdf"));
        assert!(!m.covers("human/assets/logo.png"));
    }

    #[test]
    fn the_latest_classify_mark_decides_and_only_corpus_false_closes() {
        let mut m = Marks::from_data(json!({}));
        m.classified.push(("d#facts[f1]".into(), true));
        assert!(m.covers("facts[f1]"));
        assert!(!m.covers("facts[f2]"));
        // a later mark that lets it into the corpus opens it again
        m.classified.push(("d#facts[f1]".into(), false));
        assert!(!m.covers("facts[f1]"));
    }

    #[test]
    fn scrub_leaves_out_what_is_covered_and_counts_it() {
        let m = Marks::from_data(json!({
            "confidential_fields": ["script.beats[b2]", "audience"],
        }));
        let v = json!({
            "audience": "gone",
            "script": { "beats": [ { "id": "b1", "text": "kept" }, { "id": "b2", "text": CANARY } ] },
        });
        let (out, n) = m.scrub(&v, "");
        assert_eq!(n, 2);
        assert!(!out.to_string().contains(CANARY));
        assert!(!out.to_string().contains("gone"));
        assert!(out.to_string().contains("kept"));
    }

    fn sources(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
        for e in std::fs::read_dir(dir).unwrap().flatten() {
            let p = e.path();
            if p.is_dir() {
                sources(&p, out);
            } else if p.extension().is_some_and(|x| x == "rs") {
                out.push(p);
            }
        }
    }

    #[test]
    fn every_reader_calls_the_one_test_and_no_unlisted_file_reads_for_a_store() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        for r in READERS {
            let src = std::fs::read_to_string(root.join(r.file)).unwrap();
            assert!(
                src.contains(r.calls),
                "the {} reader ({}) no longer calls {}",
                r.name,
                r.file,
                r.calls
            );
        }
        // A file that sends a document's content to Napkin's middleware or builds the search index is
        // a reader; it must be listed above or excused with a reason.
        let markers = ["proxy_call(", "SearchIndex::build"];
        let mut all = Vec::new();
        sources(&root, &mut all);
        for p in all {
            let rel = p
                .strip_prefix(&root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            let src = std::fs::read_to_string(&p).unwrap();
            // the test's own text names the markers
            let body = src.split("#[cfg(test)]").next().unwrap_or("");
            if !markers.iter().any(|m| body.contains(m)) {
                continue;
            }
            let known = READERS.iter().any(|r| r.file == rel)
                || NOT_READERS
                    .iter()
                    .any(|(f, why)| *f == rel && !why.is_empty());
            assert!(
                known,
                "{rel} reaches a Napkin-side store and is not on READERS or NOT_READERS in confidential.rs"
            );
        }
    }
}
