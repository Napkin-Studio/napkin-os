// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The allow-listed agent context (docs: design-allowlisted-agent-context.md, section 3.8). Each test plants a canary in a place a
//! copy-and-subtract scrub misses (the old words of an edit, a source's quote, a fact copied under a new id, a finding that
//! restates a closed fact, an unknown key, an unknown decision kind) and finds it in no outgoing context. Written failing first.
#![allow(dead_code, unused_imports)]

use std::sync::Arc;

use clan_sdk::decision::Licence;
use clan_sdk::{ClanBuilder, ClanFile, Decision, DecisionChain};
use napkin_host::{Actor, Ctx, DocId, Document, FsStore, Session};
use serde_json::{json, Value};

const SCRIPT_EDITOR: &str = "ie.napkin.script-editor";
const BRIEF_MAKER: &str = "ie.napkin.brief-maker";
const PIPELINE: &[u8] = b"pipeline: napkin-script-editor\nversion: 1\nrequest_kind: middleware\ntasks:\n  judge_work:\n    handler: judge_work@1\n    kind: script\n";

const CANARY_BEAT: &str = "CANARY-beat-the-launch-is-the-third-of-march";
const CANARY_AUDIENCE: &str = "CANARY-audience-people-who-drink-at-the-golf-club";
const CANARY_MARKED: &str = "CANARY-marked-the-second-flavour-is-peat";
const CANARY_MATERIAL: &str = "CANARY-material.pdf";

fn clan(
    title: &str,
    app: &str,
    job: Option<&str>,
    data: &Value,
    chain: Option<DecisionChain>,
    assets: &[(&str, &[u8])],
) -> Vec<u8> {
    let base = ClanFile::from_bytes(
        clan_sdk::create(clan_sdk::CreateOptions {
            title: title.into(),
            brief: "a document".into(),
            document_type: None,
            no_render: false,
            schema: None,
        })
        .unwrap(),
    )
    .unwrap();
    let mut m = base.manifest().clone();
    m.app = Some(clan_sdk::AppInfo {
        home: None,
        name: title.into(),
        app_id: app.into(),
        version: "0.1.0".into(),
        icon: None,
        entry: "human/index.html".into(),
        schema: None,
        prompt_templates: vec![],
        data_seed: None,
        spinoff: None,
        attach: None,
    });
    m.job = job.map(String::from);
    let mut b = ClanBuilder::new(m);
    for (path, bytes) in base.read_all_entries().unwrap() {
        if path != clan_sdk::MANIFEST_PATH
            && path != "shared/data.yaml"
            && path != "agent/decision-chain.yaml"
        {
            b.add_entry(path, bytes);
        }
    }
    b.add_entry(
        "shared/data.yaml",
        serde_yaml::to_string(data).unwrap().into_bytes(),
    );
    if let Some(c) = chain {
        b.add_entry("agent/decision-chain.yaml", c.to_yaml().unwrap());
    }
    if app == SCRIPT_EDITOR {
        b.add_entry("app/pipeline.yaml", PIPELINE.to_vec());
    }
    for (name, bytes) in assets {
        b.add_entry(format!("human/assets/{name}"), bytes.to_vec());
    }
    b.build().unwrap()
}

/// A classify mark on `address`: it may not enter the corpus.
fn classified(address: &str) -> DecisionChain {
    let d = Decision {
        id: Some("d_01TESTCLASSIFY".into()),
        kind: Some("classify".into()),
        agent: "human:maeve@wk".into(),
        action: "classify".into(),
        targets: vec![address.into()],
        rationale: "Under NDA".into(),
        timestamp: "2026-11-13T09:00:00Z".into(),
        licence: Some(Licence {
            model: Some(true),
            export: Some(true),
            corpus: Some(false),
            ..Default::default()
        }),
        ..Default::default()
    };
    DecisionChain { decisions: vec![d] }
}

/// A script whose second beat is confidential (listed), whose third is marked by a classify decision, with the work's own material.
fn script() -> Value {
    json!({
        "format": "radio", "slot_s": 30, "proposition": "The easy way in.",
        "script": { "beats": [
            { "id": "b1", "kind": "voice", "role": "FVO", "text": "Tonight, try something new." },
            { "id": "b2", "kind": "voice", "role": "MVO", "text": CANARY_BEAT },
            { "id": "b3", "kind": "voice", "role": "FVO", "text": CANARY_MARKED },
        ], "proposals": [], "seq": 1 },
        "checks": { "mandatory": [], "banned": [] },
        "confidential_fields": ["script.beats[b2]"],
        "materials": { "m1": { "licence": "client-confidential", "file": CANARY_MATERIAL, "text": "CANARY-material-text" },
                       "m2": { "licence": "open", "file": "logo.png", "text": "open words" } },
    })
}

fn brief() -> Value {
    json!({
        "single_minded_proposition": "The easy way into Irish whiskey.",
        "insight": "Younger drinkers think Irish whiskey is for someone else.",
        "objectives": { "commercial": "Grow bar sales by 8%.", "behavioural": "CANARY-behaviour-a-second-visit" },
        "audience": CANARY_AUDIENCE,
        "confidential_fields": ["audience", "objectives.behavioural"],
        "signers": [{ "role": "creative_director", "person": "dara@wk" }],
    })
}

struct Rig {
    dir: tempfile::TempDir,
}

impl Rig {
    fn new() -> Self {
        Self {
            dir: tempfile::tempdir().unwrap(),
        }
    }
    fn write(&self, file: &str, bytes: Vec<u8>) -> DocId {
        std::fs::create_dir_all(self.dir.path().join("documents")).unwrap();
        let id = DocId::from(self.dir.path().join("documents").join(file));
        std::fs::write(id.as_str(), bytes).unwrap();
        id
    }
    fn store(&self) -> Arc<FsStore> {
        Arc::new(FsStore::new(self.dir.path().to_path_buf()))
    }
    fn doc(&self, id: &DocId) -> Document {
        Document::from_bytes(id.clone(), std::fs::read(id.as_str()).unwrap()).unwrap()
    }
}

/// `bytes` with extra entries (a member file, a context): `clan()` knows only the data and the assets.
fn with_entries(bytes: Vec<u8>, entries: &[(&str, &str)]) -> Vec<u8> {
    let c = ClanFile::from_bytes(bytes).unwrap();
    let mut b = ClanBuilder::new(c.manifest().clone());
    for (p, x) in c.read_all_entries().unwrap() {
        if p != clan_sdk::MANIFEST_PATH && !entries.iter().any(|(e, _)| *e == p) {
            b.add_entry(p, x);
        }
    }
    for (p, x) in entries {
        b.add_entry(*p, x.as_bytes().to_vec());
    }
    b.build().unwrap()
}

const CANARY: &str = "CANARY-the-launch-price-floor-is-eleven-euro";

fn open_context(rig: &Rig, id: &DocId) -> String {
    let session = Session::with_ctx(rig.store(), Ctx::new(Actor::human("maeve@wk").unwrap()));
    session.open(id.clone()).unwrap();
    session.clan_context_for_agent().to_string()
}

fn decision(id: &str, kind: &str, targets: &[&str], rationale: &str) -> Decision {
    Decision {
        id: Some(id.into()),
        kind: Some(kind.into()),
        agent: "human:maeve@wk".into(),
        action: kind.into(),
        targets: targets.iter().map(|t| t.to_string()).collect(),
        rationale: rationale.into(),
        timestamp: "2026-11-13T09:00:00Z".into(),
        ..Default::default()
    }
}

fn classify(id: &str, address: &str) -> Decision {
    let mut d = decision(id, "classify", &[address], "Under NDA");
    d.licence = Some(Licence {
        model: Some(true),
        export: Some(true),
        corpus: Some(false),
        ..Default::default()
    });
    d
}

#[test]
fn an_edit_of_a_confidential_field_sends_no_before_and_no_words() {
    let rig = Rig::new();
    let mut data = brief();
    data["objectives"] = json!({ "commercial": "Grow bar sales by 8%.", "behavioural": "CANARY-behaviour-second-visit" });
    let mut edit = decision("d_e1", "edit", &[], "changed the audience");
    edit.fields_changed = vec!["audience".into()];
    edit.extra.insert(
        "before".into(),
        serde_yaml::to_value(json!({ "audience": CANARY })).unwrap(),
    );
    // a write to the parent key carries the confidential child in its before
    let mut parent = decision("d_e2", "edit", &[], "changed the objectives");
    parent.fields_changed = vec!["objectives".into()];
    parent.extra.insert(
        "before".into(),
        serde_yaml::to_value(json!({ "objectives": { "behavioural": CANARY } })).unwrap(),
    );
    let chain = DecisionChain {
        decisions: vec![edit, parent],
    };
    let id = rig.write(
        "b.clan",
        clan("Brief", BRIEF_MAKER, None, &data, Some(chain), &[]),
    );
    let sent = open_context(&rig, &id);
    assert!(
        !sent.contains(CANARY),
        "the old words of a confidential field went out: {sent}"
    );
    assert!(
        sent.contains("d_e1") || sent.contains("d_e2"),
        "the entries themselves are still there, by id"
    );
}

fn members_doc(extra_decisions: Vec<Decision>) -> (Rig, DocId) {
    let rig = Rig::new();
    let mut data = brief();
    data.as_object_mut().unwrap().remove("confidential_fields");
    data["projection"] = json!({
        "pins": { "f1": { "value": "0.31", "sources": ["src_c", "src_o"], "quotes": { "src_c": CANARY, "src_o": "an open quote" } } },
        "findings": {}, "sources": {},
    });
    let mut decisions = vec![classify("d_c1", "facts[f_closed]")];
    decisions.extend(extra_decisions);
    let id = rig.write(
        "m.clan",
        with_entries(
            clan("Brief", BRIEF_MAKER, None, &data, Some(DecisionChain { decisions }), &[]),
            &[
                (
                    "shared/facts.yaml",
                    &format!(
                        "facts:\n- {{id: f1, layer: brand, entity: e, key: k, value: '0.31', sources: [src_c, src_o], quotes: {{src_c: '{CANARY}', src_o: an open quote}}}}\n\
                         - {{id: f_closed, layer: brand, entity: e2, key: k2, value: '{CANARY}', market: IE}}\n\
                         - {{id: f_copy, layer: brand, entity: e2, key: k2, value: '{CANARY}', market: IE}}\n"
                    ),
                ),
                ("shared/sources.yaml", "sources:\n- {id: src_c, title: a private panel, licence: client-confidential}\n- {id: src_o, title: an open source, licence: open}\n"),
                (
                    "shared/findings.yaml",
                    &format!("findings:\n- {{id: fi_1, statement: '{CANARY} is why', status: proposed, cites: [f_closed]}}\n- {{id: fi_2, statement: an open finding, status: proposed, cites: [f1]}}\n"),
                ),
            ],
        ),
    );
    (rig, id)
}

#[test]
fn a_confidential_sources_quote_is_in_no_fact_and_no_pin() {
    let (rig, id) = members_doc(vec![]);
    let sent = open_context(&rig, &id);
    assert!(!sent.contains(CANARY), "{sent}");
    assert!(
        sent.contains("an open quote") && sent.contains("0.31"),
        "the fact keeps its value and its open quote"
    );
}

#[test]
fn a_fact_copied_under_a_new_id_stays_closed() {
    let (rig, id) = members_doc(vec![]);
    let sent = open_context(&rig, &id);
    let v: Value = serde_json::from_str(&sent).unwrap();
    let ids: Vec<&str> = v["facts"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|f| f["id"].as_str())
        .collect();
    assert_eq!(
        ids,
        ["f1"],
        "only the open fact is sent; the copy under a new id is closed: {sent}"
    );
    assert!(!v["data"].to_string().contains("f_copy"));
}

#[test]
fn a_finding_that_cites_a_closed_fact_is_not_sent() {
    let (rig, id) = members_doc(vec![]);
    let sent = open_context(&rig, &id);
    let v: Value = serde_json::from_str(&sent).unwrap();
    let ids: Vec<&str> = v["findings"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|f| f["id"].as_str())
        .collect();
    assert_eq!(
        ids,
        ["fi_2"],
        "the finding built on a closed fact went out: {sent}"
    );
    assert!(
        sent.contains("an open finding"),
        "a finding on open facts goes"
    );
}

#[test]
fn nothing_unnamed_is_sent_unknown_key_unknown_entry_unknown_kind_unknown_extra() {
    let rig = Rig::new();
    let mut data = brief();
    data["zz_unknown_key"] = json!(CANARY);
    let mut odd = decision("d_odd", "zz_unknown_kind", &[], CANARY);
    odd.extra
        .insert("zz_extra".into(), serde_yaml::to_value(CANARY).unwrap());
    let mut ok = decision("d_ok", "edit", &[], "an ordinary edit");
    ok.extra
        .insert("zz_extra".into(), serde_yaml::to_value(CANARY).unwrap());
    let bytes = with_entries(
        clan(
            "Brief",
            BRIEF_MAKER,
            None,
            &data,
            Some(DecisionChain {
                decisions: vec![odd, ok],
            }),
            &[],
        ),
        &[("app/zz-unknown.txt", CANARY)],
    );
    let id = rig.write("u.clan", bytes);
    let sent = open_context(&rig, &id);
    assert!(
        !sent.contains(CANARY),
        "an unnamed place reached the context: {sent}"
    );
    assert!(sent.contains("an ordinary edit"), "a named kind still goes");
}

#[test]
fn no_cost_kind_and_no_cost_key_is_sent() {
    let rig = Rig::new();
    let mut data = brief();
    data["budget_hours"] = json!(80);
    data["price_eur"] = json!(0.05);
    let mut cost = decision("d_cost", "run_cost", &[], "cost");
    cost.extra.insert(
        "run_cost".into(),
        serde_yaml::to_value(json!({ "estimate_eur": 0.05, "charged_eur": 0.02 })).unwrap(),
    );
    let mut bud = decision(
        "d_bud",
        "set_budget",
        &[],
        "Recorded the budget of J001: 80 hours.",
    );
    bud.extra.insert(
        "set_budget".into(),
        serde_yaml::to_value(json!({ "hours": 80 })).unwrap(),
    );
    let id = rig.write(
        "c.clan",
        clan(
            "Brief",
            BRIEF_MAKER,
            None,
            &data,
            Some(DecisionChain {
                decisions: vec![cost, bud],
            }),
            &[],
        ),
    );
    let sent = open_context(&rig, &id);
    for k in [
        "run_cost",
        "set_budget",
        "estimate_eur",
        "charged_eur",
        "price_eur",
        "budget_hours",
        "d_cost",
        "d_bud",
    ] {
        assert!(!sent.contains(k), "{k} is in what an agent is sent: {sent}");
    }
}

// ── files, an app's request, and the seal (written with the builder) ────────────────────────────────────────────────

/// A brief whose material m1 is client-confidential, with its file; and an open file beside it.
fn with_closed_file() -> (Rig, Session) {
    let rig = Rig::new();
    let mut data = brief();
    data.as_object_mut().unwrap().remove("confidential_fields");
    data["materials"] = json!({
        "m1": { "licence": "client-confidential", "file": "Déck One.pdf", "kind": "file" },
        "m2": { "licence": "open", "file": "logo.png", "kind": "file" },
    });
    let id = rig.write(
        "f.clan",
        clan(
            "Brief",
            BRIEF_MAKER,
            None,
            &data,
            None,
            &[
                ("Déck One.pdf", b"secret bytes"),
                ("logo.png", b"open bytes"),
            ],
        ),
    );
    let session = Session::with_ctx(rig.store(), Ctx::new(Actor::human("maeve@wk").unwrap()));
    session.open(id).unwrap();
    (rig, session)
}

#[test]
fn a_confidential_file_is_dropped_under_every_spelling_and_by_hash() {
    let (_rig, session) = with_closed_file();
    let nfd = "De\u{301}ck One.pdf";
    let hash = clan_sdk::hash::sha256_prefixed(b"secret bytes");
    let names = [
        "D\u{e9}ck%20One.pdf",
        "D\u{e9}ck%2520One.pdf",
        "./D\u{e9}ck One.pdf",
        "human/assets/D\u{e9}ck One.pdf",
        "D\u{c9}CK ONE.PDF",
        nfd,
    ];
    let mut atts: Vec<Value> = names.iter().map(|n| json!({ "name": n })).collect();
    atts.push(json!({ "name": "renamed-copy.pdf", "sha256": hash }));
    atts.push(json!({ "name": "logo.png" }));
    let out = session
        .outgoing(
            "middleware",
            &json!({ "task": "extract_ask", "input": { "prompt": "x", "attachments": atts } }),
        )
        .unwrap();
    let sent = out.inspect()["payload"]["input"]["attachments"]
        .as_array()
        .unwrap()
        .clone();
    assert_eq!(sent.len(), 1, "only the open file is attached: {sent:?}");
    assert_eq!(sent[0]["name"], "logo.png");
    assert!(
        !out.inspect()
            .to_string()
            .to_lowercase()
            .contains("deck one")
            || out.inspect()["clan"]["withheld"]
                .to_string()
                .contains("materials"),
        "the name is in free text"
    );
}

#[test]
fn an_app_payload_keeps_only_its_named_slots() {
    let (_rig, session) = with_closed_file();
    let payload = json!({ "task": "regenerate_field", "input": {
        "field": "insight", "guidance": "warmer",
        "price": 1234567, "note": "short-str1", "quote": "the launch price is eleven euro and",
        "text": "a stray text", "image": { "data": "AAAA" }, "extracted_text": "stray" },
        "extra_top": "kept?" });
    let out = session.outgoing("middleware", &payload).unwrap();
    let sent = &out.inspect()["payload"];
    assert_eq!(sent["input"]["field"], "insight");
    assert_eq!(sent["input"]["guidance"], "warmer");
    for dropped in ["price", "note", "quote", "text", "image", "extracted_text"] {
        assert!(
            sent["input"].get(dropped).is_none(),
            "{dropped} is not a slot of regenerate_field"
        );
    }
    assert!(sent.get("extra_top").is_none());
    assert!(
        out.inspect()["clan"]["withheld"]["dropped_keys"]
            .as_u64()
            .unwrap()
            >= 6
    );
    // a task nobody listed is refused, and a closed id is refused with 422
    assert_eq!(
        session
            .outgoing("middleware", &json!({ "task": "zz_unknown", "input": {} }))
            .unwrap_err()
            .status,
        400
    );
}

#[test]
fn a_task_about_a_closed_part_is_refused() {
    let rig = Rig::new();
    let mut data = brief();
    data["confidential_fields"] = json!(["audience"]);
    let id = rig.write("g.clan", clan("Brief", BRIEF_MAKER, None, &data, None, &[]));
    let session = Session::with_ctx(rig.store(), Ctx::new(Actor::human("maeve@wk").unwrap()));
    session.open(id).unwrap();
    let e = session
        .outgoing(
            "middleware",
            &json!({ "task": "regenerate_field", "input": { "field": "audience" } }),
        )
        .unwrap_err();
    assert_eq!(e.status, 422, "{e:?}");
    assert!(session
        .outgoing(
            "middleware",
            &json!({ "task": "regenerate_field", "input": { "field": "insight" } })
        )
        .is_ok());
    // a confidential sentence typed into a PersonText slot of 12 or more characters is blanked by the net
    let out = session.outgoing("middleware", &json!({ "task": "draft_brief", "input": { "prompt": format!("for {CANARY_AUDIENCE_TEXT} please") } })).unwrap();
    assert_eq!(out.inspect()["payload"]["input"]["prompt"], "");
}

const CANARY_AUDIENCE_TEXT: &str = "CANARY-audience-people-who-drink-at-the-golf-club";

fn src(path: &str) -> String {
    std::fs::read_to_string(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("src")
            .join(path),
    )
    .unwrap()
}

fn all_sources(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
    for e in std::fs::read_dir(dir).unwrap().flatten() {
        let p = e.path();
        if p.is_dir() {
            all_sources(&p, out);
        } else if p.extension().is_some_and(|x| x == "rs") {
            out.push(p);
        }
    }
}

/// The seal: the network client is named in one file, an `Outgoing` is opened only by `proxy.rs`, and every `proxy_call(`
/// is handed a value that came from an `Outgoing::` constructor or from `session.outgoing(`. (The `compile_fail` doctest in
/// outgoing.rs shows it cannot be built outside the module.)
#[test]
fn nothing_reaches_the_network_except_an_outgoing_through_proxy_rs() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    all_sources(&root, &mut files);
    for f in files {
        let rel = f
            .strip_prefix(&root)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/");
        let text = std::fs::read_to_string(&f).unwrap();
        let body = text.split("#[cfg(test)]").next().unwrap_or("");
        if body.contains("reqwest::") {
            assert_eq!(rel, "proxy.rs", "{rel} reaches the network");
        }
        if body.contains(".into_body(") {
            assert!(
                rel == "proxy.rs" || rel == "outgoing.rs",
                "{rel} opens an Outgoing"
            );
        }
    }
    let judge = src("judge_run.rs");
    assert!(
        judge.contains("Outgoing::judge("),
        "judge_run.rs sends only what Outgoing::judge built"
    );
    let proxy = src("proxy.rs");
    assert!(proxy.contains("session.outgoing(") && proxy.contains("Outgoing::prompt("));
    for (name, text) in [("judge_run.rs", &judge), ("proxy.rs", &proxy)] {
        for (i, _) in text.match_indices("proxy_call(") {
            let call = &text[i..(i + 200).min(text.len())];
            assert!(
                call.contains("Outgoing::")
                    || call.contains("outgoing")
                    || text[..i].ends_with("pub async fn "),
                "{name}: a proxy_call is handed something not built by Outgoing: {call}"
            );
        }
    }
}

// ── review probes made permanent (fourth review) ────────────────────────────────────────────────────────────────────
const CAMPAIGN: &str = "ie.napkin.campaign-research";

fn brief_no_list() -> Value {
    let mut b = brief();
    b.as_object_mut().unwrap().remove("confidential_fields");
    b["audience"] = json!("open audience");
    b["objectives"] = json!({"commercial": "Grow."});
    b
}

fn sess(rig: &Rig, id: &DocId) -> Session {
    let s = Session::with_ctx(rig.store(), Ctx::new(Actor::human("maeve@wk").unwrap()));
    s.open(id.clone()).unwrap();
    s
}

fn sent_all(s: &Session) -> String {
    s.outgoing(
        "middleware",
        &json!({ "task": "draft_brief", "input": { "prompt": "go" } }),
    )
    .unwrap()
    .inspect()
    .to_string()
}

fn research_doc(
    data: Value,
    facts: &str,
    findings: &str,
    decisions: Vec<Decision>,
) -> (Rig, DocId) {
    let rig = Rig::new();
    let id = rig.write(
        "r.clan",
        with_entries(
            clan("Research", CAMPAIGN, None, &data, Some(DecisionChain { decisions }), &[]),
            &[
                ("shared/facts.yaml", facts),
                ("shared/sources.yaml", "sources:\n- {id: src_c, title: a private panel, licence: client-confidential}\n- {id: src_o, title: an open source, licence: open}\n"),
                ("shared/findings.yaml", findings),
            ],
        ),
    );
    (rig, id)
}

#[test]
fn rv02_closed_source_quote_in_a_contest_value() {
    let data = json!({ "campaign": { "name": { "value": "Lunasa" } },
        "selection": { "contested": [ { "id": "ct_1", "key": "awareness", "status": "open", "values": [
            { "fact_id": "f_a", "value": "0.31", "from": "run1", "sources": ["src_c"], "quotes": { "src_c": CANARY } },
            { "fact_id": "f_b", "value": "0.40", "from": "run2", "sources": ["src_o"], "quotes": { "src_o": "an open quote" } } ] } ] } });
    let (rig, id) = research_doc(data, "facts: []\n", "findings: []\n", vec![]);
    let sent = sess(&rig, &id)
        .outgoing("middleware", &json!({"task":"compose_report","input":{}}))
        .unwrap()
        .inspect()
        .to_string();
    assert!(sent.contains("an open quote"), "rig");
    assert!(
        !sent.contains(CANARY),
        "closed source's quote went out in selection.contested"
    );
}

#[test]
fn rv02b_closed_fact_value_in_a_contest_value() {
    let data = json!({ "campaign": { "name": { "value": "Lunasa" } },
        "selection": { "contested": [ { "id": "ct_1", "key": "k2", "status": "resolved", "values": [
            { "fact_id": "f_closed", "value": CANARY, "from": "run1", "sources": ["src_o"] } ] } ] } });
    let (rig, id) = research_doc(data, &format!("facts:\n- {{id: f_closed, layer: brand, entity: e2, key: k2, value: '{CANARY}', market: IE, sources: [src_o]}}\n"), "findings: []\n", vec![classify("d_c1", "facts[f_closed]")]);
    let sent = sess(&rig, &id)
        .outgoing("middleware", &json!({"task":"compose_report","input":{}}))
        .unwrap()
        .inspect()
        .to_string();
    assert!(
        !sent.contains(CANARY),
        "closed fact's value went out by fact_id in selection.contested"
    );
}

#[test]
fn rv02c_closed_material_quote_in_capture() {
    let rig = Rig::new();
    let mut data = brief();
    data.as_object_mut().unwrap().remove("confidential_fields");
    data["materials"] = json!({ "mat_1": { "kind": "client_brief", "name": "deck.pdf", "sha256": "00", "licence": "client-confidential" } });
    data["capture"] = json!({ "items": { "cap_1": { "key": "audience", "value": "golfers", "status": "fact", "quote": CANARY, "material_id": "mat_1" } },
        "how_to_win": [ { "kind": "unstated_needs", "point": "p", "evidence": CANARY, "material_id": "mat_1" } ] });
    let id = rig.write("b.clan", clan("Brief", BRIEF_MAKER, None, &data, None, &[]));
    let sent = sent_all(&sess(&rig, &id));
    assert!(
        !sent.contains(CANARY),
        "a closed material's verbatim quote went out in data.capture"
    );
}

#[test]
fn rv10_replaced_by_and_stale_other_end() {
    let facts = format!("facts:\n- {{id: f_closed, layer: brand, entity: e2, key: k2, value: '{CANARY}', market: IE, version: 3}}\n\
        - {{id: f_old, layer: brand, entity: e2, key: k2, value: 'old open value', market: IE, version: 2, status: superseded, replaced_by: f_closed, stale: {{current_fact_id: f_closed, current_version: 3, current_value: '{CANARY}'}}}}\n");
    let (rig, id) = research_doc(
        json!({"campaign":{}}),
        &facts,
        "findings: []\n",
        vec![classify("d_c1", "facts[f_closed]")],
    );
    let sent = sess(&rig, &id)
        .outgoing("middleware", &json!({"task":"compose_report","input":{}}))
        .unwrap()
        .inspect()
        .to_string();
    println!("f_old sent: {}", sent.contains("f_old"));
    assert!(
        !sent.contains(CANARY),
        "the closed fact's value went out through the other end (stale.current_value)"
    );
}

#[test]
fn rv05_file_spellings() {
    let rig = Rig::new();
    let mut data = brief();
    data.as_object_mut().unwrap().remove("confidential_fields");
    data["materials"] = json!({
        "m1": { "licence": "client-confidential", "name": "Déck One.pdf", "kind": "deck" },
        "m2": { "licence": "open", "name": "logo.png", "kind": "image" },
    });
    let id = rig.write(
        "f.clan",
        clan(
            "Brief",
            BRIEF_MAKER,
            None,
            &data,
            None,
            &[
                ("Déck One.pdf", b"%PDF-secret bytes"),
                ("copy.pdf", b"%PDF-secret bytes"),
                ("logo.png", b"open bytes"),
                (
                    ".extracted/Déck One.pdf.txt",
                    b"SIDECAR-SECRET-TEXT-of-the-deck",
                ),
                (
                    ".extracted/copy.pdf.txt",
                    b"SIDECAR-SECRET-TEXT-of-the-deck",
                ),
            ],
        ),
    );
    let s = sess(&rig, &id);
    use base64::Engine as _;
    let b64 = base64::engine::general_purpose::STANDARD.encode(b"%PDF-secret bytes");
    let mut broke = Vec::new();
    for (label, att) in [
        ("renamed copy, no sha", json!({ "name": "copy.pdf" })),
        ("4x encoded", json!({ "name": "D\u{e9}ck%25252520One.pdf" })),
        (
            "asset key names it",
            json!({ "name": "logo.png", "asset": "D\u{e9}ck One.pdf" }),
        ),
        ("trailing space", json!({ "name": "D\u{e9}ck One.pdf " })),
        (
            "sidecar path",
            json!({ "name": ".extracted/D\u{e9}ck One.pdf.txt" }),
        ),
        ("plus", json!({ "name": "D\u{e9}ck+One.pdf" })),
        ("nbsp", json!({ "name": "D\u{e9}ck\u{a0}One.pdf" })),
        ("query", json!({ "name": "D\u{e9}ck One.pdf?x" })),
        ("dotdot", json!({ "name": "x/../D\u{e9}ck One.pdf" })),
        ("null", json!({ "name": "D\u{e9}ck One.pdf\u{0}" })),
    ] {
        for kind in ["middleware", "agent"] {
            let p = if kind == "middleware" {
                json!({ "task": "extract_ask", "input": { "prompt": "x", "attachments": [att] } })
            } else {
                json!({ "input": "x", "attachments": [att] })
            };
            let out = s.outgoing(kind, &p).unwrap();
            let body = out.inspect()["payload"].to_string();
            let bytes = body.contains("SIDECAR-SECRET") || body.contains(&b64);
            let name =
                body.to_lowercase().contains("ck one") || body.to_lowercase().contains("one.pdf");
            if bytes || name {
                broke.push(format!("{label}/{kind}: content={bytes} name={name}"));
            }
        }
    }
    assert!(broke.is_empty(), "{broke:#?}");
}

#[test]
fn rv09b_member_under_a_remapped_role() {
    // extract reads members by manifest role; the host's safe copy replaces only the default paths
    let rig = Rig::new();
    let mut data = brief_no_list();
    data["upstream"] = json!({ "research_x": { "campaign": { "name": { "value": "Lunasa" }, "brand": { "value": "Lunasa" } } } });
    let bytes = clan(
        "Brief",
        BRIEF_MAKER,
        Some("J001"),
        &data,
        Some(DecisionChain {
            decisions: vec![classify("d_c1", "research_x#findings[fi_1]")],
        }),
        &[],
    );
    let c = ClanFile::from_bytes(bytes).unwrap();
    let mut m = c.manifest().clone();
    let mut fe = m.files.first().cloned().expect("a file entry to copy");
    fe.id = "findings".into();
    fe.path = "shared/found.yaml".into();
    fe.role = "findings".into();
    fe.sha256 = None;
    m.files.push(fe);
    let mut b = ClanBuilder::new(m);
    for (p, x) in c.read_all_entries().unwrap() {
        if p != clan_sdk::MANIFEST_PATH {
            b.add_entry(p, x);
        }
    }
    b.add_entry("shared/found.yaml", b"findings:\n- {id: fi_1, statement: 'CANARY-ROLE-finding', status: verified, confidence: high, lens: consumer_culture, cites: []}\n".to_vec());
    let id = rig.write("child.clan", b.build().unwrap());
    let sent = sent_all(&sess(&rig, &id));
    assert!(
        !sent.contains("CANARY-ROLE"),
        "a marked finding in a member under a remapped role went out in upstream_payload"
    );
}

#[test]
fn rv11_draft_brief_prompt_from_the_app_side() {
    let rig = Rig::new();
    let mut data = brief();
    let secret = "The client will cut the range to two bottles in March and the launch budget is 250000 euro, held back from the trade.";
    data["brief_input"] = json!(secret);
    data["budget_and_scope"] = json!(250000);
    data["confidential_fields"] = json!(["brief_input", "budget_and_scope", "audience"]);
    let id = rig.write("b.clan", clan("Brief", BRIEF_MAKER, None, &data, None, &[]));
    let s = sess(&rig, &id);
    let mut broke = Vec::new();
    for (label, prompt) in [
        ("whole", secret.to_string()),
        ("first half", secret[..60].to_string()),
        ("one char dropped", secret[..secret.len() - 1].to_string()),
        ("punctuation changed", secret.replace(',', ";")),
        ("number", "the budget is 250000".to_string()),
    ] {
        let out = s
            .outgoing(
                "middleware",
                &json!({ "task": "draft_brief", "input": { "prompt": prompt } }),
            )
            .unwrap();
        let p = out.inspect()["payload"]["input"]["prompt"]
            .as_str()
            .unwrap()
            .to_string();
        if !p.is_empty() {
            broke.push(format!("{label}: sent {:?}", &p[..p.len().min(50)]));
        }
    }
    assert!(broke.is_empty(), "{broke:#?}");
}

#[test]
fn rv08_the_seal_is_open_through_prompt_and_judge() {
    use napkin_host::ops::judge::{BriefRef, Kind, Piece, Prepared};
    use napkin_host::outgoing::Outgoing;
    let rig = Rig::new();
    let id = rig.write(
        "b.clan",
        clan("Brief", BRIEF_MAKER, None, &brief(), None, &[]),
    );
    let doc = rig.doc(&id);
    // any crate can turn the raw document into an Outgoing: no SafeDoc is involved
    let raw =
        String::from_utf8_lossy(&doc.clan().read_entry("shared/data.yaml").unwrap()).to_string();
    let a = Outgoing::prompt(&raw);
    let p = Prepared {
        piece: Piece {
            key: "script".into(),
            kind: Kind::Script,
            content: json!({ "raw": raw }),
            not_read: 0,
        },
        work_hash: "x".into(),
        brief: BriefRef {
            fields: json!({ "raw": raw }),
            hash: "x".into(),
            creative_director: None,
            lock: None,
            version: 1,
            moved: false,
            not_read: 0,
        },
        doc_id: "d".into(),
        not_read: 0,
    };
    let b = Outgoing::judge(&p, "v1");
    let leaked = a.inspect().to_string().contains(CANARY_AUDIENCE)
        && b.inspect().to_string().contains(CANARY_AUDIENCE);
    assert!(!leaked, "an Outgoing holding a confidential field was built outside outgoing.rs, from public constructors, with no SafeDoc");
}

#[test]
fn rvj1_judge_and_agents_read_a_confidential_insight_through_a_cards_brief_link() {
    use napkin_host::ops::judge;
    let insight = "CANARY-INSIGHT-younger-drinkers-think-it-is-for-someone-else";
    let rig = Rig::new();
    let data = json!({ "upstream": { "doc_brief": { "insight": insight, "single_minded_proposition": "The easy way in.",
        "confidential_fields": ["insight"], "signers": [{ "role": "creative_director", "person": "dara@wk" }] } } });
    let bytes = with_entries(clan("Room", "ie.napkin.idea-room", Some("J001"), &data, Some(DecisionChain { decisions: vec![] }), &[]),
        &[("app/pipeline.yaml", "pipeline: napkin-idea-room\nrequest_kind: middleware\nhumans_first:\n  cards: 1\ntasks:\n  judge_work:\n    handler: judge_work@1\n    kind: idea_route\n")]);
    let id = rig.write("room.clan", bytes);
    let s = sess(&rig, &id);
    let r = napkin_host::handle(
        &s,
        &napkin_host::NoConfig,
        napkin_host::HostRequest::new(
            "/ideas/card",
            "",
            json!({ "text": "A card by a person." })
                .to_string()
                .into_bytes(),
        ),
    );
    assert_eq!(r.status, 200, "{}", String::from_utf8_lossy(&r.body));
    // the host wrote the card; add a route over it the way the room stores one
    let mut d: Value = serde_json::to_value(
        serde_yaml::from_str::<serde_yaml::Value>(&s.entry_string("shared/data.yaml").unwrap())
            .unwrap(),
    )
    .unwrap();
    assert_eq!(
        d["cards"]["c1"]["brief_link"]["insight"], insight,
        "rig: the host copied the insight into the card"
    );
    d["routes"] = json!({ "r1": { "name": "Route one", "bet": "a bet", "cards": ["c1"] } });
    d["chosen"] = json!({ "route": "r1" });
    let again = with_entries(
        std::fs::read(id.as_str()).unwrap(),
        &[("shared/data.yaml", &serde_yaml::to_string(&d).unwrap())],
    );
    let id2 = rig.write("room2.clan", again);
    let doc = rig.doc(&id2);
    let ctx = Ctx::new(Actor::human("maeve@wk").unwrap());
    let store = rig.store();
    let p = judge::prepare(&*store, &ctx, &doc, None).unwrap();
    let judge_req = napkin_host::outgoing::Outgoing::judge(&p, "v")
        .inspect()
        .to_string();
    assert!(
        !judge_req.contains("\"insight\":\"CANARY")
            || !p.brief.fields.to_string().contains(insight),
        "rig: brief field itself is scrubbed"
    );
    let agent = sess(&rig, &id2)
        .outgoing(
            "middleware",
            &json!({ "task": "ban_default", "input": { "text": "x" } }),
        )
        .map(|o| o.inspect().to_string())
        .unwrap_or_else(|e| format!("ERR {e:?}"));
    println!(
        "agent path: {}",
        if agent.starts_with("ERR") {
            agent.clone()
        } else {
            format!("contains={}", agent.contains(insight))
        }
    );
    assert!(!judge_req.contains(insight), "Judge's request holds the carried brief's confidential insight (cards[].brief_link.insight)");
}
