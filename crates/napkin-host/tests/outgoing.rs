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
    assert!(
        !sent.contains("f_copy") && !sent.contains("f_closed"),
        "{sent}"
    );
}

#[test]
fn a_finding_that_cites_a_closed_fact_is_not_sent() {
    let (rig, id) = members_doc(vec![]);
    let sent = open_context(&rig, &id);
    assert!(
        !sent.contains("fi_1"),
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
